import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "../bun-sidecar/node_modules/fflate";
import { materialEvidenceTool } from "../bun-sidecar/src/tools/material-evidence";
import { closeAgentStoreDbs } from "../bun-sidecar/src/store/agent-store";
import { resolveDeckEvidence } from "../bun-sidecar/src/evidence/deck";
import { compileDeckBrief, deckDeliveryCheck } from "../web/src/lib/deckComposition";
import { readOfficeFileTool, writeOfficeFileTool } from "../bun-sidecar/src/tools/office";
import { readWorkbookSheet } from "../bun-sidecar/src/docintel/extract";
import { verifyPromotionPackage } from "../bun-sidecar/src/tools/deck-promotion-package";

const repo = path.resolve(import.meta.dir, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-evidence-model-"));
const workspace = path.join(temp, "workspace");
const data = path.join(temp, "data");
const apiData = path.join(data, "api", "data");
fs.mkdirSync(workspace);
fs.mkdirSync(apiData, { recursive: true });

const officeUndo = process.argv.includes("--office-undo");
const wuhanPromotion = process.argv.includes("--wuhan-promotion");
const provider = officeUndo ? "office-test" : "magpie";
const model = officeUndo ? "office-test-model" : wuhanPromotion ? "workbuddy/hy4.1-flash" : "group/never-stuck";
const deckRecheck = process.argv.includes("--deck-recheck");
const deckMode = deckRecheck || process.argv.includes("--deck");
const draft = process.argv.find((arg) => /^--draft=(before|after)$/.test(arg))?.split("=")[1];
const verifyOnly = process.argv.includes("--verify-only");
const artifactDir = path.join(repo, "artifacts", "ppt-first-drafts");
const port = Number(process.env.EVIDENCE_TEST_PORT || 8273);
const origin = "http://127.0.0.1:" + port;
const env = { ...process.env, MAXMA_DATA_DIR: data, MAXMA_BUNDLE_DIR: repo, MAXMA_EXE_DIR: repo,
  MAXMA_AGENT_STORE_DB: path.join(apiData, "agent-store.db"),
  PI_CODING_AGENT_DIR: path.join(data, "pi"), MAXMA_USER_SKILLS_DIR: path.join(temp, "skills"),
  MAXMA_TEST_NO_BOOTSTRAP: "1",
  MAXMA_BUN_PORT: String(port), MAXMA_API_PORT: String(port), MAXMA_BUN_HOST: "127.0.0.1" };

let modelFixture;
let modelCalls = 0;
if (officeUndo) {
  modelFixture = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (new URL(req.url).pathname !== "/v1/chat/completions") return new Response(null, { status: 404 });
    const input = await req.json();
    const { content } = input.messages.at(-1);
    const selection = JSON.parse(typeof content === "string" ? content : content.map((part) => part.text).join(""));
    modelCalls++;
    if (selection.format === "docx" && !selection.source?.includes(clause)) {
      return new Response("Expected the selected PDF excerpt", { status: 400 });
    }
    const result = JSON.stringify({ value: selection.format === "xlsx" ? 94 : "决议已核对" });
    const chunk = (delta, stop) => JSON.stringify({ id: "office-fixture", object: "chat.completion.chunk", model,
      choices: [{ index: 0, delta, finish_reason: stop }] });
    return new Response(`data: ${chunk({ role: "assistant", content: result }, null)}\n\ndata: ${chunk({}, "stop")}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } });
  } });
  fs.writeFileSync(path.join(apiData, "providers.yaml"), Bun.YAML.stringify({ providers: [{ id: provider, label: "Office 验收",
    enabled: true, api_key: "local-office-fixture", base_url: modelFixture.url.origin + "/v1", provider_type: "openai-completions", models: [model] }] }));
} else if (!deckRecheck) {
  const providerDir = wuhanPromotion
    ? path.join(repo, "dist", "electron-portable", "win-unpacked", "data", "api", "data")
    : path.join(repo, "api", "data");
  const providerFile = path.join(providerDir, "providers.yaml");
  const configured = Bun.YAML.parse(fs.readFileSync(providerFile, "utf8")).providers.find((item) => item.id === provider && item.enabled !== false);
  assert.ok(configured, "本地需要已启用的 Magpie 渠道");
  fs.copyFileSync(path.join(providerDir, "credential.key"), path.join(apiData, "credential.key"));
  fs.writeFileSync(path.join(apiData, "providers.yaml"), Bun.YAML.stringify({ providers: [{
    ...configured, base_url: "http://127.0.0.1:3425/v1", models: [model],
  }] }));
}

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
if (!wuhanPromotion) {
  fs.writeFileSync(pdfPath, pdf(["Pilot expansion policy", clause]));
  fs.writeFileSync(notesPath, "# 会议纪要\n\n运营组认为样本量偏小，建议暂缓扩大试点。\n");
}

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
      + (deckMode ? rowXml(120, str("A120", "对照组") + number("F120", 96)) : "")
      + rowXml(row, str("A" + row, "试点") + number("F" + row, value) + str("G" + row, "核实"))
      + '</sheetData></worksheet>'),
  });
}
if (!wuhanPromotion) fs.writeFileSync(sheetPath, workbook(86, 5));

let child, electron, observer, control, token;
let backendLog = "";
const tools = [];
const deckToolResults = [];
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

async function verifyDeckIntegration(id) {
  const query = "?session_id=" + encodeURIComponent(id);
  const saved = deckRecheck ? (await api("/api/docs/deck" + query)).document.payload : await waitFor(async () => {
    if (modelError) throw new Error(modelError);
    try {
      const { document } = await api("/api/docs/deck" + query);
      return document?.payload?.slides?.length === 4 && document.payload;
    } catch {
      if (finished) throw new Error("模型结束但未保存四页演示，工具：" + tools.join(", "));
      return false;
    }
  }, "模型保存可编辑演示", 240_000);
  if (!deckRecheck) {
    await waitFor(() => finished, "模型完成演示", 60_000);
    assert.ok(["deck_compose", "deck_compose_finish"].every((name) => tools.includes(name)));
  }
  const endpoint = "/api/evidence/deck/" + encodeURIComponent(saved.id);
  const review = () => api(endpoint + query);
  const pageNumbers = (status) => status.slides.filter((page) => page.pending)
    .map((page) => saved.slides.findIndex(({ id }) => id === page.slideId) + 1);
  const first = await review();
  assert.deepEqual(first.slides.map((page) => [...new Set(page.items.map(({ ref }) => ref.current.locator.kind))].sort()),
    [["pdf"], draft ? ["pdf", "xlsx"] : ["xlsx"], ["text"], ["pdf", "xlsx"]]);
  assert.deepEqual(pageNumbers(first), []);
  assert.ok(first.slides[1].items.some((item) => item.point === "试点" && item.chartValue === 86));
  if (draft === "after") {
    assert.equal(saved.slides[1].layout, "key-gap");
    assert.equal(saved.slides[3].layout, "conclusion-evidence");
    assert.ok(saved.slides[1].elements.some((item) => item.role === "gap-hero" && item.text === "差 4 单"));
  }
  if (draft && !verifyOnly) {
    fs.mkdirSync(artifactDir, { recursive: true });
    const images = await command("deck_draft_capture", { slides: saved.slides.map(({ id }) => id) });
    for (const [index, bytes] of images.entries()) fs.writeFileSync(path.join(artifactDir, draft + "-" + (index + 1) + ".png"), Buffer.from(bytes, "base64"));
    const result = await api("/api/decks/export", "POST", { deck: saved, session_id: id, root_id: rootId, path: draft + ".pptx" });
    fs.copyFileSync(result.path, path.join(artifactDir, draft + ".pptx"));
    console.log("[deck-draft] Saved " + draft + ": " + saved.slides.map(({ layout }) => layout).join(", "));
    if (draft === "before") {
      await command("finish");
      return;
    }
  }
  if (draft === "after") {
    const hero = saved.slides[1].elements.find(({ role }) => role === "gap-hero");
    assert.equal(hero.evidence.length, 2);
    await command("deck_evidence_verify", { stage: "open", pages: [{
      number: 2, slideId: saved.slides[1].id, elementId: hero.id,
      items: first.slides[1].items.filter(({ elementId }) => elementId === hero.id).map(({ ref }) => ({
        path: ref.path, expected: ref.current.locator.kind === "pdf" ? clause : "86",
      })),
    }] });
  }
  await command("deck_evidence_verify", { stage: "open", pdfRepeat: deckRecheck ? 20 : 1, pages: first.slides.map((page, index) => ({
    number: index + 1, slideId: page.slideId,
    items: [...new Map(page.items.filter((item) => index !== 1 || item.point || (draft && item.gapTarget))
      .map((item) => [item.point ?? item.ref.path, item])).values()].map((item) => ({
      point: item.point, path: item.ref.path, expected: item.point === "对照组" ? "96"
        : item.ref.current.locator.kind === "xlsx" ? "86" : item.ref.current.locator.kind === "pdf" ? item.ref.current.excerpt : "暂缓扩大试点",
    })),
  })).slice(0, draft ? 4 : 3) });

  fs.writeFileSync(sheetPath, workbook(86, 42, 126));
  fs.writeFileSync(pdfPath, pdf(["Inserted cover", "Pilot expansion policy", clause]));
  await api("/api/evidence" + query + "&reconcile=1");
  assert.deepEqual(pageNumbers(await review()), []);
  const replacement = sheetPath + ".tmp";
  fs.writeFileSync(replacement, workbook(94, 42, 126));
  fs.renameSync(replacement, sheetPath);
  const changed = await waitFor(async () => {
    const state = await review();
    return state.notices.length ? state : false;
  }, "后台文件监听产生页级提醒");
  assert.deepEqual(pageNumbers(changed), [2, 4]);
  assert.equal(changed.notices.length, 1);
  assert.deepEqual(changed.notices[0].slideIds, [saved.slides[1].id, saved.slides[3].id]);
  assert.equal(changed.slides[1].items.find(({ point }) => point === "试点").candidate, 94);
  assert.equal(changed.slides[1].items.find(({ point }) => point === "对照组").reason, null);

  const materials = await api("/api/evidence" + query);
  const changedClaim = materials.claims.find((claim) => claim.references.some((ref) => ref.reason));
  if (!deckRecheck) {
    await api("/api/evidence/confirm" + query, "POST", { id: changedClaim.id, versions: changedClaim.references.map(({ version }) => version) });
    assert.deepEqual(pageNumbers(await review()), [2, 4], "资料核对不能代替演示重查");
  }
  const pendingImage = await command("deck_evidence_verify", {
    stage: deckRecheck ? "materials" : "changed", capture: draft === "after" && !verifyOnly,
  });
  if (pendingImage) fs.writeFileSync(path.join(artifactDir, "recheck.png"), Buffer.from(pendingImage, "base64"));
  const reconciled = await review();
  assert.deepEqual(pageNumbers(reconciled), [4]);
  assert.equal(reconciled.slides[1].items.find(({ point }) => point === "试点").chartValue, 94);
  if (draft === "after") {
    const updated = await api("/api/docs/deck" + query);
    assert.ok(updated.document.payload.slides[1].elements.some((item) => item.role === "gap-hero" && item.text === "超 4 单"));
  }
  console.log("[deck-evidence] 三类原文与两个图表点已在 Electron 高亮；86 → 94 只标记第 2、4 页，确认第 2 页后仅剩第 4 页");
  if (deckRecheck) {
    await command("deck_evidence_verify", { stage: "undo" });
    const undone = await review();
    assert.deepEqual(pageNumbers(undone), [2, 4]);
    assert.equal(undone.slides[1].items.find(({ point }) => point === "试点").chartValue, 86);
    const item = undone.slides[1].items.find(({ point }) => point === "试点");
    fs.writeFileSync(sheetPath, workbook(95, 42, 126));
    await assert.rejects(api(endpoint + "/check-value" + query, "POST", {
      slideId: undone.slides[1].slideId, revision: undone.revision, token: undone.slides[1].token, itemKey: item.key,
    }), /HTTP 409/);
    assert.equal((await review()).slides[1].items.find(({ point }) => point === "试点").chartValue, 86);
    fs.writeFileSync(sheetPath, workbook(94, 42, 126));
    await api("/api/evidence" + query + "&reconcile=1");
    await command("deck_evidence_verify", { stage: "redo" });
    assert.deepEqual(pageNumbers(await review()), [4]);
    assert.deepEqual(tools, []);
    assert.equal(finished, false);
    console.log("[deck-evidence] 资料提醒直达第 2 页；撤销恢复 86 和待重查，过期采用返回 409，重做恢复 94；无模型回合");
  }

  observer.close();
  await command("finish");
  kill(child);
  await startBackend();
  assert.deepEqual(pageNumbers(await review()), [4]);
  console.log("[deck-evidence] 后端重启后保留逐页确认结果");
}

async function seedDeckEvidence(sessionId) {
  const oldData = process.env.MAXMA_DATA_DIR;
  const oldDb = process.env.MAXMA_AGENT_STORE_DB;
  process.env.MAXMA_DATA_DIR = data;
  process.env.MAXMA_AGENT_STORE_DB = env.MAXMA_AGENT_STORE_DB;
  try {
    const evidence = materialEvidenceTool(sessionId, workspace);
    const sheet = (range) => ({ kind: "xlsx", sheet: "华东", range, headerRow: 1, keyColumn: "A" });
    const fixtures = [
      { text: "政策要求至少 90 单已确认订单", path: "policy.pdf", locator: { kind: "pdf", page: 2 }, quote: clause },
      { text: "试点有 86 单已确认订单", path: "sales.xlsx", locator: sheet("F125") },
      { text: "对照组有 96 单已确认订单", path: "sales.xlsx", locator: sheet("F120") },
      { text: "运营组认为样本量偏小，建议暂缓扩大", path: "meeting.md", locator: { kind: "text", start: 3, end: 3 } },
    ];
    const claims = [];
    for (const { text, quote, ...source } of fixtures) {
      const read = await evidence.execute(randomUUID(), { action: "read", source });
      assert.ok(read.details?.ok, read.content[0]?.text);
      const { path, locator, version } = read.details.source;
      claims.push({ text, references: [{ path, locator, version, ...(quote ? { quote } : {}) }] });
    }
    const result = await evidence.execute(randomUUID(), { action: "save", claims });
    assert.ok(result.details?.ok, result.content[0]?.text);
    const sources = result.details.saved.map(({ id, referenceIds }) => ({ claimId: id, referenceId: referenceIds[0] }));
    if (deckRecheck) {
      const [policy, pilot, control, meeting] = sources;
      const { deck } = compileDeckBrief({ title: "试点评审", audience: "评审", objective: "决定是否扩大试点", pages: [
        { title: "政策门槛", evidence: [{ source: policy }] },
        { title: "试点订单仍低于对照组", kind: "comparison", metric: "已确认订单", points: [
          { label: "试点", unit: "单", value: 86, source: pilot }, { label: "对照组", unit: "单", value: 96, source: control },
        ] },
        { title: "会议纪要", evidence: [{ source: meeting }] },
        { title: "建议暂缓扩大", evidence: [{ source: policy }, { source: pilot }] },
      ] }, () => null, resolveDeckEvidence(sessionId));
      await api("/api/docs/deck?session_id=" + encodeURIComponent(sessionId), "PUT", { payload: deck, revision: deck.revision });
    }
    return sources;
  } finally {
    closeAgentStoreDbs();
    if (oldData === undefined) delete process.env.MAXMA_DATA_DIR; else process.env.MAXMA_DATA_DIR = oldData;
    if (oldDb === undefined) delete process.env.MAXMA_AGENT_STORE_DB; else process.env.MAXMA_AGENT_STORE_DB = oldDb;
  }
}

let rootId;
try {
  await startBackend();
  await api("/api/onboarding/state", "PUT", { completed: true, preferences: { displayName: "证据验收", language: "zh-CN", workspace: "personal" } });
  const { root } = await api("/api/workspace/roots", "POST", { path: workspace });
  rootId = root.id;
  if (!officeUndo && !wuhanPromotion) {
    await api("/api/doc-index/build", "POST", { root_id: root.id });
    await waitFor(async () => (await api("/api/doc-index/search?q=Expansion&root_id=" + root.id)).hits.length > 0, "文档索引");
  }
  const { session_id: id } = deckRecheck
    ? await api("/api/sessions/import", "POST", { cwd: workspace, name: "演示重查验收", content: JSON.stringify({
      type: "message", id: "fixture", parentId: null, timestamp: new Date().toISOString(),
      message: { role: "user", content: "试点评审资料", timestamp: Date.now() },
    }) })
    : await api("/api/sessions", "POST", { cwd: workspace });
  await api("/api/sessions/" + id + "/permission-mode", "PUT", { permission_mode: "auto" });
  const sources = deckMode ? await seedDeckEvidence(id) : [];
  observer = new WebSocket(origin.replace(/^http/, "ws") + "/ws/chat/" + encodeURIComponent(id), token);
  let ready = false;
  observer.addEventListener("message", ({ data }) => {
    const event = JSON.parse(String(data));
    if (event.type === "hello") ready = true;
    if (event.type === "tool_start") {
      tools.push(event.payload.tool_name);
      if (wuhanPromotion) console.log("[promotion]", event.payload.tool_name);
    }
    if (event.type === "tool_end" && /^deck_compose/.test(event.payload?.tool_name)) {
      deckToolResults.push(String(event.payload.output ?? "").slice(0, 2500));
    }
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

  if (!deckRecheck && !officeUndo && !wuhanPromotion) console.log("[evidence] 使用 Magpie " + model + " 生成试点决策简报");
  if (!deckRecheck && !officeUndo && !wuhanPromotion) await command("send_prompt", { text: (deckMode ? [
    "用本会话的三份已核验资料制作四页可编辑 PPT，主题是「是否扩大试点」。通过 tool_search 加载 deck_compose 和 deck_compose_finish。资料工作台已逐条保存证据，下面是精确的 source 对象，直接用于演示。不要联网、不要导出。",
    ...sources.map((source, index) => ["政策至少90单", "试点86单", "对照组96单", "运营组建议暂缓"][index] + " " + JSON.stringify({ source })),
    "deck_compose 的 evidence 和 points 每条使用上述 source 对象，不要加 materialId。",
    draft
      ? "严格四页：第1页政策门槛90单，只引政策PDF；第2页比较试点86单、对照组96单，重点说明试点距政策门槛90单还差4单。用 comparison，points 依次试点、对照组，metric 为已确认订单，unit 为单，evidence 引政策；若工具提供 gap 参数，填 actualLabel=试点、target=90、targetSource=政策的 source 对象。第3页写运营组建议，仅引用纪要。第4页明确建议暂缓扩大，标题写结论，引用政策PDF和试点F125。"
      : "共四页，严格按顺序：第1页政策门槛 90 单，只有政策 PDF 引用；第2页单系列对比图，只有表格两个数据点，label 依次为试点、对照组，metric 为已确认订单，unit 为单，kind 为 comparison；第3页运营组建议，只有纪要引用；第4页先暂缓扩大，引用政策 PDF 和试点 F125（此顺序）。",
    "为第2页使用短标题，数据通过 points 传入。请在同一回合调用 deck_compose_finish 保存，最后汇报页数。",
  ] : [
    "根据这个工作区的政策 PDF、销售 Excel 和 Markdown 纪要判断试点能否扩大。仅用本地文件，先通过 doc_search 获取来源。",
    "务必用 tool_search 查找 material_evidence，然后用 action=read 读取精确坐标并用 action=save 保存三条相互独立的可核验结论：政策门槛、已确认订单、运营组意见。",
    "政策 policy.pdf 第2页；销售 sales.xlsx 读华东 F125，headerRow=1，keyColumn=A；纪要 meeting.md 第3行。PDF 保存时 quote 写确切原句。每条结论只挂支撑它的来源，不要用混合来源合并三条结论。",
    "最后用两句正式的评审意见给出试点建议和依据，无需确认或写其他文件。",
  ]).join("\n") });

  if (wuhanPromotion) {
    finished = false;
    await command("send_prompt", { text: "做一个PPT宣传武汉理工大学" });
    const exported = await waitFor(() => {
      if (modelError) throw new Error(modelError);
      if (!finished) return false;
      const files = fs.readdirSync(workspace, { recursive: true }).filter((file) =>
        file.endsWith(".pptx") && !path.basename(file).includes(".maxma-backup-"));
      if (files.length !== 1) throw new Error(`预期一份实际导出，收到 ${files.length} 份`);
      return path.join(workspace, files[0]);
    }, "Workbuddy 完成宣传稿并导出", 720_000);
    const { document } = await api("/api/docs/deck?session_id=" + encodeURIComponent(id));
    const deck = document.payload;
    assert.equal(deck.promotion, true, "自然需求必须进入宣传出稿链路");
    assert.equal(deck.universityPromotion, true, "大学宣传必须经过地标题图和办学证据检查");
    assert.deepEqual(deckDeliveryCheck(deck).blockers, []);
    assert.ok(deck.slides[0]?.promotionDesign?.materialId, "封面必须有通过检查的题图");
    assert.ok(new Set(deck.slides.flatMap((slide) => slide.promotionDesign ? [slide.promotionDesign.layout] : [])).size >= 3, "构图至少三种");
    const bytes = fs.readFileSync(exported);
    verifyPromotionPackage(bytes, deck);
    const outputDir = path.join(repo, "artifacts", "wuhan-promotion-review");
    const stableName = "武汉理工大学-Workbuddy.pptx";
    const target = path.join(outputDir, fs.existsSync(path.join(outputDir, stableName))
      ? `武汉理工大学-Workbuddy-${Date.now()}.pptx`
      : stableName);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: "wx" });
    await command("finish");
    console.log(`[promotion] ${deck.slides.length} 页已通过实际 PPTX 导出检查 ${target}`);
    console.log("[promotion] 封面主体：" + deck.slides[0].promotionDesign.subject + "；办学证据：" +
      deck.slides.flatMap((slide) => slide.promotionDesign?.verifiedFact ?? []).join("、"));
  } else if (officeUndo) {
    const evidenceRoute = "/api/evidence?session_id=" + encodeURIComponent(id);
    const pdfVersion = new Bun.CryptoHasher("sha256").update(fs.readFileSync(pdfPath)).digest("hex");
    const originalClaim = await api("/api/evidence/capture-pdf?session_id=" + encodeURIComponent(id), "POST", {
      rootId, path: "policy.pdf", page: 2, quote: clause, version: pdfVersion,
    });
    const office = writeOfficeFileTool(workspace);
    assert.equal((await office.execute("fixture", { path: "memo.docx", content: "# 会议纪要\n决议待核对" })).details.ok, true);
    const memo = path.join(workspace, "memo.docx");
    const beforeMemo = fs.readFileSync(memo);
    const beforeSheet = fs.readFileSync(sheetPath);
    const sheetValue = () => readWorkbookSheet(fs.readFileSync(sheetPath), "华东")
      ?.rows.find(({ number }) => number === 125)?.cells.find(({ reference }) => reference === "F125")?.value;
    await command("office_edit", { format: "docx", file: "memo.docx", before: "决议待核对", after: "决议已核对", source: "policy.pdf" });
    const editedMemo = await readOfficeFileTool(workspace).execute("verify", { path: "memo.docx" });
    assert.match(editedMemo.content[0].text, /决议已核对/);
    const linked = (await api(evidenceRoute)).claims.find(({ id }) => id !== originalClaim.id);
    assert.deepEqual(linked?.references.map(({ path }) => path).sort(), ["memo.docx", "policy.pdf"]);
    await command("office_undo", { format: "docx", before: "决议待核对" });
    assert.deepEqual(fs.readFileSync(memo), beforeMemo);
    assert.deepEqual((await api(evidenceRoute)).claims.map(({ id }) => id), [originalClaim.id]);
    const excelEdit = { format: "xlsx", file: "sales.xlsx", before: "86", after: "94", cell: "F125", nextRows: true };
    await command("office_edit", excelEdit);
    assert.equal(sheetValue(), "94");
    await command("office_undo", { format: "xlsx", before: "86", cell: "F125" });
    assert.deepEqual(fs.readFileSync(sheetPath), beforeSheet);
    await command("office_edit", excelEdit);
    assert.equal(sheetValue(), "94");
    const external = Buffer.from(workbook(101, 5));
    fs.writeFileSync(sheetPath, external);
    await command("office_undo", { conflict: true });
    assert.deepEqual(fs.readFileSync(sheetPath), external);
    assert.equal(modelCalls, 3, "只在生成三次预览时请求模型，确认和撤销不调用模型");
    await command("finish");
    console.log("[office-undo] Electron Word、Excel 可恢复精确原件；Word 撤销同步撤回改稿证据；外部更新后阻止撤销；应用和撤销零模型调用");
  } else if (deckMode) {
    await verifyDeckIntegration(id);
  } else {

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
  }
} catch (error) {
  console.error("[evidence]", error.message, "工具：", tools.join(", "));
  if (deckToolResults.length) console.error("[deck-evidence]", deckToolResults.slice(-3).join("\n"));
  console.error(backendLog.split(/\r?\n/).filter((line) => !line.includes("GET /api/docs/deck 404")).slice(-35)
    .join("\n").replace(/Bearer\s+\S+|encv1:\S+|sk-[A-Za-z0-9_-]{8,}/g, "[redacted]"));
  process.exitCode = 1;
} finally {
  observer?.close();
  modelFixture?.stop(true);
  control?.stop(true);
  kill(electron);
  kill(child);
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 7, retryDelay: 250 }); }
  catch (error) { console.warn("[evidence] 临时验收目录尚未释放：" + error.code); }
}
