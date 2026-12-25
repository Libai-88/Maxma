// UiaSignal.cs — UIA StructureChangedEvent 辅助信号（事件辅助 + 轮询/超时兜底，绝不纯事件驱动）。
// 思路借鉴 https://github.com/sbroenne/mcp-windows 的 StructureChangeSignal.cs（MIT License, Copyright (c) 2025 Sbroenne），
// 按本项目 C#5 与 System.Windows.Automation API 重写：
//  - 容量 1 SemaphoreSlim 合并爆发事件；回调 O(1) 立即返回，绝不在 UIA 回调线程遍历控件树；
//  - 很多 UIA provider 不可靠触发事件 → 等待永远带 50ms 轮询切片与硬超时兜底，静默 provider 也不挂死；
//  - Dispose 必须 Automation.RemoveAutomationEventHandler 退订并递减 LiveCount（供泄漏测试断言）。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Windows.Automation;

public sealed class StructureChangeSignal : IDisposable {
  readonly SemaphoreSlim sem = new SemaphoreSlim(0, 1);
  readonly AutomationElement root;
  readonly StructureChangedEventHandler handler;
  long changeCount = 0;
  int disposed = 0;
  internal static int LiveCount = 0;

  public long ChangeCount { get { return Interlocked.Read(ref changeCount); } }

  public StructureChangeSignal(AutomationElement element) {
    if (element == null) throw new ArgumentNullException("element");
    root = element;
    handler = new StructureChangedEventHandler(OnChanged);
    Automation.AddStructureChangedEventHandler(root, TreeScope.Subtree, handler);
    Interlocked.Increment(ref LiveCount);
  }

  void OnChanged(object sender, StructureChangedEventArgs e) {
    Interlocked.Increment(ref changeCount);
    try { sem.Release(); } catch (SemaphoreFullException) { } catch (ObjectDisposedException) { }
  }

  // 等待一个短切片；返回 true 表示收到结构变化信号，false 表示切片超时（调用方应继续轮询复查）
  public bool WaitSlice(int sliceMs) {
    if (disposed != 0) return false;
    try { return sem.Wait(sliceMs); } catch (ObjectDisposedException) { return false; }
  }

  public void Drain() {
    if (disposed != 0) return;
    try { while (sem.Wait(0)) { } } catch (ObjectDisposedException) { }
  }

  public void Dispose() {
    if (Interlocked.CompareExchange(ref disposed, 1, 0) != 0) return;
    try { Automation.RemoveStructureChangedEventHandler(root, handler); } catch { }
    Interlocked.Decrement(ref LiveCount);
    try { sem.Release(); } catch { }
  }
}

public static class UiaSignalHub {
  static readonly object gate = new object();
  static StructureChangeSignal current;
  static long currentHwnd = 0;

  public static void EnsureSubscription(IntPtr hwnd, AutomationElement root) {
    if (root == null) return;
    lock (gate) {
      if (current != null && currentHwnd == hwnd.ToInt64()) return;
      if (current != null) { try { current.Dispose(); } catch { } current = null; }
      try { current = new StructureChangeSignal(root); currentHwnd = hwnd.ToInt64(); }
      catch { current = null; currentHwnd = 0; }
    }
  }

  // 当前订阅的结构变化计数；-1 表示尚未订阅（无法用结构事件判断变化）
  public static long ChangeCount() {
    lock (gate) { return current != null ? current.ChangeCount : -1; }
  }

  // 等一个短切片：有订阅走信号（到达即提前返回），无订阅直接 Sleep 兜底；返回 true 表示收到结构变化信号
  public static bool SleepSlice(int sliceMs) {
    StructureChangeSignal sig;
    lock (gate) { sig = current; }
    if (sig == null) { Thread.Sleep(sliceMs); return false; }
    try {
      bool hit = sig.WaitSlice(sliceMs);
      if (hit) sig.Drain();
      return hit;
    } catch { try { Thread.Sleep(sliceMs); } catch { } return false; }
  }

  public static Dictionary<string, object> WaitForChange(int timeoutMs) {
    int ms = Math.Max(10, Math.Min(3000, timeoutMs));
    var sw = Stopwatch.StartNew();
    bool signaled = false;
    int slices = 0;
    StructureChangeSignal sig;
    lock (gate) { sig = current; }
    // 50ms 短轮询切片：即使 provider 完全不发事件，每 50ms 也能自然到期返回（超时兜底 <2s）
    while (sw.ElapsedMilliseconds < ms) {
      int rem = (int)(ms - sw.ElapsedMilliseconds);
      int slice = Math.Min(50, Math.Max(5, rem));
      slices++;
      bool hit = sig != null && sig.WaitSlice(slice);
      if (sig == null) Thread.Sleep(slice);
      if (hit) {
        sig.Drain();
        signaled = true;
        break;
      }
    }
    return new Dictionary<string, object> {
      { "waited", sw.ElapsedMilliseconds }, { "elapsedMs", sw.ElapsedMilliseconds }, { "signaled", signaled },
      { "slices", slices }, { "changeCount", sig != null ? sig.ChangeCount : 0 }, { "activeSubscriptions", StructureChangeSignal.LiveCount }
    };
  }

  public static void Cleanup() {
    lock (gate) {
      if (current != null) { try { current.Dispose(); } catch { } current = null; }
      currentHwnd = 0;
    }
  }

  public static Dictionary<string, object> SelfTestLeakAndSilent() {
    var root = AutomationElement.RootElement;
    // 先热启动一次订阅/退订：把 UIA 共享事件通道/分发线程一次性基础设施句柄初始化掉，再测每次订阅净增量
    using (var warm = new StructureChangeSignal(root)) { }
    Thread.Sleep(200);
    GC.Collect();
    long hBefore = Process.GetCurrentProcess().HandleCount;
    int tBefore = Process.GetCurrentProcess().Threads.Count;
    int baselineLive = StructureChangeSignal.LiveCount;
    int peakLive = baselineLive;
    for (int i = 0; i < 50; i++) {
      using (var s = new StructureChangeSignal(root)) {
        peakLive = Math.Max(peakLive, StructureChangeSignal.LiveCount);
        // 即使此期间收到真实桌面事件，退订后 LiveCount 也必须回落
      }
      if (StructureChangeSignal.LiveCount != baselineLive) {
        return new Dictionary<string, object> { { "ok", false }, { "error", "第 " + (i + 1) + " 次订阅退订后 LiveCount 未回落: " + StructureChangeSignal.LiveCount } };
      }
    }
    // 模拟静默 provider：在无订阅/无回调条件下 WaitForChange(120) 必须在 <2s 内按时超时返回，不挂死
    Cleanup();
    var hubRes = WaitForChange(120);
    int hubElapsed = Convert.ToInt32(hubRes["elapsedMs"]);
    int hubSlices = Convert.ToInt32(hubRes["slices"]);
    GC.Collect();
    Thread.Sleep(120);
    long hAfter = Process.GetCurrentProcess().HandleCount;
    int handleDelta = (int)(hAfter - hBefore);
    int tAfter = Process.GetCurrentProcess().Threads.Count;
    bool ok = StructureChangeSignal.LiveCount == baselineLive && peakLive <= baselineLive + 1 && hubElapsed < 2000 && hubElapsed >= 100 && handleDelta <= 24;
    return new Dictionary<string, object> {
      { "ok", ok }, { "iterations", 50 }, { "liveAfter", StructureChangeSignal.LiveCount }, { "peakLive", peakLive },
      { "handlesBefore", hBefore }, { "handlesAfter", hAfter }, { "handleDelta", handleDelta },
      { "threadsBefore", tBefore }, { "threadsAfter", tAfter },
      { "silentHubElapsedMs", hubElapsed }, { "silentHubSlices", hubSlices }, { "silentHubSignaled", hubRes["signaled"] }
    };
  }
}
