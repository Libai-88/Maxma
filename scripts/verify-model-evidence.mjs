import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "../bun-sidecar/node_modules/fflate";

const repo = path.resolve(import.meta.dir, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-evidence-model-"));
const workspace = path.join(temp, "workspace");
const data = path.join(temp, "data");
const apiData = path.join(data, "api", "data");
fs.mkdirSync(workspace);
fs.mkdirSync(apiData, { recursive: true });

const provider = "magpie";
const model = "group/never-stuck";
const port = Number(process.env.EVIDENCE_TEST_PORT || 8273);
const origin = "http://127.0.0.1:" + port;
const env = { ...process.env, MAXMA_DATA_DIR: data, MAXMA_BUNDLE_DIR: repo, MAXMA_EXE_DIR: repo,
  PI_CODING_AGENT_DIR: path.join(data, "pi"), MAXMA_USER_SKILLS_DIR: path.join(temp, "skills"),
  MAXMA_TEST_NO_BOOTSTRAP: "1",
  MAXMA_BUN_PORT: String(port), MAXMA_API_PORT: String(port), MAXMA_BUN_HOST: "127.0.0.1" };

const providerFile = path.join(repo, "api", "data", "providers.yaml");
const configured = Bun.YAML.parse(fs.readFileSync(providerFile, "utf8")).providers.find((item) => item.id === provider && item.enabled !== false);
assert.ok(configured, "本地需要已启用的 Magpie 渠道");
fs.copyFileSync(path.join(repo, "api", "data", "credential.key"), path.join(apiData, "credential.key"));
fs.writeFileSync(path.join(apiData, "providers.yaml"), Bun.YAML.stringify({ providers: [{
  ...configured, base_url: "http://127.0.0.1:3425/v1", models: [model],
}] }));

function pdf(lines) {
  const entries = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids = [];
  for (const line of lines) {
    const page = entries.length + 1;
    kids.push(page + " 0 R");
    const stream = "BT /F 14 Tf 60 700 Td (" + line + ") Tj ET";
    entries.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 3 0 R >> >> /Contents " + (page + 1) + " 0 R >>");
    entries.push("<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream");
  }
  entries[1] = "<< /Type /Pages /Count " + kids.length + " /Kids [" + kids.join(" ") + "] >>";
  let body = "%PDF-1.4\n";
  const offsets = [];
  for (const [index, entry] of entries.entries()) {
    offsets.push(body.length);
    body += (index + 1) + " 0 obj\n" + entry + "\nendobj\n";
  }
  const xref = body.length;
  return body + "xref\n0 " + (entries.length + 1) + "\n0000000000 65535 f \n"
    + offsets.map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("")
    + "trailer\n<< /Size " + (entries.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
}

const clause = "Expansion requires at least 90 confirmed orders.";
const pdfPath = path.join(workspace, "policy.pdf");
const sheetPath = path.join(workspace, "sales.xlsx");
const notesPath = path.join(workspace, "meeting.md");
fs.writeFileSync(pdfPath, pdf(["Pilot expansion policy", clause]));
fs.writeFileSync(notesPath, "# 会议纪要\n\n运营组认为样本量偏小，建议暂缓扩大试点。\n");

function workbook(value, unrelated, row = 125) {
  const str = (ref, cell) => '<c r="' + ref + '" t="inlineStr"><is><t>' + cell + '</t></is></c>';
  const number = (ref, cell) => '<c r="' + ref + '"><v>' + cell + '</v></c>';
  const rowXml = (n, xml) => '<row r="' + n + '">' + xml + '</row>';
  return zipSync({
    "xl/workbook.xml": strToU8('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="华东" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": strToU8('<worksheet><sheetData>'
      + rowXml(1, str("A1", "项目") + str("F1", "已确认订单（单）") + str("G1", "备注"))
      + rowXml(2, str("A2", "无关记录") + number("F2", unrelated))
      + rowXml(row, str("A" + row, "试点") + number("F" + row, value) + str("G" + row, "核实"))
      + '</sheetData></worksheet>'),
  });
}
fs.writeFileSync(sheetPath, workbook(86, 5));

let child, electron, observer, control, token;
let backendLog = "";
const tools = [];
let finished = false;
let modelError = "";
let answer = "";
const queue = [];
const responses = new Map();
const controlKey = randomUUID();

function kill(processHandle) {
  if (!processHandle?.pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(processHandle.pid), "/T", "/F"], { stdio: "ignore" });
  else processHandle.kill();
}

async function waitFor(test, label, timeout = 45_000) {
  const limit = Date.now() + timeout;
  do {
    const result = await test();
    if (result) return result;
    await Bun.sleep(300);
  } while (Date.now() < limit);
  throw new Error("等待超时：" + label);
}

async function api(route, method = "GET", body) {
  const response = await fetch(origin + route, { method, headers: { "x-maxma-token": token ?? "", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(method + " " + route.split("?")[0] + " HTTP " + response.status);
  if (response.headers.get("content-type")?.includes("application/pdf")) return new Uint8Array(await response.arrayBuffer());
  return response.json();
}

function command(action, args = {}) {
  const seq = queue.length + 1;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Electron 命令超时：" + action)), 120_000);
    responses.set(seq, (result) => { clearTimeout(timer); result.ok ? resolve(result.data) : reject(new Error(result.error)); });
    queue.push({ seq, action, ...args });
  });
}

async function startBackend() {
  backendLog = "";
  child = spawn(process.execPath, ["run", "src/server.ts"], { cwd: path.join(repo, "bun-backend"), env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { backendLog = (backendLog + String(chunk)).slice(-8000); });
  await waitFor(async () => {
    if (child.exitCode !== null) throw new Error("隔离后端启动失败");
    try { return backendLog.includes("listening on " + origin) && (await fetch(origin + "/api/health")).ok; } catch { return false; }
  }, "隔离后端启动");
  token = (await api("/api/auth/token")).token;
}

try {
  await startBackend();
  await api("/api/onboarding/state", "PUT", { completed: true, preferences: { displayName: "证据验收", language: "zh-CN", workspace: "personal" } });
  const { root } = await api("/api/workspace/roots", "POST", { path: workspace });
  await api("/api/doc-index/build", "POST", { root_id: root.id });
  await waitFor(async () => (await api("/api/doc-index/search?q=Expansion&root_id=" + root.id)).hits.length > 0, "文档索引");
  const { session_id: id } = await api("/api/sessions", "POST", { cwd: workspace });
  await api("/api/sessions/" + id + "/permission-mode", "PUT", { permission_mode: "auto" });
  observer = new WebSocket(origin.replace(/^http/, "ws") + "/ws/chat/" + encodeURIComponent(id), token);
  let ready = false;
  observer.addEventListener("message", ({ data }) => {
    const event = JSON.parse(String(data));
    if (event.type === "hello") ready = true;
    if (event.type === "tool_start") tools.push(event.payload.tool_name);
    if (event.type === "answer") answer = String(event.payload?.content ?? event.payload?.text ?? "");
    if (event.type === "error") modelError = String(event.payload?.message ?? event.payload?.error ?? "");
    if (event.type === "done" || event.type === "response_end") finished = true;
  });
  await waitFor(() => ready, "聊天会话连接");

  control = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (request.headers.get("x-drive-key") !== controlKey) return new Response(null, { status: 403 });
    const url = new URL(request.url);
    if (url.pathname === "/command") return Response.json({ command: queue[Number(url.searchParams.get("after"))] ?? null });
    if (url.pathname === "/result") {
      const result = await request.json();
      responses.get(result.seq)?.(result);
      responses.delete(result.seq);
      return Response.json({ ok: true });
    }
    return new Response(null, { status: 404 });
  } });
  electron = spawn(path.join(repo, "desktop", "node_modules", "electron", "dist", "electron.exe"), [path.join(repo, "scripts", "_model-material-flow-driver.cjs")], {
    cwd: repo, env: { ...env, DRIVE_BASE: origin, DRIVE_SESSION_ID: id, DRIVE_PROVIDER: provider,
      DRIVE_MODEL: model, DRIVE_DATA_DIR: data, DRIVE_CTRL_URL: control.url.origin, DRIVE_CTRL_KEY: controlKey },
    stdio: ["ignore", "ignore", "inherit"],
  });

  console.log("[evidence] 使用 Magpie " + model + " 生成试点决策简报");
  await command("send_prompt", { text: [
    "根据这个工作区的政策 PDF、销售 Excel 和 Markdown 纪要判断试点能否扩大。仅用本地文件，先通过 doc_search 获取来源。",
    "务必用 tool_search 查找 material_evidence，然后用 action=read 读取精确坐标并用 action=save 保存三条相互独立的可核验结论：政策门槛、已确认订单、运营组意见。",
    "政策 policy.pdf 第2页；销售 sales.xlsx 读华东 F125，headerRow=1，keyColumn=A；纪要 meeting.md 第3行。PDF 保存时 quote 写确切原句。每条结论只挂支撑它的来源，不要用混合来源合并三条结论。",
    "最后用两句正式的评审意见给出试点建议和依据，无需确认或写其他文件。",
  ].join("\n") });

  const route = "/api/evidence?session_id=" + encodeURIComponent(id);
  const saved = await waitFor(async () => {
    if (modelError) throw new Error("模型回合失败：" + modelError);
    const state = await api(route);
    if (state.claims.length >= 3) return state;
    if (finished) throw new Error("模型结束但未保存三个结论，工具：" + tools.join(", "));
    return false;
  }, "模型提交证据", 240_000);
  assert.equal(saved.claims.length, 3);
  const byKind = Object.fromEntries(saved.claims.map((claim) => [claim.references[0]?.current?.locator.kind, claim]));
  assert.deepEqual(Object.keys(byKind).sort(), ["pdf", "text", "xlsx"]);
  assert.ok(tools.includes("material_evidence") && tools.includes("doc_search"));
  assert.match(byKind.pdf.text, /90|九十/);
  assert.match(byKind.xlsx.text, /86|八十六/);
  assert.match(byKind.text.text, /暂缓|暂不|推迟|偏小/);
  await waitFor(() => finished, "模型完成简报", 60_000);
  assert.match(answer, /暂缓|暂不|暂时不能|不宜|不建议|未达|先不|缓一缓|先等等/);
  assert.match(answer, /90|九十/);
  assert.match(answer, /86|八十六/);
  console.log("[evidence] 模型已保存 PDF、XLSX、Markdown 三条独立结论，工具：" + tools.join(", "));

  for (const [kind, claim] of Object.entries(byKind)) {
    const ref = claim.references[0];
    const opened = await api("/api/evidence/source/" + claim.id + "/" + ref.id + "?session_id=" + id + "&version=" + ref.version);
    if (kind === "pdf") assert.equal(new TextDecoder().decode(opened.slice(0, 4)), "%PDF");
    if (kind === "text") assert.match(opened.lines[2], /暂缓扩大试点/);
    if (kind === "xlsx") assert.ok(opened.rows.some(({ row, cells }) => row === 125 && cells.includes("86")));
  }
  await command("evidence_verify", { claims: Object.entries(byKind).map(([kind, claim]) => ({
    kind, id: claim.id, quote: claim.references[0].current.excerpt,
  })), stage: "open" });
  await waitFor(async () => (await api(route)).claims.every((claim) => claim.confirmed), "界面确认");

  fs.writeFileSync(sheetPath, workbook(86, 99, 126));
  fs.writeFileSync(pdfPath, pdf(["Inserted cover", "Pilot expansion policy", clause]));
  await waitFor(async () => {
    const state = await api(route);
    const refs = state.claims.flatMap((claim) => claim.references);
    assert.ok(refs.every((ref) => !ref.reason));
    assert.equal(state.notices.length, 0);
    return refs.find((ref) => ref.path === "policy.pdf").current.locator.page === 3
      && refs.find((ref) => ref.path === "sales.xlsx").current.locator.range === "F126:F126";
  }, "无关编辑、移动表格记录、PDF 插页");

  const replacement = sheetPath + ".tmp";
  fs.writeFileSync(replacement, workbook(94, 99, 126));
  fs.renameSync(replacement, sheetPath);
  const changed = await waitFor(async () => {
    const state = await api(route);
    return state.notices.length ? state : false;
  }, "表格原子替换提醒");
  assert.equal(changed.notices.length, 1);
  assert.deepEqual(changed.notices[0].claimIds, [byKind.xlsx.id]);
  assert.equal(changed.claims.filter((claim) => claim.references.some((ref) => ref.reason)).length, 1);
  fs.writeFileSync(sheetPath, workbook(94, 115, 126));
  const pending = await api(route + "&reconcile=1");
  assert.equal(pending.notices.length, 1, "待重查期间的无关修改不能再次提醒");
  const staleConfirmation = await fetch(origin + "/api/evidence/confirm?session_id=" + id, {
    method: "POST", headers: { "x-maxma-token": token, "content-type": "application/json" },
    body: JSON.stringify({ id: byKind.xlsx.id, versions: changed.claims.find((claim) => claim.id === byKind.xlsx.id).references.map((ref) => ref.version) }),
  });
  assert.equal(staleConfirmation.status, 409, "确认不能跨越来源版本");
  await command("evidence_verify", { claims: [{ kind: "xlsx", id: byKind.xlsx.id }], stage: "changed" });
  const reviewed = await api(route);
  assert.ok(reviewed.claims.every((claim) => claim.confirmed && claim.references.every((ref) => !ref.reason)));
  assert.equal(reviewed.notices.length, 1);
  console.log("[evidence] 真实 Electron 跳转三处原文、影响范围、单次提醒及复核通过");

  observer.close();
  await command("finish");
  kill(child);
  await startBackend();
  fs.unlinkSync(notesPath);
  const restarted = await waitFor(async () => {
    const state = await api(route);
    return state.notices.find(({ path }) => path === "meeting.md") ? state : false;
  }, "重启后来源删失");
  assert.equal(restarted.claims.find(({ id }) => id === byKind.text.id).references[0].reason, "unavailable");
  assert.equal(restarted.notices.filter(({ path }) => path === "sales.xlsx").length, 1);
  fs.writeFileSync(pdfPath, pdf([clause, clause]));
  const ambiguous = await api(route + "&reconcile=1");
  const pdfRef = ambiguous.claims.find(({ id }) => id === byKind.pdf.id).references[0];
  assert.equal(pdfRef.reason, "ambiguous");
  assert.equal(pdfRef.current, null);
  console.log("[evidence] 重启后保留已核对版本，来源删失和重复 PDF 原句均准确提醒");
} catch (error) {
  console.error("[evidence]", error.message, "工具：", tools.join(", "));
  console.error(backendLog.replace(/Bearer\s+\S+|encv1:\S+|sk-[A-Za-z0-9_-]{8,}/g, "[redacted]"));
  process.exitCode = 1;
} finally {
  observer?.close();
  control?.stop(true);
  kill(electron);
  kill(child);
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
