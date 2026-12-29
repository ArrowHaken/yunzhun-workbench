import assert from 'node:assert/strict';
import { once } from 'node:events';
import { demo } from './preview.mjs';

const server = demo({ original: true, monthly: true, liveUI: true, acceptance: true }).listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function read(path) {
    const response = await fetch(origin + path, { redirect: 'error' });
    assert.equal(response.status, 200, path);
    return response;
  }
  const json = async path => (await read(path)).json();
  const pages = ['/console/', '/sales/', '/customer/', '/staff/', '/lab/', '/lab/photos.html', '/lab/review.html', '/gridsheet/', '/register/', '/outsource/'];
  for (const path of pages) assert.match(await (await read(path)).text(), /<html\b/i, path);
  const {viewer} = await json('/lab/api/me');
  assert.ok(viewer.reviewDesk && !viewer.reviewLogin);
  const {forms} = await json('/staff/api/templates');
  assert.equal(forms.intake.file, '信息确认单.docx');
  assert.equal(forms.confirmation.file, '项目确认单.docx');
  for (const role of ['customer','staff']) assert.match(await (await read(`/${role}/confirmation-forms.js`)).text(), /window.YzForms/);
  const { state } = await json('/lab/api/state');
  const refs = new Set(state.LIBRARIES.map(library => library.no));
  assert.ok(refs.size && !refs.has('') && !refs.has(undefined));
  assert.equal(refs.size, state.LIBRARIES.length);
  const archive = await json('/gridsheet/api/library-archive');
  assert.deepEqual(new Set(archive.rows.map(row => row.ref)), refs);
  assert.deepEqual(archive.companies, ['诺禾', '瑞普基因', '海普洛斯 · 华大']);
  assert.ok(archive.rows.every(row => typeof row.plannedVendor === 'string'));
  for (const area of ['register', 'lab']) {
    const areaArchive = await json(`/${area}/api/library-archive`);
    assert.deepEqual(areaArchive.rows, archive.rows);
    assert.deepEqual(areaArchive.companies, archive.companies);
    if (area === 'register') assert.equal(areaArchive.canSetVendor, true);
  }
  const qc = await json('/gridsheet/api/library-archive?sheet=qc');
  assert.ok(Array.isArray(qc.rows));
  assert.equal((await json('/gridsheet/api/sync/status')).manual, true);
  for (const path of ['/staff/api/ct/pending-customers','/staff/api/ct/list','/sales/api/ct/list']) {
    const {customers} = await json(path);
    assert.ok(Array.isArray(customers));
    assert.ok(customers.every(c => !['tax','taxNo','taxNoOptions','legacyTaxNos','taxCleared'].some(k => k in c)), path);
  }
  const ledger = await json('/staff/api/settlement');
  assert.equal(ledger.supportsDirectInvoice, true);
  assert.equal(ledger.supportsBuyerCreation, true);
  assert.ok(ledger.customers.every(c => !c.personal || !('taxNo' in c)));
  assert.deepEqual(ledger.taxCategories,['研发和技术服务','生物化学制剂','咨询服务费','会展会议费','劳务维修费','光学仪器','其他']);
  assert.ok(ledger.entries.some(entry => entry.taxCategory === '研发和技术服务' && entry.invoiceItem === '测试服务费'));
  assert.ok(!ledger.rows.some(entry => ['纯生信','普通测序'].includes(entry.serviceType)));
  assert.deepEqual((await json('/staff/api/settlement/invoice-import')).items, []);
  const agency = ledger.entries.find(entry => entry.collectionInvoice?.invNo === 'YZ-2612-04');
  const project = ledger.clients.find(client => client.customerId === agency.customerId);
  assert.deepEqual([project.issued, project.paid, project.tailUnpaid, project.netReceived, project.agencyDue], [40000, 40000, 0, 0, 39000]);
  assert.equal(agency.collectionInvoice.paymentId, agency.id);
  assert.ok(!agency.collectionInvoice.invoiceContractId);
  assert.ok(!ledger.entries.some(entry => entry.kind === 'invoice' && entry.invoiceContractId));
  assert.equal(agency.collectionInvoice.taxCategory, '研发和技术服务');
  assert.equal(ledger.entries.find(entry => entry.collectionInvoice?.invNo === 'YZ-2612-03').collectionInvoice.invoiceDue, 0);
  assert.ok(Array.isArray((await json('/sales/api/orders')).orders));
  console.log(`本机自检通过：${pages.length} 个页面，${refs.size} 个编号，三个入口的档案一致。`);
} finally {
  server.closeAllConnections();
  server.close();
}
