/* 云准 · 实验记录轻 OA v2 —— 逻辑
   一页一屏：把每个阶段的分组当作一页，整页不滚动，靠上一步/下一步翻。
   能选的不打字；编号自动生成；算得出来的自动算。
*/
(function () {
  "use strict";
  if (!window.OaCollaboration || !document.getElementById('collabNotice')) {
    var staleGate=document.getElementById('authGate'), staleTip=document.getElementById('authGateText');
    if(staleGate)staleGate.classList.remove('off');
    if(staleTip)staleTip.textContent='页面已更新，请刷新浏览器后继续填写。';
    return;
  }
  var orderStyles = document.createElement('link');
  orderStyles.rel = 'stylesheet'; orderStyles.href = './order-list.css';
  document.head.appendChild(orderStyles);
  function orderIcon(name) {
    return '<svg class="order-icon" aria-hidden="true" width="16" height="16"><use href="./order-icons.svg#' + name + '"></use></svg>';
  }
  var F = window.FIELDS, S = F.stages, LS = "yz-lightoa2-v1";
  var reviewPage = F.previewFlow && location.pathname.endsWith('/review.html');
  if (reviewPage) {
    document.title='云准 · 评级审核';
    document.body.classList.add('review-page');
  }
  F.platforms = ['Illumina X plus','Illumina NovaSeq 6000','华大','真迈'];
  F.seqCompanies = ['诺禾','瑞普基因','海普洛斯 · 华大'];
  // 原版字段表只读。所有表单、校验和导出共用这一份视图，不改历史记录。
  S = S.map(stage => stage.k !== 'load' ? stage : {...stage, pg:stage.pg.map(group => ({...group,
    f:group.f.filter(([key]) => key !== 'onmachine' && key !== 'execn').map(field => {
      if (field[0] === 'seqno') return ['seqno','文库编号',...field.slice(2)];
      if (field[3]?.when?.[0] !== 'onmachine') return field;
      const [key,label,kind,{when,...options}] = field;
      return [key,label,kind,options];
    })
  }))});
  var LS_BAK = LS + "-bak";   /* 覆盖之前先留一份，防止误清后找不回 */
  var D = {};            // D[样本id][阶段][字段] = 值
  var LIBRARIES = [], LD = {}, LIBSEL = {}, libraryPreparing = false, operationSequence = 0;
  function librariesOf(sid) { return LIBRARIES.filter(function (l) { return l.sid === sid; }); }
  function libraryStage(sk, sid) { return (sk === "lib" || sk === "seq" || sk === "add") && librariesOf(sid || CUR).length > 0; }
  function selectedLibrary(sid) {
    sid = sid || CUR;
    var list = librariesOf(sid);
    return list.filter(function (l) { return l.id === LIBSEL[sid]; })[0] || list[0] || null;
  }
  function libraryData(id, sk) {
    var data = LD[id] || (LD[id] = {});
    return data[sk] || (data[sk] = {});
  }
  const orderQuantity = (sk,key) => sk === 'seq' && (key === 'orderG' || key === 'orderM');
  // 按行取已核对的类型，不能用当前选中的样本替其他文库取值。
  function demulDefault(sid,lib) {
    const sm = SAMPLES.find(s=>s.id===sid), order = ORDERS.find(o=>o.id===sm?.oid);
    if (!sm || !order || sm.loadExcluded || lib?.loadExcluded || sm.voided || lib?.voided || D[sid]?.voided ||
        order.arch || order.archivedAt || order.cancelled || order.voided || order.deletedAt) return '';
    const batch = ORD[sm.oid];
    const kit = [D[sid]?.load?.kittype2,batch?.load?.kittype2,batch?.order?.kittype]
      .find(v=>typeof v==='string' && v.trim() && !/^[=+@-]|[\r\n\t]/.test(v.trim()));
    if (!kit) return '';
    const matches = Object.entries(F.demulDefault || {}).filter(([key])=>kit.includes(key));
    return matches.length===1 ? matches[0][1] : '';
  }
  // Mirror the cloud sheet projection without writing order defaults into an experiment draft.
  function libraryView(lib,sk) {
    let data = LD[lib.id]?.[sk] || {};
    if (sk==='lib' && !String(data.demul ?? '').trim()) return {...data,demul:demulDefault(lib.sid,lib)};
    if (sk !== 'seq') return data;
    const sm = SAMPLES.find(s => s.id === lib.sid), order = ORD[sm?.oid]?.order;
    if (!sm || sm.loadExcluded || lib.loadExcluded) return {...data,orderG:'',orderM:''};
    const text = v => String(v ?? '').trim();
    if (!order || order.noseq === true || order.noseq === 'true' || order.seqmode === '不测序') return data;
    if (!text(data.plat) && F.platforms.includes(text(order.platform))) data={...data,plat:text(order.platform)};
    if (text(data.orderG) || text(data.orderM)) return data;
    const parts = Array.isArray(order.parts) ? order.parts.filter(p => p && typeof p === 'object') : [];
    const part = text(lib.partName) || text(lib.type);
    const matches = parts.some(p => text(p.ref)) ? parts.filter(p => text(p.ref) === text(lib.no)) :
      part ? parts.filter(p => text(p.name) === part) : librariesOf(sm.id).length !== 1 ? [] :
      parts.length === 1 ? parts : parts.filter(p => text(p.name) === '主库');
    if (matches.length !== 1) return data;
    const unit = text(matches[0].unit).toUpperCase(), amount = text(matches[0].amount);
    if (!['G','M'].includes(unit) || !/^\d+(?:\.\d+)?$/.test(amount) || !Number.isFinite(+amount) || +amount <= 0) return data;
    return {...data,['order'+unit]:amount};
  }
  function stageSubject(sk) {
    var sm=curSample();
    if (!runStage(sk)) return sourceSample(sm);
    if (sm?.loadExcluded || waitingForPlan(OID)) return null;
    return libraryStage(sk) ? selectedLibrary() : sm;
  }
  function draftLibraryChange(sk, key) {
    if (!libraryStage(sk) || !key) return;
    if (batchKeys(sk).indexOf(key) >= 0) return;   /* 订单级共用字段不影响文库状态 */
    var stage = sk === 'seq' ? 'seq' : '';
    if (!stage) S.filter(function (s) { return s.k === sk; })[0].pg.forEach(function (g) {
      if (g.f.some(function (a) { return key === a[0] || key.indexOf(a[0]+'__') === 0; })) stage = String(g.n).indexOf('扩增') === 0 ? 'amplification' : 'library_prep';
    });
    if (stage) {
      var lib = selectedLibrary(); lib.st = lib.st || {};
      if (!lib.st[stage]) lib.st[stage] = {state:'in_progress'};
    }
  }
  function lockFailedLibraryFields(root, sk) {
    if (!libraryStage(sk)) return;
    var lib=selectedLibrary();
    S.filter(function(s){return s.k===sk;})[0].pg.forEach(function(g){
      var key=sk==='seq'?'seq':String(g.n).indexOf('扩增')===0?'amplification':'library_prep';
      if (!lib.st[key] || ['failed','cancelled'].indexOf(lib.st[key].state)<0) return;
      var sharedKeys = batchKeys(sk);
      g.f.forEach(function(a){
        if (sharedKeys.indexOf(a[0]) >= 0) return;   /* 订单级共用字段不受单个文库失败影响 */
        var field=root.querySelector('[data-field="'+a[0]+'"]');
        if(!field)return;
        field.inert=true;field.style.opacity='0.65';field.title='本次记录已结束，请在实验记录中开始新的尝试';
      });
    });
  }
  var SAMPLES = [];      // 样本列表
  var CUR = "";          // 当前样本 id
  var VIEW = "list";     // list=样本列表 / fill=阶段填写
  var PANEL = reviewPage ? 'review' : 'lab';
  var ME = "";
  var identityVersion = 0;
  var labViewer = null, reviewSession = null, reviewSaving = false;
  /* 上机细胞数固定 2 万（甲方 2026-12-17 口径）。
     要调就改这一行，别在别处再写一个 2。 */
  var LOAD_CELL_FIXED = "2";
  var DIRTY = false;     // 本次是否有真实编辑
  var seq = {};          // 编号流水号
  var HIST = {};         // 每个字段用过的值，用于联想
  var LABSPLITS = [];    // 裂变记录：哪一管拆成了哪几管，内勤据此更新样品清单
  var STAFFADDTEST = []; // 内勤登记的加测服务：这边只读，用来提醒补文库明细
  /* 销售跟客户谈定的上机计划：每个样品几次。
     这一份只有内勤台的服务端能写，实验台整包保存时不带它。 */
  var LOADPLAN = [];
  var ORDERS = [];       // 订单列表 [{id, no, at}]
  var OID = "";          // 当前订单 id
  var ORD = {};          // ORD[订单id][阶段][字段] 整批字段，一个订单填一次
  var BOUND = [];        // 已经绑过整批访问器的数据对象
  /* 服务端同步：所有人共用服务器上那一份 */
  var rev = 0;           // 服务器上的版本号
  var saving = false;    // 正在上传
  var saveTimer = null;  // 防抖计时器
  var pushWaiters = [];  // 上传进行中时，把手动保存请求排队
  var applying = false;  // 正在套用服务器数据，此时不要回传
  var remoteOk = false;  // 服务器是否可用
  var loaded = false;    // 是否已经成功读到服务器那一份
  var authenticated = true; // 身份能认就认，认不到也不挡使用
  var lastPushed = "";   // 上次推上去的内容，内容没变就不重复推
  var lastRemote = null; // Last acknowledged server snapshot for merging concurrent edits.
  var conflictBlocked = false; // 版本冲突后暂停自动重试，避免错误提示闪烁
  var pendingCompletion = null, completionPreparing = false, draftOwner = '', draftPaused = false;
  /* 账号在别处换过：这一次核对按新账号继续，保存成功后提示一句 */
  var identityAdopted = false;
  var draftTab = '', previousDraftTab = '', draftPrefix = LS + '-draft-v2:', recoveryDrafts = [], recoveryBusy = false;
  try { draftTab = crypto.randomUUID();previousDraftTab=sessionStorage.getItem(LS+'-draft-tab')||'';sessionStorage.setItem(LS+'-draft-tab',draftTab); } catch(e) { draftTab = String(Date.now())+Math.random(); }
  var pages = [];        // 拍平后的页列表
  var pi = 0;            // 当前页索引
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s === undefined || s === null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  };

  // 拍平页码
  S.forEach(function (s, si) { pages.push({ si: si, pj: 0 }); });

  function d2(x) { return (x < 10 ? "0" : "") + x; }
  function today() { var t = new Date(); return t.getFullYear() + "-" + d2(t.getMonth() + 1) + "-" + d2(t.getDate()); }
  function ddstr() { var t = new Date(); return String(t.getFullYear()).slice(2) + d2(t.getMonth() + 1) + d2(t.getDate()); }
  /* 上标数字与科学计数法：浓度常写成 8.15×10⁶，要认得 */
  var SUP_IN = { "⁰":"0","¹":"1","²":"2","³":"3","⁴":"4","⁵":"5","⁶":"6","⁷":"7","⁸":"8","⁹":"9","⁻":"-","⁺":"+" };
  var SUP_OUT = { "0":"⁰","1":"¹","2":"²","3":"³","4":"⁴","5":"⁵","6":"⁶","7":"⁷","8":"⁸","9":"⁹","-":"⁻" };
  function supToNum(t) {
    return String(t).replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]/g, function (c) { return SUP_IN[c]; });
  }
  function numToSup(n) {
    return String(n).split("").map(function (c) { return SUP_OUT[c] || c; }).join("");
  }
  function num(v) {
    if (v === undefined || v === null) return 0;
    var t = String(v).trim();
    if (!t) return 0;
    /* 8.15×10⁶ → 8.15e6 */
    t = t.replace(/[×xX*]\s*10\s*([⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+)/g, function (m, sup) {
      return "e" + supToNum(sup);
    });
    /* 8.15×10^6 或 8.15×10 6 */
    t = t.replace(/[×xX*]\s*10\s*\^?\s*([-+]?\d+)/g, "e$1");
    t = supToNum(t);
    var x = parseFloat(t);
    return isFinite(x) ? x : 0;
  }
  function fmt(v) {
    var x = Number(v); if (!isFinite(x) || v === "" || v === null) return "";
    if (x === 0) return "0";
    var a = Math.abs(x);
    /* 很大的数用科学计数法，免得一长串数字 */
    if (a >= 1e6) {
      var e = Math.floor(Math.log10(a));
      var m = x / Math.pow(10, e);
      return String(Math.round(m * 100) / 100) + "×10" + numToSup(e);
    }
    if (a >= 100000) return x.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
    if (a >= 100) return x.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
    return String(Math.round(x * 100) / 100);
  }
  /* 覆盖本机数据之前，把当前这份留个底 */
  function backupLocal() {
    try {
      var cur = localStorage.getItem(LS);
      if (cur) localStorage.setItem(LS_BAK, cur);
    } catch (e) {}
  }

  function sd() { return D; }
  var SCRATCH = {};      /* 还没建样本时的草稿区，新建订单过程中用 */
  var SCRATCH_ORD = {};  /* 还没有订单时的整批草稿区 */
  function curStore() { return CUR ? (D[CUR] || (D[CUR] = {})) : SCRATCH; }
  function ordOf(sk) {
    /* 还没有订单时用临时区，不要把空订单写进存储 */
    if (!OID) return SCRATCH_ORD[sk] || (SCRATCH_ORD[sk] = {});
    var o = ORD[OID] || (ORD[OID] = {});
    return o[sk] || (o[sk] = {});
  }
  /* 整批字段清单：阶段里标了 lv:"o" 的字段，填一次所有样本共用 */
  function batchKeys(sk) {
    var s = S.filter(function (x) { return x.k === sk; })[0];
    if (!s) return [];
    var out = [];
    s.pg.forEach(function (g) {
      g.f.forEach(function (a) { if (a[3] && a[3].lv === "o") out.push(a[0]); });
    });
    return out;
  }
  function isBatch(sk, k) { return batchKeys(sk).indexOf(k) >= 0; }
  /* 把整批字段绑到订单级：读也走订单级，写也写回订单级 */
  function bindLv(d, sk) {
    if (!d || BOUND.indexOf(d) >= 0) return d;
    BOUND.push(d);
    var o = ordOf(sk);
    batchKeys(sk).forEach(function (key) {
      var had = Object.prototype.hasOwnProperty.call(d, key);
      var old = had ? d[key] : undefined;
      // Preserve older per-sample dates when installing shared-field accessors.
      if (operationField(sk) === key && Object.prototype.propertyIsEnumerable.call(d,key) && old) {
        if (!d.operationDay && old !== o[key]) d.operationDay = old;
      }
      if (had) { try { delete d[key]; } catch (e) {} }
      try {
        Object.defineProperty(d, key, {
          get: function () { return ordOf(sk)[key]; },
          set: function (x) { ordOf(sk)[key] = x; },
          configurable: true
        });
      } catch (e) {}
      /* 老数据里存在样本级的整批值，迁到订单级 */
      if (operationField(sk) !== key && old !== undefined && String(old).trim() !== "" &&
          (o[key] === undefined || String(o[key]).trim() === "")) o[key] = old;
    });
    return d;
  }
  function sdOf(k) {
    // 进度条会跨阶段读字段，不在执行行创建前序记录，也不在未选样本创建后序记录。
    var sm=curSample();
    if (k==='load' && waitingForPlan(OID)) return {};
    if (runStage(k) ? sm?.loadExcluded : sm?.sourceSampleId) {
      return runStage(k) ? {} : Object.assign({},D[sm.sourceSampleId]?.[k],ORD[OID]?.[k]);
    }
    /* 启用文库后，标记 lv:"o" 的「一起填」字段仍走订单级共用，
       只有逐样本的字段才落到具体文库上 */
    if (libraryStage(k)) return bindLv(libraryData(selectedLibrary().id, k), k);
    var s = curStore();
    return bindLv(s[k] || (s[k] = {}), k);
  }
  /* 取指定样本某阶段的数据（面板里要看别的样本时用） */
  function sdOfSample(id, sk) {
    if (libraryStage(sk, id)) return bindLv(libraryData(selectedLibrary(id).id, sk), sk);
    var s = D[id] || (D[id] = {});
    return bindLv(s[sk] || (s[sk] = {}), sk);
  }
  // 收样和上机日期按北京时间取日，日历和快捷按钮使用相同的日期边界。
  function formNow(sk, key) {
    if (sk !== 'recv' && !(sk === 'load' && key === 'ldate')) return new Date();
    var t = new Date(Date.now() + 28800000);
    return new Date(t.getUTCFullYear(),t.getUTCMonth(),t.getUTCDate(),t.getUTCHours(),t.getUTCMinutes());
  }
  function nowStr(sk) {
    var t = formNow(sk);
    return t.getFullYear() + "-" + d2(t.getMonth() + 1) + "-" + d2(t.getDate()) + " " + d2(t.getHours()) + ":" + d2(t.getMinutes());
  }
  function curSample() {
    for (var i = 0; i < SAMPLES.length; i++) { if (SAMPLES[i].id === CUR) return SAMPLES[i]; }
    return null;
  }
  function stageKeys() { return S.map(function (s) { return s.k; }); }
  /* 这一阶段是不是整段都属于订单，不需要按样本分开填 */
  function orderOnlyStage(sk) {
    var s = S.filter(function (x) { return x.k === sk; })[0];
    if (!s) return false;
    var per = 0;
    s.pg.forEach(function (g) {
      g.f.forEach(function (a) {
        var kind = a[2], o = a[3] || {};
        if (kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" || kind === "idxseq" || kind === "same" || kind === "cust") return;
        if (o.lv !== "o") per++;
      });
    });
    return per === 0;
  }

  /* 这一阶段有没有需要人填的字段；全是客户带出的就没有 */
  function stageFillable(sk) {
    var s = S.filter(function (x) { return x.k === sk; })[0];
    if (!s) return false;
    var n = 0;
    s.pg.forEach(function (g) {
      g.f.forEach(function (a) {
        var k = a[2];
        if (k === "auto" || k === "gen" || k === "link" || k === "fix" || k === "same" || k === "cust") return;
        n++;
      });
    });
    return n > 0;
  }
  function stageName(k) { var s = S.filter(function (x) { return x.k === k; })[0]; return s ? s.n : ""; }
  function stageFilled(sk) {
    if (!CUR) return false;
    var d = sdOf(sk);
    var s = S.filter(function (x) { return x.k === sk; })[0]; if (!s) return false;
    for (var i = 0; i < s.pg.length; i++) {
      for (var j = 0; j < s.pg[i].f.length; j++) {
        var a = s.pg[i].f[j], kind = a[2];
        if (kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" || kind === "idxseq" || kind === "same" || kind === "cust") continue;
        var v = kind==='photo' ? photoRef(d,a[0]) : d[a[0]];
        if (v !== undefined && String(v).trim() !== "") return true;
      }
    }
    return false;
  }
  function stageState(sk) {
    var sm = stageSubject(sk); if (!sm) return "未开始";
    var st = (sm.st || {})[sk];
    if (st && st.state === "待审核") return "待审核";
    if (st && st.state === "已提交") return savedStage(sm.sid || sm.id, sk, libraryStage(sk) ? sm.id : "") ? "已提交" : "待保存";
    if (sk === "lib") {
      var amp = (sm.st || {}).amplification, prep = (sm.st || {}).library_prep;
      if (amp && amp.state === "已提交" && prep && prep.state === "已提交") return "已提交";
      if ((amp && amp.state === "已提交") || (prep && prep.state === "已提交") ) return "部分提交";
    }
    if (!stageFillable(sk)) return "客户填写";   /* 客户信息阶段，实验员不用填 */
    return stageFilled(sk) ? "填写中" : "未开始";
  }
  function stageSubSummary(sk) {
    var sm = stageSubject(sk);
    if (!sm || sk !== "lib") return "";
    var st = sm.st || {}, amp = st.amplification, prep = st.library_prep;
    if (!amp && !prep) return "";
    function label(x, key) {
      if (!x || x.state !== "已提交") return "未提交";
      return savedStage(CUR, key, libraryStage(sk) ? sm.id : "") ? "已提交" : "待保存";
    }
    return "扩增 " + label(amp, "amplification") + " · 建库 " + label(prep, "library_prep");
  }
  function stageLast(sk) {
    var sm = stageSubject(sk), st = sm && sm.st ? sm.st[sk] : null;
    return st && st.at ? st.at : "";
  }
  function stageBy(sk) {
    var sm = stageSubject(sk), st = sm && sm.st ? sm.st[sk] : null;
    return st && st.by ? st.by : "";
  }
  function markStage(sk, state, dataSk) {
    var sm = stageSubject(dataSk || sk); if (!sm) return;
    sm.st = sm.st || {};
    var st = sm.st[sk] || (sm.st[sk] = {});
    st.state = state;
    st.at = nowStr(sk);
    var source = dataSk || sk;
    st.by = st.by || (source === "recv" ? (sdOf(source).entry || sdOf(source).recver || "") : (sdOf(source).op || "")) || "实验员";
    sm.at = st.at;
  }
  function savedStage(sampleId, key, libraryId, expect) {
    var saved = lastRemote && (libraryId ? (lastRemote.LIBRARIES || []) : (lastRemote.SAMPLES || [])).filter(function (x) { return x.id === (libraryId || sampleId); })[0];
    /* 期望值默认是「已提交」；质检待审时存的是「待审核」，
       不把这个值传进来，服务端明明写成功了也会判成失败。 */
    var want = expect || "已提交";
    return !!(saved && saved.st && saved.st[key] && saved.st[key].state === want);
  }
  function reviewLocked(sm) {
    var stage=sm?.st?.dissoc;
    return ['待审核','已提交','已通过'].includes(stage?.state) || stage?.review?.state==='passed';
  }
  function isGradeReviewer() {
    return !!labViewer?.id && labViewer.canReviewGrades===true;
  }
  function previewReviewer() {
    return F.previewFlow && labViewer?.reviewDesk;
  }
  function reviewOrderAvailable(order) {
    return order && !order.arch?.at && !order.archivedAt && !order.cancelled && !order.voided && !order.deletedAt;
  }
  function reviewSampleAvailable(sm) {
    return sm && !sm.sourceSampleId && !sm.voided && !sm.deletedAt && !D[sm.id]?.voided &&
      reviewOrderAvailable(ORDERS.find(o=>o.id===sm.oid));
  }
  function pendingGrade(sm) {
    var stage=sm?.st?.dissoc;
    // 确认时先锁表，保存回执到达后才进入待审队列。
    if (stage?.state!=='待审核' || !reviewSampleAvailable(sm) || !savedStage(sm.id,'dissoc','','待审核')) return null;
    if (window.gradeInputs?.pendingReview) return window.gradeInputs.pendingReview(stage,D[sm.id]?.dissoc,ORD[sm.oid]?.order,GRADE_RULES);
    // 旧预览页可能仍缓存着上一版 grade.js，只使用已校验的原始字段。
    if ((stage.review?.state && stage.review.state!=='pending') || !window.gradeInputs?.complete(D[sm.id]?.dissoc || {})) return null;
    var result=gradeOfSample(sm);
    return result.g && GRADE_RULES.needsReview(result) ? result : null;
  }
  function canReviewSample(sm,grade=pendingGrade(sm)) {
    var reviewer=isGradeReviewer()?labViewer:previewReviewer();
    if (!reviewer?.id || !grade) return false;
    if (isGradeReviewer() && reviewer.canReviewOwnGrades===true) return true;
    var stage=sm.st.dissoc;
    return stage.submittedById ? stage.submittedById!==reviewer.id : (stage.review?.by || stage.by)!==(reviewer.username || reviewer.name);
  }
  function visibleInReview(sm) {
    // 待审是记录状态，确认权限只影响操作，不改变待审数量。
    return isGradeReviewer() || (F.previewFlow && labViewer?.id) ? pendingGrade(sm) : null;
  }
  /* 按样本算等级：样本自己的解离数据 + 它所属订单的部位/物种。
     列表、待审队列都要按「这一管自己的单」算，
     借用当前打开的那张单会串成别人的部位。 */
  function gradeOfSample(sm) {
    if (!sm) return { g: "", lack: [] };
    return calcGrade((D[sm.id] || {}).dissoc || {}, (ORD[sm.oid] || {}).order || {});
  }
  function shownGrade(sm) {
    var grade=gradeOfSample(sm).g,review=sm?.st?.dissoc?.review;
    return grade && review?.state==='passed' && GRADE_DESC[review.grade] ? review.grade : grade;
  }

  // 待审列表、入口和角标共用同一条件，旧单的待审标记不能代替初评。
  function reviewQueue(samples=SAMPLES) {
    var rows=[];
    for (var sm of samples) {
      var g=visibleInReview(sm);
      if (g) rows.push({sm,g,canReview:canReviewSample(sm,g)});
    }
    return rows;
  }
  function pendingReviewRows() {
    var out=reviewQueue().map(function ({sm,g,canReview}) {
      var st = ((sm.st || {}).dissoc) || {};
      var od = (ORD[sm.oid] || {}).order || {};
      var oNo = (ORDERS.filter(function (o) { return o.id === sm.oid; })[0] || {}).no || "";
      var d = (D[sm.id] || {}).dissoc || {};
      return {
        sm: sm, oid: sm.oid, no: oNo, d: d, g: g, canReview,
        org: String(od.custorg || "").trim(),
        cust: String(od.custname || "").trim(),
        site: String(od.site || "").trim(),
        species: String(od.species || "").trim(),
        by: String(st.review?.by || st.by || d.op || '').trim(),
        at: String(st.review?.at || st.at || '').trim()
      };
    });
    out.sort((a,b)=>Number(b.canReview)-Number(a.canReview) || a.at.localeCompare(b.at));
    return out;
  }
  function reviewSummary(rows) {
    return '<span class="num" role="status">'+rows.length+' 份待审</span>';
  }
  function reviewLabel(sm) {
    if (!reviewSampleAvailable(sm)) return '';
    var stage=sm.st?.dissoc;
    if (!reviewLocked(sm)) return gradeOfSample(sm).g?'草稿未提交':'待补资料';
    if (stage.state && !savedStage(sm.id,'dissoc','',stage.state)) return '提交待保存';
    if (pendingGrade(sm)) return '待审核';
    if (!gradeOfSample(sm).g) return '待补资料';
    if (stage.state==='待审核' || stage.review?.state==='pending') return '待重新确认';
    if (stage.review?.state==='passed') return stage.review.auto?'免审':'已审核';
    return '暂无审核记录';
  }
  function reviewHint(label) {
    return ['待补资料','草稿未提交','待重新确认','提交待保存'].includes(label)?label+' · 未进入审核':label;
  }
  function orderReviewNotice() {
    var samples=samplesOf(OID), pending=samples.filter(pendingGrade);
    if (!pending.length) return '';
    var rows=reviewQueue(pending), actionable=rows.filter(r=>r.canReview);
    var targets=actionable.length?actionable:rows, target=targets.find(r=>r.sm.id===CUR) || targets[0];
    var other=pending.length-actionable.length;
    return '<div class="rv-notice" role="status"><strong>本单 '+pending.length+' 份待审核</strong>'+
      (other?'<span>'+other+' 份需由实验主管或其他审核账号处理</span>':'')+
      (target?'<button type="button" class="btn mini pri" data-rv-open="'+esc(target.sm.id)+'">进入评级审核</button>':'')+'</div>';
  }

  function persistStageCompletion(key, dataSk, missingCount, afterSaved, commitState) {
    var sampleId = CUR, libraryId = libraryStage(dataSk) ? selectedLibrary().id : "", operation = ++operationSequence;
    var expect = commitState || "已提交";
    markStage(key, expect, dataSk);
    save(); renderSteps(); updGroups(); updBar();
    /* 和整单确认同一处毛病：只刷进度条不重绘页面，
       提交完底部还是「保存 / 确认」，看着像没交上去。
       标记已经写进 st 里，重绘一次就落到只读。 */
    render();
    clearTimeout(saveTimer);
    push(function (ok) {
      var confirmed = ok && savedStage(sampleId, key, libraryId, expect);
      refreshAfterSubmission(key);
      if (confirmed) {
        var name = key === "amplification" ? "扩增" : key === "library_prep" ? "建库" : stageName(key);
        if (operation === operationSequence) toast(expect === "待审核"
          ? "已提交，等质检审核人复核评级"
          : "已提交并保存「" + name + "」" + (missingCount ? "，另有 " + missingCount + " 项待补" : ""));
        if (afterSaved) afterSaved();
      } else {
        if (operation === operationSequence) toast("提交未保存成功，请检查左上角提示后重试");
      }
    });
  }
  function syncReviewButtons() {
    $('pager').querySelectorAll('[data-grade-review]').forEach(button=>{
      var submitting=button.dataset.gradeReview===reviewSaving;
      button.disabled=!!reviewSaving;
      button.querySelector('span').textContent=submitting?'正在确认':'确认评级';
      button.closest('.rv-audit').querySelectorAll('[data-grade-set]').forEach(b=>b.disabled=submitting);
    });
  }
  async function doGradeReview(row,grade,seenRev,session) {
    var sid=row.sm.id;
    if (reviewSaving || PANEL!=='review' || session!==reviewSession || session.oid!==row.oid || !canReviewSample(row.sm) || !row.g.g) return;
    if (seenRev!==rev || hasPendingEdits() || saving) { toast('记录有更新，请重新核对'); return; }
    // 同一版本只能在途确认一份，其他样品仍可草选。
    reviewSaving=sid;
    syncReviewButtons();
    try {
      var response=await fetch(previewReviewer()?'api/review-desk':'api/state',{method:'POST',credentials:'include',headers:{'content-type':'application/json'},
        body:JSON.stringify({action:'grade_review',rev:seenRev,sampleId:sid,grade})});
      var result=await response.json();
      if (!response.ok || !result.ok || !result.state) {
        if (response.status===403) await loadMe();
        if (response.status===409 || response.status===403) {
          if (response.status===403) session.picks.clear();
          else session.picks.delete(sid);
          if (session===reviewSession && PANEL==='review') render();
          pull();
        }
        throw Error(response.status===409?'记录有更新，请重新核对':result.error || '未能保存审核结果');
      }
      if (PANEL!=='review' || session!==reviewSession || rev>result.rev) { pull();return; }
      applySnap(result.state,result.rev);
      session.picks.delete(sid);
      session.completed.set(sid,{grade,by:row.by,at:row.at});
      render();toast(row.sm.name+' 已确认 '+grade+' 级');
    } catch (error) {
      toast(error.message || '未能保存审核结果',true);
    } finally {
      reviewSaving=false;
      syncReviewButtons();
    }
  }


  function commitSubstage(substage) {
    if (VIEW !== "fill" || !CUR || !pages[pi] || S[pages[pi].si].k !== "lib") return;
    confirmCompletion(substage, "lib");
  }
  function completionName(key) {
    return { recv: "入库", dissoc: "解离", load: "上机", amplification: "扩增", library_prep: "建库", seq: "测序" }[key] || stageName(key);
  }
  function sampleStageNow(sm) {
    var keys = stageKeys();
    for (var i = 0; i < keys.length; i++) {
      var sk=keys[i];
      if (sk==='load' && waitingForPlan(sm.oid)) return sk;
      var rows=runStage(sk) ? stageSamples(sm.oid,sk).filter(r=>(r.sourceSampleId || r.id)===sm.id) : [sm];
      if (stageFillable(sk) && rows.some(r=>!stageComplete(r,sk) && (!F.previewFlow || sk!=='add' || stageTouched(r,sk)))) return sk;
    }
    return "";
  }
  function sampleLast(sm) {
    var last = sm.at || "", keys = stageKeys();
    for (var i = 0; i < keys.length; i++) {
      var st = (sm.st || {})[keys[i]];
      if (st && st.at && st.at > last) last = st.at;
    }
    return last;
  }
  var SID = 0;   /* 同一个毫秒里连续建样本也要拿到不同 id */
  function newSid() {
    SID++;
    return "s" + Date.now().toString(36) + SID.toString(36);
  }
  /* 早先版本用毫秒做 id，同一毫秒建的样本会撞 id，这里补一次 */
  function fixDupIds() {
    var seen = {}, changed = false;
    SAMPLES.forEach(function (sm) {
      if (!seen[sm.id]) { seen[sm.id] = true; return; }
      var old = sm.id, nid = newSid();
      sm.id = nid; seen[nid] = true; changed = true;
      if (D[old] && !D[nid]) { D[nid] = D[old]; }
      if (CUR === old) CUR = nid;
    });
    if (changed) { BOUND = []; }
    return changed;
  }

  function addSample(name, type, species, tube) {
    var id = newSid(), n = d2(SAMPLES.length + 1);
    var sm = { id: id, oid: OID, no: "S-" + ddstr().slice(2) + "-" + n, name: name, type: type, species: species,
      prj: "PRJ-" + ddstr() + "-" + n, batch: "BAT-" + ddstr() + "-" + n,
      poolAt: nowStr(), at: nowStr(), st: {} };
    SAMPLES.push(sm);
    /* 样本级只放这个样本自己的：名称、项目编号。 */
    D[id] = { recv: { sname: name, prj: sm.prj } };
    CUR = id;
    return sm;
  }
  /* ===== 裂变：一个样品在上机前拆成多管 =====
     现实里一管组织解离后够上两三次机，或分给不同芯片。
     拆开以后是新样品、新名字，但前面走过的收样入库、解离条件、
     裂红过滤、样本质检都是同一批操作，必须原样带过去，
     不能让人重填一遍，也不能让历史缺一块。
     上机这一组的字段各管自己填，所以拆的时候要清空。 */
  /* 11·14：解离与上机拆成两段后，裂变时解离条件原样带过去，
     要清空的是上机计划 —— 新拆出来的每一管单独排机。 */
  var SPLIT_DROP = ["onmachine", "execn", "ldate", "chip", "chiplot",
    "beads", "beadlot", "kittype2", "venue", "plan", "lop",
    "cellnum", "cellvol", "nfvol", "seqno", "gem", "emul", "qc2", "abn"];

  function splitSample(sid, names) {
    var src = SAMPLES.filter(function (x) { return x.id === sid; })[0];
    if (!src) return [];
    names = (names || []).map(function (x) { return String(x || "").trim(); })
      .filter(Boolean);
    if (names.length < 2) return [];
    var sd = D[sid] || {};
    var made = [];
    names.forEach(function (nm, i) {
      var id = newSid();
      var sm = {
        id: id, oid: src.oid, name: nm,
        no: src.no ? src.no + "-" + (i + 1) : "",
        type: src.type, species: src.species,
        prj: src.prj, batch: src.batch,
        poolAt: nowStr(), at: nowStr(),
        /* 来历记清楚：报告、追溯都要能回答「这管是从哪来的」 */
        splitFrom: { sid: src.id, name: src.name, at: nowStr() },
        st: {},
      };
      /* 阶段完成记录照抄：前段是同一批操作，不能因为改了名就变未做 */
      src.st = src.st || {};
      ["recv", "dissoc"].forEach(function (k) {
        if (src.st[k]) sm.st[k] = JSON.parse(JSON.stringify(src.st[k]));
      });
      SAMPLES.push(sm);
      /* 字段数据照抄，只清上机那一段：解离是同一次操作，上机各管各的 */
      var d = JSON.parse(JSON.stringify(sd));
      if (d.load) {
        SPLIT_DROP.forEach(function (k) {
          delete d.load[k];
          delete d.load[k + "__oth"];
          delete d.load[k + "__t"];
          delete d.load[k + "__abs"];
        });
      }
      if (d.dissoc) { delete d.dissoc.__enz; delete d.dissoc.__ftotal; }
      d.recv = d.recv || {};
      d.recv.sname = nm;
      D[id] = d;
      made.push(sm);
    });
    /* 原样品留档，不再作为可填对象：标作废、记去向，历史不抹 */
    src.splitInto = made.map(function (x) { return { sid: x.id, name: x.name }; });
    src.splitAt = nowStr();
    src.voided = "已裂变";
    if (CUR === sid) CUR = made[0].id;
    return made;
  }

  /* 从订单里删掉一个样本 */
  function removeSample(id) {
    SAMPLES = SAMPLES.filter(function (x) { return x.id !== id; });
    try { delete D[id]; } catch (e) {}
    if (CUR === id) CUR = "";
  }
  function enterOrder(oid, stage, sampleId) {
    var scroller = document.querySelector('#pager .order-list');
    LIST_RETURN = scroller ? {id:oid,top:scroller.scrollTop} : null;
    SCROLL_TOP_NEXT = true;
    OID = oid;
    BOUND = [];   /* 订单换了，整批访问器重新绑 */
    var list = samplesOf(oid);
    var first = (sampleId && list.find(sm=>sm.id===sampleId)) || (stage === 'recv' && list.find(pendingReceipt));
    CUR = (first || list[0])?.id || '';
    VIEW = "fill";
    DIRTY = false;
    pi = firstPageOf(stage ? stageKeys().indexOf(stage) : 0);
    save(); render();
    var pg = $("pager"); if (pg) pg.scrollTop = 0;
  }

  function openSample(id) {
    var sm = SAMPLES.filter(function (x) { return x.id === id; })[0];
    /* 进样本时切到它所属的订单，否则整批字段会读到别的订单 */
    if (sm && sm.oid && sm.oid !== OID) {
      OID = sm.oid;
      BOUND = [];   /* 整批访问器要重新绑到新订单 */
    }
    CUR = id; VIEW = "fill"; DIRTY = false;
    for (var i = 0; i < pages.length; i++) { if (pages[i].si === 0) { pi = i; break; } }
    render(); var pg = $("pager"); if (pg) pg.scrollTop = 0;
  }
  function toast(m) {
    var t = $("toast"); t.textContent = m; t.classList.add("on");
    clearTimeout(t._t); t._t = setTimeout(function () { t.classList.remove("on"); }, 1800);
  }
  function stampStage() {
    if (VIEW !== "fill" || !CUR) return;
    var cur = pages[pi]; if (!cur) return;
    var sk = S[cur.si].k, sm = stageSubject(sk); if (!sm) return;
    if (libraryStage(sk) && sk === "lib") { sm.at = nowStr(); return; }
    sm.st = sm.st || {};
    var st = sm.st[sk] || (sm.st[sk] = {});
    st.at = nowStr(sk);
    if (!st.by) st.by = (sk === "recv" ? (sdOf("recv").entry || sdOf("recv").recver || "") : (sdOf(sk).op || "")) || "实验员";
    sm.at = st.at;
    var idx = stageKeys().indexOf(sk);
    var row = document.querySelectorAll("#rail .rl")[idx];
    var em = row ? row.querySelector("em") : null;
    if (em) {
      /* 跟左侧栏同一套文案：说清还差多少，不重复「填写中」 */
      var pr = prog(idx);
      var miss = pr.tot - pr.done;
      em.textContent = !pr.tot ? "客户填写" : (miss > 0 ? ("还差 " + miss + " 项") : "已填完 · 待提交");
    }
  }
  function save() {
    if (DIRTY) { stampStage(); DIRTY = false; }
    try {
      localStorage.setItem(LS, JSON.stringify({ D: D, LD: LD, LIBRARIES: LIBRARIES, LIBSEL: LIBSEL, ORD: ORD, ORDERS: ORDERS, OID: OID,
        seq: seq, HIST: HIST, pi: pi, SAMPLES: SAMPLES, CUR: CUR, VIEW: VIEW }));
    } catch (e) {}
    persistRecoveryDraft();
    queuePush();
  }

  /* ===== 服务端同步 ===== */
  function hhmm() { var t = new Date(); return d2(t.getHours()) + ":" + d2(t.getMinutes()); }

  function snap() {
    return { D: D, LD: LD, LIBRARIES: LIBRARIES, librarySchema: 1, collaborationSchema: 1, ORD: ORD, ORDERS: ORDERS, OID: OID, SAMPLES: SAMPLES, seq: seq, HIST: HIST, LABSPLITS: LABSPLITS, STAFFADDTEST: STAFFADDTEST };
  }
  // 通用合并会从本地补齐缺失键，但重新排期时服务端删除 runName / loadExcluded 有业务含义。
  var RUN_KEYS=['sourceSampleId','runName','runIndex','executionCount','loadExcluded'];
  function sameRun(a,b) { return RUN_KEYS.every(k=>a?.[k]===b?.[k]); }
  function keepRunIdentity(rows,source) {
    var byId=new Map(source.map(sm=>[sm.id,sm]));
    for (var row of rows) {
      var original=byId.get(row.id);
      if (original && original.oid===row.oid && !sameRun(row,original)) RUN_KEYS.forEach(k=>copyKey(row,original,k));
    }
  }
  // 仅操作核对副本。已取消或改名的执行行不能继承旧页的后段填写，其他行和前序仍正常合并。
  function alignRunDraft(base,local,remote) {
    var before=new Map(base.SAMPLES.map(sm=>[sm.id,sm])), after=new Map(remote.SAMPLES.map(sm=>[sm.id,sm]));
    var changed=new Map(), orders=new Set(), warnings=new Set();
    function align(target,prior,fresh,key,name) {
      if (!target) return;
      if (draftComparable(target[key])!==draftComparable(prior?.[key]) && draftComparable(target[key])!==draftComparable(fresh?.[key])) warnings.add(name);
      copyKey(target,fresh,key);
    }
    for (var sm of local.SAMPLES) {
      var old=before.get(sm.id), now=after.get(sm.id);
      if (!old || !now || sameRun(old,now)) continue;
      var name=rowName(old,'load');
      changed.set(sm.id,name);
      orders.add(sm.oid);
      for (var sk of ['load','lib','seq','add']) {
        align(local.D[sm.id],base.D[sm.id],remote.D[sm.id],sk,name);
        align(sm.st,old.st,now.st,sk,name);
      }
    }
    for (var oid of orders) {
      if (remote.SAMPLES.some(sm=>sm.oid===oid && !sm.loadExcluded)) continue;
      var no=remote.ORDERS.find(order=>order.id===oid)?.no || oid;
      for (var stage of ['load','lib','seq','add']) align(local.ORD[oid],base.ORD[oid],remote.ORD[oid],stage,no);
    }
    for (var lib of local.LIBRARIES) {
      if (!changed.has(lib.sid)) continue;
      var id=lib.id, label=changed.get(lib.sid);
      align(local.LD,base.LD,remote.LD,id,label);
      align(lib,base.LIBRARIES.find(l=>l.id===id),remote.LIBRARIES.find(l=>l.id===id),'st',label);
    }
    keepRunIdentity(local.SAMPLES,remote.SAMPLES);
    return Array.from(warnings);
  }

  /* ===== 11·14 阶段拆分：组织解离 / 上机 =====
     原来两件事挤在一段（dissoc），订单级字段里还并排放着两个操作人，
     分不清哪个是解离的、哪个是上机的。拆开之后，上机的内容归到 load。
     老数据不能丢：解离条件、裂变过滤、质检照旧留在 dissoc，
     上机计划与结果整组搬到 load。跑一次就够，重复调用没有副作用。 */
  var LOAD_KEYS = ["onmachine", "execn", "ldate", "chip", "chiplot",
    "beads", "beadlot", "kittype2", "venue", "plan", "lop", "lochk", "lopdate",
    "cellnum", "cellvol", "nfvol", "seqno", "gem", "emul", "qc2", "abn"];

  function moveLoadFields(src, dst) {
    if (!src || !dst) return 0;
    var moved = 0;
    LOAD_KEYS.forEach(function (k) {
      [k, k + "__oth", k + "__t", k + "__abs", k + "__b", k + "__c"].forEach(function (kk) {
        if (!Object.prototype.hasOwnProperty.call(src, kk)) return;
        var v = src[kk];
        if (v !== undefined && String(v).trim() !== "" &&
            (dst[kk] === undefined || String(dst[kk]).trim() === "")) dst[kk] = v;
        try { delete src[kk]; } catch (e) {}
        moved++;
      });
    });
    return moved;
  }

  /* 老单没有「是否上门」这个开关，当年只有客户送样一种。
     推送上来的新单一定带 visit（真/假都写），老单缺这一格就会出现
     「上门日期」和「送样日期」同时显示或同时消失。按有没有日期补一个。 */
  function fillVisitDefault() {
    Object.keys(ORD || {}).forEach(function (oid) {
      var o = (ORD[oid] || {}).order;
      if (!o || o.visit !== undefined) return;
      var hasSend = String(o.senddate || "").trim() || String(o.collect || "").trim();
      o.visit = false;
      if (!hasSend && String(o.visitDate || "").trim()) o.visit = true;
    });
  }

  function migrateDissocSplit() {
    if (migratedSplit) return;
    migratedSplit = true;
    /* 订单级：ORD[oid].dissoc 里的上机字段搬到 ORD[oid].load */
    Object.keys(ORD || {}).forEach(function (oid) {
      var rec = ORD[oid];
      if (!rec) return;
      if (rec.dissoc) {
        rec.load = rec.load || {};
        moveLoadFields(rec.dissoc, rec.load);
        if (!Object.keys(rec.load).length) delete rec.load;
      }
    });
    /* 样品级：同一套搬法，外加上机阶段的状态标记 */
    (SAMPLES || []).forEach(function (sm) {
      if (sm.sourceSampleId || sm.loadExcluded || sm.runName) return;
      var d = (D || {})[sm.id];
      if (d && d.dissoc) {
        d.load = d.load || {};
        moveLoadFields(d.dissoc, d.load);
        if (!Object.keys(d.load).length) delete d.load;
      }
      /* 旧数据里上机做完的单子，dissoc 那个「已提交」其实是上机交的。
         拆开后上机要有自己的完成记录，否则已经上过机的单会显示成没开始。
         判据：上机日期、芯片、测序编号任意一个有值 = 上机确实做过。 */
      var dd = d && d.load || {};
      var didLoad = ["ldate", "chip", "seqno", "cellnum"].some(function (k) {
        return String(dd[k] || "").trim() !== "";
      });
      sm.st = sm.st || {};
      if (didLoad && !sm.st.load) {
        sm.st.load = { state: "已提交", at: (sm.st.dissoc && sm.st.dissoc.at) || nowStr() };
      }
    });
  }

  function applySnap(st, r) {
    if (!reviewPage) backupLocal();
    applying = true;
    lastRemote = JSON.parse(JSON.stringify(st));
    photoSeenRev=0;
    D = st.D || {}; ORD = st.ORD || {}; SAMPLES = st.SAMPLES || [];
    LD = st.LD || {}; LIBRARIES = st.LIBRARIES || [];
    ORDERS = st.ORDERS || []; OID = st.OID || (ORDERS[0] ? ORDERS[0].id : "");
    fixDupIds();
    seq = st.seq || {}; HIST = st.HIST || {};
    /* 裂变记录必须跟着服务端走：
       前端保存是整包推，这里不接住就会被空数组覆盖，
       裂变完那一瞬间记录就没了。 */
    LABSPLITS = st.LABSPLITS || [];
    /* 内勤登记的加测服务同样要接住：实验台整包保存不会带这份数据，
       不接住就会被空数组覆盖，实验员端看不到「该补文库明细」的提醒。 */
    STAFFADDTEST = st.STAFFADDTEST || [];
    /* 上机计划同理：不接住就会被空数组覆盖，实验员上机前看不到该做几次 */
    LOADPLAN = st.LOADPLAN || [];
    BOUND = [];   /* D 换过了，整批访问器要重新绑 */
    migrateDissocSplit();
    if (!SAMPLES.some(function (x) { return x.id === CUR; })) {
      CUR = SAMPLES[0] ? SAMPLES[0].id : "";
    }
    if (VIEW === "fill" && !curSample()) VIEW = "list";
    rev = r || 0;
    lastPushed = window.OaSync.serialize(snap());
    applying = false;
  }

  var svText = "", svCls = "";
  function svState(t, cls) {
    svText = t || ""; svCls = cls || "";
    ["saveState", "saveStateRail", "saveStateBar"].forEach(function (id) {
      var el = $(id); if (!el) return;
      el.textContent = t;
      el.className = (id === "saveStateRail" ? "rail-sv" : "sv") + (cls ? " " + cls : "");
      if (conflictBlocked && cls === 'bad') {
        el.setAttribute('role','button'); el.tabIndex=0; el.title='核对保存冲突';
        el.onclick=function(){resolveChanges();};
        el.onkeydown=function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();el.click();}};
      } else {
        el.removeAttribute('role'); el.removeAttribute('tabindex'); el.removeAttribute('title');
        el.onclick=el.onkeydown=null;
      }
    });
  }

  function queuePush() {
    if (applying || conflictBlocked || draftPaused) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(push, 900);
  }

  /* 关掉过的提示不再自动弹回来。
     没接数据库时每次保存都会判成冲突，这条提示就会一直挂着，
     挡住半个屏幕 —— 演示时最难受的就是它。现在点一次叉就安静，
     而且要记在本机：刷新、换页、重开演示都别再冒出来。
     真冲突的信息没有丢 —— 顶部保存状态一直写着「保存有冲突」，
     核对冲突的入口也还在原处，只是不再拿一个浮层挡着整张表。 */
  var migratedSplit = false;
  /* 分选那一组是收着的还是摊开的。渲染是整块重画的，
     不记一下，点开一填就又收回去，人会以为点击没生效。 */
  var SORT_OPEN = false;
  var NOTICE_MUTED_KEY = "yz-oa-notice-muted";
  var NOTICE_MUTED = (function () {
    try { return JSON.parse(localStorage.getItem(NOTICE_MUTED_KEY) || "{}") || {}; }
    catch (e) { return {}; }
  })();
  function muteNotice(message) {
    NOTICE_MUTED[message] = 1;
    try { localStorage.setItem(NOTICE_MUTED_KEY, JSON.stringify(NOTICE_MUTED)); } catch (e) {}
  }

  function collaborationNotice(message,label,action) {
    if (!conflictBlocked && NOTICE_MUTED[message]) return;
    $('collabMessage').textContent=message; $('collabAction').textContent=label;
    $('collabAction').onclick=action;
    if ($('collabX')) $('collabX').onclick=function(){
      muteNotice(message);
      hideCollaborationNotice();
    };
    $('collabNotice').hidden=false;
  }
  function hideCollaborationNotice() { $('collabNotice').hidden=true; }
  /* 保存成功说明冲突已经过去：把静音清掉，
     下次真出问题还得能提示，不能因为演示时关过一次就永远不吭声。 */
  /* 保存成功说明冲突已经过去，把静音一并清掉：
     下次真出问题还得能提示，不能因为演示时关过一次就永远不吭声。 */
  function clearNoticeMute() {
    NOTICE_MUTED = {};
    try { localStorage.removeItem(NOTICE_MUTED_KEY); } catch (e) {}
  }
  function recoveryKey() { return draftPrefix+encodeURIComponent(draftOwner)+':'+draftTab; }
  function archiveCurrentDraft() {
    var own=localStorage.getItem(recoveryKey());
    if(own){localStorage.setItem(recoveryKey()+'-kept-'+Date.now(),own);localStorage.removeItem(recoveryKey());}
  }
  function draftComparable(value) {
    function prune(v) {
      if(Array.isArray(v))return v.map(prune);
      if(v && typeof v==='object') {
        var out={};Object.keys(v).forEach(function(k){if(k==='__rev')return;var x=prune(v[k]);if(x!==undefined)out[k]=x;});
        return Object.keys(out).length?out:undefined;
      }
      return v;
    }
    // 当前打开哪一单是界面位置，不是共享表单的修改。
    var record=prune(value);
    if (record) delete record.OID;
    return window.OaSync.serialize(record);
  }
  function hasPendingEdits() { return !!lastPushed && draftComparable(snap())!==draftComparable(JSON.parse(lastPushed)); }
  /* 不再写本机恢复草稿：改动直接进云端，没有「本地草稿」这一层 */
  function persistRecoveryDraft() {
    try { localStorage.removeItem(recoveryKey()); } catch (e) {}
  }
  /* 历史草稿不再读取：一律以云端那份为准 */
  function readRecoveryDrafts() { return []; }
  function clearCompletionIntents(base,state) {
    window.OaCollaboration.completions(base,state).forEach(function(scope){
      var kind=scope.libraryId?'LIBRARIES':'SAMPLES',id=scope.libraryId||scope.sampleId;
      var row=(state[kind]||[]).filter(function(x){return x.id===id;})[0];
      var old=(base[kind]||[]).filter(function(x){return x.id===id;})[0];
      if(!row)return;var meta=old&&old.st&&old.st[scope.stage];
      if(meta)row.st[scope.stage]=JSON.parse(JSON.stringify(meta));else delete row.st[scope.stage];
    });return state;
  }
  function rollbackPendingCompletion() {
    if(!pendingCompletion)return;
    var scope=pendingCompletion.check.scope, rows=scope.libraryId?LIBRARIES:SAMPLES;
    var subject=rows.filter(function(x){return x.id===(scope.libraryId||scope.sampleId);})[0];
    if(subject) { if(pendingCompletion.previous)subject.st[scope.stage]=pendingCompletion.previous;else delete subject.st[scope.stage]; }
    pendingCompletion=null;renderSteps();
  }
  /* 读服务器那一份。三个坑在这里一起补：
     1. 请求没有超时，网关卡住时 Promise 永远不落地，recoveryBusy 一直是 true，
        「重试核对」于是点了毫无反应 —— 这是主要现象。
     2. 账号换过之后一律抛错，错误提示上又挂着「重试核对」，重试还是同一个错，
        变成死循环。改动只在内存、本机也不存草稿了，换个账号没有归属问题，
        直接认现在这个人继续填即可。
     3. 网络异常和信息不足要给能看懂的文案，不要只抛原始 message。 */
  function freshState(requireSameUser) {
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function(){ if(ctl) try{ctl.abort();}catch(e){} }, 15000);
    return fetch('api/state',{credentials:'include',cache:'no-store',signal:ctl?ctl.signal:undefined})
      .then(function(r){return r.json().then(function(j){
        if(!r.ok||!j.ok)throw new Error(r.status===401||r.status===403?'登录已失效，请重新登录后再核对':'暂时无法读取云端记录');
        var whose = j.me && j.me.id ? String(j.me.id) : '';
        if(whose && whose !== draftOwner) {
          if (requireSameUser) throw new Error('登录账号已变化');
          draftOwner = whose;
          identityAdopted = true;
        }
        return j;
      });})
      .catch(function(e){
        if(e && e.name === 'AbortError') throw new Error('读取云端记录超时，请检查网络后重试');
        throw e;
      })
      .finally(function(){ clearTimeout(timer); });
  }
  function rebaseEditor(remote,merged) {
    var oid=OID,sid=CUR;
    keepRunIdentity(merged.SAMPLES,remote.state.SAMPLES);
    applySnap(merged,remote.rev);OID=oid;CUR=sid;
    lastRemote=JSON.parse(JSON.stringify(remote.state));
    lastPushed=window.OaSync.serialize(Object.assign({},snap(),{ORD:remote.state.ORD,D:remote.state.D,LD:remote.state.LD||{},ORDERS:remote.state.ORDERS,SAMPLES:remote.state.SAMPLES,LIBRARIES:remote.state.LIBRARIES||[]}));
    conflictBlocked=false;draftPaused=false;render();persistRecoveryDraft();
  }
  function describeConflict(c,state) {
    var p=c.path,field=p[p.length-1],sk=p[2],sample,lib,oid;
    if(p[0]==='LD') {lib=(state.LIBRARIES||[]).filter(function(x){return x.id===p[1];})[0];sample=lib&&(state.SAMPLES||[]).filter(function(x){return x.id===lib.sid;})[0];}
    if(p[0]==='D'||p[0]==='SAMPLES')sample=(state.SAMPLES||[]).filter(function(x){return x.id===p[1];})[0];
    if(p[0]==='LIBRARIES') {lib=(state.LIBRARIES||[]).filter(function(x){return x.id===p[1];})[0];sample=lib&&(state.SAMPLES||[]).filter(function(x){return x.id===lib.sid;})[0];}
    oid=sample?sample.oid:p[0]==='ORD'?p[1]:'';
    var order=(state.ORDERS||[]).filter(function(x){return x.id===oid;})[0],label=field;
    S.forEach(function(s){s.pg.forEach(function(g){g.f.forEach(function(a){if(a[0]===field.replace(/^__/,'').split('__')[0])label=a[1];});});});
    if(p.indexOf('st')>=0)label=completionName(p[3])+'状态';
    return [order&&order.no,sample&&sample.name,lib&&lib.no,stageName(sk),label].filter(Boolean).join(' · ');
  }
  function displayValue(v) { return v===undefined||v===null||v===''?'（空）':typeof v==='object'?JSON.stringify(v):String(v); }
  function resolveChanges(draftItem,after) {
    identityAdopted=false;
    if(recoveryBusy||saving){
      /* 上一轮核对还挂着时静默返回，按钮点下去和没点一样，就是「重试核对无效」。
         明确说一句在核对中，用户知道要等，不会连点。 */
      toast(recoveryBusy?'正在核对云端最新记录，请稍候…':'正在保存，保存完成后会自动核对');
      return;
    }
    rollbackPendingCompletion();conflictBlocked=true;recoveryBusy=true;persistRecoveryDraft();
    $('shIn').innerHTML='<h3>正在读取最新记录…</h3><p>填写内容已保留，读取后将核对需要合并的修改。</p>';$('sheet').classList.add('on');
    freshState().then(function(remote){
      var base=draftItem?draftItem.draft.base:lastRemote;
      var local=JSON.parse(JSON.stringify(draftItem?draftItem.draft.state:snap()));
      clearCompletionIntents(base,local);
      var changedRuns=alignRunDraft(base,local,remote.state);
      var plan=window.OaCollaboration.plan(base,local,remote.state);
      function accept(choices){
        var merged=window.OaCollaboration.plan(base,local,remote.state,choices);
        if(merged.conflicts.length){toast('请逐项选择要保留的值');return;}
        if(draftItem){
          if(draftItem.key!==recoveryKey() && hasPendingEdits()) {persistRecoveryDraft();archiveCurrentDraft();}
          OID=draftItem.draft.view.oid;CUR=draftItem.draft.view.sid;pi=draftItem.draft.view.pi||0;LIBSEL[CUR]=draftItem.draft.view.library;VIEW='fill';
        }
        var adopted=identityAdopted;identityAdopted=false;
        rebaseEditor(remote,merged.state);hideCollaborationNotice();$('sheet').classList.remove('on');
        recoveryBusy=false;
        if(after){after();return;}
        push(function(ok){
          if(ok&&draftItem){try{if(localStorage.getItem(draftItem.key)===draftItem.raw)localStorage.removeItem(draftItem.key);}catch(e){}}
          if(ok)toast(adopted?'已按当前登录账号核对并保存':'已核对并保存，完成状态需另行确认');
        });
      }
      if(!plan.conflicts.length && !changedRuns.length){accept({});return;}
      var h='<h3>核对保存冲突</h3>';
      if(changedRuns.length)h+='<p data-run-conflict>销售计划已变更。应用后，'+esc(changedRuns.join('、'))+' 的上机及后续记录以云端为准，本机未保存的对应填写将被舍弃。</p>';
      if(plan.conflicts.length)h+='<p>未冲突字段会自动合并；请逐项选择冲突值。应用时仍会检查云端是否再次变化。完成确认需要重新操作。</p>';
      plan.conflicts.forEach(function(c,i){h+='<div class="conflict-row"><b>'+esc(describeConflict(c,remote.state))+'</b><label><input type="radio" name="conflict-'+i+'" value="remote">云端：'+esc(displayValue(c.remote))+'</label><label><input type="radio" name="conflict-'+i+'" value="local">本次填写：'+esc(displayValue(c.local))+'</label></div>';});
      h+='<div class="acts"><button class="btn" id="shClose">保留草稿，稍后处理</button><button class="btn pri" id="shOk">应用选择并保存</button></div>';
      $('shIn').innerHTML=h;$('sheet').classList.add('on');
      $('shClose').onclick=function(){recoveryBusy=false;$('sheet').classList.remove('on');collaborationNotice('本次填写已保留，保存前仍需核对冲突。','继续核对',function(){resolveChanges(draftItem,after);});};
      $('shOk').onclick=function(){var choices={};plan.conflicts.forEach(function(c,i){var checked=$('shIn').querySelector('input[name="conflict-'+i+'"]:checked');if(checked)choices[c.id]=checked.value;});accept(choices);};
    }).catch(function(e){recoveryBusy=false;$('sheet').classList.remove('on');svState(e.message,'bad');collaborationNotice(e.message+'，填写仍保留。','重试核对',function(){resolveChanges(draftItem,after);});});
  }
  function showRecoveryDrafts() {
    recoveryDrafts=readRecoveryDrafts();
    var h='<h3>恢复未保存的填写</h3><p>仅列出当前账号在本浏览器保存的草稿。恢复时先与最新云端内容核对，不自动确认实验完成。</p>';
    recoveryDrafts.forEach(function(item,i){var d=item.draft,order=(d.state.ORDERS||[]).filter(function(x){return x.id===d.view.oid;})[0];h+='<div class="draft-item"><b>'+esc(order?order.no:'订单草稿')+'</b> · '+esc(new Date(d.at).toLocaleString())+'<br><button class="btn mini" data-restore-draft="'+i+'">恢复并核对</button><button class="btn mini" data-discard-draft="'+i+'">删除此草稿</button></div>';});
    h+='<div class="acts"><button class="btn" id="shClose">稍后处理</button><button class="btn pri" id="shOk">保留草稿，使用云端内容</button></div>';
    $('shIn').innerHTML=h;$('sheet').classList.add('on');
    $('shClose').onclick=function(){$('sheet').classList.remove('on');};
    $('shOk').onclick=function(){
      if(recoveryBusy)return;recoveryBusy=true;
      freshState().then(function(remote){
        persistRecoveryDraft();
        try { archiveCurrentDraft(); }catch(e){throw new Error('草稿保留失败，请勿继续填写');}
        rollbackPendingCompletion();rebaseEditor(remote,remote.state);
        $('sheet').classList.remove('on');collaborationNotice('历史草稿仍保留，可稍后恢复。','查看草稿',showRecoveryDrafts);
      }).catch(function(e){toast(e.message);}).finally(function(){recoveryBusy=false;});
    };
    Array.prototype.forEach.call($('shIn').querySelectorAll('[data-restore-draft]'),function(b){b.onclick=function(){resolveChanges(recoveryDrafts[Number(b.dataset.restoreDraft)]);};});
    Array.prototype.forEach.call($('shIn').querySelectorAll('[data-discard-draft]'),function(b){b.onclick=function(){var item=recoveryDrafts[Number(b.dataset.discardDraft)];if(!confirm('确定删除这份未保存的草稿？此操作不能撤销。'))return;try{localStorage.removeItem(item.key);}catch(e){}showRecoveryDrafts();};});
  }

  function push(done, retriedPhoto) {
    if (conflictBlocked || draftPaused) { if (done) done(false); return; }
    if (saving || applying) { if (done) pushWaiters.push(done); return; }
    if (!authenticated) { if (done) done(false); return; }
    /* 还没读到服务器那一份之前，不许推，否则会把空内容盖上去 */
    if (!loaded) { if (done) done(false); return; }
    var body = window.OaSync.serialize(snap());
    var sent = JSON.parse(body);
    if (body === lastPushed || (lastPushed && !pendingCompletion && !hasPendingEdits())) {
      lastPushed = body;
      /* 内容没变，也算已保存：状态位要跟着更新，别让人以为没反应 */
      svState("已保存 " + hhmm(), "ok");
      if (done) done(true);
      pushWaiters.splice(0).forEach(function (fn) { try { fn(true); } catch (e) {} });
      return;
    }
    saving = true;
    svState("保存中…");
    function finish(ok) {
      var waiters = pushWaiters.splice(0);
      if (ok && window.OaSync.serialize(snap()) !== lastPushed) {
        pushWaiters = waiters;
        queuePush();
      } else {
        waiters.forEach(function (fn) { try { fn(ok); } catch (e) {} });
      }
      /* 如果上传期间又发生了编辑，原请求只覆盖了旧快照，完成后继续推最新内容。 */
      /* 失败时保留当前编辑，但暂停自动重试；否则一次过期版本会每 900ms 闪一次。 */
      if (ok && authenticated && loaded && window.OaSync.serialize(snap()) !== lastPushed) queuePush();
    }
    fetch("api/state", {
      method: "POST", credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: sent, baseState: lastRemote, completionCheck: pendingCompletion && pendingCompletion.check })
    }).then(function (r) { return r.json(); })
      .then(async function (j) {
        // A phone may finish linking an image before the editor's next poll.
        // Retry only a photo-only revision, never a review or a competing edit.
        if (j?.error==='version_conflict' && !retriedPhoto && !pendingCompletion) {
          var latest=await freshState(true);
          if (mergePhonePhotos(latest)) {
            saving=false;
            return push(done,true);
          }
        }
        saving = false;
        if (j && j.ok) {
          pendingCompletion=null;
          rev = j.rev || rev; remoteOk = true;
          if (j.state) {
            var checkpoint = Object.assign({}, sent, {
              D: j.state.D, LD: j.state.LD || {}, LIBRARIES: j.state.LIBRARIES || [], ORD: j.state.ORD, ORDERS: j.state.ORDERS, SAMPLES: j.state.SAMPLES
            });
            var merged = window.OaSync.reconcile(sent, JSON.parse(window.OaSync.serialize(snap())), checkpoint);
            var countChanged = reconcileCountSave(sent.D, checkpoint.D, merged.D);
            window.OaSync.assignInPlace(D, merged.D);
            window.OaSync.assignInPlace(ORD, merged.ORD);
            window.OaSync.assignInPlace(LD, merged.LD || {});
            LIBRARIES = merged.LIBRARIES || [];
            keepRunIdentity(merged.SAMPLES,checkpoint.SAMPLES);
            SAMPLES = merged.SAMPLES;
            if (j.state.LOADPLAN) LOADPLAN=j.state.LOADPLAN;
            ORDERS = merged.ORDERS;
            // Keep the comparison baseline detached from live form objects.
            // reconcile may reuse response rows; editing one must not edit its base.
            lastRemote = JSON.parse(JSON.stringify(j.state));
            lastPushed = window.OaSync.serialize(checkpoint);
            if (countChanged) refreshCountViews();
          } else lastPushed = body;
          svState(window.OaSync.serialize(snap()) !== lastPushed ? "仍有填写待保存…" : "已保存 " + hhmm(), window.OaSync.serialize(snap()) !== lastPushed ? "" : "ok");
          persistRecoveryDraft();
          updateLibraryProgress();
          if (done) {
            if (window.OaSync.serialize(snap()) !== lastPushed) pushWaiters.push(done);
            else done(true);
          }
          clearNoticeMute();
          finish(true);
          /* Install versions from this response in place. Never fetch and
             replace the form after a save: the user may already be typing. */
        } else {
          if (j && j.error === 'completion_review_required') {
            rollbackPendingCompletion(); conflictBlocked = true; persistRecoveryDraft();
            svState('记录有更新 · 请重新核对完成', 'bad');
            collaborationNotice('确认期间记录已更新。本次完成确认未写入，请同步并重新核对。','同步并核对',function(){resolveChanges();});
          } else if (j && (j.error === "version_conflict" || j.error === "reload_required" || j.error === "library_definition_locked")) {
            rollbackPendingCompletion();
            conflictBlocked = true;
            svState(j.error === "reload_required" ? "页面已更新 · 请刷新后继续" : j.error === "library_definition_locked" ? "已创建文库，试剂盒类型不能直接更改" : "保存有冲突 · 请处理，本次输入已保留", "bad");
            collaborationNotice('本次内容尚未保存，已保留草稿。请核对冲突后继续。','处理保存冲突',function(){resolveChanges();});
          } else {
            rollbackPendingCompletion();
            svState("保存失败" + (j && j.error ? " · " + j.error : ""), "bad");
          }
          persistRecoveryDraft();
          if (done) done(false);
          finish(false);
        }
      })
      .catch(function () {
        saving = false; svState("保存失败 · 网络连接异常", "bad");
        rollbackPendingCompletion(); persistRecoveryDraft();
        collaborationNotice('连接异常，当前填写已保留为本机草稿。重新连接后可核对并保存。','重新连接',function(){resolveChanges();});
        if (done) done(false);
        finish(false);
      });
  }

  function listBusy() {
    var selecting = CSS.supports('selector(select:open)') ? 'select:open' : 'select:focus';
    return document.querySelector('dialog.yz-record, #sheet.on, .fbar ' + selecting);
  }
  var photoPollBusy=false, photoSeenRev=0;
  var photoFields={recv:['recvimg'],dissoc:['countimg','microimg'],sort:['sortimg','beadimg'],load:['gem']};
  var countFields=['fconc','fviab'], countRetries=new Map();
  function photoRef(record,key) {
    return record?.[key+'__t'] || (key==='gem' && record?.oilimg__t) || '';
  }
  function autoCount(row,key) {
    var value=row?.countRead?.auto?.[key];
    return typeof value==='string' && value!=='' && row[key]===value;
  }
  function setInputValue(row,key,value) {
    if (key==='fconc') {
      if (value===concentration(row[key])) return;
      value=concentration(value,'raw');
    }
    if (countFields.includes(key) && row[key]!==value && row.countRead?.auto) delete row.countRead.auto[key];
    row[key]=value;
  }
  function copyKey(target,source,key) {
    if (source?.[key]===undefined) delete target[key];
    else target[key]=window.OaCollaboration.clone(source[key]);
  }
  function countEdited(local,saved,key) {
    return local?.[key]!==saved?.[key] || (autoCount(saved,key) && !autoCount(local,key));
  }
  // Never mark a local override as belonging to the image, even if the strings coincide.
  function installCountRead(target,source,manual) {
    copyKey(target,source,'countRead');
    if (target.countRead?.auto) for (var key of countFields) {
      if (manual.includes(key) || !autoCount(target,key)) delete target.countRead.auto[key];
    }
  }
  function setPhotoFile(row,key,file,abs,sid) {
    if (key==='countimg' && file!==photoRef(row,key)) {
      if (countEditable(sid)) for (var field of countFields) if (autoCount(row,field)) delete row[field];
      delete row.countRead;
    }
    row[key+'__t']=file;
    if (abs) row[key+'__abs']=abs;else delete row[key+'__abs'];
  }
  // Generic reconciliation fills missing keys. For a replaced image, absence is deliberate.
  function reconcileCountSave(sent,ack,merged) {
    var changed=false;
    for (var sid of Object.keys(merged)) {
      var before=sent[sid]?.dissoc, local=D[sid]?.dissoc, remote=ack[sid]?.dissoc, target=merged[sid]?.dissoc;
      if (!target || !(before?.countRead || local?.countRead || remote?.countRead || local?.countimg__t)) continue;
      var sameFile=photoRef(before,'countimg')===photoRef(local,'countimg');
      var manual=countFields.filter(k=>countEdited(local,before,k));
      if (!sameFile) for (var k of ['countimg__t','countimg__abs']) copyKey(target,local,k);
      for (var key of countFields) {
        if (!sameFile || manual.includes(key)) copyKey(target,local,key);
        else if (autoCount(before,key) || autoCount(remote,key) || remote?.countRead?.checked?.applied?.includes(key)) copyKey(target,remote,key);
      }
      installCountRead(target,sameFile?remote:local,manual);
      if (before?.countimg__t!==lastRemote?.D[sid]?.dissoc?.countimg__t ||
          !window.OaCollaboration.equal(local?.countRead,target.countRead) || countFields.some(k=>local?.[k]!==target[k])) changed=true;
    }
    return changed;
  }
  function mergeCountRead(before,after,live,checkpoint,sid,remote) {
    var from=before.dissoc,to=after.dissoc,local=live?.dissoc,saved=checkpoint?.dissoc;
    var oldFile=photoRef(from,'countimg'),file=photoRef(to,'countimg');
    if (!(oldFile || file) || !(from?.countRead || to?.countRead) ||
        (oldFile===file && window.OaCollaboration.equal(from?.countRead,to?.countRead))) return false;
    var manual=countFields.filter(k=>countEdited(local,saved,k));
    var show=live && (photoRef(local,'countimg')===file || photoRef(local,'countimg')===oldFile);
    // 核对结果独立于原 OCR。仅合并本次核对确实写入的草稿字段，其他差异仍走冲突核对。
    var checked=to?.countRead?.checked;
    var newCheck=checked && file && typeof checked.id==='string' && checked.id.trim() &&
      checked.id!==from?.countRead?.checked?.id && Array.isArray(checked.applied) &&
      sid && countEditable(sid) && countMode(sid,remote)==='edit';
    for (var key of countFields) {
      if (checked) {
        if (!newCheck || !checked.applied.includes(key) || typeof checked.values?.[key]!=='string' ||
            checked.values[key]!==to[key]) continue;
      } else {
        var filled=file && autoCount(to,key) && (autoCount(from,key) || !String(from?.[key]??'').trim());
        var cleared=oldFile!==file && autoCount(from,key) && (to?.[key]??'')==='';
        if (!filled && !cleared) continue;
      }
      copyKey(before.dissoc??={},to,key);
      if (checkpoint) copyKey(checkpoint.dissoc??={},to,key);
      if (show && !manual.includes(key)) copyKey(live.dissoc??={},to,key);
    }
    copyKey(before.dissoc??={},to,'countRead');
    if (checkpoint) copyKey(checkpoint.dissoc??={},to,'countRead');
    if (show) installCountRead(live.dissoc??={},to,manual);
    return true;
  }
  function mergePhonePhotos(reply) {
    var remote=reply?.state;
    if (!remote || !lastRemote || !lastPushed || !(reply.rev>rev) || reply.rev<photoSeenRev ||
        ((F.previewFlow || remote.rev!==undefined) && remote.rev!==reply.rev) ||
        (reply.me?.id && reply.me.id!==draftOwner)) return false;
    var base=JSON.parse(JSON.stringify(lastRemote)), saved=JSON.parse(lastPushed);
    var owners=new Map(remote.SAMPLES.map(sm=>[sm.id,sm.oid]));
    var changed=false;
    function patch(before,after,live,checkpoint,sid) {
      for (var stage of Object.keys(photoFields)) for (var key of photoFields[stage]) {
        var from=before[stage], to=after[stage];
        var keys=[key+'__t',key+'__abs'];
        if (key==='gem') keys.push('oilimg__t');
        var same=keys.every(k=>from?.[k]===to?.[k]);
        // A different local image in this slot belongs to the conflict resolver.
        if (!same && live && keys.some(k=>live[stage]?.[k]!==checkpoint[stage]?.[k]) &&
            keys.some(k=>live[stage]?.[k]!==to?.[k])) continue;
        if (key==='countimg' && mergeCountRead(before,after,live,checkpoint,sid,remote)) changed=true;
        if (same) continue;
        for (var record of [before,live,checkpoint]) if (record) {
          var row=record[stage] ??= {};
          for (var k of keys) {
            if (to?.[k]===undefined) delete row[k];else row[k]=to[k];
          }
        }
        changed=true;
      }
    }
    for (var sm of base.SAMPLES) {
      if (owners.get(sm.id)!==sm.oid || !remote.D[sm.id] || !D[sm.id]) continue;
      patch(base.D[sm.id] ??= {},remote.D[sm.id],D[sm.id],saved.D[sm.id] ??= {},sm.id);
    }
    // Original receipt rows can live outside the active sample list after a split.
    for (var [oid,list] of Object.entries(base.sampleLists || {})) {
      for (var [id,row] of Object.entries(list.removed || {})) {
        var incoming=remote.sampleLists?.[oid]?.removed?.[id]?.data;
        if (row.data && incoming) patch(row.data,incoming);
      }
    }
    photoSeenRev=reply.rev;
    // Only advance the save version if every other server field is unchanged.
    // Mixed revisions still show the new photos, but keep the old write guard.
    var candidate=Object.assign({},base,{rev:remote.rev,updatedAt:remote.updatedAt});
    var photosOnly=window.OaSync.serialize(candidate)===window.OaSync.serialize(remote);
    if (!changed && !photosOnly) return false;
    if (photosOnly) rev=reply.rev;
    lastRemote=photosOnly ? remote : base;
    lastPushed=window.OaSync.serialize(saved);
    if (changed) refreshPhotoViews();
    return photosOnly;
  }
  async function pollPhonePhotos(knownRev) {
    if (VIEW!=='fill' || document.hidden || window.frameElement?.hidden || photoPollBusy ||
        !loaded || !authenticated || saving || applying || recoveryBusy || completionPreparing || pendingCompletion || conflictBlocked || draftPaused) return;
    photoPollBusy=true;
    try {
      if (F.previewFlow && !Number.isSafeInteger(knownRev)) {
        var info=await fetch('api/order-record',{credentials:'include',cache:'no-store',signal:window.AbortSignal?.timeout?.(10000)});
        if (!info.ok) return;
        var version=(await info.json()).rev;
        if (!(version>rev) || version===photoSeenRev) return;
      }
      var latest=await freshState(true);
      if (VIEW!=='fill' || saving || applying || recoveryBusy || completionPreparing || pendingCompletion || conflictBlocked || draftPaused) return;
      var plan=latest.state.LOADPLAN?.find(p=>p.orderId===OID);
      var currentPlan=loadPlanOf(OID);
      if (latest.rev>rev && (!!plan!==!!currentPlan || plan?.notice?.id!==currentPlan?.notice?.id)) {
        if (listBusy() || DIRTY || hasPendingEdits() || document.querySelector('#photoBox.on,.cal.on,.picker.on')) return;
        rebaseEditor(latest,latest.state);
        svState('已同步上机计划','ok'); return;
      }
      mergePhonePhotos(latest);
    } catch (e) { /* A missed read is retried on the next visible tick. */ }
    finally { photoPollBusy=false; }
  }
  function readOnlyDetail() {
    return PANEL==='lab' && VIEW==='fill' && !pendingCompletion &&
      (S[pages[pi]?.si]?.k==='order' || !!$('pager').querySelector('.sbody.is-ro')) &&
      !document.querySelector('dialog[open],#photoBox.on,.cal.on,.picker.on');
  }
  function showingReviewStatus() {
    return PANEL==='review' || (PANEL==='lab' && VIEW==='list') || readOnlyDetail();
  }
  function refreshAfterSubmission(key) {
    if (key==='dissoc' && showingReviewStatus()) render();
    else renderSteps();
  }
  function pull(resume) {
    var keepEditor = (resume===true && VIEW==='fill' && F.previewFlow) || readOnlyDetail();
    var openOrder = OID, openSample = CUR, openPage=pi;
    if (listBusy() || !authenticated || !loaded || saving || applying || DIRTY || conflictBlocked || draftPaused || recoveryBusy || completionPreparing ||
        (VIEW === "fill" && !keepEditor) ||
        (window.OaSync.serialize(snap()) !== lastPushed && (!showingReviewStatus() || hasPendingEdits()))) {
      if (keepEditor || (!F.previewFlow && VIEW==='fill')) pollPhonePhotos();
      return;
    }
    var requestedSnapshot = window.OaSync.serialize(snap());
    fetch("api/state", { credentials: "include", cache: "no-store" })
      .then(function (r) {
        /* 身份过期不再中断使用：这轮拿不到新数据，下一轮继续 */
        return r.json();
      })
      .then(function (j) {
        if (!j?.ok || !j.state || (keepEditor && j.me?.id && j.me.id!==draftOwner)) return;
        if (saving || applying || DIRTY || conflictBlocked || draftPaused || recoveryBusy || completionPreparing || listBusy() ||
            (VIEW === 'fill' && (!keepEditor || pi!==openPage || (resume!==true && !readOnlyDetail()))) ||
            OID!==openOrder || CUR!==openSample || window.OaSync.serialize(snap()) !== requestedSnapshot) return;
        remoteOk = true;
        if ((j.rev || 0) > rev) {
          if (keepEditor && mergePhonePhotos(j)) return;
          var before = window.OaSync.serialize(snap());
          applySnap(j.state || {}, j.rev);
          if (keepEditor) {
            OID=openOrder;
            var remaining=orderRows(openOrder);
            CUR=remaining.some(function(x){return x.id===openSample;}) ? openSample : remaining[0]?.id || '';
          }
          render();
          if (window.OaSync.serialize(snap()) !== before) {
            svState("已同步 " + (j.editor || "他人") + " 的修改", "ok");
          }
        }
      })
      .catch(function () {});
  }

  /* 启动时先拉服务器那一份 */
  function loadRemote() {
    conflictBlocked = false;
    svState("读取中…");
    fetch("api/state", { credentials: "include" })
      .then(function (r) {
        return r.json().then(function (j) { return { response: r, body: j }; });
      })
      .then(function (result) {
        var r = result.response, j = result.body;
        if (r.status === 401 || r.status === 403 || !j || !j.ok) {
          /* 认不到身份或云端不通，也照常进页面用本地这份。
             身份只在拿得到时用来记「操作人」，不作为使用前提。 */
          remoteOk = false;
          var stFallback = (j && j.state) || {};
          draftOwner = (j && j.me && j.me.id) ? String(j.me.id) : "lab-shared";
          authenticated = true;
          applySnap(stFallback, (j && j.rev) || 0);
          loaded = true;
          render();
          lastPushed = window.OaSync.serialize(snap());
          svState("离线可填 · 已保存到本机", "");
          return;
        }
        authenticated = true;
        setAuthGate(false);
        remoteOk = true;
        var st = j.state || {};
        draftOwner = j.me && j.me.id ? String(j.me.id) : '';
        if (!draftOwner) draftOwner = 'lab-shared';
        recoveryDrafts = reviewPage ? [] : readRecoveryDrafts().filter(function(item){return item.draft.tab===previousDraftTab || Date.now()-item.draft.at>30000;});
        var srvHas = !!((st.ORDERS && st.ORDERS.length) || (st.SAMPLES && st.SAMPLES.length));
        if (srvHas) {
          applySnap(st, j.rev || 0);
          render();
          svState("已载入 " + (j.editor || "他人") + " 于 " + String(j.updatedAt || "").slice(5, 16).replace("T", " "), "ok");
        } else {
          applySnap(st,j.rev||0);render();
          svState("新订单 · 还没人填", "");
        }
        // Rendering may initialize empty field containers. Those are not user drafts.
        lastPushed = window.OaSync.serialize(snap());
        loaded = true;
        draftPaused = false;
        hideCollaborationNotice();
      })
      .catch(function () {
        /* 云端不通也照常可用：本机这份继续填，恢复后再同步 */
        remoteOk = false;
        if (!draftOwner) draftOwner = 'lab-shared';
        loaded = true;
        render();
        svState("离线可填 · 已保存到本机", "");
      }).finally(function(){ if (pendingOrderFocus) focusLinkedOrder(pendingOrderFocus); });
  }

  function setAuthGate(show, text) {
    var gate = $("authGate"), tip = $("authGateText"), retry = $("authGateRetry");
    if (!gate) return;
    if (text && tip) tip.textContent = text;
    gate.classList.toggle("off", !show);
    if (retry && !retry._bound) {
      retry._bound = true;
      retry.onclick = function () { setAuthGate(true, "正在确认登录状态…"); loadRemote(); loadMe(); };
    }
  }
  function load() {
    try {
      var o = JSON.parse(localStorage.getItem(LS) || "null");
      if (!o) return;
      var raw = o.D || {}, ks = Object.keys(raw);
      var legacy = ks.some(function (k) { return k === "recv" || k === "dissoc" || k === "lib" || k === "seq"; });
      if (legacy) {
        var r = raw.recv || {}, id = "s-legacy";
        D = {}; D[id] = raw;
        SAMPLES = [{ id: id, name: r.sname || "未命名样本", type: r.stype || "", species: r.species || "",
          prj: r.prj || "", batch: (raw.dissoc && raw.dissoc.batch) || "", at: nowStr(), st: {} }];
        CUR = id;
      } else {
        D = raw;
        SAMPLES = o.SAMPLES || [];
        CUR = o.CUR || (SAMPLES[0] ? SAMPLES[0].id : "");
      }
      seq = o.seq || {}; HIST = o.HIST || {}; pi = o.pi || 0;
      ORD = o.ORD || {};
      LD = o.LD || {}; LIBRARIES = o.LIBRARIES || []; LIBSEL = o.LIBSEL || {};
      fixDupIds();
      ORDERS = o.ORDERS || []; OID = o.OID || (ORDERS[0] ? ORDERS[0].id : "");
      BOUND = [];        /* D 换过了，访问器要重新绑 */
      migrateDissocSplit();
      fillVisitDefault();
      VIEW = "list";
    } catch (e) {}
  }

  /* 共享终端只接受当前会话的身份。 */
  var reviewExpiry;
  async function loadMe() {
    var version = ++identityVersion;
    var viewer=null;
    try {
      var response=await fetch('api/me',{credentials:'include',cache:'no-store'});
      var data=response.ok && await response.json();
      if (data?.authenticated && data.viewer?.id) viewer=data.viewer;
    } catch (e) {}
    if (version!==identityVersion) return;
    clearTimeout(reviewExpiry);
    if (viewer?.expiresAt) reviewExpiry=setTimeout(loadMe,Math.max(1000,viewer.expiresAt-Date.now()+100));
    if (labViewer?.id===viewer?.id && labViewer?.canReviewGrades===viewer?.canReviewGrades &&
        labViewer?.canReviewOwnGrades===viewer?.canReviewOwnGrades && labViewer?.reviewLogin===viewer?.reviewLogin &&
        labViewer?.reviewDesk?.id===viewer?.reviewDesk?.id) return;
    reviewSession=null;
    labViewer=viewer;
    ME=String(viewer?.username || viewer?.name || '').trim();
    if (PANEL==='review' && !reviewPage && !isGradeReviewer() && !(F.previewFlow && labViewer?.id)) PANEL='lab';
    render();
  }
  function refreshReviewView() {
    if (!document.hidden && !reviewSaving && showingReviewStatus()) pull();
  }
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) { loadMe();refreshReviewView(); } });
  window.addEventListener('focus',refreshReviewView);
  async function changeReviewer(form) {
    if (reviewSaving || !await new Promise(resolve=>push(resolve))) throw Error('请先保存当前填写');
    var body=form?{username:form.elements.username.value.trim(),password:form.elements.password.value}:{action:'logout'};
    var response=await fetch('api/review-session',{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    var reply=await response.json();
    if (!response.ok || !reply.ok) throw Error(reply.error || '登录状态未更新');
    await loadMe();
    if (form && !isGradeReviewer()) throw Error('审核登录未生效，请重试');
    PANEL=form || reviewPage?'review':'lab';VIEW='list';reviewSession=null;render();pull();
  }
  function reviewerLogin() {
    if (isGradeReviewer()) { changeReviewer(null).catch(e=>toast(e.message));return; }
    if (!labViewer?.reviewLogin) {
      toast(labViewer ? '当前工作台未启用审核登录，请联系管理员' : '未能读取登录状态，请刷新后重试');
      return;
    }
    var dialog=document.createElement('dialog');dialog.className='rv-login';
    dialog.innerHTML='<form><h2>审核登录</h2><label>账号<input required name="username" autocomplete="username"></label>'+
      '<label>密码<input required type="password" name="password" autocomplete="current-password"></label>'+
      '<div role="alert"></div><footer><button type="button" class="btn mini">取消</button><button class="btn mini pri" type="submit">登录</button></footer></form>';
    document.body.appendChild(dialog);
    dialog.onclose=()=>dialog.remove();
    dialog.querySelector('[type=button]').onclick=()=>dialog.close();
    dialog.querySelector('form').onsubmit=async function(e){
      e.preventDefault();
      var submit=this.querySelector('[type=submit]');submit.disabled=true;
      try { await changeReviewer(this);dialog.close(); }
      catch(err){ this.querySelector('[role=alert]').textContent=err.message;submit.disabled=false; }
    };
    dialog.showModal();
  }
  function reviewAccountButton() {
    if (!labViewer?.reviewLogin) return '';
    return '<button type="button" class="rv-account" data-review-account>'+ (isGradeReviewer()?esc(ME)+' · 退出审核':'审核登录')+'</button>';
  }
  function reviewAccess() {
    if (F.previewFlow && labViewer?.id && !labViewer.reviewLogin) return reviewPage ? '<a class="rv-account" href="./">返回实验工作台</a>' :
      '<a class="rv-account" href="review.html" target="_blank" rel="noopener" data-review-link>在新窗口打开</a>';
    if (isGradeReviewer() || labViewer?.reviewLogin) return reviewAccountButton();
    return '<span class="num" role="status">当前服务未连接评级审核</span>';
  }

  // 只在 staffPick 字段上分流；名单不参与登录身份和评级权限判断。
  window.addEventListener('yunzhun-member-options',()=>{
    // 保留正在编辑的输入和弹层；下次正常渲染也会读取最新名单。
    if (PANEL!=='lab' || VIEW!=='fill' || !loaded || DIRTY || saving || applying || pendingCompletion || listBusy() ||
        document.querySelector('dialog[open],#photoBox.on,.cal.on,.picker.on,input:focus,textarea:focus,select:focus')) return;
    render();
  });
  function memberList(key) {
    var role = /chk$/i.test(key) ? 'checker' : /op$/i.test(key) ? 'operator' : '';
    var names = window.YZ_MEMBER_OPTIONS?.[role];
    return Array.isArray(names) ? names : null;
  }
  function inMemberList(key, fallback) {
    var names = memberList(key) ?? fallback;
    return !names || names.includes(ME);
  }
  /* 选项来源：支持字符串键、数组、{n,enz} 对象数组、人员名单 */
  function optsOf(src, key) {
    var names = src === 'staffPick' && memberList(key);
    if (names) return names.concat('其他');
    var a = typeof src === "string" ? (F[src] || []) : (src || []);
    return a.map(function (t) { return (t && typeof t === "object") ? t.n : t; });
  }
  function historicalOption(key, o, value) {
    // 旧值只在本格回显，不把已停用或已移除的人重新加入可选项。
    var disabled = (o.o || o.s) === 'staffPick' && memberList(key) ? ' disabled' : '';
    return '<option selected' + disabled + '>' + esc(value) + '</option>';
  }
  /* 条件字段是否显示（多选字段按分隔符判断） */
  /* when 的目标值可以是单个值，也可以是一组值（命中任一即显示） */
  function whenHit(v, want) {
    var arr = String(v).indexOf("|") >= 0 ? String(v).split("|") : [String(v)];
    if (Object.prototype.toString.call(want) === "[object Array]") {
      for (var i = 0; i < want.length; i++) {
        if (arr.indexOf(String(want[i])) >= 0) return true;
      }
      return false;
    }
    return arr.indexOf(String(want)) >= 0;
  }
  function vis(sk, f) {
    var w = f[3] && f[3].when;
    if (!w) return true;
    /* 布尔值要先转成字符串再比。
       直接 String(v || "") 会把 false 变成空串，
       于是「上门=false」永远匹配不到 when:["visit","false"]，
       客户送样的单反而看不到送样日期。 */
    var raw = sdOf(sk)[w[0]];
    var s = raw === true ? "true" : raw === false ? "false" : String(raw || "");
    return whenHit(s, w[1]);
  }
  /* 这个字段被谁依赖：改了要重渲染，条件字段才会出现 */
  function dependents(sk, k) {
    var s = S.filter(function (x) { return x.k === sk; })[0];
    if (!s) return false;
    var hit = false;
    s.pg.forEach(function (g) {
      g.f.forEach(function (a) {
        var o = a[3] || {};
        if (o.when && o.when[0] === k) hit = true;
        /* 候选跟着某个字段走，或显式声明了依赖 */
        if (o.dyn === k) hit = true;
        if (o.dep && o.dep.indexOf(k) >= 0) hit = true;
        /* 自动字段的来源指向我（酶种类跟着解离方案） */
        if (o.from === k) hit = true;
      });
    });
    return hit;
  }
  /* 本页可见字段 */
  function fieldsOf(si, pj) {
    var s = S[si];
    return s.pg[pj].f.map(function (a) { return { f: a, key: a[0] }; })
      .filter(function (o) { return vis(s.k, o.f); });
  }

  /* 同源字段：显示与来源完全一致（送达日期时间 → 入库日期 / 操作日期时间） */
  function sameVal(sk, o) {
    var d = sdOf(sk);
    var dv = String(d[o.from] || "").trim();
    var tv = o.from2 ? String(d[o.from2] || "").trim() : "";
    var md = dv.match(/^(\d{4}-\d{2}-\d{2})(?:[\sT]+(\d{1,2}:\d{2}))?/);
    var dpart = md ? md[1] : "";
    var tpart = (md && md[2]) ? md[2]
      : (((tv.match(/(\d{1,2}:\d{2})/) || [])[1]) || ((dv.match(/(\d{1,2}:\d{2})/) || [])[1]) || "");
    if (o.fmt === "date") return dpart;
    if (o.fmt === "time") return tpart;
    if (o.fmt === "datetime") return (dpart + (dpart && tpart ? " " : "") + tpart).trim();
    return dv;
  }
  /* 把某阶段所有同源字段刷成来源的值，再把所有日期/时间控件按存储重画 */
  function syncSame(sk) {
    var st = S.filter(function (x) { return x.k === sk; })[0];
    if (!st) return;
    var d = sdOf(sk);
    st.pg.forEach(function (g) {
      g.f.forEach(function (a) {
        if (a[2] !== "same") return;
        d[a[0]] = sameVal(sk, a[3] || {});
      });
    });
    refreshPickers(sk);
  }
  /* 阶段内所有日期/时间控件，一律从存储取值重画，保证几处显示完全一致 */
  function refreshPickers(sk) {
    var d = sdOf(sk);
    Array.prototype.forEach.call(document.querySelectorAll(".pg.on .picker[data-pick]"), function (el) {
      var k = el.dataset.pick, part = el.dataset.part || "", raw = String(d[k] || ""), val = "";
      var dm = raw.match(/^(\d{4}-\d{2}-\d{2})/), tm = raw.match(/(\d{1,2}:\d{2})/);
      if (part === "t") val = tm ? tm[1] : "";
      else if (part === "d") val = dm ? dm[1] : "";
      else val = el.classList.contains("timefield") ? (tm ? tm[1] : "") : (dm ? dm[1] : "");
      var pv = el.querySelector(".pv");
      if (pv) {
        var ph = (part === "t") ? "时间" : (part === "d" ? "选择日期" :
          (el.classList.contains("timefield") ? "点击选择时间" : "点击选择日期"));
        pv.textContent = val || ph;
        pv.classList.toggle("ph", !val);
      }
      el.classList.toggle("filled", !!val);
    });
  }

  /* 计算与联动 */
  var SHIP_TEMP = { "冰袋/碎冰": "4 ℃", "干冰": "-80 ℃", "液氮": "-196 ℃", "常温": "常温" };
  /* ===== ABCD 评级 =====
     规则整段在 grade.js 里，这里只留同名引用 ——
     实验台的评级、审核页的复核、确认单上的等级用的是同一份代码。
     规则表本身（四项阈值、黑名单、高风险、物种白名单）
     连同注释都在 grade.js，改规则只改那一处。 */
  var GRADE_RULES = window.GRADE;
  if (!GRADE_RULES) throw new Error('grade.js 没加载：评级规则缺失');
  var GRADE_ITEMS = GRADE_RULES.items;
  var GRADE_DESC = GRADE_RULES.desc;
  var gradeSecond = GRADE_RULES.second;
  var fmt0 = GRADE_RULES.fmt0;
  function gradesReady(rows) {
    for (var sm of rows) {
      var result=gradeOfSample(sm);
      if (!result.g) { toast(sm.name+'：请补齐'+result.lack.join('、')); return false; }
    }
    return true;
  }

  /* 算等级：四项各自判级取最差，再看部位和物种要不要往上抬。
     返回值 { g, why, lack, n, rise, hits, base }，含义见 grade.js。 */
  function calcGrade(d, dOrd) {
    var values = window.gradeInputs ? window.gradeInputs(d) : d;
    var result = GRADE_RULES.calc(values, dOrd || (ORD[OID] || {}).order || {});
    result.lack = result.lack.map(name=>({'活力':'活率','杂质比':'碎片率'}[name] || name));
    return result;
  }
  function liveTotal(d) {
    if (!window.gradeInputs) return num(d.fvol) * num(d.fconc);
    var values = window.gradeInputs(d);
    return values.fvol * values.fconc || 0;
  }

  function CALC(sk, key) {
    var d = sdOf(sk), v;
    /* 上机细胞数固定 2 万：这一格不再是输入，也不是「待算」，
       直接给常量。老单里已经填过的值还在数据里，只是不再显示成可改。
       改用一个常量而不是散在各处的字面量，将来要调只动这一行。 */
    if (sk === "load" && key === "cellnum") return LOAD_CELL_FIXED;
    if (sk === "recv" && key === "temp") {
      return SHIP_TEMP[d.ship] || "";
    }
    if (sk === "dissoc" && key === "enz") {
      var kits = F.dissocKits || [];
      for (var i = 0; i < kits.length; i++) { if (kits[i].n === d.kit) return kits[i].enz || ""; }
      return "";
    }
    if (sk === "recv" && key === "total") v = num(d.vol) * num(d.conc);
    else if (sk === "dissoc" && key === "ftotal") v = liveTotal(d);
    else if (sk === "lib" && key === "cdnat") v = num(d.cdna) * num(d.cdnv);
    else if (sk === "lib" && key === "libtotal") v = num(d.libc) * num(d.libv);
    else return "";
    return v ? fmt(v) : "";
  }
  /* ===== 测序编号：前缀由订单的「上机试剂盒类型」决定，数字共用一条流水号 ===== */
  function seqRuleOf() {
    var kt = ((ORD[OID] || {}).order || {}).kittype || "";
    var rs = F.seqRules || [];
    for (var i = 0; i < rs.length; i++) { if (rs[i].k === kt) return rs[i]; }
    return null;
  }
  /* 编号只由服务端事务分配，渲染过程不再分号。 */
  function ensureLibraries() { return false; }

  /* 自动补发测序编号。
     旧实现只在「前缀多于一个」时分号，于是 10X 3端 v4（GEMX）这种
     只产出一个文库的试剂盒永远分不到号，界面一直挂着
     「填好上机试剂盒类型后按类型自动编号」的提示 —— 可类型其实早填好了。
     现在改成：只要这张单有试剂盒类型、样本还没分过文库，就请服务端按事务
     统一发号（编号必须由服务端发，浏览器只负责读）。 */
  var autoSeqBusy = false, autoSeqTried = {};
  function autoAssignSeqNos() {
    if (autoSeqBusy || applying || !authenticated || !loaded) return;
    var oid = OID;
    if (!oid || autoSeqTried[oid]) return;
    var rule = seqRuleOf();
    if (!rule || !rule.pre || !rule.pre.length) return;
    var list = stageSamples(oid,'load');
    if (!list.length || F.previewFlow || list.some(sm=>sm.runName || sm.sourceSampleId)) return;
    var need = list.some(function (sm) { return !librariesOf(sm.id).length; });
    if (!need) return;
    autoSeqTried[oid] = true;
    autoSeqBusy = true;
    /* 不上机的样品不请号：没到上机就没有测序编号 */
    var counts = {};
    list.forEach(function (sm) {
      var onm = String(((D[sm.id] || {}).load || {}).onmachine || '').trim();
      if (onm === '否') return;
      counts[sm.id] = Number(sm.executionCount) || 1;
    });
    if (!Object.keys(counts).length) { autoSeqTried[oid] = true; return; }
    fetch('api/state', {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'prepare_libraries', orderId: oid, counts: counts })
    }).then(function (r) { return r.json(); }).then(function (j) {
      autoSeqBusy = false;
      if (!j.ok) throw new Error(j.error || '分配失败');
      applySnap(j.state, j.rev); OID = oid; render();
    }).catch(function (e) {
      autoSeqBusy = false;
      toast('测序编号没生成：' + e.message);
    });
  }

  /* 文库测序编号仅由服务端分配；旧样品保留原编号供显式迁移。 */
  function seqNoVal(sid,legacy) {
    var list=librariesOf(sid),rule=seqRuleOf();
    if (!list.length) return String(legacy || '').trim() || (F.previewFlow && !rule ? '编号待核对' : '');
    var numbers=list.filter(l=>!l.pendingNumber).map(l=>l.no).filter(Boolean);
    var pending=numbers.length!==list.length || (rule && (list.length!==rule.pre.length ||
      list.some((lib,i)=>!String(lib.no).startsWith(rule.pre[i]) || !String(lib.no).endsWith(rule.suf?.[i] || ''))));
    return [...numbers,...(pending?['编号待核对']:[])].join('、');
  }

  /* 自动生成编号 */
  function gen(sk, key, pre) {
    var k = sk + "." + key;
    if (!seq[k]) { seq[k] = Math.floor(Math.random() * 6) + 1; }
    var v = pre + "-" + ddstr() + "-" + d2(seq[k]);
    sdOf(sk)[key] = v;
    return v;
  }
  /* 跨阶段取值 */
  function from(path) {
    /* 测序编号已经跟着上机走，不在解离那一段了 */
    if (path === "load.seqno" && librariesOf(CUR).length) return selectedLibrary().pendingNumber?'编号待核对':selectedLibrary().no;
    /* ord: 前缀 = 取订单级（ORD）上的值。
       分选方法这类「客户建单时就填过」的字段属于订单，
       实验员这边只读同步，不能再让他在样品上填第二遍。 */
    if (path.indexOf("ord:") === 0) {
      var q = path.slice(4).split(".");
      var rec = ORD[OID] || {};
      /* 三层找：订单阶段区（order.sort）→ 内勤同步来的原始 data（data.sort）
         → 老数据里实验员自己填在样品上的那份（兼容，只读用）。 */
      var got = (rec[q[0]] || {})[q[1]];
      if (got === undefined || String(got).trim() === "") got = (rec.data || {})[q[1]];
      /* 老数据：实验员当年把分选方法填在解离这一段上，读回来当回显用 */
      if (got === undefined || String(got).trim() === "") got = sdOf("dissoc")[q[1]];
      return got || "";
    }
    var p = path.split("."); return sdOf(p[0])[p[1]] || "";
  }

  /* ===== 顶部 ===== */
  /* 只重画左栏：预警、总表这些面板不走 renderSteps，
     切过去以后「订单列表」的高亮还留着，看着像点错了。 */
  function renderRailOnly() {
    try { renderSteps(); } catch (e) {}
  }

  /* 左栏高亮别指望「重绘一次就对了」：预警页那次渲染里只要有一处抛错，
     末尾的重绘就永远走不到，用户看到的还是旧的亮项。
     改成直接改类名：两行代码，不受任何渲染流程影响。 */
  function syncRailActive() {
    var rl = document.getElementById("railList");
    var ra = document.getElementById("railAlert");
    var rall = document.getElementById("railAll");
    var onList = (PANEL === "lab" && VIEW === "list");
    if (rl) rl.classList.toggle("on", onList);
    if (ra) ra.classList.toggle("on", PANEL === "alert");
    if (rall) rall.classList.toggle("on", PANEL === "all");
    var rv = $("railReview") || $("railReviewPreview");
    if (rv) rv.classList.toggle("on", PANEL === "review");
  }

  /* 阶段进度条：横排一条，放在表单顶部。
     宽屏也在顶部——左栏只有两百来像素，竖着堆五行会把视线从表单拉走。 */
  function progStrip() {
    /* 常驻阶段条：34px 一直显示，阶段名也一直显示，点一下就切段。
       以前默认 6px、要鼠标移到屏幕顶部才展开，填表时想确认
       「我在第几段、后面还剩几段」得先把鼠标甩上去，很别扭。 */
    var cur = pages[pi] ? pages[pi].si : 0;
    return '<div class="top-prog">' +
      S.map(function (s, si) {
        var on = si === cur;
        var stt = stageState(s.k);
        /* 三档，跟用户口径一致：
             绿 = 已经走完（当前段之前的，或者已提交的）
             深绿 = 正在做（当前这一段）
             灰 = 还没开始
           「客户填写」属于不用实验员填的段，走过之后同样算绿。 */
        var state;
        if (on) state = "on";
        else if (stt === "已提交" || (F.previewFlow ? stt === "客户填写" : si < cur)) state = "done";
        else state = "idle";
        var mark = stt === "客户填写" ? "（客户填）" : "";
        /* 不放 title：名字已经常驻显示，再挂 title 只会多出一个悬停灰框，
           正是这次要去掉的那种「要悬停才看见」的提示。 */
        return '<button class="rp2 rp2-' + state + (on ? " on" : "") +
          '" type="button" data-si="' + si + '"' + (on ? ' aria-current="step"' : '') +
          (mark ? ' aria-label="' + esc(s.n + mark) + '"' : '') + '>' +
          '<b>' + esc(s.n) + '</b></button>';
      }).join("") + "</div>";
  }

  function renderSteps(batchProcs) {
    var h = "", lastSi = -1;
    // 列表同步不初始化当前样本的空表单，否则下一次拉取会误判为本机编辑。
    if (VIEW === 'fill') S.forEach(function (s, si) {
      if (lastSi >= 0 && lastSi !== si) h += '<span class="sep">›</span>';
      var pr = prog(si);
      var on = pages[pi] && pages[pi].si === si;
      /* 以前是 pr.pct === 100 就标「已完成」，而 prog() 在「这一段没有
         实验员要填的必填项」时返回 pct=100（0/0 当成满进度）。
         结果建库、测序、加测这些客户填的段全被涂成绿框，和真正所在的
         当前阶段撞脸 —— 走到第三段，第一段还亮着，人看不出自己在哪。
         现在拆成三种互斥状态：当前 / 真的填完了 / 客户填不用管。 */
      var noFields = !pr.tot;
      var full = !noFields && pr.done === pr.tot;
      var cls = "st" + (on ? " on" : "") + (full ? " done" : "") + (noFields ? " cust" : "");
      var sub = noFields ? "客户填"
        : (full ? "✓ 已填完" : (pr.done + "/" + pr.tot));
      h += '<button class="' + cls + '" type="button" data-si="' + si + '">' + s.s +
           '<span class="stp">' + sub + "</span></button>";
      lastSi = si;
    });
    $("steps").innerHTML = (VIEW === "fill") ? h : "";
    /* 填单时整条导航收起，只留返回和进度：CSS 认这个类 */
    document.body.classList.toggle("filling", VIEW === "fill" && PANEL === "lab");
    var rail = document.getElementById("rail");
    if (rail) {
      var od = ORDERS.filter(function (x) { return x.id === OID; })[0];
      var an = 0;
      try { an = alertCount(); } catch (e) {}
      var onList = (PANEL === "lab" && VIEW === "list");
      /* 左栏不放假标题：页面自己已经有标题，
      /* 左栏只做导航。填单时不出现导航，只留返回和进度条。
         进度条按时间线竖排，一行一个阶段，状态写在右边。 */
      var rh = "";
      if (VIEW === "fill") {
        var progress = S.map(function (s, si) {
            var pr = prog(si);
            var on = pages[pi] && pages[pi].si === si;
            var stt = stageState(s.k), last = stageLast(s.k), by = stageBy(s.k);
            var subSummary = stageSubSummary(s.k);
            var line;
            if (subSummary) {
              line = subSummary;
            } else if (stt === "已提交") {
              line = "已提交" + (last ? " · " + last : "") + (by ? " · " + by : "");
            } else if (stt === "客户填写") {
              line = "客户填写";
            } else if (stt === "待保存") {
              line = "待保存";
            } else if (stt === "未开始") {
              line = "未开始";
            } else {
              var miss = pr.tot - pr.done;
              line = miss > 0 ? ("还差 " + miss + " 项") : "已填完 · 待提交";
            }
            var state = (stt === "已提交" || stt === "客户填写") ? "done"
              : (pr.pct > 0 ? "doing" : "idle");
            return '<button class="rp' + (on ? " on" : "") + " rp-" + state +
              '" type="button" data-si="' + si + '">' +
              '<i class="rp-dot"></i>' +
              '<b>' + esc(s.n) + "</b>" +
              '<em>' + esc(line) + "</em></button>";
          }).join("");
        // 输入框失焦也会更新进度。按下到松开之间不能替换工具栏，否则第一次点击会丢失。
        var currentProgress = !batchProcs && rail.querySelector('.rail-prog');
        if (currentProgress) currentProgress.innerHTML = progress;
        else rh = '<button class="rail-back" type="button" id="railBack" title="返回订单列表" aria-label="返回订单列表">' + orderIcon('ArrowLeft') + '<span>返回订单列表</span></button>' +
          (od ? '<strong class="rail-order" title="' + esc(od.no) + '">' + esc(od.no) + '</strong>' : '') +
          '<button id="railExport" type="button" title="导出与存档" aria-label="导出与存档">' + orderIcon('Download') + '</button>' +
          '<div class="rail-prog" hidden>' + progress + '</div>' +
          '<p class="rail-foot">版本 <b id="vtag">v5.0</b></p>';
      } else {
        var an = 0;
        try { an = alertCount(); } catch (e) {}
        var onList = (PANEL === "lab" && VIEW === "list");
        rh = '<nav class="rnav">' +
          '<button class="rnav-i' + (onList ? " on" : "") +
          '" type="button" id="railList">' +
          '<span class="rnav-t">订单列表</span>' +
          '<span class="rnav-n">' + ORDERS.length + "</span></button>" +
          '<button class="rnav-i' + (PANEL === "alert" ? " on" : "") +
          (an ? " has" : "") + '" type="button" id="railAlert">' +
          '<span class="rnav-t">进度预警</span>' +
          '<span class="rnav-n' + (an ? " warn" : "") + '">' +
          (an > 99 ? "99+" : an) + "</span></button>" +
          (function () {
            if (!isGradeReviewer() && !F.previewFlow) {
              if (!labViewer?.reviewLogin) return '';
              return '<button class="rnav-i" type="button" id="railReviewLogin" aria-haspopup="dialog" title="审核登录"><span class="rnav-t">评级审核</span></button>';
            }
            var rn=reviewQueue().length,railId=isGradeReviewer()?'railReview':'railReviewPreview';
            return '<button class="rnav-i' + (PANEL === "review" ? " on" : "") +
              (rn ? " has" : "") + '" type="button" id="'+railId+'">' +
              '<span class="rnav-t">评级审核</span>' +
              '<span class="rnav-n' + (rn ? " warn" : "") + '">' +
              (rn > 99 ? "99+" : rn) + "</span></button>";
          })() +
          '<button class="rnav-i" type="button" id="railPhotos">' +
          '<span class="rnav-t">拍照上传</span></button>' +
          '<button class="rnav-sub' + (PANEL === "all" ? " on" : "") +
          '" type="button" id="railAll">样本总表</button>' +
          "</nav>" +
          '<p class="rail-foot">版本 <b id="vtag">v5.0</b></p>';
      }
      if (rh) rail.innerHTML = rh;
      fillRoles();
      var rb = document.getElementById("railBack");
      if (rb) rb.onclick = backToList;
      if ($('railExport')) $('railExport').onclick = exportPanel;
      if (batchProcs?.length && $('railExport')) addBatchButtons($('railExport'), S[pages[pi].si].k, batchProcs);
      /* 「订单列表」这条一直没绑点击：能亮不能点，全靠撤销才能回去。
         这次补上：任何面板下点它都回到列表。 */
      var rl = document.getElementById("railList");
      if (rl) rl.onclick = function () {
        PANEL = "lab";
        VIEW = "list";
        syncRailActive();
        render();
        var pg = $("pager"); if (pg) pg.scrollTop = 0;
      };
      var ra = document.getElementById("railAlert");
      if (ra) ra.onclick = function () {
        PANEL = PANEL === "alert" ? "lab" : "alert";
        VIEW = "list";
        syncRailActive();      /* 先亮，渲染慢半拍也不会看着点错了 */
        render();
        var pg = $("pager"); if (pg) pg.scrollTop = 0;
      };
      syncRailActive();
      if ($('railReviewLogin')) $('railReviewLogin').onclick=reviewerLogin;
      var rvB = $('railReview') || $('railReviewPreview');
      if (rvB) rvB.onclick = function () {
        if (!labViewer?.id) { toast('正在读取登录状态，请稍后重试');loadMe();return; }
        reviewSession=null;
        PANEL = PANEL === "review" ? "lab" : "review";
        VIEW = "list";
        syncRailActive();
        render();
        refreshReviewView();
        var pg = $("pager"); if (pg) pg.scrollTop = 0;
      };
      var rall = document.getElementById("railAll");
      if (rall) rall.onclick = function () {
        PANEL = PANEL === "all" ? "lab" : "all";
        VIEW = "list";
        syncRailActive();
        render();
        var pg = $("pager"); if (pg) pg.scrollTop = 0;
      };
      /* 拍照上传是独立整页（photos.html），不占面板：
         它有自己的一套接口和手机端布局，塞进面板会丢状态。
         这里只负责跳过去，不参与 PANEL/VIEW 的切换。 */
      var rph = document.getElementById("railPhotos");
      if (rph) rph.onclick = function () {
        if (!hasPendingEdits() && !saving) { location.href='photos.html'; return; }
        push(function(ok){ if(ok)location.href='photos.html';else toast('请先保存当前修改'); });
      };
    }
    /* .rp 是填单时左栏那排阶段按钮，漏了它点了没反应 */
    Array.prototype.forEach.call(document.querySelectorAll(".st, .rl[data-si], .rp[data-si], .rp2[data-si]"), function (b) {
      b.onclick = function () {
        var si = +b.dataset.si;
        for (var i = 0; i < pages.length; i++) { if (pages[i].si === si) { go(i); return; } }
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll(".rl[data-sid]"), function (b) {
      b.onclick = function () { openSample(b.dataset.sid); };
    });
    if (svText) svState(svText, svCls);
  }
  function prog(si) {
    var s = S[si], tot = 0, done = 0;
    s.pg.forEach(function (p) {
      p.f.forEach(function (a) {
        var kind = a[2], opt = a[3] || {};
        if (kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" || kind === "idxseq" || kind === "same" || kind === "cust") return;
        if (opt.when && !vis(s.k, a)) return;
        if (opt.rq === false) return;
        tot++;
        var v = sdOf(s.k)[a[0]];
        if (v !== undefined && String(v).trim() !== "" && (kind !== "p2" || (String(sdOf(s.k)[a[0] + "__b"] || "").trim() !== "" && String(sdOf(s.k)[a[0] + "__c"] || "").trim() !== ""))) done++;
      });
    });
    return { tot: tot, done: done, pct: tot ? Math.round(done / tot * 100) : 100 };
  }

  /* ===== 自绘日期面板：比浏览器自带更大，整个输入框任意位置可点开 ===== */
  var CALICON = '<span class="dico" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3.5v3M16 3.5v3"/></svg></span>';
  var CAL = { key: null, sk: null, el: null, part: "", y: 0, m: 0 };
  function p2(n) { return (n < 10 ? "0" : "") + n; }
  function calPanel() {
    var p = document.getElementById("calPanel");
    if (!p) {
      p = document.createElement("div");
      p.id = "calPanel"; p.className = "cal";
      p.addEventListener("click", onCalClick);
      document.body.appendChild(p);
    }
    return p;
  }
  function calValue() {
    var raw = String(sdOf(CAL.sk)[CAL.key] || "");
    return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : "";
  }
  function drawCal() {
    var p = calPanel(), sel = calValue(), y = CAL.y, m = CAL.m;
    var startDow = (new Date(y, m, 1).getDay() + 6) % 7;
    var days = new Date(y, m + 1, 0).getDate();
    var t = formNow(CAL.sk,CAL.key), today = t.getFullYear() + "-" + p2(t.getMonth() + 1) + "-" + p2(t.getDate());
    var h = '<div class="cal-h"><button class="cal-nav" type="button" data-nav="-1" aria-label="上个月">&#8249;</button>' +
      '<b>' + y + " 年 " + (m + 1) + ' 月</b>' +
      '<button class="cal-nav" type="button" data-nav="1" aria-label="下个月">&#8250;</button></div>' +
      '<div class="cal-w"><i>一</i><i>二</i><i>三</i><i>四</i><i>五</i><i>六</i><i>日</i></div><div class="cal-g">';
    for (var i = 0; i < startDow; i++) h += '<span class="cal-x"></span>';
    for (var dd = 1; dd <= days; dd++) {
      var ds = y + "-" + p2(m + 1) + "-" + p2(dd);
      h += '<button class="cal-d' + (ds === sel ? " on" : "") + (ds === today ? " today" : "") +
           '" type="button" data-d="' + ds + '">' + dd + "</button>";
    }
    h += '</div><div class="cal-f">' +
      '<button class="cal-q" type="button" data-v="今天">今天</button>' +
      '<button class="cal-q" type="button" data-v="昨天">昨天</button>' +
      '<button class="cal-q" type="button" data-v="清空">清空</button></div>';
    p.innerHTML = h;
  }
  var SUG = { el: null, panel: null };
  function paintPicker(el, val, ph) {
    if (!el) return;
    var pv = el.querySelector(".pv");
    if (pv) { pv.textContent = val || ph; pv.classList.toggle("ph", !val); }
    el.classList.toggle("filled", !!val);
  }
  function placeSug(el, panel) {
    var vb = viewBox(), r = el.getBoundingClientRect(), res = barReserve();
    var pw = Math.max(r.width, 170);
    var low = vb.top + vb.h - res, ceil = vb.top + 8;
    panel.style.width = pw + "px";
    panel.style.left = Math.max(8, Math.min(r.left, vb.w - pw - 8)) + "px";
    var avail = low - (r.bottom + 6);
    if (avail >= 150) {
      panel.style.maxHeight = Math.min(210, avail) + "px";
      panel.style.top = (r.bottom + 4) + "px";
    } else {
      var up = Math.min(210, r.top - ceil - 10);
      if (up >= 110) { panel.style.maxHeight = up + "px"; panel.style.top = (r.top - 4 - up) + "px"; }
      else { panel.style.maxHeight = Math.max(110, avail) + "px"; panel.style.top = (r.bottom + 4) + "px"; }
    }
    panel.style.bottom = "auto";
  }
  function repositionPops() {
    if (CAL.key && CAL.el) placeCal(CAL.el);
    if (TP.key && TP.el) placeTime(TP.el, false);
    if (PK.key && PK.el) placePop(pickPanel(), PK.el, 6);
    if (SUG.panel && SUG.el && SUG.panel.classList.contains("on")) placeSug(SUG.el, SUG.panel);
  }
  function dropSug() {
    if (SUG.panel) SUG.panel.classList.remove("on");
    SUG.el = null; SUG.panel = null;
  }
  /* 挂在输入框上的浮层（建议列表、人员名单、可选值）：
     滚动时跟着自己的输入框走，输入框滚出视野才收掉。
     不能一滚就关 —— 点输入框时浏览器会先把它滚进视野，
     那一下滚动会把刚打开的候选立刻关掉。 */
  window.addEventListener("scroll", function () {
    if (SUG.panel && SUG.el && SUG.panel.classList.contains("on")) {
      if (!document.body.contains(SUG.el)) { dropSug(); }
      else {
        var rs = SUG.el.getBoundingClientRect();
        if (rs.bottom < 4 || rs.top > window.innerHeight - 4) { dropSug(); }
        else { placeSug(SUG.el, SUG.panel); }
      }
    }
    if (PK.key && PK.el) {
      var rp = PK.el.getBoundingClientRect();
      if (rp.bottom < 4 || rp.top > window.innerHeight - 4) { closePick(); }
      else { placePop(pickPanel(), PK.el, 6); }
    }
  }, true);
  var VV = window.visualViewport;
  if (VV) { VV.addEventListener("resize", repositionPops); VV.addEventListener("scroll", repositionPops); }
  function viewBox() {
    var vv = window.visualViewport;
    return { top: vv ? vv.offsetTop : 0, h: vv ? vv.height : window.innerHeight, w: vv ? vv.width : window.innerWidth };
  }
  function barReserve() {
    var bar = document.querySelector(".bar");
    if (!bar) return 12;
    var r = bar.getBoundingClientRect();
    return r.height ? r.height + 8 : 12;
  }
  function placePop(p, el, gap) {
    var vb = viewBox(), r = el.getBoundingClientRect(), res = barReserve();
    p.classList.add("on");
    var w = p.offsetWidth, h = p.offsetHeight;
    var low = vb.top + vb.h - res, ceil = vb.top + 8;
    var top = r.bottom + gap;
    if (top + h > low) {
      var above = r.top - gap - h;
      top = above >= ceil ? above : Math.max(ceil, low - h);
    }
    if (top < ceil) top = ceil;
    var room = Math.max(140, low - ceil);
    if (h > room) { p.style.maxHeight = room + "px"; p.style.overflow = "hidden"; }
    else { p.style.maxHeight = ""; p.style.overflow = ""; }
    p.style.left = Math.max(8, Math.min(r.left, vb.w - w - 8)) + "px";
    p.style.top = top + "px";
    p.style.bottom = "auto";
  }
  function placeCal(el) { placePop(calPanel(), el, 6); }
  function openCal(el) {
    CAL.key = el.dataset.pick; CAL.sk = el.dataset.stage; CAL.el = el; CAL.part = el.dataset.part || "";
    var base = calValue(), t = formNow(CAL.sk,CAL.key);
    if (base) { CAL.y = +base.slice(0, 4); CAL.m = +base.slice(5, 7) - 1; }
    else { CAL.y = t.getFullYear(); CAL.m = t.getMonth(); }
    drawCal();
    placeCal(el);
  }
  function closeCal() {
    var p = document.getElementById("calPanel");
    if (p) p.classList.remove("on");
    CAL.key = null; CAL.el = null;
  }
  function setCalVal(v) {
    var d = sdOf(CAL.sk), key = CAL.key, el = CAL.el;
    if (CAL.part) {
      var tm = String(d[key] || "").split(" ")[1] || "";
      d[key] = (v + (v && tm ? " " : "") + tm).trim();
    } else {
      d[key] = v;
    }
    if (el) paintPicker(el, v, CAL.part ? "选择日期" : "点击选择日期");
    closeCal();
    syncSame(CAL.sk);
    renderSteps(); updBar(); updGroups(); save();
  }
  function onCalClick(e) {
    var b = e.target.closest("button"); if (!b) return;
    e.preventDefault();
    if (b.dataset.nav) {
      CAL.m += +b.dataset.nav;
      if (CAL.m < 0) { CAL.m = 11; CAL.y--; } else if (CAL.m > 11) { CAL.m = 0; CAL.y++; }
      drawCal(); return;
    }
    if (b.dataset.d) { setCalVal(b.dataset.d); return; }
    var v = b.dataset.v, t = formNow(CAL.sk,CAL.key);
    if (v === "清空") { setCalVal(""); return; }
    if (v === "昨天") t.setDate(t.getDate() - 1);
    setCalVal(t.getFullYear() + "-" + p2(t.getMonth() + 1) + "-" + p2(t.getDate()));
  }
  document.addEventListener("mousedown", function (e) {
    if (!CAL.key) return;
    if (e.target.closest("#calPanel") || e.target.closest(".datefield")) return;
    closeCal();
  });
  window.addEventListener("scroll", function () {
    if (!CAL.key || !CAL.el) return;
    if (!document.body.contains(CAL.el)) { closeCal(); return; }
    var r = CAL.el.getBoundingClientRect();
    if (r.bottom < 4 || r.top > window.innerHeight - 4) { closeCal(); return; }
    placeCal(CAL.el);
  }, true);
  window.addEventListener("resize", function () { if (CAL.key && CAL.el) placeCal(CAL.el); });
  document.addEventListener("keydown", function (e) { if (e.key !== "Escape") return; closeCal(); closeTime(); closePick(); });

  /* ===== 自绘时间面板：左栏小时、右栏分钟，整框可点 ===== */
  var CLOCKICON = '<span class="dico" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg></span>';
  var TP = { key: null, sk: null, el: null, part: "" };
  function timePanel() {
    var p = document.getElementById("timePanel");
    if (!p) {
      p = document.createElement("div");
      p.id = "timePanel"; p.className = "tp";
      p.addEventListener("click", onTimeClick);
      document.body.appendChild(p);
    }
    return p;
  }
  function tpValue() {
    var m = String(sdOf(TP.sk)[TP.key] || "").match(/(\d{2}):(\d{2})/);
    return m ? { h: m[1], m: m[2] } : { h: "", m: "" };
  }
  function drawTime() {
    var p = timePanel(), cur = tpValue(), hh = "", mm = "", i, v;
    for (i = 0; i < 24; i++) { v = p2(i); hh += '<button class="tp-c' + (v === cur.h ? " on" : "") + '" type="button" data-h="' + v + '">' + v + "</button>"; }
    for (i = 0; i < 60; i++) { v = p2(i); mm += '<button class="tp-c' + (v === cur.m ? " on" : "") + '" type="button" data-m="' + v + '">' + v + "</button>"; }
    p.innerHTML = '<div class="tp-h"><b>选择时间</b><span class="tp-cur">' + (cur.h || "--") + ":" + (cur.m || "--") + "</span></div>" +
      '<div class="tp-b"><div class="tp-col"><div class="tp-list" data-col="h">' + hh + "</div></div>" +
      '<span class="tp-sep">:</span>' +
      '<div class="tp-col"><div class="tp-list" data-col="m">' + mm + "</div></div></div>" +
      '<div class="tp-f"><button class="tp-q" type="button" data-v="现在">现在</button>' +
      '<button class="tp-q" type="button" data-v="清空">清空</button></div>';
  }
  function placeTime(el, centre) {
    var p = timePanel();
    placePop(p, el, 6);
    if (!centre) return;
    var now = formNow(TP.sk);
    [["h", tpValue().h || p2(now.getHours())], ["m", tpValue().m || p2(now.getMinutes())]].forEach(function (pair) {
      var list = p.querySelector('.tp-list[data-col="' + pair[0] + '"]');
      var item = list ? list.querySelector('.tp-c.on') : null;
      if (!list) return;
      if (!item) item = list.children[+pair[1]];
      if (item) list.scrollTop = Math.max(0, item.offsetTop - list.clientHeight / 2 + item.offsetHeight / 2);
    });
  }
  function openTime(el) {
    TP.key = el.dataset.pick; TP.sk = el.dataset.stage; TP.el = el; TP.part = el.dataset.part || "";
    drawTime();
    placeTime(el, true);
  }
  function closeTime() {
    var p = document.getElementById("timePanel");
    if (p) p.classList.remove("on");
    TP.key = null; TP.el = null;
  }
  function setTimeVal(h, m, close) {
    var d = sdOf(TP.sk), key = TP.key, el = TP.el, val = (h && m) ? (h + ":" + m) : "";
    if (TP.part === "t") {
      var dv = String(d[key] || "").slice(0, 10);
      d[key] = (dv + (dv && val ? " " : "") + val).trim();
    } else {
      d[key] = val;
    }
    if (el) paintPicker(el, val, TP.part === "t" ? "时间" : "点击选择时间");
    if (close) closeTime(); else { drawTime(); placeTime(el, false); }
    syncSame(TP.sk);
    renderSteps(); updBar(); updGroups(); save();
  }
  function onTimeClick(e) {
    var b = e.target.closest("button"); if (!b) return;
    e.preventDefault();
    var cur = tpValue();
    if (b.dataset.h) { setTimeVal(b.dataset.h, cur.m || "00", false); return; }
    var t = formNow(TP.sk);
    if (b.dataset.m) { setTimeVal(cur.h || p2(t.getHours()), b.dataset.m, true); return; }
    if (b.dataset.v === "清空") { setTimeVal("", "", true); return; }
    setTimeVal(p2(t.getHours()), p2(t.getMinutes()), true);
  }
  document.addEventListener("mousedown", function (e) {
    if (!TP.key) return;
    if (e.target.closest("#timePanel") || e.target.closest(".timefield")) return;
    closeTime();
  });
  window.addEventListener("scroll", function () {
    if (!TP.key || !TP.el) return;
    if (!document.body.contains(TP.el)) { closeTime(); return; }
    var r = TP.el.getBoundingClientRect();
    if (r.bottom < 4 || r.top > window.innerHeight - 4) { closeTime(); return; }
    placeTime(TP.el, false);
  }, true);
  window.addEventListener("resize", function () { if (TP.key && TP.el) placeTime(TP.el, false); });

  /* ===== 人员下拉：框右侧按钮，点开大名单直接选，不唤键盘 ===== */
  var CARET = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9.5l6 6 6-6"/></svg>';
  var PK = { key: null, sk: null, src: "staff", el: null, input: null, trigger: null };
  function pickPanel() {
    var p = document.getElementById("pickPanel");
    if (!p) {
      p = document.createElement("div");
      p.id = "pickPanel"; p.className = "pk";
      p.addEventListener("click", onPickClick);
      document.body.appendChild(p);
    }
    return p;
  }
  function drawPick() {
    var p = pickPanel(), cur = String(sdOf(PK.sk)[PK.key] || "").trim();
    /* 候选源可能是对象数组（比如解离方案带酶种类），要先取出名字，
       否则面板上会显示一串 [object Object]。 */
    var names = optsOf(PK.src, PK.key);
    /* 固定清单的字段（上机试剂盒类型）不掺历史，顺序就是清单里的顺序 */
    var noHist = PK.trigger.dataset.nohist || (PK.src === 'staffPick' && memberList(PK.key));
    if (!noHist) {
      histOf(PK.sk + "." + PK.key).forEach(function (t) { if (names.indexOf(t) < 0) names.push(t); });
    }
    var isStaff = (PK.src === "staffPick");
    var h = '<div class="pk-h"><b>' + (isStaff ? "选择人员" : "选择") +
      '</b><span class="pk-cur">' + (esc(cur) || "未选") + "</span></div><div class=\"pk-l\">";
    names.forEach(function (n) {
      h += '<button class="pk-c' + (n === cur ? " on" : "") + '" type="button" data-v="' + esc(n) + '">' + esc(n) + "</button>";
    });
    h += '</div><div class="pk-f"><button class="pk-q" type="button" data-v="清空">清空</button></div>';
    p.innerHTML = h;
  }
  function openPick(btn) {
    if (PK.key) closePick();
    PK.key = btn.dataset.pickKey; PK.sk = btn.dataset.stage; PK.src = btn.dataset.src || "staff";
    PK.trigger = btn;
    PK.input = btn.parentElement.querySelector("input");
    PK.el = PK.input || btn;
    PK.el.setAttribute("aria-expanded", "true");
    btn.setAttribute("aria-expanded", "true");
    if (SUG.panel) SUG.panel.classList.remove("on");
    drawPick();
    placePop(pickPanel(), PK.el, 6);
    var on = pickPanel().querySelector(".pk-c.on");
    if (on) { var l = on.parentElement; l.scrollTop = Math.max(0, on.offsetTop - l.clientHeight / 2 + 23); }
  }
  function closePick() {
    var p = document.getElementById("pickPanel");
    if (p) p.classList.remove("on");
    if (PK.el) PK.el.setAttribute("aria-expanded", "false");
    if (PK.trigger) PK.trigger.setAttribute("aria-expanded", "false");
    PK.key = null; PK.el = null; PK.input = null; PK.trigger = null;
  }
  function setPickVal(v) {
    var sk = PK.sk, key = PK.key;    /* closePick 会清掉 PK，先把这两个留住 */
    var d = sdOf(sk);
    var fromInput = !!PK.input;
    d[key] = v;
    if (PK.input) { PK.input.value = v; PK.input.classList.toggle("filled", !!v); }
    if (v) pushHist(sk + "." + key, v);
    closePick();
    /* 从下拉面板选的（比如「解离方案」），也要让下游自动字段跟着重算，
       否则「酶种类」一直是空的。 */
    recalcAll(sk);
    renderSteps(); updBar(); updGroups(); save();
    /* 点选型字段没有输入框，选完要重画一次才会显示成选中；
       有下游字段的也要重画，新值才显出来。 */
    if (!fromInput || dependents(sk, key)) render();
  }
  function onPickClick(e) {
    var b = e.target.closest("button"); if (!b) return;
    e.preventDefault();
    setPickVal(b.dataset.v === "清空" ? "" : b.dataset.v);
  }
  document.addEventListener("mousedown", function (e) {
    if (!PK.key) return;
    if (e.target.closest("#pickPanel") || e.target.closest(".dbtn") || e.target === PK.input) return;
    closePick();
  });

  /* ===== 字段控件 ===== */
  /* 已提交的阶段整页只读：这时不该再出现输入框和选择按钮，
     字段一律按「值 + 单位」的纯文本展示，读起来像一份记录而不是一张表单。 */
  var RO_MODE = false;

  /* 客户填的字段怎么念出来。
     直接 esc() 会把数组显示成 [object Object]、把布尔显示成 true ——
     内勤那边填的「主库 100G + TCR 50G」「上门」，在实验台得是同一句话。 */
  function custText(key, v, all) {
    var d = all || {};
    if (v === undefined || v === null) v = "";
    /* 测序量按文库分份。
       三种情况都要说清楚：不测序、新单分了份、老单只有一个总数。
       老单只写 seqamount，不分份，硬按分份渲染会变成一片「待客户填写」。 */
    if (key === "parts") {
      if (d.noseq) return "不测序";
      var list = Array.isArray(v) ? v : [];
      var txt = list.filter(function (x) { return x && String(x.amount || "").trim(); })
        .map(function (x) { return (x.name || "主库") + " " + x.amount + " " + (x.unit || "G"); })
        .join(" · ");
      if (txt) return txt;
      return d.seqamount ? String(d.seqamount) + " " + String(d.sequnit || "G") : "";
    }
    /* 送样方式：上门没有送样日期，排期从预约日算 */
    if (key === "visit") return (v === true || String(v) === "true") ? "上门" : "客户送样";
    /* 分选：选「无」时内勤把方式和备注都清空了，这一格空着就是没分选 */
    if (key === "sort") return String(v || "").trim();
    if (typeof v === "object") return "";
    return String(v);
  }

  /* 评级那一格长什么样：一个字母徽章，后面跟一句「哪项拖后腿」。
     四项没填全时不算，直接说还差哪几项 —— 半套数据算出来的等级
     比不写更危险，签字的确认单上会印着一个看着挺确定的字母。 */
  function gradeHTML(sk, key, o) {
    var d = sdOf(sk);
    var r = calcGrade(d);
    if (!r.g) {
      return '<div class="grd grd-none">' +
        '<span class="grd-t">未评级</span>' +
        '<span class="grd-w">缺 ' + esc(r.lack.join('、')) + '</span></div>';
    }
    /* A 级不能说「卡在某一项」——四项都过了才可能是 A，
       这里该讲「都达标」。只有真被拖下来时才点名那一项。 */
    /* 被部位/物种抬上来的，要说清「本来是多少、为什么抬」
       否则实验员看着一个 C 会去翻四项指标，翻完发现每项都在 B 以上。 */
    var tail = r.lack.length
      ? '<span class="grd-w">还差 ' + esc(r.lack.join("、")) + "</span>"
      : (r.rise
          ? '<span class="grd-w">' + esc(r.rise) + "</span>"
          : (r.g === "A"
              ? '<span class="grd-w">四项都达标 · 免审</span>'
              : '<span class="grd-w">卡在 ' + esc(r.why) + "</span>"));
    return '<div class="grd grd-' + esc(r.g.toLowerCase()) + '">' +
      '<b class="grd-g">' + esc(r.g) + "</b>" +
      '<span class="grd-d">' + esc(GRADE_DESC[r.g] || "") + "</span>" +
      tail + "</div>";
  }

  /* 改指标就重算等级 —— 只换那一块，不整页重画。
     整页重画会把光标顶掉，人正填着浓度突然失焦，比不更新还烦。
     监听挂在 document 的冒泡阶段：输入框自己的写入先跑完，这里才读得到新值。
     一开始用了捕获阶段，算出来总是差一拍 —— 改了活力显示的还是上一次的等级。
     冒泡还有个好处：表单重绘多少次都不会丢这个监听。 */
  var GRADE_DEP = ["fviab", "fclump", "fdebris", "fvol", "fconc"];

  function refreshGrade() {
    var box = document.querySelector('.f[data-field="grade"]');
    if (!box) return;
    var old = box.querySelector(".grd");
    if (!old) return;
    var tmp = document.createElement("div");
    tmp.innerHTML = gradeHTML("dissoc", "grade", {});
    if (tmp.firstChild) box.replaceChild(tmp.firstChild, old);
  }

  document.addEventListener("input", function (e) {
    var el = e.target;
    if (!el || !el.dataset) return;
    var k = el.dataset.k;
    if (k && GRADE_DEP.indexOf(k) >= 0) refreshGrade();
  });


  function roOf(sk, a) {
    var key = a[0], kind = a[2], o = a[3] || {}, d = sdOf(sk), v = d[key];
    var unit = o.u ? '<span class="unit">' + esc(o.u) + "</span>" : "";
    var blank = '<span class="ro-blank">未填</span>';
    function wrap(html) {
      return '<div class="ro ro-plain" id="ro_' + sk + "_" + key + '">' + html + "</div>";
    }
    if (key==='fconc') {
      var reading=concentration(v);
      return wrap(reading ? esc(reading) + unit : blank);
    }
    /* 同源字段（入库日期跟着送达日期走）值不在自己身上，得按来源取 */
    if (kind === "same") {
      var sv = sameVal(sk, o);
      return wrap(String(sv || "").trim() ? esc(sv) + unit : blank);
    }
    /* 自动带出但可改的（运输方式、上机试剂盒类型）：只读时也要显示带出来的值 */
    if (kind === "autoedit") {
      var av = v;
      if (av === undefined || String(av).trim() === "") av = roDefault(o);
      return wrap(String(av || "").trim() ? esc(av) + unit : blank);
    }
    if (kind === "sizecls") {
      return wrap(String(v || "").trim() ? esc(v) : blank);
    }
    if (kind === "grade") {
      return '<div id="ro_' + sk + "_" + key + '">' + gradeHTML(sk, key, o) + "</div>";
    }
    if (kind === "pm") {
      var arr = String(v || "").split("|").filter(Boolean);
      return wrap(arr.length ? arr.map(function (t) { return esc(t); }).join("、") : blank);
    }
    if (kind === "p2") {
      var p1 = String(v || ""), p2 = String(d[key + "__b"] || ""), p3 = String(d[key + "__c"] || "");
      var parts = [p1, p2, p3].filter(Boolean);
      return wrap(parts.length ? parts.map(function (t) { return esc(t); }).join(" · ") : blank);
    }
    if (kind === "p") {
      var ov = String(d[key + "__oth"] || "");
      var txt = String(v || "");
      if (txt === "其他" && ov) txt = "其他：" + ov;
      return wrap(txt ? esc(txt) : blank);
    }
    if (kind === 'photo') return photoSlot(sk,a);
    if (kind === "num" || kind === "size3" || kind === "date" || kind === "time") {
      return wrap(String(v || "").trim() ? esc(v) + unit : blank);
    }
    if (kind === "idxseq") return wrap(seqBox(d.idxkind, d.idx, key));
    /* 其余的 kind（gen/link/auto/cust/fix 等）本来就是只读展示，原样走下面 */
    return null;
  }

  /* 只读展示时补算「自动带出」的值：
     这些字段平时靠 ctl 渲染时写进数据，只读不走 ctl 就得自己算一遍。 */
  function roDefault(o) {
    if (o.map === 'demulDefault') return demulDefault(CUR,selectedLibrary());
    if (o.t === "date") return from(o.from);
    if (o.from && !o.map) {
      return o.from.indexOf(".") >= 0
        ? from(o.from)
        : (((ORD[OID] || {}).order || {})[o.from] || "");
    }
    if (o.map) {
      var kt0 = ((ORD[OID] || {}).order || {}).kittype || "";
      var mp = F[o.map] || {};
      var adef = mp[kt0] || "";
      if (!adef) {
        var ks = Object.keys(mp).sort(function (a, b) { return b.length - a.length; });
        for (var mi = 0; mi < ks.length; mi++) {
          if (kt0.indexOf(ks[mi]) === 0) { adef = mp[ks[mi]]; break; }
        }
      }
      if (adef && o.snap && o.o) {
        var opts0 = optsOf(o.o), best = "";
        if (opts0.indexOf(adef) < 0) {
          for (var oi = 0; oi < opts0.length; oi++) {
            var cand = String(opts0[oi]);
            if (adef.indexOf(cand) === 0 && cand.length > best.length) best = cand;
          }
          if (best) adef = best;
        }
      }
      return adef;
    }
    return "";
  }

  /* snap 只认清单中的最长前缀；没有匹配项时保留来源原文。 */
  function snapDefault(o, value) {
    if (!o.snap || !o.o || typeof value !== 'string') return value;
    var best = '';
    for (var option of optsOf(o.o)) {
      if (option === value) return value;
      if (typeof option === 'string' && option.length > best.length && value.startsWith(option)) best = option;
    }
    return best || value;
  }

  function loadBeadsValue(o) {
    var load = ordOf('load');
    if (String(load.beads ?? '').trim()) return load.beads;
    var source = roDefault(o);
    if (typeof source !== 'string' || !source.trim()) return '';
    // 只显示共用区实际接受的值，不能绕过已提交行或覆盖旧样本的手填值。
    fillSharedDefault('load','beads',snapDefault(o, source));
    return load.beads ?? '';
  }

  /* link 字段没值时的提示：把 o.from 的路径翻成「去哪一段填什么」。
     只覆盖实际在用的几种来源，其余给一句通用话，不瞎猜。 */
  function linkWait(src) {
    /* 带 ord: 前缀的取值路径，判断文案前先剥掉前缀 */
    var k = String(src || "").replace(/^ord:/, "");
    if (k === "order.kittype") return "等订单填「上机试剂盒类型」后自动带出";
    if (k === "order.serviceName") return "等订单填「服务名称」后自动带出";
    if (k === "order.sort") return "按客户建单时选的分选方法带出";
    if (k === "order.sortoth") return "随分选方法一并从订单带出";
    if (k === "order.contractNo") return "等订单关联合同后自动带出";
    return "等上一步填好后自动带出";
  }

  function ctl(sk, a) {
    var key = a[0], kind = a[2], o = a[3] || {}, d = sdOf(sk), v = d[key];
    var id = "in_" + sk + "_" + key;
    if (o.retired) return '<div class="ro ro-plain">' + esc(roVal(d,CUR,sk,a)) +
      (o.u ? '<span class="unit">'+esc(o.u)+'</span>' : '') + '</div>';
    if (RO_MODE) {
      var ro = roOf(sk, a);
      if (ro !== null) return ro;
    }
    if (key==='fconc') v=concentration(v);
    if (kind === "gen") {
      if (sk === "load" && key === "seqno") {
        var sv = seqNoVal(CUR,d.seqno);
        var issued=librariesOf(CUR).filter(l=>!l.pendingNumber && l.no).length;
        return '<div class="ro gen" id="ro_' + sk + "_" + key + '">' +
          (esc(sv) || '<span class="none">待编号</span>') +
          (issued>1?'<span class="u">'+issued+' 个文库</span>':'')+'</div>';
      }
      var gv = d[key] || gen(sk, key, o.p);
      return '<div class="ro gen" id="ro_' + sk + "_" + key + '">' + esc(gv) +
             '<span class="u">自动生成</span></div>';
    }
    if (kind === "link") {
      /* 空的时候要写清在等什么。「待上一步填写」太空：实验员不知道该去
         哪一段补，也不知道这一格要不要自己填。 */
      var lv2 = from(o.from);
      return '<div class="ro" id="ro_' + sk + "_" + key + '">' +
             (esc(lv2) || '<span class="none">' + esc(linkWait(o.from)) + '</span>') +
             '<span class="u">自动带出</span></div>';
    }
    if (kind === "auto") {
      /* 值 → 单位 → 算法说明。单位原来漏了，只显示了说明。 */
      return '<div class="ro" id="ro_' + sk + "_" + key + '">' + (esc(CALC(sk, key)) || "待算") +
             (o.u ? '<span class="unit">' + esc(o.u) + "</span>" : "") +
             '<span class="u">' + esc(o.c || "") + "</span></div>";
    }
    if (kind === "cust") {
      /* 客户填的值只读回显；带单位的把单位跟着显示出来。
         分选这一格空着不是「没填」，是「客户选了不分选」，要写出来。 */
      var ct = custText(key, v, d);
      /* 这单是客户确认过才推过来的，客户那边不会再填一次。
         空着就是「客户没提供」，不是「在等他填」。 */
      var none = key === "sort" ? '<span class="none">无分选</span>'
        : '<span class="none">未提供</span>';
      return '<div class="ro cust" id="ro_' + sk + "_" + key + '">' +
        (esc(ct) || none) +
        (ct && o.u ? '<span class="unit">' + esc(o.u) + "</span>" : "") + "</div>";
    }
    /* 同源：和来源是同一个值，显示一致，改哪一处都一样 */
    if (kind === "same") {
      var sv0 = sameVal(sk, o);
      d[key] = sv0;
      var mir = ' data-mirror="' + esc(key) + '" data-k="' + esc(key) + '"';
      /* 单独一个时间：和来源的时间框长得一样 */
      if (o.fmt === "time") {
        var srcT = esc(o.from2 || o.from);
        return '<div class="dtwrap"><div class="inp picker timefield' + (sv0 ? " filled" : "") +
          '" id="' + id + '" data-pick="' + srcT + '"' + mir +
          ' role="button" tabindex="0" aria-label="选择时间"><span class="pv' + (sv0 ? "" : " ph") + '">' +
          (esc(sv0) || "点击选择时间") + "</span>" + CLOCKICON + "</div></div>" +
          (o.q ? '<div class="quick" data-k="' + srcT + '" data-kinds="d">' +
            '<button class="q" type="button" data-v="现在">现在</button></div>' : "");
      }
      /* 单独一个日期：和来源的日期框长得一样，快捷按钮也一致 */
      if (o.fmt === "date") {
        var srcD = esc(o.from);
        return '<div class="dtwrap"><div class="inp picker datefield' + (sv0 ? " filled" : "") +
          '" id="' + id + '" data-pick="' + srcD + '"' + mir +
          ' role="button" tabindex="0" aria-label="选择日期"><span class="pv' + (sv0 ? "" : " ph") + '">' +
          (esc(sv0) || "点击选择日期") + "</span>" + CALICON + "</div></div>" +
          (o.q ? '<div class="quick" data-k="' + srcD + '" data-kinds="d">' +
            '<button class="q" type="button" data-v="今天">今天</button>' +
            '<button class="q" type="button" data-v="昨天">昨天</button></div>' : "");
      }
      if (o.fmt === "datetime") {
        var dvS = String(sv0 || "").slice(0, 10), tvS = String(sv0 || "").slice(11, 16);
        return '<div class="dtrow" data-k="' + key + '">' +
          '<div class="dtwrap"><div class="inp picker datefield dt-part' + (dvS ? " filled" : "") +
          '" id="' + id + '" data-pick="' + esc(o.from) + '" data-part="d"' + mir +
          ' role="button" tabindex="0" aria-label="选择日期"><span class="pv' + (dvS ? "" : " ph") + '">' +
          (esc(dvS) || "选择日期") + "</span>" + CALICON + "</div></div>" +
          '<div class="dtwrap dtwrap-t"><div class="inp picker timefield dt-part' + (tvS ? " filled" : "") +
          '" data-pick="' + esc(o.from2 || o.from) + '" data-part="t"' + mir +
          ' role="button" tabindex="0" aria-label="选择时间"><span class="pv' + (tvS ? "" : " ph") + '">' +
          (esc(tvS) || "时间") + "</span>" + CLOCKICON + "</div></div></div>";
      }
      return '<div class="dtwrap"><div class="inp picker datefield' + (sv0 ? " filled" : "") +
        '" id="' + id + '" data-pick="' + esc(o.from) + '"' + mir +
        ' role="button" tabindex="0" aria-label="选择日期"><span class="pv' + (sv0 ? "" : " ph") + '">' +
        (esc(sv0) || "选择日期") + "</span>" + CALICON + "</div></div>";
    }
    /* index 序列：种类与编号选好后自动带出。做成表格，可以整块复制进 Excel。 */
    if (kind === "idxseq") {
      var gk = "idxkind", gn = "idx";
      return '<div class="ro seq" id="ro_' + sk + "_" + key + '">' +
        seqBox(d[gk], d[gn], key) + "</div>";
    }
    /* 固定值：只有一个取值，直接展示，不用填 */
    if (kind === "fix") {
      d[key] = o.v || "";
      return '<div class="ro fix" id="ro_' + sk + "_" + key + '">' + esc(o.v || "") +
        '<span class="u">固定值</span></div>';
    }
    /* 自动带出但可改：先按规则填上默认值，用户可覆盖 */
    if (kind === "autoedit") {
      if (sk === 'load' && key === 'beads') {
        v = loadBeadsValue(o);
      } else if (key === 'demul') {
        if (!String(v ?? '').trim()) v = roDefault(o);
      } else if (v === undefined || String(v).trim() === "") {
        var adef = "";
        if (o.t === "date") adef = from(o.from);
        /* from 不带阶段前缀时，按订单级字段取值（上机试剂盒类型在订单里） */
        else if (o.from && !o.map) {
          adef = o.from.indexOf(".") >= 0
            ? from(o.from)
            : (((ORD[OID] || {}).order || {})[o.from] || "");
        }
        else if (o.map) {
          /* 按订单的上机试剂盒类型带出默认值：先精确命中，再按前缀兜底 */
          var kt0 = ((ORD[OID] || {}).order || {}).kittype || "";
          var mp = F[o.map] || {};
          adef = mp[kt0] || "";
          if (!adef) {
            var ks = Object.keys(mp).sort(function (a, b) { return b.length - a.length; });
            for (var mi = 0; mi < ks.length; mi++) {
              if (kt0.indexOf(ks[mi]) === 0) { adef = mp[ks[mi]]; break; }
            }
          }
        }
        adef = snapDefault(o, adef);
        if (adef) { d[key] = adef; v = adef; }
      }
      if (o.t === "date") {
        return '<div class="dtwrap"><div class="inp picker datefield' + (v ? " filled" : "") +
          '" id="' + id + '" data-k="' + key + '" data-pick="' + key +
          '" role="button" tabindex="0" aria-label="选择日期">' +
          '<span class="pv' + (v ? "" : " ph") + '">' + (esc(v) || "点击选择日期") + "</span>" +
          CALICON + "</div></div>" +
          (o.q ? '<div class="quick" data-k="' + key + '" data-kinds="d">' +
            '<button class="q" type="button" data-v="今天">今天</button>' +
            '<button class="q" type="button" data-v="昨天">昨天</button></div>' : "");
      }
      /* pickOnly：这一栏只该看到一份固定清单，不要「历史/推荐」混进来。
         点框或点箭头，都开同一个下拉面板。 */
      var srcName = esc(o.map === "kitDefault" ? "dissocKits" : (o.o || "demulOpts"));
      if (o.pickOnly) {
        return '<div class="sw has-btn"><input class="inp' + (v ? " filled" : "") + '" id="' + id +
          '" data-k="' + key + '" data-pick-open="1" data-src="' + srcName +
          '" type="text" value="' + esc(v || "") +
          '" autocomplete="off" spellcheck="false">' +
          '<button class="dbtn" type="button" data-pick-key="' + key + '" data-src="' + srcName +
          '"' + (o.noHist ? ' data-nohist="1"' : "") +
          '" aria-label="从列表选择">' + CARET + "</button></div>";
      }
      return '<div class="sw has-btn"><input class="inp' + (v ? " filled" : "") + '" id="' + id +
        '" data-k="' + key + '" data-sug="1" type="text"' + (sk==='dissoc' && key==='kit'?' placeholder="选择或填写方案"':'') + ' value="' + esc(v || "") +
        '" autocomplete="off" spellcheck="false">' +
        '<button class="dbtn" type="button" data-pick-key="' + key + '" data-src="' + srcName +
        '"' + (o.noHist ? ' data-nohist="1"' : "") +
        '" aria-label="从列表选择">' + CARET + "</button>" +
        '<div class="suglist" id="sug_' + sk + "_" + key + '"></div></div>';
    }
    if (kind === "cust") {
      var ct2 = custText(key, v, d);
      var none2 = key === "sort" ? '<span class="none">无分选</span>'
        : '<span class="none">未提供</span>';
      return '<div class="ro cust" id="ro_' + sk + "_" + key + '">' +
        (esc(ct2) || none2) + "</div>";
    }
    if (kind === "p" || kind === "pm" || kind === "p2") {
      var isMulti = (kind === "pm");
      var cur = String(v || "");
      var curArr = isMulti ? cur.split("|").filter(Boolean) : [];
      var allOpts = optsOf(o.o || o.s, key);
      /* 选项多的时候，把常见的几个直接放出来，其余收进「更多」，
         免得一屏铺开几十个按钮。 */
      var common = (o.common && F[o.common]) ? optsOf(o.common) : null;
      var head = common || allOpts;
      var rest = common ? allOpts.filter(function (t) { return common.indexOf(t) < 0; }) : [];
      var hp = '<div class="pick' + (rest.length ? " has-rest" : "") +
        '" data-k="' + key + '" data-kinds="' + (isMulti ? "m" : "p") + '">';
      var oBtn = function (t, hid, retired) {
        var on = isMulti ? (curArr.indexOf(String(t)) >= 0) : (cur === String(t));
        var isOth = (String(t) === "其他");
        return '<button class="o' + (on ? " on" : "") + (isOth ? " oth" : "") +
          (hid ? " hid" : "") +
          '" type="button" data-v="' + esc(t) + '"' + (isOth ? ' data-oth="1"' : "") + (retired ? ' disabled' : '') +
          ">" + esc(t) + "</button>";
      };
      /* 当前值不在候选清单里时，也要把它摆出来并点亮。
         默认操作人可能来自网关身份（中文名不在 staffPick 名单里）或
         别的机器上填过的名字 —— 只在候选里找一遍的话，值明明存着，
         界面上却一个都没选中，人会以为没填。 */
      if (!isMulti && cur && allOpts.map(String).indexOf(cur) < 0) {
        hp += oBtn(cur, false, (o.o || o.s) === 'staffPick' && memberList(key));
      }
      head.forEach(function (t) { hp += oBtn(t, false); });
      if (rest.length) {
        hp += '<button class="o more" type="button" data-more="1">更多 ' + rest.length + " 项</button>";
        rest.forEach(function (t) { hp += oBtn(t, true); });
      }
      /* 单位必须放进按钮行里。放在外面会被宽屏的两列栅格挤到下一行，
         视觉上就成了「按钮一排 + 莫名多一块 mg」，整段看着就乱。 */
      if (o.u) hp += '<span class="unit pick-unit">' + esc(o.u) + "</span>";
      hp += "</div>";
      if (allOpts.some(function (t) { return String(t) === "其他"; })) {
        var ov = String(d[key + "__oth"] || "");
        var showOth = isMulti ? (curArr.indexOf("其他") >= 0) : (cur === "其他");
        hp += '<input class="inp othbox' + (ov ? " filled" : "") + (showOth ? "" : " off") +
          '" data-k="' + key + '__oth" data-oth-for="' + key + '" type="text" value="' + esc(ov) +
          '" placeholder="填具体内容" autocomplete="off" spellcheck="false">';
      }
      /* 点选类带单位（过滤网目数 μm、组织重量 mg）：单位挂在按钮行末尾，
         不给每个选项重复挂一遍。 */
      if (kind === "p2") {
        hp += '<div class="pick" data-k="' + key + '__b" data-kinds="p" style="margin-top:6px">';
        optsOf(o.o2).forEach(function (t) {
          hp += '<button class="o amb' + (String(d[key + "__b"]) === String(t) ? " on" : "") + '" type="button" data-v="' + esc(t) + '">' + esc(t) + "</button>";
        });
        hp += "</div>";
        hp += '<div class="numrow" style="margin-top:6px"><div class="num-shell">' +
          '<input class="inp' + (String(d[key + "__c"] || "").trim() ? " filled" : "") +
          '" data-k="' + key + '__c" type="text" value="' + esc(d[key + "__c"] || "") +
          '" autocomplete="off" spellcheck="false">' +
          '</div></div>';
      }
      return hp;
    }
    if (kind === 'photo') return photoSlot(sk,a);
    if (kind === "size3") {
      var parts = String(v || "").split(/[×xX*]/).map(function (x) { return x.trim(); });
      while (parts.length < 3) parts.push("");
      return '<div class="size3" data-size-key="' + key + '">' +
        '<input class="inp size-part" data-size-part="0" inputmode="decimal" type="text" value="' + esc(parts[0]) + '">' +
        '<b>×</b>' +
        '<input class="inp size-part" data-size-part="1" inputmode="decimal" type="text" value="' + esc(parts[1]) + '">' +
        '<b>×</b>' +
        '<input class="inp size-part" data-size-part="2" inputmode="decimal" type="text" value="' + esc(parts[2]) + '">' +
        (o.u ? '<span class="unit">' + esc(o.u) + '</span>' : '') + '</div>';
    }
    /* 评估等级：算出来的，不能手改 */
    if (kind === "grade") {
      return gradeHTML(sk, key, o);
    }

    /* 样本大小：实体 / 穿刺 / 液体三套一起摆。
       三组共用同一个字段（data-k 相同），点哪组的哪个都写进同一格，
       所以选了一个，另外两组的旧高亮会被清掉。 */
    if (kind === "sizecls") {
      var scG = sizeGroups(v);
      var scH = '<div class="sizecls">';
      scG.forEach(function (g) {
        scH += '<div class="sc-row"><span class="sc-tag">' + esc(g.g) + "</span>" +
          '<div class="pick" data-k="' + key + '" data-kinds="p">' +
          g.opts.map(function (t) {
            return '<button class="o' + (String(v) === String(t) ? " on" : "") +
              '" type="button" data-v="' + esc(t) + '">' + esc(t) + "</button>";
          }).join("") + "</div></div>";
      });
      return scH + "</div>";
    }

    if (kind === "num") {
      return '<div class="numrow' + (o.u ? " has-unit" : "") + '">' +
        '<div class="num-shell"><input class="inp' + (v ? " filled" : "") + '" id="' + id +
        '" data-k="' + key + '" inputmode="decimal" type="text" value="' + esc(v) +
        '" autocomplete="off">' +
        (o.u ? '<span class="unit">' + esc(o.u) + "</span>" : "") +
        '</div></div>';
    }
    if (kind === "date") {
      return '<div class="dtwrap"><div class="inp picker datefield' + (v ? " filled" : "") + '" id="' + id +
        '" data-k="' + key + '" data-pick="' + key + '" role="button" tabindex="0" aria-label="选择日期">' +
        '<span class="pv' + (v ? "" : " ph") + '">' + (esc(v) || "点击选择日期") + "</span>" + CALICON + "</div></div>" +
        (o.q ? '<div class="quick" data-k="' + key + '" data-kinds="d">' +
          '<button class="q" type="button" data-v="今天">今天</button>' +
          '<button class="q" type="button" data-v="昨天">昨天</button></div>' : "");
    }
    if (kind === "time") {
      if (key === "dt") {
        var dv = String(v || "").slice(0, 10), tv = String(v || "").slice(11, 16);
        return '<div class="dtrow" data-k="' + key + '">' +
          '<div class="dtwrap"><div class="inp picker datefield dt-part' + (dv ? " filled" : "") +
          '" data-pick="' + key + '" data-part="d" role="button" tabindex="0" aria-label="选择日期"><span class="pv' +
          (dv ? "" : " ph") + '">' + (esc(dv) || "选择日期") + "</span>" + CALICON + "</div></div>" +
          '<div class="dtwrap dtwrap-t"><div class="inp picker timefield dt-part' + (tv ? " filled" : "") +
          '" data-pick="' + key + '" data-part="t" role="button" tabindex="0" aria-label="选择时间"><span class="pv' +
          (tv ? "" : " ph") + '">' + (esc(tv) || "时间") + "</span>" + CLOCKICON + "</div></div></div>" +
          (o.q ? '<div class="quick" data-k="' + key + '" data-kinds="d">' +
            '<button class="q" type="button" data-v="现在">现在</button>' +
            '<button class="q" type="button" data-v="今天">今天</button></div>' : "");
      }
      return '<div class="dtwrap"><div class="inp picker timefield' + (v ? " filled" : "") + '" id="' + id +
        '" data-k="' + key + '" data-pick="' + key + '" role="button" tabindex="0" aria-label="选择时间">' +
        '<span class="pv' + (v ? "" : " ph") + '">' + (esc(v) || "点击选择时间") + "</span>" + CLOCKICON + "</div></div>" +
        (o.q ? '<div class="quick" data-k="' + key + '" data-kinds="d">' +
          '<button class="q" type="button" data-v="现在">现在</button></div>' : "");
    }
    var pool = (o.s && F[o.s]) ? F[o.s].slice() : (o.o ? o.o.slice() : []);
    if (key === "entry" && ME) {
      if (!String(d[key] || '').trim()) d[key] = ME;
      return '<div class="ro" id="ro_' + sk + "_" + key + '">' + esc(d[key]) +
        '<span class="u">' + (d[key] === ME ? '登录人' : '原登记人') + '</span></div>';
    }
    /* 候选来源是空的（比如 index 编号规则表还没给），就别摆一个点开没东西的下拉钮 */
    var hasSrc = !!(o.s && (F[o.s] || []).length);
    var dbtn = hasSrc ? '<button class="dbtn" type="button" data-pick-key="' + key + '" data-src="' + esc(o.s) +
      '" aria-label="从列表选择">' + CARET + "</button>" : "";
    /* 有单位就跟着显示（终体积 mL、活细胞浓度 个/mL、活率 %） */
    var uspan = o.u ? '<span class="unit">' + esc(o.u) + "</span>" : "";
    var quick = "";
    if (o.o && o.o.length && !o.s) {
      quick = '<div class="quick" data-k="' + key + '">' +
        o.o.map(function (t) {
          return '<button class="q' + (String(v) === String(t) ? " on" : "") +
            '" type="button" data-v="' + esc(t) + '">' + esc(t) + "</button>";
        }).join("") + "</div>";
    }
    return '<div class="sw' + (hasSrc ? " has-btn" : "") + (o.u ? " has-unit" : "") + '">' +
      '<input class="inp' + (v ? " filled" : "") + '" id="' + id + '" data-k="' + key +
      '" data-sug="1" type="text" value="' + esc(v) +
      '" autocomplete="off" spellcheck="false">' +
      dbtn + uspan +
      '<div class="suglist" id="sug_' + sk + "_" + key + '"></div></div>' + quick;
  }
  /* 历史里可能留着早期的 "[object Object]"，读的时候一律丢掉 */
  function histOf(k) {
    return (HIST[k] || []).filter(function (t) {
      return typeof t === "string" && t.trim() && t !== "[object Object]";
    });
  }
  function suggestFor(sk, key, o) {
    var out = histOf(sk + "." + key);
    /* 候选源可能是数组，也可能是一个名字（"kitTypes"）。
       以前这里直接 .slice()，遇到名字就得到字符串，后面 forEach 会炸。 */
    var src = o.s && F[o.s] ? o.s : (o.o || []);
    var pre = optsOf(src, key);
    if (src === 'staffPick' && memberList(key)) return pre;
    /* 动态候选：编号的候选完全跟着「种类」走。
       选了种类就只出这一类表里的编号，不掺历史记录
       —— 历史里可能留着别的种类的编号，混进来会选错。 */
    if (o.dyn) {
      var kind = String(sdOf(sk)[o.dyn] || "");
      var tb = (window.INDEX_SEQ || {})[idxKindKey(kind)];
      return tb ? Object.keys(tb.items) : [];
    }
    pre.forEach(function (t) { if (out.indexOf(t) < 0) out.push(t); });
    return out;
  }

  /* index 序列：表格 + 复制按钮。复制的是制表符分隔的两行，粘到 Excel 直接成表。 */
  function seqBox(kind, num, key) {
    var got = idxSeqOf(kind, num);
    if (!got) {
      if (!String(kind || "").trim()) return '<span class="none">先选 index 种类</span>';
      if (!String(num || "").trim()) return '<span class="none">再填 index 编号</span>';
      return '<span class="none">这个编号不在该种类的表里</span>';
    }
    var labels = got.vals.map(function (v, i) { return got.labels[i] || ("序列 " + (i + 1)); });
    var h = '<table class="seqtbl"><tr>';
    labels.forEach(function (l) { h += "<th>" + esc(l) + "</th>"; });
    h += "</tr><tr>";
    got.vals.forEach(function (v) { h += "<td>" + esc(v) + "</td>"; });
    h += "</tr></table>";
    h += '<button class="seqcopy" type="button" data-copy-seq="' + esc(key) +
      '" data-copy-kind="' + esc(kind) + '" data-copy-num="' + esc(num) + '">复制整行</button>';
    return h;
  }
  /* 复制按钮：优先用剪贴板接口，失败就退回选中文本 */
  function copySeq(btn) {
    var got = idxSeqOf(btn.dataset.copyKind, btn.dataset.copyNum);
    if (!got) return;
    var labels = got.vals.map(function (v, i) { return got.labels[i] || ("序列 " + (i + 1)); });
    var text = labels.join("\t") + "\n" + got.vals.join("\t");
    var ok = function () { toast("已复制，可直接粘到 Excel"); };
    var bad = function () { toast("复制没成功，手动选中表格复制"); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok).catch(bad);
    } else {
      try {
        var ta = document.createElement("textarea");
        ta.value = text; document.body.appendChild(ta); ta.select();
        document.execCommand("copy"); document.body.removeChild(ta); ok();
      } catch (e) { bad(); }
    }
  }

  /* ===== index 序列：种类 + 编号 定了就带出序列 ===== */
  /* 界面上 index 种类改叫「A」，序列表里的键还是「国产修改版」。
     这层对照挡住改名对数据和历史记录的影响。 */
  function idxKindKey(kind) {
    var k = String(kind || "").trim();
    var map = (window.FIELDS && FIELDS.indexKindKeys) || {};
    return map[k] || k;
  }
  function idxSeqOf(kind, num) {
    var tb = (window.INDEX_SEQ || {})[idxKindKey(kind)];
    if (!tb) return null;
    var it = tb.items[String(num || "").trim()];
    if (!it) return null;
    return { labels: tb.labels || [], vals: it };
  }
  function pushHist(k, v) {
    v = String(v || "").trim();
    if (!v) return;
    /* 以前候选源是对象数组时，整个对象被转成 "[object Object]" 存进来，
       这种垃圾值不要再留，也不要再传下去。 */
    if (v === "[object Object]") return;
    var arr = HIST[k] || (HIST[k] = []);
    var i = arr.indexOf(v);
    if (i >= 0) arr.splice(i, 1);
    arr.unshift(v);
    if (arr.length > 15) arr.length = 15;
  }

  /* ===== 单个字段的 HTML（桌面/手机共用） ===== */
  /* ===== 每个分区还差几栏（只算必填） ===== */
  /* 分组进度：共用字段 + 当前样本的逐样本字段 */
  function grpStat(sk, fields) {
    var d = sdOf(sk), miss = [], done = 0, need = 0;
    fields.forEach(function (a) {
      var k = a[0], kind = a[2], opt = a[3] || {};
      if (kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" || kind === "idxseq" || kind === "same" || kind === "cust") return;
      if (opt.rq === false || !vis(sk, a)) return;
      need++;
      var v = d[k];
      if (v !== undefined && String(v).trim() !== "" && (kind !== "p2" || (String(d[k + "__b"] || "").trim() !== "" && String(d[k + "__c"] || "").trim() !== ""))) done++;
      else miss.push(a[1]);
    });
    return { done: done, need: need, miss: miss };
  }

  /* 把每个分区块头的状态刷新（填写时实时更新，不重渲染） */
  function updGroups() {
    var cur = pages[pi]; if (!cur) return;
    var s = S[cur.si];
    if (s.k==='dissoc') {
      var hint=$('pager').querySelector('[data-rv-draft]');
      if (hint) hint.textContent=reviewHint(reviewLabel(stageSubject(s.k)));
    }
    var el = document.querySelector(".pg.on .pg-h .num");
    if (!el) return;
    var st = grpStat(s.k, stageFields(s.k));
    el.textContent = st.done + "/" + st.need + " 必填";
  }


  /* 跳到还没填完的分区 */
  function jumpToMiss() {
    var cur = pages[pi], s = S[cur.si];
    var all = stageFields(s.k), d = sdOf(s.k);
    var miss = [], first = null;
    all.forEach(function (a) {
      var k = a[0], kind = a[2], o = a[3] || {};
      if (kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" || kind === "idxseq" || kind === "same" || kind === "cust") return;
      if (o.rq === false || !vis(s.k, a)) return;
      var v = d[k];
      var ok = v !== undefined && String(v).trim() !== "";
      if (ok && kind === "p2") {
        ok = String(d[k + "__b"] || "").trim() !== "" && String(d[k + "__c"] || "").trim() !== "";
      }
      if (!ok) { miss.push(a[1]); if (!first) first = k; }
    });
    if (!miss.length) { toast("这一阶段必填都填完了"); return; }
    var box = document.querySelector('.pg.on .f[data-field="' + first + '"]');
    if (box) {
      var pg = $("pager");
      var top = box.offsetTop - 90;
      (pg.querySelector(".pg") || pg).scrollTo({ top: top < 0 ? 0 : top, behavior: "smooth" });
      box.classList.add("flash");
      setTimeout(function () { box.classList.remove("flash"); }, 1200);
    }
    toast("还差 " + miss.length + " 栏：" + miss.slice(0, 4).join("、"));
  }

  function wide() { return window.matchMedia("(min-width:1080px)").matches; }

  function withSampleRail(bar, body) {
    return bar ? '<div class="sample-layout"><aside class="sample-rail" aria-label="切换样本或文库">' +
      bar + '</aside><div class="sample-content">' + body + '</div></div>' : body;
  }
  /* 这个字段是不是每个样本各填一份 */
  function isPer(a) {
    var kind = a[2], o = a[3] || {};
    if (kind === "cust") return false;      /* 客户填的是订单级的查看项 */
    if (o.lv === "o") return false;         /* 明确标了订单级 */
    if (o.lv === "s") return true;          /* 明确标了逐样本 */
    if (kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" || kind === "idxseq" || kind === "same") return false;
    return true;
  }
  function splitFields(fields) {
    var shared = [], per = [];
    fields.forEach(function (a) { (isPer(a) ? per : shared).push(a); });
    return { shared: shared, per: per };
  }
  /* 只有这个分组里确实有逐样本字段，才在这一组里出切换 */
  function groupTabs(fields) {
    var sk0 = pages[pi] ? S[pages[pi].si].k : "";
    var mine = stageSamples(OID,sk0);
    var has = fields.some(isPer);
    if (!has) return "";
    /* 两级：先选样本，再选这个样本下的文库 */
    var h = "";
    if (mine.length > 1 || (runStage(sk0) && mine[0]?.runName) || (sk0 === 'load' && !F.previewFlow && !RO_MODE)) {
      h += '<div class="stab"><span class="stab-t">样本</span>';
      mine.forEach(function (sm, i) {
        /* 已裂变的原样品不再是可填对象，但仍列出来并标明去向，
           否则人会以为样品丢了。 */
        var gone = !!sm.voided;
        var isCur = sm.id === CUR;
        var nm = rowName(sm,sk0) || ("样本 " + (i + 1));
        /* 上机段：当前这一管的名字点一下就改。
           点「已选中」的标签本来没有别的动作，正好拿来做改名入口，
           不用再单开一格、也不用弹窗。 */
        var canRen = !F.previewFlow && !sm.runName && !sm.sourceSampleId && isCur && !gone && sk0 === "load" && !RO_MODE;
        h += '<button class="stb' + (isCur ? " on" : "") + (gone ? " is-void" : "") +
          (canRen ? " can-ren" : "") +
          '" type="button" data-tab-sid="' + esc(sm.id) + '" aria-pressed="' + isCur + '"' +
          ' title="' + esc(gone
            ? ("已裂变为 " + (sm.splitInto || []).map(function (x) { return x.name; }).join("、"))
            : (canRen ? "点一下改名" : nm)) + '"' +
          '>' + esc(nm) +
          (gone ? '<i class="sb-v">裂变</i>' : "") +
          (canRen ? '<i class="sb-pen" aria-hidden="true">✎</i>' : "") + "</button>";
      });
      h += "</div>";
    }

    if (libraryStage(sk0)) {
      var libs = librariesOf(CUR), sel = selectedLibrary();
      if (libs.length < 2) return h;
      var lh = '<div class="stab' + (h ? " stab-sub" : "") + '"><span class="stab-t">按文库填</span>';
      libs.forEach(function (l) {
        lh += '<button class="stb' + (sel && l.id === sel.id ? " on" : "") +
          '" type="button" data-library-id="' + esc(l.id) + '">' + esc(l.no) + "</button>";
      });
      h += lh + "</div>";
      return h;
    }
    return h;
  }
  /* 把字段按「一行两个」配对；宽的独占一行，落单的补满整行 */
  /* 每个字段独占一行。
     不再把相邻两个字段凑成两列：凑对时标签被挪到控件上方，
     落单时标签又回到左边，两列的控件左边缘还各在别处 ——
     一屏三套对齐，读的人每换一行都要重新找一次位置。
     并排还有实际代价：「解离时间」六个按钮被挤掉最后一个。
     顺序和分组已经说明了谁跟谁是一类，不需要靠并排再表达一次。 */
  function rowPlan(fields) {
    return fields.map(function (a) { return [a]; });
  }

  /* 一个阶段里的全部字段，按顺序铺开 */
  function sizeGroups(value) {
    var groups = F.sizeClasses || [];
    if (!value || groups.some(g=>g.opts.includes(value))) return groups;
    return groups.concat({g:'原记录',opts:[value]});
  }
  // 单份按当前样本判断，表格按整单判断。旧批量表保存的空尺寸可能是“××”。
  function retiredHidden(sk, a, rows) {
    if (!a[3]?.retired) return false;
    return !(rows || [curSample()]).some(sm=>sm && roVal(sampleData(sm.oid || OID,sm.id,sk),sm.id,sk,a));
  }

  function stageFields(sk) {
    var s = S.filter(function (x) { return x.k === sk; })[0];
    if (!s) return [];
    var out = [];
    s.pg.forEach(function (g) {
      g.f.forEach(function (a) {
        if (!vis(sk, a)) return;
        /* 退役的字段（老的组织重量、组织大小）只在真填过值时出现。
           新单不该看到这两格；老单的记录又不能丢，所以按值决定显不显示。 */
        if (retiredHidden(sk, a)) return;
        out.push(a);
      });
    });
    return out;
  }
  /* 阶段正文：字段直接铺，共用的在前，逐样本的跟一条切换 */
  /* 一组字段铺出来：按行配对，单字段行补满整行 */
  /* 同源字段（入库日期、入库时间、操作日期、操作时间）的值来自送达那一栏，
     不是独立的一格。以前每个都渲染成一个输入框，四个框占了半屏，
     而且全是「已填」的深色底 —— 真正要人看的反倒不显眼。
     这里把它们摘出来，在组末尾压成一行小字：读一眼就知道，又几乎不占位。 */
  function sameLineHTML(sk, list) {
    var items = list.map(function (a) {
      var v = sameVal(sk, a[3] || {});
      return '<span><i>' + esc(a[1]) + "</i>" + (String(v || "").trim() ? esc(v) : "—") + "</span>";
    }).join("");
    return '<div class="sameline">' + items + "</div>";
  }

  function blockHTML(sk, fields) {
    var h = "";
    var sameF = [], mainF = [];
    fields.forEach(function (a) {
      /* 只读态下没有输入框可省，同源字段照常显示值 */
      if (a[2] === "same" && !RO_MODE) sameF.push(a);
      else mainF.push(a);
    });
    rowPlan(mainF).forEach(function (row) {
      if (row.length === 1) {
        h += fieldHTML(sk, row[0], true);
        if (F.previewFlow && sk==='dissoc' && row[0][0]==='sort' && isSorting(sdOf(sk).sort)) h+=sampleBar(sk);
      } else {
        /* 两个字段并排一行：日期和时间本来就该在一起看 */
        h += '<div class="frow2">' +
          row.map(function (a) { return fieldHTML(sk, a, false); }).join("") +
          "</div>";
      }
    });
    if (sameF.length) h += sameLineHTML(sk, sameF);
    return h;
  }

  /* 一个小节：一起填 / 逐管填，两者样式完全对等。
     items = [{name, fields}]。子组名只在确实分了好几组时才显示，
     否则标题会和字段挤在一起、层级反而更乱。 */
  function sboxHTML(sk, label, sub, items, withBar, bar) {
    var shown = items.filter(function (it) { return it.fields.length; });
    if (!shown.length) return "";
    var multi = shown.length > 1;
    var body = "";
    shown.forEach(function (it) {
      var inner = '<div class="gblk">' + blockHTML(sk, it.fields) + "</div>";
      /* 可收起的一组：值没内容时只占一行，点开才铺字段。
         分选用得上 —— 大多数单本来就不分选，摊开四行只会把人往下推。 */
      if (it.fold) {
        body += '<details class="sgrp sgrp-fold"' + (it.open ? " open" : "") +
          ' data-fold="' + esc(it.name || "") + '">' +
          '<summary class="sgrp-sum"><span class="sgrp-nm">' + esc(it.name || "") + "</span>" +
          '<span class="sgrp-v">' + esc(it.fold) + "</span>" +
          '<span class="sgrp-go">' + (it.open ? "收起" : "填写") + "</span></summary>" +
          inner + "</details>";
        return;
      }
      body += '<div class="sgrp">' +
        ((multi && it.name) ? '<h5 class="sgrp-h">' + esc(it.name) + "</h5>" : "") +
        inner + "</div>";
    });
    return '<div class="sbox"><h4 class="sbox-h">' + esc(label) +
      (sub ? "<em>" + esc(sub) + "</em>" : "") + "</h4>" +
      body + "</div>";
  }

  /* 阶段正文：全站统一三层
     第一层 过程区域（扩增 / 建库；其它阶段没有过程之分，就一个容器）
     第二层 一起填 / 逐管填
     第三层 逻辑子组（操作信息、解离条件……）只在分了多组时出现
     再往下才是字段 */
  /* =====================================================
     这三段画成表：行是文库编号，列是字段
     共享表格一行一个文库，识别号就是编号，所以这里也按编号铺，
     不能按样品——一个样品常有三个文库，按样品会丢两个。
     ===================================================== */
  var SHEET_STAGES = ["lib", "seq", "add"];

  /* 体积档位是「30ul」这种，算总量时只取数字 */
  function numOfText(t) {
    var m = String(t == null ? "" : t).match(/^-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
  }
  /* cDNA总量 / 文库总量 = 浓度 × 体积，跟表格里的算法一致 */
  function autoVal(key, stage) {
    var a, b;
    if (key === "cdnat") { a = numOfText(stage.cdna); b = numOfText(stage.cdnv); }
    else if (key === "libtotal") { a = numOfText(stage.libc); b = numOfText(stage.libv); }
    else return "";
    if (a === null || b === null) return "";
    return String(Math.round(a * b * 10) / 10);
  }
  function cellText(lib, sk, a) {
    var stage = libraryView(lib, sk);
    var key = a[0], kind = a[2], o = a[3] || {};
    var v = stage[key];
    if (kind === 'fix') return String(v || o.v || '');
    /* 单位一律交给表头：表头已经写了，格子里再跟一个就是同一行出现两次 */
    if (kind === "auto") {
      var av = autoVal(key, stage);
      return av ? String(av) : "";
    }
    if (kind === "date") return String(v || "");
    v = String(v == null ? "" : v).trim();
    if (!v) return "";
    if (kind === "p") {
      var oth = String(stage[key + "__oth"] || "").trim();
      if (v === "其他" && oth) v = "其他：" + oth;
    }
    return sciText(v);
  }

  /* 表格里的一个可编辑格。
     这三段以前整段只读，人想补一格都得跳去共享表格，
     现在按字段定义给对应控件：日期点日历、选项给下拉、数字带单位。 */
  function sheetCellInput(lib, sk, a) {
    var key = a[0], kind = a[2], o = a[3] || {};
    if (orderQuantity(sk,key)) return '<span class="sh-auto" data-order-quantity="'+key+'">'+esc(cellText(lib,sk,a) || '—')+'</span>';
    var stage = libraryView(lib, sk);
    var v = String(stage[key] == null ? "" : stage[key]);
    var base = ' data-sh-lib="' + esc(lib.id) + '" data-sh-sk="' + esc(sk) +
      '" data-sh-key="' + esc(key) + '"';

    if (kind === 'fix') return '<span class="sh-auto" data-sh-fixed="' + esc(key) + '">' + esc(v || o.v || '') + '</span>';
    if (key === 'idx' && o.dyn === 'idxkind') {
      var listId = 'idx-choices-' + esc(lib.id);
      return '<input class="inp sh-inp"' + base + ' value="' + esc(v) + '" list="' + listId +
        '" autocomplete="off"><datalist id="' + listId + '">' + indexChoices(stage.idxkind) + '</datalist>';
    }
    /* 算出来的量不给填，跟着上面两格变 */
    if (kind === "auto") {
      var av = autoVal(key, stage);
      return '<span class="sh-auto" data-sh-auto="' + esc(key) + '">' +
        (av ? esc(String(av)) : "—") + "</span>";
    }
    if (kind === "date") {
      return '<input class="inp sh-inp" type="date"' + base + ' value="' + esc(v.slice(0, 10)) + '">';
    }
    if (kind === "p") {
      var opts = optsOf(o.o || o.s, key);
      var h = '<select class="inp sh-inp"' + base + '><option value=""></option>';
      opts.forEach(function (t) {
        h += '<option' + (v === String(t) ? " selected" : "") + ">" + esc(t) + "</option>";
      });
      if (v && opts.indexOf(v) < 0) h += historicalOption(key,o,v);
      return h + "</select>";
    }
    /* 多选字段也走下拉：整张表一个交互，看到就能点开。
       只是外观统一成单选下拉，值仍然按表单的竖线格式存。 */
    if (kind === "pm") {
      var pOpts = optsOf(o.o || o.s);
      var pCur = String(v || "").split("|").filter(Boolean);
      var hp = '<select class="inp sh-inp"' + base + '><option value=""></option>';
      pOpts.forEach(function (t) {
        hp += '<option' + (pCur.indexOf(String(t)) >= 0 ? " selected" : "") + ">" + esc(t) + "</option>";
      });
      return hp + "</select>";
    }
    /* 可改下拉：清单摆成 select，别用 datalist */
    if (kind === "autoedit") {
      var aOpts = editOptions(o);
      if (aOpts.length) {
        var hae = '<select class="inp sh-inp"' + base + '><option value=""></option>';
        aOpts.forEach(function (t) {
          hae += '<option' + (v === String(t) ? " selected" : "") + ">" + esc(t) + "</option>";
        });
        if (v && aOpts.indexOf(v) < 0) hae += '<option selected>' + esc(v) + "</option>";
        return hae + "</select>";
      }
      return '<input class="inp sh-inp" type="text"' + base + ' value="' + esc(v) + '">';
    }
    /* 批号类：候选来自历史值 */
    if (kind === "sug") {
      var sgl = sugList(key, o.ex);
      var sid2 = "sh-sg-" + Math.random().toString(36).slice(2, 8);
      var si2 = '<input class="inp sh-inp" type="text"' + (sgl.length ? ' list="' + sid2 + '"' : "") +
        base + ' value="' + esc(v) + '" placeholder="' + esc(o.ex || "") + '" autocomplete="off">';
      var sd2 = sgl.length ? '<datalist id="' + sid2 + '">' + sgl.map(function (t) {
        return '<option value="' + esc(t) + '">';
      }).join("") + "</datalist>" : "";
      if (o.u) {
        return '<div class="sh-unit">' + si2 + '<span class="u">' + esc(o.u) + "</span></div>" + sd2;
      }
      return si2 + sd2;
    }
    if (kind === "num") {
      /* 不再跟单位小尾巴：表头已经写着，格子里重复一次只是噪声 */
      return '<div class="sh-unit"><input class="inp sh-inp sh-num" type="text" inputmode="decimal"' +
        base + ' value="' + esc(v) + '" autocomplete="off"></div>';
    }
    return '<input class="inp sh-inp" type="text"' + base + ' value="' + esc(v) +
      '" placeholder="' + esc(o.ex || "") + '" autocomplete="off" spellcheck="false">';
  }

  /* 一个分组 → 一张表 */
  function sheetTableHTML(sk, group, locked) {
    var libs = librariesOf(CUR);
    if (!libs.length) {
      return '<div class="sh-empty">该样品暂无文库编号</div>';
    }
    var fields = group.f;
    var h = '<div class="sh-wrap"><table class="sh-tbl"><thead><tr>';
    h += '<th class="sh-no">文库编号</th>';
    fields.forEach(function (a) {
      var o = a[3] || {};
      h += '<th title="' + esc(a[1]) + '">' + headerLabelHTML(a) + "</th>";
    });
    h += "</tr></thead><tbody>";
    libs.forEach(function (lib) {
      h += '<tr><td class="sh-no">' + esc(lib.no || lib.id) + "</td>";
      fields.forEach(function (a) {
        if (RO_MODE || locked) {
          var t = cellText(lib, sk, a);
          h += "<td" + (t ? "" : ' class="sh-blank"') + ">" + (t ? esc(t) : "—") + "</td>";
        } else {
          h += "<td>" + sheetCellInput(lib, sk, a) + "</td>";
        }
      });
      h += "</tr>";
    });
    h += "</tbody></table></div>";
    return h;
  }

  /* 内勤已经登记了这一单的加测服务：实验台这边要看到「还有几个文库没填」。
     加测有两个入口，谁先提都得让对方知道 —— 内勤登记完价格，
     实验员这一段就该补文库明细，不然内勤那边永远显示「待实验台补明细」。 */
  function staffAddTestOf(orderId) {
    var hit = (STAFFADDTEST || []).filter(function (x) { return x.orderId === orderId; })[0];
    return hit || null;
  }

  /* 销售计划只读，执行行由服务端分配。 */
  function loadPlanOf(orderId) {
    return LOADPLAN.find(p=>p.orderId===orderId) || null;
  }
  var PLAN_WAITING='待销售确认上机计划';
  function waitingForPlan(oid) {
    return ORDERS.find(o=>o.id===oid)?.planRequired===true && !loadPlanOf(oid);
  }

  function formatPlanTime(value) {
    // 旧版直接保存本地显示串，只有明确标注时区的时间戳才需要换算。
    if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) return value;
    return new Date(value).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  }

  function loadPlanNotice(sk) {
    if (sk !== "load") return "";
    var rec = loadPlanOf(OID);
    if (!rec || !rec.samples || !rec.samples.length) return "";
    var mine = !curSample()?.loadExcluded && sourceSample(curSample());
    var nm = String(mine?.name || "").trim();
    var hit = nm && rec.samples.filter(function (x) {
      return String((x && x.name) || "").trim() === nm;
    })[0];
    var total = 0;
    rec.samples.forEach(function (x) { total += Number((x && x.execCount)) || 0; });
    var head = "销售已确认上机计划：全单 " + rec.samples.length + " 个样品、合计 " + total + " 次";
    var self = hit
      ? ("本管计划 " + (Number(hit.execCount) || 0) + " 次")
      : "";
    return '<div class="plan-note" data-plan-note="' + esc(OID) + '">' +
      '<b>上机计划</b><span>' + esc(head) + "</span>" +
      (self ? '<em>' + esc(self) + "</em>" : "") +
      (rec.at ? '<i>' + esc(formatPlanTime(rec.at)) + "</i>" : "") +
      "</div>";
  }
  function staffAddTestNotice(sk) {
    if (sk !== "add") return "";
    var rec = staffAddTestOf(OID);
    if (!rec || !rec.services || !rec.services.length) return "";
    /* 这一单已经填了几个文库的加测量，算「补了多少」 */
    var libs = stageSamples(OID,sk).flatMap(sm=>librariesOf(sm.id));
    var filled = libs.filter(function (l) {
      var a = ((LD[l.id] || {}).add) || {};
      return String(a.addG || "").trim() || String(a.addM || "").trim();
    }).length;
    var items = rec.services.map(function (x) {
      return (x.unit === "G" ? x.quantity + " G" : x.quantity + " 个文库") +
        " × " + x.unitPrice + " 元";
    }).join("；");
    var done = libs.length > 0 && filled >= libs.length;
    return '<div class="sat-notice' + (done ? " is-done" : "") + '">' +
      '<b>内勤已登记加测 ' + rec.services.length + ' 项</b>' +
      '<span class="sat-by">' + esc(rec.by || "内勤") + ' · ' + esc(String(rec.at || "").slice(0, 10)) + '</span>' +
      '<p>' + esc(items) + '</p>' +
      '<p class="sat-tip">' + (done
        ? '共 ' + libs.length + ' 个文库存了加测量，登记完成。'
        : '这边还差文库明细：在下面逐管填「加测数据量」，' +
          '已填 ' + filled + ' / ' + (libs.length || 0) + ' 个文库。') + '</p></div>';
  }

  /* 整段：按分组拆成若干张表 */
  function sheetStageHTML(sk) {
    var st = S.filter(function (x) { return x.k === sk; })[0];
    if (!st) return "";
    var out = staffAddTestNotice(sk);
    var selected = selectedLibrary();
    var bar = groupTabs(stageFields(sk));
    st.pg.forEach(function (g) {
      if (!g.f.length) return;
      var key = sk === 'lib' && F.previewFlow && selected ? librarySection(g) : '';
      var locked = key && stageComplete(selected, key);
      var action = !key || RO_MODE ? '' : locked ? '<span class="ro-tag">已确认</span>' :
        '<button class="substage-submit" type="button" data-substage="' + key + '">确认' + completionName(key) + '</button>';
      out += '<div class="sh-sect"><h3 class="sh-h">' + esc(g.n) + action + "</h3>" +
        sheetTableHTML(sk, g, locked) + "</div>";
    });
    return withSampleRail(bar, out);
  }

  function librarySection(group) {
    var name = String(group.n).split('·')[0].trim();
    return name === '建库' ? 'library_prep' : /^(回收)?扩增$/.test(name) ? 'amplification' : '';
  }

  /* ===== 只读：按样品排成一张表 =====
     提交完这一段就不该再像表单那样一格格铺开——那是给填写用的样子。
     这里一行一个样品、一列一个字段，扫一眼就能比出哪个管子缺什么。
     整单共用的字段（操作人、方案这类）单独摆在上面一行，不逐行重复。 */
  /* 科学计数法在表格里要读得懂。
     存的是「3.15e6」，直接印出来像乱码；换成 3.15×10⁶。
     只认纯数字形式，别的字符串原样返回。 */
  function sciText(v) {
    var t = String(v == null ? "" : v).trim();
    var m = /^(-?\d+(?:\.\d+)?)[eE]\+?(\d+)$/.exec(t);
    if (!m) return t;
    var num = m[1], exp = m[2];
    var sup = "⁰¹²³⁴⁵⁶⁷⁸⁹";
    var e = String(exp).split("").map(function (c) { return sup[+c] || c; }).join("");
    return num + "×10" + e;
  }

  function roVal(d, sid, sk, a, oid=OID) {
    var k = a[0], kind = a[2], o = a[3] || {};
    if (!d) d = {};
    /* 条件字段：条件不成立就不占一行。
       逐样品（sid 有值）看样品自己那份 d；共用区（sid 为空）看订单那份。
       两种情形都是同一个 d，所以直接判。
       以前共用区一律不判条件，客户送样的单也会铺出「上门地址」「上门日期」
       两行空壳，一页看下来一半是「—」，真正的内容反而被盖住了。

       布尔值必须先转字符串再比：直接 String(v || "") 会把 false 变成空串，
       于是「送样方式=客户送样」判不出 when:["visit","false"]，
       送样日期和采集日期反倒被藏掉。vis() 那边犯过同一个错。 */
    if (o.when) {
      var rawW = d[o.when[0]];
      var sW = rawW === true ? "true" : rawW === false ? "false"
        : (rawW === undefined || rawW === null ? "" : String(rawW));
      if (!whenHit(sW, o.when[1])) return "";
    }

    /* 组织大小存成「0.5|0.4|0.3」三段，直接印出来会把竖线也带上；
       只读页面按「长×宽×高」显示，跟填写时的样子一致。 */
    if (kind === "size3") {
      var sp = [d[k],d[k+'__b'],d[k+'__c']].join('|').split(/[|×x*]/)
        .map(function (t) { return String(t).trim(); })
        .filter(function (t) { return t !== ""; });
      return sp.length ? sp.join("×") : "";
    }
    if (kind === "gen" && k === "seqno") {
      return seqNoVal(sid,d[k]);
    }
    if (kind === "auto") {
      if (sk === "recv" && k === "temp") {
        var ship = String(ordOf("recv").ship || "");
        return SHIP_TEMP[ship] || "";
      }
      if (sk === "dissoc" && k === "enz") {
        var kits = F.dissocKits || [];
        var kn = String(d.kit || "").trim();
        for (var i = 0; i < kits.length; i++) {
          if (String(kits[i].n) === kn) return String(kits[i].enz || "").trim();
        }
        return "";
      }
      if (sk === "dissoc" && k === "ftotal") {
        var t1 = liveTotal(d);
        return t1 ? fmt(t1) : "";
      }
      if (sk === "recv" && k === "total") {
        var t0 = num(d.vol) * num(d.conc);
        return t0 ? fmt(t0) : "";
      }
      if (sk === "lib" && k === "cdnat") {
        var t2 = num(d.cdna) * num(d.cdnv);
        return t2 ? fmt(t2) : "";
      }
      if (sk === "lib" && k === "libtotal") {
        var t3 = num(d.libc) * num(d.libv);
        return t3 ? fmt(t3) : "";
      }
      return String(d[k] || "").trim();
    }
    if (kind === "link" && o.from) {
      var parts = String(o.from).split(".");
      if (parts[0] === "order") return String(((ORD[oid] || {}).order || {})[parts[1]] || "").trim();
      return "";
    }
    /* 客户填的字段：交给 custText 统一翻译。
       测序量是「主库 100 G · TCR 50 G」这种结构，
       直接 String() 会印成 [object Object]；分选空着是「无分选」而不是没填。
       订单信息整页都是这类字段，漏了这一段整页就读不成。 */
    if (kind === "cust") {
      var cv = custText(k, d[k], d);
      if (String(cv || "").trim()) return cv;
      /* 空的时候按语义补一句：分选是客户选了「无」，其余是客户没提供 */
      return k === "sort" ? "无分选" : "";
    }
    if (kind === "p2") {
      return [d[k], d[k + "__b"], d[k + "__c"]]
        .filter(function (x) { return String(x == null ? "" : x).trim() !== ""; })
        .map(function (x) { return String(x).trim(); }).join(" · ");
    }
    if (kind === "photo") {
      return photoRef(d,k) ? "已上传" : "";
    }
    if (k==='fconc') return concentration(d[k]);
    /* 只读页和编辑页都以四项齐全为前提，审核记录单独保留。 */
    if (kind === "grade") {
      var own = SAMPLES.filter(function (x) { return x.id === sid; })[0] || {};
      var gr = calcGrade(d, (ORD[own.oid] || {}).order || {});
      if (!gr.g) return '未评级（缺 ' + gr.lack.join('、') + '）';
      var reviewed = own.st?.dissoc?.review;
      var final = reviewed?.state==='passed' && GRADE_DESC[reviewed.grade] ? reviewed.grade : gr.g;
      return final + ' · ' + GRADE_DESC[final] + (final!==gr.g ? '（规则评级 ' + gr.g + '）' : '');
    }
    var v = String(d[k] == null ? "" : d[k]).trim();
    if (!v) return "";
    if (kind === "pm") {
      return v.split("|").filter(Boolean).join("、");
    }
    if (kind === "p") {
      var oth = String(d[k + "__oth"] || "").trim();
      if (v === "其他" && oth) v = "其他：" + oth;
    }
    return sciText(v);
  }

  /* 这一格对当前这一单适不适用：只看 when 条件，不看填没填。
     跟「有没有值」分开是必要的 ——
     上门地址之于客户送样的单是「不适用」，整行不该出现；
     送样人之于没填的单是「该有而没有」，必须留着并标出来。 */
  function sharedRow(sk, a, batch, mine) {
    var when = (a[3] || {}).when;
    if (!when) return batch;
    var key = when[0];
    if (batch[key] !== undefined || isBatch(sk, key)) return whenHit(batch[key] ?? '', when[1]) ? batch : null;
    // A shared field may be conditional on a choice made on individual rows.
    var row = mine.find(function (sm) { return whenHit(D[sm.id]?.[sk]?.[key] ?? '', when[1]); });
    return row ? Object.assign({}, batch, { [key]: D[row.id][sk][key] }) : null;
  }

  function readonlyTableHTML(sk, review) {
    var st = S.filter(function (x) { return x.k === sk; })[0];
    if (!st) return "";
    // 审核直接读取目标单，不切换正在填写的订单，也不为旧记录初始化字段。
    var oid = review ? review.oid : OID, mine = stageSamples(oid,sk);
    if (review) mine = mine.filter(sm=>!sm.voided && !sm.deletedAt && !D[sm.id]?.voided &&
      (visibleInReview(sm) || (sm.st?.dissoc?.review?.state==='passed' && gradeOfSample(sm).g)));
    if (!mine.length && sk !== 'order') return "";
    var batch = review ? {...review.d,...ORD[oid]?.[sk]} : ordOf(sk);

    /* 共用字段按原来的分组收着走：每组一张小表，并排摆。
       拉平成一张长表以后，组和组之间的界线就没了。 */
    var sharedGroups = [], per = [];
    st.pg.forEach(function (g) {
      var sg = [];
      g.f.forEach(function (a) {
        if (retiredHidden(sk,a,mine)) return;
        var o = a[3] || {};
        if (a[0]===operationField(sk) && mine.some(sm=>D[sm.id]?.[sk]?.operationDay)) per.unshift(a);
        else if (o.lv === "o" || !isPer(a)) sg.push(a);
        else per.push(a);
      });
      if (sg.length) sharedGroups.push({ n: g.n, f: sg });
    });

    var h = "";

    /* 共用字段：两栏，每组一张带格线的小表。
       以前是散着的「字段 值」，没有格线，看着随意；
       改成每组一张小表，组名做灰底表头，跟下面的分样品表同一套线，
       上下两块看起来才是一套东西。 */
    if (sharedGroups.length) {
      /* 一整块，不是每组分一张小表：
         组名做表内的分段行（横跨两列），下面是这一组的字段。
         拆成几张独立小表时，每张各有自己的边框和间距，看着是一堆碎块。 */
      /* 两列并排，不是一张两列宽的表格。
         表格怎么排都别扭：定宽了右边空一大片，自适应又缩成左边一坨，
         因为这一页的值都很短（"黄慧鹏""37℃""不裂红"）。
         改成网格：一行摆两组「标签 值」，行数减半，横向也用得上。
         组名横跨两列，仍然看得出这是几组。 */
      h += '<div class="ro-cols"><div class="ro-grid">';
      sharedGroups.forEach(function (g) {
        /* 只摘「不适用」的字段：这一单不走上门，就不该有
           「上门地址」「上门日期」两行。
           有值没值不参与这个判断 —— 空着的「送样人」必须留着，
           那是客户该给而没给的，藏起来等于把缺口一起盖住。 */
        var rows = g.f.map(function (a) { return {field:a, data:sharedRow(sk,a,batch,mine)}; }).filter(function (row) { return row.data; });
        if (!rows.length) return;
        h += '<div class="ro-gname">' + esc(g.n) + "</div>";
        rows.forEach(function (row) {
          var a = row.field, v = roVal(row.data, '', sk, a,oid);
          h += '<div class="ro-cell"><span class="k">' + headerLabelHTML(a) + "</span>" +
            '<span class="v">' + (v ? esc(v) : '<span class="none">未提供</span>') + "</span></div>";
        });
      });
      h += "</div></div>";
    }

    /* 逐样品字段：表头一列一个字段，一行一个样品 */
    if (per.length) {
      var sortPhoto = review && sortPhotoField(oid);
      if (sortPhoto) per.push(sortPhoto);
      /* 翻页按钮不写在这里：渲染完由 enhanceHScroll 统一注入，
         送测表、全样本表用的是同一套。 */
      h += '<div class="ro-wrap"><table class="ro-tbl"><thead><tr>' +
        '<th class="ro-sn">样品</th>';
      per.forEach(function (a) {
        var o = a[3] || {};
        h += "<th>" + headerLabelHTML(a) + "</th>";
      });
      h += "</tr></thead><tbody>";
      mine.forEach(function (sm) {
        var audit = review?.rows.get(sm.id);
        var selected = audit && !audit.confirmed && sm.id===review.sid;
        h += (review ? '<tr data-rv-row="'+esc(sm.id)+'"'+(selected?' aria-current="true"':'')+'>' : '<tr>') +
          '<td class="ro-sn">' + esc(rowName(sm,sk) || "未命名") + "</td>";
        per.forEach(function (a) {
          var stage = a===sortPhoto ? 'sort' : sk, data = sampleData(oid,sm.id,stage);
          var v = a[0]===operationField(sk) ? operationDay(oid,sm.id,sk) : roVal(data,sm.id,sk,a,oid);
          if(a[2]==='photo')h+='<td'+photoAttrs(sm.id,stage,a[0],a[1])+'>'+
            (photoButton(photoRef(data,a[0]),a[1],rowName(sm,sk)) || '<span class="none">—</span>')+countReadHTML(sm.id,a[0],true,true)+'</td>';
          else if(sk==='dissoc' && countFields.includes(a[0])) h+='<td data-count-cell="'+a[0]+'">'+(v?esc(v):'<span class="none">—</span>')+'</td>';
          else h += "<td>" + (v ? esc(v) : '<span class="none">—</span>') + "</td>";
        });
        h += "</tr>";
        if (audit) h+='<tr class="'+(audit.confirmed?'rv-result':'rv-decision')+'"><td colspan="'+(per.length+1)+'">'+reviewAuditHTML(audit)+'</td></tr>';
      });
      h += "</tbody></table></div>";
    }
    return h;
  }
  /* 字段名里是否已经写了单位。
     「加测数据量(G)」「循环数（扩增）」这类名字自带括号，
     括号可能是单位、也可能是限定语，只能拿单位本身去比，不能一律剥括号：
     剥掉以后「循环数（扩增）」和「循环数（建库）」会撞成同一个名字。 */
  function nameHasUnit(name, u) {
    if (!u) return false;
    return String(name).indexOf(u) >= 0;
  }
  // 选填提示只用于表单，保留附件名称和导出列名。
  function formLabel(a) {
    return a[0] === 'recvimg' ? a[1] + '（选填）' : a[1];
  }
  /* 表头：名字里没有单位才补，补的时候跟名字同一行（不留换行） */
  function headerLabelHTML(a) {
    var o = (a && a[3]) || {};
    var name = String((a && formLabel(a)) || "");
    var u = String(o.u || "");
    if (!u || nameHasUnit(name, u)) return esc(name);
    return esc(name) + "<i>" + esc(u) + "</i>";
  }

  /* ===== 收样入库的默认值 =====
     会议里的共识很明确：实际执行时没有「先入库、再取用」这一步，
     样本到实验室直接拍照就去做实验了。但完全不记录，样品会找不到、库存对不上。
     折中的办法是全给一个合理默认，填的人只在例外时改：
       干冰寄来的把冰箱改成 -20℃、样本被动过的把接收状态改成「不合格」并写原因。
     只在字段空着时填，不覆盖已经填过的值 —— 补录历史单据时手改的日期不能被打回今天。 */
  function operationField(sk) {
    return sk==='dissoc' ? 'opdate' : sk==='load' ? 'lopdate' : '';
  }
  function ownOperationDay(row,key) {
    // A bound shared field reads from the open order, not necessarily the one being exported.
    return row?.operationDay || (row && Object.prototype.propertyIsEnumerable.call(row,key) && row[key]) || '';
  }
  function operationDay(oid,sid,sk) {
    var row=D[sid]?.[sk],key=operationField(sk);
    if (sk==='load' && SAMPLES.find(sm=>sm.id===sid)?.loadExcluded) return '';
    return ownOperationDay(row,key) || orderVal(oid,sk,key);
  }
  function fillSharedDefault(sk,key,value) {
    var batch = ordOf(sk);
    if (!value || String(batch[key] || '').trim()) return;
    var order = ORDERS.find(o => o.id === OID);
    if (!order || order.arch?.at || order.archivedAt || order.cancelled || order.voided || order.deletedAt) return;
    // 尚未点开的样本也可能保留着早期的整批值，优先沿用，不能被默认值抢先占用。
    var rows = stageSamples(OID,sk);
    if (!rows.length || rows.some(sm => ['待审核','已提交','已通过'].includes(sm.st?.[sk]?.state))) return;
    var existing = rows.map(sm => D[sm.id]?.[sk]?.[key]).find(v => String(v || '').trim());
    batch[key] = existing || value;
  }
  function fillStageDefaults(sk) {
    if (sk !== "dissoc" && sk !== "load") return;
    var d = sdOf(sk);
    var key = operationField(sk);
    var today = new Date(Date.now()+28800000).toISOString().slice(0,10);
    if (!String(d[key] || "").trim() && !d.operationDay && !['待审核','已提交'].includes(curSample()?.st?.[sk]?.state)) {
      d[key] = today;
    }
    if (sk === 'dissoc' && inMemberList('op')) fillSharedDefault(sk,'op',ME);
    /* 样本大小沿用同一单上一管填过的值。
       一批样品通常是一起处理的，形态和量往往一样；
       每管都从十三个按钮里重挑一次是白费力气。
       填过就不动，改过的以自己为准。 */
    if (sk === 'dissoc') defaultSampleSize(CUR,d);
    /* 分选方法客户建单时选过，就直接带过来当实验员这边的初值。
       他没选过（老单）才留空，让实验员自己填 —— 不替他猜一个「无」。 */
    if (sk === "dissoc" && !String(d.sort || "").trim()) {
      var os = String(from("ord:order.sort") || "").trim();
      if (os && os !== "不涉及") d.sort = os;
    }
    /* 乳化次数默认 1：正常上一次机就是一次。
       只有失败后重新上机才手工改成 2、3。
       这里只是给个初值，不改已经填过的值。 */
    if (sk === "load" && !String(d.emul == null ? "" : d.emul).trim()) d.emul = "1";

    if (sk === 'load') fillSharedDefault(sk,'ldate',today);

    /* 实验场地：订单里「送样方式」已经定过上门还是不上门，这里照着填就行。
       客户说过要上门，实验员不该在另一处再答一遍同样的问题。
       值格式两种都认：布尔（老数据）和「上门/不上门」（客户页填的）。 */
    if (sk === "load" && !String(d.venue || "").trim()) {
      var vv = ordOf("order").visit;
      if (vv === true || String(vv).trim() === "上门") d.venue = "上门";
      else if (vv === false || String(vv).trim() === "不上门") d.venue = "非上门";
    }

    if (sk === "load" && ME) {
      if (!String(d.lop || "").trim() && inMemberList('lop',F.staffPick || [])) d.lop = ME;
      if (!String(d.lochk || "").trim() && inMemberList('lochk',F.staffPick || [])) d.lochk = ME;
    }
  }

  function fillRecvDefaults(sk) {
    if (sk !== "recv") return;
    var d = sdOf("recv");
    var t = formNow(sk);
    var ds = t.getFullYear() + "-" + d2(t.getMonth() + 1) + "-" + d2(t.getDate());
    var ts = d2(t.getHours()) + ":" + d2(t.getMinutes());
    if (!String(d.arrive || "").trim()) d.arrive = ds;
    if (!String(d.arrtime || "").trim()) d.arrtime = ts;
    if (!String(d.op || "").trim() && ME && inMemberList('op')) d.op = ME;
    if (!String(d.store || "").trim()) d.store = "4℃冰箱";
    if (!String(d.ok || "").trim()) d.ok = "合格";

    /* 运输方式：客户建单时按样本类型选过（新鲜组织→冰袋/碎冰、冻存组织→干冰…），
       随单走到这里。空着就按样本类型补一次 —— 这一格从来不是实验员要判断的事。
       已经填过的不动：真遇到液氮干运这类特殊安排，实验员改过的值必须留住。 */
    if (String(d.ship || "").trim()) return;
    var chosen = orderContact(OID, 'ship');
    var options = F.shipOpts || Object.keys(SHIP_TEMP);
    if (options.includes(chosen)) { d.ship = chosen; return; }
    // 整单共用一个运输方式，不能按当前点开的那管替混合订单做决定。
    var fallback = orderContact(OID, 'stype');
    var types = new Set(samplesOf(OID).filter(function (sm) {
      return !sm.voided && !(D[sm.id] || {}).voided;
    }).map(function (sm) { return String(sm.type || '').trim() || fallback; }).filter(Boolean));
    var type = types.size === 1 ? Array.from(types)[0] : !types.size ? fallback : '';
    var want = (F.shipRules || {})[type];
    if (options.includes(want)) d.ship = want;
  }

  function stageBody(sk, batchProcs) {
    var st = S.filter(function (x) { return x.k === sk; })[0];
    if (!st) return "";
    /* 回收扩增与建库、测序、加测：整段画成表，不走逐字段表单 */
    if (SHEET_STAGES.indexOf(sk) >= 0) return sheetStageHTML(sk);
    var all = stageFields(sk);
    var bar = groupTabs(all);

    /* 客户填的字段一律只读。整段都是客户字段时，就是这一屏；
       混杂时（比如上机试剂盒类型要能改），客户只读那一块单独摆在最前面，
       其余字段照常走下面的通用排版。 */
    var custF = all.filter(function (a) { return a[2] === "cust"; });
    var restF = all.filter(function (a) { return a[2] !== "cust"; });
    /* 客户填的字段天然只读，也套上紧凑排版，别沿用手填表单那套间距 */
    /* 客户那几格也按字段表里的分组摆：一组「客户与送样」、一组「样本与检测」。
       以前全塞进一个叫「客户填写」的盒子，十几格连成一片，
       内勤电话里念到「送样人」，实验员得从头扫一遍才找到。 */
    var custBox = custF.length
      ? '<div class="sect-bare is-ro">' + (function () {
          var boxes = [];
          st.pg.forEach(function (g) {
            var gf = g.f.filter(function (a) {
              return a[2] === "cust" && vis(sk, a);
            });
            if (!gf.length) return;
            boxes.push(sboxHTML(sk, g.n, "", [{ name: "", fields: gf }], false, bar));
          });
          /* 字段表里没归组的（理论上不会有）兜底成一个盒子，不能丢 */
          if (!boxes.length) {
            boxes.push(sboxHTML(sk, "客户填写", "", [{ name: "", fields: custF }], false, bar));
          }
          return boxes.join("");
        })() + "</div>"
      : "";
    if (!restF.length) return custBox;

    /* 第一层：按过程切区域。组名形如「扩增 · 一起填」时，前半段是过程名 */
    var secs = [], map = {};
    st.pg.forEach(function (g) {
      /* 这里的过滤是真正决定「画不画」的那一处：
         以前只拦了 vis，退役字段照样铺出来，统计里没它、页面上还在。 */
      var gf = formPhotoFields(sk,g.f).filter(function (a) {
        return vis(sk, a) && a[2] !== "cust" && !retiredHidden(sk, a);
      });
      if (!gf.length) return;
      var parts = String(g.n).split("·");
      var proc = parts.length > 1 ? parts[0].trim() : "";
      var sub = parts.length > 1 ? "" : String(g.n);   /* 过程阶段不重复子组名 */
      var key = proc || "__one";
      if (!map[key]) { map[key] = { name: proc, groups: [] }; secs.push(map[key]); }
      map[key].groups.push({ name: sub, fields: gf });
    });

    var h = "";
    secs.forEach(function (sec) {
      var sharedI = [], perI = [];
      sec.groups.forEach(function (it) {
        var sp = splitFields(it.fields);
        if (sp.shared.length) sharedI.push({ name: it.name, fields: sp.shared });
        if (sp.per.length) perI.push({ name: it.name, fields: sp.per });
      });
      var individual = libraryStage(sk);
      var scope = individual ? "文库 " + selectedLibrary().no : "";
      // 只将当前可编辑表单原有的批填分组交给顶部工具栏。
      if (!RO_MODE && (sk === 'load' || perI.length) && canBatch(sk, sec.name)) batchProcs.push(sec.name);
      var inner;
      if (sk === 'load') {
        inner = sboxHTML(sk, '逐项填写', '', sec.groups, false, '');
      } else {
        if (sk === 'dissoc') sharedI.forEach(function (it) {
          if (it.name !== '分选') return;
          var sv = String(sdOf('dissoc').sort || '').trim();
          it.open = !!(sv && sv !== '无') || SORT_OPEN;
          it.fold = sv && sv !== '无' ? sv : '无分选';
        });
        inner = sboxHTML(sk, '整批共用', '', sharedI, false, '') +
          sboxHTML(sk, individual ? '按文库填写' : '按样本填写',
            individual ? scope : rowName(curSample(),sk), perI, false, '');
      }
      if (!inner) return;
      var substage = sk === "lib" && (sec.name === "扩增" || sec.name === "建库")
        ? (sec.name === "扩增" ? "amplification" : "library_prep") : "";
      var sectionTitle = esc(sec.name);
      if (substage && !RO_MODE) {
        sectionTitle += '<span class="sec-btns"><button class="substage-submit" type="button" data-substage="' +
          substage + '">确认' + esc(sec.name) + '完成</button></span>';
      }
      h += sec.name
        ? '<div class="sect"><h3 class="sect-h">' + sectionTitle +
          '</h3><div class="sect-b">' + inner + "</div></div>"
        : '<div class="sect-bare">' + inner + "</div>";
    });
    return withSampleRail(bar, custBox + h);
  }

  function fieldHTML(sk, a, solo) {
    var k = a[0], kind = a[2], opt = a[3] || {};
    var isCust = kind === "cust";   /* 客户填的，这里只做查看 */
    var need = opt.rq !== false && kind !== "auto" && kind !== "gen" &&
      kind !== "link" && kind !== "fix" && kind !== "autoedit" &&
      kind !== "same" && kind !== "idxseq" && !isCust;
    var cur = kind==='photo' ? photoRef(sampleData(OID,CUR,photoStage(sk,k)),k) : sdOf(sk)[k];
    var has = cur !== undefined && String(cur).trim() !== "";
    var showHint = opt.h && !has;
    var automatic = kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" || kind === "idxseq" || kind === "same";
    var cls = isCust ? "is-view" : (automatic ? "is-auto" : has ? "is-done" : "is-empty");
    if (opt.w === "full" || solo) cls += " f-wide";
    /* 不再给每个必填字段挂「待填」小字：必填已有圆点，整段进度在顶部和侧栏，
       同一件事说三遍只会让页面更吵。 */
    var w = opt.when;
    var wattr = w ? (' data-when-k="' + esc(w[0]) + '" data-when-v="' +
      esc(JSON.stringify(w[1])) + '"') : "";
    /* 标签后面只留一个星号。
       「必填」「推荐」这两个词一页能出现几十次，读的人扫一遍就疲了；
       必填用星号是所有表单的通行写法，推荐这个说法直接去掉 ——
       一栏该填什么，看它的候选和历史就够，不需要再标一句「推荐」。 */
    return '<div class="f ' + cls + '" data-field="' + esc(k) + '" data-required="' + (need ? '1' : '0') + '"' + wattr + '><div class="lb"><span class="t">' + esc(formLabel(a)) + "</span>" +
      (need ? '<span class="rq" aria-label="必填"></span>' : "") +
      /* 固定值框里已经写了「固定值」，标签上不再重复挂「自动」 */
      (automatic && kind !== "fix"
        ? '<span class="au">' + (kind === "gen" ? "自动编号" : (kind === "link" ? "带出" : "自动")) + "</span>"
        : "") +
      "</div>" + ctl(sk, a) +
      (showHint ? '<p class="hint' + (/别和别管串|务必核对/.test(opt.h) ? " warnhint" : "") + '">' + esc(opt.h) + "</p>" : "") +
      "</div>";
  }

  /* 按 when 条件显示/隐藏字段。订单表单里「目标测序量」就靠它：
     选了「测序」才出现，选「不测序」整块收起。 */
  function applyWhen(root, sk) {
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll("[data-when-k]"), function (el) {
      var key = el.getAttribute("data-when-k");
      var want;
      try { want = JSON.parse(el.getAttribute("data-when-v")); }
      catch (e) { want = el.getAttribute("data-when-v"); }
      var cur = String(sdOf(sk)[key] || "");
      var arr = cur.indexOf("|") >= 0 ? cur.split("|") : [cur];
      var ok = Object.prototype.toString.call(want) === "[object Array]"
        ? want.some(function (t) { return arr.indexOf(String(t)) >= 0; })
        : arr.indexOf(String(want)) >= 0;
      el.style.display = ok ? "" : "none";
    });
  }

  /* ===== 面板切换 ===== */
  var ROLES = [["lab", "实验台"]];
  function panelName() {
    for (var i = 0; i < ROLES.length; i++) { if (ROLES[i][0] === PANEL) return ROLES[i][1]; }
    return "实验台";
  }
  function setPanel(p) { PANEL = p; save(); render(); var pg = $("pager"); if (pg) pg.scrollTop = 0; }
  function fillRoles() {
    var html = ROLES.map(function (r) {
      return '<button class="role' + (PANEL === r[0] ? " on" : "") + '" type="button" data-p="' + r[0] + '">' + r[1] + "</button>";
    }).join("");
    Array.prototype.forEach.call(document.querySelectorAll(".roles"), function (box) {
      box.innerHTML = html;
      box.style.display = ROLES.length < 2 ? "none" : "";
    });
    Array.prototype.forEach.call(document.querySelectorAll(".role"), function (b) {
      b.onclick = function () { setPanel(b.dataset.p); };
    });
  }
  function sampleNo(sm, i) {
    if (sm.no) return sm.no;
    var s = sm.at || "";
    return "S-" + s.slice(5, 7) + s.slice(8, 10) + "-" + d2(i + 1);
  }
  function sampleCust(sm) { return sdOfSample(sm.id, "recv").cust || ""; }
  /* 样本类型与物种是整批信息，从订单级取 */
  function sampleBatchOf(sm, key) {
    var o = (ORD[sm.oid] || {})["order"] || {};
    return o[key] || "";
  }
  function stageComplete(sm, sk) {
    var libs = librariesOf(sm.id);
    if (SHEET_STAGES.includes(sk) && libs.length) return libs.every(function (l) { return stageComplete(l, sk); });
    var st = sm.st || {};
    function done(key) { return !!(st[key] && st[key].state === "已提交"); }
    if (sk === "lib" && (st.amplification || st.library_prep)) {
      return done("amplification") && done("library_prep");
    }
    return done(sk);
  }
  function stageStateOf(sm, sk) {
    if (stageComplete(sm, sk)) return "已提交";
    if (libraryStage(sk, sm.id)) return stageTouched(sm, sk) ? "填写中" : "未开始";
    var d = sdOfSample(sm.id, sk);
    var has = Object.keys(d).some(function (k) { return String(d[k] || "").trim() !== ""; });
    return has ? "填写中" : "未开始";
  }

  /* ===== 财务：待匹配池 ===== */
  function custOfContract(no) {
    var cs = F.contracts || [];
    for (var i = 0; i < cs.length; i++) { if (cs[i].no === no) return cs[i].cust || ""; }
    return "";
  }
  function contractOpts() {
    var cs = F.contracts || [];
    return '<option value="">选合同编号</option>' + cs.map(function (c) {
      return '<option value="' + esc(c.no) + '">' + esc(c.no) +
        (c.cust ? " · " + esc(c.cust) : "") + "</option>";
    }).join("");
  }
  function finCard(sm, i, keys) {
    var nowK = sampleStageNow(sm);
    return '<div class="fcard">' +
      '<div class="fhead"><span class="fname">' + esc(sm.name || "未命名样本") + "</span>" +
      '<span class="tag">' + esc(nowK ? stageName(nowK) : "已完成") + "</span></div>" +
      '<div class="fmeta">' + esc(sampleCust(sm) || "未填客户") + "　·　" +
      esc(sampleNo(sm, i)) + "　·　入池 " + esc(sm.poolAt || sm.at || "") + "</div>" +
      '<div class="frow"><select class="csel" data-sid="' + esc(sm.id) + '">' +
      contractOpts() + '</select><button class="mch2" type="button" data-sid="' +
      esc(sm.id) + '">匹配</button></div>' +
      '<p class="fnote" data-sid="' + esc(sm.id) + '"></p></div>';
  }
/* ===== 预警 =====
     四个阶段都从「成功上机」那天起算天数，越接近期限越紧：
     回收扩增 3~5 轻度 / 5~7 重度 / >7 超期
     建库     7~9 轻度 / 9~11 重度 / >11 超期
     送测     7~9 轻度 / 9~11 重度 / >11 超期
     下机     17~19 轻度 / 19~21 重度 / >21 超期
     同一条记录可能同时踩中多个阶段，各自单独列出来。 */
  var ALERT_RULES = [
    { key: "amplification", name: "回收扩增", light: 3, heavy: 5, over: 7,
      done: function (x) { return stageDoneOf(x, "amplification"); } },
    { key: "library_prep", name: "建库", light: 7, heavy: 9, over: 11,
      done: function (x) { return stageDoneOf(x, "library_prep"); } },
    { key: "seq", name: "送测", light: 7, heavy: 9, over: 11,
      done: function (x) { return stageDoneOf(x, "seq"); } },
    { key: "off", name: "下机", light: 17, heavy: 19, over: 21,
      done: function (x) { return !!String(x.seq.offdate || "").trim(); } }
  ];

  /* 这条记录某阶段是否已提交 */
  function stageDoneOf(x, key) {
    var st = x.st || {};
    if (key === "seq") return !!(st.seq && st.seq.state === "已提交");
    return !!(st[key] && st[key].state === "已提交");
  }

  function dayGap(from, to) {
    var a = new Date(String(from).replace(/-/g, "/"));
    var b = to ? new Date(String(to).replace(/-/g, "/")) : new Date();
    if (isNaN(a.getTime())) return null;
    a.setHours(0, 0, 0, 0); b.setHours(0, 0, 0, 0);
    return Math.round((b - a) / 86400000);
  }

  /* 把「上机后的记录」摊平：有文库就按文库算，没文库就按样本算 */
  function alertSubjects() {
    var out = [];
    SAMPLES.forEach(function (sm) {
      if (sm.loadExcluded) return;
      var od = (ORD[sm.oid] || {}).order || {};
      var sd = (D[sm.oid] || {}) || {};
      var libs = librariesOf(sm.id);
      var sampleLoad = (D[sm.id] || {}).load || {};
      var sampleSeq = (D[sm.id] || {}).seq || {};
      /* 上机日期是订单级字段（lv:"o"），存在 ORD 上，不是样本上。
         先取订单级，取不到再看样本级，兼容早期单独填过的数据。 */
      var ordLoad = (ORD[sm.oid] || {}).load || {};
      var ldate = String(ordLoad.ldate || sampleLoad.ldate || "").trim();
      if (!ldate) return;                       /* 没上机就没有预警 */
      /* 订单上的客户单位，预警里要带上：光看文库号分不清是哪家的单 */
      var org = String(od.custorg || "").trim();
      var no = (ORDERS.filter(function (o) { return o.id === sm.oid; })[0] || {}).no || "";
      if (libs.length) {
        libs.forEach(function (l) {
          out.push({
            sid: sm.id, oid: sm.oid, label: l.no, sample: rowName(sm,'load'),
            no: no, org: org,
            ldate: ldate, st: l.st || {}, seq: LD[l.id] && LD[l.id].seq ? LD[l.id].seq : sampleSeq,
            libId: l.id
          });
        });
      } else {
        out.push({
          sid: sm.id, oid: sm.oid, label: rowName(sm,'load'), sample: rowName(sm,'load'),
          no: no, org: org,
          ldate: ldate, st: sm.st || {}, seq: sampleSeq, libId: ""
        });
      }
    });
    return out;
  }

  /* 全部预警项，按严重程度和天数排序 */
  function alertList() {
    var out = [];
    alertSubjects().forEach(function (x) {
      var days = dayGap(x.ldate);
      if (days === null || days < 0) return;
      ALERT_RULES.forEach(function (r) {
        if (r.done(x)) return;                  /* 该阶段已完成，不用提醒 */
        if (days < r.light) return;             /* 还没到轻度线 */
        var level = days > r.over ? "超期" : (days > r.heavy ? "重度" : "轻度");
        var it = {
          level: level, stage: r.name, days: days,
          label: x.label, sample: x.sample, no: x.no, org: x.org || "",
          sid: x.sid, oid: x.oid, libId: x.libId, ldate: x.ldate
        };
        var ack = ackOf(it);
        if (ack) { it.ack = ack; it.done = true; }
        out.push(it);
      });
    });
    var rank = { "超期": 0, "重度": 1, "轻度": 2 };
    out.sort(function (a, b) {
      var d = rank[a.level] - rank[b.level];
      return d ? d : (b.days - a.days);
    });
    return out;
  }

  /* 已处理的标记挂在样本数据上（D[sid].__ack），跟着云端一起存，
     换电脑也还在。key 用「阶段|文库」，同一文库的不同阶段互不影响。 */
  function ackKey(stage, libId) { return "ack|" + stage + "|" + (libId || ""); }

  function ackOf(item) {
    var rec = D[item.sid] || {};
    var ack = rec.__ack || {};
    return ack[ackKey(item.stage, item.libId)] || null;
  }

  function setAck(item, on) {
    var rec = D[item.sid] || (D[item.sid] = {});
    var ack = rec.__ack || (rec.__ack = {});
    var k = ackKey(item.stage, item.libId);
    if (on) ack[k] = { at: nowStr(), by: ME || "实验员" };
    else delete ack[k];
  }

  /* 徽标只数「还没处理」的：标记过的不该继续在头上挂红点 */
  /* 徽标数的是「有多少个文库待处理」，跟预警页顶上那个数字一致。
     按阶段条数算会翻好几倍，看着吓人，也对不上页面。 */
  function alertCount() {
    try {
      var n = 0;
      alertGroups().forEach(function (g) {
        g.rows.forEach(function (r) { n += r.openN || 0; });
      });
      return n;
    } catch (e) { return 0; }
  }

  /* tab 上的红点数字跟着数据变 */
  function refreshAlertBadge() {
    var n = alertCount();
    var btn = $("bAlert");
    if (!btn) return;
    var old = btn.querySelector(".abadge");
    if (old) old.remove();
    btn.classList.toggle("has-alert", n > 0);
    if (n > 0) {
      var b = document.createElement("b");
      b.className = "abadge";
      b.textContent = n > 99 ? "99+" : String(n);
      btn.appendChild(b);
    }
  }

  /* 按订单 → 文库分组：一个文库一行，阶段做成标签。
     原来每个阶段一条，同一个文库的四个阶段被拆成四条互不相干的行，
     一屏几十条看不出谁跟谁是一家。收成一行之后，
     一行 = 一个文库的完整处境，订单是它的容器。 */
  function alertGroups() {
    var map = {}, out = [];
    alertList().forEach(function (a) {
      var g = map[a.oid];
      if (!g) {
        g = map[a.oid] = { oid: a.oid, no: a.no, org: a.org, rows: [], rowMap: {} };
        out.push(g);
      }
      if (!g.org && a.org) g.org = a.org;
      var rk = a.label + "|" + (a.libId || "");
      var row = g.rowMap[rk];
      if (!row) {
        row = g.rowMap[rk] = {
          key: rk, label: a.label, sample: a.sample,
          sid: a.sid, libId: a.libId, stages: []
        };
        g.rows.push(row);
      }
      row.stages.push(a);
    });

    var rank = { "超期": 0, "重度": 1, "轻度": 2 };
    out.forEach(function (g) {
      g.rows.forEach(function (r) {
        r.worst = r.stages.reduce(function (m, s) {
          return rank[s.level] < rank[m] ? s.level : m;
        }, "轻度");
        r.openStages = r.stages.filter(function (s) { return !s.done; });
        r.openN = r.openStages.length;
      });
      g.rows.sort(function (a, b) {
        var d = rank[a.worst] - rank[b.worst];
        return d ? d : (b.openN - a.openN);
      });
      g.worst = g.rows.reduce(function (m, r) {
        return rank[r.worst] < rank[m] ? r.worst : m;
      }, "轻度");
      g.openN = g.rows.reduce(function (n, r) { return n + r.openN; }, 0);
    });
    out.sort(function (a, b) {
      var d = rank[a.worst] - rank[b.worst];
      return d ? d : String(a.no || "").localeCompare(String(b.no || ""));
    });
    return out;
  }

  /* 汇总条上的数字看着像筛选，那就得真能筛。
     点一下只看这一档，再点取消。 */
  var ALERT_LV = "";
  /* 哪些订单是展开的。默认全收起：一屏先看完有哪些单、各多少条，
     要动手了再展开那一个。 */
  var ALERT_OPEN = {};
  /* 预警分四个阶段看：一屏全铺开四十多条，没人一条条读。 */
  var ALERT_TAB = "all";

  /* 当前 tab 是否命中这个阶段标签 */
  function matchTab(s) {
    if (ALERT_TAB === "all") return true;
    var rule = ALERT_RULES.filter(function (r) { return r.key === ALERT_TAB; })[0];
    return !!rule && s.stage === rule.name;
  }

  function renderAlerts() {
    var groups = alertGroups();
    var openGroups = groups.filter(function (g) {
      return g.rows.some(function (r) { return r.openN > 0; });
    });
    var doneGroups = groups.filter(function (g) {
      return !g.rows.some(function (r) { return r.openN > 0; });
    });

    var total = 0, cnt = { "超期": 0, "重度": 0, "轻度": 0 };
    openGroups.forEach(function (g) {
      g.rows.forEach(function (r) {
        r.openStages.forEach(function (s) { total++; cnt[s.level]++; });
      });
    });

    var shown = ALERT_LV ? cnt[ALERT_LV] : total;
    var h = '<div class="pg-in"><div class="pg-h"><h2>预警</h2>' +
      '<span class="num">' + shown + (ALERT_LV ? " 项" + ALERT_LV : " 项待处理") +
      "</span></div>";

    if (!openGroups.length) {
      h += '<div class="al-empty">目前没有到期的项目。' +
        '<em>四个阶段都从成功上机那天起算：回收扩增 3 天、建库 7 天、送测 7 天、下机 17 天开始提醒。</em></div>';
    } else {
      h += '<div class="al-tabs">' + [["all", "全部", total]]
        .concat(ALERT_RULES.map(function (r) {
          var n = 0;
          openGroups.forEach(function (g) {
            g.rows.forEach(function (row) {
              row.stages.forEach(function (s) {
                if (!s.done && s.stage === r.name) n++;
              });
            });
          });
          return [r.key, r.name, n];
        }))
        .map(function (t) {
          return '<button class="al-tab' + (ALERT_TAB === t[0] ? " on" : "") +
            '" type="button" data-al-tab="' + t[0] + '">' + esc(t[1]) +
            '<b>' + t[2] + "</b></button>";
        }).join("") + "</div>";

      h += '<div class="al-sum">' +
        '<button class="al-s over' + (ALERT_LV === "超期" ? " on" : "") +
        '" type="button" data-al-lv="超期">超期 ' + cnt["超期"] + "</button>" +
        '<button class="al-s heavy' + (ALERT_LV === "重度" ? " on" : "") +
        '" type="button" data-al-lv="重度">重度 ' + cnt["重度"] + "</button>" +
        '<button class="al-s light' + (ALERT_LV === "轻度" ? " on" : "") +
        '" type="button" data-al-lv="轻度">轻度 ' + cnt["轻度"] + "</button>" +
        (ALERT_LV ? '<button class="al-s clear" type="button" data-al-lv="">看全部</button>' : "") +
        '<span class="al-s ord">' + openGroups.filter(function (g) {
          return g.rows.some(function (r) {
            return r.openStages.some(function (s) { return !ALERT_LV || s.level === ALERT_LV; });
          });
        }).length + " 个订单</span>" +
        "</div>";

      openGroups.forEach(function (g, gi) {
        var openRows = g.rows.filter(function (r) { return r.openN > 0; });
        /* 筛某一档时，整单都不匹配的订单就整块不画，
           否则会留下一排「0 个文库待处理」的空壳 */
        if (ALERT_LV && !openRows.some(function (r) {
          return r.stages.some(function (s) {
            return !s.done && s.level === ALERT_LV && matchTab(s);
          });
        })) return;
        if (!openRows.some(function (r) {
          return r.stages.some(function (s) { return !s.done && matchTab(s); });
        })) return;
        var live = openRows.filter(function (r) {
          return !ALERT_LV || r.stages.some(function (s) { return !s.done && s.level === ALERT_LV; });
        });
        var open = !!ALERT_OPEN[g.oid];
        h += '<section class="al-grp' + (open ? " open" : "") + '">' +
          '<header class="al-grp-h" data-al-fold="' + esc(g.oid) + '" tabindex="0" role="button" ' +
          'aria-expanded="' + (open ? "true" : "false") + '">' +
          '<span class="al-caret">' + (open ? "▾" : "▸") + "</span>" +
          '<b>' + esc(g.no || "未编号订单") + "</b>" +
          (g.org ? '<span class="al-grp-org">' + esc(g.org) + "</span>" : "") +
          '<em>' + live.length + " 个文库待处理</em>" +
          '<span class="al-grp-lv">' +
          ["超期", "重度", "轻度"].map(function (lv) {
            var n = 0;
            live.forEach(function (r) {
              r.stages.forEach(function (s) { if (!s.done && s.level === lv) n++; });
            });
            return n ? '<i class="lv-' + lv + '">' + lv + " " + n + "</i>" : "";
          }).join("") + "</span>" +
          '<button class="al-btn go" type="button" data-al-gorder="' + gi + '">进订单</button>' +
          "</header>" +
          '<div class="al-fold"' + (open ? "" : " hidden") + ">";
        openRows.forEach(function (r, ri) {
          /* 这一行若在当前筛档下没有任何匹配阶段，整行不画，
             否则会出现「有行没标签」的空壳 */
          if (ALERT_LV && !r.stages.some(function (s) {
            return !s.done && s.level === ALERT_LV && matchTab(s);
          })) return;
          if (!r.stages.some(function (s) { return !s.done && matchTab(s); })) return;
          h += '<div class="al-row lv-' + r.worst + '">' +
            '<div class="al-row-h"><b>' + esc(r.label) + "</b>" +
            (r.sample && r.sample !== r.label ? '<span>' + esc(r.sample) + "</span>" : "") +
            "</div>" +
            '<div class="al-chips">';
          r.stages.forEach(function (s, si) {
            if (s.done) return;
            /* 选了某一档就只留那一档，别的暂时不显示，方便专心处理 */
            if (ALERT_LV && s.level !== ALERT_LV) return;
            if (!matchTab(s)) return;
            h += '<button class="al-chip lv-' + s.level + '" type="button" ' +
              'data-al-c="' + gi + "," + ri + "," + si + '">' +
              '<u>' + esc(s.level) + "</u>" + esc(s.stage) +
              ' <i>' + s.days + "天</i></button>";
          });
          h += "</div>" +
            '<div class="al-acts">' +
            '<button class="al-btn ack" type="button" data-al-rowack="' + gi + "," + ri + '">标记已处理</button>' +
            "</div></div>";
        });
        h += "</div></section>";
      });
    }

    /* 已处理收在下面 */
    var doneAll = [];
    groups.forEach(function (g) {
      g.rows.forEach(function (r) {
        if (r.openN === 0) doneAll.push({ g: g, r: r });
      });
    });
    if (doneAll.length) {
      h += '<div class="al-done"><h4>已处理 ' + doneAll.length + ' 个文库' +
        '<button class="al-toggle" type="button" id="alTg">展开</button></h4>' +
        '<div class="al-donelist" id="alDoneList" hidden>';
      doneAll.forEach(function (x, i) {
        var at = x.r.stages.map(function (s) { return (s.ack && s.ack.at) || ""; })
          .filter(Boolean).sort().pop() || "";
        h += '<div class="al-row done">' +
          '<div class="al-row-h"><b>' + esc(x.r.label) + "</b>" +
          '<span>' + esc(x.g.org || "") + "</span></div>" +
          '<div class="al-chips"><span class="al-chip done">' +
          esc(x.r.stages.map(function (s) { return s.stage; }).join("、")) +
          (at ? " · " + esc(at) : "") + "</span></div>" +
          '<div class="al-acts">' +
          '<button class="al-btn undo" type="button" data-al-rowundo="' + i + '">撤销</button>' +
          "</div></div>";
      });
      h += "</div></div>";
    }
    h += "</div>";

    $("pager").innerHTML = '<div class="pg on">' + h + "</div>";

    /* 点阶段标签：直接落到那个阶段 */
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-al-c]"), function (b) {
      b.onclick = function () {
        var p = b.dataset.alC.split(",").map(Number);
        var g = openGroups[p[0]];
        if (!g) return;
        var row = g.rows.filter(function (r) { return r.openN > 0; })[p[1]];
        if (!row) return;
        jumpToAlert(row.openStages[p[2]]);
      };
    });
    /* 进订单：只切订单，停在订单信息页 */
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-al-gorder]"), function (b) {
      b.onclick = function () {
        var g = openGroups[+b.dataset.alGorder];
        if (!g) return;
        var row = g.rows.filter(function (r) { return r.openN > 0; })[0];
        if (row) jumpToAlert(row.openStages[0]);
      };
    });
    /* 整行标记已处理 */
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-al-rowack]"), function (b) {
      b.onclick = function () {
        var p = b.dataset.alRowack.split(",").map(Number);
        var g = openGroups[p[0]];
        if (!g) return;
        var row = g.rows.filter(function (r) { return r.openN > 0; })[p[1]];
        if (!row) return;
        row.openStages.forEach(function (s) { setAck(s, true); });
        save();
        render();
        toast("已标记：" + row.label + " 的 " + row.openStages.length + " 个阶段");
      };
    });
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-al-rowundo]"), function (b) {
      b.onclick = function () {
        var x = doneAll[+b.dataset.alRowundo];
        if (!x) return;
        x.r.stages.forEach(function (s) { setAck(s, false); });
        save();
        render();
        toast("已撤销：" + x.r.label);
      };
    });
    /* 阶段 tab：换 tab 时级别筛选保留，两个条件一起收窄 */
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-al-tab]"), function (b) {
      b.onclick = function () {
        ALERT_TAB = b.dataset.alTab;
        render();
        var pg = $("pager"); if (pg) pg.scrollTop = 0;
      };
    });
    /* 组头折叠：点标题展开/收起这一单的文库 */
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-al-fold]"), function (hd) {
      var toggle = function () {
        var oid = hd.dataset.alFold;
        ALERT_OPEN[oid] = !ALERT_OPEN[oid];
        render();
        var again = $("pager").querySelector('[data-al-fold="' + oid + '"]');
        if (again) again.scrollIntoView({ block: "nearest" });
      };
      hd.onclick = function (e) {
        /* 点「进订单」是进单，不是折叠 */
        if (e.target.closest("[data-al-gorder]")) return;
        toggle();
      };
      hd.onkeydown = function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
      };
    });
    /* 汇总条那一排：点哪一档就只留哪一档，再点一次取消 */
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-al-lv]"), function (b) {
      b.onclick = function () {
        var v = b.dataset.alLv;
        ALERT_LV = (v && ALERT_LV !== v) ? v : "";
        render();
        var pg = $("pager"); if (pg) pg.scrollTop = 0;
      };
    });
    var tg = $("alTg");
    if (tg) tg.onclick = function () {
      var box = $("alDoneList");
      if (!box) return;
      box.hidden = !box.hidden;
      tg.textContent = box.hidden ? "展开" : "收起";
    };
    /* 左栏高亮要跟着面板走：这个面板只画内容，不画左栏，
       不补这一次重绘，切到预警后「订单列表」还亮着。 */
    renderRailOnly();
  }

  /* 从预警跳到对应位置：订单、样本、文库、阶段四样都要对上，
     否则跳过去是别人的单，等于没联通。 */
  function jumpToAlert(a) {
    var sm = SAMPLES.filter(function (x) { return x.id === a.sid; })[0];
    if (!sm) { toast("这条对应的样本已经不在了"); return; }
    OID = sm.oid;
    CUR = sm.id;
    if (a.libId) LIBSEL[sm.id] = a.libId;
    PANEL = "lab";
    VIEW = "fill";
    var sk = a.stage === "回收扩增" ? "lib"
      : a.stage === "建库" ? "lib"
        : a.stage === "送测" ? "seq" : "seq";
    var si = S.map(function (x) { return x.k; }).indexOf(sk);
    if (si >= 0) pi = firstPageOf(si);
    fillRoles();
    render();
    var pg = $("pager"); if (pg) pg.scrollTop = 0;
    toast("已定位到 " + (a.no || "") + " · " + (a.label || "") + " · " + a.stage);
  }

  /* 某阶段在分页里的第一页 */
  function firstPageOf(si) {
    for (var i = 0; i < pages.length; i++) { if (pages[i].si === si) return i; }
    return 0;
  }
/* ===== 样本总表 =====
     跨订单看全部样本：一行一个样本（或一个文库），横向铺开各阶段关键字段。
     OA 里一次只能看一个样本，缺一个能横向扫的地方，所以单独做这张表。
     只读，不改数据；要看细节点行跳过去。 */
  var ALL_MODE = "sample";   /* sample 按样本 / lib 按文库 */

  function allRows() {
    var out = [];
    SAMPLES.forEach(function (sm) {
      if (ALL_MODE==='lib' ? sm.loadExcluded : sm.sourceSampleId) return;
      var batch = ORD[sm.oid] || {}, od = batch.order || {}, libs = sm.loadExcluded ? [] : librariesOf(sm.id);
      if (ALL_MODE==='lib' && (!libs.length || waitingForPlan(sm.oid))) return;
      var name = ALL_MODE==='lib' ? rowName(sm,'load') : sm.name;
      var oNo = (ORDERS.filter(function (o) { return o.id === sm.oid; })[0] || {}).no || "";
      var d = D[sm.id] || {};
      // Read each sample's own batch, not accessors bound to the last open order.
      var recv = sm.sourceSampleId ? {} : Object.assign({}, d.recv, batch.recv);
      var dis = sm.sourceSampleId ? {} : Object.assign({}, d.dissoc, batch.dissoc);
      var ld = sm.loadExcluded ? {} : Object.assign({}, d.load, batch.load);
      var base = {
        sid: sm.id, oid: sm.oid, no: oNo,
        org: String(od.custorg || "").trim(),
        sample: name || sm.no || "未命名样本",
        type: sm.type || od.stype || "",
        species: sm.species || od.species || "",
        site: od.site || "",
        send: od.senddate || sm.at || "",
        recvOk: recv.ok || "",
        recvImg: recv.recvimg__t ? "已传" : "",
        store: [recv.store, recv.store__b, recv.store__c].filter(Boolean).join(" "),
        disDate: sm.sourceSampleId ? '' : operationDay(sm.oid,sm.id,'dissoc'),
        wt: dis.wt || "", size: dis.size || "",
        fconc: dis.fconc ?? "", fviab: dis.fviab || "",
        grade: sm.sourceSampleId ? '' : shownGrade(sm),
        /* 上机这几列已经独立成段，从 load 取 */
        ldate: operationDay(sm.oid,sm.id,'load') || ld.opdate || ld.ldate || "",
        chip: ld.chip || "",
        plan: ld.plan || "",
        qc2: ld.qc2 || "", emul: ld.emul ?? "",
        seqno: libs.map(function (l) { return l.no; }).join('、') || ld.seqno || "",
        cntImg: dis.countimg__t ? "已传" : "",
        micImg: dis.microimg__t ? "已传" : ""
      };
      if (ALL_MODE === "lib" && libs.length) {
        libs.forEach(function (l) {
          var ld = (LD[l.id] || {});
          var lb = ld.lib || {}, lsq = libraryView(l,'seq');
          out.push(Object.assign({}, base, {
            label: l.no, libId: l.id, seqno:l.no,
            ampcyc: lb.ampcyc || "", cdna: lb.cdna || "",
            libcyc: lb.libcyc || "", libc: lb.libc || "",
            idxkind: lb.idxkind || "", idx: lb.idx || "",
            seqco: lsq.seqco || "", plat: lsq.plat || "",
            offdate: lsq.offdate || "", outsize: lsq.outG ?? lsq.outsize ?? "", outsizeM: lsq.outM ?? lsq.outsizeM ?? ""
          }));
        });
      } else {
        var linked = libs.length === 1 ? LD[libs[0].id] : null;
        var lb = sm.loadExcluded ? {} : linked?.lib || d.lib || {};
        var lsq = sm.loadExcluded ? {} : libs.length === 1 ? libraryView(libs[0],'seq') : d.seq || {};
        out.push(Object.assign({}, base, {
          label: name || "未命名样本", libId: "",
          ampcyc: lb.ampcyc || "", cdna: lb.cdna || "",
          libcyc: lb.libcyc || "", libc: lb.libc || "",
          idxkind: lb.idxkind || "", idx: lb.idx || "",
          seqco: lsq.seqco || "", plat: lsq.plat || "",
          offdate: lsq.offdate || "", outsize: lsq.outG ?? lsq.outsize ?? "", outsizeM: lsq.outM ?? lsq.outsizeM ?? ""
        }));
      }
    });
    return out;
  }

  /* 列定义：给表格和导出共用，避免两处口径漂移 */
  var ALL_COLS = [
    /* 只钉第一列：钉第三列会把前两列盖掉，横向拖动时反而看不到订单号 */
    { k: "no", t: "订单号", w: 116, pin: true },
    { k: "org", t: "单位", w: 128 },
    { k: "label", t: "样本 / 文库", w: 120 },
    { k: "sample", t: "样本名", w: 104 },
    { k: "type", t: "类型", w: 82 },
    { k: "species", t: "物种", w: 60 },
    { k: "site", t: "部位", w: 72 },
    { k: "send", t: "送样", w: 92 },
    { k: "recvOk", t: "收样", w: 68 },
    { k: "store", t: "存储位置", w: 116 },
    { k: "disDate", t: "解离日期", w: 92 },
    { k: "wt", t: "重量", w: 60 },
    { k: "fconc", t: "活细胞浓度", w: 106 },
    { k: "fviab", t: "活率", w: 62 },
    { k: "grade", t: "等级", w: 56 },
    { k: "ldate", t: "上机日期", w: 92 },
    { k: "chip", t: "芯片", w: 78 },
    { k: "plan", t: "方案", w: 56 },
    { k: "qc2", t: "上机结果", w: 82 },
    { k: "emul", t: "乳化次数", w: 82 },
    { k: "seqno", t: "文库编号", w: 108 },
    { k: "ampcyc", t: "扩增循环", w: 78 },
    { k: "cdna", t: "cDNA浓度", w: 88 },
    { k: "libcyc", t: "建库循环", w: 78 },
    { k: "libc", t: "文库浓度", w: 88 },
    { k: "idxkind", t: "index种类", w: 92 },
    { k: "idx", t: "index编号", w: 96 },
    { k: "seqco", t: "送测公司", w: 88 },
    { k: "plat", t: "测序平台", w: 174 },
    { k: "offdate", t: "下机日期", w: 92 },
    { k: "outsize", t: "产出(G)", w: 78 },
    { k: "outsizeM", t: "产出(M)", w: 78 }
  ];

  var ALL_FILTER = { q: "", oid: "" };

  function renderAllSamples() {
    var rows = allRows();
    var q = ALL_FILTER.q.trim().toLowerCase();
    var oid = ALL_FILTER.oid;

    var shown = rows.filter(function (r) {
      if (oid && r.oid !== oid) return false;
      if (!q) return true;
      return [r.no, r.org, r.label, r.sample, r.seqno, r.idx, r.type].some(function (v) {
        return String(v || "").toLowerCase().indexOf(q) >= 0;
      });
    });

    var h = '<div class="pg-in"><div class="pg-h"><h2>样本总表</h2>' +
      '<span class="num">' + shown.length + " / " + rows.length + " 行</span></div>";

    /* 工具条：搜索、订单筛选、按样本/文库切换、导出 */
    h += '<div class="all-bar">' +
      '<input class="all-q" id="allQ" type="text" placeholder="搜样本、编号、单位" value="' +
      esc(ALL_FILTER.q) + '" autocomplete="off">' +
      '<select class="all-sel" id="allOid"><option value="">全部订单</option>';
    ORDERS.forEach(function (o) {
      var od = (ORD[o.id] || {}).order || {};
      h += '<option value="' + esc(o.id) + '"' + (oid === o.id ? " selected" : "") + ">" +
        esc(o.no || "") + (od.custorg ? " · " + esc(od.custorg) : "") + "</option>";
    });
    h += '</select>' +
      '<div class="all-mode">' +
      '<button type="button" data-all-mode="sample" class="' + (ALL_MODE === "sample" ? "on" : "") + '">按样本</button>' +
      '<button type="button" data-all-mode="lib" class="' + (ALL_MODE === "lib" ? "on" : "") + '">按文库</button>' +
      "</div>" +
      '<button class="btn mini" id="allCsv" type="button">导出 CSV</button>' +
      "</div>";

    if (!shown.length) {
      h += '<div class="al-empty">没有符合条件的样本。<em>换个关键词，或者换订单再看。</em></div>';
    } else {
      h += '<div class="all-wrap"><table class="all-tbl"><thead><tr>';
      ALL_COLS.forEach(function (c) {
        h += '<th' + (c.pin ? ' class="all-pin"' : "") + ' style="min-width:' + c.w + 'px">' +
          esc(c.t) + "</th>";
      });
      h += "</tr></thead><tbody>";
      shown.forEach(function (r, i) {
        h += '<tr data-all-i="' + i + '">';
        ALL_COLS.forEach(function (c) {
          var v = c.k==='fconc' ? concentration(r[c.k]) : r[c.k];
          h += "<td" + (c.pin ? ' class="all-pin"' : "") + ">" +
            (String(v || "").trim() ? esc(v) : '<span class="all-none">—</span>') + "</td>";
        });
        h += "</tr>";
      });
      h += "</tbody></table></div>";
      h += '<p class="all-note">一行一条，横向拖动看全部字段。点一行跳到那个样本继续处理。</p>';
    }
    h += "</div>";

    $("pager").innerHTML = '<div class="pg on">' + h + "</div>";

    var qi = $("allQ");
    if (qi) {
      qi.oninput = function () {
        ALL_FILTER.q = qi.value;
        render();
        /* 重绘后焦点会丢，补回来并把光标放到末尾 */
        var n2 = $("allQ");
        if (n2) { n2.focus(); n2.setSelectionRange(n2.value.length, n2.value.length); }
      };
    }
    var os = $("allOid");
    if (os) os.onchange = function () { ALL_FILTER.oid = os.value; render(); };
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-all-mode]"), function (b) {
      b.onclick = function () { ALL_MODE = b.dataset.allMode; render(); };
    });
    var cb = $("allCsv");
    if (cb) cb.onclick = function () { exportAllCsv(shown); };
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-all-i]"), function (tr) {
      tr.onclick = function () {
        var r = shown[+tr.dataset.allI];
        if (!r) return;
        if (r.libId) LIBSEL[r.sid] = r.libId;
        OID = r.oid; CUR = r.sid; PANEL = "lab"; VIEW = "fill";
        var si = S.map(function (x) { return x.k; }).indexOf(ALL_MODE==='lib' ? 'load' : 'dissoc');
        if (si >= 0) pi = firstPageOf(si);
        fillRoles(); render();
        toast("已打开 " + (r.no || "") + " · " + r.label);
      };
    });
  }

  function exportAllCsv(rows) {
    var head = ALL_COLS.map(function (c) { return c.t; });
    var body = rows.map(function (r) {
      return ALL_COLS.map(function (c) { return r[c.k] === undefined ? "" : r[c.k]; });
    });
    var all = [head].concat(body);
    var text = "\ufeff" + all.map(function (line) {
      return line.map(function (x) {
        return '"' + String(x === undefined || x === null ? "" : x)
          .replace(/"/g, '""').replace(/\r?\n/g, " ") + '"';
      }).join(",");
    }).join("\r\n");
    dl(text, "样本总表.csv", "text/csv");
  }
  function renderFin() {
    var pager = $("pager"), keys = stageKeys();
    var pend = [], done = [];
    SAMPLES.forEach(function (sm, i) { (sm.contract ? done : pend).push({ sm: sm, i: i }); });
    var h = '<div class="pg-in"><div class="pg-h"><h2>待匹配池</h2>' +
      '<span class="num">' + SAMPLES.length + " 个样本</span></div>" +
      '<div class="pbar2"><span><b>' + pend.length + "</b>待匹配</span><span><b>" +
      done.length + "</b>已匹配</span></div>";
    if (!SAMPLES.length) h += '<p class="empt">还没有样本。</p>';
    else {
      if (pend.length) {
        h += '<p class="sec">等合同</p><div class="fcards">' +
          pend.map(function (o) { return finCard(o.sm, o.i, keys); }).join("") + "</div>";
      }
      if (done.length) {
        h += '<p class="sec">已挂合同</p><div class="fcards done">' +
          done.map(function (o) {
            var sm = o.sm, nowK = sampleStageNow(sm);
            return '<div class="fcard ok"><div class="fhead"><span class="fname">' +
              esc(sm.name || "未命名样本") + '</span><span class="ct">' + esc(sm.contract) + "</span>" +
              '<button class="mini-btn mch2 undo" type="button" data-sid="' + esc(sm.id) + '">改</button></div>' +
              '<div class="fmeta">' + esc(sampleCust(sm) || "未填客户") + "　·　" +
              esc(nowK ? stageName(nowK) : "已完成") + "</div></div>";
          }).join("") + "</div>";
      }
    }
    h += "</div>";
    pager.innerHTML = '<div class="pg on"></div>';
    pager.firstChild.innerHTML = h;
    Array.prototype.forEach.call(pager.querySelectorAll(".csel"), function (sel) {
      sel.onchange = function () {
        var sm = SAMPLES.filter(function (x) { return x.id === sel.dataset.sid; })[0]; if (!sm) return;
        var note = pager.querySelector('.fnote[data-sid="' + sel.dataset.sid + '"]');
        if (!note) return;
        var c = custOfContract(sel.value), sc = sampleCust(sm);
        if (sel.value && c && sc && c !== sc) note.textContent = "该合同属 " + c + "，本样本客户是 " + sc;
        else if (sel.value && !sc) note.textContent = "本样本还没填客户编号";
        else note.textContent = "";
      };
    });
    Array.prototype.forEach.call(pager.querySelectorAll(".mch2"), function (b) {
      b.onclick = function () {
        var sm = SAMPLES.filter(function (x) { return x.id === b.dataset.sid; })[0]; if (!sm) return;
        if (b.classList.contains("undo")) { sm.contract = ""; save(); render(); toast("已取消匹配"); return; }
        var sel = pager.querySelector('.csel[data-sid="' + b.dataset.sid + '"]');
        var v = sel ? sel.value : "";
        if (!v) { if (sel) sel.focus(); toast("先选一个合同编号"); return; }
        sm.contract = v; sm.contractCust = custOfContract(v); sm.matchedAt = nowStr();
        save(); render(); toast("已挂上 " + v);
      };
    });
    renderSteps(); updBar();
  }

  /* ===== 销售 / 客户：只读进度 ===== */
  function renderSales(isCust) {
    var pager = $("pager"), keys = stageKeys(), originals=SAMPLES.filter(sm=>!sm.sourceSampleId);
    var h = '<div class="pg-in"><div class="pg-h"><h2>' + (isCust ? "我的样本进度" : "客户样本进度") +
      '</h2><span class="num">' + originals.length + " 个样本</span></div>" +
      '<p class="ro-note">只读</p>';
    if (!originals.length) h += '<p class="empt">还没有样本。</p>';
    else {
      h += '<div class="cards">';
      originals.forEach(function (sm) {
        var nowK = sampleStageNow(sm);
        var pos = nowK ? keys.indexOf(nowK) : keys.length;
        h += '<div class="pcard"><div class="ptop"><span class="pnm">' + esc(sm.name || "未命名样本") + "</span>" +
          '<span class="tag">' + esc(nowK ? stageName(nowK) : "已完成") + "</span>" +
          (isCust ? "" : '<span class="pmeta">' + esc(sampleCust(sm) || "—") + (sm.contract ? " · " + esc(sm.contract) : "") + "</span>") +
          '</div><div class="dots">' +
          keys.map(function (k, ki) {
            var done = ki < pos || (!sm.loadExcluded && stageComplete(sm,k));
            return "<span" + (done ? ' class="done"' : "") + "><i></i>" + esc(stageName(k)) + "</span>";
          }).join("") + "</div>" +
          '<div class="pln">最近更新 <b>' + esc(sampleLast(sm) || sm.at || "—") + "</b></div></div>";
      });
      h += "</div>";
    }
    h += "</div>";
    pager.innerHTML = '<div class="pg on"></div>';
    pager.firstChild.innerHTML = h;
    renderSteps(); updBar();
  }

  /* ===== 样本列表 ===== */
  function backToList() {
    VIEW = 'list'; save(); render();
    refreshReviewView();
    var scroller = document.querySelector('#pager .order-list');
    if (scroller && LIST_RETURN) {
      scroller.scrollTop = LIST_RETURN.top;
      focusOrderRow(LIST_RETURN.id);
    }
    LIST_RETURN = null;
  }

  function focusOrderRow(id) {
    var row = Array.from(document.querySelectorAll('.ocord-row')).find(function (r) { return r.dataset.open === id; });
    if (!row) return;
    row.querySelector('.oc-open').focus({preventScroll:true});
    row.scrollIntoView({block:'nearest',inline:'nearest'});
  }

  function orderRows(oid) {
    return SAMPLES.filter(function (x) { return x.oid === oid; });
  }
  function samplesOf(oid) { return orderRows(oid).filter(sm=>!sm.sourceSampleId); }
  function sourceSample(sm) {
    return sm?.sourceSampleId ? SAMPLES.find(x=>x.oid===sm.oid && x.id===sm.sourceSampleId && !x.sourceSampleId) : sm;
  }
  function runStage(sk) { return sk==='load' || sk==='lib' || sk==='seq' || sk==='add'; }
  function rowName(sm,sk) { return (runStage(sk) && sm?.runName) || sm?.name || ''; }
  function sampleLists(oid) { return lastRemote?.sampleLists?.[oid] || {}; }
  function stageSamples(oid,sk) {
    var list=sampleLists(oid);
    if(sk==='order' && list.ordered)return list.ordered.filter(sm=>!sm.sourceSampleId);
    if(sk==='recv' && list.received)return list.received.filter(sm=>!sm.sourceSampleId);
    if(!runStage(sk))return samplesOf(oid);
    if(waitingForPlan(oid))return [];
    // sourceId 是分选来源，sourceSampleId 才是执行行归属。不按名称猜，也不在浏览器拆行。
    var rows=orderRows(oid),groups=new Map();
    rows=rows.filter(sm=>!sm.loadExcluded && !sm.voided && !D[sm.id]?.voided &&
      (!F.previewFlow || sk==='load' || librariesOf(sm.id).length));
    rows.forEach(sm=>{if(!sm.sourceSampleId)groups.set(sm.id,[sm]);});
    rows.forEach(sm=>{if(sm.sourceSampleId)groups.get(sm.sourceSampleId)?.push(sm);});
    return Array.from(groups.values()).flatMap(group=>group.sort((a,b)=>(a.runIndex||1)-(b.runIndex||1)));
  }
  function sampleData(oid,id,sk) {
    return D[id]?.[sk] || sampleLists(oid).removed?.[id]?.data?.[sk] || {};
  }
  function defaultSampleSize(sid,d) {
    if (Object.hasOwn(d,'sizecls')) return; // 主动清空不再带入。
    var rows=stageSamples(OID,'dissoc'),index=rows.findIndex(sm=>sm.id===sid);
    if (index<=0 || reviewLocked(rows[index])) return;
    var previous=sampleData(OID,rows[index-1].id,'dissoc').sizecls;
    if (previous && F.sizeClasses?.some(group=>group.opts.includes(previous))) d.sizecls=previous;
  }
  function isSorting(method) { return method==='流式分选' || method==='磁珠分选'; }
  function sampleBar(stage) {
    var rows=stageSamples(OID,stage),sort=stage==='dissoc',list=sampleLists(OID);
    var locked=(!sort && list.received) || ORDERS.find(o=>o.id===OID)?.arch?.at ||
      LOADPLAN.some(p=>p.orderId===OID && p.samples?.length) || samplesOf(OID).some(s=>s.voided || s.st?.dissoc?.review ||
        ['已提交','待审核'].includes(s.st?.dissoc?.state) || s.st?.load?.state || librariesOf(s.id).some(l=>Object.values(l.st || {}).some(v=>v?.state)));
    return '<div class="sample-bar"><div><strong>'+(sort?'分选后样本':'实收样本')+'</strong><span>'+rows.length+' 份</span></div>'+
      (locked?'':'<button type="button" data-edit-samples="'+stage+'">'+orderIcon('SquarePen')+'编辑名称和数量</button>')+
      '<div class="sample-names">'+rows.map(s=>esc(s.name)).join('、')+'</div></div>';
  }
  async function openSamples(stage,thenConfirm) {
    var oid=OID,order=ORDERS.find(o=>o.id===oid),list=sampleLists(oid),sorting=stage==='dissoc';
    if(!F.previewFlow || !order || !loaded)return;
    var panel=await import('./order-panel.js');
    if(OID!==oid || VIEW!=='fill' || S[pages[pi].si].k!==stage)return;
    panel.openSampleEditor({stage,order,rows:samplesOf(oid),icon:orderIcon,sorted:sorting && !!list.received,
      sources:stageSamples(oid,sorting?'recv':'order'),async save(action,rows){
        clearTimeout(saveTimer);
        if(!await new Promise(resolve=>push(resolve)) || OID!==oid || hasPendingEdits())throw Error('原表单尚未保存，请核对保存状态');
        const result=await fetch('api/state',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},
          body:JSON.stringify({action:'edit_samples',orderId:oid,stage:action,rev,rows}),signal:AbortSignal.timeout(15000)}).then(r=>r.json());
        if(!result.ok || !result.state)throw Error(result.error==='version_conflict'?'订单已更新，请刷新后核对':result.error || '样本未保存，请重试');
        const previous=CUR;
        applySnap(result.state,result.rev);
        const mine=samplesOf(oid),pending=mine.find(s=>!stageComplete(s,'recv'));
        CUR=(stage==='recv' && pending && !mine.some(s=>s.id===previous && !stageComplete(s,'recv'))?pending:mine.find(s=>s.id===previous) || mine[0]).id;
        render();svState('已保存 '+hhmm(),'ok');
        if(thenConfirm && action==='dissoc')confirmStageAll();
      }});
  }
  function orderVal(oid, sk, key) {
    var o = (ORD[oid] || {})[sk] || {};
    return o[key] || "";
  }

  /* ===== 订单状态分类 =====
     一单里每管都要走完五个阶段。判据只看「已提交」这个动作，
     不看有没有填值 —— 填了但没提交，仍然是没做完。
     三档：
       new  还没开始（收样入库都没提交过）→ 客户刚下单，等着实验员接手
       doing 做了一部分
       done 全部走完 */
  var LIST_RETURN = null, LIST_PIN = null;
  var LIST_FILTER = "all";
  var LIST_ORG = "all";        /* all 或某个客户单位 */
  var LIST_CUST = "all";       /* 单位与姓名的组合，不能只凭姓名判断归属 */
  var LIST_SALES = "all";      /* all 或某个销售姓名（限定在当前单位内） */
  var LIST_QUERY = "", linkedOrderNo = '', pendingOrderFocus = '';
  function hasListFilters() {
    return !!(LIST_PIN || LIST_QUERY.trim() || LIST_ORG !== 'all' || LIST_CUST !== 'all' || LIST_SALES !== 'all' || LIST_FILTER !== 'all');
  }
  function clearListFilters() {
    LIST_QUERY = linkedOrderNo = ''; LIST_PIN = null;
    LIST_ORG = LIST_CUST = LIST_SALES = LIST_FILTER = 'all';
  }
  function orderContact(id, key) {
    var record = ORD[id] || {};
    return String((record.order || {})[key] || '').trim() || String((record.data || {})[key] || '').trim();
  }
  function sendDate(id) {
    return orderContact(id,'senddate') || orderContact(id,'visitDate') || String(orderVal(id,'recv','senddate')).trim();
  }
  function linkedRefs(list) {
    return Array.from(new Set(list.filter(sm=>!sm.loadExcluded).flatMap(function (sm) {
      return librariesOf(sm.id).map(function (r) { return String(r.no || '').trim(); });
    }).filter(Boolean)));
  }

  function orderStages() {
    /* 只算需要人填的阶段；「订单信息」全是客户带出的，不算进度 */
    return stageKeys().filter(function (k) { return stageFillable(k); });
  }

  /* 这一管这一阶段到底动过没有：已提交算动过；有任何人工字段有值也算动过。
     光看「已提交」不行 —— 历史数据里大家填了内容但没点提交，
     那样整屏都会算成新单，分类就没意义了。

     两个坑都在这一处，一起堵上：

     ① 整批字段（lv:"o"，如运输方式、操作人）存在订单上，不在样本上。
        以前这里用 sdOfSample() 取，而它读的是「当前打开的那一单」——
        列表页进来时那一单是第一单，于是每一单的运输方式、操作人都
        读成了第一单填过的值，全被判成「做过了」。表现就是：
        刚从内勤推进来的新单，一进列表就显示「待上机」。
        现在按这一管自己的 sm.oid 去读它那张单。

     ② 整批值也可能留在样本级（老数据没迁走）。两处都看，
        谁的先有值算谁的，不至于因为迁移没跑就漏判。 */
  function stageTouched(sm, sk) {
    if (!sm) return false;
    var sid = sm.id;
    if (stageComplete(sm, sk)) return true;
    if (libraryStage(sk, sid)) {
      var keys = sk === 'lib' ? ['amplification', 'library_prep', 'lib'] : [sk];
      return librariesOf(sid).some(function (l) {
        return keys.some(function (key) { return !!(l.st || {})[key]; }) ||
          Object.values((LD[l.id] || {})[sk] || {}).some(function (v) { return String(v ?? '').trim(); });
      });
    }
    var sdef = S.filter(function (x) { return x.k === sk; })[0];
    if (!sdef) return false;
    var mine = ((D[sid] || {})[sk]) || {};
    var batch = ((ORD[sm.oid] || {})[sk]) || {};
    for (var i = 0; i < sdef.pg.length; i++) {
      for (var j = 0; j < sdef.pg[i].f.length; j++) {
        var a = sdef.pg[i].f[j], kind = a[2];
        if (kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" ||
            kind === "idxseq" || kind === "same" || kind === "cust") continue;
        var k = a[0];
        var v = mine[k];
        if (v === undefined || String(v).trim() === "") v = batch[k];
        if (v !== undefined && String(v).trim() !== "") return true;
      }
    }
    return false;
  }

  /* 订单停在五个位置，外加一个终点：
     待收样 → 待解离 → 待上机 → 待扩增建库 → 待测序 → 已完成。
     按「第一个还没走完的阶段」算，一单只落一个格子。

     这份清单是唯一的出处：筛选条、行内状态、弹窗提示都读它。
     以前筛选条自己硬编码了一份，还把「待解离」写成「待组织解离」，
     同一件事两处不同写法，人对不上号。 */
  var ORDER_STEPS = [
    { k: "recv", text: "待收样", tone: "new" },
    { k: "dissoc", text: "待解离", tone: "doing" },
    { k: "load", text: "待上机", tone: "doing" },
    { k: "lib", text: "待扩增建库", tone: "doing" },
    { k: "seq", text: "待测序", tone: "doing" }
  ];
  if (F.previewFlow) ORDER_STEPS.push({ k: 'add', text: '待加测', tone: 'doing' });

  function stepOf(k) {
    for (var i = 0; i < ORDER_STEPS.length; i++) if (ORDER_STEPS[i].k === k) return ORDER_STEPS[i];
    return null;
  }

  function orderStatus(od) {
    var list = samplesOf(od.id);
    var keys = orderStages();
    /* 已归档的单一律落这一档，优先级最高。
       归档是人为收口：计划送 100G 最后只做了 10G、剩下的 90G 不做了，
       流程上永远走不到「已完成」，不归档就永远挂在「待测序」里，
       谁看列表都以为还有活要干。 */
    if (od && od.arch && od.arch.at) {
      return { k: "archived", text: "已归档", cur: "", tone: "arch" };
    }
    if (!list.length) return { k: "recv", text: "待收样", cur: "还没有样本", tone: "new" };

    for (var i = 0; i < ORDER_STEPS.length; i++) {
      var step = ORDER_STEPS[i];
      if (keys.indexOf(step.k) < 0) continue;
      /* 这一步有没有「走过」：已提交，或者表里已经填了内容。
         之前只认「已提交」，可是点过「重新编辑」会把 state 删掉、内容还在，
         保存草稿也只写时间不写状态。结果实验员明明已经填完往下一段走了，
         订单列表却永远停在「待收样」。现在只要填了内容就算过了这一步。 */
      if (step.k==='load' && waitingForPlan(od.id)) {
        return {k:'load',text:PLAN_WAITING,cur:'',tone:'doing wait-plan'};
      }
      var subjects = runStage(step.k) ? stageSamples(od.id,step.k) : list;
      if (step.k==='load' && !subjects.length && list.some(sm=>sm.loadExcluded)) {
        return {k:'load',text:'未安排上机',cur:'',tone:'doing'};
      }
      var left = subjects.filter(function (sm) {
        if (step.k==='dissoc' && sm.st?.dissoc?.state==='待审核') return reviewSampleAvailable(sm);
        // Prefilled preview drafts are not submissions. Additional service is optional.
        if (F.previewFlow) return !stageComplete(sm, step.k) && (step.k !== 'add' || stageTouched(sm, 'add'));
        return !stageComplete(sm, step.k) && !stageTouched(sm, step.k);
      });
      if (left.length) {
        if (step.k === 'dissoc' && (F.previewFlow || left.some(sm=>sm.st?.dissoc?.state==='待审核'))) {
          var missing=left.filter(sm=>!gradeOfSample(sm).g);
          if (left.some(pendingGrade)) return {k:'review',text:'待审核',cur:missing.length?missing.length+' 份待补资料':'',tone:'doing'};
          if (left.some(sm=>sm.st?.dissoc?.state==='待审核' && !savedStage(sm.id,'dissoc','','待审核'))) {
            return {k:step.k,text:'提交待保存',cur:'',tone:'doing'};
          }
          if (missing.length && (left.length<subjects.length || missing.some(sm=>sm.st?.dissoc?.state==='待审核'))) {
            return {k:step.k,text:'待补资料',fillId:missing[0].id,cur:'',tone:'doing'};
          }
          if (left.some(sm=>sm.st?.dissoc?.state==='待审核')) {
            return {k:step.k,text:'待重新确认',cur:'',tone:'doing'};
          }
        }
        return {
          k: step.k, text: step.text, tone: step.tone,
          /* 全部卡在这一步时不写第二行：样本列已经报了「几个样本」，
             同一句话写两遍只会让表格更难扫。只有部分做完才提示进度。 */
          cur: left.length === subjects.length ? "" : (left.length + "/" + subjects.length + " 未提交")
        };
      }
    }
    return { k: "done", text: "已完成", cur: "", tone: "done" };
  }

  function pendingReceipt(sm) {
    return !sm.voided && !sm.deletedAt && !D[sm.id]?.voided && !stageComplete(sm, 'recv');
  }

  // 同步订单可能已带有预填内容；只认收样记录，不用字段是否为空推断新单。
  function freshOrders(rows) {
    var seen = new Set(seenSet());
    var fresh = rows.filter(function (r) {
      var o = r.od;
      if (r.st.k !== 'recv' || seen.has(o.id) || o.archivedAt || o.cancelled || o.voided || o.deletedAt || sampleLists(o.id).received) return false;
      return (!r.list.length || r.list.some(pendingReceipt)) && !r.list.some(function (sm) {
        return stageComplete(sm, 'recv') || sm.st?.recv?.at;
      });
    });
    // 到单顺序与客户填写的送样日期无关，补登的单也能直接打开。
    var byId = new Map(fresh.map(function (r) { return [r.od.id,r]; }));
    return ORDERS.slice().reverse().map(function (o) { return byId.get(o.id); }).filter(Boolean);
  }

  /* 「已看过」记在本地，不写服务端：
     这不是业务状态，只是「这台机器的这个人点开过了」。
     写进服务端会让别人登录也看不到提示，或者反过来谁点一次全员都清掉。 */
  function seenKey() { return 'yz-lightoa2-seen-orders:' + (draftOwner || 'local'); }
  function seenSet() {
    try {
      var a = JSON.parse(localStorage.getItem(seenKey()) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function markSeen(ids) {
    try {
      var cur = seenSet();
      (ids || []).forEach(function (id) { if (cur.indexOf(id) < 0) cur.push(id); });
      /* 只留最近 200 条，免得这个数组无限长 */
      if (cur.length > 200) cur = cur.slice(cur.length - 200);
      localStorage.setItem(seenKey(), JSON.stringify(cur));
    } catch (e) {}
  }

  /* 在同一次列表展示中复用归属和状态。刷新、编辑后重新读取。 */
  function filterData(cached) {
    var rows = cached || ORDERS.slice().reverse().map(function (o) {
      var all = orderRows(o.id), list = all.filter(sm=>!sm.sourceSampleId);
      var og = orderContact(o.id,'custorg') || '未填写单位';
      var nm = orderContact(o.id,'custname') || '未填写姓名';
      var sal = orderContact(o.id,'salesname') || '未填写销售';
      var search = [o.no,o.legacyNo,nm,og,sal,orderContact(o.id,'stype'),orderContact(o.id,'site'),
        orderContact(o.id,'ship'),orderVal(o.id,'recv','ship')].concat(list.map(function(sm){return sm.name;}));
      search.push(...all.map(sm=>sm.runName));
      if (F.previewFlow) search.push(o.id.replace(/^lab-/,''), ...all.map(function(sm){return sm.id.replace(/^entry-/,'');}));
      var history=sampleLists(o.id);
      if(history.ordered)search.push(...history.ordered.concat(history.received || []).map(s=>s.name));
      return {od:o,send:sendDate(o.id),st:orderStatus(o),list:list,all:all,og:og,nm:nm,sal:sal,customer:JSON.stringify([og,nm]),
        query:search.map(function(v){return String(v || '').toLowerCase();})};
    }).sort(function (a,b) { return b.send.localeCompare(a.send); });
    var orgMap = Object.create(null), nameMap = Object.create(null);
    var base = LIST_PIN ? rows.filter(function (r) {return LIST_PIN.has(r.od.id);}) : rows;
    base.forEach(function (r) {
      if (!orgMap[r.og]) orgMap[r.og] = { key: r.og, n: 0 };
      orgMap[r.og].n++;
      var nk = r.customer;
      if (!nameMap[nk]) nameMap[nk] = {key:nk, label:r.nm + (LIST_ORG === 'all' ? ' · ' + r.og : ''), org:r.og,n:0};
      nameMap[nk].n++;
    });
    var orgs = Object.keys(orgMap).map(function (k) { return orgMap[k]; })
      .sort(function (a, b) { return b.n - a.n; });
    var custs = Object.keys(nameMap).map(function (k) { return nameMap[k]; })
      .sort(function (a, b) { return b.n - a.n; });

    if (LIST_ORG !== "all" && !orgMap[LIST_ORG]) LIST_ORG = "all";
    if (LIST_CUST !== "all" && !custs.some(function (c) {
      return c.key === LIST_CUST && (LIST_ORG === "all" || c.org === LIST_ORG);
    })) LIST_CUST = "all";
    /* 销售姓名档只列「当前单位 + 姓名」范围内出现过的销售 */
    var scope = base.filter(function (r) {
      if (LIST_ORG !== "all" && r.og !== LIST_ORG) return false;
      if (LIST_CUST !== "all" && r.customer !== LIST_CUST) return false;
      return true;
    });
    var salesMap = Object.create(null);
    scope.forEach(function (r) {
      if (!salesMap[r.sal]) salesMap[r.sal] = { key: r.sal, n: 0 };
      salesMap[r.sal].n++;
    });
    var sales = Object.keys(salesMap).map(function (k) { return salesMap[k]; })
      .sort(function (a, b) { return b.n - a.n; });
    if (LIST_SALES !== "all" && !salesMap[LIST_SALES]) LIST_SALES = "all";

    var query = LIST_QUERY.trim().toLowerCase();
    var pool = scope.filter(function (r) {
      if (LIST_SALES !== "all" && r.sal !== LIST_SALES) return false;
      if (linkedOrderNo) return r.od.no===linkedOrderNo || r.od.legacyNo===linkedOrderNo;
      if (!query || r.query.some(function (v) {return v.includes(query);})) return true;
      if (!r.refs) r.refs = linkedRefs(r.all).map(function (v) {return v.toLowerCase();});
      return r.refs.some(function (v) {return v.includes(query);});
    });
    var pcnt = { all: pool.length, recv: 0, dissoc: 0, review: 0, load: 0, lib: 0, seq: 0, add: 0, done: 0, archived: 0 };
    pool.forEach(function (r) { if (pcnt[r.st.k] !== undefined) pcnt[r.st.k]++; });
    return { rows: rows, base: base, orgs: orgs, custs: custs, sales: sales, pool: pool, pcnt: pcnt };
  }

  function filterBar(rows, orgs, custs, sales, pcnt) {
    var caret = '<span class="fb-caret">' + orderIcon('ChevronDown') + '</span>';

    var namePool = custs.filter(function (c) {
      return LIST_ORG === "all" || c.org === LIST_ORG;
    });
    function selWrap(id, label, allText, pool, cur, disabled) {
      return '<label class="fb-i"><span class="fb-lab">' + label + "</span>" +
        '<span class="fb-sel' + (disabled ? " is-off" : "") + '">' +
        '<select id="' + id + '"' + (disabled ? " disabled" : "") + ">" +
        '<option value="all"' + (cur === "all" ? " selected" : "") + ">" + allText + "</option>" +
        pool.map(function (o) {
          return '<option value="' + esc(o.key) + '"' +
            (cur === o.key ? " selected" : "") + ">" + esc(o.label || o.key) +
            "（" + o.n + "）</option>";
        }).join("") + "</select>" + caret + "</span></label>";
    }

    var h = '<div class="fb-grp"><span class="fb-gh">归属</span>';
    var orgPool = orgs.map(function (o) {
      return { key: o.key, n: o.n };
    });
    h += selWrap("fOrg", "单位", "全部（" + rows.length + "）", orgPool, LIST_ORG, false);
    h += selWrap("fCust", "客户", "全部（" +
      namePool.reduce(function (a, c) { return a + c.n; }, 0) + "）",
      namePool, LIST_CUST, !namePool.length);
    h += selWrap("fSales", "销售", "全部（" +
      sales.reduce(function (a, c) { return a + c.n; }, 0) + "）",
      sales, LIST_SALES, !sales.length);
    h += "</div>";

    h += '<div class="fb-grp fb-grp-st"><span class="fb-gh">阶段</span><div class="fb-seg">';
    /* 胶囊里只有两样东西：阶段名，和这一档有几单。
       曾经在名字前面加过 ①②③ 标流程顺序，结果反而误读 ——
       两个数字挨在一起，前面那个被当成序号，后面那个真正的数量
       被当成附注。顺序交给从左到右的排列去说就够了。
       数量单独包一层 .fb-cnt，比名字重一档：这一栏是用来数件数的。 */
    var tabs = [{ k: "all", text: "全部", c: pcnt.all }]
      .concat(ORDER_STEPS.map(function (st) {
        return { k: st.k, text: st.text, c: pcnt[st.k] };
      }))
      .concat([{ k: "done", text: "已完成", c: pcnt.done }])
      /* 已归档单列一档，放在最后。它不是流程里的一段，
         而是「这单到此为止」——和「已完成」混在一起数会让人以为都交付了。 */
      .concat([{ k: "archived", text: "已归档", c: pcnt.archived }]);
    if (F.previewFlow || pcnt.review || LIST_FILTER==='review') tabs.splice(3, 0, { k: 'review', text: '待审核', c: pcnt.review });
    tabs.forEach(function (t) {
      /* 数量为 0 的档位压淡：五个阶段通常有几个是空的，
         全都一样黑的时候，眼睛得逐个读数字才知道哪几个要动手。 */
      var zero = !t.c ? " is-0" : "";
      h += '<button class="fb-tag' + (LIST_FILTER === t.k ? " on" : "") + zero +
        '" type="button" aria-pressed="' + (LIST_FILTER === t.k) + '" data-f="' + t.k + '">' +
        '<span class="fb-cn">' + esc(t.text) + "</span>" +
        '<b class="fb-cnt">' + t.c + "</b></button>";
    });
    h += "</div></div>";

    return h;
  }

  function arrivalBar(unseen) {
    if (!unseen.length) return '';
    var latest = unseen.find(function (r) { return r.list.some(pendingReceipt); });
    var undated = unseen.filter(function (r) { return !r.send && !orderVal(r.od.id,'recv','arrive'); }).length;
    return '<div class="newbar" id="newBar"><div class="nb-info"><strong class="nb-t">新到 <b>' + unseen.length + '</b> 单待收样</strong>' +
      (latest ? '<span class="nb-order">' + esc(latest.od.no || '未编号订单') + ' · ' + esc(latest.nm) + '</span>' : '') +
      (undated ? '<span class="nb-sub">其中 ' + undated + ' 张未登记日期</span>' : '') + '</div>' +
      (unseen.length > 1 || !latest ? '<button class="nb-go" type="button" id="nbGo">只看新单</button>' : '') +
      (latest ? '<button class="nb-go nb-receive" type="button" data-receive="' + esc(latest.od.id) + '">去收样</button>' : '') +
      '<button class="nb-x" type="button" id="nbX" title="忽略本次提醒" aria-label="忽略本次提醒">' + orderIcon('X') + '</button></div>';
  }

  function renderList() {
    var fd = filterData(), unseen = freshOrders(fd.rows);
    var ids = unseen.map(function (r) { return r.od.id; });
    var pager = $('pager');
    // 保留搜索框节点，让新单到达时正在输入的拼音、光标和滚动位置不变。
    if (!pager.querySelector('.order-list')) pager.innerHTML = '<div class="pg on order-list"><div class="pg-in">' +
      '<div class="pg-h"><h2>订单</h2><span id="orderCount" aria-live="polite"></span>' +
      '<button class="fb-clear" type="button" data-fclear="1">清除筛选</button><span id="reviewAccount"></span></div>' +
      '<div id="orderArrivals" aria-live="polite" aria-atomic="true"></div>' +
      '<div class="fbar"><label class="fb-search">' + orderIcon('Search') + '<input type="search" class="inp" id="orderQuery" autocomplete="off" ' +
      'aria-label="搜索订单号、关联编号、样本、类型、运输方式、客户、单位或销售" placeholder="单号、样本类型、运输方式、客户"></label>' +
      '<div class="fb-options"></div></div><div id="orderResults"></div></div></div>';
    var pg = pager.firstChild, search = $('orderQuery');
    $('reviewAccount').innerHTML=reviewAccountButton();
    $('reviewAccount').onclick=reviewerLogin;
    if (document.activeElement !== search) search.value = LIST_QUERY;
    var select = pg.querySelector('.fbar select:focus')?.id;
    pg.querySelector('.fb-options').innerHTML = filterBar(fd.base,fd.orgs,fd.custs,fd.sales,fd.pcnt);
    if (select) $(select).focus({preventScroll:true});
    $('orderArrivals').innerHTML = arrivalBar(unseen);
    function updateResults(data) {
      var shown = data.pool.filter(function (r) {return LIST_FILTER === 'all' || r.st.k === LIST_FILTER;});
      var total = shown.reduce(function (n,r) {return n+r.list.length;},0);
      $('orderCount').textContent = (LIST_PIN ? '本次提醒 · ' : '') + shown.length + (hasListFilters() ? ' / ' + data.rows.length : '') + ' 单 · ' + total + ' 个样本';
      pg.querySelector('.fb-clear').hidden = !hasListFilters();
      pg.querySelectorAll('[data-f]').forEach(function (b) {
        var k = b.dataset.f, active = k === LIST_FILTER;
        b.classList.toggle('on',active); b.classList.toggle('is-0',!data.pcnt[k]);
        b.setAttribute('aria-pressed',String(active));
        b.querySelector('.fb-cnt').textContent = data.pcnt[k];
      });
      $('orderResults').innerHTML = orderResults(shown);
    }
    function searchChanged(e) {
      if (e.isComposing || LIST_QUERY === search.value) return;
      linkedOrderNo='';
      LIST_QUERY = search.value;
      updateResults(filterData(fd.rows));
    }
    if (!search.oninput) search.addEventListener('compositionend',function (e) { search.oninput(e); });
    search.oninput = searchChanged;
    pg.onchange = function (e) {
      var sel = e.target;
      if (sel.id === 'fOrg') {LIST_ORG=sel.value; LIST_CUST=LIST_SALES='all';}
      else if (sel.id === 'fCust') {LIST_CUST=sel.value; LIST_SALES='all';}
      else if (sel.id === 'fSales') LIST_SALES=sel.value;
      else return;
      renderList();
    };
    pg.onclick = function (e) {
      var b = e.target.closest('button'), row = e.target.closest('[data-open]');
      if (b?.dataset.receive) {
        markSeen([b.dataset.receive]); enterOrder(b.dataset.receive,'recv'); return;
      }
      if (b?.dataset.fillGrade && row) {
        enterOrder(row.dataset.open,'dissoc',b.dataset.fillGrade);return;
      }
      if (b?.hasAttribute('data-rv-open') && row) {
        var pending=pendingReviewRows().find(r=>r.oid===row.dataset.open);
        if (pending) openReview(pending.sm.id);
        return;
      }
      if (!b && e.target.closest('.oc-acts,.oc-record,.oc-links')) return;
      if (row) return handleOrderClick(row,b);
      if (!b) return;
      if (b.hasAttribute('data-fclear')) {clearListFilters(); renderList(); $('orderQuery').focus();}
      else if (b.dataset.f) {LIST_FILTER=b.dataset.f;updateResults(filterData(fd.rows));}
      else if (b.id === 'nbGo' || b.id === 'nbX') {
        markSeen(ids);
        if (b.id === 'nbGo') {clearListFilters(); LIST_PIN = new Set(ids); LIST_FILTER = 'recv'; renderList(); pg.scrollTop=0;}
        else $('newBar').remove();
      }
    };
    updateResults(fd);
    if (linkedOrderNo && fd.pool.length===1 && document.activeElement===document.body) focusOrderRow(fd.pool[0].od.id);
    renderSteps(); updBar();
  }

  function startCell(order) {
    if (!order.actualStartedAt) return '';
    var label = order.startEvidence?.source === 'receipt' ? '入库' : '开工';
    return '<span><span class="oc-prefix">'+label+' </span>'+esc(order.actualStartedAt)+'</span>';
  }

  function orderResults(shown) {
    var h = '';
    if (!ORDERS.length) {
      h += '<p class="empt">还没有订单。</p>';
    } else if (!shown.length) {
      h += '<p class="empt">' + (LIST_QUERY.trim() ? '当前范围没有匹配「' + esc(LIST_QUERY.trim()) + '」的订单。' : '当前筛选下没有订单。') + '</p>';
    } else {
      /* 一单一行。原来每单把样本一个个摊成标签，十几个订单就滚不完，
         而且真正要看的「哪单、谁的、几个样本、走到哪」反而被淹没。
         密集列表只留列，样本去订单里看。 */
      var embedded = parent !== window, related = embedded || (PANEL === 'lab' && F.previewFlow);
      var numbered = new Set(LIBRARIES.filter(l=>String(l.no || '').trim()).map(l=>l.sid));
      h += '<div class="ocord-wrap"><table class="ocord">' +
        '<thead><tr>' +
        '<th>订单号 / 送样日期</th><th>客户 / 单位</th><th>样本</th><th>状态</th>' +
        '<th>类型 · 物种</th><th>入库日 / 通知</th>' + (related ? '<th>关联记录</th>' : '') + '<th>操作</th></tr></thead><tbody>';
      shown.forEach(function (row) {
        var od = row.od, list = row.list, st = row.st;
        var stype = orderVal(od.id, "order", "stype");
        var species = orderVal(od.id, "order", "species");
        var send = row.send;
        var notice = LOADPLAN.find(function (p) { return p.orderId === od.id; })?.notice;
        var archived = st.k === 'archived';
        var hasArchive = PANEL === 'lab' && !waitingForPlan(od.id) && String(od.no || '').trim() && row.all.some(sm=>!sm.loadExcluded && numbered.has(sm.id));
        var links = embedded && (hasArchive || !F.previewFlow) ? '<button type="button" data-related="gridsheet">云表</button>' +
          '<button type="button" data-related="index-ledger">台账</button>' : '';
        if (hasArchive) links += '<button type="button" data-related="library-archive" aria-haspopup="dialog" aria-label="外送库检档案" title="外送库检档案">库检</button>';
        function tool(key, icon, label) {
          return '<button type="button" data-' + key + '="' + esc(od.id) + '" aria-label="' + label + '" title="' + label + '">' + orderIcon(icon) + '</button>';
        }
        h += '<tr class="ocord-row st-' + (st.tone || st.k) + '" data-open="' + esc(od.id) +
          '" data-status="' + st.k + '">' +
          '<td class="oc-no"><button type="button" class="oc-open">' + esc(od.no || '未编号订单') + '</button>' +
          '<small>' + (send ? '<span class="oc-prefix">送样 </span>' + esc(send) : '未登记送样日期') + '</small></td>' +
          '<td class="oc-cust">' + esc(row.nm) + '<em>' + esc(row.og) + '</em></td>' +
          '<td class="oc-n">' + list.length + '<span class="oc-prefix"> 个样本</span></td>' +
          '<td class="oc-st">' + (st.k==='recv' && list.some(pendingReceipt) && !od.archivedAt && !od.cancelled && !od.voided && !od.deletedAt ?
            '<button type="button" class="ostag new" data-receive="'+esc(od.id)+'" title="去收样">待收样'+orderIcon('ChevronDown')+'</button>' :
            st.fillId ? '<button type="button" class="ostag doing" data-fill-grade="'+esc(st.fillId)+'">待补资料'+orderIcon('ChevronDown')+'</button>' :
            st.k==='review' && list.some(visibleInReview) ?
            '<button type="button" class="ostag doing" data-rv-open title="查看待审核记录">待审核'+orderIcon('ChevronDown')+'</button>' :
            '<span class="ostag ' + (st.tone || st.k) + '">' + esc(st.text) + '</span>') +
            (st.cur && list.length ? '<em class="oc-cur">' + esc(st.cur) + "</em>" : "") + "</td>" +
          '<td class="oc-kind">' + esc([stype, species].filter(Boolean).join(" · ") || "—") + "</td>" +
          '<td class="oc-record">' + startCell(od) +
          (notice && notice.orderNo === od.no && notice.targetId === od.id ?
            (notice.read ? '<small>第 ' + esc(notice.revision) + ' 版通知已读</small>' :
              '<button type="button" data-related="read">计划通知 · 第 ' + esc(notice.revision) + ' 版</button>') : '') + '</td>' +
          (related ? '<td class="oc-links">' + links + '</td>' : '') +
          '<td class="oc-acts">' + tool('oid','SquarePen','编辑') + tool('exp','Download','导出') +
          tool('arch',archived ? 'ArchiveRestore' : 'Archive',archived ? '查看归档' : '归档') + '</td></tr>';
      });
      h += "</tbody></table></div>";
    }
    return h;
  }

  var relatedFrom = null;
  function handleOrderClick(row, b) {
    var id = row.dataset.open;
    var order = ORDERS.find(function (o) { return o.id === id; });
    if (!order) return;
    if (!b || b.classList.contains('oc-open')) {
      markSeen([id]); enterOrder(id); return;
    }
    if (b.dataset.exp) return orderExportPanel(id);
    if (b.dataset.oid) return orderForm(order);
    if (b.dataset.arch) return orderArchivePanel(id);
    var target = b.dataset.related;
    if (target === 'read') return showRecord(order,target);
    if (target === 'library-archive' && PANEL === 'lab') {
      return import('./api/library-archive.js').then(function (panel) {
        if (b.isConnected && PANEL === 'lab') return panel.openArchive({orderNo:order.no});
      }).catch(function () { toast('未能打开外送库检档案，请稍后重试'); });
    }
    if (target !== 'gridsheet' && target !== 'index-ledger') return;
    if (!String(order.no || '').trim()) return toast('订单尚无单号，无法定位关联记录');
    import('./order-panel.js').then(function (panel) {
      if (!b.isConnected) return;
      relatedFrom = id;
      panel.jumpToOrder(target,order.no,linkedRefs(orderRows(id)));
    }).catch(function () { toast('未能打开关联记录，请稍后重试'); });
  }
  function focusLinkedOrder(no) {
    if (!loaded) { pendingOrderFocus=no; return; }
    pendingOrderFocus='';
    if (listBusy() || document.querySelector('dialog[open],#photoBox.on') || conflictBlocked || recoveryBusy) {
      toast('请先处理当前记录，再定位订单');return;
    }
    if (VIEW==='fill' && DIRTY) save();
    relatedFrom=LIST_RETURN=null;
    PANEL='lab';VIEW='list';clearListFilters();
    LIST_QUERY=linkedOrderNo=no;
    $('orderQuery')?.blur();render();
    var matches=ORDERS.filter(o=>o.no===no || o.legacyNo===no);
    if (matches.length===1) focusOrderRow(matches[0].id);
  }
  window.addEventListener('message',function (e) {
    if (parent === window || e.origin !== location.origin || e.source !== parent) return;
    if (e.data?.type==='yunzhun-focus-order') {
      var no=e.data.no;
      if (typeof no==='string' && no.trim() && no.length<=160 && !/[\x00-\x1f]/.test(no)) focusLinkedOrder(no.trim());
      return;
    }
    if (e.data?.type !== 'yunzhun-resume') return;
    loadMe();
    if (relatedFrom) { focusOrderRow(relatedFrom); relatedFrom = null; }
    if (F.previewFlow) pull(true);
    observeCountPreviews();
  });

  /* ===== 订单表单：新建与编辑共用 ===== */
  function newOrder() { orderForm(null); }

  function orderForm(od) {
    var isEdit = !!od;
    var prevOID = OID;
    var id = isEdit ? od.id : ("o" + Date.now().toString(36));
    var no = isEdit ? od.no : ("PO-" + ddstr() + "-" + d2(ORDERS.length + 1));
    var backup = JSON.stringify(ORD[id] || {});
    OID = id;
    ORD[id] = ORD[id] || {};

    /* 编辑时把已有样本列出来，改名字写回原样本；新加的没有 id */
    var rows = isEdit
      ? samplesOf(id).map(function (sm) { return { id: sm.id, name: sm.name || "" }; })
      : [];
    if (!rows.length) rows = [{ id: "", name: "" }];

    function rowsHTML() {
      return rows.map(function (r, i) {
        return '<div class="nrow" data-i="' + i + '">' +
          '<input class="ninp nname" type="text" value="' + esc(r.name) +
          '" placeholder="样本名称" autocomplete="off">' +
          (rows.length > 1 ? '<button class="nrm" type="button" data-rm="' + i +
            '" aria-label="删掉这一行">×</button>' : "") + "</div>";
      }).join("");
    }

    var groups = (F.orderForm || []).map(function (g) {
      return '<section class="ngrp"><h4 class="ngrp-h">' + esc(g.n) + '</h4><div class="ngrp-b">' +
        g.f.map(function (a) { return fieldHTML("order", a); }).join("") + "</div></section>";
    }).join("");

    var h = "<h3>" + (isEdit ? "编辑订单 · " + esc(no) : "新建订单") + "</h3>" +
      groups +
      '<section class="ngrp"><h4 class="ngrp-h">样本</h4>' +
      '<div class="ngrp-b">' +
      /* 先填数量，下面自动出对应数量的框 */
      '<div class="ncount"><label class="nc-lb" for="nCount">样本数量</label>' +
      '<input class="ninp nc-in" id="nCount" type="text" inputmode="numeric" value="' +
      rows.length + '" autocomplete="off">' +
      '<span class="nc-t">填几就出几个框</span></div>' +
      '<div id="nRows">' + rowsHTML() + "</div>" +
      '<button class="nadd" type="button" id="nAdd">＋ 再加一个样本</button></div></section>' +
      '<p class="nmsg" id="nMsg"></p><div class="acts">' +
      '<button class="btn" id="shClose3" type="button">取消</button>' +
      '<button class="btn pri" id="nOk" type="button">' +
      (isEdit ? "保存" : "提交订单") + "</button></div>";

    $("shIn").innerHTML = h;
    $("sheet").classList.add("on");
    bind({ k: "order" }, $("shIn"));
    /* 打开时先按当前选择定一次显隐：没选「测序」就不显示目标测序量 */
    applyWhen($("shIn"), "order");

    /* 把输入框里的当前值读回数组，避免增删之后索引对不上 */
    function pullRows() {
      var box = $("nRows"); if (!box) return;
      Array.prototype.forEach.call(box.querySelectorAll(".nrow"), function (el) {
        var i = +el.dataset.i, n = el.querySelector(".nname");
        if (n && rows[i]) rows[i].name = n.value;
      });
    }
    function renderRows() {
      $("nRows").innerHTML = rowsHTML();
      bindRows();
    }
    function bindRows() {
      var box = $("nRows"); if (!box) return;
      Array.prototype.forEach.call(box.querySelectorAll("[data-rm]"), function (b) {
        b.onclick = function () {
          pullRows();
          rows.splice(+b.dataset.rm, 1);
          if (!rows.length) rows = [{ id: "", name: "" }];
          renderRows();
          if ($("nCount")) $("nCount").value = rows.length;
        };
      });
    }
    bindRows();
    /* 改数量：多了补空行，少了截掉（已填名字的不丢，只截后面的空行） */
    var cntEl = $("nCount");
    if (cntEl) cntEl.oninput = function () {
      var n = parseInt(String(cntEl.value).replace(/\D/g, ""), 10);
      if (!isFinite(n) || n < 1) return;
      if (n > 99) n = 99;
      if (n === rows.length) return;
      pullRows();
      if (n > rows.length) {
        while (rows.length < n) rows.push({ id: "", name: "" });
      } else {
        rows = rows.slice(0, n);
      }
      renderRows();
    };
    $("nAdd").onclick = function () {
      pullRows();
      rows.push({ id: "", name: "" });
      renderRows();
      if ($("nCount")) $("nCount").value = rows.length;
      var all = $("nRows").querySelectorAll(".nname");
      if (all.length) all[all.length - 1].focus();
    };

    function close() {
      $("sheet").classList.remove("on");
      OID = prevOID;
      if (isEdit) {
        try { ORD[id] = JSON.parse(backup); } catch (e) {}
        save();
        render();
      } else if (!ORDERS.some(function (x) { return x.id === id; })) {
        var o = ORD[id] || {};
        var filled = Object.keys(o).some(function (k) { return Object.keys(o[k] || {}).length; });
        if (!filled) delete ORD[id];
      }
      BOUND = [];   /* 订单换了，整批访问器重新绑 */
    }
    $("shClose3").onclick = close;

    $("nOk").onclick = function () {
      pullRows();
      var keep = rows.filter(function (r) { return String(r.name || "").trim(); });
      if (!keep.length) { $("nMsg").textContent = "至少填一个样本名称"; return; }
      var keepIds = {};
      keep.forEach(function (r) {
        if (!r.id) return;
        keepIds[r.id] = true;
        var nm = r.name.trim();
        SAMPLES.forEach(function (x) { if (x.id === r.id) x.name = nm; });
        var d = D[r.id] || (D[r.id] = {});
        var rec = d.recv || (d.recv = {});
        rec.sname = nm;
      });
      /* 表单里删掉的样本，从订单里一并移除 */
      if (isEdit) {
        samplesOf(id).forEach(function (sm) { if (!keepIds[sm.id]) removeSample(sm.id); });
      }
      /* 新加的样本 */
      keep.forEach(function (r) { if (!r.id) addSample(r.name.trim(), "", "", ""); });
      if (!isEdit) ORDERS.push({ id: id, no: no, at: nowStr() });
      $("sheet").classList.remove("on");
      VIEW = "list";
      save();
      render();
      toast(isEdit ? ("已更新订单 " + no) : ("已提交订单 " + no + "，共 " + keep.length + " 个样本"));
    };
  }

  /* 只要这一段有「逐个填」的字段，并且本单有两个以上样本或文库，就出表格入口。
     不再要求必须有文库 —— 收样、解离上机这些也是逐样本填的，交互保持一致。 */
  function canBatch(sk, proc) {
    var order = ORDERS.find(o=>o.id===OID), rows = batchRows(sk);
    if (!order || order.arch?.at || order.archivedAt || order.cancelled || order.voided || order.deletedAt) return false;
    if (rows.length < 2 || !rows.some(row=>row.sid===CUR && !row.locked) || (sk==='recv' && sampleLists(OID).received)) return false;
    return batchFields(sk, proc).some(function (f) {
      var k = f.a[2];
      if (isBatch(sk, f.a[0])) return false;
      if (k === "auto" || k === "gen" || k === "link" || k === "fix" || k === "same") return false;
      return true;
    });
  }

  function addBatchButtons(anchor, sk, procs) {
    var oid = OID, sid = CUR;
    procs.forEach(function (proc) {
      var button = document.createElement('button');
      button.type = 'button';button.className = 'sec-batch';
      button.dataset.batchSk = sk;button.dataset.batchProc = proc;
      button.title = (proc || stageName(sk)) + ' · 表格批量填';
      button.setAttribute('aria-controls','sheet');
      button.innerHTML = orderIcon('Table2') + (procs.length>1 ? esc(proc) : '') + '表格批量填';
      button.onclick = function () {
        if (!button.isConnected || VIEW!=='fill' || PANEL!=='lab' || oid!==OID || sid!==CUR ||
            S[pages[pi]?.si]?.k!==sk || $('sheet').classList.contains('on') || !canBatch(sk,proc)) return;
        closeCal();closeTime();closePick();dropSug();
        batchTableDialog(sk,proc);
      };
      anchor.before(button);
    });
  }

  function bindLibraryPanel(root, sk) {
    /* 特殊情况备注：改完立刻存，跟着 SAMPLES 一起同步 */
    Array.prototype.forEach.call(root.querySelectorAll('[data-exec-note]'), function (inp) {
      inp.onchange = function () {
        var sm = SAMPLES.filter(function (x) { return x.id === inp.dataset.execNote; })[0];
        if (!sm) return;
        sm.execNote = inp.value.trim();
        save();
      };
    });
    Array.prototype.forEach.call(root.querySelectorAll('[data-library-id]'), function (button) {
      button.onclick = function () { closeCal(); closeTime(); LIBSEL[CUR] = button.dataset.libraryId; DIRTY = false; save(); render(); };
    });
    var copy = root.querySelector('[data-copy-library]');
    if (copy) copy.onclick = function () { copyLibraryDialog(sk); };
    var history = root.querySelector('[data-library-history]');
    if (history) history.onclick = libraryHistoryDialog;
  }

  function updateLibraryProgress() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-library-status]'),function (span) {
      var lib = LIBRARIES.filter(function (l) { return l.id === span.dataset.libraryStatus; })[0];
      if (!lib) return;
      span.textContent = ['amplification','library_prep','seq'].map(function (key) {
        var st=(lib.st||{})[key], status=st&&st.state==='已提交'?'完成':st&&st.state==='failed'?'失败':st?'进行中':'未开始';
        return completionName(key)+' '+status;
      }).join(' · ');
    });
  }

  function prepareLibraryDialog() {
    var sid = CUR, oid = OID, rule = seqRuleOf(), old = (D[CUR] || {}).load || {};
    var names = rule.pre.map(function (p, i) { return p + (rule.suf ? '…' + rule.suf[i] : '…'); });
    $('shIn').innerHTML = '<h3>启用文库记录</h3><p>将为当前样品准备：' + esc(names.join('、')) + '。数字号由服务器统一分配，各文库共用。</p>' +
      '<p>原来的扩增、建库、测序内容只归入第一个文库，其他文库从待填写开始。原始记录和编号' + (old.seqno ? '（' + esc(old.seqno) + '）' : '') + '保留供追溯；各文库之后分别确认完成。</p>' +
      '<div class="acts"><button class="btn" id="shClose" type="button">取消</button><button class="btn pri" id="shOk" type="button">启用并保留原记录</button></div>';
    $('sheet').classList.add('on');
    $('shClose').onclick = function () { $('sheet').classList.remove('on'); };
    $('shOk').onclick = function () {
      var btn = this; btn.disabled = true; btn.textContent = '正在保存…';
      libraryPreparing = true; $('shClose').disabled = true;
      clearTimeout(saveTimer);
      push(function (ok) {
        if (!ok) { libraryPreparing = false; $('shClose').disabled = false; btn.disabled = false; btn.textContent = '保存失败，请重试'; return; }
        // Block form changes until the explicit conversion has returned.
        applying = true;
        fetch('api/state', {method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({action:'prepare_libraries',sampleId:sid,orderId:oid})})
          .then(function (r) { return r.json(); }).then(function (j) {
            applying = false;
            if (!j.ok) throw new Error(j.error || 'prepare_failed');
            applySnap(j.state,j.rev); OID = oid; CUR = sid; BOUND = []; libraryPreparing = false; $('sheet').classList.remove('on'); render(); toast('已启用文库记录');
          }).catch(function (e) { applying = false; libraryPreparing = false; $('shClose').disabled = false; btn.disabled = false; btn.textContent = '重试'; toast('启用失败：' + e.message); });
      });
    };
  }

  function copyLibraryDialog(sk) {
    var sid = CUR, target = selectedLibrary(), sources = librariesOf(CUR).filter(function (l) { return l.id !== target.id; });
    var stage = S.filter(function (s) { return s.k === sk; })[0], fields = [];
    var sharedKeys = batchKeys(sk);
    stage.pg.forEach(function (g) { g.f.forEach(function (a) {
      if (!orderQuantity(sk,a[0]) && ['auto','gen','link','fix','same','cust','idxseq','photo','file'].indexOf(a[2]) < 0 &&
          sharedKeys.indexOf(a[0]) < 0) fields.push(a);
    }); });
    function draw(sourceId) {
      var source = sources.filter(function (l) { return l.id === sourceId; })[0] || sources[0], data = libraryData(source.id,sk), dest = libraryData(target.id,sk);
      var h = '<h3>复制填写内容到 ' + esc(target.no) + '</h3><p>选择来源和要复制的字段；所选字段将替换当前值，不复制完成状态、编号或实验历史。</p><select id="libraryCopySource">' + sources.map(function (l) { return '<option value="' + esc(l.id) + '"' + (l.id === source.id ? ' selected' : '') + '>' + esc(l.no) + '</option>'; }).join('') + '</select><div class="library-copy-fields">';
      var available = fields.filter(function (a) { return data[a[0]] !== undefined && String(data[a[0]]).trim() !== ''; });
      available.forEach(function (a) {
        h += '<label><input type="checkbox" data-copy-key="' + esc(a[0]) + '"' + (a[0] === 'idx' ? '' : ' checked') + '><span><b>' + esc(a[1]) + '</b><br>' + esc(dest[a[0]] || '空') + ' → ' + esc(data[a[0]]) + '</span></label>';
      });
      if (!available.length) h += '<p>此文库在当前页面还没有可复制的填写内容。</p>';
      h += '</div><div class="acts"><button class="btn" id="shClose" type="button">取消</button><button class="btn pri" id="shOk" type="button">复制所选字段并保存</button></div>';
      $('shIn').innerHTML = h; $('sheet').classList.add('on');
      $('libraryCopySource').onchange = function () { draw(this.value); };
      $('shClose').onclick = function () { $('sheet').classList.remove('on'); };
      $('shOk').onclick = function () {
        if (CUR !== sid || selectedLibrary().id !== target.id) { toast('当前文库已切换，请重新选择'); return; }
        dest = libraryData(target.id,sk);
        var checked = $('shIn').querySelectorAll('[data-copy-key]:checked');
        if (!checked.length) { toast('先选择要复制的字段'); return; }
        Array.prototype.forEach.call(checked,function (el) {
          var key=el.dataset.copyKey;
          draftLibraryChange(sk,key);
          dest[key]=data[key];
          ['__oth','__b','__c'].forEach(function (suffix) { if (data[key+suffix] !== undefined) dest[key+suffix]=data[key+suffix]; else delete dest[key+suffix]; });
        });
        var operation = ++operationSequence;
        $('sheet').classList.remove('on'); recalcAll(sk); save(); render(); clearTimeout(saveTimer);
        push(function (ok) { if (operation === operationSequence) toast(ok ? '所选内容已复制并保存' : '复制内容尚未保存成功，请检查保存提示'); });
      };
    }
    draw(sources[0].id);
  }

  function libraryHistoryDialog() {
    var lib = selectedLibrary(), sid = CUR;
    var h = '<h3>' + esc(lib.no) + ' · 实验记录</h3><p>重做会建立新的尝试记录，之前的数据保留。普通字段修正可直接填写并保存。</p>';
    ['amplification','library_prep','seq'].forEach(function (key) {
      var records = (lib.history || []).filter(function (r) { return r.key === key; });
      h += '<div class="rv"><div class="rh">' + completionName(key) + '</div>';
      records.forEach(function (r) {
        var label = {passed:'已完成',failed:'失败',cancelled:'已取消',in_progress:'进行中'}[r.status] || r.status;
        h += '<details><summary>第 ' + r.attempt + ' 次 · ' + esc(label) + ' · ' + esc(r.at || '') + '</summary>';
        if (r.details['__failure_'+key]) h += '<p>失败原因：' + esc(r.details['__failure_'+key]) + '</p>';
        var def = S.filter(function (s) { return s.k === (key === 'seq' ? 'seq' : 'lib'); })[0];
        def.pg.forEach(function (g) { g.f.forEach(function (a) { if (r.details[a[0]] !== undefined) h += '<div class="r"><span class="k">' + esc(a[1]) + '</span><span class="v">' + esc(r.details[a[0]]) + '</span></div>'; }); });
        h += '</details>';
      });
      if (!records.length) h += '<p>还没有保存的实验记录。</p>';
      var st = (lib.st || {})[key];
      if (!st || st.state === 'in_progress') h += '<button class="btn mini" type="button" data-fail-library-step="' + key + '">记录' + completionName(key) + '失败</button>';
      if (st && st.state !== 'in_progress') h += '<button class="btn mini" type="button" data-retry-library-step="' + key + '">重新进行' + completionName(key) + '</button>';
      h += '</div>';
    });
    h += '<div class="acts"><button class="btn" id="shClose" type="button">关闭</button></div>';
    $('shIn').innerHTML = h; $('sheet').classList.add('on');
    $('shClose').onclick = function () { $('sheet').classList.remove('on'); };
    Array.prototype.forEach.call($('shIn').querySelectorAll('[data-fail-library-step]'),function (btn) {
      btn.onclick = function () {
        var key=btn.dataset.failLibraryStep;
        $('shIn').innerHTML='<h3>记录'+completionName(key)+'失败</h3><p>'+esc(lib.no)+'：保存本次填写数据及失败原因，后续可建立新的尝试记录。</p><label>失败原因<textarea id="libraryFailureReason" class="inp" rows="3"></textarea></label><div class="acts"><button class="btn" id="shClose" type="button">取消</button><button class="btn pri" id="shOk" type="button">保存失败记录</button></div>';
        $('shClose').onclick=libraryHistoryDialog;
        $('shOk').onclick=function () {
          var reason=$('libraryFailureReason').value.trim();
          if (!reason) {toast('请填写失败原因');return;}
          if (CUR!==sid || selectedLibrary().id!==lib.id) return;
          var current=selectedLibrary();current.st=current.st||{};current.st[key]=Object.assign({},current.st[key]||{},{state:'failed'});
          libraryData(lib.id,key==='seq'?'seq':'lib')['__failure_'+key]=reason;
          var operation = ++operationSequence;
          $('sheet').classList.remove('on');save();render();clearTimeout(saveTimer);
          push(function (ok) {render();if (operation === operationSequence) toast(ok?'失败记录已保存':'失败记录尚未保存成功，请检查保存提示');});
        };
      };
    });
    Array.prototype.forEach.call($('shIn').querySelectorAll('[data-retry-library-step]'),function (btn) {
      btn.onclick = function () {
        var key = btn.dataset.retryLibraryStep;
        $('shIn').innerHTML = '<h3>重新进行' + completionName(key) + '</h3><p>' + esc(lib.no) + ' 将建立一次新的实验记录并清空该步骤的填写内容，原记录保留。该步骤的客户进度会重新汇总。</p><div class="acts"><button class="btn" id="shClose" type="button">取消</button><button class="btn pri" id="shOk" type="button">开始新的实验记录</button></div>';
        $('shClose').onclick = libraryHistoryDialog;
        $('shOk').onclick = function () {
          if (CUR !== sid || selectedLibrary().id !== lib.id) return;
          var sk = key === 'seq' ? 'seq' : 'lib', data = libraryData(lib.id,sk), fields = [];
          S.filter(function (s) { return s.k === sk; })[0].pg.forEach(function (g) { if (key === 'seq' || String(g.n).split('·')[0].trim() === completionName(key)) fields = fields.concat(g.f); });
          fields.forEach(function (a) { Object.keys(data).forEach(function (k) { if (k === a[0] || k === '__'+a[0] || k.indexOf(a[0]+'__')===0) delete data[k]; }); });
          delete data['__failure_'+key];
          var current = LIBRARIES.filter(function (l) { return l.id === lib.id; })[0];
          current.st[key] = Object.assign({},current.st[key],{state:'in_progress',newAttempt:true});
          var operation = ++operationSequence;
          $('sheet').classList.remove('on'); save(); render(); clearTimeout(saveTimer);
          push(function (ok) { render(); if (operation === operationSequence) toast(ok ? '已建立新的实验记录' : '新记录尚未保存成功，请检查保存提示'); });
        };
      };
    });
  }

  /* ===== 渲染当前页 ===== */
  function render() {
    setTimeout(refreshAlertBadge, 0);
    var old = $("pager").querySelector(".pg");
    /* 换阶段要回顶；同一个阶段内的重绘才保留当前位置 */
    var top = SCROLL_TOP_NEXT ? 0 : (old ? old.scrollTop : 0);
    var railTop = !SCROLL_TOP_NEXT && old?.querySelector('.sample-rail')?.scrollTop || 0;
    var offsets = !SCROLL_TOP_NEXT && old ? Array.from(old.querySelectorAll('.sh-tbl'), function(t){return t.parentNode.scrollLeft;}) : [];
    /* 渲染中途一旦抛错，后面的高亮同步就永远走不到，
       用户看到的就是「点了预警，亮的还是订单」。用 finally 兜住。 */
    try {
      renderInner();
    } catch (e) {
      if (window.console) console.error("[render]", e);
    } finally {
      syncRailActive();
    }
    var np = $("pager").querySelector(".pg");
    if (np) np.scrollTop = top;
    var rail = np?.querySelector('.sample-rail');
    if (rail) rail.scrollTop = railTop;
    if (np) np.querySelectorAll('.sh-tbl').forEach(function(t,i){t.parentNode.scrollLeft=offsets[i] || 0;});
    /* 宽表格的横向位置也要保住：
       每 8 秒跟服务器对一次就整块重画，不恢复的话，
       用户刚把表格拖到右边、下一次同步又被弹回最左边。 */
    var nw = np && np.querySelector(".ro-wrap");
    if (nw) nw.scrollLeft = SCROLL_TOP_NEXT ? 0 : RO_SCROLL_X;
    SCROLL_TOP_NEXT = false;
    try { enhanceHScroll(np || document); } catch (e) {}
    bindFold(np || document);
    observeCountPreviews();
    if (svText) svState(svText, svCls);   /* 重渲染会把状态位清掉，补回来 */
    syncRailActive();
  }
  /* 可收起的组：点开/收起要记住。
     渲染是整块重画的（每 8 秒还可能跟服务端对一次），
     不记的话，刚点开填了两格，下一轮同步就又收回去，
     人会以为是点击没生效。 */
  function bindFold(root) {
    if (!root || !root.querySelectorAll) return;
    Array.prototype.forEach.call(root.querySelectorAll("details.sgrp-fold"), function (d) {
      if (d.dataset.bound) {
        if (d.dataset.fold === "分选") SORT_OPEN = d.hasAttribute("open");
        return;
      }
      d.dataset.bound = "1";
      d.addEventListener("toggle", function () {
        if (d.dataset.fold === "分选") {
          SORT_OPEN = d.hasAttribute("open");
          var go = d.querySelector(".sgrp-go");
          if (go) go.textContent = SORT_OPEN ? "收起" : "填写";
        }
      });
    });
  }

  function openReview(sid) {
    var sample=SAMPLES.find(s=>s.id===sid);
    if (!visibleInReview(sample)) return;
    function open(ok) {
      if (!ok) { toast('请先保存当前填写');return; }
      if (!visibleInReview(SAMPLES.find(s=>s.id===sid && s.oid===sample.oid))) return;
      reviewSession={oid:sample.oid,entryId:sid,picks:new Map(),completed:new Map()};
      PANEL='review';VIEW='list';SCROLL_TOP_NEXT=true;render();refreshReviewView();
    }
    if (!reviewPage && (VIEW==='fill' || isGradeReviewer() || previewReviewer())) push(open);
    else open(true);
  }
  function reviewAuditHTML(row) {
    var name=esc(row.sm.name || '未命名'),sid=esc(row.sm.id);
    var h=row.confirmed?'<div class="rv-receipt">':
      '<section class="rv-audit" data-rv-audit="'+sid+'" tabindex="-1" aria-label="'+name+' · 评级审核">';
    h+='<div class="rv-focus"><strong>'+name+'</strong><span>'+esc([row.by,row.at].filter(Boolean).join(' · '))+'</span></div>'+
      '<div class="revbar-t"><b>初评 '+esc(row.g.g)+' 级</b><em>'+esc(row.g.rise || row.g.why || '')+'</em></div>';
    if (row.confirmed) return h+'<span class="rv-confirmed ok-rev">'+orderIcon('Check')+'已确认 '+esc(row.confirmed)+' 级</span></div>';
    if (!row.canReview) return h+'<div class="rv-readonly"><span class="ro-tag wait-rev">待审核 · 只读</span>'+
      (isGradeReviewer() || previewReviewer()?' 本账号提交，需实验主管或其他审核账号复核':'')+'</div></section>';
    return h+'<div class="revbar"><div class="revbar-p" role="group" aria-label="'+name+' · 最终评级"><span class="revbar-k">最终评级</span>'+['A','B','C','D'].map(g=>
      '<button type="button" class="rgb'+(row.choice===g?' on':'')+'" data-grade-set="'+g+'" aria-pressed="'+(row.choice===g)+'">'+g+'</button>').join('')+
      '</div><button class="btn pri" type="button" data-grade-review="'+sid+'" aria-label="'+name+' · 确认评级">'+orderIcon('Check')+'<span>确认评级</span></button></div></section>';
  }
  function renderOrderReview(rows) {
    var session=reviewSession,oid=session.oid,seenRev=rev;
    var order=ORDERS.find(o=>o.id===oid),info=ORD[oid]?.order || {};
    var byId=new Map(rows.map(row=>[row.sm.id,row]));
    // 只沿用本份样品和共用依据均未变化的草选，不把同单其他样品的回执算作变更。
    session.picks.forEach((_,id)=>{ if (!byId.get(id)?.canReview) session.picks.delete(id); });
    rows.forEach(row=>{
      var sid=row.sm.id,saved=session.picks.get(sid);
      row.signature=draftComparable([row.sm.name,row.d,row.sm.st.dissoc,info,ORD[oid]?.dissoc,D[sid]?.sort]);
      if (saved && saved.signature!==row.signature) session.picks.delete(sid);
      row.choice=session.picks.get(sid)?.grade || row.g.g;
    });
    session.completed.forEach(({grade,by,at},id)=>{
      var sm=SAMPLES.find(s=>s.id===id && s.oid===oid),review=sm?.st?.dissoc?.review;
      if (reviewSampleAvailable(sm) && review?.state==='passed' && review.grade===grade) {
        var g=gradeOfSample(sm);
        if (g.g) byId.set(id,{sm,by,at,g,confirmed:grade});
      }
    });
    var stage=S.find(s=>s.k==='dissoc');
    var client=[info.custname,info.custorg].filter(Boolean).join(' · ');
    var h='<div class="pg on rv-order"><div class="pg-in"><header class="rv-header"><div class="rv-head">'+
      '<button class="rv-back" type="button" data-rv-back>'+orderIcon('ArrowLeft')+'评级审核</button>'+
      '<div class="pg-h"><h2>'+esc(stage.n)+'</h2><strong>'+esc(order?.no)+'</strong>'+
      (client?'<span class="rv-client">'+esc(client)+'</span>':'')+reviewSummary(rows)+'</div>'+
      reviewAccess()+'</div></header>'+(stage.d?'<p class="pg-d">'+esc(stage.d)+'</p>':'');
    if (byId.size) {
      var sourceId=byId.has(session.entryId)?session.entryId:byId.keys().next().value;
      h+='<div class="sbody is-ro">'+readonlyTableHTML('dissoc',{oid,sid:session.entryId,d:D[sourceId]?.dissoc,rows:byId})+'</div>';
    }
    if (!rows.length) h+='<div class="rv-finished" role="status">'+orderIcon('Check')+'本单暂无待审样本</div>';
    var pg=$('pager');pg.innerHTML=h+'</div></div>';
    var table=pg.querySelector('.ro-tbl');
    if (table) {
      var labels=Array.from(table.tHead.rows[0].cells,th=>{
        var unit=th.querySelector('i');
        return unit?th.firstChild.textContent+'（'+unit.textContent+'）':th.textContent;
      });
      table.querySelectorAll('[data-rv-row] td').forEach(cell=>{cell.dataset.rvLabel=labels[cell.cellIndex];});
    }
    pg.querySelector('[data-rv-back]').onclick=()=>{if (!reviewSaving) { reviewSession=null;SCROLL_TOP_NEXT=true;render();refreshReviewView(); }};
    pg.querySelectorAll('[data-review-account]').forEach(b=>b.onclick=reviewerLogin);
    pg.querySelectorAll('[data-rv-audit]').forEach(audit=>{
      var sid=audit.dataset.rvAudit,row=byId.get(sid);
      if (!row.canReview) return;
      var choices=audit.querySelectorAll('[data-grade-set]');
      choices.forEach(b=>b.onclick=()=>{
        if (reviewSaving===sid || !audit.isConnected) return;
        row.choice=b.dataset.gradeSet;
        session.picks.set(sid,{grade:row.choice,signature:row.signature});
        choices.forEach(el=>{ el.classList.toggle('on',el===b);el.setAttribute('aria-pressed',String(el===b)); });
      });
      audit.querySelector('[data-grade-review]').onclick=()=>{
        if (audit.isConnected) doGradeReview(row,row.choice,seenRev,session);
      };
    });
    if (reviewSaving) syncReviewButtons();
    renderSteps();updBar();
    // 仅从列表进入时定位一次，确认与同步都保留原表的滚动位置。
    var target=pg.querySelector('[data-rv-row][aria-current] + .rv-decision .rv-audit');
    if (SCROLL_TOP_NEXT && target) requestAnimationFrame(()=>{
      if (!target.isConnected) return;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:matchMedia('(max-width:960px)').matches?'end':'center',inline:'nearest'});
    });
  }
  function renderReview() {
    if (reviewPage && (!labViewer?.id || !remoteOk)) {
      $('pager').innerHTML='<div class="pg on"><div class="al-empty" role="status">'+(loaded?'暂时无法打开评审，请刷新重试':'正在读取待审记录')+'</div></div>';
      return;
    }
    if (!isGradeReviewer() && !(F.previewFlow && labViewer?.id)) { PANEL='lab';reviewSession=null;renderList();return; }
    var rows = pendingReviewRows();
    if (reviewSession) {
      var inOrder=rows.filter(r=>r.oid===reviewSession.oid);
      if (inOrder.length || reviewSession.completed.size) return renderOrderReview(inOrder);
      reviewSession=null;
    }
    var h = '<div class="pg-in rv-list"><div class="pg-h"><h2>评级审核</h2>' + reviewSummary(rows)+reviewAccess()+'</div>';

    if (!rows.length) {
      h += '<div class="al-empty">暂无待审样本</div>';
    } else {
      h += '<div class="all-wrap rv-wrap"><table class="all-tbl rv-tbl"><thead><tr>' +
        "<th>订单</th><th>单位 / 客户</th><th>样本</th><th>指标</th>" +
        "<th>评级</th><th>依据</th><th>填表人</th><th>提交时间</th><th>操作</th></tr></thead><tbody>";
      rows.forEach(function (r) {
        var gradeTxt = r.g.g + " · " + (GRADE_DESC[r.g.g] || "");
        var gradeCls = "grd-" + r.g.g.toLowerCase();
        var why = r.g.rise || r.g.why;
        h += '<tr data-rv-sid="' + esc(r.sm.id) + '">' +
          '<td class="rv-no">' + esc(r.no) + "</td>" +
          '<td>' + (r.org ? esc(r.org) : "—") + "<em>" + (r.cust ? esc(r.cust) : "") + "</em></td>" +
          '<td>' + esc(r.sm.name || "未命名") +
            (r.site || r.species ? '<em>' + esc([r.site, r.species].filter(Boolean).join(" · ")) + "</em>" : "") +
          "</td>" +
          '<td class="num">4 / 4</td>' +
          '<td><span class="rv-g ' + gradeCls + '">' + esc(gradeTxt) + "</span></td>" +
          '<td class="rv-why">' + esc(why) + "</td>" +
          '<td>' + esc(r.by || "—") + (!r.canReview && (isGradeReviewer() || previewReviewer())?'<em>本账号提交 · 只读</em>':'') + "</td>" +
          '<td class="dt2">' + esc(r.at || "—") + "</td>" +
          '<td><button class="rv-action" type="button">'+(r.canReview?'审核':'查看')+'</button></td>' +
          "</tr>";
      });
      h += "</tbody></table></div>";
    }
    h += "</div>";
    $("pager").innerHTML = '<div class="pg on">' + h + "</div>";
    $('pager').querySelectorAll('[data-review-account]').forEach(b=>b.onclick=reviewerLogin);
    Array.prototype.forEach.call($("pager").querySelectorAll("[data-rv-sid]"), function (tr) {
      var go = ()=>openReview(tr.dataset.rvSid);
      tr.onclick = go;
    });
    renderSteps(); updBar();
  }

  function renderInner() {
    if (PANEL === "alert") { renderAlerts(); return; }
    if (PANEL === "review") { renderReview(); return; }
    if (PANEL === "all") { renderAllSamples(); return; }
    if (PANEL === "fin") { renderFin(); return; }
    if (PANEL === "sales") { renderSales(false); return; }
    if (PANEL === "cust") { renderSales(true); return; }
    if (VIEW === "list") { renderList(); return; }
    var cur = pages[pi], s = S[cur.si];
    var h;
    var current=curSample(), subjects=runStage(s.k) ? stageSamples(OID,s.k) : samplesOf(OID);
    if (!runStage(s.k)) current=sourceSample(current);
    if (runStage(s.k) && !subjects.length) {
      CUR=samplesOf(OID)[0]?.id || '';
      var emptyText=waitingForPlan(OID) ? PLAN_WAITING : '暂无已安排的样品';
      $('pager').innerHTML='<div class="pg on"><div class="pg-in">'+progStrip()+loadPlanNotice(s.k)+
        '<div class="sh-empty" role="status">'+emptyText+'</div></div></div>';
      renderSteps([]); updBar(); return;
    }
    CUR=(subjects.includes(current) ? current : subjects[0])?.id || '';
    syncSame(s.k);

    /* 进到上机/建库这两段时，若这批样本还没有测序编号，请服务端补发一次。
       编号只由服务端发，浏览器不再自己算号，免得和别人的号撞上。 */
    if (s.k === "load" || s.k === "lib") {
      setTimeout(autoAssignSeqNos, 0);
    }

    var all = stageFields(s.k);
    /* 每个阶段自带保存与确认：填完就地存、就地交，
       不用滚到底栏去找按钮；交完这一页转只读，避免反复改动。 */
    var sstate = stageState(s.k);
    /* 只读判定多看一层：数据本身标了「已提交」就按已提交展示，
       不必等云端回读确认——否则刚提交那一会儿还会显示成可编辑的表单。 */
    var subj = stageSubject(s.k);
    /* 回收扩增与建库、测序、加测 这三段也改成可填了：
       共用表格和这里读写的是同一份数据（LD 里按文库存），
       在哪边填都一样，人不用为了补一格专门跳过去。 */
    var SHEET_ONLY = [];
    var sheetOnly = SHEET_ONLY.indexOf(s.k) >= 0;
    /* 待审核也按只读呈现：这一管已经交出去等审核，
       不是让填表人再改一遍的时候。让它继续以可填表单出现，
       审核人进来看到的是一屏按钮和输入框，要判断的四项数据反而被淹没。
       真要改，走「退回重填」，改完重新进队列。 */
    var pendingReview = (sstate === "待审核");
    var done = sheetOnly || (sstate === "已提交") || pendingReview ||
      !!(subj && stageComplete(subj, s.k));
    if (F.previewFlow && s.k==='recv') done=samplesOf(OID).every(sm=>stageComplete(sm,'recv'));
    // 先带入默认值，首次打开时必填计数与下方表单保持一致。
    if (!done) { fillRecvDefaults(s.k); fillStageDefaults(s.k); }
    var st = grpStat(s.k, all);
    var canSubmit = s.k !== "order" && stageFillable(s.k) && !(F.previewFlow && s.k === 'lib');
    /* 操作按钮放标题行右侧，不再放表单末尾：
       一页填完要滑到底才能点「完成」，路太远。 */
    /* 订单信息整页是客户填的内容，实验台只读：
       没有可填的格，也就不该有保存。
       以前这一页挂着一颗「保存」，按下去只是把同一份数据原样写回，
       一颗不起作用的按钮比没有按钮更让人怀疑系统坏了。
       这里改成一句话说明数据从哪来、什么时候到的。 */
    var orderNote = "";
    if (s.k === "order") {
      var sentAt = String(orderVal(OID, "order", "senddate") || "");
      var custName = String(orderVal(OID, "order", "custname") || "");
      orderNote = '<div class="pg-foot pg-foot-ro"><span class="ro-tag">' +
        esc([custName ? "客户 " + custName : "客户", "已确认"]
          .filter(Boolean).join(" ")) +
        (sentAt ? " · 送样 " + esc(sentAt) : "") +
        " · 本页只读</span></div>";
    }
    var pendingLabel=s.k==='dissoc'?reviewLabel(subj):'';
    var reviewNotice=orderReviewNotice();

    var footHTML = s.k === "order" ? orderNote : ('<div class="pg-foot">' +
      (sheetOnly
        ? '<span class="ro-tag">由送测表同步 · 只读</span>'
        : (pendingReview || pendingLabel==='提交待保存'
          ? '<span class="ro-tag wait-rev">'+(s.k==='dissoc' ? pendingLabel || '只读' : '待审核')+'</span>'
          : (done
          ? '<span class="ro-tag">'+(reviewNotice && s.k==='dissoc'?'当前项只读':'已完成 · 只读')+'</span>'
          : '<button class="btn mini" type="button" data-savestage="1">保存</button>' +
            (canSubmit
              ? '<button class="btn mini pri" type="button" data-donestage="1">确认</button>'
              : "")))) +
      "</div>");

    /* 页头只报状态，不放按钮。
       审核动作摆到表格下面 —— 要看完四项、图片和取样信息才定得下等级，
       把按钮摆在标题行，等于催人没看内容先做决定。 */
    var reviewHTML = "";
    if (pendingLabel) {
      if (pendingLabel==='免审' || pendingLabel==='已审核') {
        var rvOK = subj.st.dissoc.review;
        reviewHTML = '<span class="ro-tag ok-rev" title="' +
          esc((rvOK.by || "") + " " + (rvOK.at || "")) + '">'+(rvOK.auto?'免审 ':'已审核 ') +
          esc(rvOK.grade || "") + (rvOK.aiGrade && rvOK.aiGrade !== rvOK.grade
            ? "（AI 判 " + esc(rvOK.aiGrade) + "）" : "") + "</span>";
      } else {
        reviewHTML = '<span class="ro-tag wait-rev"'+(done?'':' data-rv-draft')+'>'+reviewHint(pendingLabel)+'</span>';
      }
    }

    /* 重新编辑放回标题行右侧：已完成的段要改，人会先看标题那一行 */
    /* 「裂变」按钮撤掉了。拆管是实验室里临时决定的动作，
       不是一个需要常驻在页头的操作：放在这里既占位置，
       又容易让人以为每一管都该拆一次。后台的拆分逻辑留着
       （splitSample 还在），要恢复入口时接回这个位置即可。 */
    var receiptSnapshot = s.k==='recv' && sampleLists(OID).received;
    var reopenHTML = done && !receiptSnapshot
      ? '<button class="btn mini" type="button" data-reopen="1">'+(pendingLabel==='待补资料'?'补填资料':'重新编辑')+'</button>'
      : "";
    h = '<div class="pg-in">' + progStrip() +
        '<div class="pg-h"><h2>' + esc(s.n) + "</h2>" +
        (st.need ? '<span class="num">' + st.done + "/" + st.need + " 必填" + "</span>" : "") +
        reviewHTML + reopenHTML +
        "</div>" + reviewNotice +
        (s.d ? '<p class="pg-d">' + esc(s.d) + "</p>" : "");
    /* 已提交的这一阶段，字段全部按纯文本渲染；
       渲染完立刻关掉开关，免得影响下一屏。 */
    RO_MODE = done;
    var bodyHTML, batchProcs = [];
    /* 订单信息一律按只读呈现：
       它本来就是客户填完、确认过的内容，不需要「已提交」这个状态
       才变成只读 —— 之前 d0n=false 时它会以可填样式出现，
       所以才会看到「待客户填写」这种还在等客户的说法。 */
    var orderRO = s.k === "order";
    if (orderRO) RO_MODE = true;
    if (done && libraryStage(s.k)) {
      bodyHTML = sheetStageHTML(s.k);
      RO_MODE = false;
    } else if ((done && !sheetOnly && s.k !== "order") || orderRO || receiptSnapshot) {
      /* 已提交这一段：排成表格，不再用填写时的卡片样子 */
      bodyHTML = readonlyTableHTML(s.k);
      if ((s.k === 'dissoc' || runStage(s.k)) && subjects.length > 1) bodyHTML = withSampleRail(groupTabs(all), bodyHTML);
      RO_MODE = false;
    } else {
      try {
        bodyHTML = stageBody(s.k, batchProcs);
      } finally {
        RO_MODE = false;
      }
    }
    h += loadPlanNotice(s.k);
    if(F.previewFlow && s.k==='recv')h+=sampleBar('recv');
    if(F.previewFlow && s.k==='dissoc' && done && isSorting(ORD[OID]?.dissoc?.sort || ORD[OID]?.order?.sort))h+=sampleBar('dissoc');
    if(s.k==='dissoc' && sortPhotoField(OID))bodyHTML+='<div data-sort-photos>'+sortPhotoHTML(done)+'</div>';
    h += '<div class="sbody' + (done || receiptSnapshot ? " is-ro" : "") + '">' + bodyHTML + "</div>" +
      footHTML;   /* 操作条贴在内容末尾：填完手就在这儿，不用再回页头 */
    /* 操作条放最下面：填写是从上往下走的，填完正好落在按钮上，
       不用再滚回页头。保存与确认两个就够，底栏那排重复的按钮已经删掉。 */
    /* 订单信息这一页，把本单样本放在最下面 */
    if (s.k === "order") {
      var mine = stageSamples(OID,'order');
      h += '<div class="samlist"><span class="sl-t">下单样本</span>' +
        (mine.length ? mine.map(function (sm) {
          return '<span class="sl-i">' + esc(sm.name || "未命名样本") + "</span>";
        }).join("") : '<span class="sl-none">还没有样本</span>') +
        '<span class="sl-n">共 ' + mine.length + " 个</span></div>";
    }
    h += "</div>";

    var pager = $("pager");
    pager.innerHTML = '<div class="pg on"></div>';
    var pg = pager.firstChild;
    pg.innerHTML = h;
    pg.querySelectorAll('[data-edit-samples]').forEach(function(btn){
      btn.onclick=function(){openSamples(btn.dataset.editSamples).catch(()=>toast('未能打开样本清单，请刷新重试'));};
    });

    Array.prototype.forEach.call(pg.querySelectorAll("[data-tab-sid]"), function (b) {
      b.onclick = function () {
        var sid = b.getAttribute("data-tab-sid");
        /* 点已经选中的那一个 = 改名。它本来没有别的动作，正好空着。 */
        if (sid === CUR) {
          if (b.classList.contains("can-ren")) beginRename(b, sid);
          return;
        }
        closeCal(); closeTime(); CUR = sid; DIRTY = false; save(); render();
        $('pager').querySelector('.sample-rail [data-tab-sid].on')?.focus({preventScroll:true});
      };
    });

    /* 就地改名：点一下标签，它自己变成输入框。回车或点别处存，Esc 取消。
       不弹窗、不解释 —— 改个名字不需要先读一段话。 */
    function beginRename(btn, sid) {
      var sm = SAMPLES.filter(function (x) { return x.id === sid; })[0];
      if (!sm || sid !== CUR) return;
      var old = String(sm.name || "");
      var inp = document.createElement("input");
      inp.className = "stb-editing";
      inp.type = "text";
      inp.value = old;
      inp.setAttribute("aria-label", "样本名");
      btn.style.display = "none";
      btn.parentNode.insertBefore(inp, btn.nextSibling);
      inp.focus();
      inp.select();
      var done = false;
      var finish = function (keep) {
        if (done) return;
        done = true;
        var nm = String(inp.value || "").trim();
        if (inp.parentNode) inp.parentNode.removeChild(inp);
        btn.style.display = "";
        if (!keep || !nm || nm === old) return;
        var clash = SAMPLES.filter(function (x) {
          return x.oid === OID && x.id !== sid && !x.voided &&
            String(x.name || "").trim() === nm;
        });
        if (clash.length) { toast("本单已有同名样本：" + nm); return; }
        sm.name = nm;
        /* recv.sname 是样本名的镜像，单据读它，两处一起改 */
        var dd = D[sid] || (D[sid] = {});
        dd.recv = dd.recv || {};
        dd.recv.sname = nm;
        save();
        render();
      };
      inp.onkeydown = function (e) {
        if (e.key === "Enter") { e.preventDefault(); finish(true); }
        else if (e.key === "Escape") { e.preventDefault(); finish(false); }
      };
      inp.onblur = function () { finish(true); };
    }

    /* 阶段页头三个按钮：保存、确认完成、重新编辑 */
    var sv = pg.querySelector("[data-savestage]");
    if (sv) sv.onclick = function () { saveDraft(); };
    var dn = pg.querySelector("[data-donestage]");
    if (dn) dn.onclick = function () {
      if (s.k === "lib") { toast("请分别确认扩增完成和建库完成"); return; }
      if (F.previewFlow && libraryStage(s.k)) { commitStage(); return; }
      confirmStageAll();
    };
    pg.querySelectorAll('[data-rv-open]').forEach(b=>b.onclick=()=>openReview(b.dataset.rvOpen));
    var ro = pg.querySelector("[data-reopen]");
    if (ro) ro.onclick = function () {
      var sk = s.k, sm = stageSubject(sk);
      if (!sm) return;
      if (sk==='dissoc' && sm.st?.dissoc?.review) {
        var stage=sm.st.dissoc;
        (stage.reviewHistory ??= []).push(stage.review);
        delete stage.review;
        if (D[sm.id]?.dissoc) delete D[sm.id].dissoc.grade;
      }
      if (sm.st && sm.st[sk]) delete sm.st[sk].state;
      if (sk === "lib" && sm.st) {
        if (sm.st.amplification) delete sm.st.amplification.state;
        if (sm.st.library_prep) delete sm.st.library_prep.state;
      }
      save(); render();
      toast("已切回可编辑");
    };

    bindLibraryPanel(pg, s.k);
    bind(s, pg);
    applyWhen(pg, s.k);
    lockFailedLibraryFields(pg,s.k);
    /* 已完成这一阶段就整页只读：input/按钮全部禁用，
       要改先点「重新编辑」，避免手滑改掉已交的数据 */
    if (pg.querySelector(".sbody.is-ro")) {
      Array.prototype.forEach.call(
        pg.querySelectorAll(".sbody.is-ro input, .sbody.is-ro select, .sbody.is-ro textarea"),
        function (el) { el.disabled = true; });
      /* 翻页按钮不在禁用之列：它只移动视图，不改数据。
         之前把它一起禁了，看着像坏了，点了没反应。 */
      Array.prototype.forEach.call(
        pg.querySelectorAll(".sbody.is-ro button:not(.ro-b,.pview,[data-tab-sid],[data-library-id])"),
        function (b) { if (!b.dataset.substage) b.disabled = true; });
    }
    renderSteps(batchProcs); updBar(); updGroups(); save();
  }

  /* ===== 照片 ===== */
  /* 照片现在存文件，state 里只留地址。老数据里是 base64，取用时兼容一下。 */
  function photoUrl(t) {
    if (!t) return "";
    if (String(t).indexOf("data:") === 0) return t;          /* 老数据 */
    if (/^https?:|^api\//.test(String(t))) return t;
    return "api/photo/" + encodeURIComponent(t);
  }

  function photoAttrs(sid,sk,key,label) {
    return ' data-photo-sid="'+esc(sid)+'" data-photo-stage="'+esc(sk)+'" data-photo-key="'+esc(key)+'" data-photo-label="'+esc(label)+'"';
  }
  function photoButton(ref,label,name) {
    if (!ref) return '';
    var url=esc(photoUrl(ref)),title=esc([name,label].filter(Boolean).join(' · '));
    return '<button type="button" class="pview" data-view="'+url+'" data-view-name="'+title+'" title="'+title+'" aria-label="查看'+title+'">'+
      '<img class="pthumb" src="'+url+'" alt="'+esc(label)+'"></button>';
  }
  // 只在原版解离页补当前方法的照片位。两个图位独立，不能回退到另一种方法的旧图。
  function sortPhotoField(oid) {
    var order=ORD[oid],method=sampleLists(oid).method || order?.dissoc?.sort || order?.order?.sort;
    if (method==='流式分选' || method==='流式') return ['sortimg','流式分选图','photo',{rq:false}];
    if (method==='磁珠分选' || method==='磁珠') return ['beadimg','磁珠分选图','photo',{rq:false}];
  }
  function formPhotoFields(sk,fields) {
    if (sk!=='dissoc' || !fields.some(a=>a[0]==='microimg')) return fields;
    var extra=sortPhotoField(OID);
    return extra ? fields.concat([extra]) : fields;
  }
  function photoStage(sk,key) { return photoFields.sort.includes(key)?'sort':sk; }
  function photoMode(sid,sk,state,key) {
    var sample=(state?.SAMPLES || SAMPLES).find(s=>s.id===sid),meta=sample?.st?.[sk];
    var order=(state?.ORDERS || ORDERS).find(o=>o.id===sample?.oid);
    if (!sample || !order || sample.voided || sample.deletedAt || (state?.D || D)[sid]?.voided || order.arch?.at || order.archivedAt ||
        order.voided || order.cancelled || order.deletedAt) return '';
    if (runStage(sk) ? sample.loadExcluded : sample.sourceSampleId) return '';
    if (sk==='recv' && sampleLists(sample.oid).received) return 'preview';
    if (sk==='sort' && sortPhotoField(sample.oid)?.[0]!==key) return '';
    if (sk==='sort' && !countEditable(sid)) return 'preview';
    return ['已提交','待审核','已通过'].includes(meta?.state) || meta?.review?.state==='passed' ? 'preview' : 'edit';
  }
  function countMode(sid,state) { return photoMode(sid,'dissoc',state); }
  function countEditable(sid) { return countMode(sid)==='edit'; }
  function photoSlot(sk,a,row) {
    var sid=row?row.sid:CUR,name=row?row.sample:rowName(curSample(),sk),key=a[0],label=a[1];
    var stage=photoStage(sk,key),ref=photoRef(sampleData(OID,sid,stage),key);
    var readonly=RO_MODE || photoMode(sid,stage,null,key)!=='edit';
    var input=row?'class="bc-pfile" data-bk="'+esc(key)+'" data-bl="'+esc(rowKey(row))+'"':
      'class="pfile" data-img="'+esc(key)+'" data-sk="'+esc(stage)+'"';
    var upload=readonly?'':'<button type="button" class="pbtn2" title="'+esc([name,label].filter(Boolean).join(' · '))+'">'+
      orderIcon('ImageUp')+'<span>'+(ref?'换照片':'上传照片')+'</span></button>'+
      '<input hidden type="file" accept="image/*" '+input+'>';
    return '<div class="'+(row?'bc-photo':'pwrap')+'"'+photoAttrs(sid,stage,key,label)+'>'+upload+
      (photoButton(ref,label,name) || (readonly?'<span class="none">—</span>':''))+countReadHTML(sid,key,readonly,!!row)+'</div>';
  }

  // 照片和表单使用同一组有效数字。只移动小数点，避免长读数被浮点数舍入。
  function concentration(value,mode) {
    var text=String(value??'').trim();
    var numeric=text.replace(/\s*[×xX*]\s*10\s*(?:\^\s*([+-]?\d+)|([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+))$/,(_,p,s)=>'e'+(p||supToNum(s)))
      .replace(/\s*[×xX*]\s*(10+)$/,(_,factor)=>'e'+(factor.length-1));
    if (mode==='raw' && !/[eE]/.test(numeric)) return text;
    var match=/^\+?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(numeric);
    if (!match) return mode==='html' ? esc(text) : text;
    var [,whole,fraction='',power='0']=match;
    var digits=whole+fraction,first=digits.search(/[1-9]/);
    if (first<0) return '0';
    var tail=digits.slice(first+1).replace(/0+$/,'');
    var exponent=BigInt(power)+BigInt(whole.length-first-1);
    if (mode==='raw') {
      var zeros=exponent-BigInt(tail.length);
      return zeros>=0n && exponent<48n ? digits[first]+tail+'0'.repeat(Number(zeros)) : text;
    }
    var mantissa=digits[first]+(tail?'.'+tail:'');
    return mantissa+(mode==='html' ? ' <span class="count-power">× 10<sup>'+exponent+'</sup></span>' : ' × 10'+numToSup(exponent));
  }
  // 只读图片结果与正式记录分开，缩略图、大图和重绘共用同一份请求。
  var countPreviews=new Map(),previewObserver;
  function previewNumbers(read) {
    var numbers=[];
    for (var key of countFields) {
      var value=String(read?.values?.[key]??'').trim();
      if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) continue;
      numbers.push(key==='fconc'?'<span>活细胞浓度 <span class="count-amount">'+concentration(value,'html')+' 个/mL</span></span>':
        '<span>活率 '+esc(value)+'%</span>');
    }
    return numbers.join('');
  }
  function previewText(read,numbers,duplicate,checked,compact) {
    var status=checked?'已核对':!read?'识别中':read.status==='failed'?'识别失败':read.status==='review' || !numbers?'待核对':'';
    var label=[compact?'':'图片读数',status,duplicate?'重复图':''].filter(Boolean).join(' · ') || '已识别';
    return '<strong'+(duplicate || (!checked && read && status)?' class="needs-check"':'')+'>'+label+'</strong>'+(compact?'':numbers);
  }
  function previewHTML(sid,file,compact) {
    var row=lastRemote?.D[sid]?.dissoc,mode=countMode(sid);
    if (!file || file!==row?.countimg__t || file!==D[sid]?.dissoc?.countimg__t || !mode) return '';
    var info=row.countRead;
    if (info?.file && info.file!==file) info=null;
    // 空项也是人工核对结果，不能回退到 OCR、缓存或表单值。
    if (info?.checked) return '<span class="count-preview">'+
      previewText(info.checked,previewNumbers(info.checked),info.duplicate,true,compact)+'</span>';
    var numbers=previewNumbers(info),cached=countPreviews.get(sid);
    if (!numbers && (mode!=='preview' || !/^local-[a-f0-9-]{36}\.(jpg|png|webp)$/.test(file))) return '';
    var read=numbers?info:cached?.file===file?cached.read:null;
    var attrs=read?'':' data-preview-sid="'+esc(sid)+'" data-preview-file="'+esc(file)+'"';
    var text=read || cached?.file===file?previewText(read,numbers || previewNumbers(read),info?.duplicate,false,compact):'';
    return '<span class="count-preview"'+attrs+'>'+text+'</span>';
  }
  async function requestCountPreview(el) {
    var {previewSid:sid,previewFile:file}=el.dataset;
    if (!file || countPreviews.get(sid)?.file===file || file!==D[sid]?.dissoc?.countimg__t ||
        file!==lastRemote?.D[sid]?.dissoc?.countimg__t || lastRemote.D[sid].dissoc.countRead?.checked || countMode(sid)!=='preview') return;
    var entry={file};countPreviews.set(sid,entry);
    el.innerHTML=previewText(null,'',lastRemote.D[sid].dissoc.countRead?.duplicate,false,!!el.closest('td'));
    try {
      var res=await fetch('api/photo-preview',{method:'POST',credentials:'include',headers:{'content-type':'application/json'},
        body:JSON.stringify({sid,file}),signal:window.AbortSignal?.timeout?.(20000)});
      var reply=await res.json();
      if (!res.ok || !reply.ok || !['ready','review','failed'].includes(reply.read?.status)) throw Error();
      entry.read=reply.read;
    } catch { entry.read={status:'failed'}; }
    if (countPreviews.get(sid)!==entry) return;
    document.querySelectorAll('[data-preview-file]').forEach(function(target){
      if (target.dataset.previewSid===sid && target.dataset.previewFile===file) target.outerHTML=previewHTML(sid,file,!!target.closest('td'));
    });
  }
  function observeCountPreviews() {
    previewObserver?.disconnect();
    var large=$('pboxImg'),popup=$('photoBox')?.classList.contains('on');
    if (large) {
      var sid=large.dataset.previewOwner,file=large.dataset.previewKey==='countimg' && photoRef(D[sid]?.dissoc,'countimg');
      $('pboxRead').innerHTML=popup && large.getAttribute('src')===photoUrl(file)?previewHTML(sid,file):'';
    }
    if (document.hidden || window.frameElement?.hidden || !window.IntersectionObserver) return;
    if (!previewObserver) previewObserver=new IntersectionObserver(function(entries){
      if (document.hidden || window.frameElement?.hidden) return;
      for (var item of entries) {
        if (!item.isIntersecting || !item.target.isConnected || !item.intersectionRect.width || !item.intersectionRect.height) continue;
        var el=item.target.closest('.pwrap,td,.pbox-in')?.querySelector('[data-preview-file]');
        if (el && item.target.getAttribute('src')===photoUrl(el.dataset.previewFile)) requestCountPreview(el);
      }
    });
    var root=popup?$('photoBox'):$('sheet').classList.contains('on')?$('sheet'):$('pager');
    root.querySelectorAll('[data-preview-file]').forEach(function(el){
      var img=el.closest('.pwrap,td,.pbox-in')?.querySelector('img');
      if (img) previewObserver.observe(img);
    });
  }
  document.addEventListener('visibilitychange',observeCountPreviews);
  function countControl(sid,readonly,compact) {
    var row=D[sid]?.dissoc,file=photoRef(row,'countimg');
    if (!file) return '';
    var linked=file===lastRemote?.D[sid]?.dissoc?.countimg__t;
    if (linked && (row.countRead?.checked || countMode(sid)==='preview')) return previewHTML(sid,file,compact);
    var info=row.countRead,pending=countRetries.get(sid)===file || info?.status==='pending';
    var status=!linked?'待保存':pending?'识别中':({ready:'已识别',review:'待核对',failed:'识别失败'})[info?.status] || '';
    var warn=info?.duplicate || ['review','failed'].includes(info?.status);
    var text=status?'<span'+(warn?' class="needs-check"':'')+'>'+esc(status)+(info?.duplicate?' · 重复图':'')+'</span>':'';
    if (readonly || !linked || !countEditable(sid)) return text;
    // Lucide RefreshCw, shared with the standalone photo page (license in order-icons.svg).
    return text+'<button type="button" data-count-retry="'+esc(sid)+'" title="重新识别计数图" aria-label="重新识别计数图"'+(pending?' disabled':'')+'>'+
      '<svg class="order-icon" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg></button>';
  }
  function countReadHTML(sid,key,readonly,compact) {
    return key==='countimg'?'<span class="count-read" data-count-sid="'+esc(sid)+'" aria-live="polite">'+countControl(sid,readonly,compact)+'</span>':'';
  }
  function refreshCountViews() {
    if (VIEW!=='fill' || S[pages[pi]?.si]?.k!=='dissoc') return;
    document.querySelectorAll('[data-count-sid]').forEach(function(el){
      var sid=el.dataset.countSid,tr=el.closest('.ro-tbl tr');
      el.innerHTML=countControl(sid,!!tr,!!el.closest('td'));
      if (tr && !countEditable(sid)) return;
      tr?.querySelectorAll('[data-count-cell]').forEach(function(cell){
        var value=D[sid]?.dissoc?.[cell.dataset.countCell];
        if (cell.dataset.countCell==='fconc') value=concentration(value);
        cell.innerHTML=String(value??'').trim()?esc(value):'<span class="none">—</span>';
      });
    });
    var changed=false;
    document.querySelectorAll('input[data-k=fconc],input[data-k=fviab],input[data-bk=fconc],input[data-bk=fviab]').forEach(function(el){
      var sid=el.dataset.bl?.slice(2) || CUR,key=el.dataset.bk || el.dataset.k;
      var value=String(D[sid]?.dissoc?.[key]??'');
      if (key==='fconc') {
        if (document.activeElement===el && concentration(el.value,'raw')===value) return;
        value=concentration(value);
      }
      if (el.value!==value) { el.value=value;el.classList.toggle('filled',!!value);changed=true; }
    });
    if (changed) {
      recalcAll('dissoc',true);refreshGrade();updBar();
      if ($('sheet').classList.contains('batch')) batchRefreshAuto('dissoc');
    }
    observeCountPreviews();
  }
  document.addEventListener('click',async function(e){
    var button=e.target.closest('[data-count-retry]');
    if (!button || button.disabled) return;
    var sid=button.dataset.countRetry,row=D[sid]?.dissoc,file=photoRef(row,'countimg');
    if (!file || file!==lastRemote?.D[sid]?.dissoc?.countimg__t || !countEditable(sid) ||
        row.countRead?.checked || row.countRead?.status==='pending' || countRetries.has(sid)) return;
    countRetries.set(sid,file);refreshCountViews();
    try {
      var res=await fetch('api/photo-retry',{method:'POST',credentials:'include',headers:{'content-type':'application/json'},
        body:JSON.stringify({sid,file}),signal:window.AbortSignal?.timeout?.(15000)});
      var reply=await res.json();
      if (!res.ok || !reply.ok) throw Error();
      await pollPhonePhotos(reply.rev);
    } catch {
      if (photoRef(D[sid]?.dissoc,'countimg')===file) toast('重试失败，请稍后再试');
    } finally {
      countRetries.delete(sid);refreshCountViews();
    }
  });
  function sortPhotoHTML(readonly) {
    var field=sortPhotoField(OID);
    if (!field) return '';
    var [key,label]=field;
    var items=samplesOf(OID).map(function(sm){
      if (!readonly && sm.id===CUR) return '';
      var button=photoButton(photoRef(sampleData(OID,sm.id,'sort'),key),label,sm.name);
      return button ? '<div class="pwrap"'+photoAttrs(sm.id,'sort',key,label)+'><span>'+esc(sm.name)+'</span>'+button+'</div>' : '';
    }).join('');
    return items ? '<strong>'+esc(label)+'</strong>'+items : '';
  }
  function refreshPhotoViews() {
    var large=$('pboxImg'),box=$('photoBox');
    var previous=box?.classList.contains('on') && large?.getAttribute('src');
    var rows=new Map(stageSamples(OID,'recv').concat(orderRows(OID)).map(sm=>[sm.id,sm]));
    document.querySelectorAll('[data-photo-sid]').forEach(function(slot){
      var {photoSid:sid,photoStage:sk,photoKey:key,photoLabel:label}=slot.dataset;
      if (!rows.has(sid)) return;
      var ref=photoRef(sampleData(OID,sid,sk),key),url=photoUrl(ref);
      var current=slot.querySelector('img');
      if ((current?.getAttribute('src') || '')===url) return;
      var button=photoButton(ref,label,rowName(rows.get(sid),sk)),action=slot.querySelector('.pbtn2 span');
      if (action) {
        action.textContent=ref?'换照片':'上传照片';
        slot.querySelector('.pview')?.remove();
        var control=slot.querySelector('.count-read');
        if (control) control.insertAdjacentHTML('beforebegin',button);else slot.insertAdjacentHTML('beforeend',button);
      } else if (!slot.closest('[data-sort-photos]')) {
        slot.innerHTML=(button || '<span class="none">—</span>')+countReadHTML(sid,key,true,true);
      }
      if (previous && previous===current?.getAttribute('src') && sid===large.dataset.previewOwner && key===large.dataset.previewKey) {
        if (url) large.src=url;else box.classList.remove('on');
      }
    });
    var sorted=document.querySelector('[data-sort-photos]');
    if (sorted) sorted.innerHTML=sortPhotoHTML(!!sorted.closest('.is-ro'));
    if (VIEW==='fill') updateFieldStates();
    refreshCountViews();
  }

  /* 把压缩后的图存成文件，返回 { url, abs }。失败返回 null。 */
  function savePhoto(dataUrl, name, cb) {
    fetch("api/photo", {
      method: "POST", credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ image: dataUrl, name: name || "" })
    }).then(function (r) { return r.json(); })
      .then(function (j) { cb(j && j.ok ? j : null); })
      .catch(function () { cb(null); });
  }

  /* 把老的 base64 图搬到文件里（只做一次，之后 __t 就是地址了） */
  function migratePhotos() {
    var jobs = [];
    var owners=new Map(SAMPLES.map(sm=>[sm.id,sm]));
    Object.keys(D).forEach(function (sid) {
      var sv = D[sid] || {};
      Object.keys(sv).forEach(function (sk) {
        if (runStage(sk) ? owners.get(sid)?.loadExcluded : owners.get(sid)?.sourceSampleId) return;
        var fs2 = sv[sk]; if (!fs2 || typeof fs2 !== "object") return;
        Object.keys(fs2).forEach(function (k) {
          if (!k.endsWith("__t")) return;
          var val = fs2[k];
          if (typeof val === "string" && val.indexOf("data:") === 0) {
            jobs.push({ sid: sid, sk: sk, k: k, data: val });
          }
        });
      });
    });
    if (!jobs.length) return;
    var left = jobs.length;
    jobs.forEach(function (j) {
      savePhoto(j.data, j.sid + "-" + j.k, function (res) {
        if (res) {
          var fs3 = ((D[j.sid] || {})[j.sk] || {});
          if (fs3[j.k]===j.data) setPhotoFile(fs3,j.k.slice(0,-3),res.file,res.abs,j.sid);
        }
        if (--left === 0) { save(); render(); toast("照片已归档到文件"); }
      });
    });
  }

  /* 点开看大图 */
  function openPhoto(url, name, slot) {
    if (!url) return;
    var box = document.getElementById("photoBox");
    if (!box) {
      box = document.createElement("div");
      box.id = "photoBox"; box.className = "pbox";
      box.innerHTML = '<div class="pbox-in"><div class="pbox-h"><b id="pboxName"></b>' +
        '<button class="pbox-x" type="button" id="pboxClose">关闭</button></div>' +
        '<img id="pboxImg" alt="照片" src="'+esc(url)+'"><div class="count-read" id="pboxRead" aria-live="polite"></div></div>';
      document.body.appendChild(box);
      function closePhoto() { box.classList.remove('on');observeCountPreviews(); }
      box.addEventListener("click", function (e) {
        if (e.target === box || e.target.id === "pboxClose") closePhoto();
      });
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && box.classList.contains('on')) closePhoto();
      });
    }
    document.getElementById("pboxName").textContent = name || "";
    var large=$('pboxImg');
    if (large.getAttribute('src')!==url) large.src=url;
    large.dataset.previewOwner=slot.dataset.photoSid;
    large.dataset.previewKey=slot.dataset.photoKey;
    box.classList.add("on");
    observeCountPreviews();
  }

  // 原表单和批量表共用预览。文件选择器不覆盖缩略图，键盘也能分别触发两个按钮。
  document.addEventListener('click',function(e){
    var button=e.target.closest('.pbtn2,.pview[data-view]'),slot=button?.closest('[data-photo-sid]');
    if (!slot || button.disabled) return;
    if (button.classList.contains('pview')) openPhoto(button.dataset.view,button.dataset.viewName,slot);
    else slot.querySelector('input[type=file]')?.click();
  });
  document.addEventListener('change',async function(e){
    var input=e.target;
    if (!input.matches('.pfile,.bc-pfile') || input.disabled || !input.files?.length) return;
    var slot=input.closest('[data-photo-sid]'),button=slot.querySelector('.pbtn2');
    var {photoSid:sid,photoStage:stage,photoKey:key}=slot.dataset;
    var sample=SAMPLES.find(s=>s.id===sid),file=input.files[0];
    input.value='';
    if (!sample || button.disabled || photoMode(sid,stage,null,key)!=='edit') return;
    var previous=photoRef(D[sid]?.[stage],key),url=URL.createObjectURL(file);
    button.disabled=true;
    try {
      var img=new Image();img.src=url;await img.decode();
      var limit=key==='countimg'?1600:1000,scale=Math.min(1,limit/Math.max(img.width,img.height));
      var canvas=document.createElement('canvas');
      canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);
      canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
      var image=canvas.toDataURL('image/jpeg',.82);
      var res=await new Promise(resolve=>savePhoto(image,rowName(sample,stage) || stage,resolve));
      if (!res && F.previewFlow) { toast('照片上传失败，请重试');return; }
      // 上传期间可能已换单、提交或收到手机换图，不能把旧选择盖到新记录上。
      if (OID!==sample.oid || photoMode(sid,stage,null,key)!=='edit' || photoRef(D[sid]?.[stage],key)!==previous ||
          (runStage(stage) && !sameRun(sample,SAMPLES.find(sm=>sm.id===sid)))) {
        toast('记录已更新，请重新选择照片');return;
      }
      var data=D[sid] ??= {};
      setPhotoFile(data[stage] ??= {},key,res?.file || image,res?.abs,sid);
      save();refreshPhotoViews();
      toast(res?'照片已上传':'照片已附上（没能存成文件）');
    } catch { toast('图片打不开，请重新选择'); }
    finally { URL.revokeObjectURL(url);button.disabled=false; }
  });

  /* ===== 事件绑定 ===== */
  function bind(s, root) {
    var sk = s.k, sampleId = CUR, libraryId = libraryStage(sk) ? selectedLibrary().id : "";
    // A save response can omit an empty stage. Resolve the canonical store
    // when the event fires instead of retaining the old, detached stage.
    function data() { return libraryId ? libraryData(libraryId, sk) : sampleId ? sdOfSample(sampleId, sk) : sdOf(sk); }
    // 「其他」后面填的具体内容
    /* 回收扩增建库 / 测序 / 加测 这三段的表格：改一格就写进对应文库。
       所有文库共用一个保存通道，所以这里只落数据，存盘交给统一的那一次。 */
    Array.prototype.forEach.call(root.querySelectorAll(".sh-inp"), function (el) {
      var libId = el.dataset.shLib, sk2 = el.dataset.shSk, key = el.dataset.shKey;
      if (!libId || !sk2 || !key) return;
      function put() {
        var target = libraryData(libId, sk2);
        var val = el.multiple
          ? Array.prototype.map.call(el.selectedOptions || [], function (o2) { return o2.value; }).join("|")
          : el.value;
        target[key] = String(val == null ? "" : val).trim();
        el.classList.toggle("filled", !!target[key]);
        /* 同一行里算出来的量（cDNA总量、文库总量）立刻跟着变，
           不用等整页重画——重画会把光标顶掉。 */
        var tr = el.closest("tr");
        if (key === 'idxkind') {
          var options = document.getElementById('idx-choices-' + libId);
          if (options) options.innerHTML = indexChoices(target.idxkind);
        }
        if (tr && (key === "cdna" || key === "cdnv" || key === "libc" || key === "libv")) {
          Array.prototype.forEach.call(tr.querySelectorAll("[data-sh-auto]"), function (sp) {
            var ak = sp.dataset.shAuto;
            var av = autoVal(ak, target);
            var u = /total$/.test(ak) ? " ng" : "";
            sp.textContent = av ? av + u : "—";
          });
        }
        updBar(); updGroups();
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function () { save(); }, 700);
      }
      el.onchange = put;
      el.oninput = function () { if (el.tagName === "INPUT") put(); };
    });

    Array.prototype.forEach.call(root.querySelectorAll(".othbox"), function (el) {
      var k = el.dataset.k;
      el.addEventListener("input", function () {
        sdOf(sk)[k] = el.value.trim();
        el.classList.toggle("filled", !!el.value.trim());
        renderSteps(); updBar(); updGroups(); save();
      });
    });

    // 联想输入：点一下出历史，打字就筛
    Array.prototype.forEach.call(root.querySelectorAll("input[data-sug]"), function (el) {
      var k = el.dataset.k;
      var panel = $("sug_" + sk + "_" + k);
      if (!panel) return;
      var o = {};
      S.forEach(function (st) {
        if (st.k !== sk) return;
        st.pg.forEach(function (pp) { pp.f.forEach(function (a) { if (a[0] === k) o = a[3] || {}; }); });
      });
      var pool = suggestFor(sk, k, o), edited=false;
      function draw() {
        /* 候选每次现算：index 编号的候选取决于「种类」当下选了什么，
           绑定时算一次会停在空表上。 */
        pool = suggestFor(sk, k, o);
        var q = el.value.trim().toLowerCase();
        /* index 编号放宽匹配：打 A1 也要命中 SI-NA-A1，
           不用先把整个字段选中、也不用照抄完整编号。 */
        var isIdx = (k === "idx");
        /* 匹配分三档：末段完全相等 0、末段以它开头 1、整体包含 2。
           这样打 a1 时 SI-NA-A1 排第一，不会先冒出 A10 / A11。 */
        var scored = [];
        pool.forEach(function (t) {
          if (!q) { scored.push([0, t]); return; }
          var T = String(t).toLowerCase();
          var seg = T.split(/[-_\s]+/).pop() || "";
          var tn = T.replace(/[^a-z0-9]/g, ""), qn = q.replace(/[^a-z0-9]/g, "");
          if (isIdx && seg === q) { scored.push([0, t]); return; }
          if (isIdx && seg.indexOf(q) === 0) { scored.push([1, t]); return; }
          if (isIdx && qn && tn.indexOf(qn) >= 0) { scored.push([2, t]); return; }
          if (!isIdx && T.indexOf(q) >= 0) { scored.push([0, t]); return; }
          if (isIdx) {
            var segNum = seg.replace(/^[a-z]+/i, "");
            if (segNum && segNum.indexOf(qn) === 0) { scored.push([3, t]); return; }
            if (seg.indexOf(q) >= 0) { scored.push([4, t]); }
          }
        });
        scored.sort(function (a, b) { return a[0] - b[0]; });
        var hit = scored.map(function (x) { return x[1]; });
        var list = hit.slice(0, 12);
        if (!list.length) { panel.innerHTML = ""; panel.classList.remove("on"); return; }
        /* 标签写实：编号是查表来的，其它字段才是历史/推荐 */
        var tag = o.dyn ? "表内编号" : "历史 / 推荐";
        panel.innerHTML = list.map(function (t) {
          return '<button type="button" data-tag="' + tag + '" data-v="' + esc(t) + '">' + esc(k==='fconc'?concentration(t):t) + "</button>";
        }).join("") + (hit.length > list.length
          ? '<div class="sug-more">共 ' + hit.length + ' 个，打字可筛</div>' : "");
        SUG.el = el; SUG.panel = panel;
        placeSug(el, panel);
        panel.classList.add("on");
      }
      if (!el.parentElement.querySelector(".dbtn")) el.addEventListener("focus", draw);
      el.addEventListener("input", function () {
        edited=true;
        if (PK.input === el) closePick();
        draw();
      });
      el.addEventListener("blur", function () {
        SUG.el = null; SUG.panel = null;
        setTimeout(function () { panel.classList.remove("on"); }, 200);
        if (k==='fconc' && !edited) return;
        edited=false;
        var entry=k==='fconc' ? concentration(el.value,'raw') : el.value.trim();
        if (k==='fconc') el.value=concentration(entry);
        if (entry) { pushHist(sk + "." + k, entry); pool = suggestFor(sk, k, o); }
        save(); renderSteps();
      });
      panel.addEventListener("mousedown", function (e) {
        var b = e.target.closest("button"); if (!b) return;
        e.preventDefault();
        el.value = k==='fconc' ? concentration(b.dataset.v) : b.dataset.v; el.classList.add("filled");
        setInputValue(data(),k,b.dataset.v);
        pushHist(sk + "." + k, b.dataset.v);
        pool = suggestFor(sk, k, o);
        panel.classList.remove("on");
        /* index 编号选完要立刻带出序列，不能等下一次重画 */
        recalcAll(sk);
        save(); renderSteps(); updBar(); updGroups();
      });
    });

    // 组织大小：三个数字框组合写回一个字段
    Array.prototype.forEach.call(root.querySelectorAll(".size3"), function (box) {
      var k = box.dataset.sizeKey;
      Array.prototype.forEach.call(box.querySelectorAll(".size-part"), function (el) {
        el.oninput = function () {
          var vals = Array.prototype.map.call(box.querySelectorAll(".size-part"), function (x) { return x.value.trim(); });
          data()[k] = vals.every(function (x) { return x === ""; }) ? "" : vals.join("×");
          box.classList.toggle("filled", vals.every(function (x) { return x !== ""; }));
          recalcAll(sk); renderSteps(); updBar(); save();
        };
      });
    });

    // 日期：整个框任意位置点开自绘日历
    Array.prototype.forEach.call(root.querySelectorAll(".datefield"), function (el) {
      el.dataset.stage = sk;
      el.addEventListener("click", function () { closeTime(); openCal(el); });
      el.addEventListener("focus", function () { closeTime(); openCal(el); });
    });

    // 时间：整个框任意位置点开自绘时间面板
    Array.prototype.forEach.call(root.querySelectorAll(".timefield"), function (el) {
      el.dataset.stage = sk;
      el.addEventListener("click", function () { closeCal(); openTime(el); });
      el.addEventListener("focus", function () { closeCal(); openTime(el); });
    });

    // 下拉框和箭头共用一份候选；可编辑字段打字时再切入联想。
    Array.prototype.forEach.call(root.querySelectorAll(".dbtn"), function (btn) {
      var input = btn.parentElement.querySelector("input");
      btn.dataset.stage = sk;
      if (input && input.hasAttribute("data-pick-open")) input.readOnly = true;
      function show() { closeCal(); closeTime(); openPick(btn); }
      function click(e) {
        if (e.currentTarget === btn) e.preventDefault();
        show();
      }
      [btn, input].forEach(function (el) {
        if (!el) return;
        el.setAttribute("aria-controls", "pickPanel");
        el.setAttribute("aria-expanded", "false");
        el.addEventListener("click", click);
        el.addEventListener("keydown", function (e) {
          if (e.isComposing || !(e.key === "ArrowDown" || (el.readOnly && (e.key === "Enter" || e.key === " ")))) return;
          e.preventDefault(); show();
          (pickPanel().querySelector(".pk-c.on") || pickPanel().querySelector("button")).focus();
        });
      });
    });

    // index 序列：复制整行
    Array.prototype.forEach.call(root.querySelectorAll("[data-copy-seq]"), function (el) {
      el.addEventListener("click", function (e) { e.preventDefault(); copySeq(el); });
    });

    // 文本 / 数字 / 日期 / 文件
    Array.prototype.forEach.call(root.querySelectorAll("input"), function (el) {
      if (el.classList.contains("size-part")) return;
      if (el.classList.contains("dt-part")) return;
      if (el.classList.contains("pfile")) return;
      /* 回收扩增建库那几张表的格子有自己的一套写回（带文库 id），
         这里再写一遍就会写成 k=undefined，把数据污染成「undefined」字段。 */
      if (el.dataset.shLib !== undefined) return;
      if (el.dataset.shKey !== undefined) return;
      var k = el.dataset.k;
      if (el.type === "file") {
        el.onchange = function () {
          var f = el.files && el.files[0]; if (!f) return;
          data()[k] = f.name;
          var fr = new FileReader();
          fr.onload = function () {
            var img = new Image();
            img.onload = function () {
              try {
                var mx = 420, sc = Math.min(1, mx / Math.max(img.width, img.height));
                var c = document.createElement("canvas");
                c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
                c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
                data()[k + "__t"] = c.toDataURL("image/jpeg", .55);
              } catch (e) {}
              save(); render();
            };
            img.onerror = function () { save(); render(); };
            img.src = fr.result;
          };
          fr.readAsDataURL(f);
          save();
        };
        return;
      }
      el.oninput = function () {
        setInputValue(data(),k,el.dataset.timeKind === "datetime" ? el.value.replace("T", " ") : el.value);
        el.classList.toggle("filled", !!el.value.trim());
        syncQuick(root, k, el.value);
        recalcAll(sk);
        updBar(); save();
      };
      el.onchange = function () {
        setInputValue(data(),k,el.value); el.classList.toggle("filled", !!el.value.trim());
        syncQuick(root, k, el.value); recalcAll(sk); renderSteps(); updBar(); save();
      };
    });
    // 桌面端选择器：点按钮才展开候选值，选中后自动收起
    Array.prototype.forEach.call(root.querySelectorAll(".choice-toggle"), function (btn) {
      btn.onclick = function () {
        var field = btn.parentElement;
        var menu = field.querySelector(".choice-menu");
        var opened = field.classList.toggle("open");
        if (opened) {
          Array.prototype.forEach.call(root.querySelectorAll(".choice-field.open"), function (x) {
            if (x !== field) x.classList.remove("open");
          });
          if (menu) menu.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      };
    });

    // 单选 / 多选
    Array.prototype.forEach.call(root.querySelectorAll(".pick"), function (box) {
      var k = box.dataset.k, multi = box.dataset.kinds === "m";
      box.onclick = function (e) {
        var b = e.target.closest(".o"); if (!b) return;
        /* 「更多」只是把收起的选项展开，不当作选中 */
        if (b.dataset.more) { box.classList.add("rest-on"); return; }
        var val = b.dataset.v;
        if(sk==='dissoc' && k==='sort' && sampleLists(OID).received && val!==data()[k]){
          toast('请先在“编辑名称和数量”中撤销分选清单');return;
        }
        if (k.slice(-3) === "__b") {           // p2 的第二组
          var base = k.slice(0, -3);
          data()[base + "__b"] = (data()[base + "__b"] === val) ? "" : val;
          Array.prototype.forEach.call(box.children, function (x) { x.classList.remove("on"); });
          if (data()[base + "__b"]) b.classList.add("on");
        } else if (multi) {
          var arr = String(data()[k] || "").split("|").filter(Boolean);
          var i = arr.indexOf(val);
          if (i >= 0) { arr.splice(i, 1); b.classList.remove("on"); }
          else { arr.push(val); b.classList.add("on"); }
          data()[k] = arr.join("|");
        } else {
          var same = String(data()[k]) === val;
          if(same && sk==='dissoc' && k==='sort')return;
          data()[k] = same ? "" : val;
          /* 同一个字段可能铺成好几组按钮（样本大小：实体/穿刺/液体）。
             高亮要跨组清掉，否则点了液体那组，实体那组还亮着，
             看着像同时选了两个。 */
          Array.prototype.forEach.call(root.querySelectorAll('.pick[data-k="' + k + '"]'), function (bx) {
            Array.prototype.forEach.call(bx.querySelectorAll(".o"), function (x) { x.classList.remove("on"); });
          });
          if (!same) b.classList.add("on");
        }
        /* 「其他」：选上了才展开填具体内容 */
        var ob = root.querySelector('.othbox[data-oth-for="' + k + '"]') ||
                 document.querySelector('.othbox[data-oth-for="' + k + '"]');
        if (ob) {
          var cv0 = String(sdOf(sk)[k] || "");
          var showO = multi ? (cv0.split("|").indexOf("其他") >= 0) : (cv0 === "其他");
          ob.classList.toggle("off", !showO);
          if (showO) { setTimeout(function () { ob.focus(); }, 30); }
          else { ob.value = ""; sdOf(sk)[k + "__oth"] = ""; ob.classList.remove("filled"); }
        }
        var field = box.closest(".choice-field");
        if (field) {
          var cv = field.querySelector(".choice-value");
          if (cv) cv.textContent = sdOf(sk)[k] || "未选择";
          field.classList.toggle("has-value", !!sdOf(sk)[k]);
          field.classList.remove("open");
        }
        recalcAll(sk); renderSteps(); updBar(); updGroups(); save();
        /* 条件字段先就地显隐：订单表单在弹层里，调 render() 不会重画它 */
        applyWhen(root, sk);
        if (sk === "order" && k === "seqmode" && String(data()[k]) === "不测序") {
          data().seqamount = "";
          var amt = root.querySelector('input[data-k="seqamount"]');
          if (amt) { amt.value = ""; amt.classList.remove("filled"); }
        }
        if (dependents(sk, k) || (sk==='dissoc' && k==='sort')) {
          render();
          if (String(data()[k]) === "不合格") toast("已展开「不合格原因」");
          else if (k === "phix" && String(data()[k]) === "是") toast("已展开「PhiX比例」");
        }
      };
    });
    // 快捷块
    Array.prototype.forEach.call(root.querySelectorAll(".quick"), function (box) {
      var k = box.dataset.k, mode = box.dataset.kinds;
      box.onclick = function (e) {
        var b = e.target.closest(".q"); if (!b) return;
        if (mode === "d" && k === "dt") {
          var dnow = new Date(), dtRow = root.querySelector('.dtrow[data-k="dt"]');
          var dtD = dtRow ? dtRow.querySelector('.dt-part[data-part="d"]') : null;
          var dtT = dtRow ? dtRow.querySelector('.dt-part[data-part="t"]') : null;
          var cdt = String(sdOf(sk)["dt"] || ""), cd = cdt.slice(0, 10), ct = cdt.slice(11, 16);
          if (b.dataset.v === "现在") {
            ct = d2(dnow.getHours()) + ":" + d2(dnow.getMinutes());
          } else {
            var offd = { "今天": 0, "昨天": -1, "前天": -2, "明天": 1 }[b.dataset.v];
            if (offd === undefined) return;
            dnow.setDate(dnow.getDate() + offd);
            cd = dnow.getFullYear() + "-" + d2(dnow.getMonth() + 1) + "-" + d2(dnow.getDate());
          }
          sdOf(sk)["dt"] = (cd + (cd && ct ? " " : "") + ct).trim();
          paintPicker(dtD, cd, "选择日期");
          paintPicker(dtT, ct, "时间");
          syncSame(sk);
          renderSteps(); updBar(); save();
          return;
        }
        if (mode === "d") {
          var t = formNow(sk,k), val;
          if (b.dataset.v === "现在") {
            val = d2(t.getHours()) + ":" + d2(t.getMinutes());
          } else {
            var off = { "今天": 0, "昨天": -1, "前天": -2, "明天": 1 }[b.dataset.v];
            if (off === undefined) return;
            t.setDate(t.getDate() + off);
            val = t.getFullYear() + "-" + d2(t.getMonth() + 1) + "-" + d2(t.getDate());
            if (k === "dt") val += "T" + d2(t.getHours()) + ":" + d2(t.getMinutes());
          }
          data()[k] = val.replace("T", " ");
          var inp = root.querySelector('.picker[data-k="' + k + '"], input[data-k="' + k + '"]');
          if (inp && inp.classList.contains("picker")) paintPicker(inp, val, "点击选择日期");
          else if (inp) { inp.value = val; inp.classList.add("filled"); }
          syncSame(sk);
          renderSteps(); updBar(); save();
          return;
        }
        var v = b.dataset.v, same = String(data()[k]) === String(v);
        data()[k] = same ? "" : v;
        var inp2 = root.querySelector('input[data-k="' + k + '"]');
        if (inp2) { inp2.value = data()[k]; inp2.classList.toggle("filled", !!data()[k]); }
        Array.prototype.forEach.call(box.children, function (x) { x.classList.remove("on"); });
        if (!same) b.classList.add("on");
        recalcAll(sk); renderSteps(); updBar(); updGroups(); save();
      };
    });
    // 联想
    Array.prototype.forEach.call(root.querySelectorAll(".sug"), function (box) {
      var k = box.dataset.k;
      box.onclick = function (e) {
        var b = e.target.closest(".s"); if (!b) return;
        data()[k] = b.dataset.v;
        var inp = root.querySelector('input[data-k="' + k + '"]');
        if (inp) { inp.value = b.dataset.v; inp.classList.add("filled"); }
        Array.prototype.forEach.call(box.children, function (x) { x.classList.remove("hit"); });
        b.classList.add("hit");
        renderSteps(); updBar(); save();
      };
    });
  }
  function syncQuick(root, k, v) {
    var box = root.querySelector('.quick[data-k="' + k + '"]'); if (!box) return;
    Array.prototype.forEach.call(box.children, function (x) {
      x.classList.toggle("on", String(x.dataset.v) === String(v));
    });
  }
  /* 序列框随「种类 / 编号」变化重画 */
  function refreshSeq(sk) {
    var d = sdOf(sk);
    var s = S.filter(function (x) { return x.k === sk; })[0];
    if (!s) return;
    s.pg.forEach(function (g) {
      g.f.forEach(function (a) {
        if (a[2] !== "idxseq") return;
        var el = $("ro_" + sk + "_" + a[0]); if (!el) return;
        el.innerHTML = seqBox(d.idxkind, d.idx, "idx");
      });
    });
  }
  function recalcAll(sk,displayOnly) {
    refreshSeq(sk);
    var d = sdOf(sk);
    var s = S.filter(function (x) { return x.k === sk; })[0];
    if (!s) return;
    s.pg.forEach(function (g) {
      g.f.forEach(function (a) {
        if (a[2] !== "auto") return;
        var k = a[0], o = a[3] || {};
        var el = $("ro_" + sk + "_" + k); if (!el) return;
        var out = CALC(sk, k);
        el.innerHTML = (esc(out) || "待算") +
          (o.u ? '<span class="unit">' + esc(o.u) + "</span>" : "") +
          '<span class="u">' + esc(o.c || labelCalc(sk, k)) + "</span>";
        if (!displayOnly) d["__" + k] = out;
      });
    });
  }
  function labelCalc(sk, k) {
    var s = S.filter(function (x) { return x.k === sk; })[0];
    var r = "";
    s.pg.forEach(function (p) { p.f.forEach(function (a) { if (a[0] === k) r = (a[3] || {}).calc || ""; }); });
    return r;
  }

  /* 字段状态取存储值，不把自动带出计为人工已填 */
  function updateFieldStates() {
    var cur = pages[pi], sk = S[cur.si].k, d = sdOf(sk);
    Array.prototype.forEach.call(document.querySelectorAll('.pg.on .f[data-field]'), function (f) {
      if (f.classList.contains('is-auto')) return;
      var k = f.dataset.field, slot=f.querySelector('[data-photo-key]');
      var val = slot ? photoRef(sampleData(OID,CUR,slot.dataset.photoStage),k) : d[k];
      var has = val !== undefined && String(val).trim() !== '';
      var partial = k === 'store' && has && (!String(d[k + '__b'] || '').trim() || !String(d[k + '__c'] || '').trim());
      if (partial) has = false;
      f.classList.toggle('is-done', has);
      f.classList.toggle('is-empty', !has);
      var input = f.querySelector('.inp[data-k="' + k + '"]');
      if (input) input.classList.toggle('filled', has);
      var sizeBox = f.querySelector('.size3');
      if (sizeBox) sizeBox.classList.toggle('filled', has);
    });
  }

  /* ===== 底栏 ===== */
  /* 保存、确认完成、切换阶段各自保持固定含义。 */
  /* 底栏现在只剩一条状态文字：保存和确认都在表单末尾，
     阶段切换在左栏点，翻页按钮已经不需要了。 */
  function setBarBtns() {
    var list = (VIEW === "list"), other = (PANEL !== "lab");
    var bl = $("bList");
    if (bl) bl.style.display = (!list && !other) ? "" : "none";
  }
  function commitStage() {
    if (VIEW !== "fill") return;
    var si = pages[pi].si;
    if (S[si].k === "lib") {
      toast("请分别确认扩增完成和建库完成");
      return;
    }
    if (S[si].k === "order") return;
    confirmCompletion(S[si].k, S[si].k);
  }
  /* 按指定样本算这一段的必填缺失，不动当前选中的样本 */
  function missOfSample(sk, sm) {
    var st = S.filter(function (x) { return x.k === sk; })[0];
    if (!st || !sm) return [];
    var d = Object.assign({}, (D[sm.id] || {})[sk], (ORD[sm.oid] || {})[sk]);
    var miss = [];
    st.pg.forEach(function (g) {
      g.f.forEach(function (a) {
        var k = a[0], kind = a[2], opt = a[3] || {};
        if (kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" ||
            kind === "idxseq" || kind === "same" || kind === "cust") return;
        if (opt.rq === false) return;
        if (opt.when && !whenHit(String(d[opt.when[0]] || ""), opt.when[1])) return;
        var v = d[k];
        if (kind === "p2") {
          if (!String(v || "").trim() || !String(d[k + "__b"] || "").trim()) miss.push(a[1]);
          return;
        }
        if (v === undefined || v === null || String(v).trim() === "") miss.push(a[1]);
      });
    });
    return miss;
  }

  /* 按样本标状态，不依赖当前选中的是谁 */
  function markStageOf(sampleId, sk, state) {
    var sm = SAMPLES.filter(function (x) { return x.id === sampleId; })[0];
    if (!sm) return;
    sm.st = sm.st || {};
    var st = sm.st[sk] || (sm.st[sk] = {});
    st.state = state;
    st.at = nowStr(sk);
    var d = (D[sampleId] || {})[sk] || {};
    st.by = st.by || (sk === "recv" ? (d.entry || d.recver || "") : (d.op || "")) || "实验员";
    sm.at = st.at;
  }

  // 执行结果必须逐行明确登记，不能走普通缺项的「仍确认」。
  function loadResultsReady(rows) {
    if (!rows.length) { toast('暂无已安排的样品'); return false; }
    var missing=rows.find(sm=>!['合格','不合格'].includes(D[sm.id]?.load?.qc2));
    if (!missing) return true;
    if (CUR!==missing.id) { CUR=missing.id; render(); }
    $('pager').querySelector('[data-field="qc2"]')?.scrollIntoView({block:'center'});
    toast(rowName(missing,'load')+'：请选择上机结果');
    return false;
  }

  /* 整段确认：前序按原样本，后序按当前计划中的执行行。 */
  function confirmStageAll() {
    if (VIEW !== "fill") return;
    var si = pages[pi].si, sk = S[si].k;
    if (sk === "order") return;
    if (sk === "lib") { toast("请分别确认扩增完成和建库完成"); return; }
    var oid=OID, mine = runStage(sk) ? stageSamples(oid,sk) : samplesOf(oid);
    if (!mine.length) { toast("这张单还没有样品"); return; }
    if (sk==='load' && !loadResultsReady(mine)) return;
    if(F.previewFlow && sk==='dissoc' && isSorting(sdOf(sk).sort) && !sampleLists(OID).received && !mine.some(s=>s.st?.dissoc?.review)){
      openSamples(sk,true).catch(()=>toast('未能打开样本清单，请刷新重试'));return;
    }

    if (sk==='dissoc' && !gradesReady(mine)) return;
    var rows = stageSamples(OID,sk).map(function (sm) { return { sm: sm, miss: missOfSample(sk, sm) }; });
    var bad = rows.filter(function (r) { return r.miss.length; });
    var name = completionName(sk);

    var h = '<h3>确认' + esc(name) + '完成</h3>' +
      '<p class="completion-note">本单 ' + rows.length + ' 个样品一起确认。</p>';
    if (bad.length) {
      h += '<div class="miss"><div class="mt">' + bad.length + ' 个样品还有必填项</div>' +
        '<div class="ml">' + bad.map(function (r) {
          return esc(rowName(r.sm,sk) || "未命名") + "（" + r.miss.length + " 项）";
        }).join("、") + '</div><p>仍可确认，缺的项以后还能补。</p></div>';
    } else {
      h += '<p class="completion-note">全部样品都已填完。</p>';
    }
    h += '<div class="acts"><button class="btn" id="shClose" type="button">继续填写</button>' +
      '<button class="btn pri" id="shOk" type="button">' + (bad.length ? "仍确认" : "确认") + '</button></div>';
    $("shIn").innerHTML = h;
    $("sheet").classList.add("on");
    $("shClose").onclick = function () { $("sheet").classList.remove("on"); };
    $("shOk").onclick = function () {
      $("sheet").classList.remove("on");
      var current=runStage(sk) ? stageSamples(OID,sk) : samplesOf(OID);
      if (conflictBlocked || OID!==oid || sk!==S[pages[pi].si].k || current.length!==mine.length ||
          current.some((sm,i)=>sm.id!==mine[i].id || sm.runName!==mine[i].runName)) {
        toast('记录有更新，请重新核对'); return;
      }
      if (sk==='load' && !loadResultsReady(current)) return;
      if (sk==='dissoc' && !gradesReady(current)) return;
      var operation = ++operationSequence;
      var keepCur = CUR;
      /* 已逐管检查四项；整单提交与单管提交走同一审核规则。 */
      var opOrd = (ORD[OID] || {}).order || {};
      current.forEach(function (sm) {
        if ((runStage(sk) && stageComplete(sm,sk)) || (sk==='dissoc' && reviewLocked(sm))) return;
        if (sk !== "dissoc") { markStageOf(sm.id, sk, "已提交"); return; }
        var dd = (D[sm.id] || {}).dissoc || {};
        var who = String(dd.op || ME || "").trim();
        var g = calcGrade(dd, opOrd);
        var need = GRADE_RULES.needsReview(g);
        markStageOf(sm.id, sk, need ? "待审核" : "已提交");
        sm.st.dissoc.submittedById = labViewer?.id || '';
        sm.st.dissoc.review = need
          ? { state: "pending", by: who || "实验员", at: nowStr(), grade: g.g || "" }
          : { state: "passed", by: who || "实验员", at: nowStr(), grade: "A", auto: true };
      });
      CUR = keepCur;
      save(); renderSteps(); updGroups(); updBar();
      /* 确认之后必须重绘整页。
         只刷进度条的话，页面上还是那张可编辑的表单，
         底部「保存 / 确认」留在原地，看着像没交上去，人会再点一次。
         状态其实已经写成「已提交 / 待审核」，重绘一次自然就落到只读。 */
      render();
      clearTimeout(saveTimer);
      push(function (ok) {
        if (ok) refreshAfterSubmission(sk);
        else renderSteps();
        if (operation === operationSequence) {
          var waiting=sk==='dissoc' ? samplesOf(oid).filter(pendingGrade).length : 0;
          toast(ok
            ? (waiting ? '已提交，本单 '+waiting+' 份待审核' : "已确认 " + rows.length + " 个样品的" + name)
            : "确认没保存成功，看左上角提示");
        }
      });
    };
  }

  function morePanel() {
    var filling = VIEW === "fill" && PANEL === "lab";
    var h = '<h3>更多</h3><div class="rv">' +
      '<button class="mrow" type="button" id="mExp">导出数据</button>' +
      (filling ? '<button class="mrow" type="button" id="mBack">返回订单列表</button>' : '') +
      '</div><div class="acts"><button class="btn" id="mClose" type="button">关闭</button></div>';
    $("shIn").innerHTML = h;
    $("sheet").classList.add("on");
    $("mClose").onclick = function () { $("sheet").classList.remove("on"); };
    $("mExp").onclick = function () { exportPanel(); };
    if ($("mBack")) $("mBack").onclick = function () { $("sheet").classList.remove("on"); backToList(); };
  }
  function updBar() {
    var bl = $("bList");
    if (PANEL !== "lab") {
      var pend = SAMPLES.filter(function (s) { return !s.contract; }).length;
      $("meta").innerHTML = "<b>" + esc(panelName()) + "</b> " +
        (PANEL === "fin" ? "待匹配 " + pend + "/" + SAMPLES.length : SAMPLES.length + " 个样本");
      $("chip").textContent = panelName() + "视图";
      $("chip").className = "chip";
      setBarBtns();
      return;
    }
    if (VIEW === "list") {
      /* 列表页底栏没有需要操作的按钮，整条留空即可 */
      $("meta").innerHTML = "";
      $("chip").textContent = "";
      $("chip").className = "chip";
      setBarBtns();
      return;
    }
    setBarBtns();
    updateFieldStates();
    updGroups();
    var cur = pages[pi], s = S[cur.si], pr = prog(cur.si);
    /* 阶段名、必填数、第几阶段在页头已经写了一遍，底栏不再重复；
       只在真有缺项时给一个跳转入口，其余留空。 */
    $("meta").innerHTML = pr.done < pr.tot && (!runStage(s.k) || stageSubject(s.k))
      ? '<button type="button" class="missing-link" data-jump-missing>查看 ' +
        (pr.tot - pr.done) + " 项缺项</button>"
      : "";
    var od2 = ORDERS.filter(function (x) { return x.id === OID; })[0];
    var ono = od2 ? od2.no : "";
    $("chip").textContent = ono || "未选择订单";
    $("chip").className = "chip" + (ono ? "" : " empty");
    var rs = $("railSample");
    if (rs) rs.textContent = ono || "未选择订单";
  }

  /* 真正滚动的是内层 .pg，不是外层的 pager：
     原来复位 pager 等于没动，所以换阶段后还停在上一个阶段的位置。 */
  var SCROLL_TOP_NEXT = false;

  function go(n) {
    if (n < 0 || n >= pages.length) return;
    pi = n;
    SCROLL_TOP_NEXT = true;
    render();
  }

  /* ===== 提交 ===== */
  function confirmCompletion(key, sk, reviewed) {
    if (runStage(sk) && !stageSamples(OID,sk).some(sm=>sm.id===CUR)) return;
    if (sk==='load' && !loadResultsReady([curSample()])) return;
    if (!reviewed) {
      if(completionPreparing)return;
      if(conflictBlocked){collaborationNotice('请先处理保存冲突，再确认完成。','核对当前填写',function(){resolveChanges();});return;}
      completionPreparing=true;
      var requestedSample=CUR,requestedOrder=OID,requestedLibrary=libraryStage(sk)?selectedLibrary().id:'';
      push(function(ok){
        if(!ok){completionPreparing=false;return;}
        resolveChanges(null,function(){
          completionPreparing=false;
          if(CUR!==requestedSample||OID!==requestedOrder||(requestedLibrary&&selectedLibrary().id!==requestedLibrary)){toast('页面已切换，请重新确认');return;}
          confirmCompletion(key,sk,true);
        });
        // Retrieval failures and unresolved conflicts leave completion unconfirmed.
        completionPreparing=false;
      });return;
    }
    var subject=stageSubject(sk), previous=subject && subject.st && subject.st[key];
    if (libraryStage(sk) && previous && ['failed','cancelled'].indexOf(previous.state)>=0) {
      toast('本次记录已结束，请先在实验记录中开始新的尝试');libraryHistoryDialog();return;
    }
    var s = S.filter(function (x) { return x.k === sk; })[0], d = sdOf(sk);
    if (key==='dissoc' && !gradesReady([subject])) return;
    var name = completionName(key), sampleId = CUR, orderId = OID, libraryId = libraryStage(sk) ? selectedLibrary().id : "";
    var reviewScope={orderId:orderId,sampleId:sampleId,libraryId:libraryId,stage:key};
    var checkedToken=window.OaCollaboration.reviewToken(lastRemote,reviewScope);
    var groups = s.pg.filter(function (p) {
      if (key === "amplification" || key === "library_prep") {
        return librarySection(p) === key;
      }
      return true;
    });
    var fields = [];
    groups.forEach(function (p) { fields = fields.concat(p.f); });
    var miss = grpStat(sk, fields).miss;
    var sm = curSample();
    var h = '<h3>确认' + esc(name) + '完成</h3><p class="completion-note">当前样品：' +
      esc(rowName(sm,sk) || "未命名样品") + (libraryId ? '；当前文库：' + esc(selectedLibrary().no) : '') + '。</p>' +
      '<p class="completion-note">' + (libraryId
        ? '本次只确认此文库的' + esc(name) + '完成，其他文库的完成状态不变；操作信息和实验数据均按当前文库保存。'
        : '本次确认当前样品的' + esc(name) + '完成，无需逐文库重复确认；标注“整批共用”的字段仍在本订单内共用。') +
      '订单对应节点在全部相关样品及文库完成后显示已完成。</p>';
    groups.forEach(function (p) {
      var rows = "";
      p.f.forEach(function (a) {
        var k = a[0], kind = a[2], o = a[3] || {};
        if (o.when && !vis(sk, a)) return;
        var v = d[k];
        if (k==='fconc') v=concentration(v);
        if (kind === 'grade') v = calcGrade(d).g;
        if (kind === "auto" || kind === "gen") v = d["__" + k] || d[k];
        if (v === undefined || String(v).trim() === "") {
          return;
        }
        rows += '<div class="r"><span class="k">' + esc(a[1]) + '</span><span class="v">' + esc(v) +
                (o.u ? " " + esc(o.u) : "") + "</span></div>";
      });
      var groupName = String(p.n);
      if (libraryId) {
        groupName = groupName.replace('一起填', '操作信息').replace('逐管填', '实验数据') + '（' + selectedLibrary().no + '）';
      } else {
        groupName = groupName.replace('一起填', '整批共用').replace('逐管填', '当前样品');
      }
      if (rows) h += '<div class="rv"><div class="rh">' + esc(groupName) + "</div>" + rows + "</div>";
    });
    if (miss.length) {
      h += '<div class="miss"><div class="mt">还差 ' + miss.length + ' 项必填</div><div class="ml">' +
          esc(miss.join("、")) + '</div><p>请核对后补填；本版仍允许在缺项时确认完成。</p></div>';
    }
    h += '<div class="acts"><button class="btn" id="shClose" type="button">继续填写</button>' +
         '<button class="btn pri" id="shOk" type="button">' + (miss.length ? "仍确认完成并保存" : "确认完成并保存") + "</button></div>";
    $("shIn").innerHTML = h;
    $("sheet").classList.add("on");
    $("shClose").onclick = function () { $("sheet").classList.remove("on"); };
    $("shOk").onclick = function () {
      $("sheet").classList.remove("on");
      if (CUR !== sampleId || OID !== orderId || (libraryId && selectedLibrary().id !== libraryId)) { toast("当前样本或文库已切换，请重新核对"); return; }
      if (sk==='load' && !loadResultsReady([curSample()])) return;
      if (key==='dissoc' && !gradesReady([curSample()])) return;
      pendingCompletion={check:{scope:reviewScope,token:checkedToken},previous:subject.st&&subject.st[key]?JSON.parse(JSON.stringify(subject.st[key])):null};
      var commitState = "";
      if (key === "dissoc" && !libraryStage(sk)) {
        var dd0 = sdOf(sk);
        var who0 = String(dd0.op || ME || "").trim();
        var g0 = calcGrade(dd0, (ORD[OID] || {}).order || {});
        var need0 = GRADE_RULES.needsReview(g0);
        subject.st = subject.st || {};
        subject.st.dissoc = subject.st.dissoc || {};
        subject.st.dissoc.submittedById = labViewer?.id || '';
        subject.st.dissoc.review = need0
          ? { state: "pending", by: who0 || "实验员", at: nowStr(), grade: g0.g || "" }
          : { state: "passed", by: who0 || "实验员", at: nowStr(), grade: "A", auto: true };
        if (need0) commitState = "待审核";
      }
      persistStageCompletion(key, sk, miss.length, null, commitState);
    };
  }

  /* ===== 导出 ===== */

  /* ===== 存档单：订单信息 / 收样 / 组织解离 / 上机 / 建库 / 测序 ===== */
  var ARCH_KEYS = ["order", "recv", "dissoc", "load", "lib", "seq"];

  /* 自动带出 / 跨阶段带出的值，存档时现算一遍，不依赖存储里有没有 */
  function archDerive(sk, key, dOrd, dSample) {
    if (sk === "recv" && key === "temp") {
      return SHIP_TEMP[dOrd.ship] || "";
    }
    if (sk === "dissoc" && key === "enz") {
      var kits = F.dissocKits || [];
      for (var i = 0; i < kits.length; i++) { if (kits[i].n === dOrd.kit) return kits[i].enz || ""; }
      return "";
    }
    if (sk === "load" && key === "kittype2") {
      return dOrd.kittype || "";
    }
    if (sk === "dissoc" && key === "ftotal") {
      var v = liveTotal(dSample);
      return v ? fmt(v) : "";
    }
    if (sk === "recv" && key === "total") {
      var t = num(dSample.vol) * num(dSample.conc);
      return t ? fmt(t) : "";
    }
    return "";
  }

  function archVal(d, a, sk, dOrd, dSample) {
    var k = a[0], kind = a[2];
    if (kind === "p2") {
      return [d[k], d[k + "__b"], d[k + "__c"]].filter(function (x) {
        return x !== undefined && String(x).trim() !== "";
      }).map(function (x) { return String(x).trim(); }).join(" · ");
    }
    var v;
    if (kind === "auto" || kind === "link") {
      v = archDerive(sk, k, dOrd || {}, dSample || {}) || d["__" + k] || d[k];
    } else {
      v = d[k];
    }
    if (v === undefined || String(v).trim() === "") return "";
    /* 多选值是竖线分隔的，存档单里要换成顿号 */
    var out = String(v).trim().split("|").filter(Boolean).join("、");
    var ov = d[k + "__oth"];
    if (ov && String(ov).trim()) out += "（" + String(ov).trim() + "）";
    return out;
  }

  function archModel(oid) {
    var od = ORDERS.filter(function (x) { return x.id === oid; })[0] || { id: oid, no: "" };
    var secs = [];
    ARCH_KEYS.forEach(function (sk) {
      var list = stageSamples(oid,sk);
      var s = S.filter(function (x) { return x.k === sk; })[0];
      if (!s) return;
      var shared = [], per = [], individual = (sk === 'lib' || sk === 'seq') && list.some(function (sm) { return librariesOf(sm.id).length; });
      s.pg.forEach(function (g) {
        g.f.forEach(function (a) {
          var splitDay=a[0]===operationField(sk) && list.some(sm=>D[sm.id]?.[sk]?.operationDay);
          (isPer(a) || splitDay ? per : shared).push(a);
        });
      });
      var dOrd = (ORD[oid] || {})[sk] || {};
      var rows = [];
      shared.forEach(function (a) {
        var v = archVal(dOrd, a, sk, dOrd, {});
        if (v) rows.push([a[1], v]);
      });
      var cols = [];
      list.forEach(function (sm) {
        var libs = individual ? librariesOf(sm.id) : [];
        (libs.length ? libs : [null]).forEach(function (lib) {
          var d = lib ? libraryView(lib,sk) : sampleData(oid,sm.id,sk);
          var source = lib ? d : Object.assign({}, dOrd, d);
          cols.push({name:(rowName(sm,sk) || '未命名样本') + (lib ? ' · ' + lib.no : ''),cells:per.map(function (a) {
            if (a[3] && a[3].when && !visWith(a,source,d)) return '';
            if (sk === 'load' && a[0] === 'seqno' && librariesOf(sm.id).length) return librariesOf(sm.id).map(function(l){return l.no;}).join('、');
            var v=exportVal(sk,a,source,d,oid,sm);
            return a[0]==='fconc' ? concentration(v) : v;
          })});
        });
      });
      secs.push({ name: s.n, rows: rows, perNames: per.map(function (a) { return a[1]; }), cols: cols });
    });
    return { no: od.no || "未命名订单", at: nowStr(), sections: secs };
  }

  var ARCH_CSS = [
    '*{box-sizing:border-box}',
    'body{margin:0;padding:0;background:#fff;color:#12100d;',
    'font-family:"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif;font-size:12px;line-height:1.7}',
    '.wrap{max-width:190mm;margin:0 auto;padding:14mm 0}',
    'h1{font-size:19px;margin:0;font-weight:700}',
    '.hd{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;',
    'padding-bottom:9px;border-bottom:1.6px solid #12100d;margin-bottom:16px}',
    '.hd .no{font-size:15px;font-weight:700;font-variant-numeric:tabular-nums}',
    '.hd .tm{margin-left:auto;font-size:10.5px;color:#6d6a63}',
    'h2{font-size:13.5px;margin:18px 0 9px;padding-bottom:5px;font-weight:700;',
    'border-bottom:1px solid #cfd8d3;display:flex;align-items:baseline;gap:7px}',
    'h2 .k{font-size:10.5px;color:#8f8a80;font-weight:400}',
    '.kv{display:grid;grid-template-columns:32% 68%;border:1px solid #dfe5e1;border-bottom:0}',
    '.kv>div{padding:5px 8px;border-bottom:1px solid #dfe5e1;font-size:11.5px;word-break:break-word}',
    '.kv>div:nth-child(odd){background:#fbfdfc;color:#3b3833}',
    'table{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:2px}',
    'th,td{border:1px solid #dfe5e1;padding:5px 8px;text-align:left;vertical-align:top;',
    'font-size:11.5px;word-break:break-word}',
    'th{background:#f4f7f5;font-weight:600;color:#3b3833}',
    'td.f{width:30%;color:#3b3833;background:#fbfdfc}',
    'td.e{color:#c2c8c4}',
    '.ft{margin-top:18px;padding-top:9px;border-top:1px solid #dfe5e1;font-size:10.5px;color:#8f8a80;',
    'display:flex;gap:14px;flex-wrap:wrap}',
    '.pr{position:fixed;right:16px;bottom:16px;border:0;border-radius:9px;background:#1d5b45;color:#fff;',
    'padding:11px 18px;font-size:13.5px;font-weight:600;cursor:pointer;font-family:inherit}',
    '@page{size:A4;margin:12mm}',
    '@media print{.pr{display:none}.wrap{padding:0;max-width:none}',
    'h2{break-after:avoid}tr{break-inside:avoid}}'
  ].join("");

  function archHTML(oid) {
    var m = archModel(oid);
    var h = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>实验记录存档单 · ' + esc(m.no) + "</title>" +
      "<style>" + ARCH_CSS + "</style></head><body><div class=\"wrap\">" +
      '<div class="hd"><h1>实验记录存档单</h1><span class="no">' + esc(m.no) + "</span>" +
      '<span class="tm">导出 ' + esc(m.at) + "</span></div>";

    m.sections.forEach(function (sec, si) {
      var note = si === 0 ? "客户填写" : "";
      h += "<h2>" + esc(sec.name) + (note ? '<span class="k">' + note + "</span>" : "") + "</h2>";
      if (sec.rows.length) {
        h += '<div class="kv">';
        sec.rows.forEach(function (r) {
          h += "<div>" + esc(r[0]) + "</div><div>" + esc(r[1]) + "</div>";
        });
        h += "</div>";
      }
      if (sec.perNames.length && sec.cols.length) {
        h += "<table><tr><th>字段</th>";
        sec.cols.forEach(function (c) { h += "<th>" + esc(c.name) + "</th>"; });
        h += "</tr>";
        sec.perNames.forEach(function (nm, fi) {
          h += '<tr><td class="f">' + esc(nm) + "</td>";
          sec.cols.forEach(function (c) {
            var v = c.cells[fi];
            h += v ? "<td>" + esc(v) + "</td>" : '<td class="e">—</td>';
          });
          h += "</tr>";
        });
        h += "</table>";
      }
      if (!sec.rows.length && !sec.perNames.length) {
        h += '<p class="e">这一阶段还没有内容。</p>';
      }
    });

    h += '<div class="ft"><span>云准科技 · 实验记录存档单</span><span>导出时间 ' + esc(m.at) +
      "</span></div></div>" +
      '<button class="pr" type="button" onclick="window.print()">打印 / 存为 PDF</button>' +
      "</body></html>";
    return h;
  }

  function openArchive(oid) {
    if (!oid) { toast("先选一个订单"); return; }
    var h = archHTML(oid);
    var w = null;
    try { w = window.open("", "_blank"); } catch (e) {}
    if (w && w.document) {
      w.document.open(); w.document.write(h); w.document.close();
      return;
    }
    /* 弹窗被拦就退回下载 */
    dl(h, "实验记录存档单-" + oid + ".html", "text/html");
  }

  /* ===== 按订单导出：把该单的全部字段导成一张表 ===== */

  /* 带指定数据的条件判断。页面上的 vis 用的是「当前样本」，
     导出别的样本时不能用它。 */
  function visWith(f, dOrd, dSm) {
    var w = f[3] && f[3].when;
    if (!w) return true;
    var raw = (dSm[w[0]] !== undefined && String(dSm[w[0]]).trim() !== "")
      ? dSm[w[0]] : (dOrd[w[0]] || "");
    return whenHit(String(raw), w[1]);
  }

  /* 同源字段（入库日期跟着送达日期走）在导出时现算 */
  function sameWith(o, d) {
    var dv = String(d[o.from] || "").trim();
    var tv = o.from2 ? String(d[o.from2] || "").trim() : "";
    var md = dv.match(/^(\d{4}-\d{2}-\d{2})(?:[\sT]+(\d{1,2}:\d{2}))?/);
    var dpart = md ? md[1] : "";
    var tpart = (md && md[2]) ? md[2]
      : (((tv.match(/(\d{1,2}:\d{2})/) || [])[1]) || ((dv.match(/(\d{1,2}:\d{2})/) || [])[1]) || "");
    if (o.fmt === "date") return dpart;
    if (o.fmt === "time") return tpart;
    if (o.fmt === "datetime") return (dpart + (dpart && tpart ? " " : "") + tpart).trim();
    return dv;
  }

  /* 自动算的值：和页面上 CALC 的算法保持一致，但数据由参数传进来 */
  function exportCalc(sk, key, dOrd, dSm) {
    /* 导出和页面显示必须同一口径。上机细胞数是固定值，
       页面上显示 2，导出里空着，拿到表格的人会以为漏填了。 */
    if (sk === "load" && key === "cellnum") return LOAD_CELL_FIXED;
    if (sk === "recv" && key === "temp") return SHIP_TEMP[dOrd.ship] || "";
    if (sk === "dissoc" && key === "enz") {
      var kits = F.dissocKits || [];
      for (var i = 0; i < kits.length; i++) {
        if (kits[i].n === dOrd.kit) return kits[i].enz || "";
      }
      return "";
    }
    var v = "";
    if (sk === "recv" && key === "total") v = num(dSm.vol) * num(dSm.conc);
    else if (sk === "dissoc" && key === "ftotal") v = liveTotal(dSm);
    else if (sk === "lib" && key === "cdnat") v = num(dSm.cdna) * num(dSm.cdnv);
    else if (sk === "lib" && key === "libtotal") v = num(dSm.libc) * num(dSm.libv);
    else return "";
    return v ? fmt(v) : "";
  }

  /* 一个字段的值。规则和页面上显示的一致，多选换成顿号。 */
  function exportVal(sk, a, dOrd, dSm, oid, sm) {
    var k = a[0], kind = a[2], o = a[3] || {};
    if (kind==='grade') return shownGrade(sm);
    if (k===operationField(sk)) return ownOperationDay(dSm,k) || dOrd[k] || '';
    var d = isPer(a) ? dSm : dOrd;
    if (kind === "p2") {
      return [d[k], d[k + "__b"], d[k + "__c"]].filter(function (x) {
        return x !== undefined && String(x).trim() !== "";
      }).map(function (x) { return String(x).trim(); }).join(" · ");
    }
    if (kind === "idxseq") {
      var got = idxSeqOf(d.idxkind, d.idx);
      if (!got) return "";
      return got.vals.map(function (v, i) {
        return (got.labels[i] || ("序列 " + (i + 1))) + " " + v;
      }).join(" · ");
    }
    var v;
    if (kind === "fix") v = o.v || "";
    else if (kind === "same") v = sameWith(o, d);
    else if (kind === "auto") v = exportCalc(sk, k, dOrd, dSm);
    else if (kind === "link") {
      var seg = String(o.from || "").split(".");
      v = seg.length > 1 ? ((((ORD[oid] || {})[seg[0]]) || {})[seg[1]] || "") : "";
    } else v = d[k];
    if (v === undefined || v === null || String(v).trim() === "") return "";
    var out = String(v).trim().split("|").filter(Boolean).join("、");
    /* 选了「其他」时，后面手填的内容存在 __oth */
    var ov = d[k + "__oth"];
    if (ov && String(ov).trim()) out += "（" + String(ov).trim() + "）";
    return out;
  }

  /* 导出的列：五个阶段、全部字段。同阶段内重名的补上分组名。 */
  function orderCols() {
    var cols = [], seen = {};
    S.forEach(function (s) {
      s.pg.forEach(function (g) {
        g.f.forEach(function (a) {
          var nm = s.n + "·" + a[1];
          if (seen[nm]) nm = s.n + "·" + g.n + "·" + a[1];
          seen[nm] = 1;
          cols.push({ sk: s.k, nm: nm, per: isPer(a), a: a });
        });
      });
    });
    return cols;
  }

  /* 一行一个样本，列是全字段。没样本时也出一行，订单级字段照样能导。 */
  function orderCsv(oid) {
    var od = ORDERS.filter(function (x) { return x.id === oid; })[0] || { id: oid, no: "" };
    var list = orderRows(oid).filter(sm=>!sm.sourceSampleId || !sm.loadExcluded);
    var cols = orderCols();
    var sorted=sampleLists(oid).received;
    var planned=list.some(sm=>sm.runName);
    var rows = [["订单号", "样本名称", "文库编号"].concat(planned?['执行名称']:[],sorted?['实收来源']:[],cols.map(function (c) { return c.nm; }))];

    (list.length ? list : [null]).forEach(function (sm) {
      var libs = sm && !sm.loadExcluded ? librariesOf(sm.id) : [];
      (libs.length ? libs : [null]).forEach(function (lib) {
        var row = [od.no || "", sm ? (sourceSample(sm)?.name || "未命名样本") : "", lib ? lib.no : ""];
        if(planned)row.push(sm?.runName || '');
        if(sorted)row.push(sorted.find(s=>s.id===sm?.sourceId)?.name || '');
        cols.forEach(function (c) {
          if (runStage(c.sk) ? sm?.loadExcluded : sm?.sourceSampleId) { row.push(''); return; }
          var individual = !!lib && SHEET_STAGES.includes(c.sk);
          var dOrd = individual ? libraryView(lib,c.sk) : (ORD[oid] || {})[c.sk] || {};
          var dSm = individual ? dOrd : sampleData(oid,c.sk==='recv' && sm?.sourceId || sm?.id,c.sk);
          if (c.sk === 'load' && c.a[0] === 'seqno' && libs.length) { row.push(libs.map(function (l) {return l.no;}).join('、'));return; }
          if (c.a[3] && c.a[3].when && !visWith(c.a,dOrd,dSm)) {row.push('');return;}
          row.push(exportVal(c.sk,c.a,dOrd,dSm,oid,sm));
        });
        rows.push(row);
      });
    });

    return "\ufeff" + rows.map(function (r) {
      return r.map(function (x) {
        return '"' + String(x === undefined || x === null ? "" : x)
          .replace(/"/g, '""').replace(/\r?\n/g, " ") + '"';
      }).join(",");
    }).join("\r\n");
  }

  /* 这单的导出入口：表格（CSV）或存档单 */
  function orderExportPanel(oid) {
    var od = ORDERS.filter(function (x) { return x.id === oid; })[0];
    var list = samplesOf(oid);
    var h = "<h3>导出这单</h3>" +
      '<p class="sb">' + esc(od ? od.no : "订单") + " · " + list.length +
      " 个样本</p>" +
      '<div class="acts">' +
      '<button class="btn pri" id="oeCsv" type="button">导出表格 CSV</button>' +
      '<button class="btn" id="oeArch" type="button">存档单（可打印）</button>' +
      '<button class="btn" id="oeClose" type="button">关闭</button></div>' +
      '<p class="sb" style="margin:12px 0 0">表格每行一个文库（未启用文库的订单每行一个样本）、每列一个字段，' +
      "Excel 可直接打开。存档单是排版好的，可打印或存 PDF。</p>";
    $("shIn").innerHTML = h;
    $("sheet").classList.add("on");
    $("oeClose").onclick = function () { $("sheet").classList.remove("on"); };
    $("oeCsv").onclick = function () {
      var o = ORDERS.filter(function (x) { return x.id === oid; })[0] || {};
      dl(orderCsv(oid), (o.no || "订单") + "-实验记录.csv", "text/csv");
      $("sheet").classList.remove("on");
    };
    $("oeArch").onclick = function () {
      $("sheet").classList.remove("on");
      openArchive(oid);
    };
  }

  /* ===== 归档：把这单从「还要干活」里摘出来 =====
     为什么需要手动归档：流程是按「五个阶段都走完」判完成的。
     可现实里有单子走不完 —— 计划送 100G，先送 10G 看数据，
     回来效果不好，剩下的 90G 就不做了。剩下的 90G 永远不会有数据，
     订单就永远停在「待测序」，列表里一直挂着，看着像还有人没干活。

     归档不是删除，也不是回退：数据一条都不动，只是记一个「到此为止」，
     并写清为什么到此为止（实际交付了多少 G、少的部分怎么处理），
     销售拿着这段话去跟内勤谈减款。 */
  function orderArchivePanel(oid) {
    var od = ORDERS.filter(function (x) { return x.id === oid; })[0];
    if (!od) return;
    var isArch = !!(od.arch && od.arch.at);
    var list = stageSamples(oid,'seq');
    var st = orderStatus(od);

    /* 计划量与实做量：从测序段的「下单数据量」和「产出数据量」取。
       取不到就留空，让人自己填，不编数字。 */
    var planG = 0, outG = 0, hasPlan = false, hasOut = false;
    list.forEach(function (sm) {
      if (sm.voided) return;
      librariesOf(sm.id).forEach(function (lib) {
        var d = libraryView(lib, "seq");
        var p = numOfText(d.orderg) || numOfText(d.orderG);
        var o = numOfText(d.outG);
        if (p !== null) { planG += p; hasPlan = true; }
        if (o !== null) { outG += o; hasOut = true; }
      });
    });

    showRecord(od,isArch ? 'undo' : 'archive',hasOut ? (outG + ' G') : '',st.k);
  }

  function showRecord(order,action,delivered,stage) {
    var revision = rev;
    var plan = loadPlanOf(order.id), notice = plan?.notice;
    if (action === 'read' && (notice?.targetId !== order.id || notice.orderNo !== order.no)) return;
    function ready() {
      return loaded && remoteOk && !saving && !applying && !conflictBlocked && !draftPaused && !DIRTY && !hasPendingEdits();
    }
    function update(st,version) {
      if (!ready() || !Array.isArray(st?.ORDERS) || !Number.isSafeInteger(version) || version < rev) throw Error();
      applySnap(st,version); render();
    }
    import('./order-panel.js').then(function (panel) {
      panel.openRecord({order:order,revision:revision,action:action,notice:notice,delivered:delivered,stage:stage,ready:ready,
        samples:action === 'read' ? plan.samples : undefined,formatPlanTime:formatPlanTime,
        customer:[orderContact(order.id,'custname'),orderContact(order.id,'custorg')].filter(Boolean).join(' · '),
        latest:async function () {
          var fresh = await freshState();
          update(fresh.state,fresh.rev);
          return {orders:ORDERS,rev:rev};
        },
        accept:function (result,message) {
          var saved = result.state?.ORDERS?.find(function (o) { return o.id === order.id && o.no === order.no; });
          if (!saved || (action === 'read' ? !result.state.LOADPLAN?.some(function (p) {
            return p.orderId === order.id && p.notice?.read?.id === notice.id;
          }) : saved.recordHistory?.at(-1)?.revision !== result.revision)) throw Error();
          update(result.state,result.revision);
          toast(message);
        }
      });
    }).catch(function () { toast('未能打开订单记录，请稍后重试'); });
  }

  /* ===== 批量填表：横着是文库，竖着是字段 =====
     只在建库、测序两段用。列是文库编号，行是字段，整单共用的字段并到一条线上，
     不重复占列。数据直接落到原来的位置，所以表格填和按 tab 填可以混用。 */
  /* proc 给了就只取这一小节的字段（扩增 / 建库 / 测序） */
  /* 整单共用字段：同一张单里填一次，所有样本都一样。
     这些字段以前在批量表里被排掉了，而「整单共用」那块又没渲染，
     于是运输方式、解离温度、震荡条件这些在批量填表里直接消失。 */
  function batchSharedFields(sk, proc) {
    return batchFields(sk, proc).filter(function (f) {
      return isBatch(sk, f.a[0]) && f.a[2] !== "cust";
    });
  }

  function batchFields(sk, proc) {
    var st = S.filter(function (x) { return x.k === sk; })[0];
    if (!st) return [];
    var out = [];
    st.pg.forEach(function (g) {
      if (proc) {
        var parts = String(g.n).split("·");
        var p0 = parts.length > 1 ? parts[0].trim() : String(g.n).trim();
        if (p0 !== proc) return;
      }
      formPhotoFields(sk,g.f).forEach(function (a) {
        if (a[2] === "cust") return;
        if (a[3]?.retired && retiredHidden(sk,a,stageSamples(OID,sk))) return;
        var when=a[3]?.when;
        if (sk==='load' && when?.[0]==='qc2') {
          if (!stageSamples(OID,sk).some(sm=>whenHit(D[sm.id]?.load?.qc2,when[1]))) return;
        } else if (!vis(sk, a)) return;
        out.push({ grp: g.n, a: a });
      });
    });
    return out;
  }

  /* 原来的 batchLibs / orderHasLibraries 已由 batchRows 取代：
     表格不再只服务文库，样本行同样要能填。 */

  /* index 编号候选：由这一行选的种类决定 */
  function idxPool(kind) {
    var source = window.YZ_INDEX_NUMS;
    var values = source?.tables?.[source.alias?.[kind] || kind];
    if (Array.isArray(values)) return values;
    var tb = (window.INDEX_SEQ || {})[idxKindKey(String(kind || ""))];
    return tb ? Object.keys(tb.items) : [];
  }
  function indexChoices(kind) {
    return idxPool(kind).map(function(v){return '<option value="' + esc(v) + '"></option>';}).join('');
  }
  /* 与 OA 里同一套排序：末段完全相等 → 末段开头 → 整体包含 → 末段包含。
     打 a1 时 SI-NA-A1 排第一，不会先冒出 A10、A11。 */
  function idxRank(pool, q) {
    q = String(q || "").trim().toLowerCase();
    var scored = [];
    pool.forEach(function (t) {
      if (!q) { scored.push([0, t]); return; }
      var T = String(t).toLowerCase();
      var seg = T.split(/[-_\s]+/).pop() || "";
      var tn = T.replace(/[^a-z0-9]/g, ""), qn = q.replace(/[^a-z0-9]/g, "");
      if (seg === q) { scored.push([0, t]); return; }
      if (seg.indexOf(q) === 0) { scored.push([1, t]); return; }
      if (qn && tn.indexOf(qn) >= 0) { scored.push([2, t]); return; }
      if (seg.indexOf(q) >= 0) { scored.push([3, t]); return; }
    });
    scored.sort(function (a, b) { return a[0] - b[0]; });
    return scored.map(function (x) { return x[1]; });
  }

  /* 一个单元格。自动算和带出的只读，其余给能直接改的控件 */
  /* ===== 批量填表：凡是逐个样本填的都能表格填 =====
     行是样本（有文库时是文库），列是字段。跟有没有文库无关 ——
     收样、解离上机这些也是逐样本填的，一律同一套交互。 */

  /* 这一段的行：有文库就按文库，没有就按样本 */
  function batchRows(sk) {
    var out = [];
    var useLib = SHEET_STAGES.includes(sk);
    stageSamples(OID,sk).forEach(function (sm) {
      var libs = useLib ? librariesOf(sm.id) : [];
      var name = rowName(sm,sk);
      if (libs.length) {
        libs.forEach(function (l) {
          out.push({ sid: sm.id, libId: l.id, label: l.no, sample:name });
        });
      } else {
        out.push({ sid: sm.id, libId: "", label: name || "未命名样本", sample:name,
          locked:sk==='dissoc' ? reviewLocked(sm) : sk==='load' && stageComplete(sm,sk) });
      }
    });
    return out;
  }

  /* 一行某个阶段的数据容器 */
  function batchData(row, sk) {
    if (row.libId) return bindLv(libraryData(row.libId, sk), sk);
    var s = D[row.sid] || (D[row.sid] = {});
    return bindLv(s[sk] || (s[sk] = {}), sk);
  }

  /* 写回时用的标识：文库用 id，样本用 s:样本id */
  function rowKey(row) { return row.libId || ("s:" + row.sid); }

  /* 一个单元格 */
  /* ===== 自动带出的值：跟 OA 表单同一套口径 =====
     批量表以前对 auto / same / link / gen 这些一律渲染成一横，
     人以为「这一列坏了」。这里按字段定义现算一遍，
     算得出来就显示算出来的值，算不出来才回落到已经存下的值。 */
  function batchAutoText(sk, a, d, row) {
    var key = a[0], kind = a[2], o = a[3] || {};
    if (kind==='grade') return calcGrade(d).g;
    var ord = ordOf(sk);
    var txt = function (x) { return x == null ? "" : String(x); };

    /* 抄上位字段：入库日期/时间、操作日期/时间都抄送达那一组，
       让人再填一遍同样的日期没有意义，也一定会填歪。 */
    if (kind === "same" && o.from) {
      var src = txt(d[o.from]).trim() || txt(ord[o.from]).trim();
      if (!src) return "";
      if (o.fmt === "date") return src.slice(0, 10);
      if (o.fmt === "time") {
        if (src.length > 11) return src.slice(11, 16);
        return /^\d{1,2}:\d{2}/.test(src) ? src.slice(0, 5) : src;
      }
      return src;
    }

    /* 指向别处：上机试剂盒类型在订单里，不在这一段 */
    if (kind === "link" && o.from) {
      var parts = txt(o.from).split(".");
      if (o.from==='load.seqno' && row?.libId) return row.label;
      if (parts[0] === "order") return txt(((ORD[OID] || {}).order || {})[parts[1]]).trim();
      if (row?.sid) return txt(sampleData(OID,row.sid,parts[0])[parts[1]]).trim();
      return txt(sdOf(parts[0])[parts[1]]).trim();
    }

    /* 测序编号由服务端分配，落在文库上；老数据可能还挂在字段里 */
    if (kind === "gen" && key === "seqno") {
      return seqNoVal(row?.sid,d[key] || d.seqno__n);
    }

    if (kind === "auto") {
      /* 运输温度：按整单的运输方式带出 */
      if (sk === "recv" && key === "temp") {
        var ship = (txt(ord.ship) || txt(d.ship)).trim();
        return SHIP_TEMP[ship] || (ship ? "" : "待选运输方式");
      }
      /* 酶种类：随解离方案带出 */
      if (sk === "dissoc" && key === "enz") {
        var kits = F.dissocKits || [];
        var kitName = (txt(d.kit) || txt(ord.kit)).trim();
        for (var i = 0; i < kits.length; i++) {
          if (String(kits[i].n) === kitName) return txt(kits[i].enz).trim();
        }
        return "";
      }
      /* 算出来的量：终体积×浓度、浓度×体积 */
      if (sk === "recv" && key === "total") {
        var t0 = num(d.vol) * num(d.conc);
        return t0 ? fmt(t0) : "";
      }
      if (sk === "dissoc" && key === "ftotal") {
        var t1 = liveTotal(d);
        return t1 ? fmt(t1) : "";
      }
      if (sk === "lib" && key === "cdnat") {
        var t2 = num(d.cdna) * num(d.cdnv);
        return t2 ? fmt(t2) : "";
      }
      if (sk === "lib" && key === "libtotal") {
        var t3 = num(d.libc) * num(d.libv);
        return t3 ? fmt(t3) : "";
      }
      return txt(d[key]).trim();
    }

    if (kind === "fix") return txt(d[key]).trim();
    return txt(d[key]).trim();
  }

  /* 就地刷新自动格：只改那几格文字，不重画整张表。
     重画会丢焦点——人正在填终体积，一重画光标就跑了。 */
  function batchRefreshAuto(sk, proc) {
    var host = $("shIn") ? $("shIn").querySelector("#bcTables") : null;
    if (!host) return;
    var fields = batchFields(sk, proc);
    var rows = batchRows(sk);
    Array.prototype.forEach.call(host.querySelectorAll(".bc-tbl"), function (tbl) {
      var ths = Array.prototype.map.call(tbl.querySelectorAll("thead th"), function (x) {
        return x.textContent.trim();
      });
      Array.prototype.forEach.call(tbl.querySelectorAll("tbody tr"), function (tr, ri) {
        var row = rows[ri];
        if (!row) return;
        var dd = batchData(row, sk);
        Array.prototype.forEach.call(tr.children, function (c, ci) {
          if (ci === 0) return;
          var span = c.querySelector(".bc-ro");
          if (!span) return;
          var label = ths[ci];
          var f = fields.filter(function (x) { return String(x.a[1]).trim() === String(label).trim(); })[0];
          if (!f) return;
          var val = batchAutoText(sk, f.a, dd, row);
          if (!val && !(sk==='dissoc' && ['ftotal','grade'].includes(f.a[0]))) return;
          span.textContent = val || '—';
          span.classList.toggle('bc-auto',!!val);
        });
      });
    });
  }

  /* 批号这类字段没有固定清单，候选来自「以前填过的值」。
     OA 表单是靠 suglist 提供这份候选，表格这边自己收一遍：
     翻全库找这个 key 的非空值，去重后最多给 20 个，再补上示例。 */
  function sugList(key, extra) {
    var seen = {}, out = [];
    var push = function (v) {
      var t = String(v == null ? "" : v).trim();
      if (!t || seen[t] || t.length > 40) return;
      seen[t] = 1; out.push(t);
    };
    if (extra) push(extra);
    var scan = function (obj) {
      if (!obj || typeof obj !== "object") return;
      Object.keys(obj).forEach(function (sk) {
        var st = obj[sk];
        if (!st || typeof st !== "object") return;
        push(st[key]);
      });
    };
    Object.keys(D || {}).forEach(function (sid) { scan(D[sid]); });
    Object.keys(LD || {}).forEach(function (lid) { scan(LD[lid]); });
    return out.slice(0, 20);
  }

  /* 可改下拉（解离方案、beads 类型这类）：选项固定就摆出来，
     不给 datalist——浏览器的 datalist 不点不开，看着像没有选项。
     真遇到清单外的值，末尾留一个「其他…」让人自己写。 */
  function editOptions(o) {
    var src = o.o;
    if (!src && o.map) src = (o.map === "kitDefault" ? "dissocKits" : o.map);
    return optsOf(src || "");
  }

  /* 这些字段一改，同段里别的格子要重算 */  /* 这些字段一改，同段里别的格子要重算 */
  /* 这些字段一改就要重算/重画：前面是算出来的量，后面是「条件字段」的闸门。
     裂红液选了「裂红液 5 分钟」，裂红次数那一格才会出现——不重画就永远看不见。 */
  var BATCH_DEPS = {
    recv: ["ship", "arrive", "arrtime", "ok"],
    dissoc: ["kit", "fvol", "fconc", "fviab", "fclump", "fdebris", "lys"],
    lib: ["cdna", "cdnv", "libc", "libv"],
  };

  function batchMulti(key,rk,o,v) {
    var values=String(v || '').split('|').filter(Boolean);
    var options=[...new Set([...optsOf(o.o || o.s).map(String),...values])];
    return '<div class="bc-multi" data-bk="'+esc(key)+'" data-bl="'+rk+'">'+options.map(t=>
      '<label><input type="checkbox" value="'+esc(t)+'"'+(values.includes(t)?' checked':'')+'>'+esc(t)+'</label>').join('')+'</div>';
  }
  function batchCell(sk, a, row) {
    var key = a[0], kind = a[2], o = a[3] || {};
    if (orderQuantity(sk,key)) {
      const lib = LIBRARIES.find(l => l.id === row.libId);
      return '<span class="bc-ro">'+esc((lib && cellText(lib,sk,a)) || '—')+'</span>';
    }
    if (o.retired || (row.locked && kind!=='photo')) {
      var text=roVal(sampleData(OID,row.sid,sk),row.sid,sk,a);
      return '<span class="bc-locked">'+esc(text ? text+(o.u?' '+o.u:'') : '—')+'</span>';
    }
    var d = batchData(row, sk);
    var v = key==='fconc' ? concentration(d[key]) : d[key] || "";
    var rk = esc(rowKey(row));

    if (kind === 'sizecls') {
      return '<select class="bc-inp" data-bk="sizecls" data-bl="'+rk+'" aria-label="'+esc(row.label+' 样本大小')+'">'+
        '<option value="">未选择</option>'+sizeGroups(v).map(group=>'<optgroup label="'+esc(group.g)+'">'+
          group.opts.map(value=>'<option value="'+esc(value)+'"'+(value===v?' selected':'')+'>'+esc(value)+'</option>').join('')+
          '</optgroup>').join('')+'</select>';
    }

    if (kind === "idxseq") {
      var got = idxSeqOf(d.idxkind, d.idx);
      if (!got) return '<span class="bc-ro">—</span>';
      var first = String(got.vals[0] || "");
      var prev = first.length > 10 ? first.slice(0, 10) + "…" : first;
      return '<button class="bc-seq" type="button" title="点开看全部序列" data-seq-lib="' + esc(row.libId) +
        '" data-seq-kind="' + esc(d.idxkind || "") + '" data-seq-num="' + esc(d.idx || "") +
        '">' + esc(prev) + "</button>";
    }

    if (key === "idx") {
      var kk = String(d.idxkind || "");
      var nums = idxPool(kk);
      return '<input class="bc-inp bc-idxinp" data-bk="idx" data-bl="' + rk +
        '" data-idxkind="' + esc(kk) + '" type="text" value="' + esc(v) +
        '" placeholder="' + (nums.length ? "" : "先选种类") +
        '" autocomplete="off" spellcheck="false"' + (nums.length ? "" : " disabled") + ">";
    }

    if (kind === 'photo') return photoSlot(sk,a,row);
    /* 存储位置是冰箱 + 层 + 位三格拼起来的，三格都得能就地选，
       以前整格只给一个「去填」，等于批量填表少了这一列。 */
    if (kind === "p2") {
      var fOpts = optsOf(o.o);
      var lOpts = optsOf(o.o2);
      var mk = function (attr, opts2, cur) {
        var h2 = '<select class="bc-inp bc-p2s" data-bk="' + esc(key) + '" data-bl="' + rk +
          '" data-p2="' + attr + '"><option value=""></option>';
        opts2.forEach(function (t) {
          h2 += '<option' + (String(cur) === String(t) ? " selected" : "") + ">" + esc(t) + "</option>";
        });
        if (cur && opts2.indexOf(String(cur)) < 0) h2 += '<option selected>' + esc(cur) + "</option>";
        return h2 + "</select>";
      };
      return '<div class="bc-p2">' +
        mk("a", fOpts, d[key]) +
        mk("b", lOpts, d[key + "__b"]) +
        '<input class="bc-inp bc-p2c" type="text" data-bk="' + esc(key) + '" data-bl="' + rk +
        '" data-p2="c" value="' + esc(d[key + "__c"] || "") +
        '" placeholder="' + esc(o.o3ex || "位号") + '" autocomplete="off" spellcheck="false">' +
        "</div>";
    }

    /* 条件字段：条件不满足就整格留白，跟表单里一致 */
    if (o.when && !whenHit(d[o.when[0]] ?? '',o.when[1])) return '<span class="bc-ro">—</span>';

    /* 自动算出来的格子：现算一遍再显示，算不出来才显示一横 */
    var ro = (kind === "auto" || kind === "fix" || kind === 'grade' ||
              kind === "link" || kind === "gen" || kind === "same");
    if (ro) {
      var av = batchAutoText(sk, a, d, row);
      var show = av || (kind!=='grade' && v ? String(v) : "");
      return '<span class="bc-ro' + (av ? " bc-auto" : "") + '">' + (show ? esc(show) : "—") + "</span>";
    }

    if (kind === "p" && key === "qc2") {
      var seg = optsOf(o.o || o.s);
      var hs = '<div class="bc-seg" data-bk="' + esc(key) + '" data-bl="' + rk + '">';
      seg.forEach(function (t) {
        var on = String(v) === String(t);
        hs += '<button type="button" class="bc-seg-b' + (on ? " on" : "") +
          '" data-v="' + esc(t) + '" aria-pressed="' + (on ? "true" : "false") + '">' + esc(t) + "</button>";
      });
      return hs + "</div>";
    }

    /* 下拉：跟 OA 表单同一份选项清单，不再让人自己敲
       （手敲出来「37℃」和「37 ℃」就是两个值，回头统计对不上）。 */
    if (kind === "p") {
      var opts = optsOf(o.o || o.s, key);
      var h = '<select class="bc-inp" data-bk="' + esc(key) + '" data-bl="' + rk + '">' +
        '<option value=""></option>';
      opts.forEach(function (t) {
        h += '<option' + (String(v) === String(t) ? " selected" : "") + ">" + esc(t) + "</option>";
      });
      /* 已经填过、但不在清单里的老值也要留着，不然一打开就被悄悄清空 */
      if (v && opts.indexOf(String(v)) < 0) {
        h += historicalOption(key,o,v);
      }
      return h + "</select>";
    }
    /* 可改下拉（解离方案、beads 类型）：清单直接摆成下拉让人点，
       以前做成 datalist，浏览器不点不开，看着就像「没有选项」。 */
    if (kind === "autoedit") {
      if (key==='demul' && !String(v).trim()) v=demulDefault(row.sid,LIBRARIES.find(l=>l.id===row.libId));
      var aopts = editOptions(o);
      if (aopts.length) {
        var h3 = '<select class="bc-inp" data-bk="' + esc(key) + '" data-bl="' + rk + '">' +
          '<option value=""></option>';
        aopts.forEach(function (t) {
          h3 += '<option' + (String(v) === String(t) ? " selected" : "") + ">" + esc(t) + "</option>";
        });
        if (v && aopts.indexOf(String(v)) < 0) h3 += '<option selected>' + esc(v) + "</option>";
        return h3 + "</select>";
      }
      return '<input class="bc-inp" type="text" data-bk="' + esc(key) + '" data-bl="' + rk +
        '" value="' + esc(v) + '" autocomplete="off" spellcheck="false">';
    }

    /* 批号、异常这类没有固定清单，候选就是「以前填过的值」。
       OA 表单靠 suglist 给这份候选，表格这边同样给一份。 */
    if (kind === "sug") {
      var sl = sugList(key, o.ex);
      if (key==='fconc') sl=Array.from(new Set(sl.map(t=>concentration(t))));
      var lid = "bc-sg-" + Math.random().toString(36).slice(2, 8);
      var unit = o.u ? '<span class="bc-unit">' + esc(o.u) + "</span>" : "";
      var inp = '<input class="bc-inp" type="text"' + (sl.length ? ' list="' + lid + '"' : "") +
        ' data-bk="' + esc(key) + '" data-bl="' + rk + '" value="' + esc(v) +
        '" autocomplete="off" spellcheck="false">';
      var dl = sl.length
        ? '<datalist id="' + lid + '">' + sl.map(function (t) {
            return '<option value="' + esc(t) + '">';
          }).join("") + "</datalist>"
        : "";
      return unit ? '<div class="bc-unitwrap">' + inp + unit + "</div>" + dl : inp + dl;
    }

    if (kind === 'pm') return batchMulti(key,rk,o,v);
    /* 日期、时间用原生控件：手机和电脑都能点日历，不用记格式 */
    if (kind === "date") {
      return '<input class="bc-inp" type="date" data-bk="' + esc(key) + '" data-bl="' + rk +
        '" value="' + esc(String(v).slice(0, 10)) + '">';
    }
    if (kind === "time") {
      return '<input class="bc-inp" type="time" data-bk="' + esc(key) + '" data-bl="' + rk +
        '" value="' + esc(String(v).slice(0, 5)) + '">';
    }
    /* 数字类：键盘直接弹数字，单位挂在格子里，省得人猜是 mg 还是 g */
    if (kind === "num") {
      return '<div class="bc-unitwrap"><input class="bc-inp bc-num" type="text" inputmode="decimal" ' +
        'data-bk="' + esc(key) + '" data-bl="' + rk + '" value="' + esc(v) +
        '" autocomplete="off"><span class="bc-unit">' + esc(o.u || "") + "</span></div>";
    }
    return '<input class="bc-inp" type="text" data-bk="' + esc(key) + '" data-bl="' + rk +
      '" value="' + esc(v) + '" autocomplete="off" spellcheck="false">';
  }

  /* 共用字段的单元格：整单一份，改哪个格子都是改同一处 */
  function batchSharedCell(sk, a) {
    var key = a[0], kind = a[2], o = a[3] || {};
    var d = ordOf(sk);
    var v = d[key] || "";
    /* 共用那块也要现算，不然入库日期、运输温度这些永远是一横 */
    if (kind === "auto" || kind === "fix" || kind === "link" || kind === "gen" || kind === "same") {
      var av2 = batchAutoText(sk, a, d, null);
      var show2 = av2 || (v ? String(v) : "");
      return '<span class="bc-ro' + (av2 ? " bc-auto" : "") + '">' + (show2 ? esc(show2) : "—") + "</span>";
    }
    /* 共用那块跟逐样本的格子用同一套控件，只是落点固定成整单。
       两边规则必须一致：一处能选、另一处只能敲，人就会以为系统坏了。 */
    if (kind === "p") {
      var opts = optsOf(o.o || o.s, key);
      var fixedSort=sk==='dissoc' && key==='sort' && sampleLists(OID).received;
      var h = '<select class="bc-inp" data-bk="' + esc(key) + '" data-bl="__ord__"'+(fixedSort?' disabled':'')+'>' +
        '<option value=""></option>';
      opts.forEach(function (t) {
        h += '<option' + (String(v) === String(t) ? " selected" : "") + ">" + esc(t) + "</option>";
      });
      if (v && opts.indexOf(String(v)) < 0) h += historicalOption(key,o,v);
      return h + "</select>";
    }
    if (kind === 'pm') return batchMulti(key,'__ord__',o,v);
    /* 可改下拉：清单摆成 select，别用 datalist（不点不开） */
    if (kind === "autoedit") {
      var isBeads = sk === 'load' && key === 'beads';
      if (isBeads) v = loadBeadsValue(o);
      var aopts2 = editOptions(o);
      if (aopts2.length) {
        var sh3 = '<select class="bc-inp" data-bk="' + esc(key) + '" data-bl="__ord__">' +
          '<option value=""></option>';
        aopts2.forEach(function (t) {
          sh3 += '<option' + (String(v) === String(t) ? " selected" : "") + ">" + esc(t) + "</option>";
        });
        if (v && aopts2.indexOf(String(v)) < 0) {
          // 未指定 value 时，浏览器会合并手填文本中的连续空格。
          var raw = isBeads ? ' value="' + esc(v) + '"' : '';
          sh3 += '<option selected' + raw + '>' + esc(v) + '</option>';
        }
        return sh3 + "</select>";
      }
      return '<input class="bc-inp" type="text" data-bk="' + esc(key) +
        '" data-bl="__ord__" value="' + esc(v) + '" autocomplete="off" spellcheck="false">';
    }
    /* 批号类：候选来自历史值 */
    if (kind === "sug") {
      var sg = sugList(key, o.ex);
      var sgid = "bc-ssg-" + Math.random().toString(36).slice(2, 8);
      var sinp = '<input class="bc-inp" type="text"' + (sg.length ? ' list="' + sgid + '"' : "") +
        ' data-bk="' + esc(key) + '" data-bl="__ord__" value="' + esc(v) +
        '" autocomplete="off" spellcheck="false">';
      var sdl = sg.length ? '<datalist id="' + sgid + '">' + sg.map(function (t) {
        return '<option value="' + esc(t) + '">';
      }).join("") + "</datalist>" : "";
      return sinp + sdl;
    }
    if (kind === "date") {
      return '<input class="bc-inp" type="date" data-bk="' + esc(key) + '" data-bl="__ord__" value="' +
        esc(String(v).slice(0, 10)) + '">';
    }
    if (kind === "time") {
      return '<input class="bc-inp" type="time" data-bk="' + esc(key) + '" data-bl="__ord__" value="' +
        esc(String(v).slice(0, 5)) + '">';
    }
    if (kind === "num") {
      return '<div class="bc-unitwrap"><input class="bc-inp bc-num" type="text" inputmode="decimal" ' +
        'data-bk="' + esc(key) + '" data-bl="__ord__" value="' + esc(v) +
        '" autocomplete="off"><span class="bc-unit">' + esc(o.u || "") + "</span></div>";
    }
    return '<input class="bc-inp" type="text" data-bk="' + esc(key) + '" data-bl="__ord__" value="' +
      esc(v) + '" autocomplete="off" spellcheck="false">';
  }

  /* 表格主体：按小节拆成几张，每张列数有限，不会宽到看不清 */
  function batchTableHTML(sk, proc) {
    var rows = batchRows(sk);
    var fields = batchFields(sk, proc).filter(function (f) {
      var k = f.a[2];
      return !isBatch(sk, f.a[0]) && k !== "cust";
    });
    if (!rows.length) return '<p class="sb">这个订单还没有样本。</p>';
    if (!fields.length) return '<p class="sb">这一段没有需要逐个填写的字段。</p>';

    var secs = [], map = {};
    fields.forEach(function (f) {
      var gname = f.grp || "";
      var k = gname || "__one";
      if (!map[k]) { map[k] = { name: gname, items: [] }; secs.push(map[k]); }
      map[k].items.push(f);
    });
    var multi = secs.length > 1;
    var byLib = !!rows[0].libId;

    var h = "";
    secs.forEach(function (sec) {
      if (multi && sec.name) h += '<div class="bc-sec-h">' + esc(sec.name) + "</div>";
      h += '<div class="bc-wrap"><table class="bc-tbl bc-t"><thead><tr>';
      h += '<th class="bc-fname">' + (byLib ? "样本 / 文库" : "样本") + "</th>";
      sec.items.forEach(function (f) {
        /* 这张表的单位是跟着输入框显示的，表头再加一遍就重复 */
        h += '<th class="bc-col">' + esc(formLabel(f.a)) + "</th>";
      });
      h += "</tr></thead><tbody>";
      rows.forEach(function (r) {
        h += '<tr><td class="bc-fname"><b>' + esc(r.label) + "</b>" +
          (r.sample && r.sample !== r.label ? '<span class="bc-sm">' + esc(r.sample) + "</span>" : "") +
          "</td>";
        sec.items.forEach(function (f) {
          h += "<td>" + batchCell(sk, f.a, r) + "</td>";
        });
        h += "</tr>";
      });
      h += "</tbody></table></div>";
    });
    return h;
  }

  /* 整单共用那块：普通表单排布，填一次整单生效 */
  function batchSharedHTML(sk, shared) {
    if (!shared.length) return "";
    /* 扩增和建库各有一套操作人、日期，字段同名但数据各存各的。
       不按过程分开摆，就会出现两行「操作人」谁也不知道填哪个。 */
    var secs = [], map = {};
    shared.forEach(function (f) {
      var g = String(f.grp || "").split("·");
      var proc = g.length > 1 ? g[0].trim() : "";
      var key = proc || "__one";
      if (!map[key]) { map[key] = { name: proc, items: [] }; secs.push(map[key]); }
      map[key].items.push(f);
    });

    var multi = secs.filter(function (x) { return x.name; }).length > 1;
    var h = '<div class="bc-share">' +
      '<div class="bc-share-h">整单共用</div>';
    secs.forEach(function (sec) {
      if (multi && sec.name) {
        h += '<div class="bc-share-sec">' + esc(sec.name) + '</div>';
      }
      h += '<div class="bc-share-b">';
      sec.items.forEach(function (f) {
        var a = f.a;
        h += '<div class="bc-share-f"><label>' + esc(a[1]) + "</label>" +
          batchSharedCell(sk, a) + "</div>";
      });
      h += "</div>";
    });
    h += "</div>";
    return h;
  }

  function batchTableDialog(sk, proc) {
    var name = S.filter(function (x) { return x.k === sk; })[0];
    var rows = batchRows(sk);
    if (sk==='dissoc') rows.slice().reverse().forEach(row=>defaultSampleSize(row.sid,batchData(row,sk)));
    if (sk==='load') rows.forEach(row=>{
      if (row.locked) return;
      var data=batchData(row,sk);
      if (!String(data.emul ?? '').trim()) data.emul='1';
    });
    var byLib = rows.length && !!rows[0].libId;
    var title = proc ? (esc(proc) + " · 表格批量填")
      : (esc(name ? name.n : "") + " · 表格批量填");
    var shared = batchSharedFields(sk, proc);
    /* 标题下面不再写一段解释：表头、分组和控件本身已经说清楚了。
       段落式的说明只会让人先读说明再干活。 */
    var h = "<h3>" + title + "</h3>" +
      '<div id="bcShared">' + batchSharedHTML(sk, shared) + "</div>" +
      '<div id="bcTables">' + batchTableHTML(sk, proc) + "</div>" +
      '<div class="acts" style="margin-top:14px">' +
      '<button class="btn pri" id="bcDone" type="button">关闭</button></div>';
    $("shIn").innerHTML = h;
    $("sheet").classList.add("on");
    $("sheet").classList.add("batch");
    $("shIn").scrollTop = 0;
    $("bcDone").onclick = function () {
      $("sheet").classList.remove("on");
      $("sheet").classList.remove("batch");
      save(); render();
    };
    batchBind(sk, proc);
  }

  /* 点「看序列」弹一个小层：几条碱基排成表，带复制。
     序列不占表格列，核对时才展开。 */
  function showBatchSeq(libId, kind, num) {
    var box = $("bcSeq");
    if (!box) return;
    var inner = "";
    var got = idxSeqOf(kind, num);
    if (!kind) inner = '<p class="bc-seq-none">还没选 index 种类</p>';
    else if (!num) inner = '<p class="bc-seq-none">还没选 index 编号</p>';
    else if (!got) inner = '<p class="bc-seq-none">这个编号不在该种类的表里</p>';
    else {
      var labels = got.vals.map(function (v, i) { return got.labels[i] || ("序列 " + (i + 1)); });
      inner = '<table class="bc-seq-tbl"><tr>';
      labels.forEach(function (l) { inner += "<th>" + esc(l) + "</th>"; });
      inner += "</tr><tr>";
      got.vals.forEach(function (v) { inner += "<td>" + esc(v) + "</td>"; });
      inner += "</tr></table>";
      inner += '<button class="btn mini" type="button" id="bcSeqCopy">复制整行</button>';
    }
    box.innerHTML = '<div class="bc-seq-in"><div class="bc-seq-h">' +
      esc(kind || "—") + " · " + esc(num || "—") +
      '<button class="bc-seq-x" type="button" id="bcSeqX">×</button></div>' +
      inner + "</div>";
    box.classList.add("on");
    $("bcSeqX").onclick = function () { box.classList.remove("on"); };
    box.onclick = function (e) { if (e.target === box) box.classList.remove("on"); };
    var cp = $("bcSeqCopy");
    if (cp) {
      cp.onclick = function () {
        var labels2 = got.vals.map(function (v, i) { return got.labels[i] || ("序列 " + (i + 1)); });
        var text = labels2.join("\t") + "\n" + got.vals.join("\t");
        var ok = function () { toast("已复制，可直接粘到 Excel"); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(ok).catch(function () { toast("复制没成功，手动选中复制"); });
        } else toast("复制没成功，手动选中复制");
      };
    }
  }

  function batchBind(sk, proc) {
    var box = $("shIn");
    if (!box) return;
    if (sk==='dissoc') observeCountPreviews();
    /* index 编号：打字筛候选，跟 OA 里同一套匹配顺序 */
    Array.prototype.forEach.call(box.querySelectorAll(".bc-idxinp"), function (el) {
      function drawPop() {
        var pop = $("bcIdxPop");
        if (!pop) return;
        var pool = idxPool(el.dataset.idxkind);
        var list = idxRank(pool, el.value).slice(0, 40);
        if (!pool.length) {
          pop.innerHTML = '<div class="bc-pop-none">先选 index 种类</div>';
        } else if (!list.length) {
          pop.innerHTML = '<div class="bc-pop-none">这个种类里没有匹配的编号</div>';
        } else {
          pop.innerHTML = list.map(function (t) {
            return '<button type="button" class="bc-pop-i" data-v="' + esc(t) + '">' + esc(t) + "</button>";
          }).join("") + (idxRank(pool, el.value).length > 40
            ? '<div class="bc-pop-none">还有更多，继续打字筛</div>' : "");
        }
        var r = el.getBoundingClientRect();
        pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 200)) + "px";
        pop.style.top = (r.bottom + 4) + "px";
        pop.classList.add("on");
        Array.prototype.forEach.call(pop.querySelectorAll(".bc-pop-i"), function (b) {
          b.onmousedown = function (e) {
            e.preventDefault();
            el.value = b.dataset.v;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            pop.classList.remove("on");
            el.blur();
          };
        });
      }
      el.addEventListener("focus", drawPop);
      el.addEventListener("input", drawPop);
      el.addEventListener("blur", function () {
        setTimeout(function () {
          var pop = $("bcIdxPop");
          if (pop) pop.classList.remove("on");
        }, 160);
      });
    });

    /* 看序列按钮：不写回数据，只弹层 */
    Array.prototype.forEach.call(box.querySelectorAll(".bc-seq"), function (el) {
      el.onclick = function () {
        showBatchSeq(el.dataset.seqLib, el.dataset.seqKind, el.dataset.seqNum);
      };
    });
    /* 写回：三种落点 —— 整单共用、文库、样本自身。
       bl 形如 "__ord__" / "Lxxxx" / "s:样本id"，写错位置数据就串了。 */
    function dataOf(bl) {
      if (bl === "__ord__") return ordOf(sk);
      if (bl.indexOf("s:") === 0) {
        var sid = bl.slice(2);
        var rec = D[sid] || (D[sid] = {});
        return bindLv(rec[sk] || (rec[sk] = {}), sk);
      }
      return bindLv(libraryData(bl, sk), sk);
    }

    /* 组织大小是三个框拼一个值，走下面单独那段，别让通用写回把整格覆盖成半个数 */
    /* 存储位置三格各有落点（主字段 / __b / __c），交给下面专用那段，
       别让通用写回把「第一层」写进冰箱那一格。 */
    /* 结果只写本行，按该行的选择刷新条件字段。 */
    Array.prototype.forEach.call(box.querySelectorAll(".bc-seg"), function (seg) {
      var sk2 = sk, bl2 = seg.dataset.bl, key2 = seg.dataset.bk;
      Array.prototype.forEach.call(seg.querySelectorAll(".bc-seg-b"), function (b) {
        b.onclick = function () {
          dataOf(bl2)[key2] = b.dataset.v;
          Array.prototype.forEach.call(seg.querySelectorAll(".bc-seg-b"), function (x) {
            x.classList.toggle("on", x === b);
            x.setAttribute("aria-pressed", x === b ? "true" : "false");
          });
          clearTimeout(saveTimer);
          saveTimer = setTimeout(function () { save(); }, 700);
          batchRedraw(sk2, proc);
        };
      });
    });

    Array.prototype.forEach.call(box.querySelectorAll(".bc-inp:not([data-p2])"), function (el) {
      var key = el.dataset.bk, bl = el.dataset.bl;
      if (key==='fconc') el.onblur=function(){ el.value=concentration(el.value); };
      function put() {
        /* 多选格要把选中的几项拼起来，el.value 只给最后一项 */
        var v = el.multiple
          ? Array.prototype.map.call(el.selectedOptions || [], function (o2) { return o2.value; }).join("|")
          : el.value;
        setInputValue(dataOf(bl),key,v);
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function () { save(); }, 700);
        /* index 种类变了：编号要跟着重选，旧编号在新种类里查不到序列 */
        if (sk === "lib" && key === "idxkind" && bl !== "__ord__") {
          dataOf(bl).idx = "";
          setTimeout(function () { batchRedraw(sk, proc); }, 60);
        }
        /* 编号填完就重画：序列是渲染时算的，不重画这格永远是空的 */
        if (sk === "lib" && key === "idx") {
          setTimeout(function () { batchRedraw(sk, proc); }, 200);
        }
      }
      /* 被别的格子引用的字段（运输方式→温度、终体积×浓度→总数…），
         改完要重画一次，否则算出来的那格还是旧值。 */
      el.onchange = function () {
        put();
        if (sk==='dissoc' && key==='sort') {
          render();batchRedraw(sk,proc);return;
        }
        if ((BATCH_DEPS[sk] || []).indexOf(key) >= 0) {
          setTimeout(function () { batchRedraw(sk, proc); }, 80);
        }
      };
      /* 打字时也重算一次：终体积、浓度这些边打边算，
         等失焦再算，人会觉得「填了没反应」。 */
      el.oninput = function () {
        if (el.tagName === "INPUT") put();
        if ((BATCH_DEPS[sk] || []).indexOf(key) >= 0) {
          clearTimeout(el._autoT);
          el._autoT = setTimeout(function () { batchRefreshAuto(sk, proc); }, 220);
        }
      };
    });

    box.querySelectorAll('.bc-multi').forEach(group=>{
      group.onchange=function(){
        var value=Array.from(group.querySelectorAll('input:checked'),el=>el.value).join('|');
        setInputValue(dataOf(group.dataset.bl),group.dataset.bk,value);
        save();
        if ((BATCH_DEPS[sk] || []).includes(group.dataset.bk)) batchRedraw(sk,proc);
      };
    });

    /* 存储位置：冰箱 / 层 / 位 三格各写各的，主字段存冰箱 */
    Array.prototype.forEach.call(box.querySelectorAll("[data-p2]"), function (el) {
      function putP2() {
        var target = dataOf(el.dataset.bl);
        var which = el.dataset.p2;
        var k = el.dataset.bk;
        if (which === "a") target[k] = el.value;
        else if (which === "b") target[k + "__b"] = el.value;
        else target[k + "__c"] = String(el.value || "").trim();
        clearTimeout(saveTimer);
        saveTimer = setTimeout(function () { save(); }, 700);
      }
      el.onchange = putP2;
      el.oninput = function () { if (el.tagName === "INPUT") putP2(); };
    });

    /* 照片格：不在这里塞上传控件，跳回那一行去传，传完自然看到 */
    Array.prototype.forEach.call(box.querySelectorAll("[data-go-fill]"), function (el) {
      el.onclick = function () {
        var sid = el.dataset.goFill, libId = el.dataset.goLib;
        if (libId) LIBSEL[sid] = libId;
        CUR = sid;
        var sm = SAMPLES.filter(function (x) { return x.id === sid; })[0];
        if (sm) OID = sm.oid;
        var si = S.map(function (x) { return x.k; }).indexOf(el.dataset.goStage);
        if (si >= 0) pi = firstPageOf(si);
        PANEL = "lab"; VIEW = "fill";
        $("sheet").classList.remove("on");
        $("sheet").classList.remove("batch");
        fillRoles(); render();
        toast("切到该样本，在这一页填");
      };
    });
  }

  /* 重画表格但不关弹层：只刷新表格主体，保留滚动位置 */
  /* 只重画表格，保留滚动位置。proc 必须带上：
     这张表是按「扩增 / 建库 / 测序」其中一段开的，
     重画时丢了 proc 就会把整段的字段全拉出来，扩增的列跑到建库表里。 */
  function batchRedraw(sk, proc) {
    var root = $("shIn");
    if (!root) return;
    var host = root.querySelector("#bcTables");
    var shHost = root.querySelector("#bcShared");
    if (!host) return;
    /* 记住横向滚动位置：重画后要回到原处，
       否则一改运输方式，表格就跳回最左边。 */
    var wraps = Array.prototype.slice.call(host.querySelectorAll(".bc-wrap"));
    var keep = wraps.map(function (w) { return { l: w.scrollLeft, t: w.scrollTop }; });
    /* 共用区也要重画：裂红次数这种「选完才出现」的格子就在共用区里，
       只重画下面的明细表，它永远不会冒出来。 */
    if (shHost) shHost.innerHTML = batchSharedHTML(sk, batchSharedFields(sk, proc));
    host.innerHTML = batchTableHTML(sk, proc);
    Array.prototype.forEach.call(host.querySelectorAll(".bc-wrap"), function (w, i) {
      if (keep[i]) { w.scrollLeft = keep[i].l; w.scrollTop = keep[i].t; }
    });
    batchBind(sk, proc);
  }

  function exportPanel() {
    var oid = OID;
    var od = ORDERS.filter(function (x) { return x.id === oid; })[0];
    var h = '<h3>导出与存档</h3>' +
      '<div class="rv"><div class="rh">存档单</div>' +
      '<div class="r"><span class="k">订单</span><span class="v">' +
      esc(od ? od.no : "还没有订单") + "</span></div></div>" +
      '<div class="acts"><button class="btn" id="shClose2" type="button">关闭</button>' +
      '<button class="btn pri" id="exArch" type="button">生成存档单</button></div>' +
      '<p class="sb" style="margin:12px 0 0">存档单打开后可打印或另存为 PDF。</p>' +
      '<div class="acts" style="margin-top:8px">' +
      (PANEL==='lab' && od?.no ? '<button class="btn" id="exSubmissions" type="button" aria-haspopup="dialog">交表记录</button>' : '') +
      '<button class="btn" id="exCsv" type="button">CSV</button>' +
      '<button class="btn" id="exJson" type="button">JSON</button></div>';
    $("shIn").innerHTML = h;
    $("sheet").classList.add("on");
    $("shClose2").onclick = function () { $("sheet").classList.remove("on"); };
    if ($('exSubmissions')) $('exSubmissions').onclick=function(){
      var button=this;
      button.disabled=true;
      import('./api/library-archive.js').then(panel=>{
        if (!button.isConnected || !$('sheet').classList.contains('on') || OID!==oid || PANEL!=='lab') return;
        $('sheet').classList.remove('on');
        return panel.openSubmissions({orderNo:od.no});
      }).catch(()=>toast('未能打开交表记录，请稍后重试')).finally(()=>{button.disabled=false;});
    };
    $("exArch").onclick = function () {
      $("sheet").classList.remove("on");
      openArchive(oid);
    };
    $("exCsv").onclick = function () { dl(csv(), "实验记录.csv", "text/csv"); };
    $("exJson").onclick = function () { dl(JSON.stringify(clean(), null, 2), "实验记录.json", "application/json"); };
  }
  function clean() {
    var current=curSample();
    var o = { source: F.src, version: F.version, exportedAt: new Date().toISOString(), sampleId:CUR,
      runName:current?.runName, currentLibrary:!current?.loadExcluded && selectedLibrary() ? selectedLibrary().no : null,
      libraries:current?.loadExcluded ? [] : librariesOf(CUR).map(function(l){return {id:l.id,no:l.no,type:l.type,st:l.st,data:LD[l.id]||{},history:l.history};}),stages: {} };
    S.forEach(function (s) {
      if (runStage(s.k) ? current?.loadExcluded : current?.sourceSampleId) return;
      var m = {};
      s.pg.forEach(function (p) {
        p.f.forEach(function (a) {
          var k = a[0], kind = a[2], d = sdOf(s.k);
          if ((s.k==='seq' || k==='demul') && selectedLibrary()) d = libraryView(selectedLibrary(),s.k);
          if (a[3] && a[3].when && !vis(s.k, a)) return;
          var v = (kind === "auto" || kind === "gen" || kind === "link" || kind === "fix" || kind === "idxseq" || kind === "same") ? (d["__" + k] || d[k]) : d[k];
          if (v !== undefined && String(v).trim() !== "") {
            var ov = d[k + "__oth"];
            m[a[1]] = (ov && String(ov).trim()) ? (String(v) + "（" + String(ov).trim() + "）") : v;
          }
        });
      });
      o.stages[s.n] = m;
    });
    return o;
  }
  function csv() {
    var rows = [["阶段", "分组", "字段", "值", "单位", "当前文库"]];
    var current=curSample();
    S.forEach(function (s) {
      if (runStage(s.k) ? current?.loadExcluded : current?.sourceSampleId) return;
      s.pg.forEach(function (p) {
        p.f.forEach(function (a) {
          var k = a[0], kind = a[2], d = sdOf(s.k);
          if (k==='demul' && selectedLibrary()) d = libraryView(selectedLibrary(),s.k);
          if (a[3] && a[3].when && !vis(s.k, a)) return;
          var v = (kind === "auto" || kind === "gen") ? (d["__" + k] || d[k]) : d[k];
          if (v === undefined || String(v).trim() === "") return;
          var ov = d[k + "__oth"];
          if (ov && String(ov).trim()) v = String(v) + "（" + String(ov).trim() + "）";
          rows.push([s.n, p.n, a[1], String(v), (a[3] || {}).u || "", libraryStage(s.k) ? selectedLibrary().no : ""]);
        });
      });
    });
    return "\ufeff" + rows.map(function (r) {
      return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(",");
    }).join("\r\n");
  }
  function dl(text, name, mime) {
    var b = new Blob([text], { type: mime + ";charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(b); a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    toast("已导出 " + name);
  }

  /* ===== 启动 ===== */
  if (!reviewPage) load();
  /* 老数据里的 base64 图搬到文件，避免 state 越滚越大 */
  if (!reviewPage) setTimeout(function () { try { migratePhotos(); } catch (e) {} }, 1200);
  if (VIEW === "fill" && !curSample()) VIEW = "list";
  render();
  /* 不再有登录闸门，直接进入 */
  loadRemote();
  setInterval(pull, 8000);
  if (F.previewFlow && !reviewPage) {
    setInterval(pollPhonePhotos,2500);
    document.addEventListener('visibilitychange',pollPhonePhotos);
  }
  loadMe();
  function saveDraft() {
    if (VIEW !== "fill") return;
    var operation = ++operationSequence;
    clearTimeout(saveTimer);
    save();
    clearTimeout(saveTimer);      /* save 里排了防抖，这里要立刻推，先撤掉 */
    push(function (ok) { if (operation === operationSequence) toast(ok ? "草稿已保存" : "草稿未保存成功，请检查保存状态"); });
  }

  if ($("bList")) $("bList").onclick = backToList;
  if ($("bAlert")) $("bAlert").onclick = function () {
    PANEL = PANEL === "alert" ? "lab" : "alert";
    VIEW = "list";
    render();
    var pg = $("pager"); if (pg) pg.scrollTop = 0;
  };
  if ($("bAll")) $("bAll").onclick = function () {
    PANEL = PANEL === "all" ? "lab" : "all";
    VIEW = "list";
    render();
    var pg = $("pager"); if (pg) pg.scrollTop = 0;
  };

  document.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest("[data-jump-missing]")) { e.preventDefault(); jumpToMiss(); return; }
    var btn = e.target.closest && e.target.closest("[data-substage]");
    if (!btn) return;
    e.preventDefault();
    commitSubstage(btn.dataset.substage);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); e.target.blur(); }
  });

  /* 宽表格的横向操作。鼠标用户没有触控板，只看底下那条细滚动条太难找：
     一是滚动条常显且加粗（样式里做了），二给两个不用找滚动条的动作——
     按住 Shift 滚轮横移、按住表格直接拖。 */
  /* 宽表格统一处理：会横滑的表都给一套同样的动作。
     分样品表、送测表、全样本表用的是同一份代码，
     以后再加宽表只要带上这些类名，自动就有按钮和拖拽。 */
  var XSCROLL = ".ro-wrap, .sh-wrap, .all-wrap";

  function enhanceHScroll(root) {
    Array.prototype.forEach.call((root || document).querySelectorAll(XSCROLL), function (wrap) {
      if (wrap.dataset.xb) return;
      wrap.dataset.xb = "1";
      var bar = document.createElement("div");
      bar.className = "ro-nav";
      bar.innerHTML = '<span class="ro-nh"></span>' +
        '<button class="ro-b" type="button" data-ro="-1" aria-label="向左看">‹</button>' +
        '<button class="ro-b" type="button" data-ro="1" aria-label="向右看">›</button>';
      wrap.parentNode.insertBefore(bar, wrap);
      var upd = function () {
        var can = wrap.scrollWidth > wrap.clientWidth + 4;
        bar.style.display = can ? "" : "none";
        if (!can) return;
        var n = wrap.querySelectorAll("thead th").length;
        bar.querySelector(".ro-nh").textContent = n ? (n + " 列") : "";
      };
      upd();
      wrap.addEventListener("scroll", upd, { passive: true });
      if (window.ResizeObserver) { try { new ResizeObserver(upd).observe(wrap); } catch (e) {} }
      setTimeout(upd, 80);
    });
  }

  /* 翻页按钮：按 .ro-wrap 可视宽度的九成横移，
     留一成重叠，读者不会丢掉刚看的那一列。 */
  document.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("[data-ro]");
    if (!btn) return;
    var host = btn.closest(".ro-nav");
    var wrap = host && host.nextElementSibling;
    if (!wrap || !wrap.matches(XSCROLL)) return;
    var step = Math.max(160, Math.round(wrap.clientWidth * 0.9));
    wrap.scrollBy({ left: step * Number(btn.dataset.ro || 1), behavior: "smooth" });
    e.preventDefault();
  });

  document.addEventListener("wheel", function (e) {
    var wrap = e.target.closest && e.target.closest(XSCROLL);
    if (!wrap) return;
    /* 没按 Shift 就走正常竖向滚动，别抢浏览器的手感 */
    if (!e.shiftKey) return;
    if (wrap.scrollWidth <= wrap.clientWidth) return;
    wrap.scrollLeft += (e.deltaY || e.deltaX);
    e.preventDefault();
  }, { passive: false });

  var RO_SCROLL_X = 0;

  (function () {
    var drag = null;
    document.addEventListener("mousedown", function (e) {
      if (e.button !== 0) return;
      var wrap = e.target.closest && e.target.closest(XSCROLL);
      if (!wrap) return;
      if (e.target.closest("input, textarea, select, button, a")) return;
      if (wrap.scrollWidth <= wrap.clientWidth) return;
      drag = { wrap: wrap, x: e.clientX, left: wrap.scrollLeft, moved: false };
    });
    /* 记住用户把宽表格横向拖到哪儿，重画以后照原样放回去 */
  document.addEventListener("scroll", function (e) {
    var w = e.target;
    if (w && w.classList && w.classList.contains("ro-wrap")) RO_SCROLL_X = w.scrollLeft;
  }, true);

  document.addEventListener("mousemove", function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x;
      /* 挪过 3px 才算拖，否则单击选单元格的动作会被吃掉 */
      if (!drag.moved && Math.abs(dx) < 3) return;
      drag.moved = true;
      drag.wrap.classList.add("grabbing");
      drag.wrap.scrollLeft = drag.left - dx;
      e.preventDefault();
    });
    document.addEventListener("mouseup", function () {
      if (drag) drag.wrap.classList.remove("grabbing");
      drag = null;
    });
  })();
  function trackLibraryEdit(e) {
    if (e.target.closest('dialog.yz-record,.rv-login,.fbar')) return;
    DIRTY = true;
    if (VIEW !== 'fill' || !pages[pi] || !e.target.closest('.sbody')) return;
    var el=e.target.closest('[data-k]'), sk=S[pages[pi].si].k;
    if (el) draftLibraryChange(sk,el.dataset.k);
  }
  document.addEventListener("input", trackLibraryEdit, true);
  document.addEventListener("change", trackLibraryEdit, true);
  document.addEventListener('input',function(){setTimeout(persistRecoveryDraft,0);});
  document.addEventListener('change',function(){setTimeout(persistRecoveryDraft,0);});
  window.addEventListener('beforeunload',function(e){
    persistRecoveryDraft();
    if(loaded && (saving||conflictBlocked||hasPendingEdits())) {e.preventDefault();e.returnValue='有未保存内容，离开前请确认草稿。';}
  });
  document.addEventListener("click", function (e) {
    if (!e.target.closest('.sbody') || !e.target.closest('.o,.q') || !pages[pi]) return;
    var el=e.target.closest('[data-k]');
    draftLibraryChange(S[pages[pi].si].k,el ? el.dataset.k : e.target.dataset.exampleKey);
  }, true);
  // 长按顶栏标题可打开导出
  $("chip").onclick = exportPanel;
  if ($("bExport")) $("bExport").onclick = exportPanel;
  $("sheet").onclick = function (e) {
    if (libraryPreparing || recoveryBusy || e.target !== $("sheet")) return;
    /* 关掉批量表格时要一起撤掉宽版样式，不然下次开普通弹层也会变宽 */
    var wasBatch = $("sheet").classList.contains("batch");
    $("sheet").classList.remove("on");
    $("sheet").classList.remove("batch");
    if (wasBatch) { save(); render(); }
  };
  Array.prototype.forEach.call(document.querySelectorAll(".pg"), function (box) {
    box.addEventListener("scroll", function () {
      Array.prototype.forEach.call(document.querySelectorAll(".suglist.on"), function (p) {
        p.classList.remove("on");
      });
    });
  });
  window.addEventListener("resize", function () {
    Array.prototype.forEach.call(document.querySelectorAll(".suglist.on"), function (p) {
      p.classList.remove("on");
    });
    updBar();
  });
  if (!reviewPage) setInterval(save, 12000);
})();
