// UiaPatterns.cs — 原生模式补全：Grid/Table 前几行紧凑文本与 TextPattern 文档正文摘要（替代截图 OCR）。
// C#5；调用方在主控件遍历中顺带传入已定位的表格节点/文本节点，避免每次快照再做第二遍跨进程 BFS 树扫描。
using System;
using System.Collections.Generic;
using System.Windows.Automation;

public static class UiaPatterns {
  public static string SummarizeTable(AutomationElement gridEl, int budget) {
    if (gridEl == null) return "";
    try {
      object gpObj;
      if (!gridEl.TryGetCurrentPattern(GridPattern.Pattern, out gpObj)) return "";
      var g = (GridPattern)gpObj;
      int rowCount = 0, colCount = 0;
      try { rowCount = g.Current.RowCount; } catch { }
      try { colCount = g.Current.ColumnCount; } catch { }
      if (rowCount <= 0 || colCount <= 0) return "";
      int rows = Math.Min(rowCount, 20), cols = Math.Min(colCount, 5);
      int cap = budget > 0 ? budget : 600;
      var lines = new List<string>();
      lines.Add("表格 rows=" + rowCount + " cols=" + colCount + "（前 " + rows + " 行）：");
      int chars = lines[0].Length;
      for (int r = 0; r < rows; r++) {
        var cells = new List<string>();
        for (int c = 0; c < cols; c++) {
          string name = "";
          try {
            AutomationElement cell = g.GetItem(r, c);
            if (cell != null) name = (cell.Current.Name ?? "").Replace("\r", " ").Replace("\n", " ").Replace("|", "/").Trim();
          } catch { }
          if (name.Length > 28) name = name.Substring(0, 28);
          cells.Add(name);
        }
        string line = (r + 1) + ": " + string.Join(" | ", cells.ToArray());
        if (chars + line.Length + 1 > cap) break;
        lines.Add(line);
        chars += line.Length + 1;
      }
      return string.Join("\n", lines.ToArray());
    } catch { return ""; }
  }

  public static string ReadTextSummary(AutomationElement textEl, int budget) {
    if (textEl == null) return "";
    try {
      object tpObj;
      if (!textEl.TryGetCurrentPattern(TextPattern.Pattern, out tpObj)) return "";
      var tp = (TextPattern)tpObj;
      int cap = Math.Max(64, budget > 0 ? budget : 500);
      string txt = tp.DocumentRange.GetText(cap) ?? "";
      txt = txt.Replace("\r\n", " ").Replace("\r", " ").Replace("\n", " ");
      while (txt.Contains("  ")) txt = txt.Replace("  ", " ");
      txt = txt.Trim();
      if (txt.Length > cap) txt = txt.Substring(0, cap) + "…";
      return txt;
    } catch { return ""; }
  }
}
