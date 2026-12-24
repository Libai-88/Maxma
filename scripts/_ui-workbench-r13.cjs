const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const runFile = promisify(execFile);

const DECK = '[data-deck-pane="true"]';
const CANVAS = '[data-design-canvas="true"]';
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const q = JSON.stringify;

async function watchNetwork(window, onMessage) {
  const debuggerApi = window.webContents.debugger;
  debuggerApi.attach("1.3");
  debuggerApi.on("message", onMessage);
  try {
    await debuggerApi.sendCommand("Network.enable");
  } catch (error) {
    debuggerApi.detach();
    throw error;
  }
  return () => {
    debuggerApi.removeListener("message", onMessage);
    if (debuggerApi.isAttached()) debuggerApi.detach();
  };
}

module.exports = async function verifyR13({
  win, result, origin, dataDir, popoutWindows, screenshotFixture, readNativeBrowser,
  js, clickTab, clickButton, waitFor, waitBrowser, setInput, ensureWorkbenchOpen, sleep,
}) {
  assert(dataDir, "R13 requires an isolated backend and Electron profile");
  const { title: fixtureTitle, url: fixtureUrl } = screenshotFixture;
  const stage = (name) => { result.stage = `r13-${name}`; };
  const token = (await fetch(`${origin}/api/auth/token`).then((response) => response.json())).token;
  assert(token, "missing local API token");
  const headers = { "x-maxma-token": token, "content-type": "application/json" };
  const request = async (route, method = "GET", body) => {
    const response = await fetch(origin + route, { method, headers, body: body === undefined ? undefined : q(body), signal: AbortSignal.timeout(15_000) });
    return { status: response.status, body: await response.json() };
  };
  const readToolOverWs = async (sessionId, surface, researchId) => {
    const wsUrl = origin.replace(/^http/, "ws") + `/ws/chat/${encodeURIComponent(sessionId)}`;
    const ws = new WebSocket(wsUrl, token);
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${surface} broker round trip timed out`)), 12_000);
        ws.addEventListener("message", ({ data }) => {
          let frame;
          try { frame = JSON.parse(String(data)); } catch { return; }
          if (frame.type === "hello") ws.send(q({ type: "r13_read_tools", key: process.env.DRIVE_R13_WS_KEY, surface, researchId }));
          if (frame.type === "r13_tool_probe_result" && frame.payload?.surface === surface) resolve(frame.payload);
        });
        ws.addEventListener("error", () => reject(new Error(`${surface} probe WebSocket error`)));
        ws.addEventListener("close", () => reject(new Error(`${surface} probe WebSocket closed before reply`)));
      });
    } finally {
      clearTimeout(timer);
      ws.close();
    }
  };
  const expect = (response, status, label) => {
    assert.equal(response.status, status, `${label}: HTTP ${response.status} ${q(response.body).slice(0, 600)}`);
    return response.body;
  };
  const poll = async (read, check, label, timeoutMs = 12_000) => {
    const deadline = Date.now() + timeoutMs;
    let value;
    do {
      value = await read();
      if (check(value)) return value;
      await sleep(200);
    } while (Date.now() < deadline);
    throw new Error(`${label}: ${q(value)?.slice(0, 700) ?? "no result"}`);
  };
  const bridge = async (target, surface, action, args = {}) => {
    const name = surface === "deck" ? "__maxmaDeckAgent" : "__maxmaCanvasAgent";
    const response = await js(target, `window.${name}.execute(${q(action)}, ${q(args)}${surface === "deck" ? `, ${q(sessionId)}` : ""})`);
    assert.equal(response?.ok, true, `${surface}.${action}: ${response?.error ?? "missing result"}`);
    return response.result;
  };

  stage("browser-screenshot-material");
  win.setAlwaysOnTop(true, "floating");
  win.show();
  win.moveTop();
  win.focus();
  await ensureWorkbenchOpen(win);
  await waitFor(win, 'localStorage.getItem("maxma_session_id")', "R13 session ID", 12_000);
  const sessionId = await js(win, 'localStorage.getItem("maxma_session_id")');
  const scoped = (route) => `${route}?session_id=${encodeURIComponent(sessionId)}`;
  const materials = scoped("/api/materials");
  await clickTab(win, "浏览器");
  const address = 'input[aria-label="地址栏"]';
  await waitFor(win, `document.querySelector(${q(address)})`, "browser address field", 12_000);
  await setInput(win, address, fixtureUrl);
  await js(win, `document.querySelector(${q(address)}).closest('form').requestSubmit()`);
  await waitBrowser((state) => state.url === fixtureUrl && state.visible && !state.loading, "R13 native screenshot page", 12_000);
  const saveButton = 'button[aria-label="将网页截图存到本会话"]';
  const success = "网页截图已存到本会话资料";
  const surfaceUnavailable = /Current display surface not available for capture|浏览器页面尚未产生可截图帧/i;
  const attempts = [];
  result.checks.browserScreenshotMaterial = { attempts };
  for (let i = 0; i < 3; i += 1) {
    win.focus();
    const ready = await poll(async () => {
      const { state, bounds, page } = await readNativeBrowser();
      return { windowVisible: win.isVisible(), focused: win.isFocused(), nativeVisible: state.visible, loading: state.loading, bounds, page };
    }, ({ windowVisible, focused, nativeVisible, loading, bounds, page }) =>
      windowVisible && focused && nativeVisible && !loading && bounds.width > 32 && bounds.height > 32
      && page.url === fixtureUrl && page.title === fixtureTitle && page.ready === "complete" && page.visibility === "visible",
    "R13 screenshot fixture not ready in a foreground native browser view");
    const attempt = { ...ready };
    attempts.push(attempt);
    await waitFor(win, `document.querySelector(${q(`${saveButton}:enabled`)})`, "browser screenshot save enabled", 12_000);
    attempt.feedback = await js(win, `new Promise((resolve, reject) => {
      const button = document.querySelector(${q(saveButton)});
      if (!button || button.disabled) return reject(new Error('Screenshot button is not enabled'));
      const pane = document.querySelector('[data-browser-viewport="true"]')?.parentElement;
      const observer = new MutationObserver((changes) => {
        // The error text can be identical on successive attempts. Observe a fresh save cycle.
        if (button.disabled || !changes.some(({ oldValue }) => oldValue !== null)) return;
        const statuses = [...(pane?.querySelectorAll(':scope > [role="status"]') ?? [])];
        const status = statuses.find((node) => node.textContent.trim() === ${q(success)})
          ?? statuses.find((node) => node.classList.contains('text-destructive'));
        if (status) finish(null, status.textContent.trim());
      });
      const timer = setTimeout(() => finish(new Error('No screenshot save result after clicking the native toolbar button')), 12_000);
      function finish(error, feedback) {
        observer.disconnect();
        clearTimeout(timer);
        if (error) reject(error); else resolve(feedback);
      }
      observer.observe(button, { attributes: true, attributeFilter: ['disabled'], attributeOldValue: true });
      button.click();
    })`);
    if (attempt.feedback === success) break;
    if (!surfaceUnavailable.test(attempt.feedback) || i === 2) throw new Error(`Browser screenshot attempt ${i + 1}: ${attempt.feedback}`);
    await sleep(300);
  }
  const listed = expect(await request(materials), 200, "list browser-saved screenshot").materials;
  const matches = listed.filter((item) => item.kind === "image" && item.title === fixtureTitle && item.source === fixtureUrl);
  assert.equal(matches.length, 1, "expected exactly one browser-saved screenshot with the fixture title and URL");
  const { id: materialId } = matches[0];
  const materialRoute = scoped(`/api/materials/${encodeURIComponent(materialId)}`);
  const { material } = expect(await request(materialRoute), 200, "read browser-saved screenshot");
  assert.equal(material.sessionId, sessionId);
  assert.match(material.content, /^data:image\/png;base64,/);
  const captureBytes = Buffer.from(material.content.split(",")[1], "base64");
  assert(captureBytes.length > 100 && captureBytes.subarray(0, 8).equals(PNG_SIGNATURE), "browser screenshot is not a non-empty PNG");
  const [width, height] = [captureBytes.readUInt32BE(16), captureBytes.readUInt32BE(20)];
  assert(width > 32 && height > 32, "browser screenshot dimensions are too small");
  Object.assign(result.checks.browserScreenshotMaterial, { materialId, source: material.source, width, height, pngBytes: captureBytes.length });
  win.setAlwaysOnTop(false);

  stage("research");
  const researchRequest = {
    task: fixtureTitle, needs: [fixtureTitle], includeImages: true, imageQuery: fixtureTitle,
    sourcePolicy: { allowWeb: false, allowUserMaterials: true },
  };
  const research = expect(await request(scoped("/api/research"), "POST", researchRequest), 200, "research");
  const { researchId, runId, findings } = research;
  assert(research.ok && researchId && runId && researchId !== runId, `invalid research response: ${q(research).slice(0, 600)}`);
  assert.equal(research.status, "partial");
  assert.deepEqual(research.gaps, [fixtureTitle], "the screenshot covers the image request, not the text need");
  assert.deepEqual(research.matchedMaterialIds, [materialId]);
  assert.deepEqual(research.addedMaterialIds, []);
  assert(findings.some((finding) => finding.researchId === researchId && finding.runId === runId && finding.materialIds.includes(materialId)));
  assert.equal(research.receipt.runId, runId);
  assert.equal(research.receipt.researchId, researchId);
  const researchRoute = scoped(`/api/research/${encodeURIComponent(researchId)}`);
  const { research: storedResearch } = expect(await request(researchRoute), 200, "research record lookup");
  assert.equal(storedResearch.researchId, researchId);
  assert.equal(storedResearch.runId, runId);
  assert.deepEqual(storedResearch.materialIds, [materialId]);
  const runRoute = scoped(`/api/runs/${encodeURIComponent(runId)}`);
  const { run } = expect(await request(runRoute), 200, "research run lookup");
  assert.equal(run.state, "succeeded");
  assert(run.materialIds.includes(materialId) && run.objectIds.includes(researchId));
  result.checks.research = { sessionId, researchId, runId, materialId, status: research.status };

  stage("automatic-panel-research");
  const getDoc = (surface) => request(scoped(`/api/docs/${surface}`));
  for (const surface of ["deck", "canvas"]) {
    expect(await getDoc(surface), 404, `${surface} before automatic research`);
  }
  assert.equal(process.env.MAXMA_AGENT_STORE_DB, path.join(dataDir, "agent-store.db"));
  assert.equal(process.env.MAXMA_DATA_DIR, dataDir);
  // Direct tool entry points, no model call. The child has no panel transport and must recover REST research from SQLite.
  const { stdout } = await runFile(process.env.DRIVE_BUN, ["--eval", `
    import { deckCreateTool } from './bun-sidecar/src/tools/deck';
    import { canvasReadTool } from './bun-sidecar/src/tools/canvas';
    import { deckCommandBroker } from './bun-sidecar/src/tools/deck-broker';
    import { canvasCommandBroker } from './bun-sidecar/src/tools/canvas-broker';
    const sessionId = ${q(sessionId)};
    const sendEvent = () => {};
    const context = { sessionId, sendEvent };
    await Promise.all([deckCommandBroker, canvasCommandBroker].map(broker =>
      broker.request(sessionId, 'read', {}, sendEvent, 1)));
    const deck = await deckCreateTool(context).execute('r13-deck-create', { title: 'R13 Workbench', themeId: 'paper' });
    const canvas = await canvasReadTool(context).execute('r13-canvas-read', {});
    console.log(JSON.stringify([deck, canvas].map(result => JSON.parse(result.content[0].text))));
  `], {
    cwd: path.resolve(__dirname, ".."), env: { ...process.env, MAXMA_PROJECT_ROOT: dataDir },
    timeout: 25_000, windowsHide: true,
  });
  const [created, canvasRead] = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
  const failures = [];
  const missingResearch = new Set();
  for (const [surface, tool, toolResult] of [["deck", "deck_create", created], ["canvas", "canvas_read", canvasRead]]) {
    const response = await getDoc(surface);
    const matches = response.body.document?.payload.runbook?.research?.filter((finding) =>
      finding.researchId === researchId && finding.runId === runId && finding.materialIds.includes(materialId));
    const automatic = toolResult.ok && response.status === 200 && matches?.length === 1;
    result.checks[`${surface}AutomaticResearch`] = {
      automatic, tool, status: response.status, ledgerMatches: matches?.length ?? 0,
      runbookVersion: response.body.document?.payload.runbook?.version ?? null, error: toolResult.error,
    };
    if (!automatic) {
      failures.push(`${tool}: ${toolResult.error ?? "no matching automatic ledger finding"} (document HTTP ${response.status}, matches ${matches?.length ?? 0})`);
      if (matches?.length !== 1) missingResearch.add(surface);
    }
  }
  stage("panel-research");
  const identifiers = (selector) => `(() => {
    const node = document.querySelector(${q(selector)});
    const text = [node?.textContent, node?.title, ...Array.from(node?.querySelectorAll('[title]') ?? [], (item) => item.title)].join(' ');
    return ${q([researchId, runId])}.every((id) => text.includes(id));
  })()`;
  const checkPanelResearch = async (surface, selector) => {
    const expression = identifiers(`${selector} [data-artifact-identifiers]`);
    const label = `${surface} researchId and runId`;
    if (!missingResearch.has(surface)) {
      try {
        await waitFor(win, expression, label, 12_000);
        return;
      } catch {
        failures.push(`${surface}: automatic ledger finding persisted, but ${label} were not rendered`);
        missingResearch.add(surface);
      }
    }
    await bridge(win, surface, "apply", { operations: [{ op: "add_research", findings }] });
    await waitFor(win, expression, `${label} after manual fallback`, 12_000);
  };
  await clickTab(win, "演示");
  await waitFor(win, `document.querySelector(${q(DECK)}) && window.__maxmaDeckAgent`, "R13 deck ready");
  const expectedDeck = (await getDoc("deck")).body.document?.payload
    ?? (await bridge(win, "deck", "create", { title: "R13 Workbench", themeId: "paper" }));
  await checkPanelResearch("deck", DECK);
  await clickTab(win, "画布");
  await waitFor(win, `document.querySelector(${q(CANVAS)}) && window.__maxmaCanvasAgent`, "R13 canvas ready");
  await checkPanelResearch("canvas", CANVAS);
  result.checks.panelResearch = { researchId, runId, materialId, manualFallback: [...missingResearch] };

  stage("task-reuse");
  for (const surface of ["deck", "canvas"]) {
    await clickTab(win, "任务与决策");
    const card = `[data-task-runbook="${surface}"]`;
    const details = `${card} [data-runbook-research]`;
    const materialCode = `${details} code[title="${materialId}"]`;
    await waitFor(win, `${identifiers(`${card} [data-research-identifiers]`)} && document.querySelector(${q(materialCode)})`, `${surface} task card identifiers`, 12_000);
    await js(win, `document.querySelector(${q(details)}).open = true`);
    await clickButton(win, `(button) => button.closest(${q(details)}) && button.parentElement.querySelector(${q(`code[title="${materialId}"]`)}) && button.innerText.trim() === '复用'`);
    const hasMaterial = (payload) => (surface === "deck"
      ? payload?.slides?.flatMap((slide) => slide.elements ?? [])
      : payload?.elements)?.some((item) => item.materialId === materialId);
    const { body: { document } } = await poll(() => getDoc(surface), (response) => response.status === 200 && hasMaterial(response.body.document?.payload), `${surface} persisted reused materialId`);
    result.checks[`${surface}MaterialReuse`] = { materialId, revision: document.revision, from: "task center reuse button" };
  }

  stage("online-ws-tool-handler");
  const onlineResearch = expect(await request(scoped("/api/research"), "POST", researchRequest), 200, "online research");
  assert(onlineResearch.ok && onlineResearch.researchId && onlineResearch.runId
    && onlineResearch.researchId !== researchId && onlineResearch.runId !== runId);
  assert.deepEqual(onlineResearch.matchedMaterialIds, [materialId]);
  assert.deepEqual(onlineResearch.addedMaterialIds, []);
  const matchesOnlineFinding = (finding) => finding.researchId === onlineResearch.researchId
    && finding.runId === onlineResearch.runId && finding.materialIds.includes(materialId);
  for (const [surface, tab] of [["deck", "演示"], ["canvas", "画布"]]) {
    await clickTab(win, tab);
    const check = { researchId: onlineResearch.researchId, runId: onlineResearch.runId, materialId };
    result.checks[`${surface}OnlineTool`] = check;
    try {
      const before = expect(await getDoc(surface), 200, `${surface} canonical document before live tool`).document;
      assert(!before.payload.runbook?.research?.some(matchesOnlineFinding));
      const reply = await readToolOverWs(sessionId, surface, onlineResearch.researchId);
      check.commands = reply.commands;
      assert(reply.result?.ok, reply.error ?? reply.result?.error ?? `${surface} returned no tool reply`);
      assert.equal(reply.tool, `${surface}_read`);
      const commands = reply.commands;
      assert.match(commands.map(({ action }) => action).join(","), /^(?:(?:apply,)?read,)?apply,read$/);
      assert.deepEqual(commands.at(-2).researchIds, [onlineResearch.researchId]);
      assert(commands.every(({ requestId }) => requestId) && new Set(commands.map(({ requestId }) => requestId)).size === commands.length);
      assert(commands.every(({ reply }) => reply === "ok"), `${surface} must reply on the renderer socket, without headless fallback`);
      const runbook = (surface === "deck" ? reply.result : reply.result.project).runbook;
      assert.equal(runbook?.researchRecords?.filter(matchesOnlineFinding).length, 1, `${surface} live read must return the new finding`);
      const document = expect(await getDoc(surface), 200, `${surface} canonical document after live reply`).document;
      assert.equal(document.payload.runbook?.research?.filter(matchesOnlineFinding).length, 1, `${surface} must persist the new finding by tool completion`);
      assert(document.revision > before.revision, `${surface} live research must advance the canonical revision`);
      Object.assign(check, { ok: true, tool: reply.tool, beforeRevision: before.revision, revision: document.revision });
    } catch (error) {
      check.error = error instanceof Error ? error.message : String(error);
      failures.push(`${surface} online tool: ${check.error}`);
    }
  }

  stage("exports");
  const canvas = await bridge(win, "canvas", "export");
  const png = Buffer.from(canvas.dataUrl.split(",")[1], "base64");
  assert(png.subarray(0, 8).equals(PNG_SIGNATURE) && png.length > 100);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [canvas.width, canvas.height]);
  await clickTab(win, "演示");
  const snapshot = await bridge(win, "deck", "export");
  const pptx = expect(await request("/api/decks/export", "POST", { deck: snapshot.deck, session_id: sessionId }), 200, "PPTX export");
  const relative = path.relative(fs.realpathSync(dataDir), fs.realpathSync(pptx.path));
  assert(relative && !relative.startsWith("..") && !path.isAbsolute(relative), "PPTX is outside the isolated data directory");
  const pptxBytes = fs.readFileSync(pptx.path);
  assert(pptxBytes.subarray(0, 4).equals(Buffer.from("504b0304", "hex")) && pptxBytes.length === pptx.bytes);
  assert.match(pptxBytes.toString("latin1"), /ppt\/media\/[\w.-]+\.(?:png|jpe?g|webp)/i, "PPTX has no embedded image entry");
  result.checks.exports = { pngBytes: png.length, pptxBytes: pptx.bytes, slides: pptx.slides };

  stage("dual-windows");
  await clickButton(win, `(button) => button.getAttribute('aria-label') === '独立窗口打开'`);
  const popout = await poll(() => popoutWindows[0], Boolean, "deck popout window missing");
  try {
    assert.notEqual(popout.id, win.id);
    win.showInactive();
    popout.showInactive();
    assert(win.isVisible() && popout.isVisible(), "both Electron windows must be visible");
    await waitFor(popout, `document.querySelector('[data-popout-pane="deck"][data-popout-session="${sessionId}"] [data-deck-stage="true"]')`, "R13 deck popout loaded", 12_000);
    const mainDeck = await bridge(win, "deck", "read");
    assert.equal(mainDeck.deckId, expectedDeck.id ?? expectedDeck.deckId);
    await waitFor(popout, `${identifiers(`${DECK} [data-artifact-identifiers]`)} &&
      document.querySelector('input[aria-label="演示标题"]')?.value === ${q(mainDeck.title)} &&
      document.querySelector('[data-deck-revision]')?.dataset.deckRevision === ${q(String(mainDeck.revision))} &&
      document.querySelector('[data-artifact-identifiers]')?.title.split('、').includes(${q(materialId)})`,
    "popout matches the main deck title, revision and identifiers", 12_000);
    result.checks.dualWindows = { windowIds: [win.id, popout.id], deckId: mainDeck.deckId, revision: mainDeck.revision };

    stage("live-deck-rest-patch");
    const docRoute = scoped("/api/docs/deck");
    const { document: beforeEdit } = expect(await getDoc("deck"), 200, "canonical deck before edit");
    const titleInput = `${DECK} input[aria-label="演示标题"]`;
    const title = "R13 live edit from window A";
    const windowBState = () => js(popout, `({
      title: document.querySelector(${q(titleInput)})?.value,
      revision: Number(document.querySelector('[data-deck-revision]')?.dataset.deckRevision),
      timeOrigin: performance.timeOrigin,
    })`);
    const beforeB = await windowBState();
    assert.notEqual(beforeB.title, title);
    const puts = new Map();
    const patchesA = [];
    const patchesB = [];
    const recordPatch = (patches, method, data) => {
      if (method !== "Network.webSocketFrameReceived" || data.response.opcode !== 1) return;
      try {
        const message = JSON.parse(data.response.payloadData);
        if (message.type === "deck_project_patch" && message.payload?.deck?.title === title) patches.push(message.payload.revision);
      } catch { /* Not a JSON patch. */ }
    };
    const stopA = await watchNetwork(win, (_event, method, data) => {
      recordPatch(patchesA, method, data);
      if (method === "Network.requestWillBeSent" && data.request.method === "PUT" && data.request.url === origin + docRoute) {
        try {
          if (JSON.parse(data.request.postData).payload.title === title) puts.set(data.requestId, {});
        } catch { /* Not the title edit. */ }
      } else if (method === "Network.responseReceived" && puts.has(data.requestId)) {
        puts.get(data.requestId).status = data.response.status;
      }
    });
    try {
      const stopB = await watchNetwork(popout, (_event, method, data) => recordPatch(patchesB, method, data));
      try {
        await setInput(win, titleInput, title);
        await js(win, `document.querySelector(${q(titleInput)}).blur()`);
        await poll(() => [...puts.values()], (writes) => writes.some(({ status }) => status === 200), "window A's title-edit REST PUT did not return 200");
        const { body: { document: saved } } = await poll(() => getDoc("deck"), (res) =>
          res.status === 200 && res.body.document.payload.title === title && res.body.document.revision > beforeEdit.revision,
        "window A's edit did not advance the canonical deck");
        result.checks.liveDeckRestPatch = { status: 200, canonicalRevision: saved.revision, patchesA, patchesB, beforeB };
        const afterB = await poll(windowBState, (state) =>
          patchesB.includes(saved.revision) && state.title === title && state.revision === saved.payload.revision,
        "already-open window B did not receive and render the REST save patch");
        assert.equal(afterB.timeOrigin, beforeB.timeOrigin, "window B reloaded while following the edit");
        result.checks.liveDeckRestPatch.afterB = afterB;
      } finally {
        stopB();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`live deck REST patch: ${message}`);
      result.checks.liveDeckRestPatch = { ...result.checks.liveDeckRestPatch, error: message };
    } finally {
      stopA();
    }

    stage("revision-conflict");
    const inWindow = (target, method = "GET", body) => js(target, `(async () => {
      const response = await fetch(${q(docRoute)}, ${q({ method, headers, body: body === undefined ? undefined : q(body) })});
      return { status: response.status, body: await response.json() };
    })()`);
    const { document: first } = expect(await inWindow(win), 200, "main document read");
    const { document: second } = expect(await inWindow(popout), 200, "popout document read");
    assert.equal(first.revision, second.revision);
    assert.equal(first.id, second.id);
    const { document: advanced } = expect(await inWindow(win, "PUT", { baseRevision: first.revision, payload: { ...first.payload, title: "R13 revision winner" } }), 200, "main conditional write");
    assert.equal(advanced.revision, first.revision + 1);
    const stale = expect(await inWindow(popout, "PUT", { baseRevision: second.revision, payload: { ...second.payload, title: "R13 stale writer" } }), 409, "popout stale write");
    assert.equal(stale.error.code, "DOCUMENT_CONFLICT");
    assert.equal(stale.error.currentRevision, advanced.revision);
    const { document: after } = expect(await inWindow(popout), 200, "popout read after conflict");
    assert.equal(after.payload.title, advanced.payload.title);
    assert.equal(after.revision, advanced.revision);
    result.checks.revisionConflict = { base: first.revision, winner: advanced.revision, rejected: stale.error.code };

    stage("delete");
    await clickTab(win, "资料");
    const row = `[data-material-id="${materialId}"]`;
    await waitFor(win, `document.querySelector(${q(row)})`, "R13 material row", 12_000);
    await clickButton(win, `(button) => button.closest(${q(row)}) && button.getAttribute('aria-label') === ${q(`删除材料 ${fixtureTitle}`)}`);
    await waitFor(win, `document.querySelector('[role="alertdialog"]')`, "R13 material delete confirmation", 12_000);
    await clickButton(win, `(button) => button.closest('[role="alertdialog"]') && button.innerText.trim() === '删除'`);
    await waitFor(win, `!document.querySelector(${q(row)})`, "material removal visible", 12_000);
    expect(await request(materialRoute), 404, "deleted material lookup");
    result.checks.materialDelete = { materialId, absent: true };

    const cleanup = expect(await request(materials, "POST", {
      kind: "text", title: "R13 session cleanup", content: "Disposable material retained until session deletion.",
    }), 201, "session cleanup material").material;
    const cleanupRoute = scoped(`/api/materials/${encodeURIComponent(cleanup.id)}`);
    expect(await request(cleanupRoute), 200, "retained material before session deletion");

    stage("connected-deck-delete-cache");
    const deckCacheState = () => js(popout, `(async () => {
      const sid = ${q(sessionId)};
      const id = ${q(mainDeck.deckId)};
      let indexed = false;
      if ((await indexedDB.databases()).some(({ name }) => name === 'maxma-decks')) {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open('maxma-decks');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        try {
          indexed = await new Promise((resolve, reject) => {
            const req = db.transaction('decks', 'readonly').objectStore('decks').getKey(id);
            req.onsuccess = () => resolve(req.result !== undefined);
            req.onerror = () => reject(req.error);
          });
        } finally {
          db.close();
        }
      }
      return {
        timeOrigin: performance.timeOrigin,
        hasTitle: Boolean(document.querySelector(${q(titleInput)})),
        active: localStorage.getItem('maxma.deck.active.' + sid),
        owned: localStorage.getItem('maxma.deck.owner.' + encodeURIComponent(sid) + ':' + id) !== null,
        checkpoint: localStorage.getItem('maxma.deck.sync.' + sid) !== null,
        fallback: localStorage.getItem('maxma.deck.fallback.' + id) !== null,
        indexed,
      };
    })()`);
    let beforeDelete;
    let beforeDeleteError;
    try {
      beforeDelete = await poll(deckCacheState, (state) => state.hasTitle && state.active === mainDeck.deckId
        && state.owned && (state.indexed || state.fallback), "Deck popout must have a visible document and a real cached copy before raw DELETE");
    } catch (error) {
      beforeDeleteError = error;
    }
    let receivedDelete = false;
    const stopDeleteWatch = await watchNetwork(popout, (_event, method, data) => {
      if (method !== "Network.webSocketFrameReceived" || data.response.opcode !== 1) return;
      try {
        const message = JSON.parse(data.response.payloadData);
        if (message.type === "session_deleted" && message.payload?.session_id === sessionId) receivedDelete = true;
      } catch { /* Not a JSON event. */ }
    });
    try {
      const session = expect(await request(`/api/sessions/${encodeURIComponent(sessionId)}`, "DELETE"), 200, "delete disposable session");
      assert.equal(session.status, "deleted");
      try {
        if (beforeDeleteError) throw beforeDeleteError;
        const afterDelete = await poll(deckCacheState, (state) => receivedDelete && !state.hasTitle && state.active === null
          && !state.owned && !state.checkpoint && !state.indexed && !state.fallback,
        "connected Deck popout did not receive session_deleted and clear its view and local cache", 6_000);
        assert.equal(afterDelete.timeOrigin, beforeDelete.timeOrigin, "Deck popout reloaded instead of clearing in place");
        result.checks.connectedDeckDelete = { windowId: popout.id, receivedDelete, clearedWithoutReload: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        result.checks.connectedDeckDelete = { windowId: popout.id, receivedDelete, error: message };
        failures.push(`connected Deck delete: ${message}`);
      }
    } finally {
      stopDeleteWatch();
    }
    for (const endpoint of [scoped("/api/docs/deck"), scoped("/api/docs/canvas"), researchRoute, runRoute, cleanupRoute]) {
      expect(await request(endpoint), 404, `deleted session lookup ${endpoint}`);
    }
    assert.deepEqual(expect(await request(materials), 200, "deleted session material list").materials, []);
    result.checks.sessionDelete = { sessionId, inaccessible: ["deck", "canvas", "research", "run", "remaining material"] };
  } finally {
    if (!popout.isDestroyed()) popout.destroy();
  }
  if (failures.length) {
    stage("assertions");
    throw new Error(failures.join("\n"));
  }
};
