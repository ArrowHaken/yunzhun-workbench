// Exercise the original OA toolbar in a fresh in-memory instance for each viewport.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function check(width){
  const server=demo({original:true,monthly:true}).listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,mobile=width<=480;
  const page=await browser.newPage({viewport:{width,height:780},locale:'zh-CN',timezoneId:'Asia/Shanghai',
    isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.locator(s);
  const open=no=>$(`[data-open="lab-PO-${no}"] .oc-open`).click();
  const back=async()=>{await $('#railBack').click();await $('#orderQuery').waitFor();await noBatch();};
  const stage=i=>$(`.top-prog [data-si="${i}"]`).click();
  const button=$('#rail [data-batch-sk]'),pg=$('#pager .pg.on'),sheet=$('#sheet.batch.on');
  const noBatch=async()=>assert.equal(await $('[data-batch-sk]').count(),0);
  const note=$('.pg.on input[data-k=dnote]'),sid='entry-TEST-23';
  const batchNote=$(`#bcTables input[data-bk=dnote][data-bl="s:${sid}"]`);
  async function toolbar(sk){
    assert.equal(await $('[data-batch-sk]').count(),1);
    assert.equal(await button.getAttribute('data-batch-sk'),sk);
    assert.equal(await button.innerText(),'表格批量填');
    await button.locator('svg use[href$="#Table2"]').waitFor();
    assert.ok(await button.evaluate(el=>{
      const rail=el.parentElement,box=el.getBoundingClientRect(),order=rail.querySelector('.rail-order').getBoundingClientRect();
      const back=rail.querySelector('#railBack').getBoundingClientRect(),exp=rail.querySelector('#railExport').getBoundingClientRect();
      return rail.scrollWidth<=rail.clientWidth+1 && el.scrollWidth<=el.clientWidth+1 && box.top>=0 &&
        back.right<=order.left && order.right<=box.left && box.right<=exp.left && exp.right<=innerWidth &&
        Math.abs(box.top-exp.top)<2 && box.bottom<=document.getElementById('pager').getBoundingClientRect().top &&
        el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }),`顶栏越界或被挡：${width} ${sk}`);
  }
  async function launch(){
    const name=await $('.top-prog .on b').innerText();
    if(mobile)await button.tap();else await button.click();
    await sheet.waitFor();
    assert.equal(await sheet.locator('h3').first().innerText(),name+' · 表格批量填');
    assert.equal(await $('#bcShared .bc-share-h').innerText(),'整单共用');
    assert.ok(await $('#shIn').evaluate(el=>el.scrollTop<=1),'打开时应看到整单共用');
  }
  try{
    await page.goto(origin+'/console/#/lab-oa');await open('1222-01');await noBatch();
    await stage(1);await toolbar('recv');await launch();
    assert.equal(await $('#bcTables [data-bk=recvimg]').count(),2);
    await $('#bcDone').click();const previous=await button.elementHandle();
    await stage(2);await toolbar('dissoc');await previous.evaluate(el=>el.click());
    assert.equal(await sheet.count(),0,'旧阶段的入口不能再打开批填');
    await $(`[data-tab-sid="${sid}"]`).click();
    const top=await button.boundingBox();
    const offset=await pg.evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop;});
    assert.ok(offset>0);await toolbar('dissoc');assert.deepEqual(await button.boundingBox(),top);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/batch-rail-${width}.png`,animations:'disabled'});
    await launch();await $('#bcDone').click();
    assert.equal(await pg.evaluate(el=>el.scrollTop),offset);
    // No explicit blur: change and blur both trigger progress updates during this same click.
    await note.fill('虚构备注甲');await launch();assert.equal(await batchNote.inputValue(),'虚构备注甲');
    await batchNote.fill('虚构备注乙');await $('#bcDone').click();
    assert.equal(await note.inputValue(),'虚构备注乙');assert.equal(await $('.sample-rail .stb.on').getAttribute('data-tab-sid'),sid);
    await $('[data-savestage]').click();await $('#toast.on').filter({hasText:'草稿已保存'}).waitFor();
    const {state}=await (await fetch(origin+'/lab/api/state')).json();
    assert.equal(state.D[sid].dissoc.dnote,'虚构备注乙');assert.ok(!state.D['entry-TEST-22'].dissoc.dnote);
    assert.ok(!state.SAMPLES.find(s=>s.id===sid).st.dissoc.state);
    await stage(3);await toolbar('load');await launch();assert.equal(await $('#bcTables [data-bk=dnote]').count(),0);
    await $('#bcDone').click();await stage(2);assert.equal(await note.inputValue(),'虚构备注乙');
    await back();await open('1228-01');
    for(const i of [1,2,3,4,5,6]){await stage(i);await noBatch();}
    await stage(2);await $('[data-reopen]').click();await toolbar('dissoc');await launch();
    assert.equal(await $('#bcTables input[data-bk=dnote]').count(),1,'重开一行时其他行仍然只读');
    await $('#bcDone').click();await $('.sample-rail [data-tab-sid]').last().click();await noBatch();
    await back();await open('1209-01');
    for(const i of [1,2,3]){await stage(i);await noBatch();}
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'批填固定顶栏、三阶段与整单共用、输入后首次点击、双向备注、保存回读、重开与只读、单样本隐藏');
  }finally{await page.close();server.closeAllConnections();server.close();}
}
try{for(const width of [1366,768,375,320])await check(width);}finally{await browser.close();}
