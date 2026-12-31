import { APPS as catalogue } from './apps.js';

const stage = document.getElementById('stage');
const tabs = document.getElementById('tabs');
const header = document.querySelector('header.top');
const APPS = catalogue.filter(a => a.id !== 'mail-archive');
const appById = id => APPS.find(a => a.id === id);
const orderViews = new Set(['lab-oa', 'gridsheet', 'index-ledger']);
const labContext = document.getElementById('labContext');
const linkedNo = document.getElementById('linkedNo');
let jump = null;
document.getElementById('backToOrder').onclick = () => document.getElementById('tab-lab-oa').click();

const LS = 'yunzhun.console.v2';
let state = { app: 'lab-oa' };
let staffSection = '';
let qcSheet = false;

function load() {
  try {
    const raw = localStorage.getItem(LS);
    if (raw) {
      const o = JSON.parse(raw);
      if (o?.app === 'mail-archive') { state.app = 'gridsheet'; qcSheet = true; }
      else if (o && appById(o.app)) state.app = o.app;
    }
  } catch { /* 存不上就用默认 */ }
  if (!appById(state.app)) state.app = APPS[0].id;
}

function save() {
  try { localStorage.setItem(LS, JSON.stringify(state)); } catch {}
}

function addTab(app) {
  const b = document.createElement('button');
  b.type = 'button';
  b.id = 'tab-' + app.id;
  b.setAttribute('role', 'tab');
  b.setAttribute('aria-controls', 'stage');
  b.textContent = app.name;
  b.title = app.desc;
  b.addEventListener('click', () => {
    if (b.getAttribute('aria-selected') === 'true') return;
    state.app = app.id;
    staffSection = '';
    qcSheet = false;
    save();
    syncHash(true);
    paintTabs();
    paintStage();
  });
  tabs.appendChild(b);
}

APPS.forEach(addTab);
tabs.addEventListener('keydown', e => {
  const items = Array.from(tabs.children);
  const i = items.indexOf(e.target);
  const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: items.length - 1 }[e.key];
  if (i < 0 || !Number.isInteger(next)) return;
  e.preventDefault();
  const button = items[(next + items.length) % items.length];
  button.focus();
  button.click();
});

function paintTabs() {
  header.hidden = state.app === 'sales' && !!kept.get('sales')?.signing;
  if (orderViews.has(state.app) && state.app !== jump?.target) jump = null;
  labContext.hidden = state.app !== jump?.target;
  linkedNo.textContent = jump?.no || '';
  const current = 'tab-' + state.app;
  stage.setAttribute('aria-labelledby', current);
  for (const b of tabs.children) {
    const active = b.id === current;
    b.setAttribute('aria-selected', String(active));
    b.tabIndex = active ? 0 : -1;
    if (active) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

const KEEP = new Set(['staff-desk', 'sales', 'outsource', ...orderViews]);
const kept = new Map();

// Forward explicit internal jumps only, without storing order data in URLs or browser storage.
function deliverFocus(view) {
  if (!view?.focus || view.loading || view.frame.hidden) return;
  view.frame.contentWindow.postMessage(view.focus, location.origin);
  view.focus = null;
}
window.addEventListener('message', event => {
  const msg = event.data, active = kept.get(state.app), source = active?.frame;
  if (event.origin !== location.origin || !source || event.source !== source.contentWindow || source.hidden) return;
  if (state.app === 'sales' && msg?.type === 'yunzhun-signature-pad' && typeof msg.expanded === 'boolean') {
    active.signing = msg.expanded;
    header.hidden = active.signing;
    return;
  }
  if (msg?.type !== 'yunzhun-open-order' || msg.target === state.app || !appById(msg.target)) return;
  const internal = orderViews.has(state.app) && orderViews.has(msg.target);
  const dispatch = (state.app === 'lab-oa' && msg.target === 'outsource') || (state.app === 'outsource' && msg.target === 'lab-oa');
  if (!internal && !dispatch) return;
  const valid = value => typeof value === 'string' && value.trim() && value.length <= 160 && !/[\x00-\x1f]/.test(value);
  if (!valid(msg.no) || !Array.isArray(msg.refs) || !msg.refs.every(valid)) return;
  jump = state.app === 'lab-oa' ? {target:msg.target,no:msg.no.trim()} : null;
  document.getElementById('tab-' + msg.target).click();
  const view = kept.get(msg.target);
  view.focus = {type:'yunzhun-focus-order',no:msg.no.trim(),refs:[...new Set(msg.refs.map(v => v.trim()))]};
  deliverFocus(view);
});

function paintStage() {
  const app = appById(state.app);
  for (const child of Array.from(stage.children)) {
    const mine = Array.from(kept.values()).some(k => k.frame === child || k.loading === child);
    if (mine) child.hidden = true;
    else child.remove();
  }
  if (!app) return;
  const k = kept.get(app.id);
  if (k && k.frame) {
    k.frame.hidden = false;
    if (app.id === 'staff-desk' && staffSection && !k.loading) k.frame.contentWindow.location.hash = staffSection;
    if (app.id === 'gridsheet' && qcSheet && !k.loading) k.frame.contentWindow.location.hash = 'qc';
    if (k.loading) k.loading.hidden = false;
    k.frame.contentWindow?.postMessage({type:'yunzhun-resume'},location.origin);
    deliverFocus(k);
    return;
  }

  /* 先摆一个占位。iframe 从点开到真正画出页面有一段空窗：
     要等 HTML 走完隧道、再等它自己拉数据。这段空窗以前是一片纯白，
     看起来像点坏了。这里给一句「正在打开」+ 一条细进度条。 */
  const loading = document.createElement('div');
  loading.className = 'stage-loading';
  loading.innerHTML =
    '<div class="sl-t">正在打开 ' + app.name + '</div>' +
    '<div class="sl-bar"><i></i></div>';
  stage.appendChild(loading);

  const f = document.createElement('iframe');
  /* 同源子路径，cookie 与接口都正常。
     allow-modals 让它自己的确认框能用；allow-downloads 让导出 CSV 能落盘。 */
  f.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin allow-popups allow-modals allow-downloads');
  f.setAttribute('allow', 'clipboard-write');
  f.title = app.name;
  /* 一律走 /app/<id>/。入口文件（entry）由服务端在转发时换掉，
     前端别再拼一次 —— 拼成绝对路径会打到控制台根，落到壳页上，
     iframe 里就会出现「再套一层自己」的空白。 */
  const start = app.id === 'staff-desk' ? '#' + (staffSection || 'summary') :
    app.id === 'gridsheet' && qcSheet ? '#qc' : (app.start || '');
  f.src = 'app/' + (app.frameId || app.id) + '/' + start;
  f.addEventListener('load', () => {
    /* 加载完才撤占位，避免先闪一下白再出内容 */
    loading.remove();
    const current=kept.get(app.id);
    if (current?.frame===f && current.loading===loading) current.loading=null;
    if (current?.frame === f && current.signing) {
      current.signing = false;
      if (state.app === app.id) header.hidden = false;
    }
    f.classList.add('ready');
    deliverFocus(current);
  });
  if (KEEP.has(app.id)) kept.set(app.id, { frame: f, loading });
  stage.appendChild(f);
}

/* 地址栏 hash 记住当前页，收藏或刷新都能回到同一页 */
function applyHash() {
  let h = (location.hash || '').replace(/^#\/?/, '');
  staffSection = h === 'staff-desk/templates' ? 'templates' : '';
  qcSheet = h === 'mail-archive' || h === 'gridsheet/qc';
  if (qcSheet) h = 'gridsheet';
  if (staffSection) h = 'staff-desk';
  if (!h) return false;
  if (!appById(h)) return false;
  state.app = h;
  return true;
}

function syncHash(push = false) {
  const next = '#/' + state.app + (staffSection ? '/' + staffSection : qcSheet ? '/qc' : '');
  if (location.hash !== next) {
    if (push) history.pushState(null, '', next);
    else history.replaceState(null, '', next);
  }
}

window.addEventListener('hashchange', () => {
  if (applyHash()) {
    save();
    syncHash();
    paintTabs();
    paintStage();
  }
});

/* ---------- 启动 ---------- */
if (!applyHash()) load();
syncHash();
paintTabs();
paintStage();
