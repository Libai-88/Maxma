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

  sealed class SnapshotHistory {
    public List<DesktopDiff.DiffRow> Rows;
    public int ConsecutiveDeltas;
    public string Title, Bounds;
  }
  static readonly Dictionary<long, SnapshotHistory> History = new Dictionary<long, SnapshotHistory>();

  public static void CleanupSubscriptions() { UiaSignalHub.Cleanup(); }

  static void CollectChildren(AutomationElement parent, string parentSem, string parentDiff, IntPtr h, int selfPid, int maxControls,
      List<Dictionary<string, object>> rows, List<DesktopDiff.DiffRow> diffRows, ref int visited, ref bool truncated, Stopwatch watch, int depth,
      ref AutomationElement firstGrid, ref AutomationElement firstText) {
    if (depth > 32 || controlsFull(rows.Count, maxControls) || watch.ElapsedMilliseconds > 1500) { truncated = true; return; }
    var walker = TreeWalker.ControlViewWalker;
    var nameCounts = new Dictionary<string, int>(StringComparer.Ordinal);
    var roleCounts = new Dictionary<string, int>(StringComparer.Ordinal);

    AutomationElement node = null;
    try { node = walker.GetFirstChild(parent); } catch { }
    int sibGuard = 0;
    while (node != null && sibGuard++ < 300) {
      AutomationElement next = null;
      try { next = walker.GetNextSibling(node); } catch { }
      if (rows.Count >= maxControls || visited >= 900 || watch.ElapsedMilliseconds > 1500) { truncated = true; break; }
      visited++;
      try {
        if (node.Current.ProcessId != selfPid) {
          if (firstGrid == null && (node.Current.ControlType == ControlType.DataGrid || node.Current.ControlType == ControlType.Table)) firstGrid = node;
          if (firstText == null && (node.Current.ControlType == ControlType.Edit || node.Current.ControlType == ControlType.Document)) {
            object tpCheck; if (node.TryGetCurrentPattern(TextPattern.Pattern, out tpCheck)) firstText = node;
          }
          string role = RoleName(node.Current.ControlType);
          string name = node.Current.Name ?? "";
          if (name.Length > 96) name = name.Substring(0, 96);
          var box = node.Current.BoundingRectangle;
          string roleOccKey = role ?? "other";
          int rOcc = roleCounts.ContainsKey(roleOccKey) ? roleCounts[roleOccKey] + 1 : 1;
          roleCounts[roleOccKey] = rOcc;
          string childDiff = parentDiff + "/" + roleOccKey + "#" + rOcc;

          string semKey = parentSem + "/" + (role ?? "other") + ":" + name;
          if (role != null && name.Length > 0) {
            string nKey = role + "|" + name;
            int nOcc = nameCounts.ContainsKey(nKey) ? nameCounts[nKey] + 1 : 1;
            nameCounts[nKey] = nOcc;
            semKey = parentSem + "/" + role + ":" + name + "#" + nOcc;
          } else {
            semKey = semKey + "#" + rOcc;
          }

          if (role != null && name.Length > 0 && !box.IsEmpty && box.Width >= 1 && box.Height >= 1) {
            bool offscreen = false;
            try { offscreen = node.Current.IsOffscreen; } catch { }
            string id = MakeId("sem:" + h.ToInt64() + ":" + semKey);
            var row = new Dictionary<string, object> {
              { "id", id }, { "name", name }, { "role", role },
              { "x", box.X }, { "y", box.Y }, { "width", box.Width }, { "height", box.Height },
              { "centerX", box.X + box.Width / 2 }, { "centerY", box.Y + box.Height / 2 }
            };
            if (offscreen) row["offscreen"] = true;
            bool? state = null;
            string valForDiff = "";
            if (role == "checkbox") {
              object tog;
              if (node.TryGetCurrentPattern(TogglePattern.Pattern, out tog)) {
                state = ((TogglePattern)tog).Current.ToggleState == ToggleState.On;
              }
            }
            if (state.HasValue) { row["state"] = state.Value; valForDiff = "state=" + (state.Value ? "on" : "off"); }
            if (role == "edit") {
              object vpObj;
              if (node.TryGetCurrentPattern(ValuePattern.Pattern, out vpObj)) {
                string val = "";
                try { val = ((ValuePattern)vpObj).Current.Value ?? ""; } catch { }
                if (val.Length > 120) val = val.Substring(0, 120);
                row["value"] = val;
                if (valForDiff.Length == 0) valForDiff = val;
              }
            }
            rows.Add(row);
            diffRows.Add(new DesktopDiff.DiffRow { Id = id, Name = name, Role = role, Value = valForDiff, DiffKey = childDiff, SemKey = semKey, CenterX = box.X + box.Width / 2, CenterY = box.Y + box.Height / 2 });
            lock (tokenLock) {
              Tokens[id] = new TokenEntry {
                runtimeId = node.GetRuntimeId(), name = name, role = role, hwnd = h.ToInt32(),
                x = box.X, y = box.Y, width = box.Width, height = box.Height,
                createdAt = DateTime.UtcNow.Ticks
              };
            }
          }
          if (rows.Count < maxControls) CollectChildren(node, semKey, childDiff, h, selfPid, maxControls, rows, diffRows, ref visited, ref truncated, watch, depth + 1, ref firstGrid, ref firstText);
        }
      } catch { }
      node = next;
    }
  }

  static bool controlsFull(int count, int max) { return count >= max; }

  // ---- observe 预取：语音起说时先采一次前台窗口快照；下一句 desktop_observe 若窗口未变/未超时/之后无结构变化则直接命中 ----
  sealed class PrefetchSlot {
    public Dictionary<string, object> Result;
    public long Hwnd;
    public string Title;
    public string Bounds;
    public long AtMs;
    public long SigCount;
    public int MaxControls;
  }
  const long PrefetchMaxAgeMs = 2500;
  static readonly Stopwatch PrefetchClock = Stopwatch.StartNew();
  static PrefetchSlot prefetched;
  static readonly object prefetchLock = new object();

  static string BoundsKey(IntPtr h) {
    RECT r;
    if (!GetWindowRect(h, out r)) return "";
    return r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom;
  }

  // 单次消费：无论命中与否都清空，绝不把旧快照留给后续观察
  static Dictionary<string, object> TryTakePrefetch(IntPtr h, int wantMax) {
    PrefetchSlot slot;
    lock (prefetchLock) { slot = prefetched; prefetched = null; }
    if (slot == null || slot.Hwnd != h.ToInt64()) return null;
    if (slot.MaxControls < wantMax) return null;
    long age = PrefetchClock.ElapsedMilliseconds - slot.AtMs;
    if (age < 0 || age > PrefetchMaxAgeMs) return null;
    // 标题/位置变了、或预取之后又发生过结构变化 → 已过时，走实时采集
    if (!string.Equals(slot.Title, WindowTitle(h), StringComparison.Ordinal)) return null;
    if (!string.Equals(slot.Bounds, BoundsKey(h), StringComparison.Ordinal)) return null;
    long sigNow = UiaSignalHub.ChangeCount();
    if (slot.SigCount >= 0 && sigNow >= 0 && sigNow > slot.SigCount) return null;
    var res = slot.Result;
    res["fromPrefetch"] = true;
    res["prefetchAgeMs"] = age;
    return res;
  }

  public static Dictionary<string, object> Prefetch(int maxControls) {
    int selfPid = Process.GetCurrentProcess().Id;
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) throw new HelperError("window_not_found", "当前没有前台窗口");
    int pid;
    GetWindowThreadProcessId(h, out pid);
    if (pid == selfPid) throw new HelperError("window_changed", "前台窗口属于桌面助手自身，拒绝预取");
    var res = Snapshot(h.ToInt64(), selfPid, maxControls, false, false);
    var slot = new PrefetchSlot {
      Result = res, Hwnd = h.ToInt64(), Title = WindowTitle(h), Bounds = BoundsKey(h),
      AtMs = PrefetchClock.ElapsedMilliseconds, SigCount = UiaSignalHub.ChangeCount(), MaxControls = maxControls > 0 ? Math.Min(maxControls, 128) : 96
    };
    lock (prefetchLock) { prefetched = slot; }
    var ctrls = res["controls"] as List<Dictionary<string, object>>;
    return new Dictionary<string, object> {
      { "prefetched", true }, { "hwnd", slot.Hwnd }, { "controls", ctrls != null ? ctrls.Count : 0 },
      { "elapsedMs", res["elapsedMs"] }, { "sigCount", slot.SigCount }
    };
  }

  // 自检（单独进程跑，状态是干净的）：预取 → 命中一次 → 第二次必须未命中（单次消费）→ 上限不足必须未命中。
  public static Dictionary<string, object> SelfTestPrefetch() {
    var checks = new Dictionary<string, object>();
    bool ok = true;
    string err = "";
    bool hit1 = false, miss2 = false, missCap = false;
    int controls = 0;
    try {
      IntPtr h = GetForegroundWindow();
      if (h == IntPtr.Zero) throw new HelperError("window_not_found", "当前没有前台窗口");
      int selfPid = Process.GetCurrentProcess().Id;
      var p1 = Prefetch(96);
      controls = p1.ContainsKey("controls") ? Convert.ToInt32(p1["controls"]) : 0;
      var s1 = Snapshot(h.ToInt64(), selfPid, 96, true, true);
      hit1 = s1.ContainsKey("fromPrefetch") && Convert.ToBoolean(s1["fromPrefetch"]);
      var s2 = Snapshot(h.ToInt64(), selfPid, 96, true, true);
      miss2 = !(s2.ContainsKey("fromPrefetch") && Convert.ToBoolean(s2["fromPrefetch"]));
      Prefetch(48);
      var s3 = Snapshot(h.ToInt64(), selfPid, 96, true, true);
      missCap = !(s3.ContainsKey("fromPrefetch") && Convert.ToBoolean(s3["fromPrefetch"]));
      ok = hit1 && miss2 && missCap;
    } catch (Exception ex) {
      ok = false;
      err = ex.Message;
    }
    checks["ok"] = ok;
    checks["hitOnce"] = hit1;
    checks["singleUseMiss"] = miss2;
    checks["capMiss"] = missCap;
    checks["controls"] = controls;
    if (err.Length > 0) checks["error"] = err;
    return checks;
  }

  public static Dictionary<string, object> Snapshot(long hwndArg, int selfPid, int maxControls, bool sinceSnapshot = true, bool usePrefetch = false) {
    EnableDpiAwareness();
    IntPtr h = hwndArg > 0 ? new IntPtr(hwndArg) : GetForegroundWindow();
    if (h == IntPtr.Zero) throw new HelperError("window_not_found", "当前没有前台窗口");
    int pid;
    GetWindowThreadProcessId(h, out pid);
    if (pid == selfPid) throw new HelperError("window_changed", "前台窗口属于桌面助手自身，拒绝采集");
    if (maxControls <= 0) maxControls = 96;
    if (maxControls > 128) maxControls = 128;
    if (usePrefetch) {
      var cached = TryTakePrefetch(h, maxControls);
      if (cached != null) return cached;
    }
    int epoch = ++SnapshotEpoch;
    var controls = new List<Dictionary<string, object>>();
    var diffRows = new List<DesktopDiff.DiffRow>();
    bool truncated = false;
    int visited = 0;
    var watch = Stopwatch.StartNew();

    var root = AutomationElement.FromHandle(h);
    AutomationElement firstGrid = null, firstText = null;
    CollectChildren(root, "r", "r", h, selfPid, maxControls, controls, diffRows, ref visited, ref truncated, watch, 0, ref firstGrid, ref firstText);

    lock (tokenLock) {
      if (Tokens.Count > 2000) {
        var old = new List<string>();
        long cutoff = DateTime.UtcNow.AddMinutes(-10).Ticks;
        foreach (var kv in Tokens) if (kv.Value.createdAt < cutoff) old.Add(kv.Key);
        foreach (string k in old) Tokens.Remove(k);
      }
    }

    try { if (Environment.GetEnvironmentVariable("MAXMA_UIA_NO_SIGNAL") != "1") UiaSignalHub.EnsureSubscription(h, root); } catch { }

    var winInfo = DescribeWindow(h);
    var bDict = winInfo["bounds"] as Dictionary<string, object>;
    string boundsStr = bDict != null ? (Convert.ToString(bDict["x"]) + "," + Convert.ToString(bDict["y"]) + "," + Convert.ToString(bDict["width"]) + "," + Convert.ToString(bDict["height"])) : "";
    string title = Convert.ToString(winInfo["title"]);
    long hKey = h.ToInt64();

    SnapshotHistory prev = null;
    bool hasPrev = History.TryGetValue(hKey, out prev);
    bool full = !sinceSnapshot || !hasPrev || prev.ConsecutiveDeltas >= 8;

    var res = new Dictionary<string, object> {
      { "window", winInfo }, { "epoch", epoch }, { "controls", controls },
      { "truncated", truncated }, { "elapsedMs", watch.ElapsedMilliseconds }
    };

    if (full) {
      lock (History) {
        if (History.Count > 32) History.Clear();
        History[hKey] = new SnapshotHistory { Rows = diffRows, ConsecutiveDeltas = 0, Title = title, Bounds = boundsStr };
      }
      res["fullSnapshot"] = true;
    } else {
      bool winCh = !string.Equals(prev.Title, title, StringComparison.Ordinal) || !string.Equals(prev.Bounds, boundsStr, StringComparison.Ordinal);
      var dr = DesktopDiff.Compute(prev.Rows, diffRows, winCh, 1350);
      prev.Rows = diffRows; prev.Title = title; prev.Bounds = boundsStr; prev.ConsecutiveDeltas++;
      res["fullSnapshot"] = false;
      res["delta"] = new Dictionary<string, object> {
        { "fullSnapshot", false }, { "unchanged", dr.Unchanged }, { "winChanged", dr.WinChanged },
        { "lines", dr.Lines }, { "added", dr.Added }, { "removed", dr.Removed }, { "changed", dr.Changed }, { "consecutive", prev.ConsecutiveDeltas }
      };
    }

    try {
      string tableSum = UiaPatterns.SummarizeTable(firstGrid, 460);
      if (!string.IsNullOrEmpty(tableSum)) res["tableSummary"] = tableSum;
      string docSum = UiaPatterns.ReadTextSummary(firstText, 360);
      if (!string.IsNullOrEmpty(docSum)) res["docText"] = docSum;
    } catch { }
    res["elapsedMs"] = watch.ElapsedMilliseconds; // 更新为含 pattern 摘要的最终快照总耗时
    return res;
  }
}

public sealed class HelperError : Exception {
  public string Code;
  public HelperError(string code, string message) : base(message) { Code = code; }
}
