/* 云准 · 扩增建库送测 —— 规则适配层
   在通用表格上做三件事，不改表格本体：
   1. 列头显示字段名，并加一条阶段分组带
   2. 选项类字段给下拉，拖着选，不靠手打
   3. 提交前按规则校验，不合格退回并说明原因

   规则全部来自 yz-schema.js。要改字段先改那个文件，这里一般不用动。 */
(function () {
  'use strict';

  var S = window.YZ_SCHEMA;
  if (!S || !S.columns) return;
  var adapterScript = document.querySelector('script[src*="yz-adapter.js"]');
  if (adapterScript) {
    var sheetStyles = document.createElement('link');
    sheetStyles.rel='stylesheet';sheetStyles.href=new URL('yz-navigation.css',adapterScript.src).href;
    document.head.appendChild(sheetStyles);
  }

  // The editor and the server project the same two legacy schemas by field key.
  var seqSchema = window.YZ_SEQ_SCHEMA;
  var identity = window.YZ_IDENTITY_COLUMNS || [];
  function applyMemberOptions() {
    // 两张表的人员列共用表单名单；恢复默认时清除先前下发的选项。
    for (const schema of [S,seqSchema]) for (const col of schema?.columns || []) {
      if (col.type !== 'staff') continue;
      const role = /chk$/i.test(col.key) ? 'checker' : /op$/i.test(col.key) ? 'operator' : '';
      const names = window.YZ_MEMBER_OPTIONS?.[role];
      if (Array.isArray(names)) col.memberOptions = names;
      else delete col.memberOptions;
    }
  }
  applyMemberOptions();
  window.addEventListener('yunzhun-member-options',applyMemberOptions);
  for (const schema of [S,seqSchema]) {
    const company=schema?.columns?.find(c=>c.key==='seqco');
    if (company) company.options=['诺禾','瑞普基因','海普洛斯 · 华大'];
    const ref=schema?.columns?.find(c=>c.key==='seqno');
    if (ref) ref.label='文库编号';
    if (ref && identity.length) schema.columns.splice(1,0,...identity.map(c=>({...c,group:'pre',readonly:true,identity:true})));
  }
  if (seqSchema?.columns && S.columns.some(c => c.group === 'seq')) {
    var original = new Map(S.columns.map(c => [c.key, c]));
    var extra = new Map(seqSchema.columns.filter(c => c.group === 'add').map(c => [c.key, c]));
    seqSchema.columns = seqSchema.columns.filter(c => c.group !== 'add')
      .map(c => c.pull && c.key !== 'seqno' && original.has(c.key) ? original.get(c.key) : c)
      .concat(S.columns.filter(c => c.group === 'add').map(c => extra.get(c.key) || c));
    var platform = seqSchema.columns.find(c => c.key === 'plat');
    if (platform) platform.options = ['Illumina X plus','Illumina NovaSeq 6000','华大','真迈'];
    seqSchema.groups.add = S.groups.add;
    S.columns = S.columns.filter(c => c.group !== 'seq' && c.group !== 'add');
  }
  var COLS = S.columns;
  var GROUPS = S.groups || {};
  var STAFF = S.staff || [];

  /* 这层规则只属于「扩增建库送测」那张表。
     页面里现在还有项目表、开票回款等别的表，它们各有各的列，
     不认标题就会把扩增表的阶段带和字段名盖到别人头上。 */
  var YZ_DOC_TITLE = '扩增建库送测';

  function currentTitle() {
    var el = document.getElementById('workbookTitle');
    var t = el && el.value ? el.value : '';
    if (!t) t = String(document.title || '').replace(/\s*·\s*表格$/, '');
    return String(t).trim();
  }

  function isLinkedBook() {
    return identity.length ? /\/d\/demo\/?$/.test(location.pathname) : currentTitle() === YZ_DOC_TITLE;
  }
  function inScope() {
    if (!isLinkedBook()) return false;
    var active = document.querySelector('#sheetTabs .sheet-tab.is-active');
    return !active || active === document.querySelector('#sheetTabs .sheet-tab') || onSecondSheet();
  }

  function onSecondSheet() {
    return !!(window.YZ_SEQ_SCHEMA?.columns && window.YZ_SEQ?.onSeqSheet());
  }

  function activeColumns() {
    return onSecondSheet() ? window.YZ_SEQ_SCHEMA.columns : COLS;
  }

  // 筛选、复制和导出没有分组带，给同名列保留所属分组。
  function fieldLabel(col, i) {
    var label = col.label || String(i + 1);
    return col.group === 'add' && !label.startsWith('加测') ? '加测 · ' + label : label;
  }

  /** 切到别的表时把自己画上去的东西撤干净，别留痕。 */
  function teardown(second) {
    var band = document.getElementById('yzBand');
    if (band) band.remove();
    bandBar = null;
    bandTrack = null;
    document.body.classList.toggle('yz-on',second);
    closePicker();
    showSyncUi(second);
    window.YZ._wDone = false;
  }

  /* index 编号不是一张固定清单，它跟着「index 种类」走：
     选了 10X_NT 就只出 SI-NT-*，不会混进别的种类的编号。
     候选表在 yz-index-nums.js，来自对方 10·20 交来的 8 份附件，共 801 条。 */
  var IDX_TABLE = window.YZ_INDEX_NUMS || { alias: {}, tables: {} };
  var COL_IDXKIND = -1, COL_IDX = -1;
  var COL = {};                     // key -> 列号，自动计算要按名字找列
  COLS.forEach(function (c, i) {
    COL[c.key] = i;
    if (['cdnap','libp'].includes(c.key) && c.options?.length===1 && c.options[0]==='SPRI') c.readonly=true;
    if (c.key === 'idxkind') COL_IDXKIND = i;
    if (c.key === 'idx') COL_IDX = i;
  });

  /* ---------- 自动计算 ----------
     cDNA总量 = cDNA浓度 × 扩增产物体积，文库总量同理。
     体积是「30ul」这种带单位的档位，只取数字；选「其他」算不出来就不填。 */
  var AUTO = [
    { out: 'cdnat', a: 'cdna', b: 'cdnv' },
    { out: 'libtotal', a: 'libc', b: 'libv' }
  ];

  function numOf(raw) {
    var t = String(raw == null ? '' : raw).trim();
    var m = /^-?\d+(\.\d+)?/.exec(t);
    return m ? Number(m[0]) : null;
  }

  /** 算一格总量；算不出来返回 null。 */
  function totalOf(r, rule) {
    var a = numOf(readCell(r, COL[rule.a]));
    var b = numOf(readCell(r, COL[rule.b]));
    if (a === null || b === null) return null;
    var v = a * b;
    if (!isFinite(v)) return null;
    // 保留一位小数，够用又不晃眼
    return String(Math.round(v * 10) / 10);
  }

  /** 重算一行里所有自动列，返回改了几格。 */
  function recalcRow(r) {
    var n = 0;
    AUTO.forEach(function (rule) {
      var c = COL[rule.out];
      if (c === undefined) return;
      var want = totalOf(r, rule);
      if (want === null) return;
      if (window.YZ.writeQuiet && window.YZ.writeQuiet(r, c, want)) n++;
    });
    return n;
  }

  /** 界面上的种类名 → 候选表里的键。只有 A 要换成「国产修改版」。 */
  function kindKey(kind) {
    var k = String(kind == null ? '' : kind).trim();
    if (!k) return '';
    return IDX_TABLE.alias[k] || k;
  }

  /** 某一种类下的全部编号；种类没选或表里没有就返回空数组。 */
  function numsOfKind(kind) {
    var key = kindKey(kind);
    if (!key) return [];
    var list = (IDX_TABLE.tables || {})[key];
    return Array.isArray(list) ? list : [];
  }

  /* ---------- 规则校验 ---------- */
  function validDate(v) {
    if (!/^\d{8}$/.test(v)) return '日期要 8 位数字，例：20261116';
    var m = Number(v.slice(4, 6)), d = Number(v.slice(6, 8));
    if (m < 1 || m > 12) return '月份不对';
    if (d < 1 || d > 31) return '日期不对';
    return null;
  }

  function check(c, v) {
    var col = COLS[c];
    if (!col) return null;                 // 规则表之外的列，放行
    // 只读列（测序编号、上机次数）由实验台给，人不能改
    if (col.readonly) return '这列由实验台带入，不能手改';
    v = v == null ? '' : String(v).trim();
    if (!v) return null;                   // 空值一律放行，这表是分批填的

    if (col.type === 'date') return validDate(v);
    if (col.type === 'num') {
      return /^-?\d+(\.\d+)?$/.test(v) ? null : '要填数字';
    }
    if (col.type === 'staff') {
      return (col.memberOptions || STAFF).includes(v) ? null : '要从人员名单里选';
    }
    if (col.type === 'select') {
      var list = col.options || [];
      return list.indexOf(v) >= 0 ? null : '要从清单里选';
    }
    return null;
  }

  /* index 编号要跟种类对得上：选了 10X_NT 却填 SI-TT-A1 就是错的。
     种类没选就只放行不拦，让人能先填编号后补种类。 */
  function checkIdx(r, v) {
    var kind = readCell(r, COL_IDXKIND);
    if (!String(kind).trim()) return null;
    var list = numsOfKind(kind);
    if (!list.length) return null;
    return list.indexOf(v) >= 0 ? null : ('这个编号不在「' + kind + '」的清单里');
  }

  // 给表格本体调用的钩子：返回非空字符串就表示拦下这次写入。
  // 只有扩增表才按这套规则拦，别的表列含义完全不同，不能套用。
  window.YZ = window.YZ || {};
  window.YZ.isLinkedBook = isLinkedBook;
  window.YZ.check = function (r, c, v) {
    if (!inScope()) return null;
    var msg = check(c, v);
    var raw = v == null ? '' : String(v).trim();
    if (!msg && c === COL_IDX && raw) msg = checkIdx(r, raw);
    return msg ? COLS[c].label + '：' + msg : null;
  };
  window.YZ.toast = function (msg) { toast(msg); };

  /* ---------- 等表格渲染出来 ---------- */
  var bandBar, bandTrack, picker;

  function ready() {
    var editor=document.getElementById('editorView');
    // The editor DOM and read() exist before the asynchronous workbook load finishes.
    if (!editor || editor.hidden || (homeView && !editor.querySelector('#cellsLayer .cell'))) return false;
    return document.getElementById('colHeaderTrack') && document.getElementById('gridShell');
  }

  /* ---------- 阶段分组带 ---------- */
  function ensureBand() {
    var shell = document.getElementById('gridShell');
    if (!shell || document.getElementById('yzBand')) return;
    bandBar = document.createElement('div');
    bandBar.id = 'yzBand';
    bandBar.className = 'yz-band';
    bandTrack = document.createElement('div');
    bandTrack.id = 'yzBandTrack';
    bandTrack.className = 'yz-band-track';
    bandBar.appendChild(bandTrack);
    shell.appendChild(bandBar);
    document.body.classList.add('yz-on');
  }

  function heads() {
    return Array.prototype.slice.call(
      document.querySelectorAll('#colHeaderTrack .col-head')
    );
  }

  // 阶段按列连续合并：同一阶段的相邻列并成一格，和原表的分段一致
  function paintBand() {
    if (!bandTrack) return;
    var hs = heads();
    if (!hs.length) return;

    var spans = [];
    for (var i = 0; i < hs.length; i++) {
      var col = COLS[i];
      var left = parseFloat(hs[i].style.left) || 0;
      var width = parseFloat(hs[i].style.width) || 0;
      if (!col) continue;
      var last = spans[spans.length - 1];
      if (last && last.g === col.group) {
        last.width = left + width - last.left;
      } else {
        spans.push({ g: col.group, left: left, width: width });
      }
    }

    var frag = document.createDocumentFragment();
    spans.forEach(function (sp) {
      var meta = GROUPS[sp.g];
      var el = document.createElement('div');
      el.className = 'yz-band-cell yz-g-' + sp.g;
      el.style.left = sp.left + 'px';
      el.style.width = Math.max(0, sp.width) + 'px';
      el.textContent = meta ? meta.name : sp.g;
      // 前序带入这一段是别人已经录好的，加个"已知"签，一眼看出不用填
      if (sp.g === 'pre') {
        var tag = document.createElement('span');
        tag.className = 'yz-known-tag';
        tag.textContent = '已知';
        el.appendChild(tag);
      }
      if (meta && meta.hint) el.title = meta.hint;
      frag.appendChild(el);
    });
    bandTrack.replaceChildren(frag);
    bandTrack.style.width = (hs.length ? parseFloat(hs[hs.length - 1].style.left) + parseFloat(hs[hs.length - 1].style.width) : 0) + 'px';
    syncScroll();
  }

  // 分组带要跟着表格横向滚动，否则一动就错位
  function syncScroll() {
    if (!inScope() || onSecondSheet()) return;
    var vp = document.getElementById('gridViewport');
    if (!vp) return;
    if (bandTrack) bandTrack.style.transform = 'translate3d(' + (-vp.scrollLeft) + 'px, 0, 0)';
    applyFreeze(vp, bandTrack);
  }

  /* ---------- 冻结测序编号列 ----------
     表格是绝对定位、整层随视口平移，所以没法定住某一格。
     做法是反向补偿：横向滚过这一列的位置后，把它平移同样的距离，
     视觉上就钉在左边不动了；没滚到时保持原位，不多此一举。 */
  var FREEZE_COL = -1;
  COLS.forEach(function (c, i) { if (c.key === 'seqno') FREEZE_COL = i; });
  // 告诉表格本体：这一列必须始终在渲染范围内，否则滚远了它就不画了，冻结会空
  window.YZ_FREEZE_COL = FREEZE_COL;

  /** 冻结列现在在哪、多宽，从列头读，列宽拖过也跟着变。 */
  function freezeGeom() {
    var head = document.querySelector('#colHeaderTrack .col-head[data-col="' + FREEZE_COL + '"]');
    if (!head) return null;
    return {
      left: parseFloat(head.style.left) || 0,
      width: parseFloat(head.style.width) || 0
    };
  }

  // 单元格是滚动时整批重建的，建完那一刻补一次，位移才不会丢
  window.YZ_AFTER_RENDER = function () {
    if (inScope()) applyFreeze();
    applyFilter();
  };

  // 一处偏移同时驱动分组、表头和虚拟行，重绘的新行自动继承。
  function applyFreeze(vp, track) {
    if (FREEZE_COL < 0) return;
    vp = vp || document.getElementById('gridViewport');
    var g = freezeGeom();
    if (!vp || !g) return;
    var offset = Math.max(0, vp.scrollLeft - g.left);
    var shell = document.getElementById('gridShell');
    shell.style.setProperty('--yz-offset', offset + 'px');
    // 分组名居中在可见区，窄屏滑到末列也能认出当前分组。
    if (track) {
      var start = vp.scrollLeft + g.width, end = vp.scrollLeft + vp.clientWidth;
      for (var band of track.children) {
        if (band.classList.contains('yz-g-pre')) {
          // Only the reference stays pinned. Its group must not cover the next headers.
          band.dataset.fullWidth ||= parseFloat(band.style.width);
          band.style.width=Math.max(g.width,Number(band.dataset.fullWidth)-offset)+'px';
          continue;
        }
        var x = parseFloat(band.style.left), w = parseFloat(band.style.width);
        var l = Math.max(0, start - x), r = Math.max(0, x + w - end);
        band.style.paddingInline = Math.min(w,l) + 'px ' + Math.min(w,r) + 'px';
        band.style.color = w-l-r < 48 ? 'transparent' : '';
      }
    }
    // 选框由独立图层重建。只移动编号本身的框，其他列的框在固定栏下方裁掉。
    var overlay = document.getElementById('overlayLayer');
    if (!overlay) return;
    var box = overlay.querySelector('.selection-box');
    var single = box && parseFloat(box.style.left) === g.left && parseFloat(box.style.width) === g.width;
    overlay.classList.toggle('yz-id-selection', !!single);
    overlay.style.setProperty('--yz-clip', offset && !single ? (vp.scrollLeft + g.width) + 'px' : '0px');
  }
  window.YZ.pinIdentity = applyFreeze;

  /* ---------- 列头换字段名 ---------- */
  function paintHeads() {
    var hs = heads();
    hs.forEach(function (h, i) {
      var col = COLS[i];
      if (!col) return;
      /* 单位直接写进表头：cDNA浓度(ng/μL)。
         以前单位只在悬停提示里，填数的人得先悬停才知道填的是 ng 还是 μg ——
         这一格本来就不该靠猜。 */
      var full = col.unit ? (col.label + '(' + col.unit + ')') : col.label;
      if (h.dataset.yzLabel === full && h.textContent === full) return;
      h.dataset.yzLabel = full;
      var resizer = h.querySelector('.col-resizer');
      h.textContent = full;
      if (resizer) h.appendChild(resizer);   // 拖列宽的手柄不能被冲掉
      var t = col.type === 'date' ? '日期，8 位数字'
            : col.type === 'num' ? '数字'
            : col.type === 'select' ? '从清单选'
            : col.type === 'staff' ? '从人员名单选' : '文本';
      h.title = full + '（' + (col.readonly?'只读':t) + '）';
    });
  }

  /* ---------- 下拉选择 ---------- */
  /** 取某一格的值；表格本体没暴露按行读的话退化成读 DOM。 */
  function readCell(r, c) {
    if (window.YZ.read) {
      var v = window.YZ.read(r, c);
      if (v !== undefined && v !== null) return String(v);
    }
    var cell = document.querySelector('.cell[data-row="' + r + '"][data-col="' + c + '"]');
    return cell ? (cell.textContent || '') : '';
  }

  function optionsFor(c, r) {
    if (!inScope() || onSecondSheet()) return null;
    var col = COLS[c];
    if (!col || col.readonly) return null;
    if (col.type === 'staff') return (col.memberOptions || STAFF).slice();
    if (col.type === 'select') return (col.options || []).slice();
    // index 编号：跟着同一行的 index 种类走
    if (c === COL_IDX && COL_IDXKIND >= 0) {
      if (r == null) return null;          // 不知道哪一行就没法判断种类
      var kind = readCell(r, COL_IDXKIND);
      if (!String(kind).trim()) return null;
      return numsOfKind(kind);
    }
    return null;
  }

  function cellRect(r, c) {
    var cell = document.querySelector('.cell[data-row="' + r + '"][data-col="' + c + '"]');
    if (cell) return cell.getBoundingClientRect();
    var vp = document.getElementById('gridViewport');
    return vp ? vp.getBoundingClientRect() : null;
  }

  var pickerAt = null;   // 当前弹层贴着的格子，用来判断"又点了同一格"

  function closePicker() {
    if (picker) { picker.remove(); picker = null; }
    pickerAt = null;
  }

  function togglePicker(r, c) {
    if (picker && pickerAt && pickerAt.r === r && pickerAt.c === c) {
      closePicker();
      return;
    }
    openPicker(r, c);
  }

  function openPicker(r, c) {
    var list = optionsFor(c, r);
    if (!list || !list.length) {
      // index 编号但种类还没选：直接说清楚，别让人对着空白框发愣
      if (c === COL_IDX && COL_IDXKIND >= 0 && !String(readCell(r, COL_IDXKIND)).trim()) {
        toast('先在左边选 index 种类，编号才会出来');
      }
      return;
    }
    closePicker();

    var rect = cellRect(r, c);
    if (!rect) return;

    var box = document.createElement('div');
    box.className = 'yz-picker';
    var head = document.createElement('div');
    head.className = 'yz-picker-head';
    head.textContent = COLS[c].label;
    box.appendChild(head);

    var cur = '';
    var cell = document.querySelector('.cell[data-row="' + r + '"][data-col="' + c + '"]');
    if (cell) cur = cell.textContent || '';

    /* 候选多的时候（index 编号一下就是几百条）给一个搜索框：
       打两个字符就把列表收窄，不用在长串里滚。
       只对长清单开，三五个选项的下拉加个搜索框反而碍事。 */
    var SEARCH_MIN = 12;
    var q = '';
    var input = null;
    if (list.length > SEARCH_MIN) {
      input = document.createElement('input');
      input.className = 'yz-picker-q';
      input.type = 'text';
      input.placeholder = '输入关键字筛选（' + list.length + ' 条）';
      input.autocomplete = 'off';
      box.appendChild(input);
    }

    var body = document.createElement('div');
    body.className = 'yz-picker-body';

    function paintBody() {
      body.textContent = '';
      var kw = q.trim().toLowerCase();
      var shown = 0;
      list.forEach(function (v) {
        if (kw && String(v).toLowerCase().indexOf(kw) < 0) return;
        shown++;
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'yz-opt' + (v === cur ? ' is-cur' : '');
        b.textContent = v;
        b.addEventListener('click', function () {
          write(r, c, v);
          closePicker();
          stepDown(r, c);      // 选完顺着往下填，少按一次键
        });
        body.appendChild(b);
      });
      if (!shown) {
        var none = document.createElement('div');
        none.className = 'yz-picker-none';
        none.textContent = '没有匹配的编号';
        body.appendChild(none);
      }
      if (cur) {
        var clr = document.createElement('button');
        clr.type = 'button';
        clr.className = 'yz-opt yz-opt-clear';
        clr.textContent = '清空这一格';
        clr.addEventListener('click', function () {
          write(r, c, '');
          closePicker();
        });
        body.appendChild(clr);
      }
    }

    if (input) {
      input.addEventListener('input', function () {
        q = input.value || '';
        paintBody();
        body.scrollTop = 0;
      });
      // 输入框里按回车：唯一命中就直接选中，省一次点击
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          var kw = q.trim().toLowerCase();
          var hits = list.filter(function (v) {
            return !kw || String(v).toLowerCase().indexOf(kw) >= 0;
          });
          if (hits.length === 1) {
            write(r, c, hits[0]);
            closePicker();
            stepDown(r, c);
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closePicker();
        }
      });
    }

    paintBody();
    box.appendChild(body);

    // 贴着格子右下角展开，超出视口就往回挪
    var left = rect.left, top = rect.bottom + 4;
    box.style.left = left + 'px';
    box.style.top = top + 'px';
    document.body.appendChild(box);
    var br = box.getBoundingClientRect();
    if (br.right > window.innerWidth - 8) box.style.left = Math.max(8, window.innerWidth - br.width - 8) + 'px';
    if (br.bottom > window.innerHeight - 8) box.style.top = Math.max(8, rect.top - br.height - 4) + 'px';
    picker = box;
    pickerAt = { r: r, c: c };
  }

  function stepDown(r, c) {
    if (!window.YZ.moveTo) return;
    window.YZ.moveTo(r + 1, c);
  }

  function write(r, c, v) {
    if (!window.YZ.write) return;
    var bad = window.YZ.check(r, c, v);
    if (bad) { toast(bad); return; }
    window.YZ.write(r, c, v);
    if (inScope() && !onSecondSheet()) afterEdit(r, c);
  }

  /** 改完一格后，如果这格参与自动计算，把这一行的总量补上。 */
  function afterEdit(r, c) {
    var touched = AUTO.some(function (rule) {
      return c === COL[rule.a] || c === COL[rule.b];
    });
    if (!touched) return;
    if (recalcRow(r) > 0 && window.YZ.commit) window.YZ.commit();
  }

  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('is-visible');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.classList.remove('is-visible'); }, 2600);
  }

  /* ---------- 事件接管 ---------- */
  function activeCell() {
    return window.YZ && window.YZ.sel ? window.YZ.sel() : null;
  }

  function cellAt(target) {
    var el = target && target.closest ? target.closest('.cell') : null;
    if (!el) return null;
    return { r: Number(el.dataset.row), c: Number(el.dataset.col) };
  }

  function bind() {
    var vp = document.getElementById('gridViewport');
    if (!vp || vp.dataset.yzBound) return;
    vp.dataset.yzBound = '1';

    vp.addEventListener('scroll', syncScroll, { passive: true });

    // Range deletes and clipboard writes bypass the editor's per-cell check.
    function protectIdentity(e) {
      if (!identity.length || !inScope() || e.target!==vp) return;
      const cell=activeCell(), anchor=window.YZ.anchor?.() || cell;
      if (!cell || Math.min(cell.c,anchor.c)>identity.length) return;
      if (e.type==='keydown' && !['F2','Delete','Backspace'].includes(e.key) &&
          (e.ctrlKey || e.metaKey || e.altKey || e.key.length!==1)) return;
      e.preventDefault();e.stopImmediatePropagation();toast('身份信息由实验台带入，不能手改');
    }
    for (const type of ['keydown','paste','cut']) vp.addEventListener(type,protectIdentity,true);

    // The virtual grid hit-tests by scroll position, not by the painted cell.
    vp.addEventListener('pointerdown', function (e) {
      if (!inScope() || !vp.scrollLeft || e.button !== 0 || !window.YZ.moveTo) return;
      var p = cellAt(e.target);
      if (!p || p.c !== FREEZE_COL) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      var left = vp.scrollLeft, top = vp.scrollTop;
      window.YZ.moveTo(p.r, p.c);
      vp.scrollTo(left, top);
      applyFreeze(vp);
    }, true);

    // 双击下拉类字段：直接给清单，不让手打
    vp.addEventListener('dblclick', function (e) {
      var p = cellAt(e.target);
      if (inScope() && p && (p.c === FREEZE_COL || activeColumns()[p.c]?.identity)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (!p || !optionsFor(p.c, p.r)) return;
      e.preventDefault();
      e.stopPropagation();
      setTimeout(function () { togglePicker(p.r, p.c); }, 0);
    }, true);

    // 键入字母数字时，下拉字段改成弹清单，避免打出不在清单里的值
    vp.addEventListener('keydown', function (e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var ed = document.getElementById('cellEditor');
      if (ed && !ed.hidden) return;          // 编辑框开着，键盘归它
      if (e.target && e.target.id === 'cellEditor') return;
      var a = activeCell();
      if (!a || !optionsFor(a.c, a.r)) return;
      if (e.key.length !== 1 && e.key !== 'Enter' && e.key !== 'F4' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      togglePicker(a.r, a.c);
    }, true);
  }

  // 表格本体在捕获阶段就吃掉了鼠标事件，冒泡层收不到，
  // 所以这里挂在 window 的捕获阶段，抢在它前面判断要不要收起。
  function onAnyDown(e) {
    if (!picker) return;
    if (picker.contains(e.target)) return;   // 点在清单里，交给选项自己处理
    closePicker();
  }
  window.addEventListener('pointerdown', onAnyDown, true);
  window.addEventListener('mousedown', onAnyDown, true);
  window.addEventListener('touchstart', onAnyDown, true);
  window.addEventListener('wheel', function () { closePicker(); }, { capture: true, passive: true });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (picker) { closePicker(); }
    }
  }, true);

  /* ---------- 首次进入时按规则表铺列宽 ---------- */
  function applyWidths() {
    if (!window.YZ.setWidths) return;
    if (window.YZ._wDone) return;
    // 表里已经存过列宽就尊重用户调过的样子，不再覆盖
    if (window.YZ.getWidths && window.YZ.getWidths() > 0) { window.YZ._wDone = true; return; }
    window.YZ._wDone = true;
    var widths = {};
    COLS.forEach(function (c, i) { if (c.w) widths[i] = c.w; });
    window.YZ.setWidths(widths);
  }

  /* ---------- 主循环 ---------- */
  var lastSheet = '';
  function tick() {
    if (qcView?.active()) return;
    if (linkedOrder?.fresh && openLinkedBook()) return;
    if (!ready()) return;
    /* 筛选是通用能力，所有表都要有：先挂上，再判断是不是扩增表。
       以前放在 inScope 后面，结果只有「扩增建库送测」有筛选，
       项目表、开票回款打开就是什么都没有。 */
    ensureFilter();
    var scope=inScope(), second=scope && onSecondSheet();
    var sheet=location.pathname+'|'+(document.querySelector('#sheetTabs .sheet-tab.is-active')?.dataset.sheetId || '')+'|'+scope;
    if (lastSheet!==sheet) {
      // The editor reuses header nodes. Only the active sheet owns their labels and band.
      lastSheet=sheet;
      closePicker();
      FLT.resetView?.();
      if (linkedOrder) linkedOrder.dirty=true;
      if (!scope || second) teardown(second);
      window.YZ_FREEZE_COL=scope ? FREEZE_COL : -1;
      if (scope) bind();
      heads().forEach(function(h,i){
        if (!scope && (h.dataset.yzLabel || h.dataset.yzSeqLabel)) {
          var grip=h.querySelector('.col-resizer');
          h.textContent=colLetter(i);h.removeAttribute('title');
          if (grip) h.appendChild(grip);
        }
        if (!scope || second) delete h.dataset.yzLabel;
        if (!second) delete h.dataset.yzSeqLabel;
      });
      if (second) window.YZ_SEQ_AFTER_RENDER?.();
    }
    syncFilterCols();
    if (scope && linkedOrder && FLT.link && window.YZ.read && (linkedOrder.fresh || linkedOrder.dirty)) FLT.link();
    if(scope && second){showSyncUi(true);bindSync();return;}
    if (!scope) return;
    ensureBand();
    paintHeads();
    paintBand();
    applyWidths();
    showSyncUi(true);
    bindSync();
    recalcAll();
  }

  /* 打开表时把有数据的行都算一遍。只算一次，避免每帧重复。
     表可能几百行，但要算的只是已经填了浓度的那些。 */
  var recalcDone = false;
  function recalcAll() {
    if (recalcDone) return;
    if (!window.YZ.read || !window.YZ.sel) return;
    recalcDone = true;
    var n = 0;
    var emptyRun = 0;
    for (var r = 0; r < 2000; r++) {
      var cdna = readCell(r, COL.cdna), cdnv = readCell(r, COL.cdnv);
      var libc = readCell(r, COL.libc), libv = readCell(r, COL.libv);
      if (!cdna && !cdnv && !libc && !libv) {
        // 连续 20 行都没料就认为到底了；中间有空的但后面还有，不算到底
        if (++emptyRun >= 20) break;
        continue;
      }
      emptyRun = 0;
      n += recalcRow(r);
    }
    if (n > 0 && window.YZ.commit) window.YZ.commit();
  }

  /* ---------- 筛选 ----------
     一张表几十列上百行，找「某个销售、某个实验室、还没回款」的单子，
     只能靠眼睛一行行扫。这里给一条筛选栏：一列一个条件，条件之间是
     「同时满足」。命中的行高亮，其余压暗；要看细节就摊开结果小表。
     不动单元格、不动行高，所以不会把数据搞乱，清除后立刻复原。 */
  var FLT = { q: '', rows: null, bar: null, ncol: 0, sig: '', conds: [], labels: [] };
  // Extra search fields do not duplicate the columns already shown in the grid.
  var orderView=null,viewSignature='',showDispatchUnits=false;
  var viewFields=[['orderNo','订单号'],['runName','上机样本名'],['ldate','上机日期'],['kittype','试剂盒类型'],
    ['model','测序平台型号'],['partsText','各文库下单量'],['sentParts','分批送出'],['sent','累计已送'],
    ['remaining','剩余'],['receivedG','分次收到（G）'],['receivedM','分次收到（M）']].filter(([key])=>!identity.some(c=>c.key===key));
  var dispatchKeys=['sentParts','sent','remaining'];
  function dispatchUnit(item){return item.unit || 'G';}
  // Legacy G-only exports retain numeric cells. Mixed books label each row;
  // conflicting batches keep their own units and never form a combined sum.
  window.YZ.dispatchView=function(row,withUnit=true){
    var unit=dispatchUnit(row),suffix=withUnit?' '+unit:'';
    var conflict=row.unitConflict || !['G','M'].includes(unit) || row.batches.some(b=>dispatchUnit(b)!==unit);
    if(conflict)return {conflict:true,sent:'待核对',remaining:'待核对',
      sentParts:row.batches.map(b=>(b.amount ?? '待核')+' '+dispatchUnit(b)).join('；')};
    var display=value=>value==null?'':value+suffix;
    return {sent:display(row.sent),remaining:display(row.remaining),
      sentParts:row.batches.length?row.batches.map(b=>b.amount ?? '待核').join('+')+suffix:''};
  };
  window.YZ.setOrderView=function(rows){
    var next=rows && new Map();
    var units=!!rows && [...rows.values()].some(r=>!r.loadExcluded && (r.unitConflict || dispatchUnit(r)!=='G' || r.batches.some(b=>dispatchUnit(b)!=='G')));
    rows?.forEach(function(row,ref){
      if(row.loadExcluded)return;
      var dispatch=window.YZ.dispatchView(row,units);
      next.set(ref,viewFields.map(function([key]){return String(dispatch[key] ?? row[key] ?? '');}));
    });
    var signature=next?JSON.stringify([...next]):'';
    if(signature===viewSignature && units===showDispatchUnits)return;
    viewSignature=signature;orderView=next;showDispatchUnits=units;
    syncFilterCols();FLT.refreshView?.();
  };
  function linkedView(){return orderView && inScope() && /\/d\/demo\/?$/.test(location.pathname);}
  function queryCell(r,c){
    if(c<FLT.nativeCount)return readCell(r,c);
    var ref=String(window.YZ.read(r,0) ?? '').trim();
    return orderView?.get(ref)?.[c-FLT.nativeCount] || '';
  }
  window.YZ.firstMatchedRow=r=>!FLT.rows || FLT.rows.has(r) ? r : (FLT.rows.values().next().value ?? null);
  var linkedOrder = null;
  // Only open a unique matching workbook from the home page. Never switch an editor away from unsaved work.
  function openLinkedBook(){
    var home=document.getElementById('homeView');
    if(!home || home.hidden) return false;
    var candidates=Array.from(home.querySelectorAll('.doc-open')).filter(function(b){
      return b.querySelector('.doc-row-title')?.textContent.trim()===YZ_DOC_TITLE;
    });
    if(candidates.length===1 && !linkedOrder.opening){
      document.getElementById('linkedBookNote')?.remove();
      linkedOrder.opening=true;
      candidates[0].click();
    }else if(candidates.length!==1 && home.querySelector('.doc-row,.empty-state') && !home.querySelector('#linkedBookNote')){
      var note=document.createElement('p');note.id='linkedBookNote';note.setAttribute('role','status');
      note.textContent='请核对关联工作簿：'+YZ_DOC_TITLE;
      home.querySelector('.home-header')?.after(note);
    }
    return true;
  }
  var homeView=document.getElementById('homeView');
  var qcView=homeView && adapterScript && createQcSheet();
  if(homeView)new MutationObserver(function(){
    qcView?.entry();
    if(linkedOrder?.fresh) schedule();
  }).observe(homeView,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
  window.addEventListener('message',function(e){
    if (parent===window || e.origin!==location.origin || e.source!==parent) return;
    var message=e.data;
    if(message?.type==='yunzhun-resume' && qcView?.active())return qcView.resume();
    if (message?.type==='yunzhun-resume' && inScope()) {
      refreshSync();
      if(linkedOrder){linkedOrder.dirty=true;schedule();}
    }
    if (message?.type!=='yunzhun-focus-order' || !message.no || !Array.isArray(message.refs)) return;
    if(qcView?.active() && !qcView.leave())return;
    linkedOrder={no:message.no,refs:new Set(message.refs),fresh:true};
    if(homeView?.hidden && ready() && !inScope())toast('请先保存当前表格，再打开「'+YZ_DOC_TITLE+'」核对本单');
    schedule();
  });

  // 库检来自档案投影，不注册文档 ID，也不让工作簿路由接管 #qc。
  function createQcSheet(){
    const api=new URL('api/library-archive',adapterScript.src).href;
    const mailUrl=new URL('../mail-archive/',adapterScript.src).href;
    const editor=document.getElementById('editorView');
    const sheet=add(document.body,'main',null,'yz-qc');
    sheet.id='yzQc';sheet.hidden=true;
    sheet.innerHTML=`<header><button type="button" class="ghost-btn yz-back" data-back>表格列表</button>
      <h1>库检记录</h1><button type="button" class="ghost-btn" data-pending hidden>待关联</button>
      <button type="button" class="primary-btn" data-new hidden>新增报告</button></header>
      <div class="qc-tools"><select aria-label="筛选字段"><option value="">全部字段</option>
        <option value="ref">文库编号</option><option value="orderNo">订单号</option>
        <option value="vendor">外送公司</option><option value="externalNo">报告号</option></select>
        <input type="search" aria-label="搜索库检记录" placeholder="文库编号、订单号、公司或报告号" autocomplete="off">
        <button type="button" class="ghost-btn" data-reset>清除</button>
        <button type="button" class="ghost-btn" data-refresh>刷新</button></div>
      <div class="qc-scroll" tabindex="0" aria-label="库检记录表格"><table aria-label="库检记录">
        <thead><tr><th>文库编号</th><th>报告数据</th><th>附件</th><th>订单号 / 样本名</th>
        <th>外送公司 / 报告号</th><th>日期</th></tr></thead><tbody></tbody></table>
        <p class="qc-empty" role="status"></p></div>
      <footer><span data-total></span><div hidden><button type="button" class="ghost-btn" data-prev>上一页</button>
        <span data-page></span><button type="button" class="ghost-btn" data-next>下一页</button></div></footer>`;
    const $=key=>sheet.querySelector(key),list=$('tbody'),scroll=$('.qc-scroll'),empty=$('.qc-empty');
    const filter=$('select'),query=$('input'),pending=$('[data-pending]'),create=$('[data-new]');
    const back=$('[data-back]'),refresh=$('[data-refresh]'),prev=$('[data-prev]'),next=$('[data-next]');
    const pageSize=40, active=()=>!sheet.hidden;
    const image=f=>/^image\//.test(f.type),fileUrl=f=>api+'?file='+encodeURIComponent(f.id);
    const value=f=>[f.value,f.unit].filter(v=>v!=null && v!=='').join(' ');
    let rows=[],page=0,serial=0,loading=false,mailFrame=null,returnUrl='',previousTitle='';
    for(const [el,id] of [[back,'backToList'],[create,'newDocBtn']]){
      const icon=document.querySelector('#'+id+' svg');if(icon)el.prepend(icon.cloneNode(true));
    }
    function add(parent,tag,label,cls){
      const el=document.createElement(tag);
      if(cls)el.className=cls;
      if(label!=null)el.textContent=label;
      parent.append(el);return el;
    }
    function entry(){
      const docs=homeView.querySelector('.doc-list');
      if(!docs || docs.querySelector('#yzQcEntry'))return;
      const row=add(docs,'li',null,'doc-row');row.id='yzQcEntry';
      const button=add(row,'button',null,'doc-open');button.type='button';
      button.setAttribute('aria-label','打开「库检记录」');
      add(button,'span','库检记录','doc-row-title');
      add(button,'span','文库编号 · 报告数据 · 图片与原件','doc-row-preview');
      add(row,'span','查看记录','qc-open');
      row.onclick=()=>{if(!homeView.hidden)openQc();};
    }
    async function read(suffix){
      const res=await fetch(api+suffix,{cache:'no-store',signal:AbortSignal.timeout(15000)});
      const data=await res.json().catch(()=>null);
      if(!res.ok || !data?.ok || !Array.isArray(data.rows) || (suffix && !Number.isInteger(data.pendingCount)))
        throw Error(data?.error || '库检记录暂不可用，请刷新重试');
      return data;
    }
    function notice(error){return error.name==='Error'?error.message:'库检档案读取失败，请刷新重试';}
    function attachment(parent,file){
      const link=add(parent,'a',null,'qc-file');link.href=fileUrl(file);
      if(image(file)){
        link.target='_blank';link.rel='noopener';link.title='查看原图';
        const img=add(link,'img');img.alt=file.name;img.loading='lazy';img.src=link.href;
      }else link.download=file.name;
      add(link,'span',file.name);
    }
    function dialog(title,kind){
      const box=add(sheet,'dialog',null,kind),bar=add(box,'header');box.setAttribute('aria-label',title);
      add(bar,'h2',title);
      const close=add(bar,'button',kind==='qc-mail'?'返回库检记录':'关闭','ghost-btn');
      close.onclick=()=>box.requestClose();
      box.addEventListener('close',()=>box.remove());
      box.showModal();return box;
    }
    function detail(row){
      const box=dialog(row.ref,'qc-detail'),body=add(box,'div',null,'qc-body');
      const meta=add(body,'dl',null,'qc-meta');
      for(const [name,v] of [['订单号',row.orderNo],['样本名',row.runName],['外送公司',row.vendor],
        ['报告号',row.externalNo],['报告日期',row.reportDate],['收到日期',row.receivedAt]]){
        if(v){add(meta,'dt',name);add(meta,'dd',v);}
      }
      for(const id of [row.ref,'']){
        const fields=row.fields.filter(f=>(f.ref || '')===id),files=row.files.filter(f=>(f.ref || '')===id);
        if(!fields.length && !files.length)continue;
        add(body,'h3',id?'文库数据':'整份报告');
        if(fields.length){
          const dl=add(body,'dl');
          for(const f of fields){add(dl,'dt',f.name);add(dl,'dd',value(f));}
        }
        for(const f of files)attachment(body,f);
      }
      if(row.note){add(body,'h3','备注');add(body,'p',row.note);}
    }
    function paintRow(row){
      const tr=add(list,'tr');tr.dataset.ref=row.ref;tr.dataset.id=row.id;
      const ref=add(tr,'td'),open=add(ref,'button',row.ref,'qc-link');open.title='查看完整报告';
      add(ref,'small',row.externalNo || row.orderNo);
      const data=add(tr,'td');
      const preview=row.fields.filter(f=>f.ref).concat(row.fields.filter(f=>!f.ref));
      for(const f of preview.slice(0,3)){
        const line=add(data,'div',null,'qc-value');add(line,'span',f.name);add(line,'b',value(f));
        line.title=line.textContent;
      }
      if(!preview.length)add(data,'span',row.note || '暂无报告数据','qc-note');
      if(preview.length>3)add(data,'small',`共 ${preview.length} 项，查看全部`);
      const files=add(tr,'td'),picture=row.files.find(image),original=row.files.find(f=>!image(f));
      if(picture){const img=add(files,'img');img.alt=picture.name;img.loading='lazy';img.src=fileUrl(picture);}
      if(original)attachment(files,original);
      if(!row.files.length)files.textContent='—';
      else if(row.files.length>1)add(files,'small',`共 ${row.files.length} 个附件`);
      for(const [primary,secondary] of [[row.orderNo,row.runName],[row.vendor,row.externalNo],
        [row.reportDate || row.receivedAt,row.reportDate && row.receivedAt?'收到 '+row.receivedAt:row.reportDate?'报告日期':row.receivedAt?'收到日期':'']]){
        const cell=add(tr,'td',primary || '—');if(secondary)add(cell,'small',secondary);
      }
      tr.onclick=e=>{if(e.target.closest('button') || (!e.target.closest('a') && !window.getSelection()?.toString()))detail(row);};
    }
    function render(reset=false){
      const words=query.value.toLowerCase().split(/\s+/).filter(Boolean);
      const matches=words.length?rows.filter(r=>{
        const corpus=filter.value?r[filter.value]:[r.ref,r.orderNo,r.runName,r.vendor,r.externalNo,
          ...r.fields.map(f=>f.name+' '+value(f)),...r.files.map(f=>f.name)].join('\n');
        const text=String(corpus || '').toLowerCase();return words.every(w=>text.includes(w));
      }):rows;
      const pages=Math.ceil(matches.length/pageSize),top=reset?0:scroll.scrollTop;
      page=reset?0:Math.min(page,Math.max(0,pages-1));
      list.replaceChildren();matches.slice(page*pageSize,(page+1)*pageSize).forEach(paintRow);
      empty.hidden=!!matches.length;empty.textContent=rows.length?'没有符合条件的库检记录':'暂无已关联的库检记录';
      $('[data-total]').textContent=`${matches.length} 条记录 · ${new Set(matches.map(r=>r.ref)).size} 个文库`;
      prev.parentElement.hidden=pages<=1;prev.disabled=page===0;next.disabled=page>=pages-1;
      $('[data-page]').textContent=`${page+1} / ${pages}`;scroll.scrollTop=top;
    }
    async function reload(){
      if(!active())return;
      const ticket=++serial;loading=true;refresh.disabled=true;
      if(!rows.length){empty.hidden=false;empty.textContent='正在读取库检记录…';}
      try{
        const data=await read('?sheet=qc');if(ticket!==serial)return;
        rows=data.rows;pending.hidden=false;pending.textContent='待关联 '+data.pendingCount;
        create.hidden=data.canWrite!==true;render();
      }catch(error){
        if(ticket!==serial)return;
        rows=[];render();empty.textContent=notice(error);create.hidden=pending.hidden=true;
      }finally{if(ticket===serial){loading=false;refresh.disabled=false;}}
    }
    async function chooseOrder(){
      const box=dialog('按订单新增报告','qc-orders'),body=add(box,'div',null,'qc-body');
      const search=add(body,'input');search.type='search';search.placeholder='搜索订单号或文库编号';
      search.setAttribute('aria-label',search.placeholder);search.focus();
      const choices=add(body,'div','正在读取订单…','qc-choices');
      try{
        const [data,panel]=await Promise.all([read(''),import(api+'.js')]);
        if(!box.open)return;
        const orders=new Map();
        for(const {orderNo,ref,locked} of data.rows){
          if(!orderNo || !ref || locked)continue;
          if(!orders.has(orderNo))orders.set(orderNo,[]);
          orders.get(orderNo).push(ref);
        }
        function paint(){
          const word=search.value.trim().toLowerCase();choices.replaceChildren();
          for(const [orderNo,refs] of orders){
            if(![orderNo,...refs].some(v=>v.toLowerCase().includes(word)))continue;
            const pick=add(choices,'button',orderNo);add(pick,'small',`${refs.length} 个文库`);
            pick.onclick=()=>{box.close();panel.openArchive({orderNo,onChange:reload});};
          }
          if(!choices.children.length)choices.textContent='没有符合条件的可登记订单';
        }
        search.oninput=paint;paint();
      }catch(error){choices.textContent=notice(error);}
    }
    function review(){
      const box=dialog('待关联回件','qc-mail'),frame=add(box,'iframe');mailFrame=frame;
      frame.title='待关联回件';
      frame.onload=()=>{
        const tab=frame.contentDocument?.querySelector('[data-status=pending]');
        if(tab)tab.click();
        else frame.replaceWith(add(box,'p','无法打开回件档案，请返回后重试。'));
      };
      box.oncancel=e=>{
        const doc=frame.contentDocument;
        if(doc?.querySelector('#import:disabled,.mapping button:disabled')){e.preventDefault();return;}
        if(doc?.querySelector('.mapping')){
          doc.getElementById('close')?.click();
          if(doc.querySelector('.mapping'))e.preventDefault();
        }
      };
      box.onclose=()=>{mailFrame=null;reload();};frame.src=mailUrl;
    }
    window.addEventListener('message',e=>{
      if(!mailFrame || e.source!==mailFrame.contentWindow || e.origin!==location.origin || parent===window)return;
      if(e.data?.type==='yunzhun-open-order' && e.data.target==='lab-oa')parent.postMessage(e.data,location.origin);
    });
    create.onclick=chooseOrder;pending.onclick=review;refresh.onclick=reload;
    query.oninput=filter.onchange=()=>{if(!loading)render(true);};
    $('[data-reset]').onclick=()=>{query.value=filter.value='';if(!loading)render(true);query.focus();};
    prev.onclick=()=>{page--;scroll.scrollTop=0;render();};next.onclick=()=>{page++;scroll.scrollTop=0;render();};

    function openQc(){
      if(active())return;
      returnUrl=location.pathname+location.search;
      if(homeView.hidden && (!saved() || document.querySelector('#yzSyncBtn.is-busy,dialog[open]'))){
        if(location.hash==='#qc')history.replaceState(null,'',returnUrl);
        toast('请先完成当前编辑，等待表格保存后再打开库检记录');return;
      }
      if(location.hash!=='#qc')history.pushState(null,'','#qc');
      previousTitle=document.title;document.title='库检记录';
      back.lastChild.textContent=homeView.hidden?'返回表格':'表格列表';
      back.setAttribute('aria-label',homeView.hidden?'返回表格':'返回表格列表');
      homeView.inert=editor.inert=true;sheet.hidden=false;closePicker();reload();
    }
    function leave(){
      if(document.querySelector('dialog[open]'))return false;
      ++serial;loading=false;sheet.hidden=true;homeView.inert=editor.inert=false;
      history.replaceState(null,'',returnUrl);document.title=previousTitle;
      (homeView.hidden?editor.querySelector('#gridViewport'):homeView.querySelector('#yzQcEntry button'))?.focus({preventScroll:true});
      schedule();return true;
    }
    back.onclick=leave;
    // 编辑器比适配层先监听 popstate。壳内变更 hash 时，在原路由卸载编辑器前检查草稿。
    window.navigation?.addEventListener('navigate',e=>{
      if(!e.hashChange || !e.cancelable || e.navigationType==='traverse')return;
      if(new URL(e.destination.url).hash==='#qc'){
        e.preventDefault();openQc();
      }
    });
    window.addEventListener('popstate',e=>{
      if(location.hash==='#qc'){e.stopImmediatePropagation();openQc();}
      else if(active()){
        if(document.querySelector('dialog[open]')){
          e.stopImmediatePropagation();history.replaceState(null,'',returnUrl+'#qc');return;
        }
        const next=location.pathname+location.search;
        if(next===returnUrl)e.stopImmediatePropagation();
        else returnUrl=next;
        leave();
      }
    },true);
    window.addEventListener('beforeunload',e=>{
      if(!active())return;
      if(document.querySelector('#la-editor:not([hidden])') || mailFrame?.contentDocument?.querySelector('.mapping,#import:disabled')){
        e.preventDefault();e.returnValue=true;
      }
    });
    for(const type of ['copy','cut','paste','keydown'])sheet.addEventListener(type,e=>e.stopPropagation());
    entry();if(location.hash==='#qc')openQc();
    return {entry,active,leave,resume(){if(!loading && !document.querySelector('dialog[open]'))reload();}};
  }

  /** 0 → A、25 → Z、26 → AA，只用于没有表头的列做兜底名字 */
  function colLetter(i) {
    var n = i + 1, s = '';
    while (n > 0) {
      var r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function ensureFilter() {
    /* 挂在表格正上方，不塞底栏：底栏那一行东西太多，
       筛选藏在最左边，实际用起来根本注意不到。 */
    var shell = document.getElementById('gridShell');
    var host = shell && shell.parentElement;
    if (!host || document.getElementById('yzFlt')) return;
    var wrap = document.createElement('div');
    wrap.id = 'yzFlt';
    wrap.className = 'yz-flt';

    var sel = document.createElement('select');
    sel.className = 'yz-flt-col';
    sel.title = '选一列，给它加一个条件';
    var optAll = document.createElement('option');
    optAll.value = '-1';
    optAll.textContent = '加条件';
    sel.appendChild(optAll);
    /* 列选项由 syncFilterCols 按当前表的实际列头填 */

    /* 已经生效的条件都变成牌子摆在这里，点牌子改，点叉去掉 */
    var chips = document.createElement('div');
    chips.className = 'yz-flt-chips';

    /* 全表关键词和条件一起生效，等于再加一个「任意列包含」 */
    var inp = document.createElement('input');
    inp.className = 'yz-flt-q';
    inp.type = 'search';
    inp.placeholder = '搜关键词…';
    inp.title = '全表搜索，和条件一起生效';

    var cnt = document.createElement('span');
    cnt.className = 'yz-flt-cnt';
    cnt.id = 'yzFltCnt';
    cnt.setAttribute('role','status');

    var clr = document.createElement('button');
    clr.type = 'button';
    clr.className = 'yz-flt-clr';
    clr.textContent = '清除';

    /* 筛完直接给一张小表：能框选、能复制、能导 CSV、能就地改。
       表格本体是绝对定位 + 动态重绘，硬藏行会把行高写回数据，
       所以结果放在旁边这张小表里，原表一个字不动。 */
    var resBtn = document.createElement('button');
    resBtn.type = 'button';
    resBtn.className = 'yz-flt-res-btn';
    resBtn.hidden = true;

    wrap.append(sel, chips, inp, cnt, resBtn, clr);
    host.insertBefore(wrap, shell);

    /* 值清单弹层：挂在 body 上，避免被表格的 overflow 裁掉 */
    var pop = document.createElement('div');
    pop.className = 'yz-flt-pop';
    pop.hidden = true;
    document.body.appendChild(pop);

    var popFor = null;

    function closePop() {
      pop.hidden = true;
      popFor = null;
      /* 选列只是「加条件」的入口，用完回到原位，免得看着像已选中 */
      if (Number(sel.value) >= 0) sel.value = '-1';
    }

    /* ---------- 筛选结果小表 ----------
       只放命中的行。相对原表窄得多也短得多，要拿去用就框一片复制。 */
    var resPanel = document.createElement('div');
    resPanel.className = 'yz-flt-res';
    resPanel.hidden = true;
    document.body.appendChild(resPanel);

    /* 结果窗背后压一层薄遮罩：窗口大、有边界，眼睛才知道焦点在哪 */
    var resMask = document.createElement('div');
    resMask.className = 'yz-flt-mask';
    resMask.hidden = true;
    document.body.appendChild(resMask);
    resMask.onclick = function () { closeResult(); };

    function closeResult() { resPanel.hidden = true; resMask.hidden = true; }

    /** 当前这张表的列名（表头文字），用来当小表头 */
    function headerLabels() {
      if (inScope()) {
        return FLT.labels.slice();
      }
      var hs = heads();
      var n = hs.length || 26;
      var labels = [];
      for (var i = 0; i < n; i++) {
        var t = String(readCell(0, i) || '').trim();
        labels.push(t || colLetter(i));
      }
      while (labels.length > 1 && labels[labels.length - 1] === colLetter(labels.length - 1)) {
        labels.pop();
      }
      return labels;
    }

    /* 取值先看屏幕上已经算好的那格文字。
       window.YZ.read 返回的是原始值，公式格给的是「=O2*M2」这种算式；
       表格渲染时才算成数字。所以要拿去复制、导出，必须读渲染后的文本，
       否则导出的是公式本身，粘到别处一文不值。 */
    function displayCell(r, c) {
      if(c>=FLT.nativeCount)return queryCell(r,c);
      var el = document.querySelector(
        '#cellsLayer .cell[data-row="' + r + '"][data-col="' + c + '"] .cell-text'
      );
      if (el) return String(el.textContent == null ? '' : el.textContent);
      var raw = String(readCell(r, c) == null ? '' : readCell(r, c));
      /* 没渲染出来（在可视区外）就退回原始值；公式就留空，不把算式当结果 */
      return raw.charAt(0) === '=' ? '' : raw;
    }

    /** 把命中行按列取成二维数组，复制和 CSV 共用 */
    function resultMatrix() {
      var rows = Array.from(FLT.rows || []).sort(function (a, b) { return a - b; });
      var labels = headerLabels();
      var body = rows.map(function (r) {
        return labels.map(function (_, c) { return displayCell(r, c); });
      });
      return { labels: labels, rows: rows, body: body };
    }

    function exportCSV(lines,suffix){
      function escape(v){
        var s=String(v ?? '');
        if(/^\s*[=+@-]/.test(s) && !/^-?\d+(?:\.\d+)?$/.test(s))s="'"+s;
        return /[",\r\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;
      }
      var csv='\ufeff'+lines.map(line=>line.map(escape).join(',')).join('\r\n');
      var url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
      var a=document.createElement('a');a.href=url;
      a.download=(currentTitle() || '工作表').replace(/[\\/:*?"<>|]/g,'_')+'-'+suffix+'.csv';
      document.body.appendChild(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1500);
    }
    document.getElementById('exportBtn')?.addEventListener('click',function(event){
      if(!linkedView())return;
      event.stopImmediatePropagation();event.preventDefault();
      var labels=headerLabels(),lines=[labels];
      for(var r=0;r<5000;r++){
        if(!String(window.YZ.read(r,0) ?? '').trim())continue;
        lines.push(labels.map(function(_,c){return displayCell(r,c);}));
      }
      if(lines.length===1){toast('当前工作表没有可导出的内容');return;}
      exportCSV(lines,onSecondSheet()?'测序与加测':'扩增建库');
    },true);

    /* ---------- 结果小表的框选 ----------
       当 Excel 用，就会想框一片再复制。单击定起点，拖着走选一片，
       Shift 点从上一处拉过来，双击才进编辑——不然一碰就改了数据。 */
    var gridCells = [];      /* gridCells[行下标][列下标] → td */
    var selA = null, selB = null, dragging = false;
    var copyBtn = null;

    function selRect() {
      if (!selA || !selB) return null;
      return {
        i0: Math.min(selA.i, selB.i), i1: Math.max(selA.i, selB.i),
        c0: Math.min(selA.c, selB.c), c1: Math.max(selA.c, selB.c)
      };
    }

    function paintSel() {
      var rc = selRect();
      for (var i = 0; i < gridCells.length; i++) {
        var row = gridCells[i];
        for (var c = 0; c < row.length; c++) {
          if (!row[c]) continue;
          var on = !!rc && i >= rc.i0 && i <= rc.i1 && c >= rc.c0 && c <= rc.c1;
          row[c].classList.toggle('is-sel', on);
        }
      }
    }

    /** 选中区域的制表符文本；没选就是空 */
    function selectionText() {
      var rc = selRect();
      if (!rc) return '';
      var out = [];
      for (var i = rc.i0; i <= rc.i1; i++) {
        var line = [];
        for (var c = rc.c0; c <= rc.c1; c++) {
          var el = gridCells[i] ? gridCells[i][c] : null;
          line.push(el ? String(el.textContent || '').replace(/[\t\r\n]+/g, ' ') : '');
        }
        out.push(line.join('\t'));
      }
      return out.join('\n');
    }

    function clearSel() { selA = null; selB = null; paintSel(); }

    function flashCopy(txt) {
      if (!copyBtn) return;
      copyBtn.textContent = '已复制';
      setTimeout(function () { if (copyBtn) copyBtn.textContent = txt || '复制全部'; }, 1500);
    }

    function copyText(text, label) {
      var done = function () { flashCopy(label); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { legacyCopy(text); done(); });
      } else { legacyCopy(text); done(); }
    }

    function paintResult() {
      if (!FLT.rows || !FLT.rows.size) { closeResult(); return; }
      var m = resultMatrix();
      resPanel.textContent = '';
      gridCells = []; selA = null; selB = null; dragging = false;

      var head = document.createElement('div');
      head.className = 'yz-flt-res-h';
      var ttl = document.createElement('b');
      ttl.textContent = '筛选结果';
      var sub = document.createElement('i');
      sub.textContent = m.body.length + ' 行 · ' + condSummary();
      copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'yz-flt-res-a';
      copyBtn.textContent = '复制全部';
      var csvBtn = document.createElement('button');
      csvBtn.type = 'button';
      csvBtn.className = 'yz-flt-res-a';
      csvBtn.textContent = '导出 CSV';
      var xBtn = document.createElement('button');
      xBtn.type = 'button';
      xBtn.className = 'yz-flt-res-a is-close';
      xBtn.textContent = '收起';
      xBtn.onclick = function () { closeResult(); };
      head.append(ttl, sub, copyBtn, csvBtn, xBtn);

      var box = document.createElement('div');
      box.className = 'yz-flt-res-b';
      var tb = document.createElement('table');
      var thead = document.createElement('thead');
      var trh = document.createElement('tr');
      var thNo = document.createElement('th');
      thNo.textContent = '行';
      trh.appendChild(thNo);
      m.labels.forEach(function (lb,c) {
        var th = document.createElement('th');
        th.textContent = lb;
        if(c>=FLT.nativeCount || (inScope() && activeColumns()[c]?.identity)){th.className='yz-oa-field';th.title='OA 记录 · 只读';}
        trh.appendChild(th);
      });
      thead.appendChild(trh);
      var tbody = document.createElement('tbody');
      var tfoot = document.createElement('tfoot');

      /* 合计按「表里此刻显示的数」当场算一遍，不缓存旧矩阵。
         改一格就重算，所见即所加。 */
      function refreshFoot() {
        tfoot.textContent = '';
        var trf = document.createElement('tr');
        var tdSum = document.createElement('td');
        tdSum.className = 'no sumlabel';
        tdSum.textContent = '合计';
        trf.appendChild(tdSum);
        var NUMRE = /^\s*-?\d[\d,]*(?:\.\d+)?\s*$/;
        m.labels.forEach(function (_, c) {
          var sum = 0, n = 0;
          for (var i = 0; i < m.body.length; i++) {
            var cell = gridCells[i] ? gridCells[i][c] : null;
            var raw = cell ? String(cell.textContent || '').trim() : '';
            if (raw === '') continue;
            if (!NUMRE.test(raw)) { n = -1; break; }
            sum += Number(raw.replace(/,/g, ''));
            n++;
          }
          var td = document.createElement('td');
          if (n > 0 && c<FLT.nativeCount) {
            td.textContent = sum.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
            td.className = 'sumval';
          }
          trf.appendChild(td);
        });
        tfoot.appendChild(trf);
      }

      m.body.forEach(function (line, i) {
        var tr = document.createElement('tr');
        var tdNo = document.createElement('td');
        tdNo.className = 'no';
        tdNo.textContent = String(m.rows[i] + 1);
        tr.appendChild(tdNo);
        gridCells[i] = [];
        line.forEach(function (v, c) {
          var td = document.createElement('td');
          td.textContent = v;
          if (!v) td.className = 'is-empty';
          td.dataset.row = String(m.rows[i]);
          td.dataset.col = String(c);
          td.dataset.i = String(i);
          gridCells[i][c] = td;

          /* 单击定起点、拖着走框一片；双击才进编辑。
             一碰就改数据的表格没人敢用。 */
          td.addEventListener('mousedown', function (e) {
            if (td.isContentEditable || e.button !== 0) return;
            if (e.shiftKey && selA) { selB = { i: i, c: c }; }
            else { selA = { i: i, c: c }; selB = { i: i, c: c }; }
            dragging = true;
            paintSel();
            e.preventDefault();
          });
          td.addEventListener('mouseenter', function () {
            if (!dragging || !selA) return;
            selB = { i: i, c: c };
            paintSel();
          });
          if(c>=FLT.nativeCount || (inScope() && activeColumns()[c]?.readonly)){
            td.setAttribute('aria-readonly','true');td.title=v || 'OA 未登记';
            tr.appendChild(td);return;
          }
          td.addEventListener('dblclick', function (e) {
            e.preventDefault();
            if (inScope() && activeColumns()[c]?.readonly) return;
            td.contentEditable = 'true';
            td.spellcheck = false;
            td.dataset.orig = td.textContent;
            td.focus();
            var rg = document.createRange();
            rg.selectNodeContents(td);
            var gsel = window.getSelection();
            gsel.removeAllRanges();
            gsel.addRange(rg);
          });
          td.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); td.blur(); }
            else if (e.key === 'Escape') {
              e.preventDefault();
              td.textContent = td.dataset.orig == null ? '' : td.dataset.orig;
              td.blur();
            }
            /* 编辑中按 Esc 不该把整个结果窗关掉 */
            e.stopPropagation();
          });
          td.addEventListener('blur', function () {
            var r = Number(td.dataset.row), col = Number(td.dataset.col);
            var nv = String(td.textContent || '').trim();
            var ov = td.dataset.orig == null ? '' : String(td.dataset.orig).trim();
            td.contentEditable = 'false';
            td.classList.toggle('is-empty', !nv);
            if (nv === ov) return;
            try { write(r, col, nv); } catch (e) { /* 校验失败原表侧会提示 */ }
            /* 先按当前显示值把合计刷一遍，立刻能给到反馈 */
            refreshFoot();
            /* 公式列要等表格重算完再回读，否则同行其它格和合计仍是旧数 */
            setTimeout(function () {
              if (resPanel.hidden) return;
              var trNow = td.parentElement;
              if (!trNow) return;
              m.labels.forEach(function (_, c2) {
                var cell = trNow.children[c2 + 1];
                if (!cell || cell === document.activeElement) return;
                var val = displayCell(r, c2);
                if (cell.textContent === val) return;
                cell.textContent = val;
                cell.classList.toggle('is-empty', !val);
              });
              refreshFoot();
            }, 320);
          });
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });

      refreshFoot();
      tb.append(thead, tbody, tfoot);
      box.appendChild(tb);
      resPanel.append(head, box);

      /* 复制：有选区就复制选区，没选区就整表；制表符分隔，粘到 Excel 都认 */
      function resultLines(){
        var lines = [['行'].concat(m.labels)];
        gridCells.forEach((line,i)=>lines.push([String(m.rows[i]+1),...line.map(td=>td.textContent)]));
        return lines;
      }
      copyBtn.onclick = function () {
        var picked = selectionText();
        if (picked) { copyText(picked, '复制全部'); return; }
        copyText(resultLines().map(l=>l.map(v=>v.replace(/[\t\r\n]+/g,' ')).join('\t')).join('\n'), '复制全部');
      };
      csvBtn.onclick = function () {exportCSV(resultLines(),'筛选结果');};

      resPanel.hidden = false;
      resMask.hidden = false;
    }

    /* 选中一片之后按 Ctrl+C 直接复制那一片，像 Excel 一样 */
    document.addEventListener('mouseup', function () { dragging = false; });
    document.addEventListener('copy', function (e) {
      if (resPanel.hidden) return;
      var ae = document.activeElement;
      if (ae && ae.isContentEditable) return;
      var t = selectionText();
      if (!t) return;
      if (e.clipboardData) { e.clipboardData.setData('text/plain', t); e.preventDefault(); }
    });

    /** 老浏览器兜底复制 */
    function legacyCopy(text) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      ta.remove();
    }

    /* ---------- 条件 ---------- */
    function condOf(col) {
      for (var i = 0; i < FLT.conds.length; i++) if (FLT.conds[i].col === col) return FLT.conds[i];
      return null;
    }

    function activeConds() {
      return FLT.conds.filter(function (c) { return c.picked && c.picked.size; });
    }

    function condSummary() {
      var act = activeConds();
      if (!act.length) return FLT.q ? '全表关键词' : '';
      return act.map(function (c) {
        var name = FLT.labels[c.col] || colLetter(c.col);
        var v = c.picked.size === 1
          ? Array.from(c.picked)[0]
          : c.picked.size + ' 个值';
        if (v.length > 12) v = v.slice(0, 12) + '…';
        return name + ' = ' + v;
      }).join(' 且 ');
    }

    function paintChips() {
      chips.textContent = '';
      activeConds().forEach(function (cond) {
        var chip = document.createElement('span');
        chip.className = 'yz-flt-chip';
        var k = document.createElement('b');
        k.textContent = FLT.labels[cond.col] || colLetter(cond.col);
        var v = document.createElement('i');
        v.textContent = cond.picked.size === 1
          ? Array.from(cond.picked)[0]
          : cond.picked.size + ' 个值';
        var x = document.createElement('button');
        x.type = 'button';
        x.className = 'x';
        x.textContent = '×';
        x.title = '去掉这个条件';
        x.onclick = function (e) {
          e.stopPropagation();
          FLT.conds = FLT.conds.filter(function (c) { return c !== cond; });
          paintChips();
          run();
        };
        chip.onclick = function (e) {
          if (e.target === x) return;
          paintPop(cond.col, chip);
        };
        chip.append(k, v, x);
        chips.appendChild(chip);
      });
    }

    function refreshValBtn() { paintChips(); }

    /* 取一列里出现过的值，附带每个值占多少行。表头那一行不算。 */
    function columnValues(col) {
      var map = new Map();
      var rStart = inScope() ? 0 : 1;
      var empty = 0;
      var linked=linkedView();
      for (var r = rStart; r < (linked?5000:2000); r++) {
        var raw = queryCell(r, col);
        var v = String(raw == null ? '' : raw).trim();
        if (!v) { if (!linked && ++empty >= 20) break; continue; }
        empty = 0;
        map.set(v, (map.get(v) || 0) + 1);
      }
      return map;
    }

    function paintPop(col, anchor) {
      if (col < 0) { closePop(); return; }
      var all = columnValues(col);
      var kw = '';
      var list = Array.from(all.entries()).sort(function (a, b) {
        return a[0].localeCompare(b[0], 'zh');
      });

      pop.textContent = '';
      var head = document.createElement('div');
      head.className = 'yz-flt-pop-h';
      var q = document.createElement('input');
      q.className = 'yz-flt-pop-q';
      q.type = 'search';
      q.placeholder = '在值里找…';
      var allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = 'yz-flt-pop-a';
      allBtn.textContent = '全选';
      var noneBtn = document.createElement('button');
      noneBtn.type = 'button';
      noneBtn.className = 'yz-flt-pop-a';
      noneBtn.textContent = '清空';
      head.append(q, allBtn, noneBtn);

      var body = document.createElement('div');
      body.className = 'yz-flt-pop-b';

      function cond() {
        var c = condOf(col);
        if (!c) { c = { col: col, picked: new Set() }; FLT.conds.push(c); }
        return c;
      }

      function render() {
        body.textContent = '';
        var cur = condOf(col);
        var shown = 0;
        list.forEach(function (ent) {
          var v = ent[0], n = ent[1];
          if (kw && v.toLowerCase().indexOf(kw) < 0) return;
          shown++;
          var lab = document.createElement('label');
          lab.className = 'yz-flt-opt';
          var cb = document.createElement('input');
          cb.type = 'checkbox';
          /* 打开时只勾已经选过的：要筛就自己挑，别预设「全选」 */
          cb.checked = !!(cur && cur.picked && cur.picked.has(v));
          cb.onchange = function () {
            var c = cond();
            if (cb.checked) c.picked.add(v); else c.picked.delete(v);
            /* 又全取消了，这个条件就不算数了，牌子也摘掉 */
            if (!c.picked.size) FLT.conds = FLT.conds.filter(function (x) { return x !== c; });
            paintChips();
            run();
          };
          var t = document.createElement('span');
          t.className = 'txt';
          t.textContent = v;
          t.title = v;
          var num = document.createElement('span');
          num.className = 'n';
          num.textContent = String(n);
          lab.append(cb, t, num);
          body.appendChild(lab);
        });
        if (!shown) {
          var em = document.createElement('div');
          em.className = 'yz-flt-empty';
          em.textContent = kw ? '没有匹配的值' : '这一列还没有数据';
          body.appendChild(em);
        }
      }

      q.oninput = function () { kw = String(q.value || '').trim().toLowerCase(); render(); };
      allBtn.onclick = function () {
        var c = cond();
        c.picked = new Set(list.map(function (e) { return e[0]; }));
        paintChips(); render(); run();
      };
      noneBtn.onclick = function () {
        FLT.conds = FLT.conds.filter(function (x) { return x.col !== col; });
        paintChips(); render(); run();
      };

      pop.append(head, body);
      render();

      /* 贴在触发它的东西正下方，超出视口就往上翻 */
      var r = (anchor || sel).getBoundingClientRect();
      pop.hidden = false;
      var pb = pop.getBoundingClientRect();
      var left = Math.max(8, Math.min(r.left, window.innerWidth - pb.width - 8));
      var top = r.bottom + 6;
      if (top + pb.height > window.innerHeight - 8) top = Math.max(8, r.top - pb.height - 6);
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
      popFor = col;
      q.focus();
    }

    /* 逐行判断：每个条件都要满足（列值在挑中的集合里），
       关键词再叠一层（任意一列包含）。 */
    function run() {
      var act = activeConds();
      FLT.q = String(inp.value || '').trim().toLowerCase();
      FLT.rows = null;

      if (!act.length && !FLT.q) {
        cnt.textContent = ''; cnt.classList.remove('is-none');
        refreshResBtn(); applyFilter(); return;
      }

      var rStart = inScope() ? 0 : 1;
      var hit = new Set(), total = 0, empty = 0;
      var related=linkedOrder && inScope();
      var linked=linkedView();
      for (var r = rStart; r < (linked?5000:2000); r++) {
        if(linked && !String(window.YZ.read(r,0) ?? '').trim())continue;
        if (related) {
          var ref=String(window.YZ.read(r,0) ?? '').trim();
          if (!ref) continue;
          total++;
          if (linkedOrder.refs.has(ref) && act.every(function(c){return c.picked.has(String(queryCell(r,c.col) || '').trim());})) hit.add(r);
          continue;
        }
        var vals = [], any = false;
        for (var c = 0; c < FLT.ncol; c++) {
          var s0 = String(queryCell(r,c) ?? '');
          if (s0.trim()) any = true;
          vals.push(s0);
        }
        if (!any) { if (++empty >= 20) break; continue; }
        empty = 0; total++;

        var ok = true;
        for (var i = 0; i < act.length; i++) {
          if (!act[i].picked.has(String(vals[act[i].col] || '').trim())) { ok = false; break; }
        }
        if (ok && FLT.q) {
          var found = false;
          for (var j = 0; j < vals.length; j++) {
            if (vals[j].toLowerCase().indexOf(FLT.q) >= 0) { found = true; break; }
          }
          ok = found;
        }
        if (ok) hit.add(r);
      }

      FLT.rows = hit;
      cnt.textContent = hit.size + ' / ' + total + ' 行';
      if (related && !linkedOrder.refs.size) cnt.textContent='本单尚无关联编号';
      else if (related && !hit.size) cnt.textContent=act.length?'当前条件下无匹配行':'未找到本单的关联编号';
      cnt.classList.toggle('is-none', hit.size === 0);
      refreshResBtn();
      applyFilter();
    }

    /** 有命中才出「看结果」按钮 */
    function refreshResBtn() {
      var n = FLT.rows ? FLT.rows.size : 0;
      resBtn.hidden = !(FLT.rows && n > 0);
      resBtn.textContent = '只看这 ' + n + ' 行';
      if(resBtn.hidden)closeResult();
      if (!resBtn.hidden && !resPanel.hidden) paintResult();
    }

    var timer = 0;
    function later() { clearTimeout(timer); timer = setTimeout(function () { run(); }, 180); }

    sel.onchange = function () {
      var col = Number(sel.value);
      if (col < 0) return;
      var c = condOf(col);
      if (!c) { c = { col: col, picked: new Set() }; FLT.conds.push(c); }
      paintPop(col, sel);
    };
    inp.oninput = function(){linkedOrder=null;closeResult();later();};
    inp.onkeydown = function (e) { if (e.key === 'Enter') { clearTimeout(timer); run(); } };
    /* 点「只看这 N 行」→ 摊开结果小表 */
    resBtn.onclick = function (e) {
      e.stopPropagation();
      if (!resPanel.hidden) { closeResult(); return; }
      // A second search can have the same count as the last one. Flush the
      // pending query before offering editable cells from the previous row.
      clearTimeout(timer);run();
      paintResult();
    };
    resPanel.onclick = function (e) { e.stopPropagation(); };
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!resPanel.hidden) { closeResult(); return; }
      if (!pop.hidden) closePop();
    });
    pop.onclick = function (e) { e.stopPropagation(); };
    document.addEventListener('click', function () { if (!pop.hidden) closePop(); });
    FLT.resetView = function () {
      clearTimeout(timer);closeResult();resBtn.hidden=true;
      inp.value = ''; sel.value = '-1';
      FLT.q = ''; FLT.rows = null; FLT.conds = [];
      paintChips();
      cnt.textContent = ''; cnt.classList.remove('is-none');
      closePop();
      applyFilter();
    };
    clr.onclick = function () { linkedOrder=null;FLT.resetView(); };
    FLT.bar = wrap;
    FLT.refreshView=function(){if(FLT.rows && !document.activeElement?.isContentEditable)run();};
    FLT.refreshChips = paintChips;
    FLT.link=function(){
      linkedOrder.dirty=false;
      if(linkedOrder.fresh || inp.value!==linkedOrder.no){
        clearTimeout(timer);closeResult();closePop();FLT.conds=[];paintChips();
        inp.value=linkedOrder.no;sel.value='-1';linkedOrder.fresh=false;
      }
      run();
    };
  }

  /* 按当前这张表的列头重建下拉选项。
     扩增表用字段名；别的表没有字段表，就用 A、B、C 这样的列号，
     反正「全表」搜索对任何表都能用。列变了才重建，不每帧刷。 */
  function syncFilterCols() {
    var wrap = document.getElementById('yzFlt');
    if (!wrap) return;
    var sel = wrap.querySelector('select');
    if (!sel) return;
    var hs = heads();
    var labels = [];
    if (inScope()) {
      labels = activeColumns().map(fieldLabel);
    } else {
      /* 项目表、开票回款这类表，第一行写的就是表头
         （日期、销售、单位名称…），表格自身的列头只有 A、B、C。
         拿 A、B、C 当筛选列名，用的人根本不知道哪列是哪列，
         所以这里读第一行的文字当列名。 */
      var n = hs.length || 26;
      for (var i = 0; i < n; i++) {
        var t = String(readCell(0, i) || '').trim();
        labels.push(t || colLetter(i));
      }
      /* 尾部那些还是字母的，说明那一列没有表头，直接去掉 */
      while (labels.length > 1 && labels[labels.length - 1] === colLetter(labels.length - 1)) {
        labels.pop();
      }
    }
    if (!labels.length) {
      COLS.forEach(function (c, i) { labels.push(c.label || String(i + 1)); });
    }
    /* 条件牌和结果表标题都要按列名说人话，先把名字存下来 */
    FLT.nativeCount=labels.length;
    if(linkedView())labels=labels.concat(viewFields.map(([key,name])=>
      !showDispatchUnits && dispatchKeys.includes(key)?name+'（G）':name));
    var sig = labels.join('|');
    if (sig === FLT.sig) return;
    FLT.conds = FLT.conds.filter(cond=>labels[cond.col] && labels[cond.col]===FLT.labels[cond.col]);
    FLT.labels = labels.slice();
    FLT.sig = sig;
    FLT.ncol = labels.length;
    if (FLT.refreshChips) FLT.refreshChips();
    var keep = sel.value;
    sel.textContent = '';
    var optAll = document.createElement('option');
    optAll.value = '-1';
    optAll.textContent = '全表';
    sel.appendChild(optAll);
    labels.forEach(function (lb, i) {
      var o = document.createElement('option');
      o.value = String(i);
      o.textContent = lb;
      sel.appendChild(o);
    });
    /* 换了表之后原来的列号已经没意义，一律回到「全表」 */
    sel.value = (Number(keep) >= 0 && Number(keep) < labels.length) ? keep : '-1';
  }

  /** 按当前筛选给已经渲染出来的单元格加类；不匹配的压暗。 */
  function applyFilter() {
    var cells = document.querySelectorAll('#cellsLayer .cell[data-row]');
    /* 按值筛选时没有关键词（FLT.q 为空），所以不能拿它判断有没有在筛。
       只要 FLT.rows 是个集合，就说明筛过了，包括「一个都没选」这种。 */
    var on = !!FLT.rows;
    document.body.classList.toggle('yz-flt-on', on);
    /* 非扩增表第一行是表头，永远保持清晰，不跟着压暗 */
    var headerRow = inScope() ? -1 : 0;
    var cols=headerRow<0 && activeColumns();
    Array.prototype.forEach.call(cells, function (el) {
      var r = Number(el.dataset.row);
      if(cols && cols[el.dataset.col]?.identity)el.setAttribute('aria-readonly','true');
      else el.removeAttribute('aria-readonly');
      var dim = on && r !== headerRow && !FLT.rows.has(r);
      el.classList.toggle('is-flt-dim', dim);
      el.classList.toggle('is-flt-hit', on && FLT.rows.has(r));
    });
    var heads = document.querySelectorAll('#rowHeaderTrack .row-head[data-row]');
    Array.prototype.forEach.call(heads, function (el) {
      var r = Number(el.dataset.row);
      var hit = on && FLT.rows.has(r);
      el.classList.toggle('is-flt-dim', on && !hit);
      el.classList.toggle('is-flt-hit', hit);
    });
  }

  /** 同步按钮、提示和它前面那条竖线只属于扩增表，别的表一起藏。 */
  function showSyncUi(on) {
    var btn = document.getElementById('yzSyncBtn');
    if (btn) btn.hidden = !on;
    var hint = document.getElementById('yzSyncHint');
    if (hint) hint.hidden = !on;
    // 竖线是提示元素的前一个兄弟，单独藏，不然底栏会多出一根空线
    var sep = hint && hint.previousElementSibling;
    if (sep && sep.classList && sep.classList.contains('meta-divider')) sep.hidden = !on;
  }

  var pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(function () { pending = false; tick(); });
  }

  // 列头会随滚动、拖列宽、切换工作表重建，盯住它做同步
  function watch() {
    var track = document.getElementById('colHeaderTrack');
    if (!track) { setTimeout(watch, 200); return; }
    new MutationObserver(schedule).observe(track, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['style']
    });
    var vp = document.getElementById('gridViewport');
    if (vp) new MutationObserver(schedule).observe(vp, { childList: true, subtree: true });
    var tabs = document.getElementById('sheetTabs');
    if (tabs) new MutationObserver(schedule).observe(tabs,{childList:true,subtree:true,attributes:true,attributeFilter:['class','aria-selected']});
    schedule();
  }

  /* ---------- 与实验记录台同步 ---------- */
  var API = '/yunzhun-gridsheet/api';
  var syncVersion=null,syncRequest=null,editSerial=0;
  function edited(e){
    if(e.target.closest?.('#yzSyncBtn'))return;
    editSerial++;
    if(linkedOrder && e.type!=='pointerdown' && !e.target.closest?.('#yzFlt'))linkedOrder.dirty=true;
  }
  ['input','paste','cut','keydown','pointerdown'].forEach(function(type){
    document.addEventListener(type,edited,true);
  });
  function saved(){
    return /^已保存/.test(document.getElementById('saveText')?.textContent.trim() || '') &&
      !document.querySelector('#cellEditor:not([hidden]),.yz-flt-res [contenteditable=true]:focus');
  }

  function syncHint(text, isBad) {
    var el = document.getElementById('yzSyncHint');
    if (!el) return;
    el.textContent = text;
    el.style.color = isBad ? '#b42318' : '';
  }

  function paintSyncStatus(st) {
    var btn = document.getElementById('yzSyncBtn');
    if (!btn) return;
    var n = (st.conflicts || []).length;
    syncVersion=null;
    btn.classList.toggle('has-conflict', n > 0 || !!st.blocked || !!st.review);
    if (!st.enabled || !st.hasDocument) { btn.disabled = true; syncHint(st.enabled?'未找到唯一的关联工作簿':'同步未启用',true); return; }
    btn.disabled=!!st.blocked;
    if (!st.blocked) syncVersion={documentId:st.documentId,baseRevision:st.revision};
    if(st.manual){
      btn.setAttribute('aria-label','与实验台手动同步');
      var stamp=st.lastSyncAt?new Date(st.lastSyncAt).toLocaleTimeString('zh-CN',{hour12:false}):'';
      var locked=st.lastSyncStats?.locked || 0;
      var hint=stamp?'上次同步 '+stamp:'尚未同步';
      if(n)hint+=' · '+n+' 处冲突';
      if(locked)hint+=' · '+locked+' 处只读';
      btn.querySelector('.yz-sync-text').textContent='与实验台同步';
      var places=(st.conflicts || []).map(function(c){return c.no+' · '+c.sheet+' 第 '+c.row+' 行第 '+(c.col>1?c.col+identity.length:c.col)+' 列';});
      btn.title=[hint].concat(places).join('\n');
      syncHint(hint,n>0);return;
    }
    var parts = [];
    if (st.lastSyncAt) {
      var d = new Date(st.lastSyncAt);
      parts.push('上次同步 ' + d.toLocaleString('zh-CN', { hour12: false }));
    } else {
      parts.push('还没同步过');
    }
    var s = st.lastSyncStats || {};
    var diff=st.differences || {};
    if (diff.sheetOnly || diff.sourceOnly)parts.unshift('仅云表 '+diff.sheetOnly+' · 仅上次来源 '+diff.sourceOnly);
    if (diff.leftOnly || diff.rightOnly)parts.unshift('两表单边编号 '+(diff.leftOnly+diff.rightOnly));
    if (diff.missing || diff.duplicates)parts.unshift('缺编号 '+diff.missing+' · 重复 '+diff.duplicates);
    if (diff.conflicts)parts.unshift('共用字段冲突 '+diff.conflicts);
    if (st.blocked || st.review)parts.unshift('暂停自动同步，待核对');
    if (s.oaRows != null) parts.push('实验台 ' + s.oaRows + ' 个编号 / 本表 ' + st.totalRows + ' 行');
    if (n) {
      parts.push(n + ' 处冲突');
      btn.querySelector('.yz-sync-text').textContent = '同步（' + n + ' 处冲突）';
    } else {
      btn.querySelector('.yz-sync-text').textContent = '与实验台同步';
    }
    btn.title=parts.join(' · ');
    syncHint(btn.title, n > 0 || st.blocked || st.review);
  }

  async function readSyncStatus() {
    try {
      var r = await fetch(API + '/sync/status', { cache:'no-store', signal:AbortSignal.timeout(10000), headers: { accept: 'application/json' } });
      if (!r.ok) throw Error('无法读取同步状态');
      var st = await r.json();
      if (st?.ok!==true || typeof st.enabled!=='boolean' || typeof st.hasDocument!=='boolean' ||
          (st.enabled && st.hasDocument && (typeof st.documentId!=='string' || !st.documentId.trim() ||
            !Number.isSafeInteger(st.revision) || st.revision<1))) throw Error('同步状态不完整');
      paintSyncStatus(st);
    } catch (e) {
      syncVersion=null;
      syncHint('同步状态暂不可用，点击同步重试',true);
    }
  }

  function refreshSync() {
    if (!syncRequest) syncRequest=readSyncStatus().finally(function(){syncRequest=null;});
    return syncRequest;
  }

  async function doSync() {
    var btn = document.getElementById('yzSyncBtn');
    if (!btn || btn.classList.contains('is-busy')) return;
    var path=location.pathname,docId=/\/d\/([A-Za-z0-9_-]+)\/?$/.exec(path)?.[1];
    if (!inScope() || !saved()) { toast('请先完成编辑，等待表格保存');return; }
    var serial=editSerial;
    var label = btn.querySelector('.yz-sync-text');
    var old = label.textContent;
    btn.classList.add('is-busy');

    try {
      if (!syncVersion || syncRequest) await refreshSync();
      if (btn.disabled || !syncVersion) return;
      if (serial!==editSerial || path!==location.pathname || !inScope() || !saved()) {
        toast('表格已变化，请确认保存后再同步');return;
      }
      // 以当前编辑器实际显示的版本为准，不能用较新的服务器版本绕过冲突检查。
      var version=syncVersion,localRev=window.YZ?.currentRevision?.();
      if ((docId && docId!==version.documentId) || (identity.length && (!Number.isSafeInteger(localRev) || localRev<1))) {
        syncVersion=null;
        syncHint('请重新打开关联工作簿后同步',true);toast('请核对关联工作簿和保存版本');return;
      }
      if(Number.isSafeInteger(localRev))version={documentId:version.documentId,baseRevision:localRev};
      old=label.textContent;
      label.textContent = '同步中…';
      syncHint('正在读写实验记录台…');
      var r = await fetch(API + '/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(version)
      });
      var d = await r.json().catch(function () { return {}; });

      if (r.status === 409) {
        syncHint((d.error && d.error.message) || '表刚被改过', true);
        toast((d.error && d.error.message) || '表刚被别处改过，刷新后重试');
        return;
      }
      if (!r.ok || d.ok!==true || !Number.isSafeInteger(d.revision)) {
        var msg = (d.error && d.error.message) || ('同步失败 HTTP ' + r.status);
        syncHint(msg, true);
        toast(msg);
        return;
      }

      var s = d.stats || {};
      var conflicts = (d.conflicts || []).length;
      var line = '同步完成：拉取 ' + (s.pulled || 0) + '，写回 ' + (d.pushedOk || 0);
      if (s.added) line += '，新增 ' + s.added + ' 个编号';
      if (conflicts) line += '，' + conflicts + ' 处冲突，双方原值已保留';
      if (s.locked) line += '，跳过 ' + s.locked + ' 处只读记录';
      if (d.pushedFail) line += '，' + d.pushedFail + ' 处没写进实验台';

      // 同步改的是服务端那份表，这里把新数据取回来直接换掉，不整页刷新：
      // 刷新会丢掉 /d/<id> 路由，人就被甩回首页了。
      var ok = !identity.length && d.revision===version.baseRevision;
      try {
        if (!ok && docId && path===location.pathname && serial===editSerial && saved()) {
          var w = await fetch(API + '/documents/' + encodeURIComponent(docId) + '/workbook'+(identity.length?'?view=identity':''),
            { headers: { accept: 'application/json' } });
          if (w.ok) {
            var wb = await w.json();
            if (path===location.pathname && serial===editSerial && saved() && inScope() && wb.revision===d.revision &&
                (!identity.length || (wb.ok===true && wb.document?.id===docId)) && window.YZ.applyPayload) {
              var activeId=document.querySelector('#sheetTabs .sheet-tab.is-active')?.dataset.sheetId;
              if(wb.payload.sheets.some(s=>s.id===activeId))wb.payload.activeSheetId=activeId;
              ok = window.YZ.applyPayload(wb.payload, wb.revision);
              if (ok && linkedOrder) {linkedOrder.dirty=true;schedule();}
            }
          }
        }
      } catch (e) { /* 取不回来也不耽误提示，值已经在服务端了 */ }

      if (ok) recalcDone = false;      // 同步可能带回新的浓度/体积，总量要重算
      if (!ok) line += '（页面未替换，请先核对本地修改）';
      toast(line);
      syncHint(line, conflicts > 0);
      window.YZ_SEQ?.refreshArchive?.();
      if (ok) refreshSync();
    } catch (e) {
      syncHint('同步失败：' + e.message, true);
      toast('同步失败：' + e.message);
    } finally {
      btn.classList.remove('is-busy');
      if (label) label.textContent = old;
    }
  }

  function bindSync() {
    var btn = document.getElementById('yzSyncBtn');
    if (!btn || btn.dataset.yzBound) return;
    btn.dataset.yzBound = '1';
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      doSync();
    });
    refreshSync();
  }

  watch();
  window.addEventListener('resize', schedule);

  // 按钮在工具栏里，随编辑器渲染出现，单独轮询一下
  (function waitSyncBtn() {
    if (document.getElementById('yzSyncBtn')) { bindSync(); return; }
    setTimeout(waitSyncBtn, 300);
  })();
})();
