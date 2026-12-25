/* 云准 · 扩增建库送测 —— 表格与行数据互转

   表里存的是稀疏单元格 {"行:列": {v}}，同步引擎要的是每行一个对象。
   这里只做格式转换，不碰业务规则：字段归属、冲突判断都在 yz-sync.mjs。

   两种数据同源：
   - 扁平 rows：同步引擎的输入输出，键是字段名
   - 工作表 cells：页面看到的样子

   转换时保留 src / libId / sid 这类内部标记，放在单元格之外的行元数据里，
   不然同步完再转回去就分不清哪行来自实验台。 */

import { COLUMN_KEYS, SEQNO_INDEX } from "./yz-columns.mjs";

/** 行元数据在 payload 里的存放位置：{ 行号: { src, libId, sid } } */
export const META_KEY = "yzRowMeta";

/** 工作表 -> 扁平行。空行跳过，但行号映射要留住。 */
export function sheetToRows(sheet) {
  const cells = (sheet && sheet.cells) || {};
  const byRow = new Map();
  for (const [key, cell] of Object.entries(cells)) {
    const [r, c] = key.split(":").map(Number);
    if (!Number.isInteger(r) || !Number.isInteger(c)) continue;
    const v = cell && cell.v;
    if (v === undefined || v === null || v === "") continue;
    if (!byRow.has(r)) byRow.set(r, {});
    if (c < COLUMN_KEYS.length) byRow.get(r)[COLUMN_KEYS[c]] = String(v);
  }

  const rowNumbers = [...byRow.keys()].sort((a, b) => a - b);
  const rows = rowNumbers.map((r) => {
    const row = {};
    for (const k of COLUMN_KEYS) row[k] = "";
    Object.assign(row, byRow.get(r));
    return row;
  });
  return { rows, rowNumbers };
}

/** 扁平行 -> 单元格。只写非空值，不覆盖样式。 */
export function rowsToCells(rows, { styles = {}, startRow = 0 } = {}) {
  const cells = {};
  rows.forEach((row, i) => {
    const r = startRow + i;
    COLUMN_KEYS.forEach((k, c) => {
      const v = row[k];
      if (v === undefined || v === null || v === "") return;
      const key = `${r}:${c}`;
      const style = styles[key];
      cells[key] = style ? { v: String(v), s: style } : { v: String(v) };
    });
  });
  return cells;
}

/** 表里有几行数据（按测序编号判断有没有内容）。 */
export function countRows(rows) {
  return rows.filter((r) => String(r.seqno || "").trim() !== "").length;
}

/** 测序编号是两张表的对接口，没有它这行就同步不了。 */
export function rowSeqno(row) {
  return String((row && row[COLUMN_KEYS[SEQNO_INDEX]]) || "").trim();
}

/** 给前端看的一行摘要，用于冲突提示。 */
export function briefRow(row) {
  return {
    seqno: rowSeqno(row),
  };
}
