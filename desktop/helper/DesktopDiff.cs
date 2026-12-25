// DesktopDiff.cs — 控件树增量快照（UIA 增量 diff 纯逻辑层，C#5 实现）。
// Algorithm adapted/ported from SnapshotDiffEngine.cs in https://github.com/sbroenne/mcp-windows (MIT License).
// Original Copyright (c) 2025 Sbroenne. 以下为按语义重写的 C#5 实现（非原样复制 C#11 record 源码）：
//  - 语义身份取「父路径 + role + name + 同级同名序号」，与易变 RuntimeId 分离；
//  - diff 匹配键 DiffKey 取「父路径 + role + 同级 role 序号」，使名称变化可表示为 ~ 变更而非删+增；
//  - 剪除冗余输出：空变化直接 UNCHANGED，增量行数与总字符数设硬预算防止大列表刷屏。
// MIT License permission notice (Sbroenne):
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
// documentation files (the "Software"), to deal in the Software without restriction, including without limitation
// the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software...
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;

public static class DesktopDiff {
  public sealed class DiffRow {
    public string Id, Name, Role, Value, DiffKey, SemKey;
    public string State; // 控件状态摘要（on/sel/exp/dis/ro/foc，逗号分隔；无状态为空），新增行会带在行尾，让模型第一眼就知道新按钮能不能点
    public double CenterX, CenterY;
    public int No; // 控件编号（0=未编号，行里退回语义 id）
  }

  public sealed class DeltaResult {
    public List<string> Lines = new List<string>();
    public int Added, Removed, Changed;
    public bool WinChanged, Unchanged;
  }

  public static string Sha16(string seed) {
    using (var sha = SHA256.Create()) {
      return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(seed ?? ""))).Replace("-", "").ToLowerInvariant().Substring(0, 16);
    }
  }

  static string Clean(string s, int max) {
    string v = (s ?? "").Replace("\r", " ").Replace("\n", " ").Replace("|", " ").Trim();
    return v.Length > max ? v.Substring(0, max) : v;
  }

  static string ValOf(DiffRow r) {
    string v = r.Value ?? "";
    return v.Length > 40 ? v.Substring(0, 40) : v;
  }

  // 行首引用：有控件编号就用编号（短、和文本表/截图标注同号），没有就退回 16 位语义 id
  static string RefOf(DiffRow r) { return r.No > 0 ? r.No.ToString() : r.Id; }

  public static DeltaResult Compute(List<DiffRow> prev, List<DiffRow> curr, bool winChanged, int maxLinesChars = 1400) {
    var res = new DeltaResult { WinChanged = winChanged };
    var oldList = prev ?? new List<DiffRow>();
    var newList = curr ?? new List<DiffRow>();
    var oldByKey = new Dictionary<string, DiffRow>(StringComparer.Ordinal);
    var usedOld = new HashSet<DiffRow>();
    foreach (var o in oldList) if (!oldByKey.ContainsKey(o.DiffKey)) oldByKey[o.DiffKey] = o;

    var matchedOld = new HashSet<DiffRow>();
    var lines = new List<string>();
    int chars = 0;
    int omitted = 0;
    Func<string, bool> addLine = delegate(string line) {
      if (chars + line.Length + 1 > maxLinesChars) { omitted++; return false; }
      lines.Add(line);
      chars += line.Length + 1;
      return true;
    };

    foreach (var c in newList) {
      DiffRow oldRow = null;
      if (!string.IsNullOrEmpty(c.DiffKey)) oldByKey.TryGetValue(c.DiffKey, out oldRow);
      if (oldRow == null || usedOld.Contains(oldRow)) {
        res.Added++;
        string added = "+ " + RefOf(c) + "|" + c.Role + "|" + Clean(c.Name, 40) + "|" + ((int)System.Math.Round(c.CenterX)) + "," + ((int)System.Math.Round(c.CenterY));
        // 状态摘要与文本表第 5 列同源：新出现的控件若被禁用/已勾选/已选中，行尾直接带上
        if (!string.IsNullOrEmpty(c.State)) added += "|" + c.State;
        addLine(added);
        continue;
      }
      usedOld.Add(oldRow);
      matchedOld.Add(oldRow);
      bool nameChanged = !string.Equals(oldRow.Name, c.Name, StringComparison.Ordinal);
      bool valChanged = !string.Equals(oldRow.Value ?? "", c.Value ?? "", StringComparison.Ordinal);
      if (nameChanged || valChanged) {
        res.Changed++;
        string detail = nameChanged ? (Clean(oldRow.Name, 24) + "->" + Clean(c.Name, 24)) : ("val=" + ValOf(c));
        addLine("~ " + RefOf(c) + "|" + c.Role + "|" + Clean(c.Name, 36) + "|" + detail);
      }
    }

    foreach (var o in oldList) {
      if (matchedOld.Contains(o)) continue;
      // 同名同 DiffKey 已匹配但对象引用不等时（例如 c.DiffKey 为空退化场景）跳过
      if (usedOld.Contains(o)) continue;
      res.Removed++;
      addLine("- " + RefOf(o) + "|" + o.Role + "|" + Clean(o.Name, 40));
    }

    if (omitted > 0) lines.Add("…(另有 " + omitted.ToString() + " 处增量按预算省略，可传 sinceSnapshot=false 取全量)");
    res.Lines = lines;
    res.Unchanged = lines.Count == 0 && !winChanged;
    return res;
  }

  static DiffRow Row(string key, string id, string role, string name, string val) {
    return new DiffRow { DiffKey = key, SemKey = key, Id = id, Role = role, Name = name, Value = val ?? "", CenterX = 10, CenterY = 20 };
  }

  // --self-test-diff：纯 fixture 五类场景 + 语义 id 稳定自检，返回可序列化结果字典
  public static Dictionary<string, object> RunSelfTest() {
    var scenarios = new Dictionary<string, object>();
    bool allOk = true;

    // 1. 新增
    var addR = Compute(new List<DiffRow> { Row("k1", "idA", "button", "保存", "") }, new List<DiffRow> { Row("k1", "idA", "button", "保存", ""), Row("k2", "idB", "button", "取消", "") }, false);
    bool okAdd = addR.Added == 1 && addR.Removed == 0 && addR.Changed == 0 && addR.Lines.Count == 1 && addR.Lines[0].StartsWith("+ ") && addR.Lines[0].Contains("idB") && addR.Lines[0].Contains("取消");
    scenarios["add"] = new Dictionary<string, object> { { "ok", okAdd }, { "lines", addR.Lines } }; allOk &= okAdd;

    // 2. 删除
    var delR = Compute(new List<DiffRow> { Row("k1", "idA", "button", "保存", ""), Row("k2", "idB", "button", "取消", "") }, new List<DiffRow> { Row("k1", "idA", "button", "保存", "") }, false);
    bool okDel = delR.Added == 0 && delR.Removed == 1 && delR.Lines.Count == 1 && delR.Lines[0].StartsWith("- ") && delR.Lines[0].Contains("idB");
    scenarios["remove"] = new Dictionary<string, object> { { "ok", okDel }, { "lines", delR.Lines } }; allOk &= okDel;

    // 3. 名称变更（同 DiffKey、不同 Name 与对应语义 id）
    var renR = Compute(new List<DiffRow> { Row("k1", "idOld", "button", "旧名字", "") }, new List<DiffRow> { Row("k1", "idNew", "button", "新名字", "") }, false);
    bool okRen = renR.Changed == 1 && renR.Added == 0 && renR.Removed == 0 && renR.Lines.Count == 1 && renR.Lines[0].StartsWith("~ ") && renR.Lines[0].Contains("idNew|button|") && renR.Lines[0].Contains("新名字");
    scenarios["rename"] = new Dictionary<string, object> { { "ok", okRen }, { "lines", renR.Lines } }; allOk &= okRen;

    // 4. 值/状态变更（同 DiffKey 与 Name）
    var valR = Compute(new List<DiffRow> { Row("k1", "idE", "edit", "正文", "hello") }, new List<DiffRow> { Row("k1", "idE", "edit", "正文", "hello world") }, false);
    bool okVal = valR.Changed == 1 && valR.Lines.Count == 1 && valR.Lines[0].StartsWith("~ ") && valR.Lines[0].Contains("idE|edit|正文") && valR.Lines[0].Contains("hello world");
    scenarios["value"] = new Dictionary<string, object> { { "ok", okVal }, { "lines", valR.Lines } }; allOk &= okVal;

    // 5. 父级同名移动：DiffKey 改变 → 表示为旧位置 - 与新位置 +（正确反映层级移动）
    var mvR = Compute(new List<DiffRow> { Row("p1/item", "idM1", "listitem", "文件A", "") }, new List<DiffRow> { Row("p2/item", "idM2", "listitem", "文件A", "") }, false);
    bool okMv = mvR.Added == 1 && mvR.Removed == 1 && mvR.Changed == 0;
    scenarios["moveParent"] = new Dictionary<string, object> { { "ok", okMv }, { "lines", mvR.Lines } }; allOk &= okMv;

    // 无变化：Unchanged 且无行
    var sameR = Compute(new List<DiffRow> { Row("k1", "idA", "button", "保存", "") }, new List<DiffRow> { Row("k1", "idA", "button", "保存", "") }, false);
    bool okSame = sameR.Unchanged && sameR.Lines.Count == 0;
    scenarios["unchanged"] = new Dictionary<string, object> { { "ok", okSame } }; allOk &= okSame;

    // 连续 3 次语义 id 稳定（同一 hwnd + 同一语义路径种子）
    string s1 = Sha16("sem:123:" + "r/b:打开#1"), s2 = Sha16("sem:123:" + "r/b:打开#1"), s3 = Sha16("sem:123:" + "r/b:打开#1");
    bool idStable = s1 == s2 && s2 == s3 && s1.Length == 16 && s1 != Sha16("sem:123:r/b:打开#2");
    scenarios["semanticIdStable3x"] = new Dictionary<string, object> { { "ok", idStable } }; allOk &= idStable;

    // 6. 控件编号优先：有编号的行用编号引用（与文本表/截图同号），无编号退回语义 id
    var numA = new DiffRow { DiffKey = "k1", SemKey = "k1", Id = "idA", No = 7, Role = "button", Name = "保存", Value = "" };
    var numB = new DiffRow { DiffKey = "k2", SemKey = "k2", Id = "idB", No = 12, Role = "button", Name = "取消", Value = "", CenterX = 10, CenterY = 20 };
    var numR = Compute(new List<DiffRow> { numA }, new List<DiffRow> { numA, numB }, false);
    bool okNum = numR.Lines.Count == 1 && numR.Lines[0] == "+ 12|button|取消|10,20";
    scenarios["numberedRef"] = new Dictionary<string, object> { { "ok", okNum }, { "lines", numR.Lines } }; allOk &= okNum;

    // 7. 新增行带状态摘要：新出现的勾选框/禁用按钮在增量里也能一眼看出来，状态为空时行格式与旧版完全一致
    var stateRow = new DiffRow { DiffKey = "k3", SemKey = "k3", Id = "idS", No = 15, Role = "checkbox", Name = "自动保存", State = "on", CenterX = 10, CenterY = 20 };
    var stateR = Compute(new List<DiffRow>(), new List<DiffRow> { stateRow }, false);
    bool okState = stateR.Lines.Count == 1 && stateR.Lines[0] == "+ 15|checkbox|自动保存|10,20|on";
    scenarios["stateOnAdded"] = new Dictionary<string, object> { { "ok", okState }, { "lines", stateR.Lines } }; allOk &= okState;

    return new Dictionary<string, object> { { "ok", allOk }, { "scenarios", scenarios } };
  }
}
