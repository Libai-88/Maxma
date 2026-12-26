const fs = require("node:fs/promises");
const path = require("node:path");
const { STATE, MAX_BROWSER_BYTES, createBackup, stageRestore, applyPendingRestore, writeJson } = require("./portable-backup.cjs");

function registerPortableBackup({ app, dialog, ipcMain, dataDir, isTrustedSender, getMainWindow, restart }) {
  let prepared = null;
  let restored = null;
  let busy = false;
  const area = path.join(dataDir, STATE);
  const handle = (name, run) => ipcMain.handle(`maxma:backup:${name}`, async (event, value) => {
    if (!isTrustedSender(event) || event.sender !== getMainWindow()?.webContents) throw new Error("请在 Maxma 主窗口操作备份");
    return run(value);
  });
  const exclusive = (action) => async (value) => {
    if (busy) throw new Error("已有备份操作正在进行");
    busy = true;
    try { return await action(value); } finally { busy = false; }
  };
  const discardPrepared = async () => {
    const old = prepared;
    prepared = null;
    if (old) await fs.rm(path.join(area, old.id), { recursive: true, force: true });
  };
  const pick = async (title) => {
    const result = await dialog.showOpenDialog(getMainWindow(), { title, properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? null : result.filePaths[0];
  };

  handle("export", exclusive(async (options) => {
    const parent = await pick("选择备份保存位置");
    if (!parent) return null;
    return createBackup(dataDir, parent, app.getVersion(), options?.includeCredentials === true, options?.browserState);
  }));
  handle("inspect", exclusive(async () => {
    const source = await pick("选择 Maxma 备份文件夹");
    if (!source) return null;
    await discardPrepared();
    prepared = await stageRestore(dataDir, source, app.getVersion());
    return prepared;
  }));
  handle("discard", exclusive(async (id) => { if (prepared?.id === id) await discardPrepared(); }));
  handle("restore", exclusive(async (options) => {
    if (!prepared || prepared.id !== options?.id) throw new Error("请重新选择并校验备份");
    if (typeof options.previousBrowserState !== "string" || Buffer.byteLength(options.previousBrowserState) > MAX_BROWSER_BYTES) {
      throw new Error("当前界面数据超过备份大小上限");
    }
    const previous = path.join(area, prepared.id, "previous");
    await fs.mkdir(previous, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(previous, "browser-state.json"), options.previousBrowserState, { mode: 0o600 });
    const marker = path.join(area, "pending.json");
    await writeJson(marker, prepared);
    try { await restart(); } catch (error) {
      await fs.unlink(marker);
      throw error;
    }
    prepared = null;
  }));
  handle("restored-browser", async () => restored?.browser
    ? { id: restored.id, state: await fs.readFile(restored.browser, "utf8") }
    : null);
  handle("ack-browser", async (id) => {
    if (!restored?.browser || id !== restored.id) return;
    await fs.unlink(path.join(area, "browser-pending.json"));
    await fs.unlink(restored.browser).catch(() => {});
    restored = null;
  });

  return async function recover() {
    restored = await applyPendingRestore(dataDir);
    return restored;
  };
}

module.exports = { registerPortableBackup };
