import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {renderAdminPanelHtml} from '../server/admin-ui.mjs';

// 整个页面（含真实名单组件）均由 Playwright 在本机拦截提供，不启动管理服务。
const base = 'http://127.0.0.1/app/admin/';
const component = readFileSync(new URL('../yunzhun-staff-desk/member-options-settings.js', import.meta.url), 'utf8');
const overview = {
  ok: true, trialAutoApprove: false,
  accounts: [
    {id:'a', version:'a1', username:'fixture-a', displayName:'虚构甲', status:'active', roles:['sales','staff'],
      permissions:{canReadFinance:true, canWriteFinance:false, canReadRecords:true}},
    {id:'b', version:'b1', username:'fixture-b', displayName:'虚构乙', status:'pending', roles:[], permissions:{canReadFinance:true}},
    {id:'c', version:'c1', username:'fixture-c', displayName:'虚构丙', status:'active', roles:['sales'], permissions:{canWriteRegister:true}},
    {id:'d', version:'d1', username:'fixture-d', displayName:'虚构丁', status:'disabled', roles:['lab'], permissions:{}}
  ],
  customers: [
    {id:'own', name:'本人创建', createdById:'c'}, {id:'old', name:'既有客户'}, {id:'new', name:'新增客户'}
  ],
  grants: {a:['old'], c:['own','old','not-listed']},
  devices: [{id:'test-device', deviceName:'虚构设备', operatorName:'虚构甲'}]
};
const options = {ok:true, revision:1, operator:null, checker:null, operatorNames:[], checkerNames:[], members:[{id:'a', name:'虚构甲'}, {id:'c', name:'虚构丙'}]};
const writes = [], listWrites = [], errors = [];
let reads = 0, listReads = 0, failRead = false;
const firstSave = Promise.withResolvers();
const browser = await chromium.launch(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:'chrome'});
try {
  const page = await browser.newPage({viewport:{width:1366,height:850},locale:'zh-CN',serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = req.url();
    if (url === base) return route.fulfill({contentType:'text/html; charset=utf-8', body:renderAdminPanelHtml()});
    if (url === base+'member-options-settings.js') return route.fulfill({contentType:'text/javascript; charset=utf-8', body:component});
    if (url === base+'api/overview' && req.method() === 'GET') {
      reads++;
      if (failRead) return route.fulfill({status:503, json:{ok:false, error:'模拟回读中断'}});
      return route.fulfill({json:overview});
    }
    if (url === base+'api/member-options') {
      if (req.method() === 'POST') {
        listWrites.push({admin:req.headers()['x-yz-admin'], body:req.postDataJSON()});
        Object.assign(options, req.postDataJSON(), {revision:options.revision+1});
      } else listReads++;
      return route.fulfill({json:options});
    }
    if (url === base+'api/devices/test-device' && req.method() === 'DELETE') {
      overview.devices = [];
      return route.fulfill({json:{ok:true}});
    }
    if (url === base+'api/accounts' && req.method() === 'PUT') {
      const body = req.postDataJSON();
      writes.push({admin:req.headers()['x-yz-admin'], type:req.headers()['content-type'], body});
      if (writes.length === 1) {
        await firstSave.promise;
        return route.fulfill({status:409, json:{ok:false, error:'成员版本冲突'}});
      }
      for (const {id, customerIds, permissions, ...fields} of body.accounts) {
        const member = overview.accounts.find(a => a.id === id);
        Object.assign(member, fields, {version:member.version+'x'});
        Object.assign(member.permissions, permissions);
        if (customerIds) overview.grants[id] = customerIds;
      }
      return route.fulfill({json:{ok:true, updated:body.accounts.length}});
    }
    errors.push(req.method()+' '+url);
    return route.abort();
  });

  const $ = selector => page.locator(selector);
  const field = (id, selector) => $(`#accBody [data-acc-id="${id}"] ${selector}`);
  const name = field('a','[data-field=displayName]'), status = field('b','[data-field=status]');
  const staff = field('b','[data-role=staff]'), customer = id => field('c',`[data-cust="${id}"]`);
  const save = page.getByRole('button',{name:'保存授权',exact:true});
  const undo = page.getByRole('button',{name:'撤销本次更改'}), refresh = $('#refreshBtn');
  const form = $('#memberOptions form'), useDefault = form.locator('[name=operatorDefault]');
  const operator = form.locator('[name=operator][value=c]');
  const manual = form.locator('[name=operatorNames]');
  const notice = text => $('#accNotice').filter({hasText:text}).waitFor();
  const count = async n => {
    assert.equal(await $('#accChanges').textContent(), `已更改 ${n} 人`);
    assert.equal(await $('#accBody tr.dirty').count(), n);
    assert.equal(await save.isDisabled(), !n);
    assert.equal(await undo.isDisabled(), !n);
  };
  async function confirmClick(button, accept) {
    const pending = page.waitForEvent('dialog');
    const click = button.click();
    const dialog = await pending;
    const message = dialog.message();
    if (accept) await dialog.accept(); else await dialog.dismiss();
    await click;
    return message;
  }
  await page.goto(base);
  await name.waitFor();
  await useDefault.waitFor();
  assert.equal(await save.count(), 1);
  assert.equal(await $('#accBody button').count(), 0);
  await count(0);
  await name.fill(' 虚构甲 ');
  await field('a','[data-role=sales]').uncheck();
  await count(1);
  await field('a','[data-role=sales]').check();
  await count(0);

  await useDefault.uncheck();
  await operator.check();
  assert.match(await confirmClick(refresh, false), /名单/);
  await staff.check();
  assert.equal(await status.inputValue(), 'active');
  assert.equal(await field('b','[data-role-status-tag]').textContent(), '已启用');
  assert.ok(await field('b','[data-perm=canWriteFinance]').isChecked());
  await count(1);
  await undo.click();
  await count(0);
  assert.equal(await status.inputValue(), 'pending');
  assert.ok(!await staff.isChecked());
  assert.ok(!await field('b','[data-perm=canWriteFinance]').isChecked());
  assert.ok(await operator.isChecked());

  await name.fill(' 虚构甲改 ');
  await field('c','summary').click();
  assert.ok(await customer('own').isDisabled() && await customer('own').isChecked());
  await customer('new').check();
  await customer('new').uncheck();
  await count(1);
  await customer('new').check();
  await field('c','[data-perm=canWriteRegister]').uncheck();
  await staff.check();
  await field('b','[data-perm=canWriteFinance]').uncheck();
  await count(3);
  assert.match(await confirmClick(refresh, false), /3 人.*授权.*名单/);
  await confirmClick($('#devBody button'), true);
  await $('#devBody button').waitFor({state:'detached'});
  await count(3);
  assert.deepEqual([reads, listReads], [1, 1]);

  // 即使手工名单校验暂未通过，也必须尊重名单表单的草稿标记。
  await manual.fill('共享甲\n=1');
  assert.ok(await form.locator('button[type=submit]').isDisabled());
  const started = page.waitForRequest(base+'api/accounts');
  await save.click();
  await started;
  await notice('正在保存');
  for (const control of [name, save, undo, refresh]) assert.ok(await control.isDisabled());
  await save.dispatchEvent('click');
  firstSave.resolve();
  await notice('成员版本冲突');
  await count(3);
  assert.equal(await name.inputValue(), ' 虚构甲改 ');
  assert.ok(await customer('new').isChecked());
  assert.deepEqual(writes, [{admin:'accounts', type:'application/json', body:{accounts:[
    {id:'a', version:'a1', displayName:'虚构甲改'},
    {id:'b', version:'b1', roles:['staff'], status:'active', permissions:{canWriteFinance:false,canManageTemplates:true,canWriteArchive:true,canWriteRegister:true}},
    {id:'c', version:'c1', permissions:{canWriteRegister:false}, customerIds:['old','new']}
  ]}}]);
  await save.click();
  await notice(/^已保存 3 人的授权$/);
  await count(0);
  assert.deepEqual(writes[1], writes[0]);
  assert.deepEqual([reads, listReads, listWrites.length], [2, 1, 0]);
  assert.ok(await operator.isChecked());
  assert.equal(await manual.inputValue(), '共享甲\n=1');
  await manual.fill('共享甲、共享乙');
  await field('a','[data-field=status]').selectOption('disabled');
  await form.locator('button[type=submit]').click();
  await form.getByText('名单已保存').waitFor();
  assert.deepEqual(listWrites, [{admin:'member-options', body:{revision:1,operator:['c'],operatorNames:['共享甲','共享乙']}}]);
  await count(1);

  await page.setViewportSize({width:375,height:812});
  await field('c','summary').click();
  await customer('old').uncheck();
  await customer('new').uncheck();
  await count(2);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    document.querySelector('#accBody').scrollWidth <= document.querySelector('#accBody').clientWidth));
  await save.click();
  await notice(/^已保存 2 人的授权$/);
  await operator.waitFor();
  assert.deepEqual(writes[2].body, {accounts:[{id:'a',version:'a1x',status:'disabled'}, {id:'c',version:'c1x',customerIds:[]}]});
  assert.deepEqual([reads, listReads], [3, 2]);
  await name.fill('未保存姓名');
  await operator.uncheck();
  failRead = true;
  await confirmClick(refresh, true);
  await notice('模拟回读中断');
  assert.equal(await name.inputValue(), '未保存姓名');
  assert.ok(!await operator.isChecked());
  await count(1);
  assert.deepEqual([reads, listReads], [4, 2]);
  failRead = false;
  assert.match(await confirmClick(refresh, true), /授权.*名单/);
  await notice('列表已刷新');
  await operator.waitFor();
  assert.ok(await operator.isChecked());
  assert.equal(await name.inputValue(), '虚构甲改');
  assert.deepEqual([reads, listReads], [5, 3]);
  await count(0);

  failRead = true;
  await name.fill('回读测试');
  await save.click();
  await notice(/已保存 1 人.*模拟回读中断/);
  await count(0);
  failRead = false;
  await refresh.click();
  await notice('列表已刷新');
  assert.equal(await name.inputValue(), '回读测试');
  assert.equal(writes.length, 4);
  assert.deepEqual(errors, []);
  console.log('PASS 成员批量授权：字段差异、联动、撤销、冲突保留、重复提交、名单隔离、刷新确认、回读失败、窄屏');
} finally {
  await browser.close();
}
