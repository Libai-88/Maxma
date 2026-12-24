using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// STA 线程用 WinMM waveOut 播放 Piper 合成的 WAV；30ms 轮询完成，StopAll 在 STA 立即 waveOutReset。
// 线程安全：queue/active 只在 STA 上读写；stdin 线程一律 BeginInvoke 到 STA，绝不跨线程持锁做驱动调用。
public sealed class TtsPlayer : IDisposable {
  const uint WHDR_DONE = 0x00000001;

  [StructLayout(LayoutKind.Sequential)]
  struct WAVEFORMATEX {
    public ushort wFormatTag, nChannels;
    public uint nSamplesPerSec, nAvgBytesPerSec;
    public ushort nBlockAlign, wBitsPerSample, cbSize;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct WAVEHDR {
    public IntPtr lpData;
    public uint dwBufferLength, dwBytesRecorded;
    public IntPtr dwUser;
    public uint dwFlags, dwLoops;
    public IntPtr lpNext, reserved;
  }

  [DllImport("winmm.dll")] static extern uint waveOutOpen(out IntPtr hwo, int uDeviceID, ref WAVEFORMATEX pwfx, IntPtr dwCallback, IntPtr dwInstance, uint fdwOpen);
  [DllImport("winmm.dll")] static extern uint waveOutPrepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);
  [DllImport("winmm.dll")] static extern uint waveOutWrite(IntPtr hwo, IntPtr pwh, uint cbwh);
  [DllImport("winmm.dll")] static extern uint waveOutUnprepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);
  [DllImport("winmm.dll")] static extern uint waveOutReset(IntPtr hwo);
  [DllImport("winmm.dll")] static extern uint waveOutClose(IntPtr hwo);

  sealed class PendingItem {
    public byte[] pcm;
    public ushort channels, sampleRate, bits;
    public string tag;
  }

  sealed class ActivePlay {
    public IntPtr hwo, hdrPtr;
    public GCHandle pin;
    public string tag;
    public DateTime startedUtc;
  }

  readonly Queue<PendingItem> queue = new Queue<PendingItem>();
  readonly Action<Dictionary<string, object>> emitEvent;
  Thread thread;
  Control invoker;
  System.Windows.Forms.Timer timer;
  ActivePlay active;
  volatile bool disposed;

  public TtsPlayer(Action<Dictionary<string, object>> emitEvent) {
    this.emitEvent = emitEvent;
  }

  public void Start() {
    using (var ready = new ManualResetEventSlim(false)) {
      thread = new Thread(delegate() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var f = new Form { Width = 0, Height = 0, ShowInTaskbar = false, Opacity = 0, FormBorderStyle = FormBorderStyle.None };
        invoker = f;
        f.CreateControl();
        timer = new System.Windows.Forms.Timer { Interval = 25 };
        timer.Tick += delegate { CheckDone(); };
        timer.Start();
        lock (ready) { ready.Set(); }
        Application.Run(new ApplicationContext(f));
      });
      thread.IsBackground = true;
      thread.SetApartmentState(ApartmentState.STA);
      thread.Start();
      lock (ready) { ready.Wait(5000); }
    }
  }

  static PendingItem ParseWav(byte[] bytes) {
    if (bytes.Length < 44) throw new InvalidOperationException("WAV 文件过短");
    ushort channels = BitConverter.ToUInt16(bytes, 22);
    ushort sampleRate = (ushort)BitConverter.ToUInt32(bytes, 24);
    ushort bits = BitConverter.ToUInt16(bytes, 34);
    int pos = 12, dataOffset = -1;
    uint dataSize = 0;
    while (pos + 8 <= bytes.Length) {
      string id = System.Text.Encoding.ASCII.GetString(bytes, pos, 4);
      uint size = BitConverter.ToUInt32(bytes, pos + 4);
      if (id == "data") { dataOffset = pos + 8; dataSize = size; break; }
      pos += 8 + (int)size + ((size & 1) != 0 ? 1 : 0);
    }
    if (dataOffset < 0 || dataOffset + (long)dataSize > bytes.Length) throw new InvalidOperationException("WAV 缺少有效 data 块");
    var pcm = new byte[dataSize];
    Buffer.BlockCopy(bytes, dataOffset, pcm, 0, (int)dataSize);
    return new PendingItem { pcm = pcm, channels = channels, sampleRate = sampleRate, bits = bits };
  }

  public Dictionary<string, object> Enqueue(string wavPath, string tag) {
    if (disposed) throw new InvalidOperationException("tts player disposed");
    byte[] bytes = File.ReadAllBytes(wavPath);
    try { File.Delete(wavPath); } catch { }
    var item = ParseWav(bytes);
    item.tag = tag ?? "";
    int pending = 1;
    try {
      if (invoker != null && invoker.IsHandleCreated && invoker.InvokeRequired) {
        invoker.BeginInvoke((MethodInvoker)delegate {
          queue.Enqueue(item);
          Pump();
          pending = queue.Count + (active != null ? 1 : 0);
        });
      } else {
        queue.Enqueue(item);
        Pump();
        pending = queue.Count + (active != null ? 1 : 0);
      }
    } catch { }
    return new Dictionary<string, object> { { "queued", true } };
  }

  void Pump() {
    if (active != null || queue.Count == 0) return;
    var item = queue.Dequeue();
    try {
      var fmt = new WAVEFORMATEX {
        wFormatTag = 1, nChannels = item.channels, nSamplesPerSec = item.sampleRate,
        wBitsPerSample = item.bits, nBlockAlign = (ushort)(item.channels * item.bits / 8),
        nAvgBytesPerSec = item.sampleRate * (uint)(item.channels * item.bits / 8), cbSize = 0
      };
      IntPtr h;
      uint rc = waveOutOpen(out h, -1, ref fmt, IntPtr.Zero, IntPtr.Zero, 0);
      if (rc != 0) throw new InvalidOperationException("waveOutOpen 失败 code=" + rc);
      var pin = GCHandle.Alloc(item.pcm, GCHandleType.Pinned);
      var hdr = new WAVEHDR { lpData = pin.AddrOfPinnedObject(), dwBufferLength = (uint)item.pcm.Length, dwFlags = 0 };
      IntPtr hdrPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WAVEHDR)));
      Marshal.StructureToPtr(hdr, hdrPtr, false);
      uint prep = waveOutPrepareHeader(h, hdrPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
      if (prep != 0) { waveOutClose(h); Marshal.FreeHGlobal(hdrPtr); pin.Free(); throw new InvalidOperationException("waveOutPrepareHeader 失败 code=" + prep); }
      uint wr = waveOutWrite(h, hdrPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
      if (wr != 0) { waveOutUnprepareHeader(h, hdrPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR))); waveOutClose(h); Marshal.FreeHGlobal(hdrPtr); pin.Free(); throw new InvalidOperationException("waveOutWrite 失败 code=" + wr); }
      active = new ActivePlay { hwo = h, hdrPtr = hdrPtr, pin = pin, tag = item.tag, startedUtc = DateTime.UtcNow };
    } catch (Exception ex) {
      emitEvent(new Dictionary<string, object> { { "event", "tts_error" }, { "tag", item.tag }, { "error", ex.Message } });
      Pump();
    }
  }

  static void ReleaseActiveAsync(ActivePlay a) {
    ThreadPool.QueueUserWorkItem(delegate {
      try { waveOutUnprepareHeader(a.hwo, a.hdrPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR))); } catch { }
      try { waveOutClose(a.hwo); } catch { }
      try { if (a.hdrPtr != IntPtr.Zero) Marshal.FreeHGlobal(a.hdrPtr); } catch { }
      try { if (a.pin.IsAllocated) a.pin.Free(); } catch { }
    });
  }

  void CheckDone() {
    if (active == null) return;
    var hdr = (WAVEHDR)Marshal.PtrToStructure(active.hdrPtr, typeof(WAVEHDR));
    if ((hdr.dwFlags & WHDR_DONE) != 0) {
      var finished = active;
      active = null;
      ReleaseActiveAsync(finished);
      emitEvent(new Dictionary<string, object> { { "event", "tts_done" }, { "tag", finished.tag }, { "interrupted", false }, { "playMs", (long)(DateTime.UtcNow - finished.startedUtc).TotalMilliseconds } });
      Pump();
    }
  }

  public Dictionary<string, object> StopAll() {
    MethodInvoker body = delegate {
      int cleared = queue.Count;
      queue.Clear();
      if (active != null) {
        waveOutReset(active.hwo);
        var stopped = active;
        active = null;
        ReleaseActiveAsync(stopped);
      }
      emitEvent(new Dictionary<string, object> { { "event", "tts_stopped" }, { "cancelledCount", cleared } });
    };
    try {
      if (invoker != null && invoker.IsHandleCreated && invoker.InvokeRequired) invoker.BeginInvoke(body);
      else body();
    } catch { }
    return new Dictionary<string, object> { { "cancelled", true } };
  }

  void InvokeOnStaSync(MethodInvoker action) {
    try {
      if (invoker != null && invoker.IsHandleCreated && invoker.InvokeRequired) invoker.Invoke(action);
      else action();
    } catch { action(); }
  }

  public void Dispose() {
    if (disposed) return;
    disposed = true;
    try {
      InvokeOnStaSync(delegate {
        queue.Clear();
        if (active != null) { waveOutReset(active.hwo); var a = active; active = null; ReleaseActiveAsync(a); }
      });
      if (invoker != null) invoker.BeginInvoke((MethodInvoker)delegate { if (timer != null) timer.Stop(); Application.ExitThread(); });
    } catch { }
  }
}
