const byId = id => document.getElementById(id);
const nav = byId('sectNav');
const bar = document.querySelector('.top');
const icons = { orders: 'clipboard-list', commission: 'wallet', new: 'plus' };
bar.querySelector('h1').innerHTML = `<span class="brand-mark">${yzIcon('cloud-check')}</span>云准<span class="brand-area">销售工作台</span>`;
for (const name of Object.keys(icons)) {
  const button = nav.querySelector(`[data-sect="${name}"]`);
  button.insertAdjacentHTML('afterbegin', yzIcon(icons[name]));
  nav.append(button);
}
bar.querySelector('.grow').before(nav);

function onRender(node, paint) {
  paint(node);
  new MutationObserver(() => paint(node)).observe(node, { childList: true });
}
onRender(byId('whoName'), button => {
  button.dataset.initial = Array.from(button.textContent.trim())[0] || '';
});

// Keep the existing search field, select and filters; their original handlers own all state.
const intro = document.createElement('div');
intro.className = 'order-intro';
intro.innerHTML = '<h2>我的订单</h2>';
const stage = byId('orderStage');
const label = document.createElement('label');
label.className = 'stage-control';
label.innerHTML = yzIcon('sliders-horizontal') + '<span aria-hidden="true"></span>' + yzIcon('chevron-down');
label.append(stage);
const syncStage = () => {
  label.querySelector('span').textContent = stage.selectedOptions[0]?.textContent || '';
  label.classList.toggle('filtered', !!stage.value);
};
onRender(stage, syncStage);
stage.addEventListener('change', syncStage);
intro.append(document.querySelector('.order-search'), label, byId('refreshOrders'));
byId('sectOrders').prepend(intro);
const numberHeading = document.querySelector('.ord-head span:nth-child(2)');
numberHeading.textContent = '订单号';
numberHeading.insertAdjacentHTML('afterend', '<span>下单日期</span>');

function initial(el, name) {
  const first = Array.from(name.trim())[0];
  if (!first) return;
  el.dataset.initial = first;
  el.dataset.tint = first.codePointAt(0) % 6;
}

// These are the tones assigned by the existing row renderer, not new lifecycle states.
function decorateRows(list) {
  for (const row of list.querySelectorAll('.ord')) {
    const client = row.querySelector('.ord-client');
    if (!row.classList.contains('ord-analysis')) initial(client, client.querySelector('strong').textContent);
    const status = row.querySelector('.ord-status');
    const badge = status.querySelector('b');
    const icon = status.classList.contains('attention') ? 'circle-alert' :
      status.classList.contains('complete') ? 'circle-check' :
      status.classList.contains('wait') ? 'clock-3' : 'clipboard-list';
    if (!badge.querySelector('svg')) badge.insertAdjacentHTML('afterbegin', yzIcon(icon));
    const samples = row.querySelector('.sample-list summary');
    if (samples && !samples.querySelector('svg')) samples.insertAdjacentHTML('beforeend', yzIcon('chevron-down'));
  }
}
onRender(byId('ordList'), decorateRows);
onRender(byId('detailBody'), body => {
  const customer = body.querySelector('.detail-customer');
  if (customer) initial(customer, customer.firstChild?.textContent || '');
});
const actions = { report: 'send', plan: 'square-pen', sign: 'file-pen-line', retry: 'rotate-ccw',
  quote: 'tag', add: 'plus', edit: 'pen-line', delete: 'trash-2' };
onRender(byId('detailActions'), footer => {
  for (const button of footer.querySelectorAll('button')) {
    const icon = button.id === 'copyOrder' ? 'copy' : actions[button.dataset.act];
    if (icon && !button.querySelector('svg')) button.insertAdjacentHTML('afterbegin', yzIcon(icon));
  }
});
