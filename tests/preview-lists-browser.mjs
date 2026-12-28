import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {reviewAccount} from './review-login.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
async function run(width,account){
  const server=demo({original:true,monthly:true,liveUI:true,reviewAccount:account}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const page=await browser.newPage({viewport:{width,height:880},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  const errors=[],writes=[];
  const $=selector=>page.locator(selector);
  page.setDefaultTimeout(6500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(req.method()!=='GET')writes.push(url.pathname);
    if(url.pathname!=='/sales/api/orders')return route.continue();
    const response=await route.fetch(),json=await response.json();
    const [old,empty,current,other]=json.orders;
    old.additions={list:[{date:'2026-12-20',names:['旧版条目'],text:'补单备注<旧>',note:'补录原因'}],total:1};
    empty.additions={list:[],latest:null,total:0,totalBumps:0};
    current.additions=[{kind:'analysis',orderNo:'NEW-DETAIL',names:['新版条目'],refs:['ROW-42'],remark:'测试追加'}];
    other.additions={list:null};
    return route.fulfill({response,json});
  });
  try{
    await page.goto(origin+'/sales/');
    await $('#ordList .ord').first().waitFor();
    const n=await $('#ordList .ord').count();
    assert.ok(n>=4);
    for(const [query,detail] of [['旧版条目','补单备注<旧>'],['ROW-42','NEW-DETAIL']]){
      await $('#orderQuery').fill(query);
      assert.equal(await $('#ordList .ord').count(),1);
      await $('#ordList .ord .ord-no').first().click();
      assert.ok((await $('#orderDetail[open] .addition').innerText()).includes(detail));
      await page.keyboard.press('Escape');
      await $('#orderQuery').fill('');
      assert.equal(await $('#ordList .ord').count(),n);
    }
    await page.goto(origin+'/lab/');
    await $('#railReviewPreview .rnav-n').filter({hasText:/^[1-9]/}).waitFor();
    const pending=Number(await $('#railReviewPreview .rnav-n').innerText());
    await $('#railReviewPreview').click();
    assert.equal(await $('[data-rv-sid]').count(),pending);
    await $('[data-rv-sid]').first().click();
    await $('[data-rv-pick]').first().waitFor();
    assert.equal(await $('[data-grade-set],[data-grade-review],[data-review-order]').count(),0);
    assert.deepEqual(writes,[]);
    if(account){
      await $('[data-review-account]').click();
      await $('.rv-login [name=username]').fill(account.name);
      await $('.rv-login [name=password]').fill(account.password);
      await $('.rv-login [type=submit]').click();
      await $('#railReview.on').waitFor();
      await $('[data-rv-sid]').first().click();
      await $('[data-grade-review]').waitFor();
      await $('[data-review-account]').click();
      await $('#railReviewPreview').waitFor();
      assert.equal(await $('[data-grade-review],[data-grade-set]').count(),0);
    }else{
      assert.equal(await $('[data-review-account]').count(),0);
      assert.match(await $('.rv-head').innerText(),/审核登录未启用/);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'新旧订单和详情、只读待审、'+(account?'登录与退出':'未配置审核账号'));
  }finally{
    await page.close();server.closeAllConnections();server.close();
  }
}
try{await run(1440,reviewAccount);await run(390);}finally{await browser.close();}
