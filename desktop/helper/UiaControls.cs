using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Automation;

// Windows UIA 控件快照与窗口激活。所有屏幕坐标对外统一为物理像素，由主进程按 scaleFactor 换算为 DIP。
public static class UiaControls {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr hWnd, out int pid);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr SetActiveWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  public sealed class TokenEntry {
    public int[] runtimeId;
    public string name;
    public string role;
    public int hwnd;
    public double x, y, width, height;
    public long createdAt;
  }

  public static readonly Dictionary<string, TokenEntry> Tokens = new Dictionary<string, TokenEntry>();
  static readonly object tokenLock = new object();
  public static int SnapshotEpoch { get; private set; }

  public static void EnableDpiAwareness() {
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch { }
  }

  static string WindowTitle(IntPtr hWnd) {
    int len = GetWindowTextLength(hWnd);
    if (len <= 0) return "";
    var sb = new StringBuilder(Math.Min(len + 2, 512));
    GetWindowText(hWnd, sb, sb.Capacity);
    return sb.ToString();
  }

  public static Dictionary<string, object> DescribeWindow(IntPtr hWnd) {
    int pid = 0;
    GetWindowThreadProcessId(hWnd, out pid);
    string proc = "";
    try { using (var p = Process.GetProcessById(pid)) { proc = p.ProcessName; } } catch { }
    RECT r;
    GetWindowRect(hWnd, out r);
    var box = new Dictionary<string, object> {
      { "x", r.Left }, { "y", r.Top }, { "width", r.Right - r.Left }, { "height", r.Bottom - r.Top }
    };
    return new Dictionary<string, object> {
      { "hwnd", hWnd.ToInt64() }, { "pid", pid }, { "title", WindowTitle(hWnd) }, { "processName", proc }, { "bounds", box }
    };
  }

  static IntPtr FindWindow(string processName, string title, long hwnd) {
    if (hwnd > 0) return new IntPtr(hwnd);
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr lp) {
      if (!IsWindowVisible(h)) return true;
      int pid;
      GetWindowThreadProcessId(h, out pid);
      try {
        using (var p = Process.GetProcessById(pid)) {
          string pn = p.ProcessName;
          if (processName != null && string.Equals(pn, processName, StringComparison.OrdinalIgnoreCase)) {
            found = h; return false;
          }
        }
      } catch { }
      if (!string.IsNullOrEmpty(title) && WindowTitle(h).IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) {
        found = h; return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static Dictionary<string, object> Focus(string processName, string title, long hwnd) {
    EnableDpiAwareness();
    IntPtr h = FindWindow(processName, title, hwnd);
    if (h == IntPtr.Zero) throw new HelperError("window_not_found", "未找到目标窗口");
    if (IsIconic(h)) ShowWindow(h, 9); // SW_RESTORE
    ShowWindow(h, 5); // SW_SHOW

    // Windows 前台锁会静默拒绝后台进程的 SetForegroundWindow：附加到前台/目标线程输入队列并置顶到 Z 序顶端再激活。
    IntPtr curFg = GetForegroundWindow();
    int fgPidOut, targetPidOut;
    uint fgTid = curFg != IntPtr.Zero ? (uint)GetWindowThreadProcessId(curFg, out fgPidOut) : 0;
    uint targetTid = (uint)GetWindowThreadProcessId(h, out targetPidOut);
    uint selfTid = GetCurrentThreadId();
    bool attachedFg = fgTid != 0 && fgTid != selfTid && AttachThreadInput(selfTid, fgTid, true);
    bool attachedTg = targetTid != selfTid && AttachThreadInput(selfTid, targetTid, true);
    try {
      SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x0043); // SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW
      BringWindowToTop(h);
      SetForegroundWindow(h);
      SetActiveWindow(h);
    } finally {
      if (attachedFg) AttachThreadInput(selfTid, fgTid, false);
      if (attachedTg) AttachThreadInput(selfTid, targetTid, false);
    }
    Thread.Sleep(90);
    IntPtr fg = GetForegroundWindow();
    var info = DescribeWindow(h);
    info["focused"] = fg == h;
    info["foregroundHwnd"] = fg.ToInt64();
    return info;
  }

  static string RoleName(ControlType type) {
    if (type == ControlType.Button) return "button";
    if (type == ControlType.Hyperlink) return "link";
    if (type == ControlType.TabItem) return "tab";
    if (type == ControlType.CheckBox) return "checkbox";
    if (type == ControlType.RadioButton) return "radio";
    if (type == ControlType.MenuItem) return "menuitem";
    if (type == ControlType.Edit) return "edit";
    if (type == ControlType.ComboBox) return "combobox";
    if (type == ControlType.ListItem) return "listitem";
    if (type == ControlType.TreeItem) return "treeitem";
    return null;
  }

  static string MakeId(string seed) {
    using (var sha = SHA256.Create()) {
      return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(seed))).Replace("-", "").ToLowerInvariant().Substring(0, 16);
    }
  }

  public static Dictionary<string, object> Snapshot(long hwndArg, int selfPid, int maxControls) {
    EnableDpiAwareness();
    IntPtr h = hwndArg > 0 ? new IntPtr(hwndArg) : GetForegroundWindow();
    if (h == IntPtr.Zero) throw new HelperError("window_not_found", "当前没有前台窗口");
    int pid;
    GetWindowThreadProcessId(h, out pid);
    if (pid == selfPid) throw new HelperError("window_changed", "前台窗口属于桌面助手自身，拒绝采集");
    if (maxControls <= 0) maxControls = 96;
    if (maxControls > 128) maxControls = 128;
    int epoch = ++SnapshotEpoch;
    string prefix = epoch.ToString() + "-" + Guid.NewGuid().ToString("N").Substring(0, 8);
    var controls = new List<Dictionary<string, object>>();
    bool truncated = false;
    int visited = 0;
    var watch = Stopwatch.StartNew();

    var root = AutomationElement.FromHandle(h);
    var walker = TreeWalker.ControlViewWalker;
    var stack = new Stack<AutomationElement>();
    stack.Push(root);
    while (stack.Count > 0) {
      if (controls.Count >= maxControls || visited >= 512 || watch.ElapsedMilliseconds > 1500) { truncated = true; break; }
      AutomationElement node;
      try {
        node = walker.GetFirstChild(stack.Pop());
      } catch { continue; }
      while (node != null) {
        AutomationElement nextSibling = null;
        AutomationElement childNext = null;
        try { nextSibling = walker.GetNextSibling(node); } catch { }
        visited++;
        try {
          if (!node.Current.IsOffscreen && node.Current.ProcessId != selfPid) {
            string role = RoleName(node.Current.ControlType);
            var box = node.Current.BoundingRectangle;
            string name = node.Current.Name ?? "";
            if (role != null && !box.IsEmpty && box.Width >= 1 && box.Height >= 1 && name.Length > 0) {
              if (name.Length > 96) name = name.Substring(0, 96);
              string id = MakeId(prefix + ":" + node.Current.ProcessId + ":" + string.Join(".", node.GetRuntimeId()));
              var row = new Dictionary<string, object> {
                { "id", id }, { "name", name }, { "role", role },
                { "x", box.X }, { "y", box.Y }, { "width", box.Width }, { "height", box.Height },
                { "centerX", box.X + box.Width / 2 }, { "centerY", box.Y + box.Height / 2 }
              };
              bool? state = null;
              if (role == "checkbox") {
                object tog;
                if (node.TryGetCurrentPattern(TogglePattern.Pattern, out tog)) {
                  state = ((TogglePattern)tog).Current.ToggleState == ToggleState.On;
                }
              }
              if (state.HasValue) row["state"] = state.Value;
              if (role == "edit") {
                object vpObj;
                if (node.TryGetCurrentPattern(ValuePattern.Pattern, out vpObj)) {
                  string val = "";
                  try { val = ((ValuePattern)vpObj).Current.Value ?? ""; } catch { }
                  if (val.Length > 120) val = val.Substring(0, 120);
                  row["value"] = val;
                }
              }
              controls.Add(row);
              lock (tokenLock) {
                Tokens[id] = new TokenEntry {
                  runtimeId = node.GetRuntimeId(), name = name, role = role, hwnd = h.ToInt32(),
                  x = box.X, y = box.Y, width = box.Width, height = box.Height,
                  createdAt = DateTime.UtcNow.Ticks
                };
              }
            }
            if (stack.Count < 64 && controls.Count < maxControls) {
              try { childNext = walker.GetFirstChild(node); } catch { }
              if (childNext != null) stack.Push(childNext);
            }
          }
        } catch { }
        if (controls.Count >= maxControls) { truncated = true; break; }
        node = nextSibling;
      }
    }
    if (Tokens.Count > 2000) {
      lock (tokenLock) {
        var old = new List<string>();
        long cutoff = DateTime.UtcNow.AddMinutes(-10).Ticks;
        foreach (var kv in Tokens) if (kv.Value.createdAt < cutoff) old.Add(kv.Key);
        foreach (string k in old) Tokens.Remove(k);
      }
    }
    return new Dictionary<string, object> {
      { "window", DescribeWindow(h) },
      { "epoch", epoch },
      { "controls", controls },
      { "truncated", truncated },
      { "elapsedMs", watch.ElapsedMilliseconds }
    };
  }
}

public sealed class HelperError : Exception {
  public string Code;
  public HelperError(string code, string message) : base(message) { Code = code; }
}
