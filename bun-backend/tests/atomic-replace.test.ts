/**
 * tests/atomic-replace.test.ts — 目录替换的回滚（services/atomic-replace.ts）。
 *
 * 这一层只有一件事值得测：**rename 失败时旧版本还在不在**。
 * 「更新失败」可以接受，「更新失败把扩展弄没了」不可以。
 *
 * 用真实文件系统而不是 mock：回滚的正确性依赖 rename 的真实语义
 * （同卷原子、跨卷报错），mock 掉的正是被测行为。
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";

import { replaceDirectoryAtomically } from "../src/services/atomic-replace";

function tmpRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "maxma-atomic-"));
}

function writeVersion(dir: string, version: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "version.txt"), version);
}

function readVersion(dir: string): string {
  return fs.readFileSync(path.join(dir, "version.txt"), "utf8");
}

describe("replaceDirectoryAtomically", () => {
  test("正常替换：内容换成新的，旧目录不残留", () => {
    const root = tmpRoot();
    try {
      const target = path.join(root, "ext");
      const staging = path.join(root, "ext.update-abc");
      writeVersion(target, "1.0.0");
      writeVersion(staging, "2.0.0");

      replaceDirectoryAtomically(staging, target);

      expect(readVersion(target)).toBe("2.0.0");
      expect(fs.existsSync(staging)).toBe(false);
      const leftovers = fs.readdirSync(root).filter((n) => n.includes(".old-"));
      expect(leftovers).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("rename 新目录失败：旧版本原样保留，新目录被清掉", () => {
    const root = tmpRoot();
    try {
      const target = path.join(root, "ext");
      const staging = path.join(root, "does-not-exist");
      writeVersion(target, "1.0.0");

      expect(() => replaceDirectoryAtomically(staging, target)).toThrow(/已回滚到旧版本/);

      // 核心断言：旧版本还在，且内容没变。
      expect(fs.existsSync(target)).toBe(true);
      expect(readVersion(target)).toBe("1.0.0");
      // 不留备份残骸。
      const leftovers = fs.readdirSync(root).filter((n) => n.includes(".old-"));
      expect(leftovers).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("旧目录不存在：报错且不删新目录以外的任何东西", () => {
    const root = tmpRoot();
    try {
      const target = path.join(root, "missing");
      const staging = path.join(root, "ext.update-abc");
      writeVersion(staging, "2.0.0");

      expect(() => replaceDirectoryAtomically(staging, target)).toThrow(/无法移走旧版本/);
      // 新目录已清掉（它没被采用，留着是垃圾）。
      expect(fs.existsSync(staging)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("备份删不掉时不报错：替换已成功，只留孤儿目录（Windows 真实占用）", () => {
    // 真实触发场景：扩展自带原生模块（.node），加载后 Windows 锁住该目录，
    // rm 报 EACCES。此时替换本身已经成功，不能因此报错——否则用户看到
    // 「更新失败」，而磁盘上其实已经是新版本。
    //
    // 用真实的原生模块制造占用（mock fs 在 Bun 下不可行：fs.rmSync 是只读属性）。
    // 非 Windows 平台不会锁住已加载的 .node，跳过。
    if (process.platform !== "win32") return;

    const nativeSrc = path.join(
      import.meta.dir,
      "..",
      "node_modules",
      "@earendil-works",
      "pi-tui",
      "native",
      "win32",
      "prebuilds",
      "win32-x64",
      "win32-platform.node",
    );
    if (!fs.existsSync(nativeSrc)) return;

    const root = tmpRoot();
    try {
      const target = path.join(root, "ext");
      const staging = path.join(root, "ext.update-abc");
      writeVersion(target, "1.0.0");
      writeVersion(staging, "2.0.0");

      // 把原生模块放进「即将成为备份」的旧目录里，并加载它。
      const locked = path.join(target, "native.node");
      fs.copyFileSync(nativeSrc, locked);
      createRequire(import.meta.url)(locked);

      // 备份目录（含已加载的 .node）删不掉，但替换必须成功且不抛错。
      expect(() => replaceDirectoryAtomically(staging, target)).not.toThrow();
      expect(readVersion(target)).toBe("2.0.0");
      // 备份确实残留了（说明这条路真的走到了「删不掉」分支，不是空过）。
      expect(fs.readdirSync(root).filter((n) => n.includes(".old-")).length).toBeGreaterThan(0);
    } finally {
      // 被加载的原生模块会锁住目录直到进程结束——删不掉是预期，交给系统。
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {
        /* 本次运行创建的临时目录，系统临时目录会回收 */
      }
    }
  });

  test("替换后旧备份目录被删除（不会无限累积）", () => {
    const root = tmpRoot();
    try {
      const target = path.join(root, "ext");
      writeVersion(target, "0.0.0");
      for (let i = 0; i < 3; i++) {
        const staging = path.join(root, `ext.update-${i}`);
        writeVersion(staging, `${i + 1}.0.0`);
        replaceDirectoryAtomically(staging, target);
      }
      expect(readVersion(target)).toBe("3.0.0");
      expect(fs.readdirSync(root).filter((n) => n.includes(".old-"))).toEqual([]);
      expect(fs.readdirSync(root).filter((n) => n.includes(".update-"))).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
