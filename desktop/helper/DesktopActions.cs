// DesktopActions.cs — 原生桌面动作：UIA 原生模式优先（Invoke/Toggle/ValuePattern），坐标/SendInput 仅兜底。
// C# 5 语法；编译进 desktop-helper.exe，仅在非 --tts-only 模式可被调用。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

public static class DesktopActions {
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr hWnd, out int lpdwProcessId);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out UiaControls.RECT lpRect);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

  const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
  const uint MOUSEEVENTF_LEFTDOWN = 0x02, MOUSEEVENTF_LEFTUP = 0x04, MOUSEEVENTF_RIGHTDOWN = 0x08, MOUSEEVENTF_RIGHTUP = 0x10;
  const uint MOUSEEVENTF_WHEEL = 0x0800, KEYEVENTF_UNICODE = 0x0004, KEYEVENTF_KEYUP = 0x0002;
  static readonly UIntPtr ExtraInfoTag = new UIntPtr(0x4D58554D);
  static readonly CacheRequest TargetProperties = MakeTargetProperties();

  static CacheRequest MakeTargetProperties() {
    var cache = new CacheRequest();
    cache.Add(AutomationElement.NameProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
    cache.Add(AutomationElement.IsOffscreenProperty);
    return cache;
  }

  public static IntPtr ResolveTargetWindow(long hwndArg, int excludePid) {
    UiaControls.EnableDpiAwareness();
    if (hwndArg > 0) return new IntPtr(hwndArg);
    int selfHelperPid = Process.GetCurrentProcess().Id;
    IntPtr fg = GetForegroundWindow();
    int fgPid = 0;
    GetWindowThreadProcessId(fg, out fgPid);
    if (fg != IntPtr.Zero && fgPid != excludePid && fgPid != selfHelperPid && (excludePid > 0 || selfHelperPid > 0)) {
      var fgw = UiaControls.DescribeWindow(fg);
      if (!string.IsNullOrWhiteSpace(Convert.ToString(fgw["title"]))) return fg;
    }
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr lp) {
      if (!IsWindowVisible(h)) return true;
      int pid = 0;
      GetWindowThreadProcessId(h, out pid);
      if (pid == selfHelperPid || (pid == excludePid && excludePid > 0)) return true;
      var box = new UiaControls.RECT();
      GetWindowRect(h, out box);
      if ((box.Right - box.Left) < 40 || (box.Bottom - box.Top) < 40) return true;
      var w = UiaControls.DescribeWindow(h);
      string title = Convert.ToString(w["title"]);
      if (string.IsNullOrWhiteSpace(title)) return true;
      found = h;
      return false;
    }, IntPtr.Zero);
    if (found != IntPtr.Zero) return found;
    throw new HelperError("window_not_found", "未找到可观察的非 Maxma 目标窗口");
  }

  static void EnsureForeground(long expectedWindow) {
    if (expectedWindow <= 0) return;
    IntPtr fg = GetForegroundWindow();
    if (fg.ToInt64() != expectedWindow) {
      throw new HelperError("window_changed", "前台窗口与 expectedWindow 不符（当前 hwnd=" + fg.ToInt64() + "），拒绝执行以防误点");
    }
  }

  public static Dictionary<string, object> NavigateFolder(long hwnd, string folderPath) {
    return ExplorerNavigation.Navigate(hwnd, folderPath, delegate { EnsureForeground(hwnd); });
  }

  static AutomationElement MatchAtObservedPoint(UiaControls.TokenEntry entry) {
    IntPtr hwnd = new IntPtr(entry.hwnd);
    if (GetForegroundWindow() != hwnd) return null;
    var point = new POINT { X = (int)Math.Round(entry.x + entry.width / 2), Y = (int)Math.Round(entry.y + entry.height / 2) };
    try {
      if (GetAncestor(WindowFromPoint(point), 2) != hwnd) return null;
      AutomationElement hit;
      using (TargetProperties.Activate()) hit = AutomationElement.FromPoint(new System.Windows.Point(point.X, point.Y));
      if (hit == null || !SameRuntimeId(hit.GetRuntimeId(), entry.runtimeId) ||
          GetAncestor(WindowFromPoint(point), 2) != hwnd) return null;
      return hit;
    } catch { return null; }
  }

  static bool SameRuntimeId(int[] left, int[] right) {
    if (left == null || right == null || left.Length != right.Length) return false;
    for (int i = 0; i < left.Length; i++) if (left[i] != right[i]) return false;
    return true;
  }

  static AutomationElement ResolveElement(string targetId, out UiaControls.TokenEntry entry) {
    if (string.IsNullOrEmpty(targetId)) throw new HelperError("invalid_args", "缺少 targetId");
    // targetId 既可以是 16 位语义 id，也可以是 observe 表/截图上的控件编号（编号→语义 id 由 UiaControls 统一解析）
    if (!UiaControls.TryLookupToken(targetId, out entry)) throw new HelperError("stale_target", "控件编号/令牌不存在或助手已重启，请重新 desktop_observe");
    if ((DateTime.UtcNow.Ticks - entry.createdAt) > TimeSpan.FromMinutes(15).Ticks) throw new HelperError("stale_target", "控件 token 已过期，请重新 desktop_observe");
    UiaControls.EnableDpiAwareness();
    AutomationElement root = null;
    var condition = new PropertyCondition(AutomationElement.RuntimeIdProperty, entry.runtimeId);
    AutomationElement el = MatchAtObservedPoint(entry);
    bool cached = true;
    if (el == null) {
      root = AutomationElement.FromHandle(new IntPtr(entry.hwnd));
      if (root == null) throw new HelperError("stale_target", "控件所属窗口句柄已失效");
      try {
        using (TargetProperties.Activate()) el = root.FindFirst(TreeScope.Descendants, condition);
      } catch {
        cached = false;
        el = root.FindFirst(TreeScope.Descendants, condition);
      }
    }
    if (el == null) throw new HelperError("stale_target", "UIA 控件已消失，请重新观察");
    var props = cached ? el.Cached : el.Current;
    string curName = props.Name ?? "";
    System.Windows.Rect box = props.BoundingRectangle;
    bool wasOffscreen = false;
    try { wasOffscreen = props.IsOffscreen; } catch { }
    if (box.IsEmpty || box.Width < 1) wasOffscreen = true;
    if (wasOffscreen) {
      // 离屏/滚动折叠控件先用 UIA ScrollItemPattern 滚入可视区，不盲移鼠标滚轮
      object spObj;
      if (el.TryGetCurrentPattern(ScrollItemPattern.Pattern, out spObj)) {
        try { ((ScrollItemPattern)spObj).ScrollIntoView(); } catch { }
        Thread.Sleep(80);
        try { el = (root ?? AutomationElement.FromHandle(new IntPtr(entry.hwnd))).FindFirst(TreeScope.Descendants, condition); }
        catch (ElementNotAvailableException) { el = null; }
        if (el == null) throw new HelperError("stale_target", "控件滚入视野后已失效，请重新观察");
        curName = el.Current.Name ?? "";
        box = el.Current.BoundingRectangle;
      }
    }
    double cx = box.X + box.Width / 2, cy = box.Y + box.Height / 2;
    double oldCx = entry.x + entry.width / 2, oldCy = entry.y + entry.height / 2;
    if (!string.Equals(curName.Trim(), entry.name.Trim(), StringComparison.Ordinal) || box.IsEmpty || box.Width < 1 ||
        (!wasOffscreen && (Math.Abs(cx - oldCx) > 24 || Math.Abs(cy - oldCy) > 24))) {
      throw new HelperError("stale_target", "控件名称或位置已变化（或滚入后不可见），拒绝操作旧坐标");
    }
    if (wasOffscreen) { entry.x = box.X; entry.y = box.Y; entry.width = box.Width; entry.height = box.Height; }
    return el;
  }

  public static Dictionary<string, object> Invoke(string targetId, long expectedWindow) {
    // 原生 UIA Pattern 按目标窗口子树内 RuntimeId 点对点调用，不注入鼠标键盘，真人切窗不影响定位（坐标类写操作仍保留 EnsureForeground 守卫）
    var swInv = System.Diagnostics.Stopwatch.StartNew();
    UiaControls.TokenEntry entry;
    AutomationElement el = ResolveElement(targetId, out entry);
    long resolveMs = swInv.ElapsedMilliseconds;
    var swGet = System.Diagnostics.Stopwatch.StartNew();
    string patternUsed = "";
    object pat;
    long invokeCallMs = 0, getPatMs = 0;
    if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) {
      getPatMs = swGet.ElapsedMilliseconds;
      var swDo = System.Diagnostics.Stopwatch.StartNew();
      ((InvokePattern)pat).Invoke();
      invokeCallMs = swDo.ElapsedMilliseconds;
      patternUsed = "invoke";
    }
    else if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) { ((TogglePattern)pat).Toggle(); patternUsed = "toggle"; }
    else if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) { ((SelectionItemPattern)pat).Select(); patternUsed = "select"; }
    else if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) {
      ExpandCollapsePattern ec = (ExpandCollapsePattern)pat;
      if (ec.Current.ExpandCollapseState == ExpandCollapseState.Expanded) ec.Collapse(); else ec.Expand();
      patternUsed = "expand-collapse";
    } else throw new HelperError("unsupported_desktop", "该控件不支持 Invoke/Toggle/Select 原生模式，可改用 click 坐标兜底");

    return new Dictionary<string, object> {
      { "invoked", true }, { "pattern", patternUsed }, { "targetId", targetId },
      { "resolveMs", resolveMs }, { "getPatMs", getPatMs }, { "invokeCallMs", invokeCallMs }, { "waitMs", 0L },
      { "window", UiaControls.DescribeWindow(new IntPtr(entry.hwnd)) }
    };
  }

  static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
    INPUT i = new INPUT();
    i.type = INPUT_KEYBOARD;
    i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; i.u.ki.dwExtraInfo = ExtraInfoTag;
    return i;
  }

  static INPUT MouseInput(uint flags, uint data) {
    INPUT i = new INPUT();
    i.type = INPUT_MOUSE;
    i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; i.u.mi.dwExtraInfo = ExtraInfoTag;
    return i;
  }

  public static Dictionary<string, object> Click(double x, double y, string button, long expectedWindow) {
    EnsureForeground(expectedWindow);
    UiaControls.EnableDpiAwareness();
    if (!SetCursorPos((int)Math.Round(x), (int)Math.Round(y))) throw new HelperError("command_failed", "SetCursorPos 失败");
    Thread.Sleep(15);
    uint down = button == "right" ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
    uint up = button == "right" ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;
    SendInput(1, new[] { MouseInput(down, 0) }, Marshal.SizeOf(typeof(INPUT)));
    Thread.Sleep(18);
    SendInput(1, new[] { MouseInput(up, 0) }, Marshal.SizeOf(typeof(INPUT)));
    return new Dictionary<string, object> { { "clicked", true }, { "x", x }, { "y", y }, { "button", button == "right" ? "right" : "left" } };
  }

  // 按控件编号/token 点中心（截图标注 SoM 的主用法：只给编号，不让模型换算坐标）。
  // 走和 invoke 同一套 ResolveElement 校验（名称/位置漂移即 stale_target），真实鼠标点中心，仍是坐标类写操作。
  public static Dictionary<string, object> ClickByTarget(string targetId, string button, long expectedWindow) {
    EnsureForeground(expectedWindow);
    UiaControls.TokenEntry entry;
    AutomationElement el = ResolveElement(targetId, out entry);
    System.Windows.Rect box = el.Current.BoundingRectangle;
    if (box.IsEmpty || box.Width < 1 || box.Height < 1) throw new HelperError("stale_target", "控件已不可见，请重新 desktop_observe");
    double cx = box.X + box.Width / 2, cy = box.Y + box.Height / 2;
    var r = Click(cx, cy, button, expectedWindow);
    r["targetId"] = targetId;
    r["method"] = "uia-center";
    return r;
  }

  public static Dictionary<string, object> Scroll(double? x, double? y, int delta, long expectedWindow) {
    EnsureForeground(expectedWindow);
    if (x.HasValue && y.HasValue) SetCursorPos((int)Math.Round(x.Value), (int)Math.Round(y.Value));
    int steps = (int)Math.Round(delta / 120.0);
    if (steps == 0) steps = delta >= 0 ? 1 : -1;
    steps = Math.Max(-8, Math.Min(8, steps));
    INPUT input = MouseInput(MOUSEEVENTF_WHEEL, unchecked((uint)(short)(steps * 120)));
    SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT)));
    return new Dictionary<string, object> { { "scrolled", true }, { "delta", steps * 120 } };
  }

  public static Dictionary<string, object> TypeText(string text, string targetId, long expectedWindow) {
    if (text == null) throw new HelperError("invalid_args", "缺少 text");
    if (text.Length > 4000) throw new HelperError("invalid_args", "单次输入超过 4000 字符上限");
    if (!string.IsNullOrEmpty(targetId)) {
      EnsureForeground(expectedWindow);
      UiaControls.TokenEntry entry;
      AutomationElement el = ResolveElement(targetId, out entry);
      object vp;
      if (el.TryGetCurrentPattern(ValuePattern.Pattern, out vp)) {
        try {
          el.SetFocus();
          ((ValuePattern)vp).SetValue(text);
          return new Dictionary<string, object> { { "typed", text.Length }, { "method", "uia-value-set" }, { "targetId", targetId } };
        } catch (Exception ex) {
          throw new HelperError("invalid_args", "目标输入控件为只读或不支持直接设值（请改用 click 聚焦编辑器后不带 targetId 输入）：" + ex.Message);
        }
      }
    }
    return TypeUnicode(text);
  }

  static Dictionary<string, object> TypeUnicode(string text) {
    var clean = new List<char>();
    foreach (char ch in text) {
      if (ch == '\0') continue;
      if (ch == '\n') clean.Add('\r');
      else if (ch >= 32 || ch == '\r' || ch == '\t') clean.Add(ch);
    }
    int inputSize = Marshal.SizeOf(typeof(INPUT));
    int sentChars = 0;
    for (int i = 0; i < clean.Count; i += 40) {
      int n = Math.Min(40, clean.Count - i);
      var batch = new List<INPUT>();
      for (int j = 0; j < n; j++) {
        char ch = clean[i + j];
        if (ch == '\r' || ch == '\t') {
          ushort vk = ch == '\r' ? (ushort)0x0D : (ushort)0x09;
          batch.Add(KeyInput(vk, 0, 0));
          batch.Add(KeyInput(vk, 0, KEYEVENTF_KEYUP));
        } else {
          batch.Add(KeyInput(0, (ushort)ch, KEYEVENTF_UNICODE));
          batch.Add(KeyInput(0, (ushort)ch, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
        }
      }
      uint ok = SendInput((uint)batch.Count, batch.ToArray(), inputSize);
      if (ok != batch.Count) throw new HelperError("outcome_unknown", "Unicode 输入部分未完成（结果未知，禁止盲重试）");
      sentChars += n;
      Thread.Sleep(6);
    }
    return new Dictionary<string, object> { { "typed", sentChars }, { "method", "sendinput-unicode" } };
  }

  static ushort VkOf(string key) {
    string k = (key ?? "").Trim().ToLowerInvariant();
    if (k == "enter" || k == "return") return 0x0D;
    if (k == "esc" || k == "escape") return 0x1B;
    if (k == "tab") return 0x09;
    if (k == "space") return 0x20;
    if (k == "backspace") return 0x08;
    if (k == "delete" || k == "del") return 0x2E;
    if (k == "home") return 0x24;
    if (k == "end") return 0x23;
    if (k == "pageup" || k == "pgup") return 0x21;
    if (k == "pagedown" || k == "pgdn") return 0x22;
    if (k == "up") return 0x26;
    if (k == "down") return 0x28;
    if (k == "left") return 0x25;
    if (k == "right") return 0x27;
    if (k == "ctrl" || k == "control") return 0x11;
    if (k == "alt") return 0x12;
    if (k == "shift") return 0x10;
    if (k == "win" || k == "meta" || k == "super") return 0x5B;
    if (k.Length == 1 && ((k[0] >= 'a' && k[0] <= 'z') || (k[0] >= '0' && k[0] <= '9'))) return (ushort)char.ToUpperInvariant(k[0]);
    if (k.Length >= 2 && k[0] == 'f') {
      int fn;
      if (int.TryParse(k.Substring(1), out fn) && fn >= 1 && fn <= 12) return (ushort)(0x70 + fn - 1);
    }
    throw new HelperError("invalid_args", "不在按键白名单内的键名: " + key);
  }

  public static Dictionary<string, object> Press(string[] keys, long expectedWindow) {
    if (keys == null || keys.Length == 0 || keys.Length > 4) throw new HelperError("invalid_args", "keys 需 1–4 个键");
    EnsureForeground(expectedWindow);
    bool hasCtrl = false, hasAlt = false;
    foreach (string raw in keys) { if ((raw ?? "").ToLowerInvariant().StartsWith("ctrl")) hasCtrl = true; if ((raw ?? "").ToLowerInvariant() == "alt") hasAlt = true; }
    var vks = new List<ushort>();
    foreach (string raw in keys) {
      ushort vk = VkOf(raw);
      if (vk == 0x2E && hasCtrl && hasAlt) throw new HelperError("invalid_args", "禁止组合 Ctrl+Alt+Delete");
      vks.Add(vk);
    }
    if (vks.Count > 1 && vks.Exists(vk => vk == 0x10 || vk == 0x11 || vk == 0x12 || vk == 0x5B || vk == 0x5C)) {
      var chord = new INPUT[vks.Count * 2];
      for (int i = 0; i < vks.Count; i++) {
        chord[i] = KeyInput(vks[i], 0, 0);
        chord[chord.Length - 1 - i] = KeyInput(vks[i], 0, KEYEVENTF_KEYUP);
      }
      int inputSize = Marshal.SizeOf(typeof(INPUT));
      uint sent = SendInput((uint)chord.Length, chord, inputSize);
      if (sent != chord.Length) {
        if (sent > 0) {
          var releases = new INPUT[vks.Count];
          Array.Copy(chord, vks.Count, releases, 0, releases.Length);
          SendInput((uint)releases.Length, releases, inputSize);
        }
        throw new HelperError(sent == 0 ? "command_failed" : "outcome_unknown", "快捷键未完整发送，请检查当前界面");
      }
      return new Dictionary<string, object> { { "pressed", string.Join("+", keys) } };
    }
    for (int i = 0; i < vks.Count; i++) SendInput(1, new[] { KeyInput(vks[i], 0, 0) }, Marshal.SizeOf(typeof(INPUT)));
    Thread.Sleep(20);
    for (int i = vks.Count - 1; i >= 0; i--) SendInput(1, new[] { KeyInput(vks[i], 0, KEYEVENTF_KEYUP) }, Marshal.SizeOf(typeof(INPUT)));
    return new Dictionary<string, object> { { "pressed", string.Join("+", keys) } };
  }

  public static Dictionary<string, object> WindowState(string kind, long hwnd) {
    if (hwnd <= 0) hwnd = GetForegroundWindow().ToInt64();
    if (hwnd <= 0) throw new HelperError("window_not_found", "缺少目标窗口 hwnd");
    ShowWindow(new IntPtr(hwnd), kind == "maximize" ? 3 : 9);
    Thread.Sleep(80);
    return UiaControls.DescribeWindow(new IntPtr(hwnd));
  }

  static readonly Dictionary<string, string> AppMap = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
    { "notepad.exe", "notepad.exe" }, { "calc.exe", "calc.exe" }, { "calculator.exe", "calculator.exe" },
    { "msedge.exe", "msedge.exe" }, { "explorer.exe", "explorer.exe" }
  };

  static void CollectVisibleWindows(out List<long> hwnds) {
    var list = new List<long>();
    EnumWindows(delegate(IntPtr h, IntPtr lp) {
      if (!IsWindowVisible(h)) return true;
      var box = new UiaControls.RECT();
      GetWindowRect(h, out box);
      if ((box.Right - box.Left) > 60 && (box.Bottom - box.Top) > 60) list.Add(h.ToInt64());
      return true;
    }, IntPtr.Zero);
    hwnds = list;
  }

  public static Dictionary<string, object> OpenApp(string exeName) {
    string resolved;
    if (string.IsNullOrEmpty(exeName) || !AppMap.TryGetValue(exeName, out resolved)) throw new HelperError("invalid_args", "open_app 不在白名单内");
    List<long> beforeHwnds;
    CollectVisibleWindows(out beforeHwnds);
    var beforeSet = new HashSet<long>(beforeHwnds);
    string baseName = resolved.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? resolved.Substring(0, resolved.Length - 4) : resolved;
    Process.Start(new ProcessStartInfo { FileName = resolved, UseShellExecute = true });

    long newHwnd = 0;
    for (int i = 0; i < 20 && newHwnd == 0; i++) {
      Thread.Sleep(200);
      List<long> nowHwnds;
      CollectVisibleWindows(out nowHwnds);
      foreach (long h in nowHwnds) {
        if (beforeSet.Contains(h)) continue;
        var w = UiaControls.DescribeWindow(new IntPtr(h));
        string pn = Convert.ToString(w["processName"]);
        string title = Convert.ToString(w["title"]);
        if (!string.IsNullOrEmpty(title) && (string.Equals(pn, baseName, StringComparison.OrdinalIgnoreCase) || string.Equals(pn, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase))) {
          newHwnd = h;
          break;
        }
      }
    }
    if (newHwnd > 0) {
      var foc = UiaControls.Focus("", "", newHwnd);
      return new Dictionary<string, object> { { "opened", resolved }, { "window", foc }, { "windowHwnd", foc["hwnd"] } };
    }
    IntPtr fg = GetForegroundWindow();
    return new Dictionary<string, object> { { "opened", resolved }, { "window", UiaControls.DescribeWindow(fg) } };
  }

  public static Dictionary<string, object> Screenshot(string target, int maxWidth, long hwnd, bool annotate = false) {
    UiaControls.EnableDpiAwareness();
    Rectangle rect;
    if (target == "window") {
      IntPtr h = hwnd > 0 ? new IntPtr(hwnd) : ResolveTargetWindow(0, 0);
      UiaControls.RECT r;
      if (!GetWindowRect(h, out r)) throw new HelperError("window_not_found", "无法读取窗口矩形");
      rect = new Rectangle(r.Left, r.Top, Math.Max(1, r.Right - r.Left), Math.Max(1, r.Bottom - r.Top));
    } else if (target == "allScreens") {
      rect = System.Windows.Forms.SystemInformation.VirtualScreen;
    } else {
      rect = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    }
    using (var bmp = new Bitmap(rect.Width, rect.Height, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(rect.X, rect.Y, 0, 0, new Size(rect.Width, rect.Height));
      int mw = maxWidth > 0 ? Math.Min(1920, Math.Max(640, maxWidth)) : 1400;
      Bitmap outBmp = bmp;
      if (bmp.Width > mw) {
        int oh = Math.Max(1, (int)Math.Round(bmp.Height * (mw / (double)bmp.Width)));
        outBmp = new Bitmap(mw, oh);
        using (var g2 = Graphics.FromImage(outBmp)) { g2.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g2.DrawImage(bmp, 0, 0, mw, oh); }
      }
      try {
        // 截图标注（SoM）：在压缩后的图上按控件编号画牌，编号与文本表同源；只标快照里有的控件
        int marked = 0;
        if (annotate) {
          try { marked = UiaControls.AnnotateScreenshot(outBmp, rect, hwnd, 64); } catch { marked = 0; }
        }
        using (var ms = new System.IO.MemoryStream()) {
          var enc = ImageCodecInfo.GetImageEncoders();
          ImageCodecInfo jpeg = null;
          foreach (var e in enc) if (e.MimeType == "image/jpeg") jpeg = e;
          var ps = new EncoderParameters(1);
          ps.Param[0] = new EncoderParameter(Encoder.Quality, 80L);
          outBmp.Save(ms, jpeg, ps);
          byte[] bytes = ms.ToArray();
          if (bytes.Length > 2.5 * 1024 * 1024) {
            ms.SetLength(0); ms.Position = 0;
            ps.Param[0] = new EncoderParameter(Encoder.Quality, 60L);
            outBmp.Save(ms, jpeg, ps);
            bytes = ms.ToArray();
          }
          return new Dictionary<string, object> {
            { "data", Convert.ToBase64String(bytes) }, { "width", outBmp.Width }, { "height", outBmp.Height },
            { "originX", rect.X }, { "originY", rect.Y }, { "mimeType", "image/jpeg" },
            { "annotated", annotate }, { "marked", marked }
          };
        }
      } finally {
        if (!object.ReferenceEquals(outBmp, bmp)) outBmp.Dispose();
      }
    }
  }
}
