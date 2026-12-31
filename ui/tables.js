(() => {
  const view = document.documentElement.dataset.yzView;
  const icon = yzIcon;

  function decorate(el, name) {
    if (!el || el.querySelector(':scope > .yz-icon')) return;
    const svg = icon(name);
    if (!svg) return;
    el.querySelector(':scope > svg')?.remove();
    el.insertAdjacentHTML('afterbegin', svg);
  }

  function icons(map) {
    for (const [selector, name] of Object.entries(map)) decorate(document.querySelector(selector), name);
  }

  function mark(el, name) {
    if (!el || el.querySelector('.yz-t-mark')) return;
    el.insertAdjacentHTML('afterbegin', `<span class="yz-t-mark" aria-hidden="true">${icon(name)}</span>`);
  }

  if (view === 'ledger') {
    mark(document.querySelector('.brand .mark'), 'cloud-check');
    icons({
      '.views [data-view="all"]': 'layers-2', '.views [data-view="wait"]': 'clock-3',
      '.views [data-view="sent"]': 'send', '.views [data-view="cancel"]': 'circle-x',
      '.bar .search': 'search', '#selAll': 'list-checks', '#markSent': 'send'
    });
    // The ledger replaces the refresh label when the shared state changes.
    const refresh = document.querySelector('#refreshState');
    if (refresh) {
      const update = () => {
        refresh.title = refresh.textContent.trim();
        decorate(refresh, 'refresh-cw');
      };
      new MutationObserver(update).observe(refresh, {childList: true});
      update();
    }
  } else if (view === 'outsource') {
    const heading = document.querySelector('.top-row h1');
    if (document.documentElement.classList.contains('yz-embedded')) heading.textContent = '外送表';
    else mark(heading, 'cloud-check');
    const csv = document.querySelector('#btnCsv');
    if (csv) csv.title = csv.textContent.trim();
    icons({'#btnCsv': 'download', '#btnAdd': 'plus', '#btnSave': 'save', '#orderFilter label': 'search'});
  } else if (view === 'grid') {
    const title = document.querySelector('#homeView .home-title');
    if (title?.textContent.trim() === '表格') title.textContent = '云端共享表格';
    mark(title, 'table-2');
    const home = document.querySelector('#homeContent');
    if (!home) return;
    if (!document.querySelector('.yz-t-columns')) {
      home.insertAdjacentHTML('beforebegin', '<div class="yz-t-columns" aria-hidden="true"><span>表格名称</span><span>最近更新</span><span>操作</span></div>');
    }
    // Only the document list is redrawn here. Never observe the virtual grid.
    function books() {
      for (const row of home.querySelectorAll('.doc-row')) {
        const qc = row.id === 'yzQcEntry';
        decorate(row.querySelector('.doc-open'), qc ? 'clipboard-check' : 'sheet');
        decorate(row.querySelector('[data-action="rename"]'), 'square-pen');
        decorate(row.querySelector('[data-action="delete"]'), 'trash-2');
        decorate(row.querySelector('.qc-open'), 'arrow-up-right');
      }
    }
    new MutationObserver(books).observe(home, {childList: true, subtree: true});
    books();
  }
})();
