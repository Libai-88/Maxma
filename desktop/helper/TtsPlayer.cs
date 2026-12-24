using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// STA 线程用 WinMM waveOut 播放 PCM/WAV。支持两类入口：
//   1. 旧 WAV 文件 Enqueue（内部转为统一流式会话，行为与事件完全兼容）；
//   2. 流式 speak-pcm-start / speak-pcm-chunk / speak-pcm-end（首块 PCM 到达即写 waveOut，不等整句合成完）。
// 线程安全：所有会话与池块状态只在 STA 线程读写；stdin 线程只做 base64 解码并用 BeginInvoke 按序投递到同一 STA 队列，
// 因此 start -> chunk... -> end/stop 严格按到达顺序执行。StopAll 先 waveOutReset 立即停声，迟到 chunk 因 streamId 已移除被丢弃。
public sealed class TtsPlayer : IDisposable {
  const uint WHDR_DONE = 0x00000001;
  const int POOL_SIZE = 64;
  const int POOL_BUF_BYTES = 8192;
  const int BLOCK_MS = 40;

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

  sealed class PoolBlock {
    public byte[] buf;
    public GCHandle pin;
    public IntPtr hdrPtr;
    public bool inUse;
    public bool prepared;
    public PoolBlock(int cap) {
      buf = new byte[cap];
      pin = GCHandle.Alloc(buf, GCHandleType.Pinned);
      hdrPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WAVEHDR)));
      inUse = false;
      prepared = false;
    }
    public void ReleaseMem() {
      try { if (hdrPtr != IntPtr.Zero) { Marshal.FreeHGlobal(hdrPtr); hdrPtr = IntPtr.Zero; } } catch { }
      try { if (pin.IsAllocated) pin.Free(); } catch { }
    }
  }

  sealed class StreamSession {
    public string streamId, tag;
    public ushort channels, sampleRate, bits;
    public int blockBytes, blockAlign, pendingBytes, headOffset, outstanding;
    public Queue<byte[]> parts = new Queue<byte[]>();
    public List<PoolBlock> leased = new List<PoolBlock>();
    public bool inputEnded, active, hasFirstWrite;
    public IntPtr hwo;
    public DateTime startUtc, firstWriteUtc;
    public long openToFirstWriteMs;
  }

  sealed class WavItem {
    public byte[] pcm;
    public ushort channels, sampleRate, bits;
  }

  readonly Queue<StreamSession> streamQueue = new Queue<StreamSession>();
  readonly PoolBlock[] pool = new PoolBlock[POOL_SIZE];
  readonly Action<Dictionary<string, object>> emitEvent;
  Thread thread;
  Control invoker;
  System.Windows.Forms.Timer timer;
  StreamSession activeStream;
  int seq;
  volatile bool disposed;

  public TtsPlayer(Action<Dictionary<string, object>> emitEvent) {
    this.emitEvent = emitEvent;
    for (int i = 0; i < POOL_SIZE; i++) pool[i] = new PoolBlock(POOL_BUF_BYTES);
  }

  public void Start() {
    using (var ready = new ManualResetEventSlim(false)) {
      thread = new Thread(delegate() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var f = new Form { Width = 0, Height = 0, ShowInTaskbar = false, Opacity = 0, FormBorderStyle = FormBorderStyle.None };
        invoker = f;
        f.CreateControl();
        timer = new System.Windows.Forms.Timer { Interval = 15 };
        timer.Tick += delegate { CheckDone(); };
        timer.Start();
        ready.Set();
        Application.Run(new ApplicationContext(f));
      });
      thread.IsBackground = true;
      thread.SetApartmentState(ApartmentState.STA);
      thread.Start();
      ready.Wait(5000);
    }
  }

  void Post(MethodInvoker body) {
    if (disposed) return;
    try {
      if (invoker != null && invoker.IsHandleCreated && invoker.InvokeRequired) invoker.BeginInvoke(body);
      else body();
    } catch { }
  }

  static WavItem ParseWav(byte[] bytes) {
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
    return new WavItem { pcm = pcm, channels = channels, sampleRate = sampleRate, bits = bits };
  }

  static StreamSession NewSession(string streamId, string tag, int sampleRate, int channels, int bits) {
    if (sampleRate < 8000 || sampleRate > 96000) throw new InvalidOperationException("不支持的采样率: " + sampleRate);
    if (channels < 1 || channels > 2) throw new InvalidOperationException("不支持的声道数: " + channels);
    int align = channels * Math.Max(1, bits / 8);
    int blockBytes = (sampleRate * BLOCK_MS / 1000) * align;
    if (blockBytes > POOL_BUF_BYTES) blockBytes = POOL_BUF_BYTES;
    blockBytes = Math.Max(align, blockBytes - blockBytes % align);
    return new StreamSession {
      streamId = streamId, tag = tag ?? "", sampleRate = (ushort)sampleRate, channels = (ushort)channels, bits = (ushort)bits,
      blockBytes = blockBytes, blockAlign = align, startUtc = DateTime.UtcNow
    };
  }

  // 旧 WAV 入口：解析后转为同一条流式播放管线（保证 tts_done 时长真实、事件字段兼容）
  public Dictionary<string, object> Enqueue(string wavPath, string tag) {
    if (disposed) throw new InvalidOperationException("tts player disposed");
    byte[] bytes = File.ReadAllBytes(wavPath);
    try { File.Delete(wavPath); } catch { }
    var item = ParseWav(bytes);
    string cleanTag = tag ?? "";
    string sid = "wav-" + (Interlocked.Increment(ref seq)).ToString() + "-" + cleanTag;
    StreamSession s = NewSession(sid, cleanTag, item.sampleRate, item.channels, item.bits);
    Post(delegate {
      streamQueue.Enqueue(s);
      AppendPcm(s, item.pcm);
      s.inputEnded = true;
      PumpNext();
    });
    return new Dictionary<string, object> { { "queued", true } };
  }

  public Dictionary<string, object> BeginStream(string streamId, string tag, int sampleRate, int channels, int bits) {
    if (disposed) throw new InvalidOperationException("tts player disposed");
    if (string.IsNullOrEmpty(streamId)) throw new InvalidOperationException("streamId 不能为空");
    var s = NewSession(streamId, tag, sampleRate, channels, bits);
    Post(delegate {
      streamQueue.Enqueue(s);
      PumpNext();
    });
    return new Dictionary<string, object> { { "queued", true } };
  }

  public Dictionary<string, object> FeedStream(string streamId, string dataBase64) {
    if (string.IsNullOrEmpty(streamId) || string.IsNullOrEmpty(dataBase64)) return new Dictionary<string, object> { { "fed", false } };
    byte[] pcm;
    try { pcm = Convert.FromBase64String(dataBase64); } catch { throw new InvalidOperationException("dataBase64 不是有效 base64"); }
    if (pcm.Length > POOL_BUF_BYTES * 4) throw new InvalidOperationException("单块 PCM 过大，请切分为小片");
    Post(delegate {
      var s = FindSession(streamId);
      if (s == null || s.inputEnded) return;
      AppendPcm(s, pcm);
      if (s.active) PumpSession(s);
    });
    return new Dictionary<string, object> { { "fed", true } };
  }

  public Dictionary<string, object> EndStream(string streamId) {
    if (string.IsNullOrEmpty(streamId)) return new Dictionary<string, object> { { "ended", false } };
    Post(delegate {
      var s = FindSession(streamId);
      if (s == null || s.inputEnded) return;
      s.inputEnded = true;
      if (s.active) {
        PumpSession(s);
        TryFinishActive();
      }
    });
    return new Dictionary<string, object> { { "ended", true } };
  }

  StreamSession FindSession(string streamId) {
    if (activeStream != null && activeStream.streamId == streamId) return activeStream;
    foreach (var s in streamQueue) if (s.streamId == streamId) return s;
    return null;
  }

  void AppendPcm(StreamSession s, byte[] pcm) {
    if (pcm == null || pcm.Length == 0) return;
    s.parts.Enqueue(pcm);
    s.pendingBytes += pcm.Length;
  }

  int CopyPending(StreamSession s, byte[] dest, int count) {
    int written = 0;
    while (written < count && s.parts.Count > 0) {
      byte[] head = s.parts.Peek();
      int avail = head.Length - s.headOffset;
      int n = Math.Min(avail, count - written);
      Buffer.BlockCopy(head, s.headOffset, dest, written, n);
      s.headOffset += n;
      written += n;
      if (s.headOffset >= head.Length) { s.parts.Dequeue(); s.headOffset = 0; }
    }
    s.pendingBytes -= written;
    return written;
  }

  void PumpNext() {
    if (activeStream != null || disposed) return;
    while (streamQueue.Count > 0 && activeStream == null) {
      var s = streamQueue.Dequeue();
      s.active = true;
      activeStream = s;
      try {
        var fmt = new WAVEFORMATEX {
          wFormatTag = 1, nChannels = s.channels, nSamplesPerSec = s.sampleRate,
          wBitsPerSample = s.bits, nBlockAlign = (ushort)s.blockAlign,
          nAvgBytesPerSec = s.sampleRate * (uint)s.blockAlign, cbSize = 0
        };
        IntPtr h;
        uint rc = waveOutOpen(out h, -1, ref fmt, IntPtr.Zero, IntPtr.Zero, 0);
        if (rc != 0) throw new InvalidOperationException("waveOutOpen 失败 code=" + rc);
        s.hwo = h;
        s.startUtc = DateTime.UtcNow;
        PumpSession(s);
        if (s.inputEnded && s.pendingBytes == 0 && s.outstanding == 0) TryFinishActive();
      } catch (Exception ex) {
        activeStream = null;
        CloseDevice(s, true);
        emitEvent(new Dictionary<string, object> { { "event", "tts_error" }, { "tag", s.tag }, { "error", ex.Message } });
      }
    }
  }

  void WriteBlock(StreamSession s, PoolBlock b, int bytes) {
    int cbwh = Marshal.SizeOf(typeof(WAVEHDR));
    if (b.prepared) {
      waveOutUnprepareHeader(s.hwo, b.hdrPtr, (uint)cbwh);
      b.prepared = false;
    }
    var hdr = new WAVEHDR { lpData = b.pin.AddrOfPinnedObject(), dwBufferLength = (uint)bytes, dwFlags = 0 };
    Marshal.StructureToPtr(hdr, b.hdrPtr, false);
    uint prep = waveOutPrepareHeader(s.hwo, b.hdrPtr, (uint)cbwh);
    if (prep != 0) throw new InvalidOperationException("waveOutPrepareHeader 失败 code=" + prep);
    b.prepared = true;
    uint wr = waveOutWrite(s.hwo, b.hdrPtr, (uint)cbwh);
    if (wr != 0) throw new InvalidOperationException("waveOutWrite 失败 code=" + wr);
    b.inUse = true;
    s.outstanding++;
    if (!s.leased.Contains(b)) s.leased.Add(b);
    if (!s.hasFirstWrite) {
      s.hasFirstWrite = true;
      s.firstWriteUtc = DateTime.UtcNow;
      s.openToFirstWriteMs = (long)(s.firstWriteUtc - s.startUtc).TotalMilliseconds;
      emitEvent(new Dictionary<string, object> { { "event", "tts_first_chunk" }, { "tag", s.tag }, { "playStartMs", s.openToFirstWriteMs } });
    }
  }

  void PumpSession(StreamSession s) {
    if (!s.active || s.hwo == IntPtr.Zero || disposed) return;
    try {
      while (s.pendingBytes >= s.blockBytes || (s.inputEnded && s.pendingBytes > 0)) {
        PoolBlock free = null;
        for (int i = 0; i < pool.Length; i++) if (!pool[i].inUse) { free = pool[i]; break; }
        if (free == null) return;
        int n = Math.Min(s.blockBytes, s.pendingBytes);
        int got = CopyPending(s, free.buf, n);
        WriteBlock(s, free, got);
      }
    } catch (Exception ex) {
      // 播放中途驱动异常：重置并结束该会话，避免卡死后续朗读队列
      waveOutReset(s.hwo);
      var failed = s;
      activeStream = null;
      CloseDevice(failed, true);
      emitEvent(new Dictionary<string, object> { { "event", "tts_error" }, { "tag", failed.tag }, { "error", ex.Message } });
      PumpNext();
    }
  }

  void CheckDone() {
    if (activeStream == null || activeStream.hwo == IntPtr.Zero) return;
    var s = activeStream;
    int cbwh = Marshal.SizeOf(typeof(WAVEHDR));
    for (int i = 0; i < s.leased.Count; i++) {
      var b = s.leased[i];
      if (!b.inUse) continue;
      var hdr = (WAVEHDR)Marshal.PtrToStructure(b.hdrPtr, typeof(WAVEHDR));
      if ((hdr.dwFlags & WHDR_DONE) != 0) {
        b.inUse = false;
        s.outstanding--;
      }
    }
    if (s.inputEnded && s.outstanding == 0) {
      if (s.pendingBytes > 0) PumpSession(s);
      if (s.pendingBytes == 0 && s.outstanding == 0) TryFinishActive();
    }
  }

  void TryFinishActive() {
    if (activeStream == null) return;
    var s = activeStream;
    if (!s.inputEnded || s.pendingBytes > 0 || s.outstanding > 0) return;
    activeStream = null;
    long playMs = s.hasFirstWrite ? (long)(DateTime.UtcNow - s.firstWriteUtc).TotalMilliseconds : 0;
    CloseDevice(s, false);
    emitEvent(new Dictionary<string, object> { { "event", "tts_done" }, { "tag", s.tag }, { "interrupted", false }, { "playMs", playMs } });
    PumpNext();
  }

  void CloseDevice(StreamSession s, bool resetFirst) {
    try {
      if (s.hwo != IntPtr.Zero && resetFirst) waveOutReset(s.hwo);
      int cbwh = Marshal.SizeOf(typeof(WAVEHDR));
      for (int i = 0; i < s.leased.Count; i++) {
        var b = s.leased[i];
        try { if (b.prepared && s.hwo != IntPtr.Zero) waveOutUnprepareHeader(s.hwo, b.hdrPtr, (uint)cbwh); } catch { }
        b.prepared = false;
        b.inUse = false;
      }
      s.leased.Clear();
      s.outstanding = 0;
      s.parts.Clear();
      s.pendingBytes = 0;
      if (s.hwo != IntPtr.Zero) { try { waveOutClose(s.hwo); } catch { } s.hwo = IntPtr.Zero; }
    } catch { }
  }

  public Dictionary<string, object> StopAll() {
    Post(delegate {
      int cleared = streamQueue.Count + (activeStream != null ? 1 : 0);
      streamQueue.Clear();
      if (activeStream != null) {
        var stopped = activeStream;
        activeStream = null;
        CloseDevice(stopped, true);
      }
      emitEvent(new Dictionary<string, object> { { "event", "tts_stopped" }, { "cancelledCount", cleared } });
    });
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
        streamQueue.Clear();
        if (activeStream != null) { var s = activeStream; activeStream = null; CloseDevice(s, true); }
        for (int i = 0; i < pool.Length; i++) pool[i].ReleaseMem();
      });
      if (invoker != null) invoker.BeginInvoke((MethodInvoker)delegate { if (timer != null) timer.Stop(); Application.ExitThread(); });
    } catch { }
  }
}
