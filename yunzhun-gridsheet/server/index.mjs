import { randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { authorize as defaultAuthorize } from "./auth.mjs";
import * as store from "./documents.mjs";
import { COLUMN_KEYS, SEQNO_INDEX } from "./yz-columns.mjs";
import { syncOnce } from "./yz-sync.mjs";
import { reconcile,checkResult,rowPositions } from './shared-fields.mjs';
import { editorLayout,storageLayout } from './sheet-layout.mjs';
import { sheetToRows, rowSeqno } from "./yz-sheet.mjs";
import {
  findSeqSheet,
  newSeqSheet,
  seqRowSeqno,
  seqSheetToRows,
} from "./yz-seq-sheet.mjs";
import { SEQ_COLUMN_KEYS, SEQ_SHEET_ID, SEQ_SHEET_NAME } from "./yz-seq-columns.mjs";

/** 实验记录台地址；设为空字符串表示不接同步。 */
const OA_URL = process.env.OA_URL === undefined ? "http://127.0.0.1:8812" : process.env.OA_URL;
/** 送测表那张文档的标题，同步只认它。 */
const SYNC_DOC_TITLE = "扩增建库送测";

/** 仓库根目录：server/ 的上一级。 */
const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** 默认服务 dist；SERVE_DIR 相对仓库根目录解析。 */
export const defaultServeRoot = resolve(repoRoot, process.env.SERVE_DIR || "dist");

const DEFAULT_TITLE = "未命名表格";
const DEFAULT_MAX_BODY = 8 * 1024 * 1024;
const PREVIEW_LIMIT = 200;
const TITLE_LIMIT = 80;
/** 只接受安全字符，避免路径里出现分隔符或点号。 */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};

/** 请求体上限；GRIDSHEET_MAX_BODY 只给测试用，默认 8MB。 */
function maxBody() {
  const configured = Number(process.env.GRIDSHEET_MAX_BODY);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_MAX_BODY;
}

/** 请求体超限；单独的类型便于和读取失败区分。 */
class BodyLimitError extends Error {}

const BAD_BODY = Symbol("badBody");

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** 标题统一 trim，长度 1-80；非法返回 null。 */
function normalizeTitle(value) {
  if (typeof value !== "string") return null;
  const title = value.trim();
  return title.length > 0 && title.length <= TITLE_LIMIT ? title : null;
}

/** 新建文档时的最小空工作簿，结构对齐 src/core/types.ts 的 Workbook。 */
export function createEmptyWorkbook(title) {
  return {
    title,
    activeSheetId: "sheet-1",
    sheets: [
      {
        id: "sheet-1",
        name: "工作表",
        cells: {},
        colWidths: {},
        rowHeights: {},
        rowCount: 100,
        colCount: 26,
        selection: { r: 0, c: 0, ar: 0, ac: 0 },
        view: { top: 0, left: 0 },
      },
    ],
  };
}

/**
 * 创建 HTTP 服务。
 * options.serveRoot 覆盖静态目录，options.authorize 覆盖鉴权占位（测试用）。
 */
export function createServer(options = {}) {
  const serveRoot = options.serveRoot ? resolve(options.serveRoot) : defaultServeRoot;
  const authorize = options.authorize || defaultAuthorize;

  return createHttpServer((request, response) => {
    handleRequest(request, response, { serveRoot, authorize }).catch((error) => {
      console.error("请求处理失败：", error);
      if (response.headersSent) {
        response.destroy();
        return;
      }
      sendError(response, 500, "internal", "服务器内部错误");
    });
  });
}

async function handleRequest(request, response, context) {
  let pathname;
  try {
    pathname = decodeURIComponent(
      new URL(request.url, `http://${request.headers.host || "localhost"}`).pathname,
    );
  } catch {
    response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("Bad request");
    return;
  }

  // 挂在网关子路径下时浏览器带应用前缀，直连本地端口时不带，这里统一剥掉。
  const basePath = process.env.GRIDSHEET_BASE_PATH || "";
  if (basePath && (pathname === basePath || pathname.startsWith(`${basePath}/`))) {
    pathname = pathname.slice(basePath.length) || "/";
  }

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    await handleApi(request, response, pathname, context);
    return;
  }
  serveStatic(request, response, pathname, context.serveRoot);
}

/* ---------------------------------- API ---------------------------------- */

async function handleApi(request, response, pathname, context) {
  // 每个 /api 请求都先过鉴权占位，接入 token 时只改 server/auth.mjs。
  const auth = await context.authorize(request);
  if (!auth || !auth.ok) {
    sendError(response, 401, "unauthorized", auth?.message || "未授权");
    return;
  }

  const [, resource, ...rest] = pathname.split("/").filter(Boolean);

  if (resource === "documents") {
    if (rest.length === 0) {
      if (request.method === "GET") {
        sendJson(response, 200, { documents: store.listDocuments() });
        return;
      }
      if (request.method === "POST") {
        await createDocumentHandler(request, response, { requireWorkbook: false });
        return;
      }
      return sendError(response, 405, "method_not_allowed", "不支持的请求方法", {
        Allow: "GET, POST",
      });
    }

    if (rest.length === 1) {
      const id = rest[0];
      if (!ID_PATTERN.test(id)) {
        sendError(response, 404, "not_found", "文档不存在");
        return;
      }
      if (request.method === "GET") {
        const document = store.getDocument(id);
        if (!document) {
          sendError(response, 404, "not_found", "文档不存在");
          return;
        }
        sendJson(response, 200, { document });
        return;
      }
      if (request.method === "PATCH") {
        await renameDocumentHandler(request, response, id);
        return;
      }
      if (request.method === "DELETE") {
        if (syncing===id) return sendError(response,409,'conflict','正在同步，请稍后重试');
        if (!store.deleteDocument(id)) {
          sendError(response, 404, "not_found", "文档不存在");
          return;
        }
        response.writeHead(204).end();
        return;
      }
      return sendError(response, 405, "method_not_allowed", "不支持的请求方法", {
        Allow: "GET, PATCH, DELETE",
      });
    }

    if (rest.length === 2 && rest[1] === "workbook") {
      const id = rest[0];
      if (!ID_PATTERN.test(id)) {
        sendError(response, 404, "not_found", "文档不存在");
        return;
      }
      if (request.method === "GET") {
        const workbook = store.getWorkbook(id);
        if (!workbook) {
          sendError(response, 404, "not_found", "文档不存在");
          return;
        }
        if (store.getDocument(id)?.title===SYNC_DOC_TITLE) {
          try {
            return sendJson(response, 200, {...workbook,payload:editorLayout(workbook.payload)});
          } catch (error) {
            return sendError(response,409,'conflict',error.message);
          }
        }
        sendJson(response, 200, workbook);
        return;
      }
      if (request.method === "PUT") {
        await saveWorkbookHandler(request, response, id);
        return;
      }
      return sendError(response, 405, "method_not_allowed", "不支持的请求方法", {
        Allow: "GET, PUT",
      });
    }
  }

  if (resource === "import") {
    if (rest.length === 0 && request.method === "POST") {
      await createDocumentHandler(request, response, { requireWorkbook: true });
      return;
    }
    if (rest.length === 0) {
      return sendError(response, 405, "method_not_allowed", "不支持的请求方法", { Allow: "POST" });
    }
  }

  /* 同步：读实验记录台 → 三路合并 → 写回实验台 → 落回表格 */
  if (resource === "sync") {
    if (rest.length === 1 && rest[0] === "status" && request.method === "GET") {
      sendJson(response, 200, await syncStatus());
      return;
    }
    if (rest.length === 0 && request.method === "POST") {
      if (syncing) return sendError(response,409,'conflict','正在同步，请稍后重试');
      try { await syncHandler(request, response); } finally {
        if (syncOwner===request) { syncing=null; syncOwner=null; }
      }
      return;
    }
    return sendError(response, 405, "method_not_allowed", "不支持的请求方法", {
      Allow: rest.length ? "GET" : "POST",
    });
  }

  sendError(response, 404, "not_found", "接口不存在");
}

/** POST /api/documents 与 POST /api/import 共用：新建一篇文档。 */
async function createDocumentHandler(request, response, { requireWorkbook }) {
  const body = await readJsonBody(request, response, { optional: !requireWorkbook });
  if (body === BAD_BODY) return;
  if (!isPlainObject(body)) {
    sendError(response, 400, "bad_request", "请求体必须是 JSON 对象");
    return;
  }

  const title = body.title === undefined ? DEFAULT_TITLE : normalizeTitle(body.title);
  if (!title) {
    sendError(response, 400, "bad_request", `标题必须是 1-${TITLE_LIMIT} 个字符`);
    return;
  }

  if (requireWorkbook && body.workbook === undefined) {
    sendError(response, 400, "bad_request", "缺少 workbook");
    return;
  }
  const workbook = body.workbook === undefined ? createEmptyWorkbook(title) : body.workbook;
  if (!isPlainObject(workbook)) {
    sendError(response, 400, "bad_request", "workbook 必须是 JSON 对象");
    return;
  }

  const payloadJson = JSON.stringify(workbook);
  if (Buffer.byteLength(payloadJson) > maxBody()) {
    sendError(response, 413, "payload_too_large", `workbook 序列化后不能超过 ${maxBody()} 字节`);
    return;
  }

  const document = store.createDocument({ id: randomUUID(), title, payloadJson });
  sendJson(response, 201, {
    document,
    workbook: { payload: workbook, revision: document.revision },
  });
}

/** PATCH /api/documents/:id */
async function renameDocumentHandler(request, response, id) {
  const body = await readJsonBody(request, response);
  if (body === BAD_BODY) return;
  if (!isPlainObject(body)) {
    sendError(response, 400, "bad_request", "请求体必须是 JSON 对象");
    return;
  }
  const title = normalizeTitle(body.title);
  if (!title) {
    sendError(response, 400, "bad_request", `标题必须是 1-${TITLE_LIMIT} 个字符`);
    return;
  }
  if (syncing===id) return sendError(response,409,'conflict','正在同步，请稍后重试');
  const document = store.renameDocument(id, title);
  if (!document) {
    sendError(response, 404, "not_found", "文档不存在");
    return;
  }
  sendJson(response, 200, { document });
}

/** PUT /api/documents/:id/workbook */
async function saveWorkbookHandler(request, response, id) {
  const body = await readJsonBody(request, response);
  if (body === BAD_BODY) return;
  if (!isPlainObject(body)) {
    sendError(response, 400, "bad_request", "请求体必须是 JSON 对象");
    return;
  }
  if (!Number.isInteger(body.baseRevision)) {
    sendError(response, 400, "bad_request", "baseRevision 必须是整数");
    return;
  }
  if (!isPlainObject(body.payload)) {
    sendError(response, 400, "bad_request", "payload 必须是 JSON 对象");
    return;
  }

  if (syncing===id) return sendError(response,409,'conflict','正在同步，请保留修改后重试');
  delete body.payload.sharedPending;
  if (store.getDocument(id)?.title===SYNC_DOC_TITLE) {
    const old=store.getWorkbook(id);
    if (!old || old.revision!==body.baseRevision) return sendError(response,409,'conflict','版本已变化，请先核对已保存的记录');
    try {
      body.payload=storageLayout(old.payload,body.payload);
    } catch (error) {
      return sendError(response,409,'conflict',error.message);
    }
    const previous=sharedPair(old.payload),current=sharedPair(body.payload);
    if (previous) {
      if (!current) return sendError(response,409,'conflict','缺少关联工作表，未覆盖原表');
      const result=reconcile(current,{previous});
      if (result.counts.removed || result.counts.duplicates || result.counts.missing || result.counts.conflicts) {
        return sendError(response,409,'conflict','编号缺失、重复或共用字段存在冲突，请核对两张表');
      }
      body.payload.sharedPending=result.pending;
    }
  }
  const payloadJson = JSON.stringify(body.payload);
  if (Buffer.byteLength(payloadJson) > maxBody()) {
    sendError(response, 413, "payload_too_large", `payload 序列化后不能超过 ${maxBody()} 字节`);
    return;
  }

  let title = null;
  if (body.title !== undefined) {
    title = normalizeTitle(body.title);
    if (!title) {
      sendError(response, 400, "bad_request", `标题必须是 1-${TITLE_LIMIT} 个字符`);
      return;
    }
  }

  let preview = null;
  if (body.preview !== undefined) {
    if (typeof body.preview !== "string") {
      sendError(response, 400, "bad_request", "preview 必须是字符串");
      return;
    }
    preview = body.preview.slice(0, PREVIEW_LIMIT);
  }

  const result = store.saveWorkbook({ id, payloadJson, baseRevision: body.baseRevision, preview, title });
  if (!result.ok) {
    if (result.reason === "not_found") {
      sendError(response, 404, "not_found", "文档不存在");
      return;
    }
    sendJson(response, 409, {
      error: {
        code: "conflict",
        message: "文档已被其他会话修改，请重新打开后再保存",
        currentRevision: result.currentRevision,
        currentUpdatedAt: result.currentUpdatedAt,
      },
    });
    return;
  }

  sendJson(response, 200, { revision: result.revision, updatedAt: result.updatedAt });
}

/* -------------------------------- 同步 -------------------------------- */

/** 同步状态存在表格之外的小文件里。
    表格每次保存都会整份覆盖 payload，同步状态放里面会被页面冲掉。 */
const SYNC_STATE_FILE =
  process.env.YZ_SYNC_STATE || join(repoRoot, "data", "yz-sync.json");

function readSyncStore() {
  try {
    return JSON.parse(readFileSync(SYNC_STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

function readSyncState(docId) {
  return readSyncStore()[docId] || {};
}

function writeSyncState(docId, value) {
  const all = readSyncStore();
  all[docId] = value;
  mkdirSync(dirname(SYNC_STATE_FILE), { recursive: true });
  writeFileSync(SYNC_STATE_FILE, JSON.stringify(all, null, 2), "utf8");
}

/** 两表可独立排序。仅更新共用列，保留第二张表独有的单元格。 */
function seqCellsFromRows(rows, seqSheet) {
  const targetRow = rowPositions(seqSheetToRows(seqSheet),rows,'seqno');
  const cells = {...seqSheet.cells};
  rows.forEach((row, i) => {
    if (!seqRowSeqno(row)) return;
    const r = targetRow[i];
    SEQ_COLUMN_KEYS.forEach((field, c) => {
      if (!COLUMN_KEYS.includes(field)) return;
      const v = row[field];
      const key = `${r}:${c}`;
      if (v === undefined) return;
      if (v === null || v === '') delete cells[key];
      else cells[key] = {...cells[key],v:String(v)};
    });
  });
  return cells;
}

/** 组出要落库的 payload：主表照旧，测序表存在就替换、不存在就追加到最后。 */
function withSeqSheet(payload, sheet, cells, rows) {
  const sheets = (payload && payload.sheets) || [];
  const mainSheet = { ...sheet, cells };
  const found = findSeqSheet(payload);
  const base = found || newSeqSheet();
  const seqSheet = {
    ...base,
    id: SEQ_SHEET_ID,
    name: base.name || SEQ_SHEET_NAME,
    cells: seqCellsFromRows(rows, base),
    colCount: Math.max(Number(base.colCount) || 0, SEQ_COLUMN_KEYS.length),
    rowCount: Math.max(Number(base.rowCount) || 0, 200),
  };
  /* 只认 id；按名字兜底找到的旧表统一改名为标准 id。
     sheets[0] 永远是扩增表，不参与替换。 */
  const idx = sheets.findIndex(
    (s, i) => i > 0 && s && (s.id === SEQ_SHEET_ID || s.name === SEQ_SHEET_NAME),
  );
  const nextSheets = idx > 0
    ? sheets.map((s, i) => (i === 0 ? mainSheet : i === idx ? seqSheet : s))
    : [mainSheet, ...sheets.slice(1), seqSheet];
  return { ...payload, sheets: nextSheets,sharedPending:[] };
}

const commonFields=SEQ_COLUMN_KEYS.filter(k=>COLUMN_KEYS.includes(k) && k!=='seqno');
let syncing=null,syncOwner=null;
function sharedPair(payload) {
  const other=findSeqSheet(payload),first=payload?.sheets?.[0];
  if (!other || !first || first===other || !first.cells || !other.cells) return null;
  return {left:sheetToRows(first).rows,right:seqSheetToRows(other).rows,idField:'seqno',fields:commonFields,
    pending:payload.sharedPending || []};
}
function syncInput(wb,state) {
  const pair=sharedPair(wb.payload);
  if (!pair) return {blocked:true,counts:{missingSheet:true}};
  const sourceIds=state.baseline ? Object.keys(state.baseline) : null;
  const check=reconcile(pair,{sourceIds});
  return {...check,pair};
}
const checkMessage='两张表有编号或共用字段差异，已暂停同步，请核对';
function safeOutput(input,out) {
  return !out.error && !out.pushedFail && !out.conflicts?.length && checkResult(input.pair,input,out.rows);
}
/** 同名或不存在时暂停，不回退到最近打开的文档。 */
function pickSyncDoc() {
  const docs=store.listDocuments().filter(d=>d.title===SYNC_DOC_TITLE);
  return docs.length===1 ? docs[0] : null;
}

async function syncStatus() {
  const doc = pickSyncDoc();
  if (!doc) {
    return { ok: true, enabled: !!OA_URL, hasDocument: false, totalRows: 0, linkedRows: 0 };
  }
  const wb = store.getWorkbook(doc.id);
  const sheet = wb && wb.payload && wb.payload.sheets && wb.payload.sheets[0];
  const { rows } = sheetToRows(sheet);
  const seqSheet = findSeqSheet(wb && wb.payload);
  const seqRows = seqSheet ? seqSheetToRows(seqSheet).rows : [];
  const state = readSyncState(doc.id);
  const check=syncInput(wb,state);
  const withSeqno = rows.filter((r) => rowSeqno(r) !== "").length;
  return {
    ok: true,
    enabled: !!OA_URL,
    differences:check.counts,blocked:check.blocked,busy:syncing===doc.id,
    review:state.lastError?.review || false,
    hasDocument: true,
    documentId: doc.id,
    revision: wb.revision,
    totalRows: rows.length,
    linkedRows: withSeqno,
    seqSheetId: seqSheet ? seqSheet.id : null,
    seqRows: seqRows.filter((r) => seqRowSeqno(r) !== "").length,
    lastSyncAt: state.lastSyncAt || null,
    lastSyncStats: state.lastSyncStats || null,
    conflicts: state.conflicts || [],
  };
}

/** POST /api/sync：读实验台 → 合并 → 写回实验台 → 落回表格 */
async function syncHandler(request, response) {
  if (!OA_URL) {
    sendError(response, 503, "sync_disabled", "同步未启用");
    return;
  }
  const body = await readJsonBody(request, response, { optional: true });
  if (body === BAD_BODY) return;
  if (!isPlainObject(body)) {
    sendError(response, 400, "bad_request", "请求体必须是 JSON 对象");
    return;
  }

  const doc = pickSyncDoc();
  if (!doc) {
    sendError(response, 409, "no_document", "表还没初始化");
    return;
  }
  const wb = store.getWorkbook(doc.id);
  if (!wb) {
    sendError(response, 404, "not_found", "文档不存在");
    return;
  }
  if (syncing || body.documentId!==doc.id || !Number.isSafeInteger(body.baseRevision) || body.baseRevision!==wb.revision) {
    sendJson(response, 409, {
      error: {
        code: "conflict",
        message: "表刚被别处改过，先刷新再同步",
        currentRevision: wb.revision,
      },
    });
    return;
  }

  const sheets = (wb.payload && wb.payload.sheets) || [];
  const sheet = sheets[0] || {};
  const layout = sheetToRows(sheet);
  const state = readSyncState(doc.id);
  const input=syncInput(wb,state);
  if (input.blocked) return sendError(response,409,'shared_conflict',checkMessage);
  syncing=doc.id;syncOwner=request;

  let out;
  try {
    out = await syncOnce({
      oaUrl: OA_URL,
      sheetRows: structuredClone(input.rows),
      baseline: state.baseline || {},
      dryRun: !!body.dryRun,
    });
  } catch (error) {
    writeSyncState(doc.id, {
      ...state,
      lastError: { at: new Date().toISOString(), message: error.message },
    });
    sendJson(response, 502, {
      error: { code: "oa_unreachable", message: "连不上实验记录台：" + error.message },
    });
    return;
  }

  if (body.dryRun) {
    sendJson(response, 200, {
      ok: true,
      dryRun: true,
      stats: out.stats,
      conflicts: out.conflicts,
      wouldPush: out.pushes.slice(0, 50),
    });
    return;
  }

  if (!safeOutput(input,out)) {
    writeSyncState(doc.id,{...state,lastError:{at:new Date().toISOString(),review:true}});
    return sendError(response,409,'shared_conflict','同步结果待核，已保留云表原记录');
  }
  /* 合并后的行按「原位优先、新增顺延」映射回行号，
     这样表里原本留的空行不会被挤掉，新增的行也不会插到中间。 */
  const targetRow = rowPositions(layout,out.rows,'seqno');

  const styles = {};
  for (const [key, cell] of Object.entries(sheet.cells || {})) {
    if (cell && cell.s) styles[key] = cell.s;
  }

  const cells = {};
  out.rows.forEach((row, i) => {
    const r = targetRow[i];
    COLUMN_KEYS.forEach((field, c) => {
      const v = row[field];
      if (v === undefined || v === null || v === "") return;
      const key = `${r}:${c}`;
      cells[key] = styles[key]
        ? { v: String(v), s: styles[key] }
        : { v: String(v) };
    });
  });

  const nextPayload = withSeqSheet(wb.payload, sheet, cells, out.rows);

  const saved = store.saveWorkbook({
    id: doc.id,
    payloadJson: JSON.stringify(nextPayload),
    baseRevision: wb.revision,
    // preview/title 不传会是 undefined，SQLite 绑不上参数，必须显式给 null
    preview: null,
    title: null,
  });
  if (!saved.ok) {
    sendJson(response, 409, {
      error: {
        code: "conflict",
        message: "同步期间表被改动，刷新后重试",
        currentRevision: saved.currentRevision,
      },
    });
    return;
  }

  writeSyncState(doc.id, {
    baseline: out.baseline,
    lastSyncAt: new Date().toISOString(),
    lastSyncStats: out.stats,
    conflicts: out.conflicts,
    lastError: null,
  });

  sendJson(response, 200, {
    ok: true,
    revision: saved.revision,
    stats: out.stats,
    conflicts: out.conflicts,
    pushedOk: out.pushedOk || 0,
    pushedFail: out.pushedFail || 0,
    skipped: out.skipped || [],
    error: out.error || null,
  });
}

/* ================= 自动同步 =================
   以前只有点了「与实验台同步」按钮才同步一次，
   结果实验员在实验台改了、内勤在表里改了，两边都以为自己是最新的。
   现在后台自己跑同样的合并逻辑，不再依赖谁来点按钮。
   直接调同步核心，不走 HTTP；失败只记状态，不抛给上层。 */
async function autoSyncOnce() {
  if (!OA_URL || syncing) return;
  const doc=pickSyncDoc();
  if (!doc) return;
  syncing=doc.id;
  try {
    const wb = store.getWorkbook(doc.id);
    if (!wb) return;
    const sheets = (wb.payload && wb.payload.sheets) || [];
    const sheet = sheets[0] || {};
    const layout = sheetToRows(sheet);
    const state = readSyncState(doc.id);
    const input=syncInput(wb,state);
    if (input.blocked || state.lastError?.review) return;

    const out = await syncOnce({
      oaUrl: OA_URL,
      sheetRows: structuredClone(input.rows),
      baseline: state.baseline || {},
    });
    if (!safeOutput(input,out)) {
      writeSyncState(doc.id,{...state,lastError:{at:new Date().toISOString(),review:true}});
      return;
    }

    const targetRow = rowPositions(layout,out.rows,'seqno');

    const styles = {};
    for (const [key, cell] of Object.entries(sheet.cells || {})) {
      if (cell && cell.s) styles[key] = cell.s;
    }
    const cells = {};
    out.rows.forEach((row, i) => {
      const r = targetRow[i];
      COLUMN_KEYS.forEach((field, c) => {
        const v = row[field];
        if (v === undefined || v === null || v === "") return;
        const key = `${r}:${c}`;
        cells[key] = styles[key] ? { v: String(v), s: styles[key] } : { v: String(v) };
      });
    });

    const nextPayload = withSeqSheet(wb.payload, sheet, cells, out.rows);
    const saved = store.saveWorkbook({
      id: doc.id,
      payloadJson: JSON.stringify(nextPayload),
      baseRevision: wb.revision,
      preview: null,
      title: null,
    });
    /* 存不进去说明同步期间有人正在编辑这张表 —— 这一轮放弃，
       不覆盖别人的改动，下一轮再合。 */
    if (!saved.ok) return;

    writeSyncState(doc.id, {
      baseline: out.baseline,
      lastSyncAt: new Date().toISOString(),
      lastSyncStats: out.stats,
      conflicts: out.conflicts,
      lastError: null,
      auto: true,
    });
  } catch (error) {
    try {
      if (doc) {
        const state = readSyncState(doc.id);
        writeSyncState(doc.id, {
          ...state,
          lastError: { at: new Date().toISOString(), message: error.message },
        });
      }
    } catch {}
  } finally {
    syncing=null;
  }
}

/* 定时器一个进程只挂一份；首次延迟 20 秒，避开首屏加载。 */
let autoSyncTimer = null;
export function startAutoSync(intervalMs = 60000) {
  if (autoSyncTimer || !OA_URL) return autoSyncTimer;
  setTimeout(() => { autoSyncOnce(); }, 20000);
  autoSyncTimer = setInterval(() => { autoSyncOnce(); }, intervalMs);
  if (typeof autoSyncTimer.unref === "function") autoSyncTimer.unref();
  return autoSyncTimer;
}

/* -------------------------------- 请求体 -------------------------------- */

/** 同时用 Content-Length 和实际读取字节数限制请求体。 */
function readRawBody(request, limit) {
  return new Promise((resolvePromise, reject) => {
    const declared = Number(request.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      reject(new BodyLimitError());
      return;
    }

    const chunks = [];
    let size = 0;
    let settled = false;
    request.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        reject(new BodyLimitError());
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      resolvePromise(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/**
 * 读取并解析 JSON 请求体。
 * 返回 BAD_BODY 表示已发送错误响应，调用方直接返回即可。
 */
async function readJsonBody(request, response, { optional = false } = {}) {
  let text;
  try {
    text = await readRawBody(request, maxBody());
  } catch (error) {
    if (error instanceof BodyLimitError) {
      // 响应后把剩余请求体排空，让连接能正常复用；超限内容不再缓存。
      sendError(response, 413, "payload_too_large", `请求体不能超过 ${maxBody()} 字节`);
      request.resume();
      return BAD_BODY;
    }
    sendError(response, 400, "bad_request", "无法读取请求体");
    return BAD_BODY;
  }

  if (optional && text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    sendError(response, 400, "bad_request", "请求体不是合法 JSON");
    return BAD_BODY;
  }
}

/* --------------------------------- 静态 --------------------------------- */

function serveStatic(request, response, pathname, serveRoot) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" }).end("Method not allowed");
    return;
  }

  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = resolve(join(serveRoot, normalize(relative)));
  // 防目录穿越：解析后的路径必须仍在静态目录内。
  if (filePath !== serveRoot && !filePath.startsWith(`${serveRoot}${sep}`)) {
    response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("Forbidden");
    return;
  }

  const info = safeStat(filePath);
  if (info?.isFile()) {
    sendFile(request, response, filePath, info);
    return;
  }

  // SPA 回退只给「无扩展名 + 接受 HTML」的 GET，缺失的 .js/.css 必须 404。
  if (request.method === "GET" && extname(pathname) === "" && acceptsHtml(request)) {
    const indexPath = join(serveRoot, "index.html");
    const indexInfo = safeStat(indexPath);
    if (indexInfo?.isFile()) {
      sendFile(request, response, indexPath, indexInfo);
      return;
    }
  }

  response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
}

function safeStat(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

function acceptsHtml(request) {
  const accept = request.headers.accept;
  return !accept || accept.includes("text/html") || accept.includes("*/*");
}

function sendFile(request, response, filePath, info) {
  response.writeHead(200, {
    "Content-Type": mime[extname(filePath).toLowerCase()] || "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": "no-cache",
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  createReadStream(filePath).pipe(response);
}

/* --------------------------------- 响应 --------------------------------- */

function sendJson(response, status, payload, headers = {}) {
  const text = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(text);
}

function sendError(response, status, code, message, headers = {}) {
  sendJson(response, status, { error: { code, message } }, headers);
}
