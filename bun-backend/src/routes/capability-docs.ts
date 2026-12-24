import * as fs from "node:fs";
import { Hono } from "hono";
import type { Context } from "hono";
import {
  CAPABILITY_PANES,
  capabilityRegistryMode,
  evaluateCapabilities,
  findResolvedCapability,
  type CapabilityRuntimeEnv,
  type ResolvedCapability,
} from "../../../bun-sidecar/src/kernel/capability-registry";
import { bundledSkillFile } from "../../../bun-sidecar/src/kernel/skills";
import { isBrowserAgentAvailable } from "../../../bun-sidecar/src/tools/browser";
import { getDefaultPluginRegistry } from "../../../bun-sidecar/src/plugins/plugin-registry";

export interface CapabilityDocsRouteOptions {
  permissionModeOf?: (sessionId: string) => string | undefined;
}

function toFlatCapability(item: ResolvedCapability, withDocsPath = false) {
  const docsSkill = item.docsSkill;
  const docsPath = withDocsPath && docsSkill ? bundledSkillFile(docsSkill) : undefined;
  return {
    ...item.descriptor,
    availabilityReason: item.reason ?? null,
    requiresApproval: item.requiresApproval,
    permissionMode: item.permissionMode,
    ...(item.approvalNote ? { approvalNote: item.approvalNote } : {}),
    ...(docsPath ? { docsPath } : {}),
    ...(item.uiPanel ? { uiPanel: item.uiPanel } : {}),
    toolStates: item.toolStates,
  };
}

function errorResponse(c: Context, status: 400 | 404, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

export function createCapabilityDocsRoutes(options: CapabilityDocsRouteOptions = {}): Hono {
  const app = new Hono();
  const envFor = (c: Context): CapabilityRuntimeEnv => {
    getDefaultPluginRegistry();
    const sessionId = (c.req.query("session_id") ?? "").trim();
    const browserAvailable = isBrowserAgentAvailable();
    return {
      browserAvailable,
      desktopAvailable: browserAvailable,
      permissionMode: (sessionId ? options.permissionModeOf?.(sessionId) : undefined) ?? "ask",
    };
  };

  app.get("/api/capabilities/registry", (c) => {
    const mode = capabilityRegistryMode();
    const scope = (c.req.query("scope") ?? "").trim();
    const tokens = (c.req.query("query") ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (item: { id: string; title: string; description: string; scope: string; tools: readonly string[]; permissions: readonly string[] }) => {
      if (scope && item.scope !== scope) return false;
      const hay = `${item.id} ${item.title} ${item.description} ${item.tools.join(" ")} ${item.permissions.join(" ")}`.toLowerCase();
      return tokens.every((token) => hay.includes(token));
    };
    if (mode === "off") {
      const rows = CAPABILITY_PANES.map((p) => ({ id: p.id, title: p.label, description: p.summary, scope: "session",
        tools: p.tools, objectTypes: p.objectTypes, permissions: p.permissions, availability: "available", legacy: true })).filter(matches);
      return c.json({ ok: true, registryMode: mode, fallback: "legacy-panes", count: rows.length, capabilities: rows });
    }
    const rows = evaluateCapabilities(envFor(c)).filter((item) => matches(item.descriptor));
    return c.json({ ok: true, count: rows.length, capabilities: rows.map((item) => toFlatCapability(item)),
      ...(mode === "shadow" ? { registryMode: mode, shadow: { count: rows.length } } : {}) });
  });

  app.get("/api/capability-docs/:capabilityId", (c) => {
    const id = c.req.param("capabilityId");
    if (!id || id.length > 120 || id.includes("/") || id.includes("\\") || id.includes("..")) {
      return errorResponse(c, 400, "BAD_CAPABILITY_ID", "capabilityId 不合法");
    }
    const env = envFor(c);
    const resolved = findResolvedCapability(id, env);
    if (!resolved) return errorResponse(c, 404, "CAPABILITY_NOT_FOUND", `未找到能力：${id}`);

    const skillName = resolved.docsSkill ?? (resolved.descriptor.docsRef?.startsWith("skill:") ? resolved.descriptor.docsRef.slice(6) : "");
    const filePath = skillName ? bundledSkillFile(skillName) : null;
    const markdown = filePath && fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
    return c.json({
      ok: true,
      capability: toFlatCapability(resolved, true),
      docsRef: resolved.descriptor.docsRef ?? null,
      markdown,
      truncated: false,
    });
  });

  return app;
}
