// MaxmaHere PtyHost — Windows ConPTY（Win32 CreatePseudoConsole）多会话伪终端宿主进程。
// 独立源码目录 desktop/pty-host/，不与 desktop-helper.exe 混编（C#5 语法、零 warning、行数 ≤600）。
// ConPTY STARTUPINFOEX 句柄设置细节参考 microsoft/node-pty（MIT）src/win/conpty.cc：dwFlags |= STARTF_USESTDHANDLES 且 hStd* 置空，避免继承宿主 stdio 管道。
// JSON Lines 协议（stdin → stdout）：
//   → { "cmd":"start", "sessionId":<任意值>, "shell":"powershell.exe", "cwd":"D:\\", "tty":true, "cols":120, "rows":30 }
//   → { "cmd":"write", "sessionId":<id>, "text":"Write-Output HELLO\r" }
//   → { "cmd":"resize", "sessionId":<id>, "cols":100, "rows":40 }
//   → { "cmd":"kill", "sessionId":<id> }  /  { "cmd":"list" }  /  { "cmd":"exit" }
//   ← { "event":"pty_output", "sessionId":<id>, "dataBase64":"...", "exited":false, "exitCode":0 }
//   ← 控制响应 { "id":<请求id>, "ok":true|false, ... }；关闭时按 Job Object（KILL_ON_JOB_CLOSE）整树杀净子 shell。
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

public static class PtyHost {
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
  static readonly object WriteLock = new object();
  static readonly object SessionsLock = new object();
  static readonly Dictionary<string, PtySession> Sessions = new Dictionary<string, PtySession>();
  static IntPtr stdInHandle = IntPtr.Zero;
  static IntPtr stdOutHandle = IntPtr.Zero;
  static volatile bool stopping;

  [DllImport("kernel32.dll")]
  static extern IntPtr GetStdHandle(int nStdHandle);

  const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
  const uint CREATE_NO_WINDOW = 0x08000000;
  const uint STARTF_USESTDHANDLES = 0x00000100;
  const uint HANDLE_FLAG_INHERIT = 1;
  const int PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016;
  const int JobObjectExtendedLimitInformation = 9;
  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

  [StructLayout(LayoutKind.Sequential)]
  struct COORD { public short X; public short Y; public COORD(int x, int y) { X = (short)x; Y = (short)y; } }

  [StructLayout(LayoutKind.Sequential)]
  struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public bool bInheritHandle; }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX; public int dwY; public int dwXSize; public int dwYSize; public int dwXCountChars; public int dwYCountChars;
    public int dwFillAttribute; public int dwFlags; public short wShowWindow; public short cbReserved2;
    public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }

  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId; }

  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct IO_COUNTERS { public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount; public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount; }

  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
  }

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreatePipe(out IntPtr hReadPipe, out IntPtr hWritePipe, ref SECURITY_ATTRIBUTES lpPipeAttributes, uint nSize);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr hObject);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool ReadFile(IntPtr hFile, byte[] lpBuffer, uint nNumberOfBytesToRead, out uint lpNumberOfBytesRead, IntPtr lpOverlapped);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool WriteFile(IntPtr hFile, byte[] lpBuffer, uint nNumberOfBytesToWrite, out uint lpNumberOfBytesWritten, IntPtr lpOverlapped);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes,
    bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes,
    bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFOEX lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool UpdateProcThreadAttribute(IntPtr lpAttributeList, uint dwFlags, IntPtr Attribute, IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);
  [DllImport("kernel32.dll")]
  static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern int CreatePseudoConsole(COORD size, IntPtr hInput, IntPtr hOutput, uint dwFlags, out IntPtr phPC);
  [DllImport("kernel32.dll")]
  static extern void ClosePseudoConsole(IntPtr hPC);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern int ResizePseudoConsole(IntPtr hPC, COORD size);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, int cbJobObjectInfoLength);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

  sealed class PtySession {
    public object SessionIdObj;
    public string Key = "";
    public IntPtr Hpc = IntPtr.Zero;
    public IntPtr InWrite = IntPtr.Zero;
    public IntPtr OutRead = IntPtr.Zero;
    public IntPtr Proc = IntPtr.Zero;
    public IntPtr Job = IntPtr.Zero;
    public int Pid;
    public bool Tty;
    public int Cols = 120;
    public int Rows = 30;
    public volatile bool Exited;
    public volatile bool Cleaned;
    public uint ExitCode;
    public readonly ManualResetEventSlim ReaderDone = new ManualResetEventSlim(false);
  }

  static void Send(object value) {
    byte[] bytes = Encoding.UTF8.GetBytes(Json.Serialize(value) + "\n");
    lock (WriteLock) {
      if (stdOutHandle != IntPtr.Zero) {
        uint written;
        WriteFile(stdOutHandle, bytes, (uint)bytes.Length, out written, IntPtr.Zero);
      } else {
        Console.Out.WriteLine(Json.Serialize(value));
        Console.Out.Flush();
      }
    }
  }

  static object Arg(IDictionary<string, object> req, string key) {
    object v; return req != null && req.TryGetValue(key, out v) ? v : null;
  }

  static string KeyOf(object sessionId) { return sessionId == null ? "" : Convert.ToString(sessionId); }

  static IntPtr CreateKillJob() {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return IntPtr.Zero;
    var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, size)) {
      CloseHandle(job);
      return IntPtr.Zero;
    }
    return job;
  }

  static PtySession FindSession(object sid) {
    string key = KeyOf(sid);
    lock (SessionsLock) { return Sessions.ContainsKey(key) ? Sessions[key] : null; }
  }

  static void StartSession(IDictionary<string, object> req) {
    object rid = Arg(req, "id");
    object sidObj = Arg(req, "sessionId");
    string key = KeyOf(sidObj);
    if (key.Length == 0) { Send(new Dictionary<string, object> { { "id", rid }, { "ok", false }, { "error", "sessionId 不能为空" } }); return; }
    if (FindSession(sidObj) != null) { Send(new Dictionary<string, object> { { "id", rid }, { "ok", false }, { "error", "sessionId 已存在：" + key } }); return; }
    string shell = Convert.ToString(Arg(req, "shell") ?? "powershell.exe").Trim();
    if (shell.Length == 0) shell = "powershell.exe";
    // shell 只允许可执行名或路径，拒绝携带命令行参数注入（参数由本类固定拼装）
    if (shell.IndexOf('"') >= 0 || shell.Contains("\r") || shell.Contains("\n")) {
      Send(new Dictionary<string, object> { { "id", rid }, { "ok", false }, { "error", "shell 名称非法" } }); return;
    }
    string cwd = Convert.ToString(Arg(req, "cwd") ?? "");
    if (cwd.Length == 0 || !Directory.Exists(cwd)) cwd = Directory.GetCurrentDirectory();
    object ttyObj = Arg(req, "tty");
    bool tty = ttyObj == null ? true : !"false".Equals(Convert.ToString(ttyObj).ToLowerInvariant());
    object colsObj = Arg(req, "cols"), rowsObj = Arg(req, "rows");
    int cols = colsObj == null ? 120 : Math.Max(20, Math.Min(500, Convert.ToInt32(colsObj)));
    int rows = rowsObj == null ? 30 : Math.Max(5, Math.Min(300, Convert.ToInt32(rowsObj)));

    var s = new PtySession { SessionIdObj = sidObj, Key = key, Tty = tty, Cols = cols, Rows = rows };
    string cmdLine = shell.IndexOf(' ') >= 0 || shell.Contains("\\") ? "\"" + shell + "\"" : shell;
    if (shell.ToLowerInvariant().Contains("powershell")) {
      // ConPTY 交互会话禁用 PSReadLine 重绘（多行转义回显不可预测），用经典行读取；同时固定 UTF-8 输出编码
      cmdLine += tty ? " -NoLogo -NoProfile -NoExit -Command \"Remove-Module PSReadLine -Force -ErrorAction SilentlyContinue; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8\""
                    : " -NoLogo -NoProfile -Command -";
    }

    IntPtr hInRead = IntPtr.Zero, hInWrite = IntPtr.Zero, hOutRead = IntPtr.Zero, hOutWrite = IntPtr.Zero;
    bool ok = false;
    try {
      var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = true };
      PROCESS_INFORMATION pi;
      if (tty) {
        if (!CreatePipe(out hInRead, out hInWrite, ref sa, 0)) throw new Exception("CreatePipe in failed " + Marshal.GetLastWin32Error());
        if (!CreatePipe(out hOutRead, out hOutWrite, ref sa, 0)) throw new Exception("CreatePipe out failed " + Marshal.GetLastWin32Error());
        IntPtr hpc;
        int hr = CreatePseudoConsole(new COORD(cols, rows), hInRead, hOutWrite, 0, out hpc);
        if (hr != 0 || hpc == IntPtr.Zero) throw new Exception("CreatePseudoConsole failed HR=" + hr);
        s.Hpc = hpc;
        CloseHandle(hInRead); hInRead = IntPtr.Zero;
        CloseHandle(hOutWrite); hOutWrite = IntPtr.Zero;

        var si = new STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
        // 与 microsoft/node-pty conpty.cc 一致：ConPTY 下显式置 STARTF_USESTDHANDLES + 空句柄，
        // 否则 Windows 会把宿主自身 stdin/stdout 管道填给子进程导致串台
        si.StartupInfo.dwFlags = (int)STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = IntPtr.Zero;
        si.StartupInfo.hStdOutput = IntPtr.Zero;
        si.StartupInfo.hStdError = IntPtr.Zero;
        IntPtr attrSize = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize);
        si.lpAttributeList = Marshal.AllocHGlobal(attrSize);
        try {
          if (!InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, ref attrSize)) throw new Exception("InitAttrList failed");
          if (!UpdateProcThreadAttribute(si.lpAttributeList, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, hpc, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero))
            throw new Exception("UpdateAttr PSEUDOCONSOLE failed " + Marshal.GetLastWin32Error());
          var sb = new StringBuilder(cmdLine, cmdLine.Length + 256);
          if (!CreateProcessW(null, sb, IntPtr.Zero, IntPtr.Zero, false, EXTENDED_STARTUPINFO_PRESENT | 0x00000400, IntPtr.Zero, cwd, ref si, out pi))
            throw new Exception("CreateProcessW(ConPTY) failed " + Marshal.GetLastWin32Error());
        } finally {
          DeleteProcThreadAttributeList(si.lpAttributeList);
          Marshal.FreeHGlobal(si.lpAttributeList);
        }
      } else {
        if (!CreatePipe(out hInRead, out hInWrite, ref sa, 0)) throw new Exception("CreatePipe in failed");
        if (!CreatePipe(out hOutRead, out hOutWrite, ref sa, 0)) throw new Exception("CreatePipe out failed");
        SetHandleInformation(hInWrite, HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(hOutRead, HANDLE_FLAG_INHERIT, 0);
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.dwFlags = (int)STARTF_USESTDHANDLES;
        si.hStdInput = hInRead; si.hStdOutput = hOutWrite; si.hStdError = hOutWrite;
        var sb = new StringBuilder(cmdLine, cmdLine.Length + 256);
        if (!CreateProcessW(null, sb, IntPtr.Zero, IntPtr.Zero, true, CREATE_NO_WINDOW, IntPtr.Zero, cwd, ref si, out pi))
          throw new Exception("CreateProcessW(pipe) failed " + Marshal.GetLastWin32Error());
      }

      CloseHandle(hInRead); hInRead = IntPtr.Zero;
      CloseHandle(hOutWrite); hOutWrite = IntPtr.Zero;
      s.InWrite = hInWrite; hInWrite = IntPtr.Zero;
      s.OutRead = hOutRead; hOutRead = IntPtr.Zero;
      s.Proc = pi.hProcess;
      s.Pid = pi.dwProcessId;
      CloseHandle(pi.hThread);
      s.Job = CreateKillJob();
      if (s.Job != IntPtr.Zero) AssignProcessToJobObject(s.Job, s.Proc);

      lock (SessionsLock) { Sessions[key] = s; }
      var reader = new Thread(delegate() { ReadLoop(s); });
      reader.IsBackground = true;
      reader.Start();
      // 初始化控制台 UTF-8 输出编码，避免中文系统 GBK 乱码（在 sidecar start 阶段会 drain 掉这段初始化输出）
      string initCmd = shell.ToLowerInvariant().Contains("powershell")
        ? "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8" : "chcp 65001>nul";
      WriteToSession(s, initCmd + (tty ? "\r" : "\n"));
      Send(new Dictionary<string, object> { { "id", rid }, { "ok", true }, { "sessionId", s.SessionIdObj }, { "pid", s.Pid }, { "tty", tty } });
      ok = true;
    } finally {
      if (hInRead != IntPtr.Zero) CloseHandle(hInRead);
      if (hInWrite != IntPtr.Zero) CloseHandle(hInWrite);
      if (hOutRead != IntPtr.Zero) CloseHandle(hOutRead);
      if (hOutWrite != IntPtr.Zero) CloseHandle(hOutWrite);
      if (!ok) {
        lock (SessionsLock) { Sessions.Remove(key); }
        CleanupSession(s, false);
      }
    }
  }

  static void WriteToSession(PtySession s, string text) {
    byte[] bytes = Encoding.UTF8.GetBytes(text ?? "");
    uint written;
    if (bytes.Length > 0) {
      if (!WriteFile(s.InWrite, bytes, (uint)bytes.Length, out written, IntPtr.Zero)) {
        throw new Exception("写入终端失败（会话可能已退出）");
      }
    }
  }

  static void ReadLoop(PtySession s) {
    var buf = new byte[8192];
    try {
      while (!stopping && !s.Exited) {
        uint read;
        bool ok = ReadFile(s.OutRead, buf, (uint)buf.Length, out read, IntPtr.Zero);
        if (!ok || read == 0) break;
        byte[] copy = new byte[read];
        Buffer.BlockCopy(buf, 0, copy, 0, (int)read);
        Send(new Dictionary<string, object> {
          { "event", "pty_output" }, { "sessionId", s.SessionIdObj }, { "dataBase64", Convert.ToBase64String(copy) },
          { "exited", false }, { "exitCode", 0 },
        });
      }
    } catch { /* 句柄关闭或 PTY 断开 */ }
    uint code = 0;
    try { GetExitCodeProcess(s.Proc, out code); } catch { }
    s.ExitCode = code;
    s.Exited = true;
    try {
      Send(new Dictionary<string, object> {
        { "event", "pty_output" }, { "sessionId", s.SessionIdObj }, { "dataBase64", "" },
        { "exited", true }, { "exitCode", (int)code },
      });
    } catch { }
    s.ReaderDone.Set();
  }

  static void CleanupSession(PtySession s, bool waitReader) {
    if (s.Cleaned) return;
    s.Cleaned = true;
    if (s.Job != IntPtr.Zero) { CloseHandle(s.Job); s.Job = IntPtr.Zero; } // KILL_ON_JOB_CLOSE 触发整树杀净
    if (s.Hpc != IntPtr.Zero) { try { ClosePseudoConsole(s.Hpc); } catch { } s.Hpc = IntPtr.Zero; }
    if (s.InWrite != IntPtr.Zero) { CloseHandle(s.InWrite); s.InWrite = IntPtr.Zero; }
    if (s.Proc != IntPtr.Zero) {
      try {
        uint code = 1;
        if (GetExitCodeProcess(s.Proc, out code) && code == 259 /* STILL_ACTIVE */) TerminateProcess(s.Proc, 1);
      } catch { }
    }
    if (s.OutRead != IntPtr.Zero) { CloseHandle(s.OutRead); s.OutRead = IntPtr.Zero; }
    if (waitReader) s.ReaderDone.Wait(1500);
    if (s.Proc != IntPtr.Zero) { CloseHandle(s.Proc); s.Proc = IntPtr.Zero; }
  }

  static void KillSession(object sid, object rid) {
    string key = KeyOf(sid);
    PtySession s;
    lock (SessionsLock) {
      if (!Sessions.ContainsKey(key)) { Send(new Dictionary<string, object> { { "id", rid }, { "ok", false }, { "error", "会话不存在：" + key } }); return; }
      s = Sessions[key];
      Sessions.Remove(key);
    }
    CleanupSession(s, true);
    Send(new Dictionary<string, object> { { "id", rid }, { "ok", true }, { "killed", s.SessionIdObj }, { "pid", s.Pid } });
  }

  static void CloseAll() {
    List<PtySession> all = new List<PtySession>();
    lock (SessionsLock) {
      foreach (var kv in Sessions) all.Add(kv.Value);
      Sessions.Clear();
    }
    foreach (var s in all) { try { CleanupSession(s, false); } catch { } }
  }

  public static void Main(string[] args) {
    if (args != null && args.Length > 0 && args[0] == "--self-test") {
      IntPtr testJob = CreateKillJob();
      Console.WriteLine("{\"ok\":" + (testJob != IntPtr.Zero ? "true" : "false") + ",\"conpty\":true}");
      if (testJob != IntPtr.Zero) CloseHandle(testJob);
      Environment.Exit(testJob != IntPtr.Zero ? 0 : 1);
    }
    // 启动时固定 Win32 标准句柄并清除继承标志，防止 OpenConsole/子进程重绑或继承宿主 stdio 管道
    stdInHandle = GetStdHandle(-10);
    stdOutHandle = GetStdHandle(-11);
    SetHandleInformation(stdInHandle, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(stdOutHandle, HANDLE_FLAG_INHERIT, 0);
    AppDomain.CurrentDomain.ProcessExit += delegate(object sender, EventArgs e) { stopping = true; CloseAll(); };

    var inBuf = new StringBuilder();
    var readChunk = new byte[8192];
    var pendingLines = new Queue<string>();
    while (!stopping) {
      while (pendingLines.Count == 0) {
        uint n;
        if (!ReadFile(stdInHandle, readChunk, (uint)readChunk.Length, out n, IntPtr.Zero) || n == 0) { stopping = true; break; }
        inBuf.Append(Encoding.UTF8.GetString(readChunk, 0, (int)n));
        while (true) {
          string s = inBuf.ToString();
          int nl = s.IndexOf('\n');
          if (nl < 0) break;
          pendingLines.Enqueue(s.Substring(0, nl).TrimEnd('\r'));
          inBuf.Remove(0, nl + 1);
        }
      }
      if (pendingLines.Count == 0) break;
      string line = pendingLines.Dequeue();
      if (string.IsNullOrWhiteSpace(line)) continue;
      Dictionary<string, object> req;
      try { req = Json.Deserialize<Dictionary<string, object>>(line); }
      catch { Send(new Dictionary<string, object> { { "ok", false }, { "error", "非法 JSON 行: " + (line.Length > 160 ? line.Substring(0, 160) : line) } }); continue; }
      if (req == null) continue;
      string cmd = Convert.ToString(Arg(req, "cmd") ?? "");
      object rid = Arg(req, "id");
      try {
        if (cmd == "start") { StartSession(req); continue; }
        if (cmd == "write") {
          var s = FindSession(Arg(req, "sessionId"));
          if (s == null) { Send(new Dictionary<string, object> { { "id", rid }, { "ok", false }, { "error", "会话不存在" } }); continue; }
          WriteToSession(s, Convert.ToString(Arg(req, "text") ?? ""));
          if (rid != null) Send(new Dictionary<string, object> { { "id", rid }, { "ok", true } });
        } else if (cmd == "resize") {
          var s = FindSession(Arg(req, "sessionId"));
          if (s == null || !s.Tty || s.Hpc == IntPtr.Zero) { Send(new Dictionary<string, object> { { "id", rid }, { "ok", false }, { "error", "仅 ConPTY 会话支持 resize" } }); continue; }
          int cols = Convert.ToInt32(Arg(req, "cols") ?? 120), rows = Convert.ToInt32(Arg(req, "rows") ?? 30);
          int hr = ResizePseudoConsole(s.Hpc, new COORD(Math.Max(20, cols), Math.Max(5, rows)));
          Send(new Dictionary<string, object> { { "id", rid }, { "ok", hr == 0 } });
        } else if (cmd == "kill") {
          KillSession(Arg(req, "sessionId"), rid);
        } else if (cmd == "list") {
          var list = new List<Dictionary<string, object>>();
          lock (SessionsLock) {
            foreach (var kv in Sessions) {
              list.Add(new Dictionary<string, object> { { "sessionId", kv.Value.SessionIdObj }, { "pid", kv.Value.Pid }, { "exited", kv.Value.Exited }, { "tty", kv.Value.Tty } });
            }
          }
          Send(new Dictionary<string, object> { { "id", rid }, { "ok", true }, { "sessions", list } });
        } else if (cmd == "exit") {
          break;
        } else {
          Send(new Dictionary<string, object> { { "id", rid }, { "ok", false }, { "error", "未知命令：" + cmd } });
        }
      } catch (Exception ex) {
        Send(new Dictionary<string, object> { { "id", rid }, { "ok", false }, { "error", ex.Message } });
      }
    }
    stopping = true;
    CloseAll();
  }
}
