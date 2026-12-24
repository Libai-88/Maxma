import type { MaxmaToolResult, ToolFailureKind, ToolFailurePayload } from "./descriptor";

export interface ClassifiedFailure {
  failureKind: ToolFailureKind;
  code: string;
  retryable: boolean;
  needsUser: boolean;
  hint: string;
}

const VALID_KINDS = new Set<ToolFailureKind>(["retryable", "needs_confirmation", "unavailable", "invalid_input"]);

/** 纯函数：根据错误码和模型可见错误文本判定失败类别与下一步动作建议。 */
export function classifyToolFailure(input: { code?: unknown; message: unknown }): ClassifiedFailure {
  const rawCode = typeof input.code === "string" && input.code.trim() ? input.code.trim() : "";
  const text = `${rawCode} ${typeof input.message === "string" ? input.message : JSON.stringify(input.message ?? "")}`;
  const upperCode = rawCode.toUpperCase();

  if (/REQUIRES_DESKTOP|DESKTOP_REQUIRED|CAPABILITY_UNAVAILABLE|NOT_REGISTERED|DESKTOP_BRIDGE|PLUGIN_DISABLED/.test(upperCode)
      || text.includes("desktop_required") || /当前会话未注册|只在.*桌面端.*可用/.test(text)) {
    return {
      failureKind: "unavailable", code: rawCode || "REQUIRES_DESKTOP", retryable: false, needsUser: false,
      hint: "当前环境不支持该能力：改用可用的替代工具（如 web_search / web_fetch）或明确告知用户需在桌面端操作。",
    };
  }

  if (/outcome_unknown/i.test(text)) {
    return {
      failureKind: "retryable", code: rawCode || "OUTCOME_UNKNOWN", retryable: true, needsUser: false,
      hint: "上次调用结果未知：先用只读查询确认目标状态是否已变化，仅在确认未生效后再重试，不要盲目重复写。",
    };
  }

  if (/PLAN_NOT_APPROVED|OUTLINE_NOT_APPROVED|SKIP_NOT_APPROVED|NEEDS_CONFIRMATION|APPROVAL_TIMEOUT/.test(upperCode)
      || /大纲尚未确认|方案尚未确认|未获用户确认|用户拒绝|审批超时|approval timeout|当前权限模式只读|需要.*批准|批准.*后才能/.test(text)) {
    return {
      failureKind: "needs_confirmation", code: rawCode || "NEEDS_CONFIRMATION", retryable: false, needsUser: true,
      hint: "需要用户决定：不要绕过确认卡或连续重发同一调用；向用户说明待确认项，或按用户意见调整后重新发起确认。",
    };
  }

  if (/^DOCUMENT_CONFLICT$|^STALE_REVISION$|^ETIMEDOUT$|^ECONN|^EAI_AGAIN/.test(upperCode)
      || /超时|timed out|timeout|HTTP 5\d\d|HTTP 429|\b429\b|rate.?limit|网络.*(?:失败|错误)|连接.*(?:失败|断开)|ECONNRESET|conflict|revision.*(?:不匹配|过期)/i.test(text)) {
    const isConflict = upperCode === "DOCUMENT_CONFLICT" || /revision.*(?:不匹配|过期)|conflict/i.test(text);
    return {
      failureKind: "retryable", code: rawCode || "RETRYABLE_ERROR", retryable: true, needsUser: false,
      hint: isConflict
        ? "版本冲突：先用只读接口读取最新 revision 与内容，基于新版本重做修改后再写。"
        : "可稍后或缩小范围重试；若原调用是写操作，重试前先只读确认上次是否已生效。",
    };
  }

  if (/^PATH_|^INVALID_|^BAD_|^SESSION_MISMATCH$|^NOT_FOUND$|DOCUMENT_NOT_FOUND|^DOC_NOT_|^SOURCE_/.test(upperCode)
      || /不能为空|参数错误|参数非法|参数.*无效|不支持的.*|不是.*文件|超出.*上限|超过.*限制|工作区外|路径被拒绝|未知材料|材料不存在|不存在或已删除|id 无效|缺少.*(?:参数|id|标题|内容)|格式无效|来源.*未核验|来源.*不在|必须先|还没有逐页大纲|还没有.*大纲/.test(text)) {
    return {
      failureKind: "invalid_input", code: rawCode || "INVALID_INPUT", retryable: false, needsUser: false,
      hint: "检查必填参数、对象 id 与工作流前置条件：先用只读工具获取真实 id、revision 或研究/大纲阶段状态，再修正调用。",
    };
  }

  return {
    failureKind: "retryable", code: rawCode || "TOOL_EXECUTION_FAILED", retryable: true, needsUser: false,
    hint: "偶发执行异常可缩小参数重试一次；若错误信息反复指向同一参数或路径，按参数非法处理并改用其他方式。",
  };
}

/** 构造结构化失败结果（content 给模型，details 供回执/运行状态持久化读取）。 */
export function failureResult(
  kind: ToolFailureKind,
  code: string,
  error: string,
  extra?: Record<string, unknown>,
): MaxmaToolResult {
  const info = classifyToolFailure({ code, message: error });
  const failureKind = VALID_KINDS.has(kind) ? kind : info.failureKind;
  const payload: ToolFailurePayload & Record<string, unknown> = {
    ok: false,
    failureKind,
    code,
    error: error.slice(0, 800),
    retryable: failureKind === "retryable",
    needsUser: failureKind === "needs_confirmation",
    hint: info.hint,
    ...(extra ?? {}),
  };
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    details: { ok: false, failureKind, code },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/**
 * 中央失败归一化：把自定义工具常见的 `{ ok:false, error }`、纯文本错误（details.ok===false）
 * 以及桌面浏览器哨兵文本转成带 `failureKind` 的结构化 JSON，随后仍交给 `projectToolResult` 裁剪。
 */
export function normalizeToolFailureResult(result: MaxmaToolResult): MaxmaToolResult {
  const textIndex = result.content.findIndex((block) => block.type === "text");
  if (textIndex < 0) return result;
  const block = result.content[textIndex] as { type: "text"; text: string };
  const text = block.text.trim();
  if (!text) return result;

  const details = isPlainObject(result.details) ? result.details : {};
  let parsed: Record<string, unknown> | null = null;
  if (text.startsWith("{")) {
    try {
      const value = JSON.parse(text) as unknown;
      if (isPlainObject(value)) parsed = value;
    } catch { /* 非完整 JSON 文本 */ }
  }

  const explicitCode = parsed && typeof parsed.code === "string" ? parsed.code : typeof details.code === "string" ? details.code : undefined;
  const isFailed = (parsed !== null && parsed.ok === false)
    || details.ok === false
    || text.startsWith("desktop_required")
    || text.startsWith("outcome_unknown")
    || text.startsWith("浏览器控制失败");

  if (!isFailed) return result;

  const info = classifyToolFailure({
    code: explicitCode,
    message: parsed ? String(parsed.error ?? parsed.message ?? text) : text,
  });
  const failureKind = parsed && typeof parsed.failureKind === "string" && VALID_KINDS.has(parsed.failureKind as ToolFailureKind)
    ? parsed.failureKind as ToolFailureKind
    : info.failureKind;

  const body: Record<string, unknown> = parsed
    ? {
        ...parsed,
        ok: false,
        failureKind,
        code: typeof parsed.code === "string" ? parsed.code : info.code,
        retryable: failureKind === "retryable",
        needsUser: failureKind === "needs_confirmation",
        hint: typeof parsed.hint === "string" ? parsed.hint : info.hint,
      }
    : {
        ok: false,
        failureKind,
        code: info.code,
        error: text.slice(0, 800),
        retryable: failureKind === "retryable",
        needsUser: failureKind === "needs_confirmation",
        hint: info.hint,
      };

  const nextContent = [...result.content];
  nextContent[textIndex] = { type: "text", text: JSON.stringify(body) };
  return {
    ...result,
    content: nextContent,
    details: { ...details, ok: false, failureKind, code: body.code, error: String(body.error ?? "").slice(0, 300) },
  };
}
