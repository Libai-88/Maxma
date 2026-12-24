using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace MaxmaSpeechAsr
{
  internal sealed class PartialInfo
  {
    public string Text;
    public long SinceBeginMs;
    public bool Endpoint;
  }

  internal sealed class FinalInfo
  {
    public string Text;
    public long DecodeMs;
    public long SinceBeginMs;
  }

  /// 封装 sherpa-onnx 在线（transducer/paraformer）或离线（SenseVoice）识别器；所有 native 句柄配对销毁。
  internal sealed class AsrEngine : IDisposable
  {
    internal readonly string Kind;
    readonly string modelDir;
    readonly string tokensPath;
    readonly string hotwordsFile;
    readonly int threads;
    readonly float rule2;
    readonly bool enableEndpoint;
    readonly bool isOnline, isParaformer;
    IntPtr rec = IntPtr.Zero, stream = IntPtr.Zero;
    string lastPartial = "";
    long utterStartMs = 0, firstPartialMs = -1;
    readonly MemoryStream pcmBuf = new MemoryStream();

    internal long LoadMs { get; private set; }

    public AsrEngine(string kind, string modelDir, int threads, bool enableEndpoint, float rule2, string hotwordsFile)
    {
      this.Kind = kind;
      this.modelDir = modelDir;
      this.threads = threads > 0 ? threads : 2;
      this.enableEndpoint = enableEndpoint;
      this.rule2 = rule2 > 0 ? rule2 : 0.4f;
      this.hotwordsFile = hotwordsFile;
      this.isOnline = kind == "online-transducer" || kind == "online-paraformer";
      this.isParaformer = kind == "online-paraformer";
      if (!isOnline && kind != "offline-sensevoice") throw new InvalidOperationException("未知 ASR kind: " + kind);
      this.tokensPath = FindFile(modelDir, "tokens.txt");
    }

    static string FindFile(string dir, string name)
    {
      string p = Path.Combine(dir, name);
      if (!File.Exists(p)) throw new FileNotFoundException("模型缺少文件 " + name, p);
      return p.Replace('\\', '/');
    }

    static string FindByExt(string dir, string mustContain, string ext)
    {
      foreach (string f in Directory.GetFiles(dir, "*" + ext))
      {
        string n = Path.GetFileName(f).ToLowerInvariant();
        if (n.Contains(mustContain) && n.EndsWith(ext)) return f.Replace('\\', '/');
      }
      throw new FileNotFoundException("模型目录找不到匹配文件: " + mustContain + " in " + dir);
    }

    public void Init()
    {
      var sw = Stopwatch.StartNew();
      if (isOnline) InitOnline();
      else InitOffline();
      LoadMs = sw.ElapsedMilliseconds;
    }

    void InitOnline()
    {
      string enc, dec, joiner = null;
      if (isParaformer)
      {
        enc = FindByExt(modelDir, "encoder", ".onnx");
        dec = FindByExt(modelDir, "decoder", ".onnx");
      }
      else
      {
        enc = FindByExt(modelDir, "encoder", ".onnx");
        dec = FindByExt(modelDir, "decoder", ".onnx");
        joiner = FindByExt(modelDir, "joiner", ".onnx");
      }
      if (!File.Exists(enc) || !File.Exists(dec)) throw new FileNotFoundException("encoder/decoder 不存在");

      using (var a = new Utf8Allocs())
      {
        var cfg = new OnlineRecognizerConfig();
        cfg.feat_config = new FeatureConfig { sample_rate = 16000, feature_dim = 80 };
        if (isParaformer)
        {
          cfg.model_config.paraformer.encoder = a.Add(enc);
          cfg.model_config.paraformer.decoder = a.Add(dec);
        }
        else
        {
          cfg.model_config.transducer.encoder = a.Add(enc);
          cfg.model_config.transducer.decoder = a.Add(dec);
          cfg.model_config.transducer.joiner = a.Add(joiner);
        }
        cfg.model_config.tokens = a.Add(tokensPath);
        cfg.model_config.num_threads = threads;
        cfg.model_config.provider = a.Add("cpu");
        cfg.model_config.debug = 0;
        cfg.decoding_method = a.Add("greedy_search");
        cfg.max_active_paths = 4;
        cfg.enable_endpoint = enableEndpoint ? 1 : 0;
        cfg.rule1_min_trailing_silence = 2.4f;
        cfg.rule2_min_trailing_silence = rule2;
        cfg.rule3_min_utterance_length = 20.0f;
        if (!string.IsNullOrEmpty(hotwordsFile) && File.Exists(hotwordsFile)) cfg.hotwords_file = a.Add(hotwordsFile.Replace('\\', '/'));
        cfg.hotwords_score = 1.5f;
        cfg.blank_penalty = 0.0f;
        rec = Native.SherpaOnnxCreateOnlineRecognizer(ref cfg);
      }
      if (rec == IntPtr.Zero) throw new InvalidOperationException("SherpaOnnxCreateOnlineRecognizer 返回空指针（模型文件或类型不匹配）");
    }

    void InitOffline()
    {
      string model = FindByExt(modelDir, "model", ".onnx");
      using (var a = new Utf8Allocs())
      {
        var cfg = new OfflineRecognizerConfig();
        cfg.feat_config = new FeatureConfig { sample_rate = 16000, feature_dim = 80 };
        cfg.model_config.sense_voice.model = a.Add(model);
        cfg.model_config.sense_voice.language = a.Add("auto");
        cfg.model_config.sense_voice.use_itn = 1;
        cfg.model_config.tokens = a.Add(tokensPath);
        cfg.model_config.num_threads = threads;
        cfg.model_config.provider = a.Add("cpu");
        cfg.model_config.debug = 0;
        cfg.decoding_method = a.Add("greedy_search");
        cfg.max_active_paths = 4;
        rec = Native.SherpaOnnxCreateOfflineRecognizer(ref cfg);
      }
      if (rec == IntPtr.Zero) throw new InvalidOperationException("SherpaOnnxCreateOfflineRecognizer 返回空指针");
    }

    public void Begin()
    {
      CloseStream();
      lastPartial = "";
      firstPartialMs = -1;
      utterStartMs = NowMs();
      pcmBuf.SetLength(0);
      if (isOnline)
      {
        stream = Native.SherpaOnnxCreateOnlineStream(rec);
        if (stream == IntPtr.Zero) throw new InvalidOperationException("CreateOnlineStream 返回空指针");
      }
    }

    static long NowMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }

    public PartialInfo PushPcm(byte[] pcm16le)
    {
      if (pcm16le == null || pcm16le.Length < 2) return null;
      int count = pcm16le.Length / 2;
      float[] samples = new float[count];
      for (int i = 0; i < count; i++) samples[i] = (short)(pcm16le[i * 2] | (pcm16le[i * 2 + 1] << 8)) / 32768f;
      return PushSamples(samples);
    }

    public PartialInfo PushSamples(float[] samples)
    {
      if (samples == null || samples.Length == 0) return null;
      if (!isOnline)
      {
        byte[] bytes = new byte[samples.Length * 2];
        for (int i = 0; i < samples.Length; i++)
        {
          short s = (short)Math.Max(-32768, Math.Min(32767, (int)(samples[i] * 32767f)));
          bytes[i * 2] = (byte)(s & 0xff);
          bytes[i * 2 + 1] = (byte)((s >> 8) & 0xff);
        }
        if (pcmBuf.Length + bytes.Length <= 30 * 16000 * 2) pcmBuf.Write(bytes, 0, bytes.Length);
        return null;
      }
      if (stream == IntPtr.Zero) Begin();
      GCHandle pin = GCHandle.Alloc(samples, GCHandleType.Pinned);
      try
      {
        Native.SherpaOnnxOnlineStreamAcceptWaveform(stream, 16000, pin.AddrOfPinnedObject(), samples.Length);
      }
      finally { pin.Free(); }

      int guard = 0;
      while (guard++ < 200 && Native.SherpaOnnxIsOnlineStreamReady(rec, stream) == 1)
        Native.SherpaOnnxDecodeOnlineStream(rec, stream);

      string text = ReadOnlineText();
      bool ep = enableEndpoint && Native.SherpaOnnxOnlineStreamIsEndpoint(rec, stream) != 0;
      if (!string.IsNullOrEmpty(text) && text != lastPartial)
      {
        lastPartial = text;
        if (firstPartialMs < 0) firstPartialMs = NowMs() - utterStartMs;
        return new PartialInfo { Text = text, SinceBeginMs = firstPartialMs, Endpoint = ep };
      }
      if (ep)
      {
        string seg = lastPartial;
        ResetForNextUtteranceAfterEndpoint();
        return new PartialInfo { Text = seg, SinceBeginMs = firstPartialMs, Endpoint = true };
      }
      return null;
    }

    string ReadOnlineText()
    {
      IntPtr r = Native.SherpaOnnxGetOnlineStreamResult(rec, stream);
      try
      {
        var res = (OnlineRecognizerResult)Marshal.PtrToStructure(r, typeof(OnlineRecognizerResult));
        return NativeText.PtrToUtf8(res.text);
      }
      finally
      {
        if (r != IntPtr.Zero) Native.SherpaOnnxDestroyOnlineRecognizerResult(r);
      }
    }

    void ResetForNextUtteranceAfterEndpoint()
    {
      if (stream != IntPtr.Zero) { Native.SherpaOnnxOnlineStreamReset(rec, stream); }
      lastPartial = "";
      utterStartMs = NowMs();
    }

    public FinalInfo End()
    {
      long endStart = NowMs();
      string text = "";
      if (isOnline)
      {
        if (stream != IntPtr.Zero)
        {
          using (var a = new Utf8Allocs())
          {
            // 尾静音补齐特征帧，避免句尾最后一个音节被在线 chunk 边界截断
            float[] tail = new float[16000 * 3 / 10];
            GCHandle tailPin = GCHandle.Alloc(tail, GCHandleType.Pinned);
            try { Native.SherpaOnnxOnlineStreamAcceptWaveform(stream, 16000, tailPin.AddrOfPinnedObject(), tail.Length); }
            finally { tailPin.Free(); }
            if (isParaformer) Native.SherpaOnnxOnlineStreamSetOption(stream, a.Add("is_final"), a.Add("1"));
            Native.SherpaOnnxOnlineStreamInputFinished(stream);
            int guard = 0;
            while (guard++ < 300 && Native.SherpaOnnxIsOnlineStreamReady(rec, stream) == 1)
              Native.SherpaOnnxDecodeOnlineStream(rec, stream);
            text = ReadOnlineText();
          }
        }
      }
      else if (pcmBuf.Length > 320)
      {
        float[] samples = WavBytesToFloats(pcmBuf.ToArray());
        IntPtr offStream = Native.SherpaOnnxCreateOfflineStream(rec);
        if (offStream == IntPtr.Zero) throw new InvalidOperationException("CreateOfflineStream 失败");
        GCHandle pin = GCHandle.Alloc(samples, GCHandleType.Pinned);
        try
        {
          Native.SherpaOnnxAcceptWaveformOffline(offStream, 16000, pin.AddrOfPinnedObject(), samples.Length);
        }
        finally { pin.Free(); }
        try
        {
          Native.SherpaOnnxDecodeOfflineStream(rec, offStream);
          IntPtr r = Native.SherpaOnnxGetOfflineStreamResult(offStream);
          try
          {
            var res = (OfflineRecognizerResult)Marshal.PtrToStructure(r, typeof(OfflineRecognizerResult));
            text = NativeText.PtrToUtf8(res.text);
          }
          finally { if (r != IntPtr.Zero) Native.SherpaOnnxDestroyOfflineRecognizerResult(r); }
        }
        finally { Native.SherpaOnnxDestroyOfflineStream(offStream); }
      }
      pcmBuf.SetLength(0);
      return new FinalInfo { Text = (text ?? "").Trim(), DecodeMs = NowMs() - endStart, SinceBeginMs = NowMs() - utterStartMs };
    }

    static float[] WavBytesToFloats(byte[] pcm16le)
    {
      int count = pcm16le.Length / 2;
      float[] f = new float[count];
      for (int i = 0; i < count; i++) f[i] = (short)(pcm16le[i * 2] | (pcm16le[i * 2 + 1] << 8)) / 32768f;
      return f;
    }

    void CloseStream()
    {
      if (stream != IntPtr.Zero)
      {
        if (isOnline) Native.SherpaOnnxDestroyOnlineStream(stream);
        else Native.SherpaOnnxDestroyOfflineStream(stream);
        stream = IntPtr.Zero;
      }
    }

    public void Dispose()
    {
      CloseStream();
      if (rec != IntPtr.Zero)
      {
        if (isOnline) Native.SherpaOnnxDestroyOnlineRecognizer(rec);
        else Native.SherpaOnnxDestroyOfflineRecognizer(rec);
        rec = IntPtr.Zero;
      }
    }
  }

  public static class SpeechAsrProgram
  {
    static readonly object WriteLock = new object();
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    static StreamWriter writer;

    static void Send(Dictionary<string, object> obj)
    {
      string line = Json.Serialize(obj);
      lock (WriteLock) { writer.WriteLine(line); writer.Flush(); }
    }

    static string Arg(IDictionary<string, object> d, string k, string def)
    {
      object v; return d != null && d.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : def;
    }

    public static int Main(string[] args)
    {
      writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
      var opts = ParseArgs(args);
      string dllDir = Opt(opts, "--dll-dir", AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\', '/');
      try { Native.SetDllDirectory(dllDir); } catch { }

      bool isSelfTest = opts.ContainsKey("--self-test") || args.Length > 0 && args[0] == "--self-test";
      if (isSelfTest) return RunSelfTest(opts);

      string kind = Opt(opts, "--kind", "online-transducer");
      string modelDir = Opt(opts, "--model-dir", "");
      int threads = int.Parse(Opt(opts, "--threads", "2"));
      bool enableEp = Opt(opts, "--enable-endpoint", "0") == "1";
      float rule2 = float.Parse(Opt(opts, "--rule2", "0.4"), System.Globalization.CultureInfo.InvariantCulture);

      AsrEngine engine = new AsrEngine(kind, modelDir, threads, enableEp, rule2, Opt(opts, "--hotwords", ""));
      try
      {
        engine.Init();
      }
      catch (Exception ex)
      {
        Send(new Dictionary<string, object> { { "event", "fatal" }, { "ok", false }, { "message", ex.Message } });
        engine.Dispose();
        return 3;
      }

      Send(new Dictionary<string, object> { { "event", "ready" }, { "ok", true }, { "kind", kind }, { "loadMs", engine.LoadMs }, { "pid", Process.GetCurrentProcess().Id }, { "layoutOk", true } });

      int exitCode = 0;
      try
      {
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
          if (string.IsNullOrWhiteSpace(line)) continue;
          Dictionary<string, object> req = null;
          object idObj = null;
          try
          {
            req = Json.Deserialize<Dictionary<string, object>>(line);
            idObj = req.ContainsKey("id") ? req["id"] : null;
            string cmd = Arg(req, "cmd", "");
            if (cmd == "ping")
            {
              Send(new Dictionary<string, object> { { "ok", true }, { "id", idObj }, { "cmd", "ping" } });
            }
            else if (cmd == "begin")
            {
              engine.Begin();
              Send(new Dictionary<string, object> { { "ok", true }, { "id", idObj }, { "cmd", "begin" } });
            }
            else if (cmd == "pcm")
            {
              string b64 = Arg(req, "pcmBase64", "");
              var p = string.IsNullOrEmpty(b64) ? null : engine.PushPcm(Convert.FromBase64String(b64));
              if (p != null && !string.IsNullOrEmpty(p.Text)) Send(new Dictionary<string, object> { { "event", "partial" }, { "text", p.Text }, { "sinceBeginMs", p.SinceBeginMs } });
              if (p != null && p.Endpoint) Send(new Dictionary<string, object> { { "event", "endpoint" }, { "text", p.Text } });
            }
            else if (cmd == "end")
            {
              var r = engine.End();
              Send(new Dictionary<string, object> { { "event", "final" }, { "id", idObj }, { "text", r.Text }, { "finalDecodeMs", r.DecodeMs }, { "utterMs", r.SinceBeginMs } });
            }
            else if (cmd == "quit")
            {
              Send(new Dictionary<string, object> { { "ok", true }, { "id", idObj }, { "bye", true } });
              break;
            }
            else
            {
              Send(new Dictionary<string, object> { { "ok", false }, { "id", idObj }, { "error", "未知命令: " + cmd } });
            }
          }
          catch (Exception ex)
          {
            Send(new Dictionary<string, object> { { "ok", false }, { "id", idObj }, { "event", "error" }, { "message", ex.Message } });
          }
        }
      }
      finally
      {
        engine.Dispose();
      }
      return exitCode;
    }

    static string Opt(IDictionary<string, string> o, string k, string def)
    {
      string v; return o.TryGetValue(k, out v) ? v : def;
    }

    static Dictionary<string, string> ParseArgs(string[] args)
    {
      var d = new Dictionary<string, string>();
      for (int i = 0; i < args.Length; i++)
      {
        string a = args[i];
        if (!a.StartsWith("--")) continue;
        if (i + 1 < args.Length && !args[i + 1].StartsWith("--")) d[a] = args[++i];
        else d[a] = "1";
      }
      return d;
    }

    static int RunSelfTest(Dictionary<string, string> opts)
    {
      string bad = SherpaLayoutManifest.VerifyOffsets();
      string modelDir = Opt(opts, "--model-dir", "");
      string kind = Opt(opts, "--kind", "online-transducer");
      string wav = Opt(opts, "--wav", "");
      var res = new Dictionary<string, object>();
      AsrEngine engine = null;
      try
      {
        res["layoutOk"] = string.IsNullOrEmpty(bad);
        if (!string.IsNullOrEmpty(bad)) { res["ok"] = false; res["error"] = bad; Send(res); return 2; }
        res["version"] = NativeText.PtrToUtf8(Native.SherpaOnnxGetVersionStr());
        res["onnxruntime"] = NativeText.PtrToUtf8(Native.SherpaOnnxGetOnnxruntimeVersionStr());
        res["modelLoaded"] = false;
        if (!string.IsNullOrEmpty(modelDir))
        {
          engine = new AsrEngine(kind, modelDir, int.Parse(Opt(opts, "--threads", "2")), false, 0.4f, "");
          engine.Init();
          res["modelLoaded"] = true;
          res["kind"] = kind;
          res["loadMs"] = engine.LoadMs;
          if (!string.IsNullOrEmpty(wav))
          {
            engine.Begin();
            float[] all = Wav16k.ReadMono16k(wav);
            int chunk = 3200; // 0.2s at 16kHz
            for (int off = 0; off < all.Length; off += chunk)
            {
              int n = Math.Min(chunk, all.Length - off);
              float[] part = new float[n];
              Array.Copy(all, off, part, 0, n);
              engine.PushSamples(part);
            }
            var fin = engine.End();
            res["text"] = fin.Text;
            res["finalDecodeMs"] = fin.DecodeMs;
          }
          engine.Dispose();
          engine = null;
        }
        res["ok"] = true;
        Send(res);
        return 0;
      }
      catch (Exception ex)
      {
        res["ok"] = false;
        res["error"] = ex.Message;
        Send(res);
        return 1;
      }
      finally
      {
        if (engine != null) engine.Dispose();
      }
    }
  }
}
