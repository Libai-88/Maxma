// DesktopSecurity.cs — 物理键鼠钩子（过滤 INJECTED）+ 原生物理鼠标确认窗 + 急停释放按键。
// C# 5 语法；只在非 --tts-only 模式启动钩子线程。真人批准 payment/delete 的唯一合法途径是非注入鼠标点「确定」。
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class DesktopSecurity {
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll", SetLastError = true)] static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG lpMsg);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG lpmsg);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool PostThreadMessage(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll", CharSet = CharSet.Auto)] static extern IntPtr GetModuleHandle(string lpModuleName);
  [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, KeyRelInput[] pInputs, int cbSize);

  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
  [StructLayout(LayoutKind.Sequential)] struct KBDLLHOOKSTRUCT { public uint vkCode, scanCode, flags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData, flags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT_REL { public ushort wVk, wScan; public uint dwFlags, time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputRelUnion { [FieldOffset(0)] public KEYBDINPUT_REL ki; }
  [StructLayout(LayoutKind.Sequential)] struct KeyRelInput { public uint type; public InputRelUnion u; }

  delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

  const int WH_KEYBOARD_LL = 13, WH_MOUSE_LL = 14;
  const uint WM_KEYDOWN = 0x100, WM_SYSKEYDOWN = 0x104, WM_LBUTTONDOWN = 0x201, WM_MOUSEMOVE = 0x200;
  const uint WM_QUIT = 0x12;
  const int LLKHF_INJECTED = 0x10, LLKHF_LOWER_IL_INJECTED = 0x02;
  const int LLMHF_INJECTED = 0x01, LLMHF_LOWER_IL_INJECTED = 0x02;

  static readonly HookProc KbDelegate = KbHook;
  static readonly HookProc MsDelegate = MsHook;
  static IntPtr kbHook = IntPtr.Zero, msHook = IntPtr.Zero;
  static Thread hookThread;
  static uint hookThreadId;
  static readonly object HookLock = new object();

  static volatile bool confirmOpen;
  static volatile bool forceCloseConfirm;
  static volatile bool hooksStarted;
  static long physicalSeqValue;
  static long physClickSeqValue;
  static long lastPhysClickTick;
  static int lastPhysClickX, lastPhysClickY;
  static long lastEscTick, lastKbEmitTick, lastMouseEmitTick;
  static int lastMoveX = -1, lastMoveY = -1, moveAccum;
  static Action<string> onEventCallback;

  public static void RegisterEventSink(Action<string> cb) { onEventCallback = cb; }

  static void Emit(string jsonLine) {
    Action<string> cb = onEventCallback;
    if (cb != null) { try { cb(jsonLine); } catch { } }
  }

  static long PhysicalSeq { get { lock (HookLock) return physicalSeqValue; } }
  static long PhysClickSeq { get { lock (HookLock) return physClickSeqValue; } }

  static IntPtr KbHook(int nCode, IntPtr wParam, IntPtr lParam) {
    try {
      if (nCode >= 0) {
        var s = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
        bool injected = (s.flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED)) != 0;
        if (!injected && (wParam.ToInt32() == WM_KEYDOWN || wParam.ToInt32() == WM_SYSKEYDOWN)) {
          long now = Environment.TickCount;
          if (!confirmOpen) {
            if (s.vkCode == 0x1B) {
              bool dbl;
              lock (HookLock) { dbl = (now - lastEscTick) < 500 && lastEscTick > 0; lastEscTick = dbl ? 0 : now; }
              if (dbl) {
                ReleaseAllHeldInputs();
                Emit("{\"event\":\"emergency_stopped\",\"reason\":\"double-esc\"}");
                return CallNextHookEx(kbHook, nCode, wParam, lParam);
              }
            }
            lock (HookLock) {
              physicalSeqValue++;
              if (now - lastKbEmitTick >= 180) { lastKbEmitTick = now; Emit("{\"event\":\"physical_input\",\"kind\":\"keyboard\"}"); }
            }
          }
        }
      }
    } catch { }
    return CallNextHookEx(kbHook, nCode, wParam, lParam);
  }

  static IntPtr MsHook(int nCode, IntPtr wParam, IntPtr lParam) {
    try {
      if (nCode >= 0) {
        var s = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
        bool injected = (s.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED)) != 0;
        if (!injected) {
          uint msg = (uint)wParam.ToInt32();
          if (msg == WM_LBUTTONDOWN) {
            lock (HookLock) {
              physClickSeqValue++;
              lastPhysClickTick = Environment.TickCount;
              lastPhysClickX = s.pt.X; lastPhysClickY = s.pt.Y;
              physicalSeqValue++;
              if (!confirmOpen) Emit("{\"event\":\"physical_input\",\"kind\":\"mouse_button\"}");
            }
          } else if (msg == WM_MOUSEMOVE && !confirmOpen) {
            lock (HookLock) {
              if (lastMoveX >= 0) {
                moveAccum += Math.Abs(s.pt.X - lastMoveX) + Math.Abs(s.pt.Y - lastMoveY);
                if (moveAccum >= 24) {
                  moveAccum = 0;
                  physicalSeqValue++;
                  long now = Environment.TickCount;
                  if (now - lastMouseEmitTick >= 220) { lastMouseEmitTick = now; Emit("{\"event\":\"physical_input\",\"kind\":\"mouse_move\"}"); }
                }
              }
              lastMoveX = s.pt.X; lastMoveY = s.pt.Y;
            }
          }
        }
      }
    } catch { }
    return CallNextHookEx(msHook, nCode, wParam, lParam);
  }

  public static void EnsureHooksStarted() {
    lock (HookLock) {
      if (hooksStarted) return;
      hooksStarted = true;
      hookThread = new Thread(delegate() {
        IntPtr hmod = GetModuleHandle(null);
        kbHook = SetWindowsHookEx(WH_KEYBOARD_LL, KbDelegate, hmod, 0);
        msHook = SetWindowsHookEx(WH_MOUSE_LL, MsDelegate, hmod, 0);
        hookThreadId = GetCurrentThreadId();
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0)) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
      });
      hookThread.IsBackground = true;
      hookThread.Name = "maxma-desktop-hooks";
      hookThread.Start();
    }
  }

  public static void StopHooks() {
    lock (HookLock) {
      try { if (kbHook != IntPtr.Zero) { UnhookWindowsHookEx(kbHook); kbHook = IntPtr.Zero; } } catch { }
      try { if (msHook != IntPtr.Zero) { UnhookWindowsHookEx(msHook); msHook = IntPtr.Zero; } } catch { }
      if (hookThreadId != 0) PostThreadMessage(hookThreadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
    }
  }

  static void ReleaseAllHeldInputs() {
    ushort[] keys = { 0x11, 0x12, 0x10, 0x5B, 0x5C }; // Ctrl, Alt, Shift, LWin, RWin
    var list = new List<KeyRelInput>();
    foreach (ushort k in keys) {
      KeyRelInput i = new KeyRelInput();
      i.type = 1; i.u.ki.wVk = k; i.u.ki.dwFlags = 0x0002;
      list.Add(i);
    }
    SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(KeyRelInput)));
  }

  public static void CancelOpenConfirm() { forceCloseConfirm = true; }

  public static Dictionary<string, object> PanicRelease() {
    forceCloseConfirm = true;
    ReleaseAllHeldInputs();
    lock (HookLock) { moveAccum = 0; lastEscTick = 0; }
    return new Dictionary<string, object> { { "released", true } };
  }

  public static Dictionary<string, object> ConfirmNative(string title, string summary, string kind) {
    long baseClickSeq;
    lock (HookLock) baseClickSeq = physClickSeqValue;
    confirmOpen = true;
    forceCloseConfirm = false;
    bool approved = false;
    string reason = "cancelled";
    try {
      Thread t = new Thread(delegate() {
        Application.EnableVisualStyles();
        using (var form = new Form()) {
          form.Text = string.IsNullOrEmpty(title) ? "Maxma 桌面操作确认" : title;
          form.Width = 560; form.Height = 260;
          form.StartPosition = FormStartPosition.CenterScreen;
          form.FormBorderStyle = FormBorderStyle.FixedDialog;
          form.TopMost = true; form.ShowInTaskbar = false;
          form.MaximizeBox = false; form.MinimizeBox = false;
          form.AcceptButton = null;
          form.KeyPreview = true;

          var lblTitle = new Label { Left = 20, Top = 16, Width = 510, Height = 24, Text = "即将执行：", Font = new Font("Microsoft YaHei UI", 10f, FontStyle.Bold) };
          var lblBody = new Label { Left = 20, Top = 44, Width = 510, Height = 62, Text = (summary ?? "").Length > 180 ? summary.Substring(0, 180) : summary };
          var lblRule = new Label { Left = 20, Top = 110, Width = 510, Height = 36, ForeColor = Color.DimGray, Text = "安全要求：payment / delete 只能用真实物理鼠标点击「确定」批准；Enter、空格、程序模拟点击均无效，Esc 可取消。" };
          var lblReject = new Label { Left = 20, Top = 148, Width = 510, Height = 22, ForeColor = Color.Firebrick, Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold), Text = "已拦截非物理鼠标或键盘触发：请用真实鼠标点击「确定」", Visible = false };
          var btnCancel = new Button { Left = 350, Top = 176, Width = 90, Height = 32, Text = "取消" };
          var btnOk = new Button { Left = 448, Top = 176, Width = 92, Height = 32, Text = "确定" };

          form.CancelButton = btnCancel;
          form.Controls.AddRange(new Control[] { lblTitle, lblBody, lblRule, lblReject, btnCancel, btnOk });

          long gateSeq = baseClickSeq;
          var timer = new System.Windows.Forms.Timer { Interval = 200 };
          long openedTick = Environment.TickCount;
          form.Shown += delegate {
            lock (HookLock) gateSeq = physClickSeqValue;
            openedTick = Environment.TickCount;
            timer.Start();
            btnCancel.Focus();
            btnCancel.Select();
          };
          timer.Tick += delegate {
            if (forceCloseConfirm) { reason = "panic-stop"; timer.Stop(); form.Close(); }
            else if (Environment.TickCount - openedTick >= 30000) { reason = "confirm-timeout"; timer.Stop(); form.Close(); }
          };
          form.FormClosed += delegate { timer.Dispose(); };

          btnCancel.Click += delegate { approved = false; reason = "user-cancel"; form.Close(); };
          btnOk.KeyDown += delegate(object s, KeyEventArgs e) {
            if (e.KeyCode == Keys.Return || e.KeyCode == Keys.Space) { e.Handled = true; e.SuppressKeyPress = true; lblReject.Visible = true; }
          };
          form.KeyDown += delegate(object s, KeyEventArgs e) {
            if (e.KeyCode == Keys.Return || e.KeyCode == Keys.Space) { e.Handled = true; e.SuppressKeyPress = true; }
          };
          btnOk.Click += delegate {
            long seqNow, clickTick;
            int cx, cy;
            lock (HookLock) { seqNow = physClickSeqValue; clickTick = lastPhysClickTick; cx = lastPhysClickX; cy = lastPhysClickY; }
            long age = Environment.TickCount - clickTick;
            Rectangle okScreen = btnOk.RectangleToScreen(btnOk.ClientRectangle);
            bool inside = cx >= okScreen.Left - 3 && cx <= okScreen.Right + 3 && cy >= okScreen.Top - 3 && cy <= okScreen.Bottom + 3;
            if (seqNow > gateSeq && inside && age >= 0 && age < 2500) {
              approved = true; reason = "physical-mouse"; timer.Stop(); form.Close();
            } else {
              lblReject.Visible = true;
            }
          };
          form.ShowDialog();
        }
      });
      t.SetApartmentState(ApartmentState.STA);
      t.IsBackground = true;
      t.Start();
      t.Join();
    } finally {
      confirmOpen = false;
    }
    return new Dictionary<string, object> { { "approved", approved }, { "reason", reason }, { "kind", kind ?? "payment" } };
  }

  public static long CurrentPhysicalSeq { get { return PhysicalSeq; } }
}
