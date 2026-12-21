/**
 * 质量规则拦截的单元测试。
 *
 * 这些用例守的是「规则真的会执行」这个承诺：此前 17 条内置规则的 pattern
 * 全是空字符串，全仓库没有一处编译它们，页面写的「命中即拦截」是空的。
 */
import { describe, expect, test } from "bun:test";

import { checkWriteContent, isCheckableFileForTest, type QualityRuleLike } from "../src/kernel/extensions/maxma-rule-guard";

function rule(over: Partial<QualityRuleLike>): QualityRuleLike {
  return {
    id: "r1",
    name: "测试规则",
    description: "测试用",
    language: "typescript",
    severity: "error",
    pattern: "debugger",
    enabled: true,
    ...over,
  };
}

describe("规则拦截：基础匹配", () => {
  test("命中 error 级规则时报出准确行号", () => {
    const content = ["const a = 1;", "debugger;", "const b = 2;"].join("\n");
    const violations = checkWriteContent("a.ts", content, [rule({})]);
    expect(violations).toHaveLength(1);
    expect(violations[0]!.line).toBe(2);
    expect(violations[0]!.ruleId).toBe("r1");
  });

  test("warning 级不阻断（阈值默认 error）", () => {
    const content = "debugger;";
    const violations = checkWriteContent("a.ts", content, [rule({ severity: "warning" })]);
    expect(violations).toHaveLength(0);
  });

  test("阈值可下调，warning 也能被拦", () => {
    const content = "debugger;";
    const violations = checkWriteContent("a.ts", content, [rule({ severity: "warning" })], "warning");
    expect(violations).toHaveLength(1);
  });

  test("停用的规则不参与", () => {
    const content = "debugger;";
    expect(checkWriteContent("a.ts", content, [rule({ enabled: false })])).toHaveLength(0);
  });

  test("空 pattern 的规则跳过（内置规则修好前的历史数据）", () => {
    const content = "debugger;";
    expect(checkWriteContent("a.ts", content, [rule({ pattern: "" })])).toHaveLength(0);
  });

  test("坏正则被跳过而不是抛错", () => {
    const content = "debugger;";
    expect(checkWriteContent("a.ts", content, [rule({ pattern: "([unclosed" })])).toHaveLength(0);
  });
});

describe("规则拦截：语言适用性", () => {
  test("python 规则不作用于 ts 文件", () => {
    const content = "except:";
    expect(checkWriteContent("a.ts", content, [rule({ language: "python", pattern: "except\\s*:" })])).toHaveLength(0);
    expect(checkWriteContent("a.py", content, [rule({ language: "python", pattern: "except\\s*:" })])).toHaveLength(1);
  });

  test("general 规则对所有代码文件生效", () => {
    const content = "var BadName = 1;";
    const r = rule({ language: "general", pattern: "\\bvar\\s+[A-Z]" });
    expect(checkWriteContent("a.ts", content, [r])).toHaveLength(1);
    expect(checkWriteContent("a.py", content, [r])).toHaveLength(1);
  });

  test("typescript 规则同样覆盖 javascript 文件", () => {
    const content = "const x: any = 1;";
    const r = rule({ language: "typescript", pattern: ":\\s*any\\b" });
    expect(checkWriteContent("a.js", content, [r])).toHaveLength(1);
  });

  test("非代码文件不做检查", () => {
    expect(isCheckableFileForTest("readme.md")).toBe(false);
    expect(isCheckableFileForTest("a.png")).toBe(false);
    expect(isCheckableFileForTest("a.ts")).toBe(true);
    expect(isCheckableFileForTest("a.py")).toBe(true);
    expect(checkWriteContent("readme.md", "debugger;", [rule({ language: "general" })])).toHaveLength(0);
  });
});

describe("规则拦截：边界与安全", () => {
  test("空内容不产生违规", () => {
    expect(checkWriteContent("a.ts", "", [rule({})])).toHaveLength(0);
  });

  test("违规数量有上限，不会把整份文件都吐出来", () => {
    const content = Array.from({ length: 500 }, () => "debugger;").join("\n");
    const violations = checkWriteContent("a.ts", content, [rule({})]);
    expect(violations.length).toBeLessThanOrEqual(50);
  });

  test("excerpt 被裁剪，不会把超长行整行返回", () => {
    const long = `debugger;${"x".repeat(5000)}`;
    const violations = checkWriteContent("a.ts", long, [rule({})]);
    expect(violations[0]!.excerpt.length).toBeLessThan(300);
  });

  test("CRLF 换行也能正确定位行号", () => {
    const content = "const a = 1;\r\ndebugger;\r\n";
    const violations = checkWriteContent("a.ts", content, [rule({})]);
    expect(violations[0]!.line).toBe(2);
  });

  test("同一行命中多条规则时逐条报出", () => {
    const content = "debugger; const x: any = 1;";
    const violations = checkWriteContent("a.ts", content, [
      rule({ id: "r1", pattern: "debugger" }),
      rule({ id: "r2", pattern: ":\\s*any\\b" }),
    ]);
    expect(violations).toHaveLength(2);
    expect(violations.map((v) => v.ruleId).sort()).toEqual(["r1", "r2"]);
  });

  test("正则不会被 lastIndex 污染（g 标志跨行复用）", () => {
    const content = ["debugger;", "debugger;"].join("\n");
    const violations = checkWriteContent("a.ts", content, [rule({ pattern: "debugger" })]);
    expect(violations).toHaveLength(2);
  });
});

describe("规则拦截：全文级规则不污染每一行", () => {
  const shellRule: QualityRuleLike = {
    id: "sh-set-flags",
    name: "安全标志",
    description: "脚本开头必须 set -euo pipefail",
    language: "shell",
    severity: "error",
    pattern: "set\\s+-[a-z]*e",
    enabled: true,
  };

  test("合规脚本放行", () => {
    const content = "#!/bin/bash\nset -euo pipefail\necho \"$PATH\"";
    expect(checkWriteContent("a.sh", content, [shellRule])).toHaveLength(0);
  });

  test("缺 set -e 时只报一条，而不是每行一条", () => {
    const content = "#!/bin/bash\necho hi\necho there\necho again";
    const violations = checkWriteContent("a.sh", content, [shellRule]);
    expect(violations).toHaveLength(1);
    expect(violations[0]!.line).toBe(1);
  });

  test("负向断言若被当作逐行规则，会命中每一行（所以内置规则改用正向模式）", () => {
    // 这条用例固化一个设计决定：`(?!set -e)` 这类纯负向断言在逐行语义下
    // 对每一行都成立，会产出「每行一条」的噪音。内置的 sh-set-flags
    // 因此写成正向模式 `set\s+-[a-z]*e` 并进全文级名单。
    const negative: QualityRuleLike = {
      ...shellRule,
      id: "custom-negative",
      pattern: "(?!set\\s+-[a-z]*e)",
    };
    const content = "#!/bin/bash\necho hi";
    const violations = checkWriteContent("a.sh", content, [negative]);
    expect(violations).toHaveLength(2);
  });

  test("全文级规则不干扰同一文件里的逐行规则", () => {
    const lineRule: QualityRuleLike = {
      id: "sh-quote-vars",
      name: "变量引用",
      description: "变量展开必须加引号",
      language: "shell",
      severity: "error",
      pattern: "\\$[A-Za-z_]\\w*(?![\"\\w])",
      enabled: true,
    };
    const content = "#!/bin/bash\necho $PATH";
    const violations = checkWriteContent("a.sh", content, [shellRule, lineRule]);
    // 缺 set -e 一条 + $PATH 未加引号一条
    expect(violations).toHaveLength(2);
    expect(violations.map((v) => v.ruleId).sort()).toEqual(["sh-quote-vars", "sh-set-flags"]);
  });
});
