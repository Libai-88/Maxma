/** Cowork 运行器的纯工具函数：事件 payload 归一化与路径边界判断。 */

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

/** 路径边界判定：唯一实现见 cowork-project-store.isPathInside（已 resolve 两侧）。 */
export { isPathInside as isInside } from "./cowork-project-store";
