/**
 * scripts/verify-ui-workbench.mjs — Workbench 2.0 P1 的真实界面验证。
 *
 * 验证桌面 preload 选择文件夹 → 文件树/过滤/多 tab/源码预览/重命名根 →
 * 工作台调宽与最大化 → 命令面板 → 真实 WebContentsView 内置浏览器 →
 * 切 tab 隐藏原生 view → 768 窄窗 → 纯 Web 降级。
 * --r13 单独验证材料研究、任务中心、文档版本和独立窗口。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { requireBun } from "./_bun-bin.mjs";

const REPO = path.resolve(import.meta.dir, "..");
const BACKEND_PORT = Number(process.env.BACKEND_PORT ?? 8137);
const base = process.env.BASE ?? `http://127.0.0.1:${BACKEND_PORT}`;
const r13 = process.argv.includes("--r13");
if (r13 && process.env.BASE) throw new Error("--r13 requires the harness-owned backend; unset BASE");
const suite = r13 ? "R13" : "P1";
const localBun = path.join(REPO, "bun-sidecar", process.platform === "win32" ? "bun.exe" : "bun");
let backend = null;
let dataDir = "";
let workspaceDir = "";
let backendOut = "";
let isolatedEnv = {};
let isolatedBun = "";

async function waitHealth(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (backend?.exitCode != null || backend?.signalCode != null) return false;
    if (!backend || backendOut.includes(`[bun-backend] listening on ${base} (`)) {
      try {
        const r = await fetch(base + "/api/health", { signal: AbortSignal.timeout(2000) });
        if (r.ok) return true;
      } catch { /* 未就绪 */ }
    }
    await Bun.sleep(400);
  }
  return false;
}

if (!process.env.BASE) {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-uiwb-"));
  workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-uiwb-files-"));
  fs.mkdirSync(path.join(workspaceDir, "src"));
  fs.mkdirSync(path.join(workspaceDir, "node_modules"));
  fs.writeFileSync(path.join(workspaceDir, "README.md"), "# Workbench P1 smoke\n\nfile pane reads this text.\n", "utf8");
  fs.writeFileSync(path.join(workspaceDir, "notes.md"), "# Notes\n\nsecond tab.\n", "utf8");
  fs.writeFileSync(path.join(workspaceDir, "src", "main.ts"), "export const ok = true;\n", "utf8");
  fs.writeFileSync(path.join(workspaceDir, "node_modules", "ignored.txt"), "ignored dependency\n", "utf8");
  fs.writeFileSync(
    path.join(workspaceDir, "index.html"),
    "<!doctype html><html><body><h1>P1 html</h1><script>window.__htmlInjected = true</script></body></html>\n",
    "utf8",
  );
  fs.writeFileSync(path.join(workspaceDir, "binary.bin"), Buffer.from([0x00, 0x01, 0x02, 0xff, 0x00]));
  fs.writeFileSync(
    path.join(workspaceDir, "dot.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
  );
  fs.writeFileSync(
    path.join(workspaceDir, "sample.pdf"),
    Buffer.from("JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA1NiA+PgpzdHJlYW0KQlQgL0YxIDE0IFRmIDcyIDcyMCBUZCAoTWF4bWEgUERGIGFubm90YXRpb24gdGVzdCkgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQxIDAwMDAwIG4gCjAwMDAwMDAzNDcgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0MTcKJSVFT0YK", "base64"),
  );
  fs.writeFileSync(
    path.join(workspaceDir, "sample.docx"),
    Buffer.from("UEsDBBQAAAAIAKcFlV3MVIwQ4AAAAJwBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbH2Qy07DMBBFf8XyFsUOLBBCSbrgsQQW5QNG9iSx8Eset5S/Z9KWLlDbpX0fZ3S71S54scVCLsVe3qpWCowmWRenXn6uX5sHuRq69U9GEmyN1Mu51vyoNZkZA5BKGSMrYyoBKj/LpDOYL5hQ37XtvTYpVoy1qUuHHLpnHGHjq3jZ8fcBW9CTFE8H48LqJeTsnYHKut5G+4/SHAmKk3sPzS7TDRukPktYlMuAY+6ddyjOoviAUt8gsEt/p2K1TWYTOKmu15y5M42jM3jKL225JINEPHDw6qQEcPHvfr2fe/gFUEsDBBQAAAAIAKcFlV02V97cogAAABgBAAALAAAAX3JlbHMvLnJlbHONzzsOwjAMBuCrRN6pCwNCqGkXhNQVlQNEiZtGNA8l4XV7MjBQxMBo+/dnuekedmY3isl4x2Fd1cDISa+M0xzOw3G1g65tTjSLXBJpMiGxsuIShynnsEdMciIrUuUDuTIZfbQilzJqDEJehCbc1PUW46cBS5P1ikPs1RrY8Az0j+3H0Ug6eHm15PKPE1+JIouoKXO4+6hQvdtVYQHbBhcvti9QSwMEFAAAAAgApwWVXca8/l21AAAAAwEAABEAAAB3b3JkL2RvY3VtZW50LnhtbG2PsY7CMAyGXyXKfqR3w+lUtWU4xIYYAInVJKGtROwoMRTeHgeExMDy2Zb9/7ab+TWc1MWnPBK2+ntWaeXRkhuxb/Vuu/z60/OumWpH9hw8spJ5zPXU6oE51sZkO/gAeUbRo/SOlAKwlKk3EyUXE1mfs9iFk/mpql8TYERdLA/kbiXGglTA3QquAdRi/b9XgEgMLHcp9pkbU/qFMip8qN6lG28JnYqQoE8Qhw8C4XOpJK+HujtQSwECFAAUAAAACACnBZVdzFSMEOAAAACcAQAAEwAAAAAAAAAAAAAAAAAAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUABQAAAAIAKcFlV02V97cogAAABgBAAALAAAAAAAAAAAAAAAAABEBAABfcmVscy8ucmVsc1BLAQIUABQAAAAIAKcFlV3GvP5dtQAAAAMBAAARAAAAAAAAAAAAAAAAANwBAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAwADALkAAADAAgAAAAA=", "base64"),
  );
  fs.writeFileSync(path.join(workspaceDir, ".gitignore"), "node_modules/\n*.maxma-*.tmp\n", "utf8");

  // 大目录窗口化：600 个文件超过 fileTreeModel 的 200 行阈值，
  // 界面只能渲染视口附近约 30 行；全量渲染会在这里被 DOM 计数抓住。
  for (let i = 0; i < 600; i++) {
    fs.writeFileSync(path.join(workspaceDir, `zz-bulk-${String(i).padStart(4, "0")}.txt`), `bulk ${i}\n`, "utf8");
  }

  // 大文件：2.5 MiB 超过预览上限 2 MiB，界面必须截断并明确告知。
  const bulkLine = "0123456789abcdef".repeat(4) + "\n";
  fs.writeFileSync(
    path.join(workspaceDir, "zz-large.log"),
    bulkLine.repeat(Math.ceil((2.5 * 1024 * 1024) / bulkLine.length)),
    "utf8",
  );

  // P2/P3 变更面板需要真实 Git 仓库；初始提交后再制造一处工作区修改。
  const git = (...args) => execFileSync("git", args, { cwd: workspaceDir, encoding: "utf8" });
  git("init", "-b", "main");
  git("config", "user.name", "Maxma UI");
  git("config", "user.email", "ui@maxma.local");
  git("add", "-A");
  git("commit", "-m", "initial workspace");
  fs.writeFileSync(path.join(workspaceDir, "src", "main.ts"), "export const ok = true;\nexport const changedOnDisk = true;\n", "utf8");

  isolatedBun = fs.existsSync(localBun) ? localBun : requireBun({ root: REPO, what: "Workbench 文件面板验证" });
  isolatedEnv = {
    MAXMA_DATA_DIR: dataDir,
    MAXMA_AGENT_STORE_DB: path.join(dataDir, "agent-store.db"),
    MAXMA_DOC_INDEX_DB: path.join(dataDir, "doc-index.db"),
    MAXMA_USER_SKILLS_DIR: path.join(dataDir, "skills"),
    MAXMA_BUNDLE_DIR: REPO,
    MAXMA_EXE_DIR: REPO,
    PI_CODING_AGENT_DIR: path.join(dataDir, "pi"),
    MAXMA_BUN_PORT: String(BACKEND_PORT),
    MAXMA_API_PORT: String(BACKEND_PORT),
    MAXMA_BUN_HOST: "127.0.0.1",
    ...(r13 ? { DRIVE_R13_WS_KEY: crypto.randomUUID() } : {}),
  };
  const preload = r13 ? ["--preload", path.join(REPO, "scripts", "_ui-workbench-ws-preload.mjs")] : [];
  backend = spawn(isolatedBun, ["run", ...preload, path.join(REPO, "bun-backend", "src", "server.ts")], {
    cwd: path.join(REPO, "bun-backend"),
    env: { ...process.env, ...isolatedEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  backend.stdout?.on("data", (chunk) => { backendOut += String(chunk); });
  backend.stderr?.on("data", (chunk) => { backendOut += String(chunk); });
}

const failures = [];
const fail = (message) => { failures.push(message); console.error("  ✗ " + message); };

try {
  if (!(await waitHealth())) throw new Error(`后端未就绪（${base}）`);
  console.log(`后端就绪：${base}`);

  const token = (await (await fetch(base + "/api/auth/token")).json()).token;
  const headers = { "x-maxma-token": token, "content-type": "application/json" };
  const onboarding = await fetch(base + "/api/onboarding/state", {
    method: "PUT",
    headers,
    body: JSON.stringify({ completed: true, preferences: { displayName: "面板验证", language: "zh-CN", workspace: "personal" } }),
  });
  if (!onboarding.ok) throw new Error(`标记引导失败 HTTP ${onboarding.status}`);

  const driverPath = path.join(REPO, "scripts", "_ui-workbench-driver.cjs");
  if (!fs.existsSync(driverPath)) throw new Error(`缺少界面驱动脚本：${driverPath}`);

  const driverEnv = {
    ...process.env,
    ...(r13 ? { ...isolatedEnv, DRIVE_BUN: isolatedBun } : {}),
    DRIVE_BASE: base,
    DRIVE_WORKSPACE: workspaceDir,
    DRIVE_DATA_DIR: dataDir,
    DRIVE_R13: r13 ? "1" : "0",
    DRIVE_SHOT_DIR: r13 ? "" : path.join(REPO, "artifacts", "visual"),
  };
  delete driverEnv.ELECTRON_RUN_AS_NODE;
  delete driverEnv.ELECTRON_NO_ATTACH_CONSOLE;

  const driver = spawn(path.join(REPO, "desktop", "node_modules", "electron", "dist", "electron.exe"), [driverPath], {
    env: driverEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let out = "";
  driver.stdout.on("data", (chunk) => { out += String(chunk); });
  driver.stderr.on("data", (chunk) => { out += String(chunk); });

  // 超时预算：整轮实测 78–124s（含 Electron 启动、画布、浏览器、下载落盘），
  // 原来 120s 的默认值在机器忙一点时就会把驱动杀掉，只剩一句
  // 「界面驱动没有返回结果（exit=-1）」——看起来像功能坏了，其实是预算不够。
  // 给到 5 分钟：真卡死仍然会失败，但不再和正常抖动混淆。
  const budgetMs = Number(process.env.UI_TIMEOUT_MS ?? 300_000);
  const startedAt = Date.now();
  const exitCode = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { driver.kill(); } catch { /* */ }
      console.error(`界面驱动超时（${Math.round((Date.now() - startedAt) / 1000)}s > ${budgetMs / 1000}s），已终止`);
      resolve(-1);
    }, budgetMs);
    driver.on("exit", (code) => { clearTimeout(timer); resolve(code ?? -1); });
  });

  const match = out.match(/DRIVE_RESULT (\{.*\})/);
  if (!match) {
    fail(`界面驱动没有返回结果（exit=${exitCode}）`);
    console.error("驱动输出片段：\n" + out.slice(-1500));
  } else {
    const result = JSON.parse(match[1]);
    console.log("界面驱动结果：", JSON.stringify(result, null, 2));
    if (!result.ok) fail(`Workbench 界面验证未通过（stage=${result.stage}${result.error ? ", error=" + result.error : ""}）`);
    if (result.consoleErrors?.length) fail(`浏览器 console 有 ${result.consoleErrors.length} 条错误`);
  }
  if (exitCode !== 0 && !failures.length) fail(`界面驱动退出码非 0：${exitCode}`);
  if (failures.length && backendOut) {
    console.error("后端输出尾部：\n" + backendOut.slice(-2500));
  }
} catch (error) {
  fail(String(error?.message ?? error));
} finally {
  try { backend?.kill(); } catch { /* */ }
  if (dataDir) {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* */ }
  }
  if (workspaceDir) {
    try { fs.rmSync(workspaceDir, { recursive: true, force: true }); } catch { /* */ }
  }
}

if (failures.length) {
  console.error(`\nWorkbench ${suite} 界面验证失败（${failures.length} 项）`);
  process.exit(1);
}
console.log(`\nWorkbench ${suite} 界面验证通过`);
process.exit(0);
