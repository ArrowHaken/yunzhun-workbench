(() => {
  'use strict';
  const view = document.documentElement.dataset.yzView;
  if (view !== 'staff' && view !== 'contracts') return;
  const staff = view === 'staff';
  const icon = yzIcon;
  const navIcons = {
    project: 'table-2', orders: 'clipboard-list', summary: 'book-open',
    invoiceImport: 'file-input', commissions: 'wallet', alerts: 'bell',
    customers: 'contact', overview: 'chart-no-axes-combined', templates: 'files'
  };
  const tools = staff ? {
    bXlsx: 'download', sumExport: 'download', cmExport: 'download', cmRefresh: 'refresh-cw',
    bBack: 'arrow-left', backSummary: 'arrow-left', toSummary: 'arrow-left', cmBack: 'arrow-left',
    pjFilter: 'sliders-horizontal', pjReset: 'rotate-ccw', bookClear: 'rotate-ccw',
    bNewCo2: 'building-2', bNewCu: 'plus', tplDownload: 'download', tplEdit: 'pen-line',
    tplPick: 'upload', agreements: 'files', billArchives: 'file-text', openingImport: 'import',
    openInvoiceImport: 'file-input', bPdf: 'file-text', accountAudit: 'list-checks'
  } : {
    tNew: 'plus', icNew: 'plus', cAdd: 'user-plus', dEdit: 'pen-line', icdEdit: 'pen-line',
    tAdd: 'check', icSave: 'check', dFinanceJump: 'wallet', icdFinanceJump: 'wallet'
  };
  const toolsSelector = Object.keys(tools).map(id => '#' + id).join(',');
  function prefix(el, name) {
    if (name && !el.querySelector('svg')) el.insertAdjacentHTML('afterbegin', icon(name));
  }
  if (staff) {
    const brand = document.querySelector('.brand b');
    if (brand) {
      const [title, area] = brand.textContent.split('·');
      brand.innerHTML = `<i>${icon('cloud-check')}</i><strong></strong><span></span>`;
      brand.querySelector('strong').textContent = title;
      brand.querySelector('span').textContent = area || '';
    }
    document.querySelectorAll('#nav [data-view]').forEach(b => prefix(b, navIcons[b.dataset.view]));
    const nav = document.getElementById('nav');
    const more = document.createElement('button');
    more.className = 'all-views';more.type = 'button';more.setAttribute('aria-controls', 'nav');
    more.innerHTML = icon('chevron-down');nav.after(more);
    function expand(open) {
      nav.classList.toggle('all-open', open);
      more.setAttribute('aria-expanded', String(open));
      more.title = open ? '收起内勤导航' : '展开全部内勤页面';
      more.setAttribute('aria-label', more.title);
      const current = nav.querySelector('.on');
      if (!open && current) exposeTab(current);
    }
    const narrow = matchMedia('(max-width:860px)');
    more.onclick = () => expand(!nav.classList.contains('all-open'));
    nav.addEventListener('click', e => { if (e.target.closest('button') && nav.classList.contains('all-open')) expand(false); });
    nav.parentElement.addEventListener('keydown', e => {
      if (e.key === 'Escape' && nav.classList.contains('all-open')) { expand(false);more.focus(); }
    });
    narrow.addEventListener('change', () => expand(false));
    expand(false);
  }

  // The original buttons remain the only focus and click targets.
  function identify(el) {
    const text = el.textContent.trim();
    if (!text || text === '—') return;
    el.dataset.yzInitial = Array.from(text)[0];
    el.dataset.yzTone = Array.from(text).reduce((sum, ch) => sum + ch.codePointAt(0), 0) % 6;
    if (el.tagName === 'BUTTON') el.setAttribute('aria-label', text);
  }
  function labelContract(row) {
    if (row.cells.length < 2) return;
    const headers = row.closest('table').tHead.rows[0].cells;
    Array.from(row.cells).forEach((cell, i) => { cell.dataset.label = headers[i]?.textContent.trim() || ''; });
    identify(row.cells[1]);
    if (row.parentElement.id !== 'tBody') return;
    const status = row.cells[3];
    if (status.textContent === '—' || status.firstElementChild) return;
    const tag = document.createElement('span');
    tag.className = 'yz-stage';
    tag.textContent = status.textContent;
    tag.dataset.state = tag.textContent;
    status.replaceChildren(tag);
  }
  function showApplied(group) {
    if (group.parentElement.querySelector('.yz-applied')) return;
    const values = [];
    for (const control of group.querySelectorAll('summary.chosen,select,input[type=date],:scope > span')) {
      if (control.matches('summary')) values.push(control.title);
      else if (control.matches('span')) values.push(control.textContent);
      else if (control.value) values.push(control.selectedOptions?.[0]?.textContent || `${control.title} ${control.value}`);
    }
    if (!values.length) return;
    const summary = document.createElement('span');
    summary.className = 'yz-applied';
    summary.textContent = values.join(' · ');
    group.parentElement.append(summary);
  }
  function exposeTab(tab) {
    const strip = tab.parentElement;
    const bounds = strip.getBoundingClientRect(), current = tab.getBoundingClientRect();
    if (current.right > bounds.right) strip.scrollLeft += current.right - bounds.right + 6;
    else if (current.left < bounds.left) strip.scrollLeft += current.left - bounds.left - 6;
  }
  function orderSummary(list) {
    if (list.children.length <= 6 || list.id) return;
    const fields = Array.from(list.children).slice(4).filter(field =>
      !/客户|销售|样本类型|服务名称|单价|金额|合同款/.test(field.querySelector('dt')?.textContent));
    if (!fields.length) return;
    fields.forEach(field => field.classList.add('yz-more'));
    list.id = 'yz-order-facts';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'yz-facts-toggle';
    toggle.setAttribute('aria-controls', list.id);
    function update(expanded) {
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? '收起' : '全部信息';
      toggle.insertAdjacentHTML('beforeend', icon(expanded ? 'chevron-up' : 'chevron-down'));
    }
    update(false);
    toggle.addEventListener('click', () => update(toggle.getAttribute('aria-expanded') !== 'true'));
    list.previousElementSibling.append(toggle);
  }
  function decorate(root) {
    const each = (selector, fn) => {
      if (root.matches(selector)) fn(root);
      root.querySelectorAll(selector).forEach(fn);
    };
    each(toolsSelector, el => prefix(el, tools[el.id]));
    if (!staff) {
      each('#tBody > tr, #icBody > tr', labelContract);
      return;
    }
    each('#pjExtra', showApplied);
    each('[aria-labelledby="orderInfoTitle"] > .order-info', orderSummary);
    each('.project-cash [data-account],.account-list td:first-child [data-client],.dir-row [data-person] b', identify);
    each('.account-quick [data-post]', el => prefix(el, el.dataset.post === 'invoice' ? 'receipt-text' : 'wallet'));
    each('.otb .stc .st', el => {
      if (el.textContent === '—') el.classList.add('yz-none');
      else if (/^待|待审核/.test(el.textContent)) el.classList.add('yz-wait');
      else if (/中$/.test(el.textContent)) el.classList.add('yz-active');
      else if (/^已(签认|完成)$/.test(el.textContent)) el.classList.add('yz-done');
    });
    each('#fSt button,.cm-bar .tabs button,#importTabs button', el => {
      if (el.childElementCount) return;
      const match = el.textContent.match(/^(.*) (\d+)$/);
      if (!match) return;
      const count = document.createElement('span');
      count.className = 'yz-count';
      count.textContent = match[2];
      el.replaceChildren(match[1] + ' ', count);
    });
    each('.alert-wrap tbody tr', row => {
      const cell = row.cells[1];
      if (cell?.title.includes(' · ')) cell.dataset.subject = cell.title.split(' · ').slice(0, 2).join(' · ');
    });
    each('.tabs > button.on', exposeTab);
  }
  decorate(document.body);
  // Lists, toolbars and contract rows are replaced independently on filter changes.
  const observer = new MutationObserver(records => {
    for (const record of records) {
      for (const el of record.addedNodes) {
        if (el.isConnected && el instanceof HTMLElement && !el.matches('option,small,span')) decorate(el);
      }
      if (record.target.id && Object.hasOwn(tools, record.target.id)) prefix(record.target, tools[record.target.id]);
    }
  });
  const targets = staff ? ['#top', '#view'] : ['#tBody', '#icBody', '#tAdd', '#icSave', '#cAdd'];
  targets.forEach(selector => {
    const el = document.querySelector(selector);
    if (el) observer.observe(el, {childList: true, subtree: true});
  });
})();
