/**
 * routes/mcp/validate.ts — MCP 配置的字段校验（Pydantic v2 lax 等价）。
 *
 * 从 `routes/mcp.ts` 拆出（体量棘轮）。**逻辑未改**，只是搬家。
 *
 * 包含两部分：
 * - 422 字段校验（Pydantic v2 lax 等价）：coerce / check 系列 + validateCreateBody/validateUpdateBody
 * - transport 级构建/校验（400）：buildServerDict / validateUpdateAgainstTransport
 *
 * 为什么这两块在一起：validateUpdateBody 产出 updateFields 后立刻交给
 * validateUpdateAgainstTransport 做 transport 级校验，共享同一份 Entry 形状。
 */

import {
  McpHttpError,
  validateEnvVars,
  validateStdioCommand,
} from "../mcp-validation";
import type { Entry } from "./store";

export type DetailEntry = Record<string, unknown>;
export interface ValidationError {
  detail: DetailEntry[];
}

const missing = (field: string, body: unknown): DetailEntry => ({
  type: "missing", loc: ["body", field], msg: "Field required", input: body,
});
const literalError = (field: string, value: unknown, expected: string): DetailEntry => ({
  type: "literal_error", loc: ["body", field], msg: `Input should be ${expected}`, input: value,
});
const MCP_EXPOSURES = new Set(["codemode", "deferred", "direct", "hidden"]);
const MCP_PROTOCOLS = new Set(["auto", "2026-07-28"]);
const stringType = (loc: (string | number)[], value: unknown): DetailEntry => ({
  type: "string_type", loc, msg: "Input should be a valid string", input: value,
});
const listType = (loc: (string | number)[], value: unknown): DetailEntry => ({
  type: "list_type", loc, msg: "Input should be a valid list", input: value,
});
const dictType = (loc: (string | number)[], value: unknown): DetailEntry => ({
  type: "dict_type", loc, msg: "Input should be a valid dictionary", input: value,
});
const boolParsing = (loc: (string | number)[], value: unknown): DetailEntry => ({
  type: "bool_parsing", loc, msg: "Input should be a valid boolean, unable to interpret input", input: value,
});
const floatError = (loc: (string | number)[], value: unknown): DetailEntry =>
  typeof value === "string"
    ? { type: "float_parsing", loc, msg: "Input should be a valid number, unable to parse string as a number", input: value }
    : { type: "float_type", loc, msg: "Input should be a valid number", input: value };

function coerceBoolLax(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (["true", "1", "on", "yes", "y", "t"].includes(s)) return true;
    if (["false", "0", "off", "no", "n", "f"].includes(s)) return false;
    return null;
  }
  if (typeof v === "number") return v === 1 ? true : v === 0 ? false : null;
  return null;
}

function coerceFloatLax(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** list[str]：非数组→list_type；元素非字符串→string_type（loc 带下标）。 */
function checkStrList(field: string, value: unknown, errors: DetailEntry[]): string[] | null {
  if (!Array.isArray(value)) {
    errors.push(listType(["body", field], value));
    return null;
  }
  const out: string[] = [];
  value.forEach((item, i) => {
    if (typeof item !== "string") errors.push(stringType(["body", field, i], item));
    else out.push(item);
  });
  return errors.length ? null : out;
}

function checkDict(field: string, value: unknown, errors: DetailEntry[]): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    errors.push(dictType(["body", field], value));
    return null;
  }
  return value as Record<string, unknown>;
}

function checkStr(field: string, value: unknown, errors: DetailEntry[]): string | null {
  if (typeof value !== "string") {
    errors.push(stringType(["body", field], value));
    return null;
  }
  return value;
}

function checkBool(field: string, value: unknown, errors: DetailEntry[], def: boolean): boolean {
  const b = coerceBoolLax(value);
  if (b === null) {
    errors.push(boolParsing(["body", field], value));
    return def;
  }
  return b;
}

function checkFloat(field: string, value: unknown, errors: DetailEntry[]): number | null {
  const n = coerceFloatLax(value);
  if (n === null) {
    errors.push(floatError(["body", field], value));
    return null;
  }
  return n;
}

/**
 * MCPServerCreateBody 校验。返回归一化后的字段值（transport 级 400 由调用方
 * 在 Pydantic 通过后执行）。
 */
export function validateCreateBody(body: Record<string, unknown>):
  | { ok: true; value: Entry }
  | { ok: false; error: ValidationError } {
  const errors: DetailEntry[] = [];
  const out: Entry = {};

  if (body.server_id === undefined) errors.push(missing("server_id", body));
  else checkStr("server_id", body.server_id, errors) !== null && (out.server_id = body.server_id);

  if (body.transport === undefined) errors.push(missing("transport", body));
  else checkStr("transport", body.transport, errors) !== null && (out.transport = body.transport);

  out.enabled = "enabled" in body ? checkBool("enabled", body.enabled, errors, true) : true;
  out.description = "description" in body ? (checkStr("description", body.description, errors) ?? "") : "";

  if ("allowed_tools" in body && body.allowed_tools !== null && body.allowed_tools !== undefined) {
    const v = checkStrList("allowed_tools", body.allowed_tools, errors);
    if (v) out.allowed_tools = v;
  }
  if ("blocked_tools" in body && body.blocked_tools !== null && body.blocked_tools !== undefined) {
    const v = checkStrList("blocked_tools", body.blocked_tools, errors);
    if (v) out.blocked_tools = v;
  }

  if ("command" in body && body.command !== null && body.command !== undefined) {
    checkStr("command", body.command, errors);
    out.command = body.command;
  }
  if ("args" in body && body.args !== null && body.args !== undefined) {
    const v = checkStrList("args", body.args, errors);
    if (v) out.args = v;
  }
  if ("env" in body && body.env !== null && body.env !== undefined) {
    const v = checkDict("env", body.env, errors);
    if (v) out.env = v;
  }
  if ("cwd" in body && body.cwd !== null && body.cwd !== undefined) {
    checkStr("cwd", body.cwd, errors);
    out.cwd = body.cwd;
  }
  if ("url" in body && body.url !== null && body.url !== undefined) {
    checkStr("url", body.url, errors);
    out.url = body.url;
  }
  if ("headers" in body && body.headers !== null && body.headers !== undefined) {
    const v = checkDict("headers", body.headers, errors);
    if (v) out.headers = v;
  }
  if ("timeout" in body && body.timeout !== null && body.timeout !== undefined) {
    const n = checkFloat("timeout", body.timeout, errors);
    if (n !== null) out.timeout = n;
  }
  out.tls_verify = "tls_verify" in body ? checkBool("tls_verify", body.tls_verify, errors, true) : true;

  // pi 原生工具暴露策略 / 协议版本：此前路由层会丢字段，UI 只能手改 YAML。
  if ("exposure" in body && body.exposure !== null && body.exposure !== undefined) {
    if (typeof body.exposure !== "string" || !MCP_EXPOSURES.has(body.exposure)) {
      errors.push(literalError("exposure", body.exposure, "'codemode', 'deferred', 'direct' or 'hidden'"));
    } else out.exposure = body.exposure;
  }
  if ("tool_exposure" in body && body.tool_exposure !== null && body.tool_exposure !== undefined) {
    const v = checkDict("tool_exposure", body.tool_exposure, errors);
    if (v) {
      const invalid = Object.entries(v).find(
        ([name, mode]) => !name.trim() || typeof mode !== "string" || !MCP_EXPOSURES.has(mode),
      );
      if (invalid) {
        errors.push(literalError(
          "tool_exposure",
          v,
          "a map of tool names to 'codemode', 'deferred', 'direct' or 'hidden'",
        ));
      } else out.tool_exposure = v;
    }
  }
  if ("protocol" in body && body.protocol !== null && body.protocol !== undefined) {
    if (typeof body.protocol !== "string" || !MCP_PROTOCOLS.has(body.protocol)) {
      errors.push(literalError("protocol", body.protocol, "'auto' or '2026-07-28'"));
    } else out.protocol = body.protocol;
  }

  if (errors.length > 0) return { ok: false, error: { detail: errors } };
  return { ok: true, value: out };
}

/** MCPServerUpdateBody：全字段可选；返回 exclude_unset 的更新集。 */
export function validateUpdateBody(body: Record<string, unknown>):
  | { ok: true; fields: Entry }
  | { ok: false; error: ValidationError } {
  const errors: DetailEntry[] = [];
  const fields: Entry = {};

  for (const key of ["enabled", "description", "allowed_tools", "blocked_tools", "command", "args", "env", "cwd", "url", "headers", "timeout", "tls_verify"] as const) {
    if (!(key in body)) continue;
    const v = body[key];
    if (v === null) {
      if (key === "allowed_tools" || key === "blocked_tools" || key === "env" || key === "headers") {
        fields[key] = null;
      } else if (key === "enabled" || key === "tls_verify") {
        errors.push(boolParsing(["body", key], v));
      } else if (key === "args") {
        errors.push(listType(["body", key], v));
      } else if (key === "timeout") {
        errors.push(floatError(["body", key], v));
      } else {
        errors.push(stringType(["body", key], v));
      }
      continue;
    }
    if (key === "enabled" || key === "tls_verify") {
      const b = checkBool(key, v, errors, true);
      if (!errors.length) fields[key] = b;
    } else if (key === "description" || key === "command" || key === "cwd" || key === "url") {
      const s = checkStr(key, v, errors);
      if (s !== null) fields[key] = s;
    } else if (key === "allowed_tools" || key === "blocked_tools" || key === "args") {
      const l = checkStrList(key, v, errors);
      if (l) fields[key] = l;
    } else if (key === "env" || key === "headers") {
      const d = checkDict(key, v, errors);
      if (d) fields[key] = d;
    } else if (key === "timeout") {
      const n = checkFloat(key, v, errors);
      if (n !== null) fields[key] = n;
    }
  }
  if ("transport" in body) {
    const v = body.transport;
    if (typeof v !== "string" || (v !== "stdio" && v !== "streamable_http")) {
      errors.push(literalError("transport", v, "'stdio' or 'streamable_http'"));
    } else {
      fields.transport = v;
    }
  }
  if ("exposure" in body) {
    const v = body.exposure;
    if (v === null) fields.exposure = null;
    else if (typeof v !== "string" || !MCP_EXPOSURES.has(v)) {
      errors.push(literalError("exposure", v, "'codemode', 'deferred', 'direct' or 'hidden'"));
    } else fields.exposure = v;
  }
  if ("tool_exposure" in body) {
    const v = body.tool_exposure;
    if (v === null) fields.tool_exposure = null;
    else {
      const d = checkDict("tool_exposure", v, errors);
      if (d) {
        const invalid = Object.entries(d).find(
          ([name, mode]) => !name.trim() || typeof mode !== "string" || !MCP_EXPOSURES.has(mode),
        );
        if (invalid) {
          errors.push(literalError(
            "tool_exposure",
            d,
            "a map of tool names to 'codemode', 'deferred', 'direct' or 'hidden'",
          ));
        } else fields.tool_exposure = d;
      }
    }
  }
  if ("protocol" in body) {
    const v = body.protocol;
    if (v === null) fields.protocol = null;
    else if (typeof v !== "string" || !MCP_PROTOCOLS.has(v)) {
      errors.push(literalError("protocol", v, "'auto' or '2026-07-28'"));
    } else fields.protocol = v;
  }
  if (errors.length > 0) return { ok: false, error: { detail: errors } };
  return { ok: true, fields };
}

// ── transport 级构建/校验（400）──

export function buildServerDict(b: Entry): Entry {
  const d: Entry = {
    server_id: b.server_id,
    transport: b.transport,
    enabled: b.enabled,
    description: b.description,
  };
  if (b.allowed_tools !== undefined) d.allowed_tools = b.allowed_tools;
  if (b.blocked_tools !== undefined) d.blocked_tools = b.blocked_tools;
  if (b.exposure !== undefined) d.exposure = b.exposure;
  if (b.tool_exposure !== undefined) d.tool_exposure = b.tool_exposure;
  if (b.protocol !== undefined) d.protocol = b.protocol;

  const t = b.transport as string;
  if (t === "stdio") {
    d.command = validateStdioCommand(String(b.command ?? ""));
    // Python `if body.args:` 空列表为假——JS [] 为真，显式判空
    if (Array.isArray(b.args) && b.args.length > 0) d.args = b.args;
    if (b.env && typeof b.env === "object" && !Array.isArray(b.env) && Object.keys(b.env).length > 0) {
      validateEnvVars(b.env as Record<string, unknown>);
      d.env = b.env;
    }
    if (b.cwd) d.cwd = b.cwd;
  } else if (t === "streamable_http") {
    if (!b.url) throw new McpHttpError(400, `${t} 模式必须指定 url`);
    d.url = b.url;
    d.tls_verify = b.tls_verify;
    if (b.headers && typeof b.headers === "object" && !Array.isArray(b.headers) && Object.keys(b.headers).length > 0) {
      d.headers = b.headers;
    }
    if (b.timeout !== undefined) d.timeout = b.timeout;
  } else {
    throw new McpHttpError(400, `不支持的 transport: ${t}，仅支持 stdio/streamable_http`);
  }
  return d;
}

export function validateUpdateAgainstTransport(target: Entry, updateFields: Entry): void {
  const transport = String(updateFields.transport ?? target.transport ?? "");
  if (transport === "streamable_http") {
    const url = updateFields.url ?? target.url ?? "";
    if (!url) throw new McpHttpError(400, `${transport} 模式必须指定 url`);
  } else if (transport === "stdio") {
    const cmd = updateFields.command ?? target.command ?? "";
    if (updateFields.command) validateStdioCommand(String(updateFields.command));
    else if (!cmd) throw new McpHttpError(400, "stdio 模式必须指定 command");
  }
}

