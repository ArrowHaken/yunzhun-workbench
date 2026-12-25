/* 云准 · 表格与行数据互转（第二张表：测序与加测）

   和 yz-sheet.mjs 是同一套转换，区别只有一个：
   那边的列来自扩增表 46 列（写死），这边按传进来的列键算，
   因为这张新表有自己的列顺序，两套口径不能混用。

   为什么不在 yz-sheet.mjs 上改成通用函数：
   那个文件被扩增表的同步链路依赖（strong>46 列的 "行:列" 语义），
   动它等于动生产数据的命脉。新开一个文件，两边互不影响。 */

import {
  SEQ_COLUMN_KEYS,
  SEQ_SEQNO_INDEX,
  SEQ_SHEET_ID,
  SEQ_SHEET_NAME,
  SEQ_WRITE_KEYS,
} from "./yz-seq-columns.mjs";

/** 在 payload.sheets 里找测序表：先按 id 认，老数据没有 id 才退回按名字认。 */
export function findSeqSheet(payload) {
  const sheets = (payload && payload.sheets) || [];
  return sheets.find((s) => s && s.id === SEQ_SHEET_ID)
    || sheets.find((s) => s && s.name === SEQ_SHEET_NAME)
    || null;
}

/** 新建一张空的测序表；只在表格里没有它的时候用，绝不覆盖已有内容。 */
export function newSeqSheet() {
  return {
    id: SEQ_SHEET_ID,
    name: SEQ_SHEET_NAME,
    cells: {},
    colWidths: {},
    rowHeights: {},
    rowCount: 200,
    colCount: SEQ_COLUMN_KEYS.length,
    selection: { r: 0, c: 0, ar: 0, ac: 0 },
    view: { top: 0, left: 0 },
  };
}

/** 工作表 -> 扁平行（按 SEQ_COLUMN_KEYS 的列号）。空行跳过。 */
export function seqSheetToRows(sheet) {
  const cells = (sheet && sheet.cells) || {};
  const byRow = new Map();
  for (const [key, cell] of Object.entries(cells)) {
    const [r, c] = key.split(":").map(Number);
    if (!Number.isInteger(r) || !Number.isInteger(c)) continue;
    const v = cell && cell.v;
    if (v === undefined || v === null || v === "") continue;
    if (!byRow.has(r)) byRow.set(r, {});
    if (c < SEQ_COLUMN_KEYS.length) byRow.get(r)[SEQ_COLUMN_KEYS[c]] = String(v);
  }
  const rowNumbers = [...byRow.keys()].sort((a, b) => a - b);
  const rows = rowNumbers.map((r) => {
    const row = {};
    for (const k of SEQ_COLUMN_KEYS) row[k] = "";
    Object.assign(row, byRow.get(r));
    return row;
  });
  return { rows, rowNumbers };
}

/** 扁平行 -> 单元格；只写非空值，样式按 key 沿用旧格子。 */
export function seqRowsToCells(rows, { styles = {}, startRow = 0 } = {}) {
  const cells = {};
  rows.forEach((row, i) => {
    const r = startRow + i;
    SEQ_COLUMN_KEYS.forEach((k, c) => {
      const v = row[k];
      if (v === undefined || v === null || v === "") return;
      const key = `${r}:${c}`;
      cells[key] = styles[key] ? { v: String(v), s: styles[key] } : { v: String(v) };
    });
  });
  return cells;
}

export function seqRowSeqno(row) {
  return String((row && row[SEQ_COLUMN_KEYS[SEQ_SEQNO_INDEX]]) || "").trim();
}

/** 只有这几列真正写回实验台；qcReport 只存在表里，前序带入的不写。 */
export const SEQ_PUSHABLE = SEQ_WRITE_KEYS;

/**
 * 把测序表的值盖到扩增表的行上，作为同步的输入。
 *
 * 规则：测序表这一格有值就以它为准；空着就保留扩增表里的旧值。
 * 这样做的原因：
 * - 测序表是新的，第一次同步前里面没有历史数据，若「空就盖空」，
 *   扩增表第 27-45 列里已有的 46 个文库测序数据会当场被抹掉；
 * - 空着不盖，扩增表里的旧值仍会进入合并结果，再被写进测序表，
 *   等于第一次同步就自动完成迁移，一条数据都不丢。
 *
 * 返回新的行数组，不修改入参。
 */
export function overlaySeqRows(baseRows, seqRows) {
  const bySeqno = new Map();
  for (const r of seqRows) {
    const no = seqRowSeqno(r);
    if (no) bySeqno.set(no, r);
  }
  return baseRows.map((row) => {
    const no = String(row.seqno || "").trim();
    const seq = no ? bySeqno.get(no) : null;
    if (!seq) return row;
    const merged = { ...row };
    for (const k of SEQ_COLUMN_KEYS) {
      if (k === "seqno") continue;
      const v = seq[k];
      if (v !== undefined && v !== null && String(v).trim() !== "") merged[k] = v;
    }
    return merged;
  });
}
