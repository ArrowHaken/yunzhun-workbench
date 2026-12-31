/* 云准 · 测序与加测 —— 规则适配层（第二张表）
   与主表共用编号冻结层，这里只负责 sheet-seq 的列头和交互。
   两张表在同一次渲染里共存，谁当前激活谁负责画列名和下拉。

   不改表格本体、不动任何已有数据：
   1. 把 sheet-seq 的列头换成字段名，并加阶段分组带
   2. 选项 / 人员 / 只读列按 yz-seq-schema.js 拦

   校验挂在 window.YZ.check 上：表格本体只会调这一个钩子，
   所以这里包住前一层，当前表是 sheet-seq 才走本层规则，否则原样交回去。 */
(function () {
  'use strict';

  var S = window.YZ_SEQ_SCHEMA;
  if (!S || !S.columns) return;

  var COLS = S.columns;
  var GROUPS = S.groups || {};
  var STAFF = S.staff || [];
  var SHEET_ID = S.sheetId || 'sheet-seq';
  var SHEET_NAME = S.sheetName || '测序与加测';
  var reportCol=COLS.findIndex(c=>c.key==='qcReport');
  var refCol=COLS.findIndex(c=>c.key==='seqno');
  var script=document.querySelector('script[src*="yz-seq-adapter.js"]');
  var archiveUrl=script && new URL('api/library-archive',script.src).href;
  var workbookUrl=script && new URL('api/documents/demo/workbook',script.src).href;
  var archiveRows=new Map(),archiveState='idle',archiveRequest=0,archiveWrite=false;
  if(reportCol>=0)COLS[reportCol].hint='外送公司回传的报告、数据、图片和原件。原有文字仍可编辑。';
  for(var amountCol of COLS.filter(c=>['outG','outM'].includes(c.key)))amountCol.hint='按先后记录，末次为完整量（10+100），增量须标明新增（10+新增90）';

  /* ---------- 当前是不是这张表 ----------
     按工作表 id 认，不按名字：名字使用者可以改（双击标签就能改）。 */
  function activeSheetId() {
    var tab = document.querySelector('#sheetTabs .sheet-tab.is-active')
      || document.querySelector('#sheetTabs .sheet-tab[aria-selected="true"]');
    return tab && tab.dataset ? (tab.dataset.sheetId || '') : '';
  }

  function onSeqSheet() {
    return activeSheetId() === SHEET_ID && window.YZ.isLinkedBook();
  }

  /* ---------- 读一格 ---------- */
  function readCell(r, c) {
    if (window.YZ.read) {
      var v = window.YZ.read(r, c);
      if (v !== undefined && v !== null) return String(v);
    }
    var cell = document.querySelector('.cell[data-row="' + r + '"][data-col="' + c + '"]');
    return cell ? (cell.textContent || '') : '';
  }

  /* ---------- 规则校验 ---------- */
  function validDate(v) {
    if (!/^\d{8}$/.test(v)) return '日期要 8 位数字，例：20261217';
    var m = Number(v.slice(4, 6)), d = Number(v.slice(6, 8));
    if (m < 1 || m > 12) return '月份不对';
    if (d < 1 || d > 31) return '日期不对';
    return null;
  }

  function check(c, v) {
    var col = COLS[c];
    if (!col) return null;
    if (col.readonly) return '这一列由前面环节同步，不能手改';
    v = v == null ? '' : String(v).trim();
    if (!v) return null;                 // 空值放行，这表是分批填的
    if (col.type === 'date') return validDate(v);
    if (['outG','outM'].includes(col.key) && v.includes('+')) {
      return v.length<=2048 && /^\d+(?:\.\d+)?(?:\+(?:新增)?\d+(?:\.\d+)?)+$/.test(v) ? null : col.hint;
    }
    if (['orderG','orderM'].includes(col.key) && /^\d+(?:\.\d+)?$/.test(v)) return null;
    if (col.type === 'num') return /^-?\d+(\.\d+)?$/.test(v) ? null : '要填数字，不要带单位';
    if (col.type === 'staff') return (col.memberOptions || STAFF).includes(v) ? null : '要从人员名单里选';
    if (col.type === 'select') {
      var list = col.options || [];
      return list.indexOf(v) >= 0 ? null : '要从清单里选';
    }
    return null;
  }

  /* 包住外层：别的表一律交回给原钩子，保证扩增表的规则不受影响。 */
  var outerCheck = window.YZ && window.YZ.check;
  window.YZ = window.YZ || {};
  window.YZ.check = function (r, c, v) {
    if (!onSeqSheet()) return outerCheck ? outerCheck(r, c, v) : null;
    var msg = check(c, v);
    return msg ? COLS[c].label + '：' + msg : null;
  };

  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('is-visible');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.classList.remove('is-visible'); }, 2600);
  }

  // Keep live archive links outside the editable cell text and the workbook undo stack.
  function linkedBook(){
    return archiveUrl && window.YZ.isLinkedBook() && /\/d\/demo\/?$/.test(location.pathname);
  }
  function linkedSheet(){
    return linkedBook() && reportCol>=0 && refCol>=0 && onSeqSheet();
  }
  async function reloadArchive(){
    if(!linkedBook())return;
    var id=++archiveRequest;
    archiveState='loading';
    try{
      var response=await fetch(archiveUrl,{cache:'no-store',signal:AbortSignal.timeout(10000)});
      var data=await response.json();
      if(id!==archiveRequest)return;
      if(data.enabled===false){archiveRows.clear();archiveState='disabled';window.YZ.setOrderView(null);schedule();return;}
      if(!response.ok || !data.ok || !Array.isArray(data.rows))throw Error();
      var rows=new Map();
      for(var row of data.rows){
        if(!row.ref || !row.orderNo || rows.has(row.ref) || !Array.isArray(row.batches))throw Error();
        rows.set(row.ref,row);
      }
      // Earlier archive versions provide dispatches but no OA fields. Only
      // read the matching projection, never reapply the fetched workbook.
      if(data.rows.some(row=>!row.loadExcluded && !Object.hasOwn(row,'partsText'))){
        try{
          var book=await fetch(workbookUrl,{cache:'no-store',signal:AbortSignal.timeout(10000)});
          var snapshot=await book.json();
          if(!book.ok || !snapshot.ok || snapshot.document?.id!=='demo')throw Error();
          for(var info of snapshot.oaRows || []){
            var target=rows.get(info.ref);
            if(target?.orderNo===info.orderNo)rows.set(info.ref,{...info,...target});
          }
        }catch{if(id===archiveRequest)toast('OA 资料读取失败，当前仅显示送测摘要');}
        if(id!==archiveRequest)return;
      }
      archiveRows=rows;
      archiveWrite=data.canWrite===true;
      archiveState='ready';
    }catch{
      if(id!==archiveRequest)return;
      archiveRows.clear();archiveState='failed';
    }
    window.YZ.setOrderView(archiveState==='ready'?archiveRows:null);
    schedule();
  }
  function locateReports(){
    if(archiveState==='failed')reloadArchive();
    var r=window.YZ.sel?.()?.r ?? 0;
    var match=window.YZ.firstMatchedRow?.(r);
    if(match===null){toast('没有符合条件的编号');return;}
    window.YZ.moveTo(match ?? r,reportCol);
    schedule();
  }
  function paintArchive(){
    var bar=document.getElementById('yzFlt'),locate=document.getElementById('yzFindReport');
    if(linkedBook() && archiveState==='idle')reloadArchive();
    if(!linkedSheet()){
      locate?.remove();
      document.querySelectorAll('.yz-report-link').forEach(b=>b.remove());
      if(!linkedBook() && archiveState!=='idle'){
        archiveRequest++;archiveRows.clear();archiveState='idle';window.YZ.setOrderView(null);
      }
      return;
    }
    if(archiveState==='disabled'){locate?.remove();return;}
    if(bar && !locate){
      locate=document.createElement('button');locate.id='yzFindReport';locate.type='button';
      locate.className='yz-flt-clr';locate.title='定位到库检质控报告列';
      locate.onclick=locateReports;bar.appendChild(locate);
    }
    if(locate){
      var caption=archiveState==='failed'?'重试库检报告':'定位库检列';
      if(locate.textContent!==caption)locate.textContent=caption;
    }
    document.querySelectorAll('#cellsLayer .cell[data-col="'+reportCol+'"]').forEach(cell=>{
      var r=Number(cell.dataset.row),ref=readCell(r,refCol).trim(),row=archiveRows.get(ref);
      var b=cell.querySelector('.yz-report-link');
      if(!row){b?.remove();return;}
      if(!b){
        b=document.createElement('button');b.type='button';b.className='yz-report-link';
        b.setAttribute('aria-haspopup','dialog');cell.appendChild(b);
      }
      var label=row.reportCount?`查看 ${row.reportCount} 份`:(row.locked || !archiveWrite?'查看档案':'登记报告');
      if(b.textContent!==label)b.textContent=label;
      b.dataset.ref=ref;
      b.classList.toggle('has-reports',row.reportCount>0);
      b.setAttribute('aria-label',ref+' '+label);
      var dispatch=window.YZ.dispatchView(row);
      b.title=[row.orderNo,ref,row.runName,row.vendor,dispatch.conflict?'送测单位待核对':
        row.batches.length || row.total!=null?`已送 ${dispatch.sent || '待核'}，剩余 ${dispatch.remaining || '待核'}`:'',
        dispatch.sentParts?'分批送出 '+dispatch.sentParts:'',row.receivedG?'收到 '+row.receivedG+' G':'',
        row.receivedM?'收到 '+row.receivedM+' M':'',label].filter(Boolean).join(' · ');
    });
  }
  function archiveAction(e){
    var button=e.target.closest('.yz-report-link');
    if(!button || !linkedSheet())return;
    e.stopImmediatePropagation();
    if(e.type!=='click')return;
    var ref=button.dataset.ref,row=archiveRows.get(ref);
    if(!row || readCell(Number(button.parentNode.dataset.row),refCol).trim()!==ref)return;
    import(archiveUrl+'.js').then(m=>m.openArchive({ref,orderNo:row.orderNo,onChange:reloadArchive}))
      .catch(()=>toast('无法打开外送库检档案，请刷新后重试'));
  }
  window.addEventListener('message',e=>{
    if(e.source===parent && e.origin===location.origin && e.data?.type==='yunzhun-resume')reloadArchive();
  });
  window.addEventListener('focus',reloadArchive);

  /* ---------- 表头 ---------- */
  function heads() {
    return Array.prototype.slice.call(
      document.querySelectorAll('#colHeaderTrack .col-head')
    );
  }

  function paintHeads() {
    heads().forEach(function (h, i) {
      var col = COLS[i];
      if (!col) return;
      if (h.dataset.yzSeqLabel === col.label && h.textContent === col.label) return;
      h.dataset.yzSeqLabel = col.label;
      var resizer = h.querySelector('.col-resizer');
      h.textContent = col.label;
      if (resizer) h.appendChild(resizer);   // 拖列宽的手柄不能被冲掉
      var t = col.type === 'date' ? '日期，8 位数字'
            : col.type === 'num' ? '数字'
            : col.type === 'select' ? '从清单选'
            : col.type === 'staff' ? '从人员名单选'
            : col.readonly ? '前序带入，只读' : '文本';
      h.title = col.label + '（' + t + (col.unit ? '，单位 ' + col.unit : '') + '）'
        + (col.hint ? '\n' + col.hint : '');
    });
  }

  /* ---------- 阶段分组带 ----------
     复用主表那套样式类（yz-band / yz-g-pre / yz-g-seq / yz-g-add），
     不新增 CSS，视觉上和主表一致。 */
  var bandTrack, bandBar;

  function ensureBand() {
    var shell = document.getElementById('gridShell');
    if (!shell) return;
    if (document.getElementById('yzSeqBand')) {
      bandBar = document.getElementById('yzSeqBand');
      bandTrack = document.getElementById('yzSeqBandTrack');
      return;
    }
    bandBar = document.createElement('div');
    bandBar.id = 'yzSeqBand';
    bandBar.className = 'yz-band';
    bandTrack = document.createElement('div');
    bandTrack.id = 'yzSeqBandTrack';
    bandTrack.className = 'yz-band-track';
    bandBar.appendChild(bandTrack);
    shell.appendChild(bandBar);
    document.body.classList.add('yz-on');
  }

  function removeBand() {
    var el = document.getElementById('yzSeqBand');
    if (el) el.remove();
    bandBar = bandTrack = null;
  }

  function paintBand() {
    if (!bandTrack) return;
    var hs = heads();
    if (!hs.length) return;
    var spans = [];
    for (var i = 0; i < hs.length; i++) {
      var col = COLS[i];
      if (!col) continue;
      var left = parseFloat(hs[i].style.left) || 0;
      var width = parseFloat(hs[i].style.width) || 0;
      var last = spans[spans.length - 1];
      if (last && last.g === col.group) last.width = left + width - last.left;
      else spans.push({ g: col.group, left: left, width: width });
    }
    var frag = document.createDocumentFragment();
    spans.forEach(function (sp) {
      var meta = GROUPS[sp.g];
      var el = document.createElement('div');
      el.className = 'yz-band-cell yz-g-' + sp.g;
      el.style.left = sp.left + 'px';
      el.style.width = Math.max(0, sp.width) + 'px';
      el.textContent = meta ? meta.name : sp.g;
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
    bandTrack.style.width = (hs.length
      ? parseFloat(hs[hs.length - 1].style.left) + parseFloat(hs[hs.length - 1].style.width)
      : 0) + 'px';
    syncScroll();
  }

  function syncScroll() {
    if (!onSeqSheet()) return;
    var vp = document.getElementById('gridViewport');
    if (!vp) return;
    if (bandTrack) bandTrack.style.transform = 'translate3d(' + (-vp.scrollLeft) + 'px, 0, 0)';
    window.YZ.pinIdentity(vp, bandTrack);
  }

  /* ---------- 下拉 ---------- */
  var picker = null, pickerAt = null;

  function optionsFor(c) {
    var col = COLS[c];
    if (!col || col.readonly) return null;
    if (col.type === 'staff') return (col.memberOptions || STAFF).slice();
    if (col.type === 'select') return (col.options || []).slice();
    return null;
  }

  function cellRect(r, c) {
    var cell = document.querySelector('.cell[data-row="' + r + '"][data-col="' + c + '"]');
    if (cell) return cell.getBoundingClientRect();
    var vp = document.getElementById('gridViewport');
    return vp ? vp.getBoundingClientRect() : null;
  }

  function closePicker() {
    if (picker) { picker.remove(); picker = null; }
    pickerAt = null;
  }

  function write(r, c, v) {
    if (!window.YZ.write) return;
    var bad = window.YZ.check(r, c, v);
    if (bad) { toast(bad); return; }
    window.YZ.write(r, c, v);
  }

  function openPicker(r, c) {
    var list = optionsFor(c);
    if (!list || !list.length) return;
    closePicker();
    var rect = cellRect(r, c);
    if (!rect) return;

    var box = document.createElement('div');
    box.className = 'yz-picker';
    var head = document.createElement('div');
    head.className = 'yz-picker-head';
    head.textContent = COLS[c].label;
    box.appendChild(head);

    var body = document.createElement('div');
    body.className = 'yz-picker-body';
    var cell = document.querySelector('.cell[data-row="' + r + '"][data-col="' + c + '"]');
    var cur = cell ? (cell.textContent || '') : '';

    list.forEach(function (v) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'yz-opt' + (v === cur ? ' is-cur' : '');
      b.textContent = v;
      b.addEventListener('click', function () {
        write(r, c, v);
        closePicker();
        if (window.YZ.moveTo) window.YZ.moveTo(r + 1, c);
      });
      body.appendChild(b);
    });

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

    box.appendChild(body);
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

  var bound = false;
  function bind() {
    var vp = document.getElementById('gridViewport');
    if (!vp || bound) return;
    bound = true;
    for(const type of ['pointerdown','mousedown','dblclick','click'])vp.addEventListener(type,archiveAction,true);
    vp.addEventListener('scroll', syncScroll, { passive: true });
    vp.addEventListener('dblclick', function (e) {
      if (!onSeqSheet()) return;
      var el = e.target && e.target.closest ? e.target.closest('.cell') : null;
      if (!el) return;
      var c = Number(el.dataset.col), r = Number(el.dataset.row);
      if (!optionsFor(c)) return;
      e.preventDefault();
      e.stopPropagation();
      setTimeout(function () { openPicker(r, c); }, 0);
    }, true);
    vp.addEventListener('keydown', function (e) {
      if (!onSeqSheet()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var ed = document.getElementById('cellEditor');
      if (ed && !ed.hidden) return;
      var a = window.YZ.sel ? window.YZ.sel() : null;
      if (!a || !optionsFor(a.c)) return;
      if (e.key.length !== 1 && e.key !== 'Enter' && e.key !== 'F4' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      openPicker(a.r, a.c);
    }, true);
  }

  /* 点别处 / 滚动都收起弹层，和主表一致 */
  function onAnyDown(e) {
    if (!picker) return;
    if (picker.contains(e.target)) return;
    closePicker();
  }
  window.addEventListener('pointerdown', onAnyDown, true);
  window.addEventListener('mousedown', onAnyDown, true);
  window.addEventListener('wheel', function () { closePicker(); }, { capture: true, passive: true });

  /* ---------- 列宽 ----------
     只在首次进入这张表时铺一次；表里已经存过列宽就尊重用户调过的样子。
     getWidths 报的是「当前工作表」已有列宽条数，所以每张表各判各的。 */
  var widthDone = {};

  function applyWidths() {
    if (!window.YZ.setWidths || !window.YZ.getWidths) return;
    if (widthDone[SHEET_ID]) return;
    if (window.YZ.getWidths() > 0) { widthDone[SHEET_ID] = true; return; }
    widthDone[SHEET_ID] = true;
    var widths = {};
    COLS.forEach(function (c, i) { if (c.w) widths[i] = c.w; });
    window.YZ.setWidths(widths);
  }

  /* ---------- 主循环 ---------- */
  function ready() {
    return document.getElementById('editorView')
      && document.getElementById('colHeaderTrack')
      && document.getElementById('gridShell');
  }

  function tick() {
    if (!ready()) return;
    paintArchive();
    if (!onSeqSheet()) {
      // 另一个页签可能已经完成重绘，只清理本页自己的元素。
      removeBand();
      closePicker();
      return;
    }

    ensureBand();
    paintHeads();
    paintBand();
    bind();
    applyWidths();
    hideMainSyncUi();
  }

  /** 主表的「与实验台同步」按钮两张表共用，本表不重复显示按钮，
      但同步提示要保留（它报的是整份工作簿的状态）。 */
  function hideMainSyncUi() {
    var btn = document.getElementById('yzSyncBtn');
    if (btn) btn.hidden = false;    // 同步是整簿的，留着手动触发
  }

  var pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(function () { pending = false; tick(); });
  }

  // 表头、单元格重建都盯住；换表会重建这两块
  function watch() {
    var track = document.getElementById('colHeaderTrack');
    if (!track) { setTimeout(watch, 200); return; }
    new MutationObserver(schedule).observe(track, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['style']
    });
    var vp = document.getElementById('gridViewport');
    if (vp) new MutationObserver(schedule).observe(vp, { childList: true, subtree: true });
    new MutationObserver(schedule).observe(document.getElementById('sheetTabs'), {
      childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-selected']
    });
    schedule();
  }

  window.YZ_SEQ_AFTER_RENDER = function () {
    if (onSeqSheet()) syncScroll();
  };

  // 主表那层渲染完会调 window.YZ_AFTER_RENDER，这里把自己接上去，互不覆盖
  var outerAfter = window.YZ_AFTER_RENDER;
  window.YZ_AFTER_RENDER = function () {
    if (outerAfter) outerAfter();
    if (onSeqSheet()) { paintHeads(); paintBand(); applyWidths(); }
  };

  watch();
  window.addEventListener('resize', schedule);

  /* 对外暴露极小的接口，方便以后接「按试剂盒带出默认值」那类按钮 */
  window.YZ_SEQ = {
    sheetId: SHEET_ID,
    sheetName: SHEET_NAME,
    columnKeys: COLS.map(function (c) { return c.key; }),
    refreshArchive: reloadArchive,
    onSeqSheet: onSeqSheet,
    activeSheetId: activeSheetId
  };
})();
