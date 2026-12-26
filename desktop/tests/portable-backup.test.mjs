import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyPendingRestore, createBackup, stageRestore, STATE, writeJson } from '../electron/portable-backup.cjs';

const browserState = JSON.stringify({
  format: 1,
  preferences: { 'maxma.theme': 'graphite-dark' },
  stores: { projects: [], assets: [], decks: [], library: [], templates: [] },
});

async function fixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'maxma-backup-test-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'output');
  const target = path.join(root, 'target');
  await Promise.all([mkdir(source), mkdir(output), mkdir(target)]);
  try { await run({ source, output, target }); } finally { await rm(root, { recursive: true, force: true }); }
}

async function put(root, relative, contents) {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents);
}

test('便携备份迁移会话和界面数据，默认省去模型凭据并保留恢复前数据', () => fixture(async ({ source, output, target }) => {
  const session = 'pi/sessions/workspace/new.jsonl';
  await put(source, session, '{"type":"session"}\n');
  await put(source, 'api/data/providers.yaml', 'secret-api-key');
  await put(source, 'api/data/credential.key', 'private-key');
  await put(target, 'pi/sessions/workspace/existing.jsonl', 'previous');
  await put(target, 'api/data/providers.yaml', 'destination-provider');
  const backup = await createBackup(source, output, '2.8.32', false, browserState);
  const manifest = JSON.parse(await readFile(path.join(backup.path, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.roots, ['pi/sessions']);
  const preview = await stageRestore(target, backup.path, '2.8.32');
  assert.equal(preview.credentials, false);
  await writeJson(path.join(target, STATE, 'pending.json'), preview);
  const restored = await applyPendingRestore(target);
  assert.equal(await readFile(path.join(target, session), 'utf8'), '{"type":"session"}\n');
  assert.equal(await readFile(path.join(target, 'api/data/providers.yaml'), 'utf8'), 'destination-provider');
  assert.equal(await readFile(path.join(restored.previous, 'pi/sessions/workspace/existing.jsonl'), 'utf8'), 'previous');
  assert.equal(await readFile(restored.browser, 'utf8'), browserState);
  assert.equal((await applyPendingRestore(target)).browser, restored.browser);
  const withCredentials = await createBackup(source, output, '2.8.32', true, browserState);
  assert.equal((await stageRestore(target, withCredentials.path, '2.8.32')).credentials, true);
  assert.equal(await readFile(path.join(withCredentials.path, 'payload/api/data/credential.key'), 'utf8'), 'private-key');
}));

test('备份内容损坏和越界清单均在覆盖数据前拒绝', () => fixture(async ({ source, output, target }) => {
  await put(source, 'memory/notes.md', '原始');
  const backup = await createBackup(source, output, '2.8.32', false, browserState);
  await put(backup.path, 'payload/memory/notes.md', '篡改');
  await assert.rejects(stageRestore(target, backup.path, '2.8.32'), /校验失败/);
  const file = path.join(backup.path, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.files[0].path = 'memory/../settings.json';
  await writeFile(file, JSON.stringify(manifest));
  await assert.rejects(stageRestore(target, backup.path, '2.8.32'), /备份路径无效/);
}));

test('校验拒绝主键失配的浏览器数据', () => fixture(async ({ source, output, target }) => {
  const invalid = JSON.parse(browserState);
  invalid.stores.decks.push(['deck-a', { id: 'deck-b' }]);
  const backup = await createBackup(source, output, '2.8.32', false, JSON.stringify(invalid));
  await assert.rejects(stageRestore(target, backup.path, '2.8.32'), /备份界面数据无效/);
}));

test('恢复中断时回滚已移动的目录', () => fixture(async ({ source, output, target }) => {
  await put(source, 'memory/notes.md', '来自备份');
  const backup = await createBackup(source, output, '2.8.32', false, browserState);
  const preview = await stageRestore(target, backup.path, '2.8.32');
  await put(path.join(target, STATE, preview.id, 'previous'), 'memory/notes.md', '恢复前');
  await writeJson(path.join(target, STATE, 'pending.json'), { ...preview, existing: ['memory'] });
  assert.match((await applyPendingRestore(target)).error, /恢复被中断/);
  assert.equal(await readFile(path.join(target, 'memory', 'notes.md'), 'utf8'), '恢复前');
}));

test('数据库备份包含 WAL 事务，迁移时重定位产物、清除本机令牌并暂停定时任务', {
  skip: Boolean(process.versions.bun),
}, () => fixture(async ({ source, output, target }) => {
  const { DatabaseSync } = await import('node:sqlite');
  const relative = 'api/data/maxma.db';
  const artifact = path.join(source, 'api', 'data', 'cowork', 'task', 'artifact.md');
  await put(source, 'api/data/cowork/task/artifact.md', '任务产物');
  const sourceDb = new DatabaseSync(path.join(source, relative));
  try {
    sourceDb.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE auth_tokens (token TEXT);
      INSERT INTO auth_tokens VALUES ('local-only');
      CREATE TABLE remote_devices (token_hash TEXT);
      INSERT INTO remote_devices VALUES ('device-hash');
      CREATE TABLE cowork_artifacts (path TEXT);
      CREATE TABLE cowork_schedules (enabled INTEGER, next_run_at TEXT);
      INSERT INTO cowork_schedules VALUES (1, '2030-01-01');`);
    sourceDb.prepare('INSERT INTO cowork_artifacts VALUES (?)').run(artifact);
    const backup = await createBackup(source, output, '2.8.32', false, browserState);
    const snapshot = new DatabaseSync(path.join(backup.path, 'payload', relative), { readOnly: true });
    try {
      assert.equal(snapshot.prepare('SELECT count(*) AS n FROM auth_tokens').get().n, 0);
      assert.equal(snapshot.prepare('SELECT count(*) AS n FROM remote_devices').get().n, 0);
    } finally { snapshot.close(); }
    const preview = await stageRestore(target, backup.path, '2.8.32');
    await writeJson(path.join(target, STATE, 'pending.json'), preview);
    await applyPendingRestore(target);
    const restored = new DatabaseSync(path.join(target, relative));
    try {
      assert.equal(restored.prepare('SELECT path FROM cowork_artifacts').get().path, path.join(target, 'api', 'data', 'cowork', 'task', 'artifact.md'));
      assert.equal(restored.prepare('SELECT enabled FROM cowork_schedules').get().enabled, 0);
      assert.equal(restored.prepare('SELECT count(*) AS n FROM auth_tokens').get().n, 0);
    } finally { restored.close(); }
  } finally { sourceDb.close(); }
}));
