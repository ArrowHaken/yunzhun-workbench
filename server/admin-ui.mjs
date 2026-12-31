/**
 * 云准工作台 —— 正式身份门页、「成员与权限」超管页面 & 实验室手机拍照配对页面
 * 零外部 CDN 依赖（严格符合 CatsCo Artifact script-src 'self' 'unsafe-inline' CSP 规范）。
 */

function escHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderLoginGateHtml({ appTitle = '云准 · 工作台', gatewayError = false } = {}) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>需要登录 · ${escHtml(appTitle)}</title>
<style>
:root{--ink:#18241f;--ink2:#35443d;--mut:#64756c;--line:#dce5df;--acc:#1d5b45;--bg:#f4f7f5}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--ink);font-family:"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif;padding:20px}
.card{width:min(440px,100%);background:#fff;border:1px solid var(--line);border-radius:14px;padding:28px 26px;box-shadow:0 12px 32px rgba(20,40,30,.05)}
h1{margin:0 0 8px;font-size:18px;font-weight:600}
p{margin:0 0 10px;font-size:13.5px;line-height:1.75;color:var(--ink2)}
.sub{font-size:12.5px;color:var(--mut)}
.btn{display:block;width:100%;margin-top:16px;padding:11px 16px;border-radius:8px;border:1px solid var(--acc);background:var(--acc);color:#fff;font:inherit;font-size:14px;font-weight:500;text-align:center;text-decoration:none;cursor:pointer}
.btn.sec{background:#fff;color:var(--ink);border-color:var(--line);margin-top:10px}
.warn{background:#fff8eb;border:1px solid #f0d59c;color:#8a5300;padding:10px 12px;border-radius:8px;font-size:12.5px;margin-bottom:12px}
</style>
</head>
<body>
<div class="card">
  <h1>请使用 CatsCo 员工账号登录</h1>
  ${gatewayError ? '<div class="warn">网关身份校验暂时连接超时，请点击下方按钮重试。</div>' : ''}
  <p>${escHtml(appTitle)}仅对已授权的云准内部成员开放。若你正在 CatsCo 侧边栏中打开本页面，请点击右上角「在新页面打开」完成身份握手，或先登录 CatsCo。</p>
  <p class="sub">外部客户查询订单或签署确认单，请直接使用销售发送的专属查单/签认链接访问客户门户。</p>
  <button class="btn" type="button" id="loginBtn">登录 / 确认 CatsCo 身份</button>
  <button class="btn sec" type="button" onclick="location.reload()">我已登录，刷新重试</button>
</div>
<script>
document.getElementById('loginBtn').onclick = function () {
  var inFrame = false;
  try { inFrame = window.self !== window.top; } catch (e) { inFrame = true; }
  if (inFrame) {
    window.open(location.href, '_blank', 'noopener');
    return;
  }
  var appMatch = /^\\/([a-z][a-z0-9_-]{0,47})(?:\\/|$)/.exec(location.pathname);
  if (appMatch && (location.hostname.endsWith('catsco.cc') || location.hostname.endsWith('catsco.cn'))) {
    location.href = '/_auth/start?app=' + encodeURIComponent(appMatch[1]) + '&next=' + encodeURIComponent(location.pathname + location.search);
  } else {
    location.reload();
  }
};
</script>
</body>
</html>`;
}

export function renderPendingApprovalHtml({ account, canClaimBootstrap = false }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>等待开通权限 · 云准工作台</title>
<style>
:root{--ink:#18241f;--ink2:#35443d;--mut:#64756c;--line:#dce5df;--acc:#1d5b45;--bg:#f4f7f5}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--ink);font-family:"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif;padding:20px}
.card{width:min(460px,100%);background:#fff;border:1px solid var(--line);border-radius:14px;padding:28px 26px;box-shadow:0 12px 32px rgba(20,40,30,.05)}
h1{margin:0 0 8px;font-size:18px;font-weight:600}
p{margin:0 0 12px;font-size:13.5px;line-height:1.75;color:var(--ink2)}
.badge{background:#eef5f1;border:1px solid #cde0d6;border-radius:8px;padding:12px 14px;font-size:13px;margin:14px 0}
.badge div{margin:3px 0}
.btn{width:100%;margin-top:12px;padding:10px 16px;border-radius:8px;border:1px solid var(--acc);background:var(--acc);color:#fff;font:inherit;font-size:13.5px;font-weight:500;cursor:pointer}
.claim{margin-top:18px;padding-top:16px;border-top:1px dashed var(--line)}
input{width:100%;height:38px;padding:0 12px;border:1px solid var(--line);border-radius:8px;font:inherit;margin-top:8px}
.err{color:#b42318;font-size:12.5px;margin-top:8px}
</style>
</head>
<body>
<div class="card">
  <h1>${account.status === 'disabled' ? '账号已被停用' : '已登记访问申请，等待管理员授权'}</h1>
  <p>${account.status === 'disabled' ? '当前账号的访问权限已被管理员停用，如需恢复请联系工作台管理员。' : '系统已识别你的 CatsCo 身份并加入待审批列表，请将下方信息告知工作台管理员开通对应角色（销售 / 内勤 / 实验员 / 实验主管）：'}</p>
  <div class="badge">
    <div><strong>用户名：</strong>${escHtml(account.username || account.displayName)}</div>
    <div><strong>CatsCo UID：</strong>${account.uid != null ? escHtml(account.uid) : '未返回'}</div>
    <div><strong>内部标识：</strong><code>${escHtml(account.id.slice(0, 8))}</code></div>
  </div>
  <button class="btn" type="button" onclick="location.reload()">管理员已开通，点击刷新进入</button>
  ${
    canClaimBootstrap
      ? `<div class="claim">
      <p style="margin:0;font-size:12.5px;color:var(--mut)">系统当前尚无超级管理员。若你持有服务器一次性初始化口令，可在下方输入并激活为首个超管：</p>
      <input id="claimToken" type="password" placeholder="输入一次性初始化认领口令" autocomplete="off">
      <div id="claimErr" class="err" hidden></div>
      <button class="btn" type="button" id="claimBtn">认领超级管理员</button>
    </div>
    <script>
    document.getElementById('claimBtn').onclick = async function () {
      var token = document.getElementById('claimToken').value.trim();
      var err = document.getElementById('claimErr');
      if (!token) { err.hidden = false; err.textContent = '请输入初始化口令'; return; }
      this.disabled = true;
      try {
        var r = await fetch('api/bootstrap-claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: token })
        });
        var j = await r.json();
        if (r.ok && j.ok) { location.reload(); return; }
        err.hidden = false; err.textContent = (j && j.error) || '认领失败';
      } catch (e) {
        err.hidden = false; err.textContent = '网络请求失败';
      } finally {
        this.disabled = false;
      }
    };
    </script>`
      : ''
  }
</div>
</body>
</html>`;
}

export function renderPhotoPairGateHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<title>实验室手机配对 · 云准实验拍照</title>
<style>
:root{--ink:#18241f;--ink2:#35443d;--mut:#64756c;--line:#dce5df;--acc:#1d5b45;--bg:#f4f7f5}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--ink);font-family:"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif;padding:18px}
.card{width:min(400px,100%);background:#fff;border:1px solid var(--line);border-radius:14px;padding:24px 22px;box-shadow:0 10px 28px rgba(20,40,30,.06)}
h1{margin:0 0 6px;font-size:18px;font-weight:600}
p{margin:0 0 14px;font-size:13px;line-height:1.7;color:var(--ink2)}
label{display:block;font-size:12.5px;font-weight:600;margin-top:12px;color:var(--ink2)}
input{width:100%;height:42px;padding:0 12px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:16px;margin-top:5px}
input.code{letter-spacing:.22em;text-transform:uppercase;font-weight:600;text-align:center}
.btn{width:100%;height:42px;margin-top:16px;border-radius:8px;border:1px solid var(--acc);background:var(--acc);color:#fff;font:inherit;font-size:14px;font-weight:600;cursor:pointer}
.btn.sec{background:#fff;color:var(--ink);border-color:var(--line);margin-top:10px;font-weight:500}
.err{color:#b42318;font-size:12.5px;margin-top:10px}
</style>
</head>
<body>
<div class="card">
  <h1>绑定实验室拍照手机</h1>
  <p>为保护样本与客户隐私，拍照端需验证实验员身份。请在电脑端打开「云准工作台 → 实验工作台」，点击右上角<strong>「手机拍照配对」</strong>获取 6 位配对码（绑定后本机 90 天内免重复输入）：</p>
  <label>6 位一次性配对码
    <input id="code" class="code" maxlength="6" placeholder="例如 A8K3M9" autocomplete="one-time-code">
  </label>
  <label>设备备注（选填）
    <input id="device" maxlength="40" placeholder="例如 解离间公用手机">
  </label>
  <div id="err" class="err" hidden></div>
  <button class="btn" id="pairBtn" type="button">验证并绑定本手机</button>
  <button class="btn sec" id="catscoBtn" type="button">使用 CatsCo 账号直接登录</button>
</div>
<script>
(function(){
  var params = new URLSearchParams(location.search);
  var prefill = params.get('pair');
  if (prefill) document.getElementById('code').value = prefill.toUpperCase().slice(0, 6);
  document.getElementById('pairBtn').onclick = async function () {
    var code = document.getElementById('code').value.trim();
    var device = document.getElementById('device').value.trim();
    var err = document.getElementById('err');
    if (!code) { err.hidden = false; err.textContent = '请输入 6 位配对码'; return; }
    this.disabled = true;
    try {
      var r = await fetch('api/photo-pair/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: code, deviceName: device })
      });
      var j = await r.json();
      if (r.ok && j.ok) {
        location.replace(location.pathname);
        return;
      }
      err.hidden = false;
      err.textContent = (j && j.error) || '配对失败';
    } catch (e) {
      err.hidden = false;
      err.textContent = '网络异常，请重试';
    } finally {
      this.disabled = false;
    }
  };
  document.getElementById('catscoBtn').onclick = function () {
    var appMatch = /^\\/([a-z][a-z0-9_-]{0,47})(?:\\/|$)/.exec(location.pathname);
    if (appMatch && (location.hostname.endsWith('catsco.cc') || location.hostname.endsWith('catsco.cn'))) {
      location.href = '/_auth/start?app=' + encodeURIComponent(appMatch[1]) + '&next=' + encodeURIComponent(location.pathname);
    } else {
      location.reload();
    }
  };
})();
</script>
</body>
</html>`;
}

export function renderAdminPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>成员与权限管理 · 云准工作台</title>
<style>
:root{--ink:#18241f;--ink2:#35443d;--mut:#63736b;--line:#dce5df;--line2:#eef3f0;--acc:#1d5b45;--acc-soft:#eaf3ee;--warn:#b45309;--danger:#b42318}
*{box-sizing:border-box}
body{margin:0;padding:20px 24px 48px;background:#f7faf8;color:var(--ink);font-family:"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif;font-size:13.5px;line-height:1.55}
.wrap{max-width:1180px;margin:0 auto}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px;flex-wrap:wrap}
h1{margin:0;font-size:18px;font-weight:600}
.sub{color:var(--mut);font-size:12.5px}
.panel{background:#fff;border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin-bottom:18px}
.panel h2{margin:0 0 12px;font-size:15px;font-weight:600;display:flex;align-items:center;gap:8px}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line2);vertical-align:top}
th{font-size:12px;color:var(--mut);font-weight:600;background:#fafcfb}
.tag{display:inline-block;padding:2px 8px;border-radius:99px;font-size:12px;font-weight:500;margin-right:4px}
.tag.active{background:#e6f4ec;color:#155b3e}
.tag.pending{background:#fff4e5;color:#9a5b00}
.tag.disabled{background:#f2f4f7;color:#667085}
.checks{display:flex;flex-wrap:wrap;gap:6px 12px}
.checks label{display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-size:12.5px;white-space:nowrap}
input[type="text"]{height:30px;padding:0 8px;border:1px solid var(--line);border-radius:6px;font:inherit;width:140px}
.btn{height:30px;padding:0 12px;border-radius:6px;border:1px solid var(--acc);background:var(--acc);color:#fff;font:inherit;font-size:12.5px;cursor:pointer;white-space:nowrap}
.btn.sec{background:#fff;color:var(--ink);border-color:var(--line)}
.btn.danger{background:#fff;color:var(--danger);border-color:#f2b8b5}
.btn:disabled{opacity:.5;cursor:default}
.cust-box{max-height:110px;overflow-y:auto;border:1px solid var(--line2);border-radius:6px;padding:6px 8px;margin-top:6px;background:#fafcfb}
.account-head{position:sticky;top:0;z-index:1;background:#fff;display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;padding:10px 0;margin-top:-10px;border-bottom:1px solid var(--line)}
.account-head h2{margin:0 auto 0 0;flex-wrap:wrap}
.account-actions{display:flex;gap:8px}
#accChanges.pending{color:var(--warn);font-weight:600}
#accNotice{flex-basis:100%;color:var(--acc);overflow-wrap:anywhere}
#accNotice:empty{display:none}
#accNotice.error{color:var(--danger)}
#accountEditor{min-width:0;border:0;padding:0;margin:0;overflow-x:auto}
#accBody tr.dirty{background:#fff8eb;box-shadow:inset 3px 0 var(--warn)}
#accBody .changed{outline:2px solid #d99437;outline-offset:1px}
#accBody input[type=checkbox]{accent-color:var(--acc)}
#accBody .sub,.cust-box label{overflow-wrap:anywhere}
@media(max-width:760px){
  body{padding:12px 10px 32px}
  .panel{padding:14px 12px}
  .btn{height:38px}
  .account-actions{width:100%}
  .account-actions button{flex:1}
  #accountEditor table,#accBody{display:block}
  #accountEditor thead{display:none}
  #accBody tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 12px;padding:14px 8px;border-bottom:1px solid var(--line)}
  #accBody td{min-width:0;border:0;padding:0}
  #accBody td[data-title],#accBody td[colspan]{grid-column:1/-1}
  #accBody td[data-title]::before{content:attr(data-title);color:var(--mut);font-size:12px}
  #accBody input[type=text]{width:100%;height:38px;font-size:16px}
  #accBody select{min-height:34px}
  #accBody label,#accBody summary{min-height:34px;align-items:center;white-space:normal}
  #accBody input[type=checkbox]{flex:none;width:16px;height:16px}
  #accBody .checks{gap:0 10px}
}
.toast{position:fixed;right:18px;bottom:18px;background:#18241f;color:#fff;padding:9px 14px;border-radius:8px;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.18)}
.toast[hidden]{display:none}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>成员、角色权限与拍照设备管理</h1>
      <div class="sub">员工登录 CatsCo 打开工作台后自动出现在下方列表。支持一人兼任多角色；「实验主管」包含「实验员」全部操作权限并拥有风险样本评级复核权（服务端强制「本人提交样本禁自审」及「销售禁代客户确认/签署」）。</div>
    </div>
    <button class="btn sec" type="button" id="refreshBtn">刷新列表</button>
  </header>

  <section class="panel" id="trialBanner" style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap">
    <div>
      <h2 style="margin:0 0 4px">准入审批模式 <span class="tag pending" id="trialBadge">读取中…</span></h2>
      <div class="sub" id="trialDesc">正在读取当前准入模式设置…</div>
    </div>
    <button class="btn sec" type="button" id="trialToggleBtn" disabled>切换准入模式</button>
  </section>

  <section class="panel">
    <div class="account-head">
      <h2>内部成员与角色授权 <span class="sub" id="accCount"></span></h2>
      <span class="sub" id="accChanges" role="status">已更改 0 人</span>
      <div class="account-actions">
        <button class="btn sec" type="button" id="undoAccountsBtn" disabled>撤销本次更改</button>
        <button class="btn" type="button" id="saveAccountsBtn" disabled>保存授权</button>
      </div>
      <div class="sub" id="accNotice" role="status"></div>
    </div>
    <fieldset id="accountEditor" aria-label="成员授权" disabled>
      <table>
        <thead>
          <tr>
            <th>成员显示名 / CatsCo 账号</th>
            <th>状态</th>
            <th>角色（决定可见工作区页签）</th>
            <th>财务与台账细粒度权限 / 销售客户范围</th>
          </tr>
        </thead>
        <tbody id="accBody"><tr><td colspan="4">正在读取…</td></tr></tbody>
      </table>
    </fieldset>
  </section>

  <section class="panel">
    <h2>操作人和复核人 <span class="sub">候选名单不改变角色与审核权限</span></h2>
    <div id="memberOptions"></div>
  </section>
  <script type="module">
    import {mountMemberOptions} from './member-options-settings.js';
    const root = document.getElementById('memberOptions');
    function loadOptions() {
      mountMemberOptions(root, 'api/member-options', (url, init) => fetch(url, {
        ...init, headers: {...init.headers, 'x-yz-admin': 'member-options'}
      }));
    }
    loadOptions();
    window.addEventListener('yz-refresh-member-options', loadOptions);
  </script>

  <section class="panel">
    <h2>已配对的实验室拍照手机 <span class="sub">（实验员可在「实验工作台」右上角生成 6 位配对码绑定实验室手机）</span></h2>
    <div style="overflow-x:auto">
      <table>
        <thead>
          <tr>
            <th>设备名称</th>
            <th>绑定实验员</th>
            <th>配对时间</th>
            <th>最近使用</th>
            <th>有效期至</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody id="devBody"><tr><td colspan="6">正在读取…</td></tr></tbody>
      </table>
    </div>
  </section>
</div>
<div class="toast" id="toast" hidden></div>

<script>
const ROLE_LABELS = [
  ['admin', '超管'],
  ['staff', '内勤'],
  ['sales', '销售'],
  ['lab', '实验员'],
  ['reviewer', '实验主管']
];
const ROLE_DEFAULT_PERMS = {
  admin: ['canReadFinance', 'canWriteFinance', 'canReassignFinance', 'canManageTemplates', 'canWriteArchive', 'canWriteRegister'],
  staff: ['canReadFinance', 'canWriteFinance', 'canManageTemplates', 'canWriteArchive', 'canWriteRegister'],
  sales: [],
  lab: ['canWriteArchive', 'canWriteRegister'],
  reviewer: ['canWriteArchive', 'canWriteRegister']
};
const PERM_LABELS = [
  ['canReadFinance', '查看财务'],
  ['canWriteFinance', '财务记账/开票'],
  ['canReassignFinance', '报销改挂'],
  ['canManageTemplates', '模板与电子章'],
  ['canWriteArchive', '库检/送测登记'],
  ['canWriteRegister', '修改 Index 原目录']
];
function esc(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
let toastTimer;
function showToast(msg){
  const el = document.getElementById('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>{ el.hidden = true; }, 2600);
}

let state = { accounts: [], customers: [], devices: [], grants: {}, trialAutoApprove: false };

function renderTrialMode() {
  const on = Boolean(state.trialAutoApprove);
  const panel = document.getElementById('trialBanner');
  const badge = document.getElementById('trialBadge');
  const desc = document.getElementById('trialDesc');
  const btn = document.getElementById('trialToggleBtn');
  btn.disabled = false;
  if (on) {
    panel.style.background = '#fffcf5';
    panel.style.borderColor = '#f2d399';
    badge.className = 'tag pending';
    badge.textContent = '测试期免审批自动开通（已开启）';
    desc.textContent = '当前新登录 CatsCo 的人员无需等待审批，自动开通「内勤 + 销售 + 实验员 + 实验主管」体验权限（不含超管，已停用账号不受影响）。测试结束正式投产前请点击右侧按钮关闭。';
    btn.className = 'btn';
    btn.textContent = '关闭免审批（恢复严格门禁）';
  } else {
    panel.style.background = '#fff';
    panel.style.borderColor = 'var(--line)';
    badge.className = 'tag active';
    badge.textContent = '正式严格审批门禁（保护中）';
    desc.textContent = '当前新登录 CatsCo 的陌生账号默认进入「待审批」拦截页，必须由超管在下方勾选具体角色并保存后才可访问工作台。';
    btn.className = 'btn sec';
    btn.textContent = '开启测试期免审批自动开通';
  }
}

document.getElementById('trialToggleBtn').onclick = async function () {
  const next = !Boolean(state.trialAutoApprove);
  const msg = next
    ? '确认开启「测试期免审批自动开通」？开启后，登录 CatsCo 打开工作台的新人员将自动获得全套业务体验角色（不含超管）。'
    : '确认关闭免审批并恢复「正式严格审批门禁」？关闭后，新登录人员必须由超管手动审批分配角色（下方已开通的成员可按真实岗位收紧勾选）。';
  if (!confirm(msg)) return;
  this.disabled = true;
  try {
    const r = await fetch('api/settings/trial-auto-approve', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: next })
    });
    const j = await r.json();
    if (!r.ok || !j.ok) { showToast(j.error || '切换失败'); return; }
    state.trialAutoApprove = Boolean(j.trialAutoApprove);
    renderTrialMode();
    showToast(state.trialAutoApprove ? '已开启测试期免审批自动开通' : '已恢复正式严格审批门禁');
  } finally {
    this.disabled = false;
  }
};

const editor = document.getElementById('accountEditor');
const tbody = document.getElementById('accBody');
const saveBtn = document.getElementById('saveAccountsBtn');
const undoBtn = document.getElementById('undoAccountsBtn');
const refreshBtn = document.getElementById('refreshBtn');
const memberOptions = document.getElementById('memberOptions');
const changes = new Map();
let busy = false;
let needsRefresh = true;

function hasMemberDraft() {
  const form = memberOptions.querySelector('form');
  // 兼容还未标记 dirty 的名单组件，提交中或失败时也不替换原表单。
  return form?.dataset.dirty === 'true' || !!form?.querySelector('button[type=submit]:enabled, fieldset:disabled');
}

function accountNotice(message, error = false) {
  const notice = document.getElementById('accNotice');
  notice.textContent = message;
  notice.classList.toggle('error', error);
}

function updateActions() {
  const count = document.getElementById('accChanges');
  count.textContent = '已更改 ' + changes.size + ' 人';
  count.classList.toggle('pending', changes.size > 0);
  editor.disabled = busy || needsRefresh;
  saveBtn.disabled = undoBtn.disabled = editor.disabled || !changes.size;
  refreshBtn.disabled = busy;
}

async function loadAll({ manual = false, saved = '' } = {}) {
  busy = true;
  if (manual) memberOptions.inert = true;
  updateActions();
  accountNotice(saved ? saved + '，正在刷新…' : '正在读取列表…');
  try {
    const r = await fetch('api/overview', { cache: 'no-store' });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || '读取失败');
    state = j;
    renderTrialMode();
    renderAccounts();
    renderDevices();
    changes.clear();
    needsRefresh = false;
    if (manual || (saved && !hasMemberDraft())) {
      window.dispatchEvent(new Event('yz-refresh-member-options'));
    }
    accountNotice(saved || (manual ? '列表已刷新' : ''));
  } catch (err) {
    accountNotice((saved ? saved + '，但' : '') + '列表读取失败：' + err.message + '。请刷新列表。', true);
    if (needsRefresh) tbody.innerHTML = '<tr><td colspan="4">暂时无法读取成员列表</td></tr>';
  } finally {
    busy = false;
    if (manual) memberOptions.inert = false;
    updateActions();
  }
}

function renderAccounts() {
  document.getElementById('accCount').textContent = '共 ' + state.accounts.length + ' 人';
  if (!state.accounts.length) {
    tbody.innerHTML = '<tr><td colspan="4">暂无成员记录</td></tr>';
    return;
  }
  tbody.innerHTML = state.accounts.map(acc => {
    const statusLabel = { active: '已启用', pending: '待审批', disabled: '已停用' }[acc.status] || acc.status;
    const roleChecks = ROLE_LABELS.map(([k, label]) =>
      '<label' + (k === 'reviewer' ? ' title="拥有实验员全部操作权限 + 风险样本评级复核权"' : '') + '><input type="checkbox" data-role="' + k + '" onchange="onRoleCheckChange(this)"' + (acc.roles.includes(k) ? ' checked' : '') + '> ' + label + '</label>'
    ).join('');
    const permChecks = PERM_LABELS.map(([k, label]) =>
      '<label><input type="checkbox" data-perm="' + k + '"' + (acc.permissions[k] ? ' checked' : '') + '> ' + label + '</label>'
    ).join('');
    const granted = new Set(state.grants[acc.id] || []);
    const custList = state.customers.map(c =>
      '<label style="display:inline-flex;margin-right:10px;font-size:12px"><input type="checkbox" data-cust="' + esc(c.id) + '"' +
      (granted.has(c.id) || c.createdById === acc.id ? ' checked' : '') +
      (c.createdById === acc.id ? ' disabled title="本人新建客户默认可见"' : '') +
      '> ' + esc(c.name) + (c.company ? '（' + esc(c.company) + '）' : '') + '</label>'
    ).join('');

    return '<tr data-acc-id="' + esc(acc.id) + '">' +
      '<td><input type="text" data-field="displayName" aria-label="成员显示名" value="' + esc(acc.displayName) + '" placeholder="显示姓名">' +
      '<div class="sub" style="margin-top:4px">CatsCo: ' + esc(acc.username) + (acc.uid != null ? ' (UID ' + acc.uid + ')' : '') + '</div></td>' +
      '<td><span class="tag ' + esc(acc.status) + '" data-role-status-tag="1">' + statusLabel + '</span>' +
      '<div style="margin-top:6px"><select data-field="status" aria-label="成员状态" onchange="onStatusSelectChange(this)" style="height:28px;border:1px solid var(--line);border-radius:5px">' +
      '<option value="active"' + (acc.status === 'active' ? ' selected' : '') + '>启用</option>' +
      '<option value="pending"' + (acc.status === 'pending' ? ' selected' : '') + '>待审批</option>' +
      '<option value="disabled"' + (acc.status === 'disabled' ? ' selected' : '') + '>停用</option>' +
      '</select></div></td>' +
      '<td data-title="角色"><div class="checks">' + roleChecks + '</div></td>' +
      '<td data-title="财务与台账权限 / 销售客户范围"><div class="checks">' + permChecks + '</div>' +
      (state.customers.length ? '<details style="margin-top:6px"><summary style="cursor:pointer;font-size:12px;color:var(--acc)">授权可见既有客户（销售适用）</summary><div class="cust-box">' + custList + '</div></details>' : '') +
      '</td>' +
      '</tr>';
  }).join('');
}

window.onStatusSelectChange = function (sel) {
  const tr = sel.closest('tr');
  const tag = tr && tr.querySelector('[data-role-status-tag]');
  if (!tag) return;
  const val = sel.value;
  tag.className = 'tag ' + val;
  tag.textContent = { active: '已启用', pending: '待审批', disabled: '已停用' }[val] || val;
};

window.onRoleCheckChange = function (cb) {
  const tr = cb.closest('tr');
  if (!tr || !cb.checked) return;
  const role = cb.dataset.role;
  // 勾选任一角色时，若当前仍处于「待审批」，自动切为「启用」防漏改
  const sel = tr.querySelector('[data-field="status"]');
  if (sel && sel.value === 'pending') {
    sel.value = 'active';
    window.onStatusSelectChange(sel);
  }
  // 自动勾选该角色配套的默认细粒度权限（管理员仍可随后手动取消个别细项）
  const defaults = ROLE_DEFAULT_PERMS[role] || [];
  for (const perm of defaults) {
    const pEl = tr.querySelector('[data-perm="' + perm + '"]');
    if (pEl) pEl.checked = true;
  }
};

function trackAccount({ target }) {
  const tr = target.closest('tr[data-acc-id]');
  if (!tr || busy) return;
  const patch = {};
  const name = tr.querySelector('[data-field="displayName"]');
  const status = tr.querySelector('[data-field="status"]');
  if (name.value.trim() !== name.defaultValue.trim()) patch.displayName = name.value.trim();
  if (!status.selectedOptions[0].defaultSelected) patch.status = status.value;
  name.classList.toggle('changed', 'displayName' in patch);
  status.classList.toggle('changed', 'status' in patch);

  for (const box of tr.querySelectorAll('[data-role]')) {
    box.classList.toggle('changed', box.checked !== box.defaultChecked);
  }
  if (tr.querySelector('[data-role].changed')) {
    patch.roles = Array.from(tr.querySelectorAll('[data-role]:checked'), el => el.dataset.role);
  }
  // 新角色带来的默认权限，管理员手动取消后需显式覆盖，即使原来也是未勾选。
  const defaults = new Set((patch.roles || []).flatMap(role => ROLE_DEFAULT_PERMS[role]));
  for (const box of tr.querySelectorAll('[data-perm]')) {
    const changed = box.checked !== box.defaultChecked || (!box.checked && defaults.has(box.dataset.perm));
    box.classList.toggle('changed', changed);
    if (changed) (patch.permissions ??= {})[box.dataset.perm] = box.checked;
  }
  if (target.matches('[data-cust]')) target.classList.toggle('changed', target.checked !== target.defaultChecked);
  if (tr.querySelector('[data-cust].changed')) {
    patch.customerIds = Array.from(tr.querySelectorAll('[data-cust]:checked:not(:disabled)'), el => el.dataset.cust);
  }

  const dirty = Object.keys(patch).length > 0;
  if (dirty) changes.set(tr.dataset.accId, patch);
  else changes.delete(tr.dataset.accId);
  tr.classList.toggle('dirty', dirty);
  accountNotice('');
  updateActions();
}

tbody.addEventListener('input', event => {
  if (event.target.matches('[data-field="displayName"]')) trackAccount(event);
});
tbody.addEventListener('change', trackAccount);

undoBtn.onclick = () => {
  if (busy || !changes.size) return;
  changes.clear();
  renderAccounts();
  updateActions();
  accountNotice('已撤销本次授权更改');
};

saveBtn.onclick = async () => {
  if (busy || !changes.size || needsRefresh) return;
  const accounts = state.accounts.filter(acc => changes.has(acc.id))
    .map(({ id, version }) => ({ id, version, ...changes.get(id) }));
  if (accounts.some(acc => typeof acc.version !== 'string' || !acc.version)) {
    accountNotice('缺少成员版本，请刷新列表后重试。', true);
    return;
  }
  busy = true;
  updateActions();
  accountNotice('正在保存 ' + accounts.length + ' 人的授权…');
  let result;
  try {
    const r = await fetch('api/accounts', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-yz-admin': 'accounts' },
      body: JSON.stringify({ accounts })
    });
    result = await r.json();
    if (!r.ok || !result.ok) throw new Error(result.error || '请重试');
  } catch (err) {
    busy = false;
    updateActions();
    accountNotice('保存失败，已保留更改：' + err.message, true);
    return;
  }
  // 已提交的版本不可重用，即使随后的列表读取失败也不能再次提交。
  changes.clear();
  needsRefresh = true;
  await loadAll({ saved: '已保存 ' + result.updated + ' 人的授权' });
};

function renderDevices() {
  const tbody = document.getElementById('devBody');
  if (!state.devices.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="sub">当前暂无已配对的实验室手机</td></tr>';
    return;
  }
  tbody.innerHTML = state.devices.map(d =>
    '<tr>' +
    '<td>' + esc(d.deviceName) + '</td>' +
    '<td>' + esc(d.operatorName) + '</td>' +
    '<td>' + esc(d.pairedAt ? new Date(d.pairedAt).toLocaleString('zh-CN') : '-') + '</td>' +
    '<td>' + esc(d.lastUsedAt ? new Date(d.lastUsedAt).toLocaleString('zh-CN') : '-') + '</td>' +
    '<td>' + esc(d.expiresAt ? new Date(d.expiresAt).toLocaleDateString('zh-CN') : '-') + '</td>' +
    '<td><button class="btn danger" type="button" onclick="revokeDevice(\\'' + esc(d.id) + '\\')">吊销绑定</button></td>' +
    '</tr>'
  ).join('');
}

window.revokeDevice = async function (id) {
  if (!confirm('确认吊销该手机的拍照绑定？吊销后该手机需重新输入配对码。')) return;
  const r = await fetch('api/devices/' + encodeURIComponent(id), { method: 'DELETE' });
  const j = await r.json();
  if (!r.ok || !j.ok) { showToast(j.error || '吊销失败'); return; }
  showToast('已吊销该设备绑定');
  state.devices = state.devices.filter(device => device.id !== id);
  renderDevices();
};

refreshBtn.onclick = () => {
  if (busy) return;
  const drafts = [];
  if (changes.size) drafts.push(changes.size + ' 人的授权更改');
  if (hasMemberDraft()) drafts.push('操作人和复核人名单更改');
  if (drafts.length && !confirm('刷新将放弃尚未保存的' + drafts.join('和') + '，确定继续？')) return;
  loadAll({ manual: true });
};
window.addEventListener('beforeunload', event => {
  if (!changes.size && !hasMemberDraft()) return;
  event.preventDefault();
  event.returnValue = true;
});
loadAll();
</script>
</body>
</html>`;
}

/**
 * 注入到实验工作台 HTML 底部的轻量「手机拍照配对」悬浮工具按钮
 */
export const LAB_PHOTO_PAIR_WIDGET = `<script>
(function(){
  if (location.pathname.endsWith('/review.html')) return;
  function mountBtn(){
    if (document.getElementById('yzPhotoPairTrigger')) return;
    var btn = document.createElement('button');
    btn.id = 'yzPhotoPairTrigger';
    btn.type = 'button';
    btn.textContent = '手机拍照配对';
    btn.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:9999;height:32px;padding:0 12px;border-radius:99px;border:1px solid #1d5b45;background:#fff;color:#1d5b45;font:600 12px/30px system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 12px rgba(0,0,0,.08)';
    btn.onclick = async function(){
      btn.disabled = true;
      try {
        var r = await fetch('api/photo-pair/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        var j = await r.json();
        if (!r.ok || !j.ok) { alert((j && j.error) || '生成配对码失败'); return; }
        var dlg = document.createElement('dialog');
        dlg.style.cssText = 'border:1px solid #dce5df;border-radius:12px;padding:22px 24px;max-width:380px;font-family:system-ui,sans-serif';
        dlg.innerHTML = '<h3 style="margin:0 0 8px;font-size:16px">实验室手机拍照配对码</h3>' +
          '<p style="margin:0 0 12px;font-size:13px;color:#35443d;line-height:1.6">在实验室手机打开<strong>「云准实验拍照」</strong>，输入以下 6 位一次性配对码（10 分钟内有效）：</p>' +
          '<div style="font-size:28px;font-weight:700;letter-spacing:.25em;text-align:center;padding:12px;background:#eef6f1;color:#1d5b45;border-radius:8px;margin-bottom:12px">' + j.code + '</div>' +
          (j.photoUrl ? '<div style="font-size:12px;color:#64756c;word-break:break-all;margin-bottom:14px">拍照页地址：<a href="' + j.photoUrl + '" target="_blank" rel="noopener">' + j.photoUrl + '</a></div>' : '') +
          '<button type="button" style="width:100%;height:36px;border-radius:7px;border:1px solid #1d5b45;background:#1d5b45;color:#fff;cursor:pointer" onclick="this.closest(\\'dialog\\').close()">完成</button>';
        dlg.onclose = function(){ dlg.remove(); };
        document.body.appendChild(dlg);
        dlg.showModal();
      } catch (e) {
        alert('网络请求失败');
      } finally {
        btn.disabled = false;
      }
    };
    document.body.appendChild(btn);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountBtn);
  else mountBtn();
})();
</script>`;
