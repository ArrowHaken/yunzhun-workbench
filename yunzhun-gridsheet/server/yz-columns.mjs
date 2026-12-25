/* 云准 · 扩增建库送测 —— 服务端列定义
   与前端 dist/yz-schema.js 同一份口径，顺序必须一致：
   第 i 列就是 COLUMN_KEYS[i]，单元格键是 "行:列"。
   改字段或改顺序时两处一起改，并迁移已有数据，否则同步会串列。 */

export const COLUMN_KEYS = [
  "seqno",   // 测序编号（= 文库编号，实验台分配，只读）
  "ampdate", // 回收扩增日期
  "ampop",   // 回收扩增操作人
  "ampChk",  // 扩增复核人
  "demul",   // 破乳方式
  "cdnap",   // cDNA纯化方式
  "purlot",  // 纯化试剂批号
  "ampcyc",  // 循环数（扩增）
  "cdna",    // cDNA浓度
  "cdnv",    // 扩增产物体积
  "cdnat",   // cDNA总量（自动）
  "libdate", // 建库日期
  "libop",   // 建库操作人
  "libChk",  // 建库复核人
  "libp",    // 文库纯化方式
  "libc",    // 文库浓度
  "libv",    // 文库产物体积
  "libtotal",// 文库总量（自动）
  "idxkind", // index种类
  "idx",     // index编号
  "idxp",    // Index板批号
  "libcyc",  // 循环数（建库）
  "redo",    // 建库失败重做原因
  "seqdate", // 测序日期
  "seqop",   // 测序操作人
  "seqChk",  // 测序复核人
  "seqco",   // 送测公司
  "plat",    // 测序平台
  "readlen", // 测序读长
  "seqlot",  // 测序批号
  "orderG",  // 下单数据量（G）
  "orderM",  // 下单数据量（M）
  "offdate", // 数据下机日期
  "offabn",  // 下机异常
  "outG",    // 产出数据量（G）
  "outM",    // 产出数据量（M）
  "addG",    // 加测数据量（G）
  "addM",    // 加测数据量（M）
  "addOffdate",// 加测 · 数据下机日期
  "addOffabn",// 加测 · 下机异常
  "addOutG", // 加测 · 产出数据（G）
  "addOutM", // 加测 · 产出数据（M）
];

export const SEQNO_INDEX = COLUMN_KEYS.indexOf("seqno");

/** 由表内其他列算出来的列，同步时不读不写，由页面自己算。 */
export const AUTO_KEYS = ["cdnat", "libtotal"];

/** 实验台是源头、表里只读的列：人不能改，只能跟着同步走。 */
export const READONLY_KEYS = ["seqno", "execNo"];