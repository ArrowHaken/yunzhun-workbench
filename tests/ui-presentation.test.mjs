import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { renderAdminPanelHtml, LAB_PHOTO_PAIR_WIDGET } from '../server/admin-ui.mjs';
import { present } from '../ui/page.mjs';

const file = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const lab = file('reference-ui/yunzhun-light-oa/index.html');
const templates = {
  console: file('yunzhun-console/public/index.html'),
  members: renderAdminPanelHtml(),
  lab: lab.replace('</body>', () => LAB_PHOTO_PAIR_WIDGET + '</body>'),
  review: lab,
  photos: file('yunzhun-light-oa/photos.html'),
  sales: file('yunzhun-staff-desk/sales.html'),
  staff: file('yunzhun-staff-desk/index.html'),
  contracts: file('yunzhun-staff-desk/contracts.html'),
  customer: file('yunzhun-customer-view/index.html'),
  grid: file('reference-ui/yunzhun-gridsheet/dist/index.html'),
  ledger: file('yunzhun-index-ledger/index.html'),
  outsource: file('yunzhun-outsource/index.html'),
};

for (const [view, html] of Object.entries(templates)) {
  test(`UI preserves the complete original ${view} template and handlers`, () => {
    const rendered = present(view, html);
    const additions = [...rendered.matchAll(/<(style|script) data-yz-ui>([\s\S]*?)<\/\1>/g)];
    assert.deepEqual(additions.map(m => m[1]), ['style', 'script', 'script']);
    let original = rendered.replace(` data-yz-view="${view}"`, '');
    for (const [block, type, source] of additions) {
      original = original.replace(block, '');
      if (type === 'script') new Script(source);
      assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|localStorage|sessionStorage|WebSocket|sendBeacon|indexedDB)\b|\/api\/|https?:\/\/|本地预览|对照原版|demoIdentity/);
      assert.doesNotMatch(source, /\b(orderView|orderActions|stageFor|setOrderRows|taskLabels|orderClick|drawOrders)\b/);
    }
    assert.ok(original === html, `The ${view} template changed outside presentation blocks`);
  });
}
