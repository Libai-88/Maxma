/**
 * M4-D 交付包：把当前版本产物 + 来源清单 + README 打成一个 ZIP。
 *
 * 只读打包，不写工作区；包内路径使用产物 basename，重名时加前缀避免互相覆盖。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";

import { coworkArtifactSnapshotPath, type CoworkArtifact, type CoworkTask } from "./cowork-store";
import { CoworkConflictError } from "./cowork-errors";
import { renderCoworkPassportMarkdown, type CoworkTaskPassport } from "./cowork-passport";
import {
  COWORK_PASSPORT_VERIFIER_FILENAME,
  COWORK_PASSPORT_VERIFIER_SCRIPT,
} from "./cowork-passport-verifier";

interface SourceItem {
  kind: string;
  path: string;
  label?: string;
}

function parseInputs(task: CoworkTask): Record<string, unknown> {
  try {
    const parsed = JSON.parse(task.inputs_json) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function collectSources(task: CoworkTask): SourceItem[] {
  const inputs = parseInputs(task);
  const project = inputs.project && typeof inputs.project === "object" && !Array.isArray(inputs.project)
    ? (inputs.project as Record<string, unknown>)
    : {};
  const sources: SourceItem[] = [];
  if (Array.isArray(inputs.assets)) {
    for (const raw of inputs.assets.slice(0, 50)) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      if (typeof item.path === "string") sources.push({
        kind: "asset",
        path: item.path,
        label: typeof item.label === "string" ? item.label : undefined,
      });
    }
  }
  if (typeof project.id === "string") {
    sources.push({ kind: "project", path: project.id, label: typeof project.title === "string" ? project.title : undefined });
  }
  return sources;
}

function readme(
  task: CoworkTask,
  files: string[],
  sources: SourceItem[],
  passport?: CoworkTaskPassport,
): string {
  return [
    `# ${task.title}`,
    "",
    `任务目标：${task.objective}`,
    "",
    `生成时间：${new Date().toISOString()}`,
    `任务 ID：${task.id}`,
    `源工作区：${task.workspace_root}`,
    "",
    "## 交付物",
    ...files.map((file) => `- ${file}`),
    "",
    ...(passport
      ? [
          "## Maxma 任务护照",
          `- MAXMA-PASSPORT.json：结构化护照，指纹 ${passport.integrity.digest.slice(0, 16)}…`,
          "- MAXMA-PASSPORT.md：可读版，含路由、审批、产物 SHA-256 与数据边界。",
          `- ${COWORK_PASSPORT_VERIFIER_FILENAME}：零依赖核验脚本，Node.js 18+ 直接运行。`,
          "- 核验：删除 passport_id 与 integrity，按 json-sort-keys/v1 规范化 JSON 后做 SHA-256；passport_id 应为 maxma- + 指纹前 12 位。",
          `- 一键核验：node ${COWORK_PASSPORT_VERIFIER_FILENAME}`,
          "",
        ]
      : []),
    "## 来源",
    ...(sources.length ? sources.map((source) => `- ${source.label ?? source.path}（${source.kind}）：${source.path}`) : ["- 未记录外部来源"]),
    "",
    "## 说明",
    passport?.deck_review
      ? "- 演示文稿来自工作台送审快照。"
      : "- 产物由 Maxma Cowork 在任务 staging 内生成；此包是只读快照。",
    "- 需要回到原始任务时，请保留任务 ID 与源工作区路径。",
  ].join("\n");
}

export interface DeliveryPackage {
  filename: string;
  bytes: Uint8Array;
  files: string[];
}

export function buildDeliveryPackage(
  task: CoworkTask,
  artifacts: CoworkArtifact[],
  passport?: CoworkTaskPassport,
  acceptedArtifactId?: string,
): DeliveryPackage {
  if (artifacts.length === 0) throw new Error("任务还没有交付物，无法打包");
  const entries: Record<string, Uint8Array> = {};
  const files: string[] = [];
  const used = new Set<string>();
  const latestByPath = new Map<string, CoworkArtifact>();
  for (const artifact of artifacts) {
    if (artifact.status === "deleted") continue;
    if (acceptedArtifactId && artifact.id !== acceptedArtifactId) continue;
    const current = latestByPath.get(artifact.path);
    if (!current || artifact.version > current.version) latestByPath.set(artifact.path, artifact);
  }
  let index = 1;
  for (const artifact of latestByPath.values()) {
    const snapshot = coworkArtifactSnapshotPath(task.id, artifact.id, artifact.path);
    const source = acceptedArtifactId || fs.existsSync(snapshot) ? snapshot : artifact.path;
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) continue;
    let name = path.basename(artifact.path);
    if (used.has(name)) name = `${index}-${name}`;
    index += 1;
    used.add(name);
    const bytes = fs.readFileSync(source);
    if (acceptedArtifactId && createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) {
      throw new CoworkConflictError('已验收的演示文件校验失败');
    }
    entries[`artifacts/${name}`] = new Uint8Array(bytes);
    files.push(`artifacts/${name}`);
  }
  if (acceptedArtifactId && files.length === 0) throw new CoworkConflictError('已验收的演示文件不可用');
  const sources = collectSources(task);
  entries["sources.json"] = strToU8(JSON.stringify({
    task_id: task.id,
    title: task.title,
    objective: task.objective,
    workspace_root: task.workspace_root,
    sources,
  }, null, 2));
  if (passport) {
    entries["MAXMA-PASSPORT.json"] = strToU8(JSON.stringify(passport, null, 2));
    entries["MAXMA-PASSPORT.md"] = strToU8(renderCoworkPassportMarkdown(passport));
    entries[COWORK_PASSPORT_VERIFIER_FILENAME] = strToU8(COWORK_PASSPORT_VERIFIER_SCRIPT);
  }
  entries["README.md"] = strToU8(readme(task, files, sources, passport));
  const safeTitle = task.title.replace(/[\\/:*?"<>|]+/g, "_").trim().slice(0, 40) || "cowork-delivery";
  return {
    filename: `${safeTitle}-交付包.zip`,
    bytes: zipSync(entries, { level: 6 }),
    files,
  };
}
