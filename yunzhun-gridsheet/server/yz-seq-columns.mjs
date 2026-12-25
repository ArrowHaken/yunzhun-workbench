/* 云准 · 测序与加测 —— 服务端列定义（第二张表）
   与前端 dist/yz-seq-schema.js 同一份口径，顺序必须一致：
   第 i 列就是 SEQ_COLUMN_KEYS[i]，单元格键是 "行:列"。

   ⚠️ 这是独立的一张表，和扩增建库表（server/yz-columns.mjs，46 列）没有顺序关系。
   扩增表那 46 列是既有生产数据的生命线，一个字节都不动。

   2026-12-21 调整：
   - 身份列只留测序编号。上机日期、上机试剂盒类型本来就在主表，这里再放一遍
     等于同一件事看两处，去掉。
   - 加测段由 6 列收窄到 3 列（量 / 下机日期 / 产出）。M 单位、异常说明留在主表。

   表 id 固定为 SEQ_SHEET_ID：用 id 认表，不用名字 —— 名字使用者可以改。 */
export const SEQ_SHEET_ID = "sheet-seq";
export const SEQ_SHEET_NAME = "测序与加测";

export const SEQ_COLUMN_KEYS = [
  "seqno",      // 0  测序编号（身份码，= 文库编号，来自实验台）
  "seqdate",    // 1  测序日期
  "seqop",      // 2  测序操作人
  "seqChk",     // 3  测序复核人
  "seqco",      // 4  送测公司
  "plat",       // 5  测序平台（前序带入）
  "readlen",    // 6  测序读长（前序带入）
  "seqlot",     // 7  测序批号
  "orderG",     // 8  下单数据量（G）（前序带入）
  "orderM",     // 9  下单数据量（M）（前序带入）
  "offabn",     // 10 下机异常说明
  "outG",       // 11 产出数据量（G）
  "outM",       // 12 产出数据量（M）
  "offdate",    // 13 数据下机日期
  "qcReport",   // 14 原备注保留，档案入口按测序编号单独读取
  "addG",       // 15 加测数据量（G）
  "addOffdate", // 16 加测 · 数据下机日期
  "addOutG",    // 17 加测 · 产出数据（G）
];

/** 认行用的列（测序编号）。表头改了之后它排在第 0 列，所以这里用 indexOf 取，
    不写死数字 —— 以后再调列序不用跟着改。 */
export const SEQ_SEQNO_INDEX = SEQ_COLUMN_KEYS.indexOf("seqno");

/** 前序带入：由前面环节同步，本表只读，人不能改。
    2026-12-21：上机日期与试剂盒类型已从本表移走（主表有），
    所以这里只剩 5 个 —— 读的是实验台推过来的值，写回权在扩增表那一侧。 */
export const SEQ_PULL_KEYS = [
  "seqno",
  "plat",
  "readlen",
  "orderG",
  "orderM",
];

/** 表内其它列算出来的列（本表目前没有；留常量给以后加自动列用）。 */
export const SEQ_AUTO_KEYS = [];

/** 只读列 = 前序带入那几列。 */
export const SEQ_READONLY_KEYS = SEQ_PULL_KEYS.slice();

/** 本表负责写回实验台的字段（测序段 + 加测段）。
    前序带入的 plat / readlen / orderG / orderM 在这张表只读，
    输入源仍是扩增表那一侧，避免两张表抢同一个实验台字段。 */
export const SEQ_WRITE_KEYS = SEQ_COLUMN_KEYS.filter(
  (k) => SEQ_PULL_KEYS.indexOf(k) < 0 && k !== "qcReport",
);

/** 旧备注只存在表里，外送档案和原件不经整表保存。 */
export const SEQ_LOCAL_ONLY_KEYS = ["qcReport"];
