// 独立回环实例。先走本机转单，再模拟宿主只给登记 ID、邀约状态滞后的回包。
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {demo} from './preview.mjs';
import {client} from './feedback-flow.mjs';

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const server=demo({original:true,liveUI:true,financeExamples:false}).listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port,api=client(origin);
try{
  const page=await browser.newPage({serviceWorkers:'block'}),$=s=>page.locator(s);
  page.setDefaultTimeout(5000);
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const {customer:c}=await api('/sales/api/ct/customer',{name:'同客转单核实',pending:true});
  const kit='普通服务',send=requestId=>api('/sales/api/invites',{customerId:c.id,requestId,serviceName:kit,unitPrice:'120'});
  const {inviteId}=await send('invite-01'),{inviteId:other}=await send('invite-02');
  assert.notEqual(inviteId,other);
  const sent=await api('/sales/api/invites');
  const refresh=async()=>{await $('#refreshOrders').click();await $('#refreshOrders:enabled').waitFor();};
  const pending=async()=>{await $('[data-scope=invites]').click();await refresh();};
  const remaining=async()=>{
    assert.equal(await $('#invCount').innerText(),'1');
    assert.equal(await $('.invite-row').count(),1);
    assert.equal(await $('[data-copy-invite]').getAttribute('data-copy-invite'),other);
    assert.deepEqual(await $('#orderStage option').allTextContents(),['全部进度','待客户填写 · 1']);
  };
  const reenter=async()=>{
    await page.reload();await $('.ord').first().waitFor();
    await $('#invCount').getByText('1',{exact:true}).waitFor();
    await $('[data-scope=invites]').click();await remaining();
  };
  await page.goto(origin+'/sales/');await $('.ord').first().waitFor();
  if(await $('#whoName').innerText()!=='许嘉宁'){await $('#who').click();await $('[data-n="许嘉宁"]').click();}
  await pending();assert.equal(await $('#invCount').innerText(),'2');
  const before=Number(await $('#allCount').innerText());
  const {token}=await api('/customer/api/lookup',{code:c.code,inviteId}),auth={'x-view-token':token};
  const registered=[];
  for(const delegated of [false,true]){
    const fields={kit,send:'2026-12-30',count:1,names:['同名样本'],requestId:'intake-'+delegated};
    const {id,no}=delegated?await api('/sales/api/intake',{...fields,customerId:c.id,unitPrice:'120'}):
      await api('/customer/api/intake',{...fields,inviteId},auth);
    const drafts=(await api('/sales/api/orders')).intakes;
    const draft=drafts.find(i=>i.id===id);
    assert.equal(draft.inviteId,delegated?undefined:inviteId);registered.push(draft);
    await refresh();assert.equal(await $('#invCount').innerText(),'2');
    await $('#orderStage').selectOption('待客户确认');await $('#orderQuery').fill(no);
    assert.equal(await $('.invite-row').count(),1);
    const confirm=()=>api('/customer/api/intake/confirm',{id},auth);
    const result=await confirm();assert.deepEqual(await confirm(),result);
    if(delegated){
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
      await $('#invCount').getByText('1',{exact:true}).waitFor();
    }
    await refresh();assert.equal(await $('#orderStage').inputValue(),'');
    assert.equal(await $('#orderMatches').innerText(),'找到 0 条待转单');
    await $('#resetOrders').click();await remaining();
    assert.deepEqual((await api('/sales/api/invites')).invites.map(x=>x.id),[other]);
    const rows=(await api('/sales/api/orders')).orders.filter(o=>o.intakeId===id);
    assert.deepEqual(rows.map(o=>[o.id,o.inviteId]),[[result.orderId,delegated?undefined:inviteId]]);
    assert.equal((await api('/staff/api/orders')).orders.filter(o=>o.id===result.orderId).length,1);
    assert.equal((await api('/lab/api/state')).state.ORDERS.filter(o=>o.sourceOrderId===result.orderId).length,1);
    await $('[data-scope=all]').click();await $('#orderQuery').fill(c.name+' '+result.orderNo);
    assert.equal(await $('#allCount').innerText(),String(before+(delegated?2:1)));
    assert.deepEqual(await $('.ord').evaluateAll(rows=>rows.map(r=>r.id)),['ord-'+result.orderId]);
    assert.equal(await $('#ord-'+result.orderId+' .ord-status b').innerText(),'待收样');
    await reenter();
    console.log('PASS',delegated?'代填':'发链接','重复确认、手动刷新、重进、筛选、计数及同客户另一邀请');
  }
  const second={'x-demo-seller':'2'};
  assert.ok(!(await api('/sales/api/orders',null,second)).orders.some(o=>o.customerId===c.id));
  assert.ok(!(await api('/sales/api/invites',null,second)).invites.some(i=>i.customerId===c.id));

  const legacy=await api('/sales/api/orders');
  const linked=legacy.orders.find(o=>o.inviteId===inviteId);
  assert.equal(linked.data.intakeId,registered[0].id);
  delete linked.inviteId;delete linked.intakeId;
  legacy.intakes.push(...registered);
  await page.route(origin+'/sales/api/invites',r=>r.fulfill({json:sent}));
  await page.route(origin+'/sales/api/orders',r=>r.fulfill({json:legacy}));
  await refresh();await remaining();
  await reenter();
  console.log('PASS 模拟宿主仅保留订单到登记、登记到邀约的关联，旧链接不再占用待转单');
}finally{
  server.closeAllConnections();server.close();await browser.close();
}
