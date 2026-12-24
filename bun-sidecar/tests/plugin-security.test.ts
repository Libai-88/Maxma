import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { closeAgentStoreDbs, openAgentStoreDb } from "../src/store/agent-store";
import { sqliteAll } from "../src/store/sqlite-statements";
import {
  checkPluginDirectoryPermissions,
  checkPosixMode,
  getPluginSecret,
  parseIcaclsOutput,
  setPluginSecret,
} from "../src/plugins/plugin-security";

const ENV_KEYS = ["MAXMA_AGENT_STORE_DB", "MAXMA_DATA_DIR", "MAXMA_PLUGIN_SECRET_KEY"] as const;
const savedEnv = new Map<string, string | undefined>();
const dirs: string[] = [];

function rememberEnv(): void {
  for (const key of ENV_KEYS) if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
}

function removeDir(dir: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt >= 20) return;
      Bun.sleepSync(100);
    }
  }
}

function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function useIsolatedStore(): string {
  rememberEnv();
  const dir = tmpDir("maxma-plugin-secrets-");
  closeAgentStoreDbs();
  process.env.MAXMA_DATA_DIR = dir;
  process.env.MAXMA_AGENT_STORE_DB = path.join(dir, "agent-store.db");
  delete process.env.MAXMA_PLUGIN_SECRET_KEY;
  return dir;
}

afterEach(() => {
  closeAgentStoreDbs();
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("R20 插件目录权限：POSIX 位规则（纯函数，跨平台可测）", () => {
  test("0700/0755/0750 放行；group 或 other 可写一律拒绝", () => {
    expect(checkPosixMode(0o700)).toMatchObject({ ok: true, groupWritable: false, otherWritable: false });
    expect(checkPosixMode(0o755)).toMatchObject({ ok: true });
    expect(checkPosixMode(0o750)).toMatchObject({ ok: true });

    expect(checkPosixMode(0o775)).toMatchObject({ ok: false, groupWritable: true, otherWritable: false });
    expect(checkPosixMode(0o777)).toMatchObject({ ok: false, groupWritable: true, otherWritable: true });
    expect(checkPosixMode(0o757)).toMatchObject({ ok: false, groupWritable: false, otherWritable: true });
    expect(checkPosixMode(0o100775).mode).toBe(0o775);
  });
});

describe("R20 插件目录权限：真实目录", () => {
  test.if(process.platform === "win32")("Windows：私有临时目录放行；显式授予 BUILTIN\\Users 写权限后拒绝", () => {
    const dir = tmpDir("maxma-plugin-acl-");
    const clean = checkPluginDirectoryPermissions(dir);
    expect(clean.detail.platform).toBe("win32");
    expect(clean.detail.mechanism).toBe("icacls");
    expect(clean.issues).toEqual([]);
    expect(clean.ok).toBe(true);
    // 继承自父目录的宽主体可写 ACE 只记录不判违规（插件安装器无法改父目录 ACL）。
    expect(Array.isArray(clean.detail.inheritedWritable)).toBe(true);
    expect(clean.detail.owner).toBeTruthy();

    try {
      execFileSync("icacls", [dir, "/grant", "*S-1-5-32-545:(W)"], { encoding: "utf8", windowsHide: true });
      const dirty = checkPluginDirectoryPermissions(dir);
      expect(dirty.ok).toBe(false);
      const issue = dirty.issues.find((item) => item.code === "PLUGIN_DIR_WRITABLE");
      expect(issue).toBeDefined();
      expect(issue!.message).toContain("Users");
      expect(dirty.detail.verified).toBe(true);
    } finally {
      // 恢复继承 ACL，否则后续 rmSync 可能因句柄/ACL 残留失败。
      try { execFileSync("icacls", [dir, "/reset"], { encoding: "utf8", windowsHide: true }); } catch { /* 清理尽力而为 */ }
    }
    expect(checkPluginDirectoryPermissions(dir).ok).toBe(true);
  });

  test.if(process.platform !== "win32")("POSIX：0700 放行，0777/0775 拒绝", () => {
    const dir = tmpDir("maxma-plugin-mode-");
    fs.chmodSync(dir, 0o700);
    expect(checkPluginDirectoryPermissions(dir).ok).toBe(true);
    fs.chmodSync(dir, 0o777);
    const worldWritable = checkPluginDirectoryPermissions(dir);
    expect(worldWritable.ok).toBe(false);
    expect(worldWritable.issues.map((item) => item.code)).toEqual(["PLUGIN_DIR_WRITABLE"]);
    fs.chmodSync(dir, 0o775);
    expect(checkPluginDirectoryPermissions(dir).ok).toBe(false);
    fs.chmodSync(dir, 0o755);
    expect(checkPluginDirectoryPermissions(dir).ok).toBe(true);
  });

  test("不存在的目录与文件不是可校验的插件目录", () => {
    const dir = tmpDir("maxma-plugin-missing-");
    const file = path.join(dir, "not-a-dir.txt");
    fs.writeFileSync(file, "x", "utf8");
    expect(checkPluginDirectoryPermissions(path.join(dir, "nope")).ok).toBe(false);
    expect(checkPluginDirectoryPermissions(file).ok).toBe(false);
  });

  test("icacls 输出解析：主体含空格、继承标记与拒绝 ACE", () => {
    const dir = "C:\\Users\\demo\\plugins\\ext";
    const output = [
      `${dir} NT AUTHORITY\\SYSTEM:(I)(OI)(CI)(F)`,
      "                        BUILTIN\\Administrators:(I)(F)",
      "                        BUILTIN\\Users:(W)",
      "                        Everyone:(OI)(CI)(DENY)(W)",
      "                        DESKTOP-1\\OtherUser:(I)(M)",
      "",
      "Successfully processed 1 files; Failed processing 0 files",
    ].join("\r\n");
    const entries = parseIcaclsOutput(output, dir);
    expect(entries.map((entry) => entry.principal)).toEqual([
      "NT AUTHORITY\\SYSTEM",
      "BUILTIN\\Administrators",
      "BUILTIN\\Users",
      "Everyone",
      "DESKTOP-1\\OtherUser",
    ]);
    expect(entries[0]!.inherited).toBe(true);
    expect(entries[2]!.inherited).toBe(false);
    expect(entries[2]!.flags).toEqual(["W"]);
    expect(entries[3]!.deny).toBe(true);
  });
});

describe("R20 插件密钥：命名空间隔离与密文落盘", () => {
  test("同键名跨插件互不可见；落盘行与数据库文件都不含明文", () => {
    const dir = useIsolatedStore();
    setPluginSecret("plugin_a", "api_key", "sk-plaintext-secret-value");
    setPluginSecret("plugin_b", "api_key", "sk-other-plugin-value");

    expect(getPluginSecret("plugin_a", "api_key")).toBe("sk-plaintext-secret-value");
    expect(getPluginSecret("plugin_b", "api_key")).toBe("sk-other-plugin-value");
    expect(getPluginSecret("plugin_a", "missing_key")).toBeUndefined();
    expect(getPluginSecret("plugin_c", "api_key")).toBeUndefined();

    // 覆盖写：只影响本插件命名空间。
    setPluginSecret("plugin_a", "api_key", "sk-rotated-secret");
    expect(getPluginSecret("plugin_a", "api_key")).toBe("sk-rotated-secret");
    expect(getPluginSecret("plugin_b", "api_key")).toBe("sk-other-plugin-value");

    const rows = sqliteAll<{ plugin_id: string; key: string; ciphertext: string }>(
      openAgentStoreDb(),
      "SELECT plugin_id, key, ciphertext FROM plugin_secrets",
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.ciphertext.startsWith("v1:")).toBe(true);
      for (const plaintext of ["sk-plaintext-secret-value", "sk-other-plugin-value", "sk-rotated-secret"]) {
        expect(row.ciphertext).not.toContain(plaintext);
      }
    }

    const dbPath = path.join(dir, "agent-store.db");
    for (const candidate of [dbPath, `${dbPath}-wal`]) {
      if (!fs.existsSync(candidate)) continue;
      const bytes = fs.readFileSync(candidate);
      expect(bytes.includes(Buffer.from("sk-plaintext-secret-value", "utf8"))).toBe(false);
      expect(bytes.includes(Buffer.from("sk-rotated-secret", "utf8"))).toBe(false);
    }
  });

  test("插件 id 与键名不合法直接拒绝；只读该插件的行无法解密（AAD 绑定插件 id）", () => {
    useIsolatedStore();
    expect(() => setPluginSecret("Plugin-A", "api_key", "x")).toThrow("插件 id 不合法");
    expect(() => setPluginSecret("plugin_a", "bad key", "x")).toThrow("键名不合法");
    expect(() => getPluginSecret("plugin_a", "bad key")).toThrow("键名不合法");

    setPluginSecret("plugin_a", "api_key", "sk-secret");
    const db = openAgentStoreDb();
    // 把 plugin_a 的密文行搬到 plugin_c 名下：AAD 不匹配，解密必须失败。
    const row = sqliteAll<{ ciphertext: string }>(db, "SELECT ciphertext FROM plugin_secrets WHERE plugin_id = 'plugin_a'")[0]!;
    db.run("INSERT INTO plugin_secrets (plugin_id, key, ciphertext, updated_at) VALUES (?, ?, ?, ?)", ["plugin_c", "api_key", row.ciphertext, Date.now()]);
    expect(getPluginSecret("plugin_c", "api_key")).toBeUndefined();
  });
});
