using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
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
  [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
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

  // ---- 控件编号（SoM 的文本侧）：每个控件首次出现时分配「全局递增、永不复用」的短编号 ----
  // 为什么不每拍快照从 1 重排：模型手里可能还攥着上一拍/增量的编号，重排会让同一个数字在不同拍指向不同控件（误点）。
  // 全局递增后同一控件编号恒定、跨窗口也不冲突；旧编号对应的控件若已消失，解析时 Token 校验会返回 stale_target 而不是点到别的控件。
  const int MaxControlNo = 9999;
  static int nextControlNo = 0;
  static readonly Dictionary<string, int> NoByHwndId = new Dictionary<string, int>(StringComparer.Ordinal);
  static readonly Dictionary<int, string> IdByNo = new Dictionary<int, string>();
  static readonly object noLock = new object();

  public static int NumberFor(long hwnd, string id) {
    string key = hwnd.ToString() + ":" + id;
    lock (noLock) {
      int n;
      if (NoByHwndId.TryGetValue(key, out n)) return n;
      if (nextControlNo >= MaxControlNo) return 0; // 编号池用尽：该控件不编号，退回 16 位语义 id（老格式仍可用）
      n = ++nextControlNo;
      NoByHwndId[key] = n;
      IdByNo[n] = id;
      return n;
    }
  }

  public static bool TryResolveNumber(string s, out string id) {
    id = null;
    if (string.IsNullOrEmpty(s) || s.Length > 4) return false;
    for (int i = 0; i < s.Length; i++) if (s[i] < '0' || s[i] > '9') return false;
    int n;
    if (!int.TryParse(s, out n)) return false;
    lock (noLock) { return IdByNo.TryGetValue(n, out id); }
  }

  // targetId 既接受语义 id，也接受控件编号（桌面端与助手两侧都按这个规则解析）
  public static bool TryLookupToken(string targetId, out TokenEntry entry) {
    entry = null;
    if (string.IsNullOrEmpty(targetId)) return false;
    lock (tokenLock) { if (Tokens.TryGetValue(targetId, out entry)) return true; }
    string realId;
    if (!TryResolveNumber(targetId, out realId)) return false;
    lock (tokenLock) { return Tokens.TryGetValue(realId, out entry); }
  }

  // 最近一次快照的控件行（按窗口记，给截图标注复用：同一次 observe 的 snapshot 刚跑完，截图不必再采一遍 UIA 树）
  static long lastRowsHwnd = 0;
  static long lastRowsAtMs = 0;
  static List<Dictionary<string, object>> lastRows = null;
  static readonly object lastRowsLock = new object();

  static void RememberRows(long hwnd, Dictionary<string, object> snapshotResult) {
    var rows = snapshotResult != null && snapshotResult.ContainsKey("controls") ? snapshotResult["controls"] as List<Dictionary<string, object>> : null;
    if (rows == null) return;
    lock (lastRowsLock) { lastRowsHwnd = hwnd; lastRowsAtMs = PrefetchClock.ElapsedMilliseconds; lastRows = rows; }
  }

  public static List<Dictionary<string, object>> RecentRows(long hwnd, long maxAgeMs) {
    lock (lastRowsLock) {
      if (lastRows == null || lastRowsHwnd != hwnd) return null;
      long age = PrefetchClock.ElapsedMilliseconds - lastRowsAtMs;
      if (age < 0 || age > maxAgeMs) return null;
      return lastRows;
    }
  }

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
    if (!IsWindowVisible(h)) ShowWindow(h, 5); // SW_SHOW

    IntPtr fg = GetForegroundWindow();
    if (fg == h || (SetForegroundWindow(h) && GetForegroundWindow() == h)) {
      return FocusResult(h, h, false);
    }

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
    fg = UiaVerify.WaitForForeground(h, 90);
    // 兜底：AttachThreadInput 在前台是 IME 壳窗（TextInputHost）或刚隐藏启动的窗体时会被前台锁静默拒绝，
    // 此时退回 user32 的 SwitchToThisWindow（系统接管置前）——只在常规路径失败时走，并如实上报 focusFallback。
    bool usedFallback = false;
    if (fg != h) {
      try { SwitchToThisWindow(h, true); } catch { }
      usedFallback = true;
      fg = UiaVerify.WaitForForeground(h, 70);
    }
    return FocusResult(h, fg, usedFallback);
  }

  static Dictionary<string, object> FocusResult(IntPtr h, IntPtr fg, bool usedFallback) {
    var info = DescribeWindow(h);
    info["focused"] = fg == h;
    info["foregroundHwnd"] = fg.ToInt64();
    if (usedFallback) info["focusFallback"] = true;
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
    if (type == ControlType.HeaderItem) return "header"; // 列标题（DataGrid 等用 HeaderItem；Win11 资源管理器用 SplitButton，见下）
    if (type == ControlType.SplitButton) return "splitbtn"; // Win11 资源管理器列头「名称/修改日期」：以前没映射，列头消失只剩 4 个无主语的「筛选器下拉列表」按钮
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

  static readonly CacheRequest ObservationProperties = CreateObservationProperties(TreeScope.Children);
  static readonly CacheRequest ExactProperties = CreateObservationProperties(TreeScope.Element);

  public static Func<bool> VisibleControlProbe(long hwnd, string name) {
    var condition = new AndCondition(Automation.ControlViewCondition,
      new PropertyCondition(AutomationElement.NameProperty, name),
      new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
    AutomationElement root = null;
    return delegate {
      try {
        if (root == null) root = AutomationElement.FromHandle(new IntPtr(hwnd));
        return root.FindFirst(TreeScope.Descendants, condition) != null;
      } catch (ElementNotAvailableException) { return false; }
    };
  }

  static CacheRequest CreateObservationProperties(TreeScope scope) {
    var request = new CacheRequest { TreeScope = scope, TreeFilter = Automation.ControlViewCondition };
    request.Add(AutomationElement.ProcessIdProperty);
    request.Add(AutomationElement.ControlTypeProperty);
    request.Add(AutomationElement.NameProperty);
    request.Add(AutomationElement.BoundingRectangleProperty);
    request.Add(AutomationElement.IsOffscreenProperty);
    request.Add(AutomationElement.IsEnabledProperty);
    request.Add(AutomationElement.HasKeyboardFocusProperty);
    return request;
  }

  public static Dictionary<string, object> SnapshotExact(IntPtr hwnd, string name, int selfPid, int maxControls) {
    EnableDpiAwareness();
    if (string.IsNullOrWhiteSpace(name) || name.Length > 96) throw new HelperError("invalid_args", "exactName 需为 1–96 个字符的完整控件名称");
    long window = hwnd.ToInt64();
    int pid;
    GetWindowThreadProcessId(hwnd, out pid);
    if (pid == 0) throw new HelperError("window_not_found", "目标窗口已关闭");
    if (pid == selfPid) throw new HelperError("window_changed", "目标窗口属于桌面助手自身");
    int limit = maxControls <= 0 ? 96 : Math.Min(128, maxControls);
    var watch = Stopwatch.StartNew();
    var root = AutomationElement.FromHandle(hwnd);
    AutomationElementCollection matches;
    var condition = new AndCondition(Automation.ControlViewCondition, new PropertyCondition(AutomationElement.NameProperty, name));
    using (ExactProperties.Activate()) matches = root.FindAll(TreeScope.Descendants, condition);
    var rows = new List<Dictionary<string, object>>();
    bool truncated = false;
    foreach (AutomationElement element in matches) {
      if (rows.Count >= limit || watch.ElapsedMilliseconds > 1500) { truncated = true; break; }
      try {
        var properties = element.Cached;
        string role = RoleName(properties.ControlType);
        var box = properties.BoundingRectangle;
        if (role == null || properties.ProcessId == selfPid || box.IsEmpty || box.Width < 1 || box.Height < 1) continue;
        if (!string.Equals(properties.Name, name, StringComparison.Ordinal)) continue;
        int[] runtimeId = element.GetRuntimeId();
        if (runtimeId == null || runtimeId.Length == 0) continue;
        string id = MakeId("exact:" + window + ":" + string.Join(",", runtimeId));
        var row = new Dictionary<string, object> {
          { "id", id }, { "name", name }, { "role", role },
          { "x", box.X }, { "y", box.Y }, { "width", box.Width }, { "height", box.Height },
          { "centerX", box.X + box.Width / 2 }, { "centerY", box.Y + box.Height / 2 }
        };
        int number = NumberFor(window, id);
        if (number > 0) row["n"] = number;
        if (properties.IsOffscreen) row["offscreen"] = true;
        if (!properties.IsEnabled) row["disabled"] = true;
        if (properties.HasKeyboardFocus) row["focus"] = true;
        lock (tokenLock) {
          Tokens[id] = new TokenEntry {
            runtimeId = runtimeId, name = name, role = role, hwnd = hwnd.ToInt32(),
            x = box.X, y = box.Y, width = box.Width, height = box.Height, createdAt = DateTime.UtcNow.Ticks
          };
        }
        rows.Add(row);
      } catch (ElementNotAvailableException) { }
    }
    PruneTokens();
    return new Dictionary<string, object> {
      { "window", DescribeWindow(hwnd) }, { "epoch", ++SnapshotEpoch }, { "controls", rows },
      { "exactName", name }, { "truncated", truncated }, { "elapsedMs", watch.ElapsedMilliseconds }
    };
  }

  static void PruneTokens() {
    lock (tokenLock) {
      if (Tokens.Count <= 2000) return;
      var old = new List<string>();
      long cutoff = DateTime.UtcNow.AddMinutes(-10).Ticks;
      foreach (var kv in Tokens) if (kv.Value.createdAt < cutoff) old.Add(kv.Key);
      foreach (string id in old) Tokens.Remove(id);
    }
  }

  static AutomationElementCollection ReadChildren(AutomationElement parent) {
    try { return parent.GetUpdatedCache(ObservationProperties).CachedChildren; }
    catch { return null; }
  }

  static IEnumerable<AutomationElement> WalkChildren(AutomationElement parent) {
    var walker = TreeWalker.ControlViewWalker;
    AutomationElement node = null;
    try { node = walker.GetFirstChild(parent); } catch { }
    while (node != null) {
      yield return node;
      AutomationElement next = null;
      try { next = walker.GetNextSibling(node); } catch { }
      node = next;
    }
  }

  static void CollectChildren(AutomationElement parent, string parentSem, string parentDiff, IntPtr h, int selfPid, int maxControls,
      List<Dictionary<string, object>> rows, List<DesktopDiff.DiffRow> diffRows, ref int visited, ref bool truncated, Stopwatch watch, int depth,
      ref AutomationElement firstGrid, ref TextPattern firstText) {
    if (depth > 32 || controlsFull(rows.Count, maxControls) || watch.ElapsedMilliseconds > 1500) { truncated = true; return; }
    var nameCounts = new Dictionary<string, int>(StringComparer.Ordinal);
    var roleCounts = new Dictionary<string, int>(StringComparer.Ordinal);

    // 只缓存当前层，保留逐层遍历、控件视图和预算；下一次快照重新向 provider 读取。
    var children = ReadChildren(parent);
    IEnumerable<AutomationElement> nodes = children != null ? CachedChildren(children) : WalkChildren(parent);
    int sibGuard = 0;
    foreach (var node in nodes) {
      if (sibGuard++ >= 300 || rows.Count >= maxControls || visited >= 900 || watch.ElapsedMilliseconds > 1500) { truncated = true; break; }
      visited++;
      try {
        var properties = children != null ? node.Cached : node.Current;
        if (properties.ProcessId != selfPid) {
          ControlType ctype = properties.ControlType;
          if (firstGrid == null && (ctype == ControlType.DataGrid || ctype == ControlType.Table)) firstGrid = node;
          if (firstText == null && (ctype == ControlType.Edit || ctype == ControlType.Document)) {
            object pattern;
            if (node.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) firstText = (TextPattern)pattern;
          }
          // 滚动条内部按钮（「小幅度后滚/前滚」等）的本地化名字常和实际方向相反、而且只滚一行，是选错重灾区；
          // 滚动统一走 desktop_act scroll（delta±120×n），整棵滚动条子树跳过：不编号、不进增量、不占表预算。
          if (ctype == ControlType.ScrollBar) continue;
          string role = RoleName(ctype);
          string name = properties.Name ?? "";
          if (name.Length > 96) name = name.Substring(0, 96);
          var box = properties.BoundingRectangle;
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
            try { offscreen = properties.IsOffscreen; } catch { }
            bool disabled = false;
            try { disabled = !properties.IsEnabled; } catch { }
            bool focusedFlag = false;
            try { focusedFlag = properties.HasKeyboardFocus; } catch { }
            string id = MakeId("sem:" + h.ToInt64() + ":" + semKey);
            int ctrlNo = NumberFor(h.ToInt64(), id);
            var row = new Dictionary<string, object> {
              { "id", id }, { "name", name }, { "role", role },
              { "x", box.X }, { "y", box.Y }, { "width", box.Width }, { "height", box.Height },
              { "centerX", box.X + box.Width / 2 }, { "centerY", box.Y + box.Height / 2 }
            };
            if (ctrlNo > 0) row["n"] = ctrlNo;
            if (offscreen) row["offscreen"] = true;
            if (disabled) row["disabled"] = true;
            if (focusedFlag) row["focus"] = true;
            bool? state = null;
            bool selected = false, expanded = false, readOnly = false;
            string editVal = null;
            if (role == "checkbox") {
              object tog;
              if (node.TryGetCurrentPattern(TogglePattern.Pattern, out tog)) {
                try { state = ((TogglePattern)tog).Current.ToggleState == ToggleState.On; } catch { }
              }
            }
            // 选中态：单选/标签页/列表项/树项（如资源管理器当前视图、设置当前页）——已选中的不用再点
            if (role == "radio" || role == "tab" || role == "listitem" || role == "treeitem") {
              object sip;
              if (node.TryGetCurrentPattern(SelectionItemPattern.Pattern, out sip)) {
                try { selected = ((SelectionItemPattern)sip).Current.IsSelected; } catch { }
              }
            }
            // 展开态：下拉框/树项/菜单项
            if (role == "combobox" || role == "treeitem" || role == "menuitem") {
              object ecp;
              if (node.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out ecp)) {
                try { expanded = ((ExpandCollapsePattern)ecp).Current.ExpandCollapseState == ExpandCollapseState.Expanded; } catch { }
              }
            }
            if (role == "edit") {
              object vpObj;
              if (node.TryGetCurrentPattern(ValuePattern.Pattern, out vpObj)) {
                string val = "";
                try { val = ((ValuePattern)vpObj).Current.Value ?? ""; readOnly = ((ValuePattern)vpObj).Current.IsReadOnly; } catch { }
                if (val.Length > 120) val = val.Substring(0, 120);
                editVal = val;
                row["value"] = val;
              }
            }
            if (state.HasValue) row["state"] = state.Value;
            if (selected) row["selected"] = true;
            if (expanded) row["expanded"] = true;
            if (readOnly) row["readonly"] = true;
            // 状态摘要：文本表第 5 列、增量新增行共用同一套标记（顺序固定：勾选/选中/展开/禁用/只读/焦点/屏外）
            var flags = new List<string>();
            if (state.HasValue) flags.Add(state.Value ? "on" : "off");
            if (selected) flags.Add("sel");
            if (expanded) flags.Add("exp");
            if (disabled) flags.Add("dis");
            if (readOnly) flags.Add("ro");
            if (focusedFlag) flags.Add("foc");
            if (offscreen) flags.Add("out");
            string stateSummary = string.Join(",", flags.ToArray());
            string valForDiff = editVal != null ? editVal : "";
            if (stateSummary.Length > 0) valForDiff = valForDiff.Length > 0 ? (valForDiff + " [" + stateSummary + "]") : stateSummary;
            rows.Add(row);
            diffRows.Add(new DesktopDiff.DiffRow { Id = id, No = ctrlNo, Name = name, Role = role, Value = valForDiff, State = stateSummary, DiffKey = childDiff, SemKey = semKey, CenterX = box.X + box.Width / 2, CenterY = box.Y + box.Height / 2 });
            lock (tokenLock) {
              Tokens[id] = new TokenEntry {
                runtimeId = node.GetRuntimeId(), name = name, role = role, hwnd = h.ToInt32(),
                x = box.X, y = box.Y, width = box.Width, height = box.Height,
                createdAt = DateTime.UtcNow.Ticks
              };
            }
          }
          // 拆分类按钮（列头、带下拉箭头的主按钮）本身入表；其内部下拉箭头子按钮（「筛选器下拉列表」）不单独入表，避免无主语的重复噪音
          if (rows.Count < maxControls && ctype != ControlType.SplitButton) CollectChildren(node, semKey, childDiff, h, selfPid, maxControls, rows, diffRows, ref visited, ref truncated, watch, depth + 1, ref firstGrid, ref firstText);
        }
      } catch { }
    }
  }

  static IEnumerable<AutomationElement> CachedChildren(AutomationElementCollection children) {
    foreach (AutomationElement child in children) yield return child;
  }

  static bool controlsFull(int count, int max) { return count >= max; }

  // ---- observe 预取：语音起说时先采一次前台窗口快照；下一句 desktop_observe 若窗口未变/未超时/之后无结构变化则直接命中 ----
  sealed class PrefetchSlot {
    public Dictionary<string, object> Result;
    public long Hwnd;
    public string Title;
    public string Bounds;
    public long AtMs;
    public StructureChangeSignal Signal;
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
    var signal = UiaSignalHub.SubscriptionFor(slot.Hwnd);
    if (slot.Signal != null && !ReferenceEquals(signal, slot.Signal)) return null;
    if (signal != null && signal.ChangeCount > Math.Max(0, slot.SigCount)) return null;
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
    var signal = UiaSignalHub.SubscriptionFor(h.ToInt64());
    var slot = new PrefetchSlot {
      Result = res, Hwnd = h.ToInt64(), Title = WindowTitle(h), Bounds = BoundsKey(h),
      AtMs = PrefetchClock.ElapsedMilliseconds, Signal = signal, SigCount = signal == null ? -1 : signal.ChangeCount,
      MaxControls = maxControls > 0 ? Math.Min(maxControls, 128) : 96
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

  public static Dictionary<string, object> Snapshot(long hwndArg, int selfPid, int maxControls, bool sinceSnapshot = true, bool usePrefetch = false, bool recordHistory = true) {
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
      if (cached != null) { RememberRows(h.ToInt64(), cached); return cached; }
    }
    int epoch = ++SnapshotEpoch;
    var controls = new List<Dictionary<string, object>>();
    var diffRows = new List<DesktopDiff.DiffRow>();
    bool truncated = false;
    int visited = 0;
    var watch = Stopwatch.StartNew();

    var root = AutomationElement.FromHandle(h);
    AutomationElement firstGrid = null;
    TextPattern firstText = null;
    CollectChildren(root, "r", "r", h, selfPid, maxControls, controls, diffRows, ref visited, ref truncated, watch, 0, ref firstGrid, ref firstText);

    PruneTokens();

    if (Environment.GetEnvironmentVariable("MAXMA_UIA_NO_SIGNAL") != "1") UiaSignalHub.EnsureSubscription(h);

    var winInfo = DescribeWindow(h);
    var bDict = winInfo["bounds"] as Dictionary<string, object>;
    string boundsStr = bDict != null ? (Convert.ToString(bDict["x"]) + "," + Convert.ToString(bDict["y"]) + "," + Convert.ToString(bDict["width"]) + "," + Convert.ToString(bDict["height"])) : "";
    string title = Convert.ToString(winInfo["title"]);
    long hKey = h.ToInt64();

    SnapshotHistory prev = null;
    bool hasPrev = History.TryGetValue(hKey, out prev);
    bool full = !recordHistory || !sinceSnapshot || !hasPrev || prev.ConsecutiveDeltas >= 8;

    var res = new Dictionary<string, object> {
      { "window", winInfo }, { "epoch", epoch }, { "controls", controls },
      { "truncated", truncated }, { "elapsedMs", watch.ElapsedMilliseconds }
    };

    if (full) {
      // recordHistory=false（截图标注这类内部采集）不改写增量基线：否则模型下次拿增量会漏掉它没见过的变化
      if (recordHistory) {
        lock (History) {
          if (History.Count > 32) History.Clear();
          History[hKey] = new SnapshotHistory { Rows = diffRows, ConsecutiveDeltas = 0, Title = title, Bounds = boundsStr };
        }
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
    RememberRows(hKey, res);
    return res;
  }

  // ---- SoM 截图标注：把控件编号画到截图上（琥珀底黑字小牌，钉在控件左上角，不压住标题文字） ----
  // 编号与文本表同源（同一个 NumberFor），模型看字选控件、用号下指令。返回实际画上去的编号数。
  // 只标最近这次快照里的控件（优先复用刚采的行，没有才补采一次且不改增量基线）。
  public static int AnnotateScreenshot(Bitmap bmp, Rectangle capture, long hwnd, int maxControls) {
    int selfPid = Process.GetCurrentProcess().Id;
    IntPtr h = hwnd > 0 ? new IntPtr(hwnd) : GetForegroundWindow();
    if (h == IntPtr.Zero || capture.Width < 1 || capture.Height < 1) return 0;
    int wpid;
    GetWindowThreadProcessId(h, out wpid);
    if (wpid == selfPid) return 0;
    List<Dictionary<string, object>> rows = RecentRows(h.ToInt64(), 1500);
    if (rows == null) {
      try {
        var snap = Snapshot(h.ToInt64(), selfPid, maxControls > 0 ? maxControls : 64, false, false, false);
        rows = snap["controls"] as List<Dictionary<string, object>>;
      } catch { rows = null; }
    }
    if (rows == null || rows.Count == 0) return 0;
    float sx = bmp.Width / (float)capture.Width, sy = bmp.Height / (float)capture.Height;
    int marked = 0;
    using (var g = Graphics.FromImage(bmp)) {
      g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      using (var bg = new SolidBrush(Color.FromArgb(255, 208, 0)))
      using (var fg = new SolidBrush(Color.FromArgb(18, 18, 18)))
      using (var ring = new Pen(Color.FromArgb(18, 18, 18), 1.5f))
      using (var font = new Font("Segoe UI", 12f, FontStyle.Bold, GraphicsUnit.Pixel))
      using (var fmt = new StringFormat()) {
        fmt.Alignment = StringAlignment.Center;
        fmt.LineAlignment = StringAlignment.Center;
        foreach (var c in rows) {
          if (!c.ContainsKey("n") || !c.ContainsKey("x") || !c.ContainsKey("y")) continue;
          int n = Convert.ToInt32(c["n"]);
          if (n <= 0) continue;
          double left = Convert.ToDouble(c["x"]), top = Convert.ToDouble(c["y"]);
          if (left + 1 < capture.Left || left > capture.Right || top + 1 < capture.Top || top > capture.Bottom) continue;
          string label = n.ToString();
          SizeF ts = g.MeasureString(label, font);
          float w = Math.Max(17f, ts.Width + 5f), hh = 16f;
          // 牌子中心钉在控件左上角：一半压边、一半在外，控件自己的文字（按钮名/输入内容）完整可读
          float x = (float)((left - capture.Left) * sx), y = (float)((top - capture.Top) * sy);
          x = Math.Max(w / 2f + 1f, Math.Min(bmp.Width - w / 2f - 1f, x));
          y = Math.Max(hh / 2f + 1f, Math.Min(bmp.Height - hh / 2f - 1f, y));
          RectangleF box = new RectangleF(x - w / 2f, y - hh / 2f, w, hh);
          g.FillRectangle(bg, box);
          g.DrawRectangle(ring, box.X, box.Y, box.Width, box.Height);
          g.DrawString(label, font, fg, box, fmt);
          marked++;
        }
      }
    }
    return marked;
  }

  // --self-test-som：编号分配的纯逻辑自检（稳定/唯一/不误解析）
  public static Dictionary<string, object> SelfTestNumbers() {
    var checks = new Dictionary<string, object>();
    int a = NumberFor(424242L, "selftest-id-alpha");
    int a2 = NumberFor(424242L, "selftest-id-alpha");
    int b = NumberFor(424242L, "selftest-id-beta");
    string back;
    bool okStable = a > 0 && a == a2;
    bool okUnique = b > a;
    bool okResolve = TryResolveNumber(a.ToString(), out back) && back == "selftest-id-alpha";
    bool okOther = TryResolveNumber(b.ToString(), out back) && back == "selftest-id-beta";
    bool okReject = !TryResolveNumber("abc", out back) && !TryResolveNumber("12345", out back) && !TryResolveNumber("", out back) && !TryResolveNumber("9x", out back);
    bool okUnknownMiss = !TryResolveNumber("99999999", out back);
    bool ok = okStable && okUnique && okResolve && okOther && okReject && okUnknownMiss;
    checks["ok"] = ok;
    checks["stable"] = okStable; checks["unique"] = okUnique;
    checks["resolve"] = okResolve && okOther; checks["rejectInvalid"] = okReject; checks["unknownMiss"] = okUnknownMiss;
    checks["sample"] = new Dictionary<string, object> { { "alpha", a }, { "beta", b } };
    return checks;
  }
}

public sealed class HelperError : Exception {
  public string Code;
  public HelperError(string code, string message) : base(message) { Code = code; }
}
