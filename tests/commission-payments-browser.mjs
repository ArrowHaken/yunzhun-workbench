import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo,monthlyFixtures} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function scenario(width,legacy){
  let store=monthlyFixtures();
  if(legacy){
    delete store.orders[0].actualStartedAt;
    store.customers[0].name='陈晓雯';
    store.orders[1].salesId='sales-demo-b';store.orders[1].data.salesname='销售乙';
    const original=store.payments.pop();
    for(let i=0;i<6;i++)store.payments.push({...original,id:`HK-12${21+i}`,at:`2026-12-${21+i}`,amount:i===5?11000:9000});
  }else store.payments[2].at='2027-01-02';
  const server=demo({monthly:true,persistence:{readStore:()=>store,writeStore:s=>{store=s;},serial:fn=>fn()}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}/staff/`;
  const page=await browser.newPage({viewport:{width,height:width<860?812:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  const el=s=>page.locator(s),errors=[],requests=[];
  const ledger=async()=>await (await page.request.get(base+'api/settlement/commissions')).json();
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.url().endsWith('/api/settlement/review'))requests.push(r.postDataJSON());});
  async function submit(){
    const refreshed=page.waitForResponse(r=>r.url().endsWith('/api/settlement/commissions'));
    await el('#cmSubmit').click();await refreshed;await el('.cm-lines, #view .empty:has-text("暂无符合条件的提成")').first().waitFor();
  }
  async function checkLayout(){
    const overflow=await page.evaluate(()=>Array.from(document.querySelectorAll('html,#view,.cm-bar,.cm-actions,.cm-dialog,.modal-b'))
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
    assert.deepEqual(overflow,[]);assert.deepEqual(errors,[]);
  }
  try{
    const {items,revision,operator,today}=await ledger();
    if(legacy){
      const ids=items.filter(r=>r.month==='2026-12' && r.status==='pending').map(r=>r.id);
      assert.equal(ids.length,8);
      const res=await page.request.post(base+'api/settlement/review',{data:{operation:'approve',month:'2026-12',ids,revision,requestId:'legacy-december'}});
      assert.equal(res.status(),200,await res.text());
      for(const h of store.financeJournal)delete h.reviewLines;
    }
    await page.goto(base+'#commissions');await el('.cm-lines').waitFor();await checkLayout();
    const [from,to]=await Promise.all(['#cmFrom','#cmTo'].map(s=>el(s).boundingBox()));
    assert.equal(from.y,to.y);assert.ok(from.x+from.width<to.x);
    assert.equal(await el('#cmFrom').inputValue(),'');assert.equal(await el('#cmTo').inputValue(),'');
    assert.doesNotMatch(await el('#view').innerText(),/sales-demo|实际开工日|计算口径与月结规则/);
    if(legacy){
      assert.equal(await el('.cm-lines tbody tr').count(),9);assert.equal(await el('[data-cm-pay]').count(),9);
      const missing=el('.cm-lines tr').filter({hasText:'陈晓雯'}).filter({hasText:'60,000.00'});
      assert.equal(await missing.count(),0);assert.ok(!items.some(r=>r.no==='PO-1209-01'));
      await el('#cmSeller').selectOption({label:'销售乙'});assert.equal(await el('[data-cm-pay]').count(),6);
      await el('#cmFrom').fill('2026-12-21');await el('#cmTo').fill('2026-12-21');assert.equal(await el('[data-cm-pay]').count(),1);
      await el('#cmAllPay').check();await el('#cmFrom').fill('2026-12-22');
      assert.match(await el('#view .book-error').innerText(),/开始日期/);assert.ok(await el('#cmExport').isDisabled());
      await el('#cmClear').click();await el('#cmFrom').fill('2026-12-01');await el('#cmTo').fill('2026-12-31');
      assert.equal(await el('[data-cm-pay]').count(),8);assert.equal(await el('[data-cm-pay]:checked').count(),0);
      await el('#cmAllPay').check();assert.match(await el('#cmTotal').innerText(),/已选 8 笔/);
      await el('#cmPay').click();assert.ok((await el('#moneyForm').innerText()).includes(operator));
      assert.doesNotMatch(await el('#moneyForm').innerText(),/其中已锁账/);
    }else{
      await el('#cmAll').check();assert.ok(await el('#cmAllPay').isDisabled());await el('#cmApprove').click();
      assert.match(await el('#moneyForm').innerText(),/2 个月份[\s\S]*20,000.00/);await submit();
      assert.equal(requests[0].ids.length,4);assert.equal(requests[0].month,undefined);
      assert.equal(store.advanceDeductions.length,2);assert.equal(await el('[data-cm-pay]').count(),5);
      for(const no of ['PO-1115-02','PO-1209-01'])await el('.cm-lines tr').filter({hasText:no}).locator('[data-cm-pay]').check();
      await el('#cmPay').click();assert.match(await el('#moneyForm').innerText(),/2 个月份/);
    }
    const before=structuredClone(store),count=legacy?8:2;
    assert.equal(await el('#cmPaidAt').inputValue(),today);await el('#cmReason').fill('回单 B-017');await checkLayout();await submit();
    const pay=requests.at(-1);assert.equal(pay.operation,'pay');assert.equal(pay.month,undefined);assert.equal(pay.ids.length,count);
    for(const key of ['commissionReviews','commissionLocks','advanceDeductions','payments','advances'])assert.deepEqual(store[key],before[key]);
    const after=await ledger(),paid=after.items.filter(r=>r.paidAt);
    assert.equal(paid.length,count);assert.ok(paid.every(r=>r.status==='confirmed' && r.paidAt===today && r.paidBy===operator));
    assert.ok(after.items.some(r=>r.month==='2026-11' && !r.paidAt && after.locks[r.month]));
    if(legacy){
      await el('#view .empty').filter({hasText:'暂无符合条件的提成'}).waitFor();
      assert.equal(await el('[data-cm-pay]').count(),0);assert.doesNotMatch(await el('#view').innerText(),/待入库|待核算/);
      assert.ok(paid.every(r=>r.month==='2026-12'));
    }else assert.deepEqual(new Set(paid.map(r=>r.month)),new Set(['2026-12','2027-01']));
    await page.reload();await el('.cm-lines').waitFor();assert.equal(await el('.cm-state.paid').count(),0);
    await el('[data-cm-state="paid"]').click();assert.equal(await el('.cm-state.paid').count(),count);
    assert.equal(await el('#cmPay,[data-cm-pay]').count(),0);await el('[data-cm-proof]').first().click();
    const proof=await el('#modal').innerText();for(const v of [today,operator,paid[0].payBatchId,'回单 B-017'])assert.ok(proof.includes(v));
    await checkLayout();await el('#mX').click();await el('#cmBasis').selectOption('paid');
    await el('#cmFrom').fill(today);await el('#cmTo').fill(today);await el('#cmQuery').fill('B-017');
    assert.equal(await el('.cm-state.paid').count(),count);await el('#cmHistory summary').click();
    assert.ok((await el('#cmHistory').innerText()).includes(`登记已发放 ${count} 笔`));
    const download=page.waitForEvent('download');await el('#cmExport').click();assert.equal(await (await download).failure(),null);
    await checkLayout();console.log(`${width}px ${legacy?'12 月 8 笔旧确认、未入库排除及已锁隔离':'跨月批量确认及逐笔选择'}：发放、归档、凭据及导出通过`);
  }finally{await page.close();server.closeAllConnections();server.close();}
}

try{for(const width of [1366,375])for(const legacy of [true,false])await scenario(width,legacy);}
finally{await browser.close();}
