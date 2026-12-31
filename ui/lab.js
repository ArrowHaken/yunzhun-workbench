(() => {
  const view = document.documentElement.dataset.yzView;
  if (!['lab', 'review', 'photos'].includes(view)) return;
  const icon = yzIcon;
  const brand = `<div class="yz-lab-brand"><span>${icon('cloud-check')}</span>云准<b>实验工作台</b></div>`;
  const addIcon = (node, name) => {
    if (node && !node.querySelector('.yz-icon')) node.insertAdjacentHTML('afterbegin', icon(name));
  };

  // Decorative initials keep the original cell text and accessible name intact.
  function initials(root, selector) {
    root.querySelectorAll(selector).forEach(cell => {
      const first = Array.from(cell.firstChild?.textContent.trim() || '')[0];
      if (!first || first === '—' || cell.querySelector('.yz-initial')) return;
      const el = document.createElement('span');
      el.className = 'yz-initial';
      el.setAttribute('aria-hidden', 'true');
      el.dataset.letter = first;
      el.dataset.tint = first.codePointAt(0) % 6;
      cell.prepend(el);
    });
  }

  // Watch only the immediate children replaced by the original renderers.
  function onRender(root, decorate) {
    if (!root) return;
    decorate(root);
    new MutationObserver(() => decorate(root)).observe(root, {childList: true});
  }

  // The app restores filters, but replaces the scrollable tab strip.
  function revealFilter(active) {
    if (!active) return;
    const strip = active.parentElement;
    const bounds = strip.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    if (tab.left < bounds.left || tab.right > bounds.right) {
      strip.scrollLeft += tab.left - bounds.left - (bounds.width - tab.width) / 2;
    }
  }

  if (view === 'photos') {
    const top = document.querySelector('.top');
    const tools = document.querySelector('#tools .tools');
    const title = document.getElementById('title');
    top.insertAdjacentHTML('afterbegin', brand);
    addIcon(tools.querySelector('.q'), 'search');
    onRender(document.getElementById('view'), root => {
      if (tools.parentElement.hidden) {
        if (title.parentElement !== top) top.querySelector('.grow').before(title);
        return;
      }
      if (title.parentElement !== tools) tools.prepend(title);
      if (!root.querySelector('.ord') || root.querySelector('.yz-photo-head')) return;
      root.insertAdjacentHTML('afterbegin', '<div class="yz-photo-head" aria-hidden="true"><span>订单号</span><span>客户</span><span>样本</span><span>照片状态</span></div>');
      initials(root, '.customer');
      root.querySelectorAll('.tag.wait').forEach(tag => addIcon(tag, 'image-off'));
      root.querySelectorAll('.tag.done').forEach(tag => addIcon(tag, 'circle-check'));
      root.querySelectorAll('.arw').forEach(el => addIcon(el, 'chevron-right'));
    });
    return;
  }

  const pager = document.getElementById('pager');
  if (view === 'review') {
    pager.insertAdjacentHTML('beforebegin', `<header class="yz-review-top">${brand}</header>`);
  } else {
    // Reuse the server-provided pairing button, including its original click handler.
    document.addEventListener('DOMContentLoaded', () => {
      const pair = document.getElementById('yzPhotoPairTrigger');
      const bar = document.querySelector('body > .bar > .bar-in');
      if (!pair || !bar) return;
      pair.title = pair.textContent;
      addIcon(pair, 'smartphone');
      bar.append(pair);
    });
    const icons = {railList:'clipboard-list', railAlert:'bell-ring', railReview:'clipboard-check',
      railReviewLogin:'clipboard-check', railReviewPreview:'clipboard-check', railPhotos:'camera', railAll:'table-2'};
    onRender(document.getElementById('rail'), rail => {
      const nav = rail.querySelector('.rnav');
      if (!nav || rail.querySelector('.yz-lab-brand')) return;
      nav.insertAdjacentHTML('beforebegin', brand);
      nav.querySelectorAll('button').forEach(btn => {
        if (icons[btn.id]) addIcon(btn, icons[btn.id]);
      });
    });
  }

  onRender(pager, root => {
    const heading = root.querySelector('.pg-in > .pg-h > h2');
    if (heading?.textContent === '订单') heading.textContent = '订单列表';
    if (heading?.textContent === '预警') heading.textContent = '进度预警';
    revealFilter(root.querySelector('.al-tab.on'));
    const link = root.querySelector('a.rv-account');
    if (link) addIcon(link, link.hasAttribute('data-review-link') ? 'arrow-up-right' : 'arrow-left');
    onRender(root.querySelector('#orderArrivals'), el => addIcon(el.querySelector('.nb-t'), 'inbox'));
    onRender(root.querySelector('#orderResults'), el => {
      initials(el, '.oc-cust');
      revealFilter(root.querySelector('.fb-tag.on'));
    });
  });
})();
