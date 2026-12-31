// MaxmaHere DesktopHelper — Windows UIA / 原生确认 / TTS 播放常驻子进程。
// JSON Lines 协议：stdin 每行 { "id": <uint32>, "cmd": "<name>", ... }，stdout 每行响应 { id, ok, data|error, code }。
// 所有日志走 stderr，stdout 只写 UTF-8 无 BOM JSON，绝不混写日志。
// 部分 UIA 枚举思路借鉴 Opensky app/controls/windows-helper.cs（MIT, commit 20b21ac1b82d2a05b92a70ff3d1d26b76f81ac3a）。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Web.Script.Serialization;

public static class DesktopHelper {
  const string TtsOnlyAllowed = "ping|speak|speak-pcm-start|speak-pcm-chunk|speak-pcm-end|stop-speak|capture-start|capture-stop|panic-stop|exit";
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
  static readonly object WriteLock = new object();
  static StreamWriter writer;
  static TtsPlayer tts;
  static WasapiCapture capture;
  static string captureId;
  static volatile bool stopping;
  static bool ttsOnly;
  static readonly ManualResetEventSlim StdinClosed = new ManualResetEventSlim(false);

  static void Send(object value) {
    lock (WriteLock) {
      writer.WriteLine(Json.Serialize(value));
    }
  }

  static void EmitEvent(string eventName, Dictionary<string, object> extra) {
    var d = new Dictionary<string, object> { { "event", eventName } };
    if (extra != null) foreach (var kv in extra) d[kv.Key] = kv.Value;
    Send(d);
  }

  static object Arg(IDictionary<string, object> req, string key) {
    object v; return req.TryGetValue(key, out v) ? v : null;
  }

  static string StrArg(IDictionary<string, object> req, string key) {
    var v = Arg(req, key);
    return v == null ? "" : Convert.ToString(v);
  }

  static long LongArg(IDictionary<string, object> req, string key, long fallback = 0) {
    var v = Arg(req, key);
    if (v == null) return fallback;
    try { return Convert.ToInt64(v); } catch { return fallback; }
  }

  static int IntArg(IDictionary<string, object> req, string key, int fallback) {
    var v = Arg(req, key);
    if (v == null) return fallback;
    try { return Convert.ToInt32(v); } catch { return fallback; }
  }

  static double DoubleArg(IDictionary<string, object> req, string key) {
    var v = Arg(req, key);
    if (v == null) throw new HelperError("invalid_args", "缺少数值参数 " + key);
    try { return Convert.ToDouble(v); } catch { throw new HelperError("invalid_args", "非法数值参数 " + key); }
  }

  static bool BoolArg(IDictionary<string, object> req, string key, bool fallback) {
    var v = Arg(req, key);
    if (v == null) return fallback;
    try { return Convert.ToBoolean(v); } catch { return fallback; }
  }

  static double? NullableDoubleArg(IDictionary<string, object> req, string key) {
    var v = Arg(req, key);
    if (v == null) return null;
    try { return Convert.ToDouble(v); } catch { return null; }
  }

  public static int Main(string[] args) {
    UiaControls.EnableDpiAwareness();
    if (args != null) {
      foreach (string a in args) {
        if (a == "--self-test") return RunSelfTest();
        if (a == "--self-test-diff") return RunSelfTestDiff();
        if (a == "--self-test-signal") return RunSelfTestSignal();
        if (a == "--self-test-verify") return RunSelfTestVerify();
        if (a == "--self-test-prefetch") return RunSelfTestPrefetch();
        if (a == "--self-test-som") return RunSelfTestSom();
        if (a == "--tts-only") ttsOnly = true;
      }
    }
    writer = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)) { AutoFlush = true };
    var reader = new StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false));

    if (!ttsOnly) {
      DesktopSecurity.RegisterEventSink(delegate(string jsonLine) { lock (WriteLock) { writer.WriteLine(jsonLine); } });
      DesktopSecurity.EnsureHooksStarted();
    }

    tts = new TtsPlayer(delegate(Dictionary<string, object> ev) {
      Send(ev);
    });
    tts.Start();

    // 标准输入管道关闭（父进程崩溃/被杀）时自动退出，绝不残留孤儿助手。
    var stdinThread = new Thread(delegate() {
      try {
        string line;
        while (!stopping && (line = reader.ReadLine()) != null) {
          HandleLine(line);
        }
      } catch (Exception ex) {
        Console.Error.WriteLine("stdin loop end: " + ex.Message);
      } finally {
        stopping = true;
        StdinClosed.Set();
      }
    });
    stdinThread.IsBackground = true;
    // UIA 跨进程模式调用（Invoke/ValuePattern）在 STA + CLR COM 消息泵下走正常封送，避免 MTA 每次约 4s 的 RPC 超时等待
    stdinThread.SetApartmentState(ApartmentState.STA);
    stdinThread.Start();

    StdinClosed.Wait();
    StopCapture(captureId);
    try { UiaControls.CleanupSubscriptions(); } catch { }
    try { DesktopSecurity.StopHooks(); } catch { }
    try { if (tts != null) tts.Dispose(); } catch { }
    return 0;
  }

  static void StopCapture(string id) {
    if (capture == null || id != captureId) return;
    capture.Dispose();
    capture = null;
    captureId = null;
  }

  static object StartCapture(string id) {
    if (string.IsNullOrEmpty(id)) throw new HelperError("invalid_args", "缺少麦克风会话标识");
    StopCapture(captureId);
    captureId = id;
    capture = new WasapiCapture(
      pcm => EmitEvent("capture-pcm", new Dictionary<string, object> {
        { "captureId", id }, { "pcm", Convert.ToBase64String(pcm) }
      }),
      error => EmitEvent("capture-error", new Dictionary<string, object> {
        { "captureId", id }, { "error", error.Message }
      }));
    try { capture.WaitForInput(); }
    catch (Exception error) {
      StopCapture(id);
      string code = "mic_unavailable";
      uint hr = unchecked((uint)error.HResult);
      if (hr == 0x80070005) code = "mic_denied";
      else if (hr == 0x80070490) code = "mic_not_found";
      else if (hr == 0x8889000A) code = "mic_in_use";
      throw new HelperError(code, error.Message);
    }
    return new Dictionary<string, object> { { "sampleRate", WasapiCapture.SampleRate } };
  }

  static int RunSelfTestDiff() {
    writer = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)) { AutoFlush = true };
    var res = DesktopDiff.RunSelfTest();
    Send(res);
    object okObj = null;
    bool ok = res.TryGetValue("ok", out okObj) && okObj is bool && (bool)okObj;
    return ok ? 0 : 1;
  }

  static int RunSelfTestSignal() {
    writer = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)) { AutoFlush = true };
    var res = UiaSignalHub.SelfTestLeakAndSilent();
    Send(res);
    object okObj2 = null;
    bool ok = res.TryGetValue("ok", out okObj2) && okObj2 is bool && (bool)okObj2;
    return ok ? 0 : 1;
  }

  static int RunSelfTestVerify() {
    writer = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)) { AutoFlush = true };
    var res = UiaVerify.SelfTest();
    Send(res);
    object okObj = null;
    bool ok = res.TryGetValue("ok", out okObj) && okObj is bool && (bool)okObj;
    return ok ? 0 : 1;
  }

  static int RunSelfTestPrefetch() {
    writer = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)) { AutoFlush = true };
    var res = UiaControls.SelfTestPrefetch();
    Send(res);
    object okObj = null;
    bool ok = res.TryGetValue("ok", out okObj) && okObj is bool && (bool)okObj;
    return ok ? 0 : 1;
  }

  static int RunSelfTestSom() {
    writer = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)) { AutoFlush = true };
    var res = UiaControls.SelfTestNumbers();
    Send(res);
    object okObj = null;
    bool ok = res.TryGetValue("ok", out okObj) && okObj is bool && (bool)okObj;
    return ok ? 0 : 1;
  }

  static int RunSelfTest() {
    writer = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)) { AutoFlush = true };
    var info = new Dictionary<string, object>();
    try {
      var snap = UiaControls.Snapshot(0, Process.GetCurrentProcess().Id, 8);
      info["uiaAvailable"] = true;
      info["foreground"] = snap["window"];
      info["selfTestControls"] = snap["controls"];
    } catch (Exception ex) {
      info["uiaAvailable"] = false;
      info["uiaError"] = ex.Message;
    }
    // 列出系统注册的声库令牌名（仅登记信息，不调用缺失的系统引擎）；实际发声由随包 Piper 引擎完成。
    var tokens = new List<string>();
    try {
      using (var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Speech\Voices\Tokens")) {
        if (key != null) {
          foreach (string name in key.GetSubKeyNames()) {
            using (var sub = key.OpenSubKey(name)) {
              string label = sub != null ? Convert.ToString(sub.GetValue(null)) : name;
              tokens.Add(label + " [" + name + "]");
            }
          }
        }
      }
    } catch { }
    bool hotkeyOk = true;
    try {
      var hk = DesktopSecurity.HotkeySelfTest();
      info["hotkey"] = hk;
      object hkOkObj;
      hotkeyOk = hk.TryGetValue("ok", out hkOkObj) && hkOkObj is bool && (bool)hkOkObj;
    } catch (Exception ex2) {
      hotkeyOk = false;
      info["hotkey"] = new Dictionary<string, object> { { "ok", false }, { "error", ex2.Message } };
    }
    info["ok"] = true;
    info["hotkeySelfTest"] = hotkeyOk;
    info["version"] = 1;
    info["ttsOnly"] = ttsOnly;
    info["systemSpeechTokens"] = tokens;
    info["systemSpeechEngineDirExists"] = Directory.Exists(@"C:\Windows\Speech_OneCore\Engines") || Directory.Exists(@"C:\Windows\Speech\Engines");
    info["activeTtsEngine"] = "piper-wav-winmm";
    info["sapiDesktopReady"] = info["systemSpeechEngineDirExists"];
    Send(info);
    return hotkeyOk ? 0 : 1;
  }

  static void HandleLine(string line) {
    if (string.IsNullOrWhiteSpace(line)) return;
    Dictionary<string, object> req;
    try {
      req = Json.Deserialize<Dictionary<string, object>>(line);
    } catch {
      Send(new Dictionary<string, object> { { "id", null }, { "ok", false }, { "code", "invalid_args" }, { "error", "invalid JSON line" } });
      return;
    }
    object idObj = Arg(req, "id");
    string cmd = StrArg(req, "cmd");
    try {
      if (ttsOnly && !Array.Exists(TtsOnlyAllowed.Split('|'), delegate(string x) { return x == cmd; })) {
        Send(new Dictionary<string, object> { { "id", idObj }, { "ok", false }, { "code", "unauthorized" }, { "error", "helper 以 --tts-only 启动，拒绝非朗读命令" } });
        return;
      }
      if (cmd == "confirm-native") {
        // 原生确认弹窗在独立线程等待，stdin 线程继续响应 ping/panic-stop/状态查询；响应按同一 id 异步回传
        object cid = idObj;
        string cTitle = StrArg(req, "title"), cSummary = StrArg(req, "actionSummary"), cKind = StrArg(req, "kind");
        var ct = new Thread(delegate() {
          try {
            var cd = DesktopSecurity.ConfirmNative(cTitle, cSummary, cKind);
            Send(new Dictionary<string, object> { { "id", cid }, { "ok", true }, { "data", cd } });
          } catch (HelperError he) {
            Send(new Dictionary<string, object> { { "id", cid }, { "ok", false }, { "code", he.Code }, { "error", he.Message } });
          } catch (Exception ex) {
            Send(new Dictionary<string, object> { { "id", cid }, { "ok", false }, { "code", "command_failed" }, { "error", ex.Message } });
          }
        });
        ct.IsBackground = true;
        ct.Start();
        return;
      }
      object data = Execute(cmd, req);
      if (cmd == "exit") {
        Send(new Dictionary<string, object> { { "id", idObj }, { "ok", true }, { "data", data } });
        stopping = true;
        StdinClosed.Set();
        return;
      }
      Send(new Dictionary<string, object> { { "id", idObj }, { "ok", true }, { "data", data } });
    } catch (HelperError he) {
      Send(new Dictionary<string, object> { { "id", idObj }, { "ok", false }, { "code", he.Code }, { "error", he.Message } });
    } catch (Exception ex) {
      Send(new Dictionary<string, object> { { "id", idObj }, { "ok", false }, { "code", "command_failed" }, { "error", ex.Message } });
    }
  }

  // 可校验动作：执行后等首个可观测量变化（前台窗口 / 焦点 / 结构变化计数）。type/scroll/maximize 的生效维度 UIA 未必发事件，不入列避免误报。
  static readonly string[] VerifyCmds = new string[] { "invoke", "click", "press", "open_app", "focus" };

  // 保留 invoke 原来两段等待的总预算，合并为一次事件驱动校验。
  static int DefaultVerifyMs(string cmd) {
    switch (cmd) {
      case "open_app": return 700;
      case "invoke": return 340;
      default: return 150;
    }
  }

  static object Execute(string cmd, IDictionary<string, object> req) {
    int verifyMs = Array.IndexOf(VerifyCmds, cmd) >= 0 ? IntArg(req, "verifyMs", DefaultVerifyMs(cmd)) : 0;
    long expectedWindow = LongArg(req, "expectedWindow");
    string expectVisible = cmd == "invoke" ? StrArg(req, "expectVisible") : null;
    bool waitForControl = !string.IsNullOrWhiteSpace(expectVisible);
    UiaVerify.State before = null;
    if (waitForControl) {
      UiaControls.TokenEntry token;
      if (expectVisible.Length > 96) throw new HelperError("invalid_args", "expectVisible 不能超过 96 字符");
      if (!UiaControls.TryLookupToken(StrArg(req, "targetId"), out token)) throw new HelperError("stale_target", "控件编号已失效");
      if (expectedWindow > 0 && expectedWindow != token.hwnd) throw new HelperError("window_changed", "目标控件不在预期窗口");
      expectedWindow = token.hwnd;
      if (Environment.GetEnvironmentVariable("MAXMA_UIA_NO_SIGNAL") != "1") UiaSignalHub.EnsureSubscription(new IntPtr(expectedWindow));
      before = UiaVerify.Capture(expectedWindow, false);
    } else if (verifyMs > 0) {
      before = UiaVerify.Capture(expectedWindow, cmd != "focus" && cmd != "open_app");
    }
    object result = ExecuteRaw(cmd, req);
    if (waitForControl) {
      var action = (Dictionary<string, object>)result;
      var postcondition = UiaVerify.WaitForVisibleControl(before, expectVisible, Math.Max(1, Math.Min(800, verifyMs)));
      action["postcondition"] = postcondition;
      action["waitMs"] = postcondition["ms"];
    } else if (before != null) {
      var d = result as Dictionary<string, object>;
      if (d != null) {
        // Focus 已用 Win32 核对目标 HWND，同一个前台窗口无需再等一次变化。
        bool focused = cmd == "focus" && d.ContainsKey("focused") && (bool)d["focused"];
        var verification = UiaVerify.WaitChanged(before, focused ? 0 : verifyMs);
        d["verify"] = verification;
        if (cmd == "invoke") d["waitMs"] = verification["ms"];
      }
    }
    return result;
  }

  static object ExecuteRaw(string cmd, IDictionary<string, object> req) {
    switch (cmd) {
      case "ping":
        return new Dictionary<string, object> { { "pidsafe", true }, { "version", 1 }, { "ttsOnly", ttsOnly }, { "pid", Process.GetCurrentProcess().Id }, { "hotkeyHooks", DesktopSecurity.HooksActive }, { "hotkeyCombo", DesktopSecurity.HotkeyComboName() } };
      case "hotkey-set":
        DesktopSecurity.ConfigureHotkey(BoolArg(req, "enabled", true), IntArg(req, "vk", 0x20), BoolArg(req, "ctrl", true), BoolArg(req, "alt", true), BoolArg(req, "shift", false), BoolArg(req, "win", false));
        return new Dictionary<string, object> { { "combo", DesktopSecurity.HotkeyComboName() }, { "hooksActive", DesktopSecurity.HooksActive } };
      case "focus":
        return UiaControls.Focus(StrArg(req, "processName"), StrArg(req, "title"), LongArg(req, "hwnd"));
      case "navigate_folder":
        return DesktopActions.NavigateFolder(LongArg(req, "expectedWindow"), StrArg(req, "folderPath"));
      case "prefetch":
        // 语音起说时预热：提前采集一次前台窗口快照放进缓存，下一句语音的 desktop_observe 直接用（单次消费 + 时效校验）
        return UiaControls.Prefetch(IntArg(req, "maxControls", 96));
      case "snapshot": {
        int excludePid = IntArg(req, "excludePid", Process.GetCurrentProcess().Id);
        IntPtr targetH = DesktopActions.ResolveTargetWindow(LongArg(req, "hwnd"), excludePid);
        int maxControls = IntArg(req, "maxControls", 96);
        if (req.ContainsKey("exactName")) return UiaControls.SnapshotExact(targetH, StrArg(req, "exactName"), Process.GetCurrentProcess().Id, maxControls);
        bool sinceSnap = true;
        if (req.ContainsKey("sinceSnapshot") && req["sinceSnapshot"] != null) { try { sinceSnap = Convert.ToBoolean(req["sinceSnapshot"]); } catch { } }
        bool usePrefetch = false;
        if (req.ContainsKey("usePrefetch") && req["usePrefetch"] != null) { try { usePrefetch = Convert.ToBoolean(req["usePrefetch"]); } catch { } }
        return UiaControls.Snapshot(targetH.ToInt64(), excludePid, maxControls, sinceSnap, usePrefetch);
      }
      case "signal-cleanup":
        UiaSignalHub.Cleanup();
        return new Dictionary<string, object> { { "cleaned", true } };
      case "wait-change":
        return UiaSignalHub.WaitForChange(IntArg(req, "ms", 200));
      case "invoke":
        return DesktopActions.Invoke(StrArg(req, "targetId"), LongArg(req, "expectedWindow"));
      case "click": {
        string ctid = StrArg(req, "targetId");
        bool hasPoint = req.ContainsKey("x") && req.ContainsKey("y") && req["x"] != null && req["y"] != null;
        // 带控件编号（targetId）且没给坐标：直接按编号解析控件中心去点（截图标注/SOM 用法）；老路径给 x,y 不变
        if (!string.IsNullOrEmpty(ctid) && !hasPoint) return DesktopActions.ClickByTarget(ctid, StrArg(req, "button"), LongArg(req, "expectedWindow"));
        return DesktopActions.Click(DoubleArg(req, "x"), DoubleArg(req, "y"), StrArg(req, "button"), LongArg(req, "expectedWindow"));
      }
      case "scroll":
        return DesktopActions.Scroll(NullableDoubleArg(req, "x"), NullableDoubleArg(req, "y"), IntArg(req, "delta", 120), LongArg(req, "expectedWindow"));
      case "type":
        return DesktopActions.TypeText(StrArg(req, "text"), StrArg(req, "targetId"), LongArg(req, "expectedWindow"));
      case "press": {
        object keysObj = Arg(req, "keys");
        var list = new List<string>();
        var arr = keysObj as System.Collections.IEnumerable;
        if (arr != null) foreach (object k in arr) if (k != null) list.Add(Convert.ToString(k));
        return DesktopActions.Press(list.ToArray(), LongArg(req, "expectedWindow"));
      }
      case "maximize":
      case "restore":
        return DesktopActions.WindowState(cmd, LongArg(req, "hwnd", LongArg(req, "expectedWindow")));
      case "open_app":
        return DesktopActions.OpenApp(StrArg(req, "exeName"));
      case "screenshot":
        return DesktopActions.Screenshot(StrArg(req, "target"), IntArg(req, "maxWidth", 1400), LongArg(req, "hwnd"), BoolArg(req, "annotate", false));
      case "confirm-native":
        return DesktopSecurity.ConfirmNative(StrArg(req, "title"), StrArg(req, "actionSummary"), StrArg(req, "kind"));
      case "speak":
        if (req.ContainsKey("wavPath")) {
          string p = StrArg(req, "wavPath");
          if (string.IsNullOrEmpty(p) || !File.Exists(p)) throw new HelperError("asr_failed", "朗读 WAV 不存在");
          return tts.Enqueue(p, StrArg(req, "tag"));
        }
        throw new HelperError("tts_unavailable", "请通过 wavPath 传入本地合成 WAV（Piper 引擎由主进程调度）");
      case "speak-pcm-start":
        return tts.BeginStream(StrArg(req, "streamId"), StrArg(req, "tag"), IntArg(req, "sampleRate", 22050), IntArg(req, "channels", 1), IntArg(req, "bits", 16));
      case "speak-pcm-chunk":
        return tts.FeedStream(StrArg(req, "streamId"), StrArg(req, "dataBase64"));
      case "speak-pcm-end":
        return tts.EndStream(StrArg(req, "streamId"));
      case "stop-speak":
        return tts.StopAll();
      case "capture-start":
        if (!ttsOnly) throw new HelperError("invalid_action", "麦克风需由语音助手管理");
        return StartCapture(StrArg(req, "captureId"));
      case "capture-stop":
        if (!ttsOnly) throw new HelperError("invalid_action", "麦克风需由语音助手管理");
        StopCapture(StrArg(req, "captureId"));
        return new Dictionary<string, object> { { "stopped", true } };
      case "panic-stop":
        StopCapture(captureId);
        tts.StopAll();
        return DesktopSecurity.PanicRelease();
      case "exit":
        return new Dictionary<string, object> { { "bye", true } };
      default:
        throw new HelperError("invalid_action", "未实现的命令: " + cmd);
    }
  }
}
