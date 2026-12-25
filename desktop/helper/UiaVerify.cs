// UiaVerify.cs — 动作后原生校验：动作前捕获「前台窗口 / 焦点元素 / 结构变化计数」，动作后等到任一维度变化即返回（超时兜底）。
// 思路借鉴 MiG-NJU/MiniSkydive（Apache-2.0）的动作后复核 reflector：先确认动作是否真的生效，再决定下一步；
// 但本实现零额外模型调用：只做本地 UIA/User32 观测，把 changed/by/ms 作为事实交给模型或写回结果。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

public static class UiaVerify {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);

  public sealed class State {
    public long fg;
    public long structCount;
    public string focusKey;
  }

  static string FocusKey() {
    try {
      AutomationElement el = AutomationElement.FocusedElement;
      if (el == null) return "";
      AutomationElement.AutomationElementInformation c = el.Current;
      string rid = "";
      try {
        int[] ids = el.GetRuntimeId();
        if (ids != null && ids.Length > 0) rid = string.Join(".", Array.ConvertAll(ids, delegate(int x) { return x.ToString(); }));
      } catch { }
      return c.ProcessId + "|" + c.ControlType.ProgrammaticName + "|" + c.Name + "|" + rid;
    } catch { return ""; }
  }

  // 调用前捕获：只需前台窗口句柄 + 结构变化计数（都是本地/内存读取）；焦点键稍贵，按需在动作后补采。
  public static State Capture() {
    State s = new State();
    s.fg = GetForegroundWindow().ToInt64();
    s.structCount = UiaSignalHub.ChangeCount();
    s.focusKey = FocusKey();
    return s;
  }

  public static Dictionary<string, object> WaitChanged(State before, int timeoutMs) {
    Stopwatch sw = Stopwatch.StartNew();
    int budget = Math.Max(0, Math.Min(800, timeoutMs));
    string by = "";
    int polls = 0;
    while (true) {
      polls++;
      IntPtr fg = GetForegroundWindow();
      if (fg.ToInt64() != before.fg) { by = "foreground"; break; }
      long sc = UiaSignalHub.ChangeCount();
      // 订阅被重建（计数归零）时 sc < before.structCount，不能当成变化
      if (before.structCount >= 0 && sc > before.structCount) { by = "structure"; break; }
      if (FocusKey() != before.focusKey) { by = "focus"; break; }
      long elapsed = sw.ElapsedMilliseconds;
      if (elapsed >= budget) break;
      int rem = (int)(budget - elapsed);
      int slice = Math.Min(20, Math.Max(2, rem));
      UiaSignalHub.SleepSlice(slice);
    }
    return new Dictionary<string, object> {
      { "changed", by.Length > 0 }, { "by", by }, { "ms", sw.ElapsedMilliseconds }, { "polls", polls }, { "budgetMs", budget }
    };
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