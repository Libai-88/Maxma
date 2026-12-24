using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace MaxmaSpeechAsr
{
  internal static class Native
  {
    internal const string Dll = "sherpa-onnx-c-api.dll";

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    internal static extern bool SetDllDirectory(string lpPathName);

    [DllImport(Dll)] internal static extern IntPtr SherpaOnnxGetVersionStr();
    [DllImport(Dll)] internal static extern IntPtr SherpaOnnxGetOnnxruntimeVersionStr();

    [DllImport(Dll)] internal static extern IntPtr SherpaOnnxCreateOnlineRecognizer(ref OnlineRecognizerConfig config);
    [DllImport(Dll)] internal static extern void SherpaOnnxDestroyOnlineRecognizer(IntPtr recognizer);
    [DllImport(Dll)] internal static extern IntPtr SherpaOnnxCreateOnlineStream(IntPtr recognizer);
    [DllImport(Dll)] internal static extern void SherpaOnnxDestroyOnlineStream(IntPtr stream);
    [DllImport(Dll)] internal static extern void SherpaOnnxOnlineStreamAcceptWaveform(IntPtr stream, int sampleRate, IntPtr samples, int n);
    [DllImport(Dll)] internal static extern int SherpaOnnxIsOnlineStreamReady(IntPtr recognizer, IntPtr stream);
    [DllImport(Dll)] internal static extern void SherpaOnnxDecodeOnlineStream(IntPtr recognizer, IntPtr stream);
    [DllImport(Dll)] internal static extern IntPtr SherpaOnnxGetOnlineStreamResult(IntPtr recognizer, IntPtr stream);
    [DllImport(Dll)] internal static extern void SherpaOnnxDestroyOnlineRecognizerResult(IntPtr r);
    [DllImport(Dll)] internal static extern int SherpaOnnxOnlineStreamIsEndpoint(IntPtr recognizer, IntPtr stream);
    [DllImport(Dll)] internal static extern void SherpaOnnxOnlineStreamReset(IntPtr recognizer, IntPtr stream);
    [DllImport(Dll)] internal static extern void SherpaOnnxOnlineStreamInputFinished(IntPtr stream);
    [DllImport(Dll)] internal static extern void SherpaOnnxOnlineStreamSetOption(IntPtr stream, IntPtr key, IntPtr value);

    [DllImport(Dll)] internal static extern IntPtr SherpaOnnxCreateOfflineRecognizer(ref OfflineRecognizerConfig config);
    [DllImport(Dll)] internal static extern void SherpaOnnxDestroyOfflineRecognizer(IntPtr recognizer);
    [DllImport(Dll)] internal static extern IntPtr SherpaOnnxCreateOfflineStream(IntPtr recognizer);
    [DllImport(Dll)] internal static extern void SherpaOnnxDestroyOfflineStream(IntPtr stream);
    [DllImport(Dll)] internal static extern void SherpaOnnxAcceptWaveformOffline(IntPtr stream, int sampleRate, IntPtr samples, int n);
    [DllImport(Dll)] internal static extern void SherpaOnnxDecodeOfflineStream(IntPtr recognizer, IntPtr stream);
    [DllImport(Dll)] internal static extern IntPtr SherpaOnnxGetOfflineStreamResult(IntPtr stream);
    [DllImport(Dll)] internal static extern void SherpaOnnxDestroyOfflineRecognizerResult(IntPtr r);
  }

  /// 管理一次 native 调用期间分配的 UTF-8 C 字符串指针，Dispose 时全部 FreeHGlobal 防泄漏。
  internal sealed class Utf8Allocs : IDisposable
  {
    readonly List<IntPtr> ptrs = new List<IntPtr>();
    public IntPtr Add(string s)
    {
      if (string.IsNullOrEmpty(s)) return IntPtr.Zero;
      byte[] bytes = Encoding.UTF8.GetBytes(s);
      IntPtr p = Marshal.AllocHGlobal(bytes.Length + 1);
      Marshal.Copy(bytes, 0, p, bytes.Length);
      Marshal.WriteByte(p, bytes.Length, 0);
      ptrs.Add(p);
      return p;
    }
    public void Dispose()
    {
      for (int i = 0; i < ptrs.Count; i++) { try { Marshal.FreeHGlobal(ptrs[i]); } catch { } }
      ptrs.Clear();
    }
  }

  internal static class NativeText
  {
    // .NET Framework 无 Marshal.PtrToStringUTF8：手动读 UTF-8 字节到 NUL 后按 UTF-8 解码
    public static string PtrToUtf8(IntPtr p)
    {
      if (p == IntPtr.Zero) return "";
      int n = 0;
      while (n < 65536) { if (Marshal.ReadByte(p, n) == 0) break; n++; }
      if (n == 0) return "";
      byte[] bytes = new byte[n];
      Marshal.Copy(p, bytes, 0, n);
      return Encoding.UTF8.GetString(bytes);
    }
  }

  internal static class Wav16k
  {
    // 读取 PCM16 WAV（单/双声道），线性重采样为 16kHz 单声道 float[-1,1]
    public static float[] ReadMono16k(string wavPath)
    {
      byte[] b = File.ReadAllBytes(wavPath);
      if (b.Length < 44) throw new InvalidOperationException("WAV 文件过短");
      ushort channels = BitConverter.ToUInt16(b, 22);
      int rate = BitConverter.ToInt32(b, 24);
      ushort bits = BitConverter.ToUInt16(b, 34);
      if (bits != 16) throw new InvalidOperationException("仅支持 16bit PCM WAV");
      int pos = 12, off = -1;
      uint size = 0;
      while (pos + 8 <= b.Length)
      {
        string id = Encoding.ASCII.GetString(b, pos, 4);
        uint sz = BitConverter.ToUInt32(b, pos + 4);
        if (id == "data") { off = pos + 8; size = sz; break; }
        pos += 8 + (int)sz + ((sz & 1) != 0 ? 1 : 0);
      }
      if (off < 0 || off + (long)size > b.Length) throw new InvalidOperationException("WAV 缺少 data 块");
      int frames = (int)size / (2 * channels);
      float[] mono = new float[frames];
      for (int i = 0; i < frames; i++)
      {
        short s = BitConverter.ToInt16(b, off + i * 2 * channels);
        mono[i] = s / 32768f;
      }
      if (rate == 16000) return mono;
      int outLen = Math.Max(1, (int)((long)frames * 16000 / rate));
      float[] dst = new float[outLen];
      for (int i = 0; i < outLen; i++)
      {
        double srcPos = i * (double)rate / 16000;
        int idx = (int)srcPos;
        double frac = srcPos - idx;
        float a = mono[Math.Min(frames - 1, idx)];
        float c = mono[Math.Min(frames - 1, idx + 1)];
        dst[i] = (float)(a + (c - a) * frac);
      }
      return dst;
    }
  }
}
