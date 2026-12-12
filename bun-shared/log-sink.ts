/**
 * log-sink.ts — 日志行异步批量落盘（前后端与内核共用）。
 *
 * 此前错误收集、前端诊断、工具审计、钩子审计都用 `fs.appendFileSync`：
 * 一次同步 I/O 一次锁，错误风暴或工具密集回合会把事件循环卡住。改为入队 +
 * 50ms 定时刷，每文件一批写，超批立即刷。
 *
 * 边界：崩溃瞬间可能丢最近一批（最多 50ms）；gracefulShutdown 显式 flush，
 * `process.on('exit')` 提供同步兜底。
 */

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";

const FLUSH_INTERVAL_MS = 50;
/** 单批上限：超过后立即刷，避免单批等待过久。 */
const MAX_BATCH_LINES = 200;

const batches = new Map<string, string[]>();
/** 每文件串行化写入：多次并发 appendFile 在同一文件上会丢批（Windows/Bun 实测）。 */
const inflight = new Map<string, Promise<void>>();
/** 文件级轮转阈值（审计日志用）；在 flush 里检查，不在热路径 stat。 */
const rotationLimits = new Map<string, number>();
let timer: ReturnType<typeof setInterval> | null = null;

/** 设置文件轮转阈值：超过时写前先改名 .1（旧 .1 删除）。 */
export function setLogRotationLimit(file: string, maxBytes: number): void {
  rotationLimits.set(file, maxBytes);
}

/** 入队一行日志；内部去掉行尾换行，由 flush 统一收口。 */
export function enqueueLogLine(file: string, line: string): void {
  if (!file || line.length === 0) return;
  const normalized = line.endsWith("\n") ? line.slice(0, -1) : line;
  let batch = batches.get(file);
  if (!batch) {
    batch = [];
    batches.set(file, batch);
  }
  batch.push(normalized);
  if (batch.length >= MAX_BATCH_LINES) void flushFile(file);
  else ensureTimer();
}

function ensureTimer(): void {
  if (timer) return;
  timer = setInterval(() => {
    void flushAll();
  }, FLUSH_INTERVAL_MS);
  timer.unref?.();
}

async function flushAll(): Promise<void> {
  const files = [...batches.keys()];
  await Promise.all(files.map((file) => flushFile(file)));
}

function rotateIfNeeded(file: string): void {
  const limit = rotationLimits.get(file);
  if (limit === undefined) return;
  try {
    if (fs.statSync(file).size <= limit) return;
    fs.rmSync(`${file}.1`, { force: true });
    fs.renameSync(file, `${file}.1`);
  } catch {
    /* 文件不存在或轮转失败：继续写，不阻断审计 */
  }
}

async function writeBatch(file: string): Promise<void> {
  const batch = batches.get(file);
  if (!batch || batch.length === 0) return;
  // 把队列让给新写入：enqueue 拿到的是下一批，正在写的是当前批，不会丢行也不会乱序。
  const lines = batch;
  batches.set(file, []);
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    rotateIfNeeded(file);
    await fsp.appendFile(file, `${lines.join("\n")}\n`, "utf8");
  } catch {
    // 日志通道自身失败不影响主流程。把这批并回队列，由下一个定时刷重试；
    // 并发新增的行最多被重复写一次，比丢诊断可接受。
    batches.set(file, [...lines, ...(batches.get(file) ?? [])]);
    ensureTimer();
  }
}

/** 同一文件的写入排队：上一批落盘后才写下一批，避免并发 append 丢批。 */
async function flushFile(file: string): Promise<void> {
  const previous = inflight.get(file) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(() => writeBatch(file));
  inflight.set(file, current);
  try {
    await current;
  } finally {
    if (inflight.get(file) === current) inflight.delete(file);
  }
}

/** 刷新全部队列（gracefulShutdown 调用）。 */
export async function flushLogSink(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  await flushAll();
}

/** `process.on('exit')` 兜底：事件循环已收尾，只能用同步写。 */
export function flushLogSinkSync(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  for (const [file, batch] of batches) {
    if (batch.length === 0) continue;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      rotateIfNeeded(file);
      fs.appendFileSync(file, `${batch.join("\n")}\n`, "utf8");
    } catch {
      /* best-effort */
    }
    batch.length = 0;
  }
}
