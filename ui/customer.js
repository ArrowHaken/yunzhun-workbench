// Only decorate controls the current view has already rendered and authorized.
const icon = yzIcon;
const addIcon = (node, name) => {
  if (node && !node.querySelector(':scope > .yz-icon')) node.insertAdjacentHTML('afterbegin', icon(name));
};
const mark = `<span class="yc-mark">${icon('cloud-check')}</span>`;
const brand = document.querySelector('.row1 .brand');
if (brand) brand.innerHTML = `${mark}云准<span class="yc-area">客户端</span>`;
document.querySelector('.gate-h')?.insertAdjacentHTML('afterbegin', mark);
addIcon(document.getElementById('switchAccount'), 'arrow-left-right');

function decorateTabs(root) {
  addIcon(root.querySelector('[data-go="list"]'), 'clipboard-list');
  addIcon(root.querySelector('[data-go="profile"]'), 'building-2');
}

function decoratePage(root) {
  addIcon(root.querySelector('#advanceBalance'), 'wallet');
  addIcon(root.querySelector('.lst-sort label'), 'arrow-down-up');
  addIcon(root.querySelector('.iq-h'), 'clipboard-check');
  const pending = root.querySelector('[data-f="todo"]');
  if (pending) pending.classList.toggle('yc-pending', Number(pending.querySelector('b')?.textContent) > 0);
  for (const row of root.querySelectorAll('.ord')) {
    const state = row.dataset.status;
    addIcon(row.querySelector('.ostag'), {new:'file-pen-line',doing:'clock-3',done:'circle-check'}[state]);
    addIcon(row.querySelector('.ord-sam'), 'test-tubes');
  }
  for (const action of root.querySelectorAll('.ord-go,.iq-go')) {
    action.textContent = action.textContent.replace(/\s*›$/, '');
    action.insertAdjacentHTML('beforeend', icon('chevron-right'));
  }
  for (const back of root.querySelectorAll('.cback')) {
    back.textContent = back.textContent.replace(/^←\s*/, '');
    addIcon(back, 'arrow-left');
  }
  const progress = root.querySelector('.pgbar-top');
  if (progress) {
    const heading = document.createElement('strong');
    heading.className = 'yc-progress';
    heading.textContent = '订单进度';
    progress.prepend(heading);
    const states = [...root.querySelectorAll('.pgn .stt')];
    if (states.length && states.every(s => s.textContent === '进度暂不可用')) {
      const notice = document.createElement('span');
      notice.className = 'yc-unavailable';
      notice.textContent = states[0].textContent;
      progress.append(notice);
    }
  }
  const report = root.querySelector('#qcEntry');
  if (report) watch(report, box => addIcon(box.querySelector('#qcOpen'), 'file-text'));
  decoratePaper(root);
}

function decoratePaper(root) {
  addIcon(root.querySelector('.ps-toolbar [data-print]'), 'printer');
  const status = root.querySelector('#signStatus');
  if (status) addIcon(status, {signed:'circle-check',pending:'signature',readonly:'file-text'}[status.dataset.state]);
  addIcon(root.querySelector('#signHint'), 'pen-line');
}

// Page switches replace the root's children. Do not observe form edits or canvas moves.
function watch(root, render) {
  if (!root) return;
  render(root);
  new MutationObserver(() => render(root)).observe(root, {childList:true});
}
watch(document.getElementById('steps'), decorateTabs);
watch(document.getElementById('pager'), decoratePage);
watch(document.getElementById('projectSign'), decoratePaper);
