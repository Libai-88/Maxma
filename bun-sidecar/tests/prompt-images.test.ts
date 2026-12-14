import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { loadPromptImages } from "../src/kernel/prompt-images";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "maxma-images-"));
  const uploads = path.join(root, "uploads");
  fs.mkdirSync(uploads, { recursive: true });
  return { root, uploads };
}

describe("kernel: loadPromptImages", () => {
  test("上传目录内的 png 转成 pi ImageContent", () => {
    const { root, uploads } = fixture();
    const file = path.join(uploads, "a.png");
    fs.writeFileSync(file, Buffer.from("89504e470d0a1a0a", "hex"));
    const result = loadPromptImages([`local:${file}`], root, uploads);
    expect(result.errors).toEqual([]);
    expect(result.images).toHaveLength(1);
    expect(result.images[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(result.images[0]!.data.length).toBeGreaterThan(0);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("上传目录外的文件被拒绝（防任意路径读盘）", () => {
    const { root, uploads } = fixture();
    const outside = path.join(root, "secret.png");
    fs.writeFileSync(outside, Buffer.from("secret"));
    const result = loadPromptImages([outside], root, uploads);
    expect(result.images).toHaveLength(0);
    expect(result.errors[0]).toContain("不在上传目录内");
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("不支持的格式与不存在文件都给出明确错误", () => {
    const { root, uploads } = fixture();
    const svg = path.join(uploads, "a.svg");
    fs.writeFileSync(svg, "<svg/>");
    const result = loadPromptImages([svg, path.join(uploads, "missing.png")], root, uploads);
    expect(result.images).toHaveLength(0);
    expect(result.errors.some((e) => e.includes("不支持的图片格式"))).toBe(true);
    expect(result.errors.some((e) => e.includes("不存在或不可读"))).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
