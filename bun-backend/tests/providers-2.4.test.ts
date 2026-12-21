/**
 * tests/providers-2.4.test.ts — Provider/MCP 凭据批单测（阶段 2.4）。
 *
 * 覆盖：CRUD 契约（409/422/404 形状）、api_key Fernet 加密落盘（Python 交叉
 * 解密）、encrypt-keys 明文迁移幂等、URL 校验（元数据地址黑名单）、
 * opencode-zen 内置注入、balance 凭据缺失 400。
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { authHeaderFor } from "./_helpers/auth";

let dataDir = "";
let prevDataDir: string | undefined;
let prevBundleDir: string | undefined;
let prevDeepSeek: string | undefined;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-prov-"));
  prevDataDir = process.env.MAXMA_DATA_DIR;
  prevBundleDir = process.env.MAXMA_BUNDLE_DIR;
  prevDeepSeek = process.env.DEEPSEEK_API_KEY;
  process.env.MAXMA_DATA_DIR = dataDir;
  process.env.MAXMA_BUNDLE_DIR = dataDir;
  delete process.env.DEEPSEEK_API_KEY;
  fs.mkdirSync(path.join(dataDir, "api", "data"), { recursive: true });
});

afterEach(() => {
  if (prevDataDir === undefined) delete process.env.MAXMA_DATA_DIR;
  else process.env.MAXMA_DATA_DIR = prevDataDir;
  if (prevBundleDir === undefined) delete process.env.MAXMA_BUNDLE_DIR;
  else process.env.MAXMA_BUNDLE_DIR = prevBundleDir;
  if (prevDeepSeek === undefined) delete process.env.DEEPSEEK_API_KEY;
  else process.env.DEEPSEEK_API_KEY = prevDeepSeek;
  // Windows 上 sqlite/文件句柄释放有延迟，清理失败不应把功能测试判红。
  try {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    /* 残留目录交给系统临时目录清理 */
  }
});
/** 读 auth token 生成鉴权头（实现见 tests/_helpers/auth.ts，勿再手搓 sqlite 类型桩）。 */
function authHeader(): Record<string, string> {
  return authHeaderFor(dataDir);
}

async function makeApp() {
  const { createApp } = await import("../src/server");
  return createApp();
}

const jsonH = () => ({ "content-type": "application/json", ...authHeader() });

describe("providers CRUD（阶段 2.4）", () => {
  test("create → list → get → update → delete 全链路", async () => {
    const app = await makeApp();
    const h = jsonH();

    const created = await app.request("/api/providers", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        id: "myprov",
        label: "My Prov",
        base_url: "https://api.example.com/v1",
        api_key: "sk-secret-123",
        models: ["m1", "m2"],
        context_window: 64000,
      }),
    });
    expect(created.status).toBe(200);
    const p = (await created.json()) as Record<string, unknown>;
    expect(p.id).toBe("myprov");
    expect(p.api_key).toBe("");
    expect(p.api_key_configured).toBe(true);
    expect(p.context_window).toBe(64000);

    // 重复 id → 409
    const dup = await app.request("/api/providers", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ id: "myprov", label: "X", base_url: "https://a.com/v1" }),
    });
    expect(dup.status).toBe(409);

    // GET 详情
    const got = await app.request("/api/providers/myprov", { headers: h });
    expect(got.status).toBe(200);
    expect(((await got.json()) as Record<string, unknown>).label).toBe("My Prov");

    // update（仅更新提供字段；api_key 掩码值原样保留——Python 不做 sentinel 回填，契约保持）
    const upd = await app.request("/api/providers/myprov", {
      method: "PUT",
      headers: h,
      body: JSON.stringify({ label: "Renamed", enabled: false }),
    });
    expect(upd.status).toBe(200);
    const u = (await upd.json()) as Record<string, unknown>;
    expect(u.label).toBe("Renamed");
    expect(u.enabled).toBe(false);
    expect(u.api_key).toBe("");
    expect(u.api_key_configured).toBe(true);

    // delete
    const del = await app.request("/api/providers/myprov", { method: "DELETE", headers: h });
    expect(del.status).toBe(200);
    expect((await app.request("/api/providers/myprov", { headers: h })).status).toBe(404);
  }, 20000);

  test("可选字段全部落库：reasoning / supports_vision / max_tokens / temperature / top_p / timeout（THINK-CAP-002）", async () => {
    // 事故形状：POST 只把 context_window 写进条目，max_tokens / temperature /
    // top_p / timeout / extra_headers 校验完就丢——表单能填、保存后读不回来。
    // reasoning 更是从来不存在，于是 kernel 对所有自定义渠道硬编码
    // `reasoning: false`，pi 只报 off 一档，用户选不到思考强度。
    const app = await makeApp();
    const h = jsonH();
    const created = await app.request("/api/providers", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        id: "optprov",
        label: "Opt Prov",
        base_url: "https://api.example.com/v1",
        api_key: "k",
        models: ["m1"],
        context_window: 32000,
        max_tokens: 4096,
        temperature: 0.7,
        top_p: 0.9,
        timeout: 60,
        reasoning: true,
        supports_vision: true,
      }),
    });
    expect(created.status).toBe(200);
    const body = (await created.json()) as Record<string, unknown>;
    expect(body.reasoning).toBe(true);
    expect(body.supports_vision).toBe(true);
    expect(body.max_tokens).toBe(4096);
    expect(body.temperature).toBe(0.7);
    expect(body.top_p).toBe(0.9);
    expect(body.timeout).toBe(60);

    // 回读一致（列表路径不能只在 create 回执里带字段）
    const list = (await (await app.request("/api/providers", { headers: h })).json()) as {
      providers: Array<Record<string, unknown>>;
    };
    const again = list.providers.find((p) => p.id === "optprov");
    expect(again?.reasoning).toBe(true);
    expect(again?.supports_vision).toBe(true);
    expect(again?.max_tokens).toBe(4096);

    // 不声明 reasoning 时不写该字段（缺省 = false，不污染既有 providers.yaml）
    const plain = await app.request("/api/providers", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ id: "plainprov", label: "P", base_url: "https://b.example.com/v1", api_key: "k" }),
    });
    expect(plain.status).toBe(200);
    expect(((await plain.json()) as Record<string, unknown>).reasoning).toBeUndefined();
    expect(((await (await app.request("/api/providers", { headers: h })).json()) as { providers: Array<Record<string, unknown>> }).providers.find((p) => p.id === "plainprov")?.supports_vision).toBeUndefined();
  });

  test("vision_models 按模型覆盖渠道级开关", async () => {
    const app = await makeApp();
    const h = jsonH();
    const created = await app.request("/api/providers", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        id: "mixed-vision",
        label: "Mixed Vision",
        base_url: "https://api.example.com/v1",
        api_key: "k",
        models: ["text-model", "vision-model"],
        supports_vision: false,
        vision_models: ["vision-model"],
      }),
    });
    expect(created.status).toBe(200);
    const body = (await created.json()) as Record<string, unknown>;
    expect(body.vision_models).toEqual(["vision-model"]);

    const updated = await app.request("/api/providers/mixed-vision", {
      method: "PUT",
      headers: h,
      body: JSON.stringify({ vision_models: ["text-model"], supports_vision: false }),
    });
    expect(updated.status).toBe(200);
    const again = (await updated.json()) as Record<string, unknown>;
    expect(again.vision_models).toEqual(["text-model"]);
  }, 20000);

  test("校验：缺字段/空 label/非法 URL → 422 Pydantic 形状", async () => {
    const app = await makeApp();
    const h = jsonH();

    const missing = await app.request("/api/providers", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ label: "X", base_url: "https://a.com/v1" }),
    });
    expect(missing.status).toBe(422);
    const mBody = (await missing.json()) as { detail: Array<{ loc: string[]; type: string }> };
    expect(mBody.detail[0]!.type).toBe("missing");
    expect(mBody.detail[0]!.loc).toEqual(["body", "id"]);

    const emptyLabel = await app.request("/api/providers", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ id: "x", label: "", base_url: "https://a.com/v1" }),
    });
    expect(emptyLabel.status).toBe(422);

    const badUrl = await app.request("/api/providers", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ id: "x", label: "X", base_url: "ftp://a.com/v1" }),
    });
    expect(badUrl.status).toBe(422);
    const bBody = (await badUrl.json()) as { detail: Array<{ msg: string; type: string }> };
    expect(bBody.detail[0]!.msg).toContain("base_url must be an absolute HTTP(S) URL");
    expect(bBody.detail[0]!.type).toBe("value_error");

    // 后续可选字段的校验不能被前面的错误提前返回吞掉。
    for (const invalid of [
      { reasoning: "maybe" },
      { supports_vision: "maybe" },
      { vision_models: "all" },
    ]) {
      const res = await app.request("/api/providers", {
        method: "POST",
        headers: h,
        body: JSON.stringify({ id: "x", label: "X", base_url: "https://a.com/v1", ...invalid }),
      });
      expect(res.status).toBe(422);
    }
  }, 20000);

  test("URL 校验：元数据地址/带凭据/query 拒绝，本地/私网放行", () => {
    const { validateProviderBaseUrl } = require("../src/routes/providers") as {
      validateProviderBaseUrl: (v: unknown) => string;
    };
    expect(validateProviderBaseUrl("http://localhost:11434/v1")).toBe("http://localhost:11434/v1");
    expect(validateProviderBaseUrl("http://192.168.1.10:8000/v1")).toBe("http://192.168.1.10:8000/v1");
    for (const bad of [
      "http://169.254.169.254/latest/meta-data",
      "http://metadata.google.internal/v1",
      "http://2852039166/v1", // 十进制 169.254.169.254
      "http://0.0.0.0/v1",
      "http://224.0.0.1/v1",
      "https://user:pass@a.com/v1",
      "https://a.com/v1?x=1",
      "https://a.com/v1#frag",
      "https://a.com:99999/v1",
      "https://a.com\\evil/v1",
      "",
    ]) {
      expect(() => validateProviderBaseUrl(bad)).toThrow();
    }
  });

  test("api_key 加密落盘 → Python cryptography 可解（真实凭据互认）", async () => {
    const app = await makeApp();
    const res = await app.request("/api/providers", {
      method: "POST",
      headers: jsonH(),
      body: JSON.stringify({ id: "px", label: "P", base_url: "https://a.com/v1", api_key: "sk-python-check-42" }),
    });
    expect(res.status).toBe(200);

    const python = [
      path.resolve(import.meta.dir, "..", "..", ".venv", "Scripts", "python.exe"),
      path.resolve(import.meta.dir, "..", "..", ".venv", "bin", "python"),
    ].find((p) => fs.existsSync(p));
    if (!python) return; // 无 venv 时跳过（credential-2.4.test.ts 已锁定格式互认）

    const { parseCredentialEnvelope } = await import("../src/security/credential-envelope");
    const stored = (await import("../src/routes/providers")).loadProviders().find((entry) => entry.id === "px");
    const env = parseCredentialEnvelope(String(stored?.api_key));
    const script = `from cryptography.fernet import Fernet\nprint(Fernet(open(r"${path.join(dataDir, "api", "data", "credential.key")}", 'rb').read()).decrypt("${env.ciphertext}".encode()).decode())\n`;
    const tmp = path.join(dataDir, "verify.py");
    fs.writeFileSync(tmp, script, "utf8");
    const r = Bun.spawnSync([python, tmp]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString().trim()).toBe("sk-python-check-42");
  }, 20000);

  test("凭据自检：可解密才 api_key_configured，密钥不匹配暴露 decrypt_failed", async () => {
    const { encryptApiKeyIfNeeded, providerCredentialStatus, publicProvider } = await import(
      "../src/routes/providers"
    );
    const { generateFernetKey } = await import("../src/security/credential-envelope");
    const ciphertext = encryptApiKeyIfNeeded("sk-health-check");

    expect(providerCredentialStatus(ciphertext)).toBe("ok");
    const healthy = publicProvider({ id: "healthy", api_key: ciphertext });
    expect(healthy.api_key_configured).toBe(true);
    expect(healthy.api_key_status).toBe("ok");

    // 模拟换机/迁移后 credential.key 与 providers.yaml 密文不匹配。
    fs.writeFileSync(path.join(dataDir, "api", "data", "credential.key"), generateFernetKey(), "utf8");
    expect(providerCredentialStatus(ciphertext)).toBe("decrypt_failed");
    const broken = publicProvider({ id: "broken", api_key: ciphertext });
    expect(broken.api_key_configured).toBe(false);
    expect(broken.api_key_status).toBe("decrypt_failed");
    expect(broken.api_key).toBe("");

    expect(providerCredentialStatus("")).toBe("missing");
    expect(publicProvider({ id: "empty", api_key: "" }).api_key_status).toBe("missing");
  });

  test("encrypt-keys 迁移：明文加密、已加密跳过（幂等）", async () => {
    const { loadProviders, saveProviders, migratePlaintextKeysToEncrypted } = await import(
      "../src/routes/providers"
    );
    saveProviders([
      { id: "a", label: "A", base_url: "https://a.com/v1", api_key: "sk-plain-a" },
      { id: "b", label: "B", base_url: "https://b.com/v1", api_key: "" },
      { id: "c", label: "C", base_url: "https://c.com/v1", api_key: "encv1:already" },
    ]);
    const n = migratePlaintextKeysToEncrypted();
    expect(n).toBe(1);
    const items = loadProviders();
    expect(String(items.find((e) => e.id === "a")!.api_key)).toMatch(/^encv1:/);
    expect(items.find((e) => e.id === "b")!.api_key).toBe("");
    expect(items.find((e) => e.id === "c")!.api_key).toBe("encv1:already");
    // 二次运行幂等
    expect(migratePlaintextKeysToEncrypted()).toBe(0);
  }, 20000);

  test("损坏 providers.yaml → 写入拒绝 503（PROVIDERS-CORRUPT-001）", async () => {
    const app = await makeApp();
    fs.writeFileSync(path.join(dataDir, "api", "data", "providers.yaml"), "\tinvalid: [\nunclosed", "utf8");
    const res = await app.request("/api/providers", {
      method: "POST",
      headers: jsonH(),
      body: JSON.stringify({ id: "x", label: "X", base_url: "https://a.com/v1" }),
    });
    expect(res.status).toBe(503);
  }, 20000);

  test("GET /providers 惰性注入 opencode-zen 内置供应商（列表首位、凭据不下发）", async () => {
    const app = await makeApp();
    const res = await app.request("/api/providers", { headers: jsonH() });
    expect(res.status).toBe(200);
    const { providers } = (await res.json()) as { providers: Array<Record<string, unknown>> };
    expect(providers[0]!.id).toBe("opencode-zen");
    expect(providers[0]!.api_key).toBe("");
    expect(providers[0]!.api_key_configured).toBe(true);
    expect(providers[0]!.builtin).toBe(true);
    expect(Array.isArray(providers[0]!.models)).toBe(true);
    // 幂等：再次 GET 不重复注入
    const res2 = await app.request("/api/providers", { headers: jsonH() });
    const { providers: p2 } = (await res2.json()) as { providers: Array<Record<string, unknown>> };
    expect(p2.filter((e) => e.id === "opencode-zen").length).toBe(1);
  }, 20000);

  test("内置免费供应商不可修改或删除", async () => {
    const app = await makeApp();
    const h = jsonH();
    await app.request("/api/providers", { headers: h });

    const update = await app.request("/api/providers/opencode-zen", {
      method: "PUT",
      headers: h,
      body: JSON.stringify({ enabled: false }),
    });
    expect(update.status).toBe(403);

    const remove = await app.request("/api/providers/opencode-zen", {
      method: "DELETE",
      headers: h,
    });
    expect(remove.status).toBe(403);

    const list = await app.request("/api/providers", { headers: h });
    const { providers } = (await list.json()) as { providers: Array<Record<string, unknown>> };
    expect(providers.some((entry) => entry.id === "opencode-zen" && entry.enabled === true)).toBe(true);
  }, 20000);

  test("渠道重排：完整 ID 校验、priority 持久化与回读顺序一致", async () => {
    const app = await makeApp();
    const h = jsonH();
    await app.request("/api/providers", { headers: h });

    for (const id of ["runway-a", "runway-b"]) {
      const created = await app.request("/api/providers", {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          id,
          label: id,
          base_url: `https://${id}.example.com/v1`,
          api_key: "test-key",
          models: [`${id}-model`],
          priority: 9,
        }),
      });
      expect(created.status).toBe(200);
      expect(((await created.json()) as Record<string, unknown>).priority).toBe(9);
    }

    const before = (await (await app.request("/api/providers", { headers: h })).json()) as {
      providers: Array<Record<string, unknown>>;
    };
    const reversedIds = before.providers.map((entry) => String(entry.id)).reverse();
    const reordered = await app.request("/api/providers/reorder", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ ids: reversedIds }),
    });
    expect(reordered.status).toBe(200);
    const reorderedBody = (await reordered.json()) as { providers: Array<Record<string, unknown>> };
    expect(reorderedBody.providers.map((entry) => entry.id)).toEqual(reversedIds);
    expect(reorderedBody.providers.map((entry) => entry.priority)).toEqual(
      reversedIds.map((_, index) => index),
    );

    const persisted = (await (await app.request("/api/providers", { headers: h })).json()) as {
      providers: Array<Record<string, unknown>>;
    };
    expect(persisted.providers.map((entry) => entry.id)).toEqual(reversedIds);
    expect(persisted.providers.map((entry) => entry.priority)).toEqual(
      reversedIds.map((_, index) => index),
    );

    const duplicate = await app.request("/api/providers/reorder", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ ids: [reversedIds[0], reversedIds[0]] }),
    });
    expect(duplicate.status).toBe(409);

    const missing = await app.request("/api/providers/reorder", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ ids: reversedIds.slice(1) }),
    });
    expect(missing.status).toBe(409);

    const wrongShape = await app.request("/api/providers/reorder", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ ids: [reversedIds[0], 1] }),
    });
    expect(wrongShape.status).toBe(422);
  }, 20000);

});
