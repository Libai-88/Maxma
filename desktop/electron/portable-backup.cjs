const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");

const STATE = ".maxma-backup";
const BROWSER = "browser-state.json";
const MAX_BROWSER_BYTES = 96 * 1024 * 1024;
const PROVIDERS = "api/data/providers.yaml";
const CREDENTIAL_KEY = "api/data/credential.key";
const ROOTS = new Map([
  ["api/data/maxma.db", "db"], ["api/data/agent-store.db", "db"], ["api/data/annotations.db", "db"],
  ["api/data/session_map.db", "db"], ["api/data/ui_preferences.json", "file"],
  ["api/data/settings_overrides.json", "file"], ["api/data/panel_configs.json", "file"],
  ["config/onboarding.json", "file"], ["config/personas", "tree"], ["memory", "tree"],
  ["pi/sessions", "tree"], ["uploads", "tree"], ["api/data/cowork", "tree"],
  ["api/data/deck-exports", "tree"],
  [PROVIDERS, "credential"], [CREDENTIAL_KEY, "credential"],
]);

function safeParts(relative) {
  if (typeof relative !== "string" || relative.length > 700) throw new Error("备份路径无效");
  const parts = relative.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\:<>"|?*\u0000-\u001f]|[. ]$/.test(part) ||
    /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) throw new Error("备份路径无效");
  return parts;
}

async function stat(file) {
  try { return await fs.lstat(file); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function checkedPath(root, relative) {
  const parts = safeParts(relative);
  let file = root;
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part);
    const info = await stat(file);
    if (info && (info.isSymbolicLink() || (index < parts.length - 1 && !info.isDirectory()))) {
      throw new Error(`备份路径包含链接或无效目录：${relative}`);
    }
  }
  return file;
}

async function writeJson(file, value) {
  const temp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
  await fs.rename(temp, file);
}

async function readJson(file, maxBytes = 12 * 1024 * 1024) {
  const info = await stat(file);
  if (!info?.isFile() || info.size > maxBytes) throw new Error("备份清单文件无效");
  return JSON.parse(await fs.readFile(file, "utf8"));
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function copyStable(source, destination, initial) {
  await fs.copyFile(source, destination);
  const final = await fs.lstat(source);
  if (!final.isFile() || final.size !== initial.size || final.mtimeMs !== initial.mtimeMs) {
    throw new Error("备份期间文件发生变化，请等任务完成后重试");
  }
}

function tables(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name));
}

function clearLocalAccess(db, names) {
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON");
  for (const name of ["auth_tokens", "remote_devices", "remote_pairing_codes"]) {
    if (names.has(name)) db.exec(`DELETE FROM ${name}`);
  }
}

async function copyDatabase(source, destination, relative) {
  const { DatabaseSync, backup } = require("node:sqlite");
  const db = new DatabaseSync(source, { readOnly: true });
  try { await backup(db, destination); } finally { db.close(); }
  if (relative !== "api/data/maxma.db") return;
  const snapshot = new DatabaseSync(destination);
  try {
    clearLocalAccess(snapshot, tables(snapshot));
    snapshot.exec("VACUUM");
  } finally { snapshot.close(); }
}

async function copyUnit(root, payload, relative, kind, files) {
  const source = await checkedPath(root, relative);
  const info = await stat(source);
  if (!info) return false;
  if (kind === "tree" && info.isDirectory()) {
    await fs.mkdir(path.join(payload, relative), { recursive: true });
    for (const child of await fs.readdir(source)) {
      const childPath = `${relative}/${child}`;
      const childInfo = await stat(await checkedPath(root, childPath));
      if (!childInfo) throw new Error("备份期间目录发生变化，请重试");
      await copyUnit(root, payload, childPath, childInfo.isDirectory() ? "tree" : "file", files);
    }
    return true;
  }
  if (!info.isFile() || kind === "tree") throw new Error(`无法备份此文件：${relative}`);
  const destination = path.join(payload, relative);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  if (kind === "db") await copyDatabase(source, destination, relative);
  else await copyStable(source, destination, info);
  files.push({ path: relative, bytes: (await fs.stat(destination)).size, sha256: await digest(destination) });
  return true;
}

async function createBackup(dataDir, parent, version, includeCredentials, browserState) {
  if (typeof browserState !== "string" || Buffer.byteLength(browserState) > MAX_BROWSER_BYTES) {
    throw new Error("界面数据超过备份大小上限");
  }
  const current = await fs.realpath(dataDir);
  const target = await fs.realpath(parent);
  const relative = path.relative(current, target);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
    throw new Error("请选择 Maxma 数据目录以外的备份位置");
  }
  const date = new Date().toISOString();
  const label = `Maxma-${date.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  const stage = await fs.mkdtemp(path.join(target, ".maxma-backup-"));
  try {
    const payload = path.join(stage, "payload");
    await fs.mkdir(payload, { mode: 0o700 });
    const manifest = { format: 1, version, createdAt: date, dataRoot: current, roots: [], files: [] };
    for (const [name, kind] of ROOTS) {
      if (kind === "credential" && !includeCredentials) continue;
      if (name === CREDENTIAL_KEY && !manifest.roots.includes(PROVIDERS)) continue;
      if (await copyUnit(current, payload, name, kind, manifest.files)) manifest.roots.push(name);
    }
    const browser = path.join(payload, BROWSER);
    await fs.writeFile(browser, browserState, { mode: 0o600, flag: "wx" });
    manifest.files.push({ path: BROWSER, bytes: (await fs.stat(browser)).size, sha256: await digest(browser) });
    await writeJson(path.join(stage, "manifest.json"), manifest);
    const destination = path.join(target, label);
    await fs.rename(stage, destination);
    return { path: destination, files: manifest.files.length };
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

function versionIsNewer(source, target) {
  const numbers = (value) => (/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value) ?? []).slice(1).map(Number);
  const a = numbers(source);
  const b = numbers(target);
  if (a.length !== 3 || b.length !== 3) throw new Error("无法识别备份版本");
  const changed = a.findIndex((value, index) => value !== b[index]);
  return changed >= 0 && a[changed] > b[changed];
}

function validateManifest(manifest, version) {
  if (manifest?.format !== 1 || typeof manifest.version !== "string" || versionIsNewer(manifest.version, version) ||
    typeof manifest.dataRoot !== "string" || !path.isAbsolute(manifest.dataRoot) || !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !Array.isArray(manifest.roots) || !Array.isArray(manifest.files) || manifest.files.length > 50_000 ||
    manifest.roots.some((root) => !ROOTS.has(root)) || new Set(manifest.roots).size !== manifest.roots.length ||
    (manifest.roots.includes(CREDENTIAL_KEY) && !manifest.roots.includes(PROVIDERS))) {
    throw new Error("备份格式无效或需要更新版本的 Maxma");
  }
  const seen = new Set();
  for (const entry of manifest.files) {
    safeParts(entry?.path);
    const key = entry.path.toLowerCase();
    if (seen.has(key) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 ||
      typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
      (entry.path !== BROWSER && !manifest.roots.some((root) => ROOTS.get(root) === "tree" ? entry.path.startsWith(`${root}/`) : entry.path === root))) {
      throw new Error("备份包含未声明或无效的文件");
    }
    seen.add(key);
  }
  if (!seen.has(BROWSER) || manifest.roots.some((root) => ROOTS.get(root) !== "tree" && !seen.has(root))) {
    throw new Error("备份缺少必需文件");
  }
}

function validateBrowserState(browser) {
  const record = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (browser?.format !== 1 || !record(browser.preferences) || !record(browser.stores) ||
    Object.values(browser.preferences).some((value) => typeof value !== "string")) {
    throw new Error("备份界面数据无效");
  }
  for (const [name, inlineKey] of [["projects", false], ["assets", false], ["decks", true], ["library", true], ["templates", true]]) {
    const rows = browser.stores[name];
    if (!Array.isArray(rows) || rows.some((row) => !Array.isArray(row) || row.length !== 2 ||
      typeof row[0] !== "string" || (inlineKey && (!record(row[1]) || row[1].id !== row[0])))) {
      throw new Error("备份界面数据无效");
    }
  }
}

function prepareDatabase(file, relative, sourceRoot, targetRoot) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file);
  try {
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw new Error(`数据库校验失败：${relative}`);
    if (relative !== "api/data/maxma.db") return;
    const names = tables(db);
    clearLocalAccess(db, names);
    if (names.has("cowork_schedules")) db.exec("UPDATE cowork_schedules SET enabled = 0, next_run_at = NULL");
    for (const [table, column] of [["cowork_tasks", "staging_root"], ["cowork_artifacts", "path"], ["cowork_file_backups", "backup_path"]]) {
      if (!names.has(table)) continue;
      const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
      for (const row of db.prepare(`SELECT rowid AS id, ${column} AS value FROM ${table}`).all()) {
        if (typeof row.value !== "string" || !path.isAbsolute(row.value)) continue;
        const suffix = path.relative(sourceRoot, row.value);
        if (suffix && !path.isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${path.sep}`)) {
          update.run(path.join(targetRoot, suffix), row.id);
        }
      }
    }
    db.exec("VACUUM");
  } finally { db.close(); }
}

async function stageRestore(dataDir, backupDir, version) {
  const source = await fs.realpath(backupDir);
  const manifest = await readJson(path.join(source, "manifest.json"));
  validateManifest(manifest, version);
  const payloadSource = await checkedPath(source, "payload");
  if (!(await stat(payloadSource))?.isDirectory()) throw new Error("备份数据目录缺失");
  const area = await checkedPath(dataDir, STATE);
  await fs.mkdir(area, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const stage = path.join(area, id);
  const payload = path.join(stage, "payload");
  await fs.mkdir(payload, { recursive: true, mode: 0o700 });
  try {
    for (const root of manifest.roots) {
      if (ROOTS.get(root) === "tree") await fs.mkdir(path.join(payload, root), { recursive: true });
    }
    for (const entry of manifest.files) {
      const input = await checkedPath(payloadSource, entry.path);
      const info = await stat(input);
      if (!info?.isFile() || info.size !== entry.bytes || (entry.path === BROWSER && info.size > MAX_BROWSER_BYTES)) {
        throw new Error(`备份文件缺失或大小不符：${entry.path}`);
      }
      const output = path.join(payload, entry.path);
      await fs.mkdir(path.dirname(output), { recursive: true });
      await copyStable(input, output, info);
      if (await digest(output) !== entry.sha256) throw new Error(`备份文件校验失败：${entry.path}`);
      if (ROOTS.get(entry.path) === "db") prepareDatabase(output, entry.path, manifest.dataRoot, dataDir);
    }
    validateBrowserState(await readJson(path.join(payload, BROWSER), MAX_BROWSER_BYTES));
    return { id, roots: manifest.roots, version: manifest.version, createdAt: manifest.createdAt,
      files: manifest.files.length, credentials: manifest.roots.some((root) => ROOTS.get(root) === "credential") };
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function applyPendingRestore(dataDir) {
  const area = await checkedPath(dataDir, STATE);
  const marker = path.join(area, "pending.json");
  const browserMarker = path.join(area, "browser-pending.json");
  if (!await stat(marker)) {
    if (!await stat(browserMarker)) return null;
    const { id } = await readJson(browserMarker);
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("界面恢复计划无效");
    const stage = await checkedPath(area, id);
    return { id, browser: await checkedPath(stage, `payload/${BROWSER}`), previous: path.join(stage, "previous") };
  }
  const plan = await readJson(marker);
  if (!/^[a-f0-9-]{36}$/.test(plan.id) || !Array.isArray(plan.roots) || plan.roots.some((root) => !ROOTS.has(root))) {
    throw new Error("恢复计划无效");
  }
  const stage = await checkedPath(area, plan.id);
  const previous = path.join(stage, "previous");
  const payload = path.join(stage, "payload");
  const paths = plan.roots.flatMap((root) => ROOTS.get(root) === "db" ? [`${root}-wal`, `${root}-shm`, root] : [root]);
  const pathState = async (relative) => ({
    local: await checkedPath(dataDir, relative), staged: path.join(payload, relative), saved: path.join(previous, relative),
  });
  async function rollback() {
    for (const relative of [...paths].reverse()) {
      const { local, staged, saved } = await pathState(relative);
      if (await stat(saved)) {
        if (await stat(local)) await fs.rename(local, staged);
        await fs.rename(saved, local);
      } else if (!plan.existing.includes(relative) && await stat(local) && !await stat(staged)) {
        await fs.rename(local, staged);
      }
    }
    if (await stat(browserMarker) && (await readJson(browserMarker)).id === plan.id) await fs.unlink(browserMarker);
    await fs.unlink(marker);
  }
  if (Array.isArray(plan.existing)) {
    await rollback();
    return { error: "上次恢复被中断，已保留恢复前的数据。" };
  }
  plan.existing = [];
  for (const relative of paths) if (await stat((await pathState(relative)).local)) plan.existing.push(relative);
  await writeJson(marker, plan);
  try {
    for (const relative of paths) {
      const { local, staged, saved } = await pathState(relative);
      if (await stat(local)) {
        await fs.mkdir(path.dirname(saved), { recursive: true });
        await fs.rename(local, saved);
      }
      if (await stat(staged)) {
        await fs.mkdir(path.dirname(local), { recursive: true });
        await fs.rename(staged, local);
      }
    }
    await writeJson(browserMarker, { id: plan.id });
    await fs.unlink(marker);
    return { id: plan.id, browser: path.join(payload, BROWSER), previous };
  } catch (error) {
    await rollback();
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

module.exports = { STATE, MAX_BROWSER_BYTES, createBackup, stageRestore, applyPendingRestore, writeJson };
