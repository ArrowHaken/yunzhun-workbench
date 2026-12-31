import fs from 'node:fs';
import http from 'node:http';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

import { createDbPool, initDatabase } from './db.mjs';
import { createPrivateFileStore } from './files.mjs';
import { createRepository } from './repository.mjs';
import { createAuthManager, VALID_ROLES } from './auth.mjs';
import {
  renderLoginGateHtml,
  renderPendingApprovalHtml,
  renderPhotoPairGateHtml,
  renderAdminPanelHtml,
  LAB_PHOTO_PAIR_WIDGET,
} from './admin-ui.mjs';

import { book, customerBalance, financeRoutes } from '../yunzhun-staff-desk/finance.mjs';
import { businessRoutes } from '../yunzhun-staff-desk/bridge.mjs';
import { memberOptionsRoute, readMemberOptions, withMemberOptions } from '../yunzhun-staff-desk/member-options.mjs';
import { registerRoute, recordsRoute } from '../shared-register.mjs';
import { ownsOrder, customerOrder, customerIntake, openInvite, acceptSignature, signatureDocument } from '../yunzhun-staff-desk/operations.mjs';
import { syncLabOrders, signatureContext } from '../demo/order-sync.mjs';
import {
  confirmationPreview,
  projectLink,
  projectStatus,
  projectDocument,
  orderSummary,
  signableSnapshot,
  projectKey,
} from '../demo/project-confirmation.mjs';
import { editSamples } from '../demo/sample-edits.mjs';
import { changeRecord, recordOperationStarts } from '../yunzhun-light-oa/order-record.mjs';
import { syncOrderRecords } from '../yunzhun-staff-desk/handoff.mjs';
import { workbookApi, previewDraft } from '../demo/host.mjs';
import { reviewScenario } from '../demo/lab-scenarios.mjs';
import { mayReview } from '../yunzhun-light-oa/review-policy.mjs';
import { reportDesk, staffRows, portalRows } from '../demo/reports.mjs';
import { displayOrder } from '../demo/report-examples.mjs';
import { reportTemplateAt } from '../yunzhun-staff-desk/templates.mjs';
import { photoPreview } from '../demo/photos.mjs';
import { countQueue } from '../demo/count-queue.mjs';
import { directoryCustomer, handleDirectory } from '../demo/directory.mjs';
import { libraryArchive } from '../demo/library-archive.mjs';
import { captureSubmissions } from '../demo/submissions.mjs';
import { historyFields } from '../demo/history.mjs';
import { identityColumns } from '../yunzhun-gridsheet/server/sheet-layout.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const ExcelJS = createRequire(import.meta.url)('exceljs');

const PARTNERS = ['诺禾', '瑞普基因', '海普洛斯 · 华大'];
const CSP_POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; frame-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' wss:; object-src 'none'; base-uri 'none'";

function jsonOut(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBody(req, limit = 250_000) {
  req.setEncoding('utf8');
  let s = '';
  for await (const chunk of req) {
    s += chunk;
    if (Buffer.byteLength(s) > limit) {
      const err = new Error('请求内容超出大小限制');
      err.status = 413;
      throw err;
    }
  }
  return s;
}

function nextOrderNumber(day, usedOrders) {
  const stamp = String(day || '').replaceAll('-', '');
  const validStamp = /^\d{8}$/.test(stamp)
    ? stamp
    : new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }).replaceAll('-', '');
  const taken = new Set(usedOrders.map((o) => o.no));
  for (let n = 1; ; n++) {
    const no = `PO-${validStamp}-${String(n).padStart(2, '0')}`;
    if (!taken.has(no)) return no;
  }
}

function projectRows(s) {
  return (s.orders || []).map((o) => ({
    orderId: o.id,
    no: o.no,
    sales: o.data?.salesname || '',
    company: o.companyName || '',
    custName: o.customerName || '',
    serviceType: o.sign?.snapshot?.serviceType || o.serviceType,
    qtySource: 'signed',
    execQty: o.sign?.snapshot?.quantity || 1,
  }));
}

/**
 * 构建实验台 fields.js：保留新流程开关 previewFlow: true，并注入正式员工名册与三家合作测序公司
 */
function buildProductionLabFields(rawSource, currentOperatorName, rosterLabStaff, rosterReviewers) {
  let source = rawSource;
  function between(start, end, substitute) {
    const a = source.indexOf(start);
    const b = source.indexOf(end, a + start.length);
    if (a < 0 || b <= a) throw new Error('fields.js 模板结构不匹配');
    source = source.slice(0, a) + substitute + '\n' + source.slice(b);
  }
  const staff = rosterLabStaff.length ? rosterLabStaff : [currentOperatorName || '实验员'];
  const me = currentOperatorName || staff[0];
  between(
    '  src:',
    '  sampleTypes:',
    `  src:'云准工作台', previewFlow:true, me:${JSON.stringify(me)}, staff:${JSON.stringify(staff)},
  staffPick:${JSON.stringify([...new Set([...staff, '其他'])])}, gradeReviewers:${JSON.stringify(rosterReviewers)}, contracts:[],`
  );
  between('  indexNums:', '  platforms:', '  indexNums:[],');
  between('   seqCompanies:', '  dataGs:', `  seqCompanies:${JSON.stringify(PARTNERS)},`);
  between('  /* 解离方案默认带出', '  dissocKits:', '');
  between(
    '           ["kit", "解离方案"',
    '           ["enz", "酶种类"',
    '           ["kit", "解离方案", "autoedit", { o: "dissocKits", lv: "o", w: "full" }],'
  );
  source = source.replace(/(\["(?:fclump|fdebris)",[^\n]+?)rq: false, rec: true/g, '$1rq: true');
  return source;
}

function escHtmlInline(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderConsoleIndexForAccount(baseHtml, account) {
  const roleMap = { admin: '超管', staff: '内勤', sales: '销售', lab: '实验员', reviewer: '实验主管' };
  const roleNames = (account.roles || []).map((r) => roleMap[r] || r).join(' / ') || '无';
  const name = account.displayName || account.username || '已登录用户';
  const sub =
    account.username && account.username !== name
      ? `@${account.username}`
      : account.uid != null
        ? `UID ${account.uid}`
        : 'CatsCo';
  const tip = `当前登录 CatsCo 账号：${account.username || name}${account.uid != null ? ` (UID ${account.uid})` : ''} · 角色：${roleNames}`;
  const style = `<style>
.yz-me{flex:none;margin-left:auto;display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 11px;border-radius:99px;border:1px solid var(--line);background:#f8fbf9;color:var(--ink-2);font-size:12.5px;white-space:nowrap}
.yz-me::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--accent);flex:none}
.yz-me strong{font-weight:600;color:var(--ink);max-width:140px;overflow:hidden;text-overflow:ellipsis}
.yz-me .yz-me-sub{color:var(--muted);font-size:12px}
.yz-me .yz-me-role{font-style:normal;padding:1px 6px;border-radius:99px;background:var(--accent-soft);color:var(--accent);font-size:11.5px;font-weight:600}
@media (max-width:680px){.yz-me .yz-me-sub,.yz-me .yz-me-role{display:none}.yz-me{padding:0 8px;height:28px}}
</style></head>`;
  const badge = `<div class="yz-me" title="${escHtmlInline(tip)}"><strong>${escHtmlInline(name)}</strong><span class="yz-me-sub">${escHtmlInline(sub)}</span>${account.isAdmin ? '<i class="yz-me-role">超管</i>' : ''}</div>`;
  return baseHtml
    .replace('</head>', style)
    .replace('</nav>', `</nav>\n    ${badge}`);
}

/**
 * 构建生产销售端页面：将硬编码的演示网关签认路径校验替换为动态对齐当前 PORTAL 地址
 */
function buildProductionSalesHtml(rawSource) {
  const pattern =
    /var mount=\/\^\(\\\/yunzhun-console\(\?:-preview\)\?\\\/app\)\\\/sales\(\?:\\\/\|\$\)\/\.exec\(location\.pathname\);\r?\n\s*var portalPath=mount\?mount\[1\]\+'\/customer-portal\/':'\/customer\/';\r?\n\s*if\(target\.origin!==location\.origin \|\| target\.username \|\| target\.password \|\| target\.hash \|\|\r?\n\s*target\.pathname!==portalPath \|\| !\^\?\\?sign=\[a-f0-9\]\{64\}\$\/\.test\(target\.search\)\)return '';/;
  const exactOld = rawSource.match(
    /var mount=\/\^\(\\\/yunzhun-console[\s\S]*?target\.pathname!==portalPath[\s\S]*?return '';/
  );
  if (!exactOld) throw new Error('无法定位 sales.html 中的 signUrl 路径校验片段');
  return rawSource.replace(
    exactOld[0],
    `var portalRef=new URL(PORTAL,location.href);\n      if(target.origin!==portalRef.origin || target.username || target.password || target.hash ||\n        target.pathname!==portalRef.pathname || !/^\\?sign=[a-f0-9]{64}$/.test(target.search))return '';`
  );
}

/**
 * 构建干净的 Index 台账页面：保留三家供应商列结构，清空 126 行虚构占位数据（DATA = []）
 */
function buildCleanIndexLedgerHtml(rawSource) {
  const start = rawSource.indexOf('const VENDORS = ');
  const mid = rawSource.indexOf('const DATA = ', start);
  const end = rawSource.indexOf('const $ = s => document.querySelector(s);', mid);
  if (start < 0 || mid <= start || end <= mid) throw new Error('无法解析 Index 台账模板');
  const parse = (a, b) => JSON.parse(rawSource.slice(a, b).trim().replace(/;$/, ''));
  const vendors = parse(start + 'const VENDORS = '.length, mid).map(({ file, ...vendor }) => vendor);
  const js = (v) => JSON.stringify(v).replaceAll('<', '\\u003c');
  return (
    rawSource.slice(0, start) +
    `const VENDORS = ${js(vendors)};\nconst DATA = [];\nconst previewOrders = [];\n` +
    rawSource.slice(end)
  );
}

/**
 * 加载并动态适配云表静态资源（使用 window.__YZ_BASE__ 自适应任意网关子路径与本机回环）
 */
function loadGridsheetStaticAssets(uiRoot) {
  const gridRel = join(uiRoot, 'yunzhun-gridsheet', 'dist');
  const localGridRel = join(REPO_ROOT, 'yunzhun-gridsheet', 'dist');
  const files = new Map();

  let html = fs
    .readFileSync(join(gridRel, 'index.html'), 'utf8')
    .replace("var BASE = '/yunzhun-gridsheet';", "var BASE = window.__YZ_BASE__ || '/app/gridsheet';")
    .replace('<head>', `<head><script>window.YZ_IDENTITY_COLUMNS=${JSON.stringify(identityColumns)}</script>`);

  files.set('index.html', { type: 'text/html; charset=utf-8', body: html });

  for (const [, asset] of html.matchAll(/(?:src|href)="\.\/(assets\/[\w-]+\.(?:js|css|svg))"/g)) {
    let content = fs.readFileSync(join(gridRel, asset), 'utf8');
    if (asset.endsWith('.js')) {
      content = content.replace(
        'window.YZ.applyPayload=function',
        'window.YZ.currentRevision=()=>w.state.revision;window.YZ.anchor=()=>w.state.anchorCell;window.YZ.applyPayload=function'
      );
      const endpoint = '/api/documents/${encodeURIComponent(e)}/workbook';
      if (content.split(endpoint).length === 4) {
        content = content.replaceAll(endpoint, endpoint + '${e==="demo"?"?view=identity":""}');
      }
      content = content.replaceAll('"/yunzhun-gridsheet"', '(window.__YZ_BASE__||"/app/gridsheet")');
    }
    const ext = extname(asset).slice(1);
    const mime = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[ext] || 'text/plain';
    files.set(asset, { type: `${mime}; charset=utf-8`, body: content });
  }

  const adapterJs = fs
    .readFileSync(join(localGridRel, 'yz-adapter.js'), 'utf8')
    .replace("var API = '/yunzhun-gridsheet/api';", "var API = (window.__YZ_BASE__ || '/app/gridsheet') + '/api';")
    .replaceAll("'/yunzhun-gridsheet'", "(window.__YZ_BASE__ || '/app/gridsheet')");
  files.set('yz-adapter.js', { type: 'text/javascript; charset=utf-8', body: adapterJs });
  files.set('yz-navigation.css', {
    type: 'text/css; charset=utf-8',
    body: fs.readFileSync(join(localGridRel, 'yz-navigation.css'), 'utf8'),
  });
  files.set('yz-seq-adapter.js', {
    type: 'text/javascript; charset=utf-8',
    body: fs.readFileSync(join(localGridRel, 'yz-seq-adapter.js'), 'utf8'),
  });
  for (const f of ['yz-schema.js', 'yz-seq-schema.js', 'yz-index-nums.js']) {
    files.set(f, { type: 'text/javascript; charset=utf-8', body: fs.readFileSync(join(gridRel, f), 'utf8') });
  }
  return files;
}

/**
 * 创建云准工作台生产宿主（单进程三端口：主工作台 + 实验室手机独立拍照端 + 对客独立客户页）
 */
export async function createProductionWorkbench(options = {}) {
  const appId = options.appId || process.env.APP_ID || 'yunzhun-workbench';
  const photoAppId = options.photoAppId || process.env.PHOTO_APP_ID || 'yunzhun-lab-photos';
  const portalAppId = options.portalAppId || process.env.PORTAL_APP_ID || 'yunzhun-portal';
  const dataDir = resolve(options.dataDir || process.env.YZ_DATA_DIR || join(REPO_ROOT, '.local-data'));
  const uiRoot = resolve(options.uiRoot || process.env.YZ_UI_ROOT || join(REPO_ROOT, 'reference-ui'));
  const publicOrigin = (options.publicOrigin || process.env.PUBLIC_ORIGIN || '').replace(/\/$/, '');

  const storageDir = join(dataDir, 'storage');
  const archiveDir = join(storageDir, 'library-archive');
  const configDir = join(dataDir, 'config');
  fs.mkdirSync(archiveDir, { mode: 0o700, recursive: true });

  const pool = options.pool || createDbPool(options.db);
  const { bootstrapTokenPath } = await initDatabase(pool, {
    uiRoot,
    configDir,
    defaultTrialAutoApprove: options.defaultTrialAutoApprove ?? (process.env.DEFAULT_TRIAL_AUTO_APPROVE === '1'),
  });
  const fileStore = createPrivateFileStore(storageDir);
  const repo = createRepository(pool, fileStore);
  const auth = createAuthManager(pool, {
    appId,
    photoAppId,
    gatewayOrigin: options.gatewayOrigin,
    bootstrapAdminUids: options.bootstrapAdminUids,
    bootstrapTokenPath,
    allowLoopbackTestHeaders: options.allowLoopbackTestHeaders,
  });

  // 灾难恢复自动重建：若磁盘 archive.json 缺失但数据库 yz.library_archive_reports / dispatches 有数据，自动恢复 archive.json
  const archiveJsonFile = join(archiveDir, 'archive.json');
  if (!fs.existsSync(archiveJsonFile)) {
    const [repRes, dispRes, revRes] = await Promise.all([
      pool.query('SELECT payload FROM yz.library_archive_reports ORDER BY sort_order ASC'),
      pool.query('SELECT payload FROM yz.library_dispatches ORDER BY sort_order ASC'),
      pool.query("SELECT revision FROM yz.domain_revisions WHERE domain = 'archive'"),
    ]);
    if (repRes.rows.length > 0 || dispRes.rows.length > 0 || Number(revRes.rows[0]?.revision || 0) > 0) {
      fs.writeFileSync(
        archiveJsonFile,
        JSON.stringify({
          schema: 1,
          revision: Number(revRes.rows[0]?.revision || 0),
          reports: repRes.rows.map((r) => r.payload),
          dispatches: dispRes.rows.map((r) => r.payload),
          mail: [],
        }),
        { mode: 0o600 }
      );
    }
  }

  // 加载持久化实验状态与照片缓存，确保 countQueue 与 reportDesk 原装同步接口零改造运行
  const initialPhotos = await repo.loadAllLabPhotos();
  const initialLabBundle = await repo.withTransaction({}, (client) => repo.hydrateLabBundle(client));
  let cachedLab = initialLabBundle.lab;
  let cachedSubmissions = initialLabBundle.submissions;

  const sellersRef = [];
  const refreshRoster = async () => {
    const roster = await auth.getActiveRoster();
    sellersRef.splice(0, sellersRef.length, ...roster.sellers);
    // 兼容刚建好尚无销售人员或存在历史销售 ID 的订单映射
    const storeSellers = await pool.query('SELECT DISTINCT sales_id FROM yz.orders WHERE sales_id IS NOT NULL');
    for (const r of storeSellers.rows) {
      if (r.sales_id && !sellersRef.some((s) => s.id === r.sales_id)) {
        sellersRef.push({ id: r.sales_id, name: '销售' });
      }
    }
    return roster;
  };
  await refreshRoster();

  let activePhotoDeferredJson = null;
  const photos = photoPreview({
    initialPhotos,
    readBody,
    json: (r, code, body) => {
      if (activePhotoDeferredJson) activePhotoDeferredJson(r, code, body);
      else jsonOut(r, code, body);
    },
    storage: {
      add(name, bytes) {
        // 照片先落盘 fsync 并写入 yz.private_files
        repo.saveLabPhotoFile(name, bytes).catch((err) => console.error('[photo-persist-err]', err.message));
      },
      remove() {
        // 不在事务中立刻物理删除原件，避免与热备竞态（遵循 [P1-4]）
      },
    },
  });

  // 维护内存 store 快照引用供 reportDesk 的 getReportView 同步读取报告标题模板
  let latestTemplatesSnapshot = { documentTemplates: {} };
  const refreshTemplatesSnapshot = async (client = pool) => {
    const r = await client.query("SELECT templates_payload FROM yz.document_templates WHERE id = 'default'");
    latestTemplatesSnapshot = { documentTemplates: r.rows[0]?.templates_payload || {} };
  };
  await refreshTemplatesSnapshot();

  const reports = reportDesk({
    sellers: sellersRef,
    customers: [],
    initialReports: initialLabBundle.reports,
    readBody,
    json: jsonOut,
    readStore: () => latestTemplatesSnapshot,
    getReportView(input) {
      return {
        slots: input.slots,
        report: {
          ...input.report,
          ...reportTemplateAt(latestTemplatesSnapshot, input.order.reportFieldsOnly ? null : input.order.reportSentAt),
        },
      };
    },
  });
  reports.sync(cachedLab);

  // 进程内写队列 + PostgreSQL 行锁事务双重保障
  let writeChain = Promise.resolve();
  const enqueueSerial = (fn) => {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  };

  /**
   * 在 PostgreSQL 事务内保存新的实验台状态（联动同步开工日/归档回业务订单 store）
   */
  async function commitLabInTx(client, nextLab, { fromSheet = false, gradeAudit = null, storeRef = null } = {}) {
    photos.validate(nextLab);
    const nextSubmissions = captureSubmissions(cachedSubmissions, cachedLab, nextLab, fromSheet);
    await refreshRoster();
    reports.sync(nextLab);
    const reportSnapshot = reports.snapshot();

    await repo.persistLabBundle(client, {
      lab: nextLab,
      submissions: nextSubmissions,
      reports: reportSnapshot,
      gradeAudit,
    });

    // 若实验端记录了首次正式收样开工日或归档，同步回业务订单
    const store = storeRef || (await repo.hydrateStore(client));
    if (syncOrderRecords(store, nextLab)) {
      await repo.persistStore(client, store);
    }

    cachedLab = nextLab;
    cachedSubmissions = nextSubmissions;
  }

  // countQueue 异步照片细胞计数队列：OCR 在锁外跑，回填时开独立 PostgreSQL 写事务校验并提交
  let activeTxClient = null;
  let pendingAsyncCommit = null;

  const saveLab = countQueue({
    get: () => cachedLab,
    commit(nextLab) {
      if (activeTxClient) {
        pendingAsyncCommit = commitLabInTx(activeTxClient, nextLab);
      } else {
        pendingAsyncCommit = repo.withTransaction({ lockStore: true, lockLab: true }, (client) =>
          commitLabInTx(client, nextLab)
        );
      }
    },
    serial: (fn) =>
      enqueueSerial(async () => {
        pendingAsyncCommit = null;
        await fn();
        if (pendingAsyncCommit) {
          await pendingAsyncCommit;
          pendingAsyncCommit = null;
        }
      }),
    image: photos.image,
    ...(options.readCount ? { readCount: options.readCount } : {}),
  });

  // 外部库检档案模块
  const allowPdf = options.allowPdf !== false;
  let activeArchiveDeferredJson = null;
  const archive = libraryArchive({
    dir: archiveDir,
    allowPdf,
    readBody,
    json: (r, code, body) => {
      if (activeArchiveDeferredJson) activeArchiveDeferredJson(r, code, body);
      else jsonOut(r, code, body);
    },
    getLab: () => cachedLab,
    async commitLab(nextLab) {
      if (activeTxClient) {
        const p = commitLabInTx(activeTxClient, nextLab);
        pendingAsyncCommit = p;
        await p;
        pendingAsyncCommit = null;
      }
    },
    getSubmissions: () => cachedSubmissions,
    inboxStatus: () => ({ connected: false, mode: 'manual_pdf_only', message: '未接入外部自动收件邮箱，请上传 PDF 核对归档' }),
  });

  // 预加载静态资源模板
  const consoleIndexRaw = fs
    .readFileSync(join(REPO_ROOT, 'yunzhun-console', 'public', 'index.html'), 'utf8')
    .replace('title="当前为独立环境，未连接正式业务库"', 'title="云准工作台 · 正式环境"');
  const consoleShellRaw = fs.readFileSync(join(REPO_ROOT, 'yunzhun-console', 'public', 'shell.js'), 'utf8');
  const defaultPortalFallback = `https://artifact.catsco.cn/${portalAppId}/`;
  const staffIndexRaw = fs
    .readFileSync(join(REPO_ROOT, 'yunzhun-staff-desk', 'index.html'), 'utf8')
    .replaceAll('https://artifact.catsco.cc/yunzhun-customer-portal/', defaultPortalFallback);
  const staffContractsRaw = fs.readFileSync(join(REPO_ROOT, 'yunzhun-staff-desk', 'contracts.html'), 'utf8');
  const memberOptionsJs = fs.readFileSync(join(REPO_ROOT, 'yunzhun-staff-desk', 'member-options-settings.js'), 'utf8');
  const salesHtmlRaw = buildProductionSalesHtml(
    fs
      .readFileSync(join(REPO_ROOT, 'yunzhun-staff-desk', 'sales.html'), 'utf8')
      .replaceAll('https://artifact.catsco.cc/yunzhun-customer-portal/', defaultPortalFallback)
  );
  const customerHtmlRaw = fs.readFileSync(join(REPO_ROOT, 'yunzhun-customer-view', 'index.html'), 'utf8');
  const confirmationFormsJs = fs.readFileSync(join(REPO_ROOT, 'yunzhun-customer-view', 'confirmation-forms.js'), 'utf8');
  const cleanIndexLedgerHtml = buildCleanIndexLedgerHtml(
    fs.readFileSync(join(REPO_ROOT, 'yunzhun-index-ledger', 'index.html'), 'utf8')
  );
  const outsourceHtmlRaw = fs.readFileSync(join(REPO_ROOT, 'yunzhun-outsource', 'index.html'), 'utf8');

  const labRawFields = fs.readFileSync(join(uiRoot, 'yunzhun-light-oa', 'fields.js'), 'utf8');
  const labRawIndex = fs.readFileSync(join(uiRoot, 'yunzhun-light-oa', 'index.html'), 'utf8');
  const labPreviewGuard = `<script>
    const remoteOnly='input[type=file]:not(.pfile):not(.bc-pfile):not([data-library-file])';
    new MutationObserver(changes=>{
      for(const change of changes)for(const node of change.addedNodes){
        if(node.nodeType!==1)continue;
        const items=node.matches(remoteOnly)?[node]:node.querySelectorAll(remoteOnly);
        for(const el of items){ el.disabled=true; }
      }
    }).observe(document.documentElement,{childList:true,subtree:true});
  </script>`;
  const labHtml = labRawIndex
    .replace('</head>', `${labPreviewGuard}</head>`)
    .replace('</body>', `${LAB_PHOTO_PAIR_WIDGET}</body>`);
  const labReviewHtml = labRawIndex.replace('</head>', `${labPreviewGuard}</head>`);

  const labStaticMap = new Map([
    ['assets/catsco-standard-footer.css', { type: 'text/css; charset=utf-8', body: fs.readFileSync(join(uiRoot, 'yunzhun-light-oa', 'assets', 'catsco-standard-footer.css'), 'utf8') }],
    ['grade.js', { type: 'text/javascript; charset=utf-8', body: fs.readFileSync(join(uiRoot, 'yunzhun-light-oa', 'grade.js'), 'utf8') + '\n' + fs.readFileSync(join(REPO_ROOT, 'yunzhun-light-oa', 'grade-inputs.cjs'), 'utf8') }],
    ['sync.js', { type: 'text/javascript; charset=utf-8', body: fs.readFileSync(join(uiRoot, 'yunzhun-light-oa', 'sync.js'), 'utf8') }],
    ['collaboration.js', { type: 'text/javascript; charset=utf-8', body: fs.readFileSync(join(uiRoot, 'yunzhun-light-oa', 'collaboration.js'), 'utf8') }],
    ['app.js', { type: 'text/javascript; charset=utf-8', body: fs.readFileSync(join(REPO_ROOT, 'yunzhun-light-oa', 'app.js'), 'utf8') }],
    ['photos.html', { type: 'text/html; charset=utf-8', body: fs.readFileSync(join(REPO_ROOT, 'yunzhun-light-oa', 'photos.html'), 'utf8') }],
    ['order-list.css', { type: 'text/css; charset=utf-8', body: fs.readFileSync(join(REPO_ROOT, 'yunzhun-light-oa', 'order-list.css'), 'utf8') }],
    ['order-icons.svg', { type: 'image/svg+xml', body: fs.readFileSync(join(REPO_ROOT, 'yunzhun-light-oa', 'order-icons.svg'), 'utf8') }],
    ['order-panel.js', { type: 'text/javascript; charset=utf-8', body: fs.readFileSync(join(REPO_ROOT, 'yunzhun-light-oa', 'order-panel.js'), 'utf8') }],
    ['library-archive.js', { type: 'text/javascript; charset=utf-8', body: fs.readFileSync(join(REPO_ROOT, 'yunzhun-light-oa', 'library-archive.js'), 'utf8') }],
    ['data/index-seq.js', { type: 'text/javascript; charset=utf-8', body: 'window.INDEX_SEQ={};\n' + fs.readFileSync(join(uiRoot, 'yunzhun-gridsheet', 'dist', 'yz-index-nums.js'), 'utf8') }],
  ]);

  const gridsheetFiles = loadGridsheetStaticAssets(uiRoot);
  const outsourceProducts = [{ k: 'demo', n: '外送记录', cols: historyFields.map((f) => f.k) }];

  function sendHtml(res, html, status = 200, extraHeaders = {}) {
    const buf = Buffer.from(html, 'utf8');
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': CSP_POLICY,
      'content-length': buf.length,
      ...extraHeaders,
    });
    res.end(buf);
  }

  function sendAsset(res, { type, body }) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    res.writeHead(200, {
      'content-type': type,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      ...(type.startsWith('text/html') ? { 'content-security-policy': CSP_POLICY } : {}),
      'content-length': buf.length,
    });
    res.end(buf);
  }

  /**
   * 推导当前对客门户基地址（兼容公网网关 artifact.catsco.cc/yunzhun-workbench 与本机回环测试）
   */
  function resolveBaseMountUrl(req) {
    const host = req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1';
    const proto =
      req.headers['x-forwarded-proto'] ||
      (String(host).includes('catsco.') ? 'https' : 'http');
    if (String(host).includes('catsco.')) {
      return `${proto}://${host}/${appId}`;
    }
    if (publicOrigin) return `${publicOrigin}/${appId}`;
    return `${proto}://${host}`;
  }

  function resolveCustomerPortalUrl(req) {
    const host = req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1';
    if (String(host).includes('catsco.')) {
      const proto = req.headers['x-forwarded-proto'] || 'https';
      return `${proto}://${host}/${portalAppId}/`;
    }
    if (publicOrigin) return `${publicOrigin}/${portalAppId}/`;
    if (portalServer?.listening) return `http://127.0.0.1:${portalServer.address().port}/`;
    return `${resolveBaseMountUrl(req)}/app/customer-portal/`;
  }

  function resolvePublicPhotoUrl(req) {
    const host = req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1';
    if (String(host).includes('catsco.')) {
      const proto = req.headers['x-forwarded-proto'] || 'https';
      return `${proto}://${host}/${photoAppId}/`;
    }
    if (publicOrigin) return `${publicOrigin}/${photoAppId}/`;
    return photoServer?.listening ? `http://127.0.0.1:${photoServer.address().port}/` : '';
  }

  /**
   * 根据当前员工角色动态裁剪控制台顶部可见页签
   */
  function visibleAppsForAccount(account) {
    const all = [
      { id: 'lab-oa', name: '实验工作台', desc: '订单、收样、解离上机、扩增建库、测序全流程', show: account.isAdmin || account.roles.includes('lab') || account.roles.includes('reviewer') },
      { id: 'gridsheet', name: '云端共享表格', desc: '多人共享的在线表格与外部库检', show: account.isAdmin || account.roles.includes('lab') || account.roles.includes('reviewer') || account.roles.includes('staff') },
      { id: 'index-ledger', name: 'Index 台账', desc: '按平台查找并复制送测单信息，登记送测状态和分批数量', show: account.isAdmin || account.roles.includes('lab') || account.roles.includes('reviewer') || account.roles.includes('staff') },
      { id: 'outsource', name: '外送表', desc: '各类型外包产品的外送明细', show: account.isAdmin || account.roles.includes('lab') || account.roles.includes('reviewer') || account.roles.includes('staff') },
      { id: 'staff-desk', name: '内勤工作台', desc: '总表、档案、模板、开票回款与提成结算', show: account.isAdmin || account.roles.includes('staff') },
      { id: 'sales', name: '销售端', desc: '发链接给客户、代填登记、核价签认与本人提成', show: account.isAdmin || account.roles.includes('sales') },
      { id: 'admin', name: '成员与权限', desc: '员工账号审批、角色授权与实验室拍照手机管理', show: account.isAdmin },
    ];
    return all.filter((a) => a.show).map(({ show, ...rest }) => rest);
  }

  /**
   * 执行带 Deferred HTTP Response 的 Store/Lab 联动事务（严格满足 [P1-1]：COMMIT 成功后才向 socket 发送响应）
   */
  async function runDeferredStoreTx(req, res, { lockLab = false, includeInvoiceId = null, includeAllPendingImportBytes = false } = {}, handler) {
    return enqueueSerial(async () => {
      let bufferedResponse = null;
      const deferredJson = (_res, code, body) => {
        bufferedResponse = { kind: 'json', code, body };
      };

      await repo.withTransaction({ lockStore: true, lockLab }, async (client) => {
        activeTxClient = client;
        try {
          let currentStore = await repo.hydrateStore(client, { includeInvoiceId, includeAllPendingImportBytes });
          let dirtyStore = false;
          let labBundle = lockLab ? await repo.hydrateLabBundle(client) : null;
          if (labBundle) {
            cachedLab = labBundle.lab;
            cachedSubmissions = labBundle.submissions;
          }

          const readStoreSync = () => currentStore;
          const writeStoreSync = async (nextStore) => {
            currentStore = nextStore;
            dirtyStore = true;
          };

          await handler({
            client,
            readStore: readStoreSync,
            writeStore: writeStoreSync,
            deferredJson,
            getCurrentStore: () => currentStore,
            markDirty: () => {
              dirtyStore = true;
            },
          });

          if (pendingAsyncCommit) {
            await pendingAsyncCommit;
            pendingAsyncCommit = null;
          }
          if (dirtyStore) {
            await repo.persistStore(client, currentStore);
            latestTemplatesSnapshot = { documentTemplates: currentStore.documentTemplates || {} };
          }
        } finally {
          activeTxClient = null;
        }
      });

      if (bufferedResponse && !res.headersSent) {
        jsonOut(res, bufferedResponse.code, bufferedResponse.body);
      }
    });
  }

  /**
   * 构建挂载在事务内的 businessRoutes 实例
   */
  function createTxBusinessHandler(req, tx) {
    const portalBase = resolveCustomerPortalUrl(req);
    return businessRoutes({
      readStore: () => structuredClone(tx.readStore()),
      writeStore: tx.writeStore,
      serial: (fn) => fn(),
      serialImport: (fn) => fn(),
      projectRows,
      readBody,
      json: tx.deferredJson,
      ExcelJS,
      createInvoiceContract: (s, v, b) => ({
        id: randomUUID(),
        no: 'IC-' + ((s.invoiceContracts?.length || 0) + 1),
        customerId: b.customerId,
        contractIds: [b.contractId],
        title: s.customers.find((c) => c.id === b.customerId)?.company || '',
        total: b.amount,
        createdBy: v.id,
      }),
      createIntake: (s, v, b) => {
        const c = s.customers.find((x) => x.id === b.customerId);
        const dayStamp = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }).replaceAll('-', '');
        let seq = (s.intakes?.length || 0) + 1;
        const usedNos = new Set((s.intakes || []).map((i) => i.no));
        let no;
        do {
          no = `IK-${dayStamp}-${String(seq++).padStart(2, '0')}`;
        } while (usedNos.has(no));
        return {
          ...b,
          id: randomUUID(),
          no,
          customer: c.name,
          company: c.company,
          at: new Date().toISOString(),
          salesId: v.role === 'sales' ? v.id : b.salesId || c.createdById || sellersRef[0]?.id || 'sales-unassigned',
        };
      },
      createOrder: (s, _v, i) => {
        const samples = Array.from({ length: i.count }, (_, index) => ({ name: i.names[index] }));
        const seller = sellersRef.find((x) => x.id === i.salesId);
        const at = i.send || i.visitDate || new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
        return {
          id: randomUUID(),
          no: nextOrderNumber(at, [...(s.orders || []), ...(cachedLab.ORDERS || [])]),
          at,
          customerId: i.customerId,
          customerName: i.customer,
          companyName: i.company,
          salesId: i.salesId,
          companyId: s.customers.find((c) => c.id === i.customerId)?.companyId,
          data: {
            custname: i.customer,
            custorg: i.company,
            salesname: i.sales || seller?.name || '',
            stype: i.type,
            type: i.type,
            kit: i.kit,
            senddate: i.send,
            noseq: !i.seq,
            platform: i.seq ? String(i.platform || '').trim().slice(0, 40) : '',
            readlen: i.seq ? String(i.readlen || '').trim().slice(0, 12) : '',
            model: i.seq ? String(i.model || '').trim().slice(0, 80) : '',
            parts: i.parts,
            collect: i.collect,
            species: i.species,
            site: i.site,
            visit: i.visit,
            visitDate: i.visitDate,
            addr: i.addr,
            ship: i.ship,
            lab: i.lab,
            agent: i.agent,
            phone: i.phone,
            remark: i.remark,
            sort: i.sortHas === '有' && i.sort ? i.sort : '无',
            sortoth: i.sortNote,
            intakeId: i.id,
          },
          samples,
          sampleCount: i.count,
          signed: false,
          lifecycleLabel: '客户已确认',
          lifecycleGroup: 'doing',
        };
      },
      async onOrderConfirmed(store) {
        const nextLab = syncLabOrders(cachedLab, store);
        if (nextLab !== cachedLab) {
          await commitLabInTx(tx.client, nextLab, { storeRef: store });
        }
      },
      signatureContext: (s, o) => signatureContext(cachedLab, s, o),
      canSign: (s, o, _v, context) => ['待发起签认', '待客户签认'].includes(projectStatus(s, o, context)),
      signDocument: (s, o, context) => projectDocument(s, o, context, o.no),
      issueLink: () => ({ token: randomUUID() }),
      publicSignUrl: (o) => {
        const key = projectKey(o.sign);
        return key ? `${portalBase}?sign=${key}` : '';
      },
    });
  }

  // 候选名单与账号角色分开存储。业务页仅拿到已启用成员的姓名。
  function memberDirectory(db) {
    return {
      async readStore() {
        const { rows } = await db.query("SELECT value FROM yz.system_settings WHERE key = 'member_options'");
        return { memberOptions: rows[0]?.value };
      },
      async listMembers() {
        const { rows } = await db.query(`SELECT id, COALESCE(NULLIF(display_name, ''), username) AS name, true AS active
          FROM yz.accounts WHERE status = 'active' ORDER BY created_at, id`);
        return rows;
      },
    };
  }

  const memberChoices = () => readMemberOptions(memberDirectory(pool));

  async function handleMemberOptions(req, res, account) {
    const writing = req.method === 'POST';
    if (writing && (req.headers['x-yz-admin'] !== 'member-options' ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
        (req.headers.origin && req.headers.origin !== new URL(resolveBaseMountUrl(req)).origin))) {
      return jsonOut(res, 403, { ok: false, error: '请从成员与权限页面提交名单' });
    }
    let response;
    const run = (db) => memberOptionsRoute({
      ...memberDirectory(db), readBody,
      json: (_res, code, body) => { response = [code, body]; },
      serial: (fn) => fn(),
      async canManageMembers(viewer) {
        if (!writing) return viewer.isAdmin;
        const result = await db.query(`SELECT id FROM yz.accounts
          WHERE id = $1 AND status = 'active' AND 'admin' = ANY(roles) FOR SHARE`, [viewer.id]);
        return result.rowCount === 1;
      },
      async writeStore({ memberOptions }) {
        await db.query(`INSERT INTO yz.system_settings (key, value, updated_by)
          VALUES ('member_options', $1::jsonb, $2)
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [JSON.stringify(memberOptions), account.id]);
      },
    }, req, res, account);
    if (writing) {
      await enqueueSerial(() => repo.withTransaction({ lockStore: true }, run));
      if (response[0] === 200) await auth.logAudit('member_options_updated', {
        actorRole: 'admin', actorId: account.id, req, detail: { revision: response[1].revision },
      });
    } else await run(pool);
    return jsonOut(res, ...response);
  }

  // --------------------------------------------------------------------------
  // 处理「成员与权限」超管 API (/app/admin/*)
  // --------------------------------------------------------------------------
  async function handleAdminArea(req, res, subPath, account) {
    if (!account?.isAdmin) {
      return jsonOut(res, 403, { ok: false, error: '仅超级管理员可访问成员与权限管理' });
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && (subPath === '/' || subPath === '/index.html')) {
      return sendHtml(res, renderAdminPanelHtml());
    }
    if (req.method === 'GET' && subPath === '/member-options-settings.js') {
      return sendAsset(res, { type: 'text/javascript; charset=utf-8', body: memberOptionsJs });
    }
    if (subPath === '/api/member-options') return handleMemberOptions(req, res, account);
    if (req.method === 'GET' && subPath === '/api/overview') {
      const [accRes, custRes, grantRes, devRes, trialAutoApprove] = await Promise.all([
        pool.query('SELECT * FROM yz.accounts ORDER BY created_at ASC'),
        pool.query('SELECT id, name, payload FROM yz.customers WHERE deleted_at IS NULL AND NOT disabled ORDER BY sort_order ASC'),
        pool.query('SELECT sales_account_id, customer_id FROM yz.sales_customer_grants'),
        pool.query(
          `SELECT p.id, p.device_name, p.paired_at, p.last_used_at, p.session_expires_at, a.display_name AS operator_name
           FROM yz.photo_device_pairings p
           JOIN yz.accounts a ON a.id = p.account_id
           WHERE p.paired_at IS NOT NULL AND p.revoked_at IS NULL AND p.session_expires_at > now()
           ORDER BY p.paired_at DESC`
        ),
        auth.isTrialAutoApproveEnabled(),
      ]);
      const grants = {};
      for (const g of grantRes.rows) {
        (grants[g.sales_account_id] ??= []).push(g.customer_id);
      }
      return jsonOut(res, 200, {
        ok: true,
        trialAutoApprove,
        accounts: accRes.rows.map(auth.formatAccount),
        customers: custRes.rows.map((r) => ({
          id: r.id,
          name: r.name,
          company: r.payload?.company || '',
          createdById: r.payload?.createdById || '',
        })),
        grants,
        devices: devRes.rows.map((d) => ({
          id: d.id,
          deviceName: d.device_name,
          operatorName: d.operator_name,
          pairedAt: d.paired_at,
          lastUsedAt: d.last_used_at,
          expiresAt: d.session_expires_at,
        })),
      });
    }

    if (subPath === '/api/settings/trial-auto-approve' && req.method === 'PUT') {
      const body = JSON.parse((await readBody(req, 4096)) || '{}');
      const next = await auth.setTrialAutoApprove(Boolean(body.enabled), account, req);
      await refreshRoster();
      return jsonOut(res, 200, { ok: true, trialAutoApprove: next });
    }

    const accMatch = /^\/api\/accounts\/([a-f0-9-]{36})$/i.exec(subPath);
    if (accMatch && req.method === 'PUT') {
      const targetId = accMatch[1];
      const body = JSON.parse((await readBody(req, 64_000)) || '{}');
      const displayName = String(body.displayName || '').trim().slice(0, 60);
      if (!displayName) return jsonOut(res, 400, { ok: false, error: '请填写成员显示姓名' });
      const status = ['active', 'pending', 'disabled'].includes(body.status) ? body.status : 'pending';
      const roles = Array.isArray(body.roles) ? body.roles.filter((r) => VALID_ROLES.includes(r)) : [];

      // 防止最后一个超级管理员把自己降权或停用导致系统锁死
      if (targetId === account.id && (status !== 'active' || !roles.includes('admin'))) {
        const otherAdmins = await pool.query(
          `SELECT count(*)::int AS cnt FROM yz.accounts WHERE id <> $1 AND status = 'active' AND 'admin' = ANY(roles)`,
          [account.id]
        );
        if (otherAdmins.rows[0].cnt === 0) {
          return jsonOut(res, 409, { ok: false, error: '不能移除系统最后一个超级管理员权限' });
        }
      }

      const permissions = typeof body.permissions === 'object' && body.permissions ? body.permissions : {};
      const customerIds = Array.isArray(body.customerIds)
        ? body.customerIds.filter((c) => typeof c === 'string' && c.length <= 80)
        : [];

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const upd = await client.query(
          `UPDATE yz.accounts SET display_name = $2, status = $3, roles = $4::text[], permissions = $5::jsonb, updated_at = now()
           WHERE id = $1 RETURNING *`,
          [targetId, displayName, status, roles, JSON.stringify(permissions)]
        );
        if (!upd.rows.length) {
          await client.query('ROLLBACK');
          return jsonOut(res, 404, { ok: false, error: '成员不存在' });
        }
        await client.query('DELETE FROM yz.sales_customer_grants WHERE sales_account_id = $1', [targetId]);
        for (const cid of [...new Set(customerIds)]) {
          await client.query(
            `INSERT INTO yz.sales_customer_grants (sales_account_id, customer_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
            [targetId, cid, account.id]
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
      await refreshRoster();
      await auth.logAudit('admin_account_updated', { actorRole: 'admin', actorId: account.id, targetId, req, detail: { status, roles } });
      return jsonOut(res, 200, { ok: true });
    }

    const devMatch = /^\/api\/devices\/([a-f0-9-]{36})$/i.exec(subPath);
    if (devMatch && req.method === 'DELETE') {
      await pool.query('UPDATE yz.photo_device_pairings SET revoked_at = now() WHERE id = $1', [devMatch[1]]);
      await auth.logAudit('photo_device_revoked', { actorRole: 'admin', actorId: account.id, targetId: devMatch[1], req });
      return jsonOut(res, 200, { ok: true });
    }

    return jsonOut(res, 404, { ok: false, error: '未找到该管理接口' });
  }

  // --------------------------------------------------------------------------
  // 处理业务三端：staff-desk / sales / customer-portal
  // --------------------------------------------------------------------------
  async function handleBusinessArea(req, res, area, rel, url, staffAccount) {
    // 静态页面分发
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (area === 'staff' && (rel === '/' || rel === '/index.html')) return sendHtml(res, staffIndexRaw);
      if (area === 'staff' && rel === '/contracts.html') return sendHtml(res, staffContractsRaw);
      if (area === 'sales' && (rel === '/' || rel === '/index.html' || rel === '/sales.html')) return sendHtml(res, salesHtmlRaw);
      if (area === 'customer' && (rel === '/' || rel === '/index.html')) {
        return sendHtml(res, customerHtmlRaw, 200, { 'referrer-policy': 'no-referrer' });
      }
      if ((area === 'staff' || area === 'customer' || area === 'sales') && rel === '/confirmation-forms.js') {
        return sendAsset(res, { type: 'text/javascript; charset=utf-8', body: confirmationFormsJs });
      }
      if (area === 'staff' && rel === '/order-icons.svg') {
        return sendAsset(res, labStaticMap.get('order-icons.svg'));
      }
    }

    if (area === 'sales' && rel === '/sign.html') {
      return jsonOut(res, 410, { ok: false, error: '请联系销售重新发送客户签署链接' });
    }

    // 1) 客户项目服务确认单手写签署 (/api/project-sign)
    if (area === 'customer' && rel === '/api/project-sign') {
      if (req.method === 'POST') {
        await auth.assertNotLoggedInSalesActingAsCustomer(req, 'project-sign', req.headers['x-view-token'] || '');
        return runDeferredStoreTx(req, res, { lockLab: true }, async (tx) => {
          const store = tx.readStore();
          await confirmationPreview(
            req,
            res,
            url,
            store,
            { page: (_r, s) => sendHtml(res, s), json: tx.deferredJson, readBody },
            {
              save: async (nextStore) => {
                await tx.writeStore(nextStore);
                await auth.logAudit('customer_project_signed', {
                  actorRole: 'customer',
                  targetType: 'order_sign',
                  req,
                  detail: { signKeyPrefix: String(req.headers['x-view-token'] || '').slice(0, 12) },
                });
              },
              ready(order) {
                const context = signatureContext(cachedLab, store, order);
                return signableSnapshot(store, order, context);
              },
            }
          );
        });
      }
      const store = await repo.withTransaction({}, (c) => repo.hydrateStore(c));
      return confirmationPreview(req, res, url, store, { page: (_r, s) => sendHtml(res, s), json: jsonOut, readBody }, {
        save: async () => {},
        ready(order) {
          const context = signatureContext(cachedLab, store, order);
          return signableSnapshot(store, order, context);
        },
      });
    }

    // 2) 组装当前访问者的领域 viewer 对象
    let viewer = null;
    let lookupBody = {};
    const isLookup = rel === '/api/lookup' && req.method === 'POST';
    if (isLookup) {
      lookupBody = JSON.parse((await readBody(req, 8192)) || '{}');
    }

    if (area === 'staff') {
      viewer = {
        role: 'staff',
        id: staffAccount.id,
        name: staffAccount.displayName,
        ...staffAccount.permissions,
      };
    } else if (area === 'sales') {
      const storeSnap = await repo.withTransaction({}, (c) => repo.hydrateStore(c));
      const customerIds = await auth.getSalesCustomerIds(staffAccount, storeSnap.customers);
      viewer = {
        role: 'sales',
        id: staffAccount.id,
        name: staffAccount.displayName,
        phone: staffAccount.phone || '',
        customerIds,
      };
    } else if (area === 'customer') {
      const viewToken = String(req.headers['x-view-token'] || '');
      // 先检查是否为 YQ- 单张质检报告码（实时核验快照，不创建全局客户会话 [P1-3]）
      if ((isLookup && String(lookupBody.code || '').trim().toUpperCase().startsWith('YQ-')) || viewToken.startsWith('qc:')) {
        const handled = await enqueueSerial(async () =>
          reports.handle(req, res, 'customer', rel, null, lookupBody, cachedLab, (n) => saveLab(n), photos)
        );
        if (handled) return;
      }

      if (isLookup) {
        const code = String(lookupBody.code || '').trim();
        const custRes = await pool.query(
          'SELECT id, payload FROM yz.customers WHERE code = $1 AND deleted_at IS NULL AND NOT disabled LIMIT 1',
          [code]
        );
        if (!custRes.rows.length) {
          return jsonOut(res, 400, { ok: false, error: 'invalid_code' });
        }
        const custId = custRes.rows[0].id;
        viewer = { role: 'customer', scope: 'customer', customerId: custId, id: `visitor-${custId}`, canReadBalance: true };
      } else if (viewToken) {
        const custId = await auth.resolveCustomerSession(viewToken);
        if (custId) {
          viewer = { role: 'customer', scope: 'customer', customerId: custId, id: `visitor-${custId}`, canReadBalance: true };
        }
      }

      if (!viewer) {
        return jsonOut(res, isLookup ? 400 : 401, { ok: false, error: isLookup ? 'invalid_code' : 'no_session' });
      }
    }

    if (!viewer || !rel.startsWith('/api/')) {
      return jsonOut(res, 404, { ok: false, error: '未找到该接口' });
    }

    // 3) 销售端对实验订单的操作（标记已发报告 / 发布或更正实验计划）
    if (area === 'sales' && /^\/api\/orders\/lab-[^/]+\/(report-sent|load-plan)$/.test(rel)) {
      return enqueueSerial(async () => {
        let buffered = null;
        await repo.withTransaction({ lockStore: true, lockLab: true }, async (client) => {
          activeTxClient = client;
          try {
            const store = await repo.hydrateStore(client);
            const labBundle = await repo.hydrateLabBundle(client);
            cachedLab = labBundle.lab;
            cachedSubmissions = labBundle.submissions;
            await refreshRoster();
            reports.sync(cachedLab);

            let labUpdated = false;
            const tempReports = reportDesk({
              sellers: sellersRef,
              customers: [],
              initialReports: reports.snapshot(),
              readBody,
              json: (_r, code, body) => {
                buffered = { code, body };
              },
              readStore: () => store,
            });
            await tempReports.handle(
              req,
              res,
              'sales',
              rel,
              viewer,
              {},
              cachedLab,
              (nextLab) => {
                labUpdated = true;
                pendingAsyncCommit = commitLabInTx(client, nextLab, { storeRef: store });
              },
              photos
            );
            if (pendingAsyncCommit) {
              await pendingAsyncCommit;
              pendingAsyncCommit = null;
            } else if (!labUpdated && buffered?.code === 200 && buffered.body?.reportSentAt) {
              // report-sent 更新了 report 快照
              await repo.persistLabBundle(client, {
                lab: cachedLab,
                submissions: cachedSubmissions,
                reports: tempReports.snapshot(),
              });
              reports.sync(cachedLab);
              // 同步已发送状态到常驻 reportDesk
              const targetId = /^\/api\/orders\/(lab-[^/]+)\//.exec(rel)?.[1];
              const snap = tempReports.snapshot().find((o) => o.id === targetId);
              if (snap?.reportSentAt) {
                const live = reports.snapshot().find((o) => o.id === targetId);
                if (live) {
                  live.reportSentAt = snap.reportSentAt;
                  live.reportSentBy = snap.reportSentBy;
                  if (snap.reportFieldsOnly) live.reportFieldsOnly = true;
                }
              }
            }
          } finally {
            activeTxClient = null;
          }
        });
        if (buffered && !res.headersSent) jsonOut(res, buffered.code, buffered.body);
      });
    }

    // 4) 客户在完整客户会话下查看某张质检报告 (/api/qc-report/:id)
    if (area === 'customer' && /^\/api\/qc-report\/[^/]+$/.test(rel)) {
      const handled = await reports.handle(req, res, 'customer', rel, viewer, lookupBody, cachedLab, () => {}, photos);
      if (handled) return;
    }

    // 5) 往来档案读写 (/api/companies, /api/groups, /api/ct/customer, /api/ct/customer-review, /api/ct/pending-customers)
    const isDirRoute = /^\/api\/(companies|groups|ct\/customer|ct\/customer-review|ct\/pending-customers)(?:\/|$)/.test(rel);
    if (isDirRoute) {
      if (req.method === 'GET') {
        const store = await repo.withTransaction({}, (c) => repo.hydrateStore(c));
        const handled = await handleDirectory(req, res, rel, viewer, {
          readStore: () => store,
          writeStore: async () => {},
          readBody,
          json: jsonOut,
        });
        if (handled) return;
      } else {
        let handled = false;
        await runDeferredStoreTx(req, res, {}, async (tx) => {
          handled = await handleDirectory(req, res, rel, viewer, {
            readStore: tx.readStore,
            writeStore: tx.writeStore,
            readBody,
            json: tx.deferredJson,
          });
        });
        if (handled) return;
      }
    }

    // 6) 发票拍照离线 OCR (/api/settlement/invoice-read) 与批量导入上传 (/api/settlement/invoice-import POST)
    //    注意：OCR 在数据库写锁之外执行，写待匹配队列时再获取数据库事务锁！
    if (rel === '/api/settlement/invoice-read' && req.method === 'POST') {
      const tempFinance = financeRoutes({
        readStore: async () => ({}),
        writeStore: async () => {},
        projectRows,
        readBody,
        json: jsonOut,
        ExcelJS,
      });
      return tempFinance(req, res, rel, viewer);
    }

    if (rel === '/api/settlement/invoice-import' && req.method === 'POST') {
      let activeImportTx = null;
      const importFinance = financeRoutes({
        readStore: () =>
          activeImportTx ? activeImportTx.readStore() : repo.withTransaction({}, (c) => repo.hydrateStore(c)),
        writeStore: (nextStore) => {
          if (!activeImportTx) throw new Error('invoice-import write outside transaction');
          return activeImportTx.writeStore(nextStore);
        },
        serial: (fn) => fn(),
        serialImport: (fn) =>
          runDeferredStoreTx(req, res, {}, async (tx) => {
            activeImportTx = tx;
            try {
              await fn();
            } finally {
              activeImportTx = null;
            }
          }),
        projectRows,
        readBody,
        json: (r, code, body) => {
          if (activeImportTx) activeImportTx.deferredJson(r, code, body);
          else jsonOut(r, code, body);
        },
        ExcelJS,
      });
      return importFinance(req, res, rel, viewer);
    }

    // 7) 财务原件查看、Excel 导出与结算查询 GET
    const invImgMatch = /^\/api\/settlement\/invoice-image\/([a-zA-Z0-9_-]+)(?:\/page\/[1-5])?$/.exec(rel);
    const invImpGetMatch = /^\/api\/settlement\/invoice-import\/([a-zA-Z0-9_-]+)(?:\/page\/[1-5])?$/.exec(rel);
    if (
      (req.method === 'GET' && /^\/api\/settlement(?:\/|$)/.test(rel)) ||
      (req.method === 'POST' && ['/api/settlement/commissions.xlsx', '/api/settlement/projects.xlsx', '/api/settlement/opening-preview'].includes(rel))
    ) {
      const includeInvoiceId = invImgMatch?.[1] || invImpGetMatch?.[1] || null;
      const store = await repo.withTransaction({}, (c) => repo.hydrateStore(c, { includeInvoiceId }));
      const roFinance = financeRoutes({
        readStore: () => store,
        writeStore: async () => {},
        serial: (fn) => fn(),
        projectRows,
        readBody,
        json: jsonOut,
        ExcelJS,
        createInvoiceContract: () => ({}),
      });
      return roFinance(req, res, rel, viewer);
    }

    // 8) 客户确认转主单前先过销售同浏览器禁代点防线 ([P0-2])
    if (area === 'customer' && rel === '/api/intake/confirm' && req.method === 'POST') {
      await auth.assertNotLoggedInSalesActingAsCustomer(req, 'intake-confirm');
    }

    // 9) 其余写操作及 businessRoutes (含邀约、登记、客户确认转单+联动实验单、报价、发签、追加/撤销子单、财务记账/双票/提成审核、模板与签名)
    const needsTxWrite =
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      (/^\/api\/(templates|my-signature|settlement|invites|intake|intakes|orders)(?:\/|$)/.test(rel));

    if (needsTxWrite) {
      await refreshRoster();
      const needLabLock = rel === '/api/intake/confirm' || /^\/api\/orders\//.test(rel);
      const needPendingImportBytes = /^\/api\/settlement\/(invoice|collection-invoice)$/.test(rel);
      let handled = false;
      await runDeferredStoreTx(
        req,
        res,
        { lockLab: needLabLock, includeAllPendingImportBytes: needPendingImportBytes },
        async (tx) => {
          const txBiz = createTxBusinessHandler(req, tx);
          handled = await txBiz(req, res, rel, viewer);
          if (handled && area === 'customer' && rel === '/api/intake/confirm') {
            await auth.logAudit('customer_intake_confirmed', { actorRole: 'customer', actorId: viewer.customerId, req });
          }
        }
      );
      if (handled) return;
    }

    // GET 类的 businessRoutes (/api/templates, /api/notification-templates, /api/my-signature, /api/invites)
    if (req.method === 'GET' && /^\/api\/(templates|notification-templates|my-profile|my-signature|invites)(?:\/|$)/.test(rel)) {
      // 文件下载 (?download=intake|confirmation) 直接写二进制流
      const store = await repo.withTransaction({}, (c) => repo.hydrateStore(c));
      const roBiz = businessRoutes({
        readStore: () => store,
        writeStore: async () => {},
        serial: (fn) => fn(),
        projectRows,
        readBody,
        json: jsonOut,
        ExcelJS,
      });
      if (await roBiz(req, res, rel, viewer)) return;
    }

    // 10) 列表、客户查单会话、统计与明细查询
    const store = await repo.withTransaction({}, (c) => repo.hydrateStore(c));
    const isCustomer = viewer.role === 'customer';
    if (isCustomer && !/^\/api\/(?:lookup|session|exit|profile|orders(?:\/[^/]+)?|intake(?:\/(?:confirm|discard))?|qc-report\/[^/]+)$/.test(rel)) {
      return jsonOut(res, 403, { ok: false, error: '该功能仅限内部员工访问' });
    }

    await refreshRoster();
    reports.sync(cachedLab);
    const portalUrl = resolveCustomerPortalUrl(req);

    const scopedOrders = (area === 'sales' ? reports.list(viewer, store.orders) : store.orders.filter((o) => ownsOrder(viewer, o))).map((o) => {
      let item = o;
      if (area === 'sales' && req.headers['x-report-view'] === 'display') {
        item = displayOrder(item, cachedLab);
      }
      item = orderSummary(item, cachedLab, store, viewer, viewer.role === 'staff');
      // 重建对客签署完整 URL，确保服务重启或换域名后原签认链接仍有效
      if (item.sign?.token && item.sign?.version && !item.sign?.revokedAt && !item.signed) {
        const key = projectKey(item.sign);
        if (key) item.signLink = `${portalUrl}?sign=${key}`;
      }
      return item;
    });

    const orders = isCustomer
      ? scopedOrders.map((o) => customerOrder(viewer, o))
      : scopedOrders.map((o) => (o.archive?.at ? { ...o, lifecycle: 'done', lifecycleLabel: '已归档', lifecycleGroup: 'done' } : o));

    if (viewer.role === 'staff') orders.unshift(...staffRows(cachedLab, reports.snapshot(), store));
    if (isCustomer && viewer.scope === 'customer') orders.unshift(...portalRows(reports.snapshot(), viewer.customerId, store.orders));

    const converted = new Map();
    for (const order of store.orders) {
      const id = order.intakeId || order.data?.intakeId;
      if (id && !order.parentOrderId) converted.set(id, order);
    }
    const activeIntakes = (store.intakes || []).filter((i) => {
      if (i.discardedAt || i.revokedAt || i.orderId || i.confirmedAt || i.status === 'converted') return false;
      const order = converted.get(i.id);
      if (order && order.customerId === i.customerId && order.salesId === i.salesId) return false;
      return viewer.role === 'staff' || (isCustomer ? viewer.scope === 'customer' && i.customerId === viewer.customerId : i.salesId === viewer.id);
    });
    const intakes = isCustomer ? activeIntakes.map((i) => customerIntake(viewer, i)) : activeIntakes;
    const balance = () => (isCustomer && viewer.scope === 'customer' ? customerBalance(book(store, projectRows(store)), viewer) : {});
    const isMain = (o) => !(o.analysisParentId || (o.serviceKind === 'analysis' && o.parentOrderId));

    if (rel === '/api/stats') {
      const main = orders.filter(isMain);
      return jsonOut(res, 200, {
        ok: true,
        orders: main.length,
        customers: store.customers.length,
        alerts: 0,
        intakes: intakes.length,
        samples: main.reduce((n, o) => n + (o.samples?.length || 0), 0),
        running: main.filter((o) => o.lifecycleGroup !== 'done').length,
        done: main.filter((o) => o.lifecycleGroup === 'done').length,
      });
    }
    if (rel === '/api/alerts') return jsonOut(res, 200, { ok: true, alerts: [] });

    if (rel === '/api/ct/list') {
      const counts = new Map();
      for (const order of scopedOrders.filter(isMain)) {
        counts.set(order.customerId, (counts.get(order.customerId) || 0) + 1);
      }
      const groups = new Map((store.groups || []).map((g) => [g.id, g]));
      const customers = (store.customers || [])
        .filter((c) => !c.deletedAt && !c.disabled && (area !== 'sales' || viewer.customerIds.includes(c.id)))
        .map((c) => {
          const groupId = c.groupId || (c.groupName ? `group-${c.id}` : '');
          if (groupId && !groups.has(groupId)) groups.set(groupId, { id: groupId, name: c.groupName, company: c.company });
          return {
            ...directoryCustomer(c),
            groupId,
            orderCount: counts.get(c.id) || 0,
            portalUrl,
            portalLink: c.code ? `${portalUrl}?code=${encodeURIComponent(c.code)}` : '',
          };
        });

      if (area === 'sales') {
        return jsonOut(res, 200, {
          ok: true,
          customers,
          salesIdentity: viewer.name,
          salesId: viewer.id,
          portalUrl,
        });
      }
      return jsonOut(res, 200, {
        ok: true,
        directoryRevision: store.directoryRevision || 0,
        customers,
        contracts: store.contracts || [],
        groups: [...groups.values()],
        invoiceContracts: store.invoiceContracts || [],
        invoices: [],
        orders: [],
        payments: [],
        salesOptions: sellersRef.map((s) => s.name),
        portalUrl,
      });
    }

    if (rel === '/api/intakes') return jsonOut(res, 200, { ok: true, intakes });
    if (rel === '/api/orders') return jsonOut(res, 200, { ok: true, orders, intakes, ...balance() });

    const custAccount = isCustomer && store.customers.find((c) => c.id === viewer.customerId);
    if (isCustomer && (isLookup || rel === '/api/session')) {
      const { id, name, company } = custAccount || {};
      const sessionToken = isLookup ? await auth.createCustomerSession(id, req) : String(req.headers['x-view-token'] || '');
      const invitation = isLookup && viewer.scope === 'customer' ? openInvite(store, id, lookupBody.inviteId) : null;
      return jsonOut(res, 200, {
        ok: true,
        token: sessionToken,
        customer: { id, name, company },
        scope: viewer.scope,
        intakes,
        orders,
        invitation,
        ...balance(),
      });
    }
    if (rel === '/api/profile' && custAccount) {
      return jsonOut(res, 200, { ok: true, profile: { org: custAccount.company, name: custAccount.name } });
    }
    if (rel === '/api/exit') {
      await auth.revokeCustomerSession(String(req.headers['x-view-token'] || ''));
      return jsonOut(res, 200, { ok: true });
    }
    const orderRef = /^\/api\/orders\/([^/]+)$/.exec(rel);
    if (orderRef && req.method === 'GET') {
      const found = orders.find((o) => o.id === decodeURIComponent(orderRef[1]));
      if (found) return jsonOut(res, 200, { ok: true, order: found });
    }
    return jsonOut(res, 404, { ok: false, error: '未找到请求的业务接口' });
  }

  // --------------------------------------------------------------------------
  // 处理实验工作台 (/app/lab-oa/*)
  // --------------------------------------------------------------------------
  async function handleLabArea(req, res, subPath, account) {
    const canReviewGrades = Boolean(account.isAdmin || account.roles.includes('reviewer'));
    const viewer = {
      ok: true,
      id: account.id,
      name: account.displayName,
      username: account.displayName,
      role: 'staff',
      canReviewGrades,
      ...account.permissions,
    };

    // 静态文件
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (subPath === '/' || subPath === '/index.html' || subPath === '/review.html') {
        return sendHtml(res, withMemberOptions(subPath === '/review.html' ? labReviewHtml : labHtml, await memberChoices()));
      }
      if (subPath === '/fields.js') {
        const roster = await refreshRoster();
        const dynamicFields = buildProductionLabFields(labRawFields, account.displayName, roster.labStaff, roster.reviewers);
        return sendAsset(res, { type: 'text/javascript; charset=utf-8', body: dynamicFields });
      }
      const assetKey = subPath.slice(1);
      if (labStaticMap.has(assetKey)) return sendAsset(res, labStaticMap.get(assetKey));
      if (subPath === '/api/library-archive.js') return sendAsset(res, labStaticMap.get('library-archive.js'));
    }

    // 生成手机拍照配对码
    if (subPath === '/api/photo-pair/create' && req.method === 'POST') {
      const { code, expiresAt } = await auth.createPhotoPairingCode(account, '实验室拍照手机', req);
      const basePhotoUrl = resolvePublicPhotoUrl(req);
      return jsonOut(res, 200, {
        ok: true,
        code,
        expiresAt,
        photoUrl: basePhotoUrl ? `${basePhotoUrl}?pair=${encodeURIComponent(code)}` : '',
      });
    }

    // 外部库检档案共享接口
    if (subPath === '/api/library-archive') {
      return enqueueSerial(async () => {
        let buffered = null;
        await repo.withTransaction({ lockStore: req.method !== 'GET', lockLab: req.method !== 'GET' }, async (client) => {
          activeTxClient = client;
          if (req.method !== 'GET') {
            activeArchiveDeferredJson = (_r, code, body) => {
              buffered = [code, body];
            };
          }
          try {
            const bundle = await repo.hydrateLabBundle(client);
            cachedLab = bundle.lab;
            cachedSubmissions = bundle.submissions;
            await archive(req, res, viewer);
            if (pendingAsyncCommit) {
              await pendingAsyncCommit;
              pendingAsyncCommit = null;
            }
            if (req.method !== 'GET' && fs.existsSync(archiveJsonFile)) {
              const diskState = JSON.parse(fs.readFileSync(archiveJsonFile, 'utf8'));
              await repo.syncArchiveFromDiskState(client, diskState);
            }
          } finally {
            activeArchiveDeferredJson = null;
            activeTxClient = null;
          }
        });
        if (buffered && !res.headersSent) jsonOut(res, buffered[0], buffered[1]);
      });
    }

    // 照片与细胞计数核对
    if (subPath.startsWith('/api/photo')) {
      req.viewer = viewer;
      const labPath = `/lab${subPath}`;
      if (subPath === '/api/photo-preview' && req.method === 'POST') {
        if (await photos.handle(req, res, labPath, cachedLab, saveLab)) return;
      }
      const handled = await enqueueSerial(async () => {
        let buffered = null;
        const isWrite = req.method === 'POST' && subPath !== '/api/photo';
        if (!isWrite) {
          pendingAsyncCommit = null;
          const h = await photos.handle(req, res, labPath, cachedLab, saveLab);
          if (pendingAsyncCommit) {
            await pendingAsyncCommit;
            pendingAsyncCommit = null;
          }
          return h;
        }
        let h = false;
        await repo.withTransaction({ lockStore: true, lockLab: true }, async (client) => {
          activeTxClient = client;
          activePhotoDeferredJson = (_r, code, body) => {
            buffered = [code, body];
          };
          try {
            const bundle = await repo.hydrateLabBundle(client);
            cachedLab = bundle.lab;
            cachedSubmissions = bundle.submissions;
            h = await photos.handle(req, res, labPath, cachedLab, saveLab);
            if (pendingAsyncCommit) {
              await pendingAsyncCommit;
              pendingAsyncCommit = null;
            }
          } finally {
            activePhotoDeferredJson = null;
            activeTxClient = null;
          }
        });
        if (buffered && !res.headersSent) jsonOut(res, buffered[0], buffered[1]);
        return h;
      });
      if (handled) return;
    }

    if (subPath === '/api/me' && req.method === 'GET') {
      return jsonOut(res, 200, {
        authenticated: true,
        viewer: {
          id: account.id,
          username: account.displayName,
          canReviewGrades,
          reviewLogin: false,
        },
      });
    }

    if (subPath === '/api/review-desk') {
      return jsonOut(res, 403, { ok: false, error: '正式环境已禁用免登演示审核台，请使用具评级审核权限的账号直接确认' });
    }

    if (subPath === '/api/state') {
      if (req.method === 'GET') {
        const bundle = await repo.withTransaction({}, (c) => repo.hydrateLabBundle(c));
        cachedLab = bundle.lab;
        cachedSubmissions = bundle.submissions;
        return jsonOut(res, 200, {
          ok: true,
          state: cachedLab,
          rev: cachedLab.rev,
          editor: cachedLab.editor,
          updatedAt: cachedLab.updatedAt,
          me: { id: viewer.id },
        });
      }
      if (req.method !== 'POST') return jsonOut(res, 405, { ok: false, error: '仅支持 POST 提交' });
      const body = JSON.parse((await readBody(req, 2_500_000)) || '{}');

      return enqueueSerial(async () => {
        let resp = null;
        await repo.withTransaction({ lockStore: true, lockLab: true }, async (client) => {
          activeTxClient = client;
          try {
            const store = await repo.hydrateStore(client);
            const bundle = await repo.hydrateLabBundle(client);
            let lab = syncLabOrders(bundle.lab, store);
            cachedLab = lab;
            cachedSubmissions = bundle.submissions;
            await refreshRoster();
            reports.sync(lab);

            if (body.action === 'edit_samples') {
              const result = editSamples(lab, body, viewer, reports.snapshot());
              if (result.error) {
                resp = [409, { ok: false, error: result.error }];
                return;
              }
              saveLab(result.state);
              if (pendingAsyncCommit) {
                await pendingAsyncCommit;
                pendingAsyncCommit = null;
              }
              resp = [200, { ok: true, rev: cachedLab.rev, state: cachedLab }];
              return;
            }

            const isReview = body.action === 'grade_review';
            if (isReview) {
              if (!canReviewGrades) {
                resp = [403, { ok: false, error: '当前账号无评级审核权限，请联系管理员授权' }];
                return;
              }
              if (body.rev !== lab.rev) {
                resp = [409, { ok: false, error: '记录已更新，请重新核对' }];
                return;
              }
              const targetSample = lab.SAMPLES.find((s) => s.id === body.sampleId);
              if (!mayReview(lab, targetSample, viewer)) {
                resp = [403, { ok: false, error: '提交人不能审核本人提交的样本，请由其他审核人复核' }];
                return;
              }
              const next = reviewScenario(lab, body, viewer);
              if (!next) {
                resp = [409, { ok: false, error: '样本资料尚未齐全或状态已变更，请刷新核对' }];
                return;
              }
              const submitterId =
                targetSample?.st?.dissoc?.submittedById ||
                targetSample?.st?.dissoc?.by ||
                'unknown-submitter';
              const finalState = recordOperationStarts(lab, next, viewer);
              await commitLabInTx(client, finalState, {
                storeRef: store,
                gradeAudit: {
                  orderId: targetSample.oid,
                  sampleId: targetSample.id,
                  grade: String(body.grade || '').trim().toUpperCase(),
                  submitterId: submitterId === viewer.id ? `${submitterId}` : submitterId,
                  reviewerId: viewer.id,
                  reviewerName: viewer.name,
                },
              });
              resp = [200, { ok: true, rev: cachedLab.rev, state: cachedLab }];
              return;
            }

            if (body.baseState && body.baseState.rev !== lab.rev) {
              resp = [409, { ok: false, error: 'version_conflict' }];
              return;
            }
            const draft = previewDraft(lab, body, { viewer });
            if (!draft) {
              resp = [409, { ok: false, error: '内容校验未通过或已被其他窗口修改，请刷新后重试' }];
              return;
            }
            const withStarts = recordOperationStarts(lab, draft, viewer);
            saveLab(withStarts);
            if (pendingAsyncCommit) {
              await pendingAsyncCommit;
              pendingAsyncCommit = null;
            }
            resp = [200, { ok: true, rev: cachedLab.rev, state: cachedLab }];
          } finally {
            activeTxClient = null;
          }
        });
        if (resp && !res.headersSent) jsonOut(res, resp[0], resp[1]);
      });
    }

    if (subPath === '/api/order-record') {
      const labView = (st) => ({
        rev: st.rev,
        orders: st.ORDERS.map(({ id, no, arch, actualStartedAt }) => ({
          id,
          no,
          arch,
          actualStartedAt,
          notice: st.LOADPLAN.find((p) => p.orderId === id)?.notice,
        })),
      });
      if (req.method === 'GET') {
        const bundle = await repo.withTransaction({}, (c) => repo.hydrateLabBundle(c));
        cachedLab = bundle.lab;
        return jsonOut(res, 200, { ok: true, ...labView(cachedLab), canWrite: true });
      }
      if (req.method !== 'POST') return jsonOut(res, 405, { ok: false, error: '仅支持 POST' });
      const input = JSON.parse((await readBody(req, 32_000)) || '{}');
      return enqueueSerial(async () => {
        let resp = null;
        await repo.withTransaction({ lockStore: true, lockLab: true }, async (client) => {
          const store = await repo.hydrateStore(client);
          const bundle = await repo.hydrateLabBundle(client);
          const result = changeRecord(bundle.lab, input, viewer);
          if (!result.state) {
            resp = [result.status, result.body];
            return;
          }
          await commitLabInTx(client, result.state, { storeRef: store });
          resp = [200, { ok: true, ...result.body, ...labView(cachedLab), canWrite: true, state: cachedLab }];
        });
        if (resp && !res.headersSent) jsonOut(res, resp[0], resp[1]);
      });
    }

    return jsonOut(res, 404, { ok: false, error: '未找到该实验台接口' });
  }

  // --------------------------------------------------------------------------
  // 处理云端共享表格 (/app/gridsheet/*)
  // --------------------------------------------------------------------------
  async function handleGridsheetArea(req, res, subPath, account) {
    const viewer = {
      id: account.id,
      name: account.displayName,
      role: 'staff',
      ...account.permissions,
    };

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (subPath === '/' || subPath === '/index.html' || /^\/d\/[\w-]+\/?$/.test(subPath)) {
        return sendHtml(res, withMemberOptions(gridsheetFiles.get('index.html').body, await memberChoices()));
      }
      const assetKey = subPath.slice(1);
      if (gridsheetFiles.has(assetKey)) return sendAsset(res, gridsheetFiles.get(assetKey));
      if (subPath === '/order-panel.js') return sendAsset(res, labStaticMap.get('order-panel.js'));
      if (subPath === '/api/library-archive.js') return sendAsset(res, labStaticMap.get('library-archive.js'));
    }

    if (subPath === '/api/library-archive') {
      return handleLabArea(req, res, subPath, account);
    }

    if (subPath.startsWith('/api/')) {
      const gridPath = `/gridsheet${subPath}`;
      if (req.method === 'GET') {
        const [books, labBundle] = await repo.withTransaction({}, (c) =>
          Promise.all([repo.hydrateBooks(c), repo.hydrateLabBundle(c)])
        );
        cachedLab = labBundle.lab;
        const api = workbookApi(books, readBody, { get: () => cachedLab, commit: () => {} });
        return api(req, res, gridPath, (b) => jsonOut(res, 200, b), jsonOut);
      }

      // 写入工作簿或与实验台双向同步：在单一 PostgreSQL 事务中原子落盘
      return enqueueSerial(async () => {
        let resp = null;
        await repo.withTransaction({ lockStore: subPath === '/api/sync', lockLab: subPath === '/api/sync' }, async (client) => {
          const books = await repo.hydrateBooks(client);
          if (req.method === 'POST' && subPath !== '/api/sync' && books.size >= 30) {
            resp = { kind: 'json', code: 409, body: { error: { code: 'conflict', message: '工作簿数量已达上限' } } };
            return;
          }
          let syncedLab = null;
          if (subPath === '/api/sync') {
            const bundle = await repo.hydrateLabBundle(client);
            cachedLab = bundle.lab;
            cachedSubmissions = bundle.submissions;
          }
          const api = workbookApi(books, readBody, {
            get: () => cachedLab,
            commit: (nextLab) => {
              syncedLab = nextLab;
            },
          });
          await api(
            req,
            res,
            gridPath,
            (body) => {
              resp = { kind: 'json', code: 200, body };
            },
            (_r, code, body) => {
              resp = { kind: 'json', code, body };
            },
            () => {
              resp = { kind: 'empty', code: 204 };
            }
          );

          if (resp && (resp.code === 200 || resp.code === 204)) {
            await repo.persistBooks(client, books);
            if (syncedLab) {
              await commitLabInTx(client, syncedLab, { fromSheet: true });
            }
          }
        });
        if (resp && !res.headersSent) {
          if (resp.kind === 'empty') res.writeHead(204).end();
          else jsonOut(res, resp.code, resp.body);
        }
      });
    }

    return jsonOut(res, 404, { ok: false, error: '未找到该云表资源' });
  }

  // --------------------------------------------------------------------------
  // 处理 Index 台账 (/app/index-ledger/*) & 独立外送表 (/app/outsource/*)
  // --------------------------------------------------------------------------
  async function handleIndexLedgerArea(req, res, subPath, account) {
    if ((req.method === 'GET' || req.method === 'HEAD') && (subPath === '/' || subPath === '/index.html')) {
      return sendHtml(res, cleanIndexLedgerHtml);
    }
    if (subPath === '/api/library-archive') {
      return handleLabArea(req, res, subPath, account);
    }
    if (subPath === '/api/register-state') {
      const viewer = {
        id: account.id,
        canReadRegister: account.permissions.canReadRegister,
        canWriteRegister: account.permissions.canWriteRegister,
      };
      if (req.method === 'GET') {
        const current = await repo.withTransaction({}, (c) => repo.hydrateRegister(c, 'local-catalogue'));
        const handler = registerRoute({
          dataset: 'local-catalogue',
          read: async () => ({ registers: { 'local-catalogue': current } }),
          transaction: async () => null,
          readBody,
          json: jsonOut,
        });
        return handler(req, res, viewer);
      }
      return enqueueSerial(async () => {
        let resp = null;
        await repo.withTransaction({ lockStore: true }, async (client) => {
          const current = await repo.hydrateRegister(client, 'local-catalogue');
          const fakeStore = { registers: { 'local-catalogue': current } };
          const handler = registerRoute({
            dataset: 'local-catalogue',
            read: async () => fakeStore,
            transaction: async (fn) => {
              const updated = fn(fakeStore);
              if (updated) {
                await repo.persistRegister(client, 'local-catalogue', updated);
              }
              return updated;
            },
            readBody,
            json: (_r, code, body) => {
              resp = [code, body];
            },
          });
          await handler(req, res, viewer);
        });
        if (resp && !res.headersSent) jsonOut(res, resp[0], resp[1]);
      });
    }
    return jsonOut(res, 404, { ok: false, error: '未找到该台账接口' });
  }

  async function handleOutsourceArea(req, res, subPath, account) {
    if ((req.method === 'GET' || req.method === 'HEAD') && (subPath === '/' || subPath === '/index.html')) {
      return sendHtml(res, outsourceHtmlRaw);
    }
    if (subPath === '/api/fields' && req.method === 'GET') {
      return jsonOut(res, 200, { ok: true, products: outsourceProducts, fields: historyFields, groups: [{ k: 'records', n: '外送记录' }] });
    }
    if (subPath === '/api/library-archive' && req.method === 'GET') {
      return handleLabArea(req, res, subPath, { ...account, permissions: { ...account.permissions, canWriteArchive: false } });
    }
    if (subPath === '/api/records') {
      const viewer = {
        id: account.id,
        canReadRecords: account.permissions.canReadRecords,
        canWriteRecords: account.permissions.canWriteRecords,
      };
      if (req.method === 'GET') {
        const current = await repo.withTransaction({}, (c) => repo.hydrateOutsource(c, 'default'));
        const handler = recordsRoute({
          products: outsourceProducts,
          read: async () => current,
          transaction: async () => null,
          readBody,
          json: jsonOut,
        });
        return handler(req, res, viewer);
      }
      return enqueueSerial(async () => {
        let resp = null;
        await repo.withTransaction({ lockStore: true }, async (client) => {
          const current = await repo.hydrateOutsource(client, 'default');
          const handler = recordsRoute({
            products: outsourceProducts,
            read: async () => current,
            transaction: async (fn) => {
              const rev = fn(current);
              if (rev != null) {
                await repo.persistOutsource(client, 'default', current);
              }
              return rev;
            },
            readBody,
            json: (_r, code, body) => {
              resp = [code, body];
            },
          });
          await handler(req, res, viewer);
        });
        if (resp && !res.headersSent) jsonOut(res, resp[0], resp[1]);
      });
    }
    return jsonOut(res, 404, { ok: false, error: '未找到该外送表接口' });
  }

  // --------------------------------------------------------------------------
  // 主工作台 HTTP 服务 (yunzhun-workbench)
  // --------------------------------------------------------------------------
  const mainServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = url.pathname;

      // 兼容本机直连测试时可能带上的 /yunzhun-workbench 前缀
      if (pathname === `/${appId}` || pathname.startsWith(`/${appId}/`)) {
        pathname = pathname.slice(appId.length + 1) || '/';
      }

      if (pathname === '/.well-known/catsco-app.json' && (req.method === 'GET' || req.method === 'HEAD')) {
        return jsonOut(res, 200, { contract: 'catsco.artifact-identity.v1', app_id: appId });
      }
      if (pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        await pool.query('SELECT 1');
        return jsonOut(res, 200, { ok: true, app: appId, db: 'connected' });
      }

      // 公开免 CatsCo 登录通道：客户门户 (/app/customer-portal/* 或 /customer/*)
      if (pathname === '/app/customer-portal') {
        res.writeHead(302, { location: `customer-portal/${url.search}` });
        return res.end();
      }
      if (pathname.startsWith('/app/customer-portal/') || pathname.startsWith('/customer/')) {
        const sub = pathname.startsWith('/app/customer-portal/')
          ? pathname.slice('/app/customer-portal'.length)
          : pathname.slice('/customer'.length);
        return await handleBusinessArea(req, res, 'customer', sub || '/', url, null);
      }

      const isDataOrAssetReq = (p) =>
        p.includes('/api/') || /\.(?:js|mjs|css|json|png|jpg|jpeg|webp|svg|pdf|xlsx|ico)$/i.test(p);

      // 其余所有内部路径均强制校验 CatsCo 登录态与员工授权状态
      const staffAuth = await auth.resolveStaffAccount(req, appId);
      if (!staffAuth.authenticated || !staffAuth.account) {
        if (isDataOrAssetReq(pathname)) {
          return jsonOut(res, 401, { ok: false, error: '请先登录 CatsCo 员工账号' });
        }
        return sendHtml(res, renderLoginGateHtml({ appTitle: '云准工作台', gatewayError: staffAuth.gatewayError }), 200);
      }

      const account = staffAuth.account;

      // 一次性初始化超管口令认领接口
      if ((pathname === '/api/bootstrap-claim' || pathname.endsWith('/api/bootstrap-claim')) && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 4096)) || '{}');
        await auth.claimBootstrapAdmin(account, body.token, req);
        return jsonOut(res, 200, { ok: true });
      }

      const allowedApps = visibleAppsForAccount(account);
      if (account.status !== 'active' || allowedApps.length === 0) {
        if (isDataOrAssetReq(pathname)) {
          return jsonOut(res, 403, { ok: false, error: '当前账号尚未开通工作台角色权限，请联系管理员' });
        }
        const adminCheck = await pool.query(
          `SELECT EXISTS (SELECT 1 FROM yz.accounts WHERE status = 'active' AND 'admin' = ANY(roles)) AS has_admin`
        );
        const canClaim = !adminCheck.rows[0].has_admin && bootstrapTokenPath && fs.existsSync(bootstrapTokenPath);
        return sendHtml(res, renderPendingApprovalHtml({ account, canClaimBootstrap: Boolean(canClaim) }), 200);
      }

      // 控制台壳静态文件（右上角直出当前登录 CatsCo 账号徽标）
      if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname === '/index.html')) {
        return sendHtml(res, renderConsoleIndexForAccount(consoleIndexRaw, account));
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/shell.js') {
        return sendAsset(res, { type: 'text/javascript; charset=utf-8', body: consoleShellRaw });
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/apps.js') {
        const appsJs = `export const APPS=${JSON.stringify(allowedApps)};export const appById=id=>APPS.find(a=>a.id===id)||null;`;
        return sendAsset(res, { type: 'text/javascript; charset=utf-8', body: appsJs });
      }
      if (pathname === '/api/me' && req.method === 'GET') {
        return jsonOut(res, 200, { ok: true, account, apps: allowedApps });
      }

      // 分发 /app/<module>/*
      const appMatch = /^\/app\/([a-z0-9-]+)(\/.*)?$/.exec(pathname);
      if (appMatch) {
        const [, modId, rawSub] = appMatch;
        if (!rawSub) {
          res.writeHead(302, { location: `${modId}/${url.search}` });
          return res.end();
        }
        if (!allowedApps.some((a) => a.id === modId)) {
          return jsonOut(res, 403, { ok: false, error: '当前账号无权访问该模块' });
        }

        if (['lab-oa', 'gridsheet'].includes(modId) && rawSub === '/api/member-choices' && req.method === 'GET') {
          return jsonOut(res, 200, { ok: true, choices: await memberChoices() });
        }
        if (modId === 'admin') return await handleAdminArea(req, res, rawSub, account);
        if (modId === 'staff-desk') return await handleBusinessArea(req, res, 'staff', rawSub, url, account);
        if (modId === 'sales') return await handleBusinessArea(req, res, 'sales', rawSub, url, account);
        if (modId === 'lab-oa') return await handleLabArea(req, res, rawSub, account);
        if (modId === 'gridsheet') return await handleGridsheetArea(req, res, rawSub, account);
        if (modId === 'index-ledger') return await handleIndexLedgerArea(req, res, rawSub, account);
        if (modId === 'outsource') return await handleOutsourceArea(req, res, rawSub, account);
      }

      return jsonOut(res, 404, { ok: false, error: '页面不存在' });
    } catch (err) {
      if (!err.status) console.error('[yunzhun-workbench-err]', req.method, req.url, err.message);
      if (!res.headersSent) {
        const code = err.status || (err instanceof SyntaxError ? 400 : 409);
        jsonOut(res, code, { ok: false, error: err.message || '请求处理失败' });
      } else {
        res.end();
      }
    }
  });

  // --------------------------------------------------------------------------
  // 独立实验室手机拍照 HTTP 服务 (yunzhun-lab-photos)
  // --------------------------------------------------------------------------
  const photoServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = url.pathname;
      if (pathname === `/${photoAppId}` || pathname.startsWith(`/${photoAppId}/`)) {
        pathname = pathname.slice(photoAppId.length + 1) || '/';
      }

      if (pathname === '/.well-known/catsco-app.json' && (req.method === 'GET' || req.method === 'HEAD')) {
        return jsonOut(res, 200, { contract: 'catsco.artifact-identity.v1', app_id: photoAppId });
      }
      if (pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        return jsonOut(res, 200, { ok: true, app: photoAppId });
      }

      // 兑换 6 位一次性手机配对码
      if (pathname === '/api/photo-pair/redeem' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 4096)) || '{}');
        const { sessionToken, maxAgeSec, operatorName } = await auth.redeemPhotoPairingCode(body.code, body.deviceName, req);
        const isSecure =
          req.headers['x-forwarded-proto'] === 'https' ||
          String(req.headers.host || '').includes('catsco.');
        res.setHeader(
          'set-cookie',
          `yz_photo_device=${encodeURIComponent(sessionToken)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax${isSecure ? '; Secure' : ''}`
        );
        return jsonOut(res, 200, { ok: true, operatorName });
      }

      // 双模鉴权：CatsCo 实验员登录态 或 已配对设备 Cookie
      const op = await auth.resolvePhotoOperator(req);
      if (!op.ok || !op.account) {
        if (pathname.startsWith('/api/') || /\.(?:js|mjs|css|json|png|jpg|jpeg|webp|svg|ico)$/i.test(pathname)) {
          return jsonOut(res, 401, { ok: false, error: '拍照设备未绑定或登录已过期，请先输入配对码' });
        }
        return sendHtml(res, renderPhotoPairGateHtml(), 200);
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname === '/index.html')) {
        return sendAsset(res, labStaticMap.get('photos.html'));
      }
      if (req.method === 'GET' && pathname === '/order-icons.svg') {
        return sendAsset(res, labStaticMap.get('order-icons.svg'));
      }

      if (pathname.startsWith('/api/photo')) {
        return await handleLabArea(req, res, pathname, op.account);
      }

      return jsonOut(res, 404, { ok: false, error: '未找到拍照页面或接口' });
    } catch (err) {
      if (!err.status) console.error('[yunzhun-workbench-err]', req.method, req.url, err.message);
      if (!res.headersSent) {
        const code = err.status || (err instanceof SyntaxError ? 400 : 400);
        jsonOut(res, code, { ok: false, error: err.message || '拍照服务处理失败' });
      } else {
        res.end();
      }
    }
  });

  // --------------------------------------------------------------------------
  // 独立对客服务页 HTTP 服务 (yunzhun-customer-portal)
  // 仅承载免 CatsCo 登录的客户查单、填单确认、服务确认单签署与质检报告核验，物理隔离一切内部入口
  // --------------------------------------------------------------------------
  const portalServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = url.pathname;
      if (pathname === `/${portalAppId}` || pathname.startsWith(`/${portalAppId}/`)) {
        pathname = pathname.slice(portalAppId.length + 1) || '/';
      }

      if (pathname === '/.well-known/catsco-app.json' && (req.method === 'GET' || req.method === 'HEAD')) {
        return jsonOut(res, 200, { contract: 'catsco.artifact-identity.v1', app_id: portalAppId });
      }
      if (pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        return jsonOut(res, 200, { ok: true, app: portalAppId });
      }

      return await handleBusinessArea(req, res, 'customer', pathname || '/', url, null);
    } catch (err) {
      if (!err.status) console.error('[yunzhun-customer-portal-err]', req.method, req.url, err.message);
      if (!res.headersSent) {
        const code = err.status || (err instanceof SyntaxError ? 400 : 409);
        jsonOut(res, code, { ok: false, error: err.message || '客户页请求处理失败' });
      } else {
        res.end();
      }
    }
  });

  async function close() {
    await Promise.all([
      new Promise((r) => (mainServer.listening ? mainServer.close(r) : r())),
      new Promise((r) => (photoServer.listening ? photoServer.close(r) : r())),
      new Promise((r) => (portalServer.listening ? portalServer.close(r) : r())),
    ]);
    await pool.end();
  }

  return {
    pool,
    repo,
    auth,
    mainServer,
    photoServer,
    portalServer,
    bootstrapTokenPath,
    close,
  };
}

// 直接作为 CLI 生产启动入口运行
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '127.0.0.1';
  const mainPort = Number(process.env.PORT || 18910);
  const photoPort = Number(process.env.PHOTO_PORT || 18911);
  const portalPort = Number(process.env.PORTAL_PORT || 18912);

  const workbench = await createProductionWorkbench();
  await new Promise((resolve, reject) => {
    workbench.mainServer.once('error', reject);
    workbench.mainServer.listen(mainPort, host, resolve);
  });
  await new Promise((resolve, reject) => {
    workbench.photoServer.once('error', reject);
    workbench.photoServer.listen(photoPort, host, resolve);
  });
  await new Promise((resolve, reject) => {
    workbench.portalServer.once('error', reject);
    workbench.portalServer.listen(portalPort, host, resolve);
  });

  console.log(
    `[yunzhun-workbench] main listening on http://${host}:${mainPort} (photo :${photoPort}, customer-portal :${portalPort})`
  );

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, async () => {
      console.log(`[yunzhun-workbench] received ${sig}, shutting down gracefully...`);
      await workbench.close();
      process.exit(0);
    });
  }
}
