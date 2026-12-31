// 动作后由 WinEvent / UIA 事件唤醒并复核，静默 provider 到截止时间再读一次。
// 思路借鉴 MiG-NJU/MiniSkydive（Apache-2.0）的动作后复核 reflector：先确认动作是否真的生效，再决定下一步；
// 但本实现零额外模型调用：只做本地 UIA/User32 观测，把 changed/by/ms 作为事实交给模型或写回结果。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class UiaVerify {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEventProc callback, uint process, uint thread, uint flags);
  [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromEvent(IntPtr hwnd, uint objectId, uint childId,
    [MarshalAs(UnmanagedType.Interface)] out object accessible, [MarshalAs(UnmanagedType.Struct)] out object child);

  [StructLayout(LayoutKind.Sequential)]
  struct GuiThreadInfo {
    public uint size, flags;
    public IntPtr active, focus, capture, menuOwner, moveSize, caret;
    public int left, top, right, bottom;
  }

  delegate void WinEventProc(IntPtr hook, uint kind, IntPtr hwnd, int objectId, int childId, uint thread, uint timestamp);
  const uint ForegroundEvent = 0x0003;
  const uint FocusEvent = 0x8005;
  const uint NameEvent = 0x800C;
  static readonly WinEventProc Callback = OnWinEvent;
  static readonly AutoResetEvent Changed = new AutoResetEvent(false);
  static long watchedWindow;
  static FocusEventState latestFocus;

  internal sealed class FocusEventState {
    public long window;
    public IntPtr hwnd;
    public int objectId, childId;
    public uint timestamp;
  }

  // OUTOFCONTEXT，回调送到注册钩子的消息线程；不在回调里向目标应用发 UIA RPC。
  public static IntPtr[] SubscribeWinEvents() {
    return new[] {
      SetWinEventHook(ForegroundEvent, ForegroundEvent, IntPtr.Zero, Callback, 0, 0, 0),
      SetWinEventHook(FocusEvent, FocusEvent, IntPtr.Zero, Callback, 0, 0, 0),
      SetWinEventHook(NameEvent, NameEvent, IntPtr.Zero, Callback, 0, 0, 0)
    };
  }

  public static void UnsubscribeWinEvents(IntPtr[] hooks) {
    foreach (IntPtr hook in hooks) if (hook != IntPtr.Zero) UnhookWinEvent(hook);
  }

  static void OnWinEvent(IntPtr hook, uint kind, IntPtr hwnd, int objectId, int childId, uint thread, uint timestamp) {
    long target = Interlocked.Read(ref watchedWindow);
    if (kind == FocusEvent && target != 0 && GetAncestor(hwnd, 2).ToInt64() == target) {
      var previous = Volatile.Read(ref latestFocus);
      if (previous != null && previous.window == target && previous.hwnd == hwnd &&
          previous.objectId == objectId && previous.childId == childId) return;
      Volatile.Write(ref latestFocus, new FocusEventState {
        window = target, hwnd = hwnd, objectId = objectId, childId = childId, timestamp = timestamp
      });
      Notify();
    } else if (kind == ForegroundEvent ||
        (kind == NameEvent && objectId == 0 && childId == 0 && target != 0 && hwnd.ToInt64() == target)) Notify();
  }

  public static void Notify() { Changed.Set(); }

  public sealed class State {
    public long fg;
    public long hwnd;
    public StructureChangeSignal structure;
    public long structCount;
    public bool inspectFocus;
    public IntPtr nativeFocus;
    internal FocusEventState focusBefore;
    internal uint startTick;
    public string title;
  }

  static string WindowTitle(long hwnd) {
    if (hwnd == 0) return "";
    var title = new StringBuilder(512);
    GetWindowText(new IntPtr(hwnd), title, title.Capacity);
    return title.ToString();
  }

  static IntPtr NativeFocus() {
    var info = new GuiThreadInfo { size = (uint)Marshal.SizeOf(typeof(GuiThreadInfo)) };
    return GetGUIThreadInfo(0, ref info) ? info.focus : IntPtr.Zero;
  }

  static bool FocusChanged(State before) {
    if (!before.inspectFocus || before.fg != before.hwnd) return false;
    var focus = Volatile.Read(ref latestFocus);
    if (focus != null && focus != before.focusBefore && focus.window == before.hwnd &&
        unchecked((int)(focus.timestamp - before.startTick)) >= 0) return true;
    IntPtr now = NativeFocus();
    return now != IntPtr.Zero && now != before.nativeFocus;
  }

  public static State Capture(long hwnd = 0, bool inspectFocus = true) {
    State s = new State();
    s.fg = GetForegroundWindow().ToInt64();
    s.hwnd = hwnd > 0 ? hwnd : s.fg;
    Interlocked.Exchange(ref watchedWindow, s.hwnd);
    Changed.WaitOne(0);
    s.structure = UiaSignalHub.SubscriptionFor(s.hwnd);
    s.structCount = s.structure == null ? 0 : s.structure.ChangeCount;
    s.title = WindowTitle(s.hwnd);
    s.inspectFocus = inspectFocus;
    if (inspectFocus) s.nativeFocus = NativeFocus();
    s.focusBefore = Volatile.Read(ref latestFocus);
    s.startTick = unchecked((uint)Environment.TickCount);
    return s;
  }

  static string WindowChange(State before) {
    if (GetForegroundWindow().ToInt64() != before.fg) return "foreground";
    if (before.structure != null && before.structure.ChangeCount > before.structCount) return "structure";
    if (WindowTitle(before.hwnd) != before.title) return "title";
    return "";
  }

  public static Dictionary<string, object> WaitChanged(State before, int timeoutMs) {
    Stopwatch sw = Stopwatch.StartNew();
    int budget = Math.Max(0, Math.Min(800, timeoutMs));
    string by = "";
    int polls = 0, eventWakes = 0;
    while (true) {
      polls++;
      by = WindowChange(before);
      if (by.Length > 0) break;
      if (FocusChanged(before)) { by = "focus"; break; }
      long elapsed = sw.ElapsedMilliseconds;
      if (elapsed >= budget) break;
      if (Changed.WaitOne((int)(budget - elapsed))) eventWakes++;
    }
    return new Dictionary<string, object> {
      { "changed", by.Length > 0 }, { "by", by }, { "ms", sw.ElapsedMilliseconds }, { "polls", polls }, { "eventWakes", eventWakes }, { "budgetMs", budget }
    };
  }

  static bool FocusEventMatches(FocusEventState focus, string name) {
    if (GetAncestor(focus.hwnd, 2).ToInt64() != focus.window) return false;
    object accessible = null;
    try {
      object child;
      if (AccessibleObjectFromEvent(focus.hwnd, unchecked((uint)focus.objectId), unchecked((uint)focus.childId),
          out accessible, out child) != 0 || accessible == null) return false;
      Type dispatch = accessible.GetType();
      var args = new[] { child };
      string actual = Convert.ToString(dispatch.InvokeMember("accName", BindingFlags.GetProperty, null, accessible, args));
      if (!string.Equals(actual, name, StringComparison.Ordinal)) return false;
      object state = dispatch.InvokeMember("accState", BindingFlags.GetProperty, null, accessible, args);
      // STATE_SYSTEM_INVISIBLE | STATE_SYSTEM_OFFSCREEN
      return state is int && ((int)state & 0x18000) == 0 && GetAncestor(focus.hwnd, 2).ToInt64() == focus.window;
    } catch { return false; }
    finally { if (accessible != null && Marshal.IsComObject(accessible)) Marshal.ReleaseComObject(accessible); }
  }

  public static Dictionary<string, object> WaitForVisibleControl(State before, string name, int timeoutMs) {
    var watch = Stopwatch.StartNew();
    var visibleControl = UiaControls.VisibleControlProbe(before.hwnd, name);
    FocusEventState lastFocus = before.focusBefore;
    bool visible;
    string by = "";
    for (;;) {
      var focus = Volatile.Read(ref latestFocus);
      if (focus != null && focus != lastFocus && focus.window == before.hwnd &&
          unchecked((int)(focus.timestamp - before.startTick)) >= 0) {
        lastFocus = focus;
        if (FocusEventMatches(focus, name)) {
          visible = true;
          by = "accessible-focus";
          break;
        }
      }
      visible = visibleControl();
      long remaining = timeoutMs - watch.ElapsedMilliseconds;
      if (visible) { by = "uia"; break; }
      if (remaining <= 0) break;
      // 通知到了立即复核；静默 provider 只以较低频率查询，直到预算用完。
      Changed.WaitOne((int)Math.Min(100, remaining));
    }
    return new Dictionary<string, object> {
      { "name", name }, { "visible", visible }, { "hwnd", before.hwnd }, { "ms", watch.ElapsedMilliseconds }, { "by", by }
    };
  }

  public static IntPtr WaitForForeground(IntPtr expected, int timeoutMs) {
    var sw = Stopwatch.StartNew();
    IntPtr foreground;
    while ((foreground = GetForegroundWindow()) != expected) {
      long remaining = timeoutMs - sw.ElapsedMilliseconds;
      if (remaining <= 0) break;
      Changed.WaitOne((int)remaining);
    }
    return foreground;
  }

  // 自检：无动作时 0ms 预算必须立刻返回 changed=false；60ms 预算必须花满且返回 changed=false；有预算上限钳制。
  public static Dictionary<string, object> SelfTest() {
    State s = Capture();
    var r0 = WaitChanged(s, 0);
    var sw = Stopwatch.StartNew();
    var r1 = WaitChanged(s, 60);
    long took = sw.ElapsedMilliseconds;
    var r2 = WaitChanged(s, 5000);
    bool ok = true;
    string why = "";
    if ((long)r0["ms"] > 3) { ok = false; why += "zero-budget-slow;"; }
    if (took < 50) { ok = false; why += "no-wait;"; }
    if ((int)r2["budgetMs"] != 800) { ok = false; why += "budget-clamp;"; }
    return new Dictionary<string, object> {
      { "ok", ok }, { "why", why }, { "zeroBudget", r0 }, { "sixtyMsTook", took }, { "sixtyMs", r1 }, { "clamped", r2["budgetMs"] }
    };
  }
}
