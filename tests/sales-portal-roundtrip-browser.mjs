import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {demo} from './preview.mjs';

// Independent customer and seller browsers, sharing only this in-memory instance.
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
async function check(width,secondName){
  let store;
  const server=demo({original:true,monthly:true,liveUI:true,financeExamples:false,
    checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`;
  const seller=await browser.newPage({viewport:{width:1366,height:900},serviceWorkers:'block'});
  const customer=await browser.newPage({viewport:{width,height:850},isMobile:width<700,serviceWorkers:'block'});
  const errors=[];
  try{
    for(const page of [seller,customer]){
      page.setDefaultTimeout(7000);
      page.on('pageerror',err=>errors.push(err.message));
      await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    }
    await seller.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.lastCopy=text;}}}));
    await seller.goto(origin+'/sales/');
    const sales=s=>seller.locator(s),form=s=>customer.locator(s);
    await sales('#ordList .ord').first().waitFor();
    const before=Number(await sales('#allCount').innerText());
    await sales('[data-sect=new]').click();
    await sales('#list .item').first().click();
    async function invite(){
      await sales('#btnCopy:enabled').click();
      await sales('#btnOpen').waitFor();
      await sales('#btnCopy:enabled').waitFor();
      const result=new URL(await seller.evaluate(()=>window.lastCopy.split('\n').at(-1)));
      assert.equal(result.origin,origin);
      assert.ok(result.searchParams.get('invite'));
      return result;
    }
    // Keep the original invitation with no service. Only the newer link is consumed.
    const older=await invite();
    await sales('#whoName').click();
    await sales('#signatureName').fill('联调销售');
    await sales('#signatureSave').click();
    await sales('#signatureDialog').waitFor({state:'hidden'});
    await sales('#btnNextInvite').click();
    await sales('#kit').selectOption('分析服务');
    const current=await invite();
    assert.equal(current.searchParams.get('sales'),'联调销售');
    assert.notEqual(older.searchParams.get('sales'),'联调销售');
    const used=current.searchParams.get('invite');
    assert.notEqual(older.searchParams.get('invite'),used);
    await sales('[data-sect=orders]').click();
    await sales('[data-scope=invites]').click();
    await sales('#invCount').filter({hasText:/^2$/}).waitFor();
    await customer.goto(current.href);
    for(const key of ['type','species'])await form(`[data-k=${key}] button`).first().click();
    await form('#fCount').fill('4');
    await form('[data-name-in="3"]').waitFor();
    if(secondName)await form('[data-name-in="1"]').fill(secondName);
    await form('#bAct').click();
    await form('#cfOk').waitFor();
    const intake=store.intakes.find(row=>row.inviteId===used);
    assert.equal(intake.count,4);
    assert.deepEqual(intake.names,['',secondName,'','']);
    const rows=form('.yz-intake .yz-lines tbody tr');
    assert.equal(await rows.count(),4);
    if(secondName)assert.equal(await rows.nth(1).locator('td').nth(2).innerText(),secondName);
    if(process.env.SHOTS)await form('.yz-intake').screenshot({path:`${process.env.SHOTS}/roundtrip-${width}.png`});
    await form('#cfOk').click();
    await form('.done-no b').waitFor();
    const number=await form('.done-no b').innerText();
    assert.equal(store.orders.filter(o=>o.inviteId===used && o.no===number).length,1);
    await sales('#refreshOrders').click();
    await sales('#refreshOrders:enabled').waitFor();
    await sales('#invCount').filter({hasText:/^1$/}).waitFor();
    assert.equal(await sales('.invite-row').count(),1);
    await sales('.invite-row [data-copy-invite]').click();
    assert.equal(await seller.evaluate(()=>window.lastCopy),older.href);
    await seller.reload();
    await sales('#allCount').filter({hasText:new RegExp(`^${before+1}$`)}).waitFor();
    await sales('[data-scope=all]').click();
    assert.equal(await sales('.ord-no').filter({hasText:number}).count(),1);
    await sales('[data-scope=invites]').click();
    await sales('#invCount').filter({hasText:/^1$/}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS',width,secondName?'仅第2行有名称':'名称全空','四行确认单、二选一转单、重进计数与剩余链接');
  }finally{
    await seller.close();await customer.close();server.closeAllConnections();server.close();
  }
}

try{await check(1366,'示例-B');await check(375,'');}finally{await browser.close();}
