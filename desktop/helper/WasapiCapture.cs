using System;
using System.Runtime.InteropServices;
using System.Threading;

// Shared-mode capture on the Windows default input. The audio engine converts
// the endpoint format to the same 20 ms PCM frames consumed by Paraformer.
internal sealed class WasapiCapture : IDisposable {
  internal const int SampleRate = 16000;
  const int FrameBytes = SampleRate / 50 * 2;
  const uint EventCallback = 0x00040000;
  const uint AutoConvertPcm = 0x80000000;
  const uint Silent = 2;

  readonly EventWaitHandle stop = new ManualResetEvent(false);
  readonly EventWaitHandle ready = new ManualResetEvent(false);
  readonly Thread thread;
  Exception startupError;
  readonly Action<byte[]> onFrame;
  readonly Action<Exception> onError;

  internal WasapiCapture(Action<byte[]> onFrame, Action<Exception> onError) {
    this.onFrame = onFrame;
    this.onError = onError;
    thread = new Thread(Run) { IsBackground = true };
    thread.SetApartmentState(ApartmentState.STA);
    thread.Start();
  }

  internal void WaitForInput() {
    if (!ready.WaitOne(1800)) throw new TimeoutException("Windows 麦克风在 1.8 秒内未返回音频");
    if (startupError != null) throw startupError;
  }

  void Run() {
    object enumerator = null;
    IMMDevice device = null;
    object audio = null;
    object capture = null;
    bool received = false;
    try {
      using (var packetReady = new AutoResetEvent(false)) {
        enumerator = new MMDeviceEnumerator();
        var devices = (IMMDeviceEnumerator)enumerator;
        devices.GetDefaultAudioEndpoint(1, 1, out device);
        Guid clientId = typeof(IAudioClient).GUID;
        device.Activate(ref clientId, 23, IntPtr.Zero, out audio);
        var client = (IAudioClient)audio;
        var format = new WaveFormat {
          formatTag = 1, channels = 1, sampleRate = SampleRate,
          bytesPerSecond = SampleRate * 2, blockAlign = 2, bitsPerSample = 16
        };
        client.Initialize(0, EventCallback | AutoConvertPcm, 0, 0, ref format, IntPtr.Zero);
        client.SetEventHandle(packetReady.SafeWaitHandle.DangerousGetHandle());
        Guid captureId = typeof(IAudioCaptureClient).GUID;
        client.GetService(ref captureId, out capture);
        var input = (IAudioCaptureClient)capture;
        var events = new WaitHandle[] { stop, packetReady };
        var block = new byte[FrameBytes];
        int filled = 0;
        client.Start();
        try {
          while (true) {
            int signal = WaitHandle.WaitAny(events, 1800);
            if (signal == 0) break;
            if (signal == WaitHandle.WaitTimeout) throw new TimeoutException("Windows 麦克风停止返回音频");
            uint packet;
            input.GetNextPacketSize(out packet);
            while (packet != 0 && !stop.WaitOne(0)) {
              IntPtr data;
              uint frames, flags;
              ulong devicePosition, clockPosition;
              input.GetBuffer(out data, out frames, out flags, out devicePosition, out clockPosition);
              try {
                int bytes = checked((int)frames * 2);
                for (int offset = 0; offset < bytes;) {
                  int length = Math.Min(bytes - offset, FrameBytes - filled);
                  if ((flags & Silent) != 0) Array.Clear(block, filled, length);
                  else Marshal.Copy(IntPtr.Add(data, offset), block, filled, length);
                  offset += length;
                  filled += length;
                  if (filled != FrameBytes) continue;
                  if (!received) {
                    received = true;
                    ready.Set();
                  }
                  onFrame(block);
                  filled = 0;
                }
              } finally { input.ReleaseBuffer(frames); }
              input.GetNextPacketSize(out packet);
            }
          }
        } finally {
          client.Stop();
        }
      }
    } catch (Exception error) {
      if (!received) startupError = error;
      else if (!stop.WaitOne(0)) onError(error);
    } finally {
      ready.Set();
      Release(capture);
      Release(audio);
      Release(device);
      Release(enumerator);
    }
  }

  static void Release(object value) {
    if (value != null) Marshal.ReleaseComObject(value);
  }

  public void Dispose() {
    stop.Set();
    thread.Join();
    ready.Dispose();
    stop.Dispose();
  }

  [StructLayout(LayoutKind.Sequential, Pack = 2)]
  struct WaveFormat {
    public ushort formatTag, channels;
    public uint sampleRate, bytesPerSecond;
    public ushort blockAlign, bitsPerSample, extraSize;
  }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumerator {}

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    void EnumAudioEndpoints();
    void GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    void Activate(ref Guid iid, uint context, IntPtr activation, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
  }

  [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioClient {
    void Initialize(int mode, uint flags, long duration, long period, ref WaveFormat format, IntPtr session);
    void GetBufferSize();
    void GetStreamLatency();
    void GetCurrentPadding();
    void IsFormatSupported();
    void GetMixFormat();
    void GetDevicePeriod();
    void Start();
    void Stop();
    void Reset();
    void SetEventHandle(IntPtr handle);
    void GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
  }

  [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioCaptureClient {
    void GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong clockPosition);
    void ReleaseBuffer(uint frames);
    void GetNextPacketSize(out uint frames);
  }
}
