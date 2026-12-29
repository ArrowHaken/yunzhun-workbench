import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
const require=createRequire(import.meta.url),{chromium}=require('playwright'),Excel=require('exceljs');
const browser=await chromium.launch({channel:'chrome'});
async function test(width){
  const app=demo({monthly:true,original:true}).listen(0,'127.0.0.1');await once(app,'listening');
  const origin='http://127.0.0.1:'+app.address().port;
  const page=await browser.newPage({viewport:{width,height:749},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  const issues=[];page.on('pageerror',e=>issues.push(e.message));page.setDefaultTimeout(6500);
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const $=s=>page.locator(s),shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/bench-'+name+'-'+width+'.png'});};
  const api=async (path,body)=>{const r=await fetch(origin+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});assert.equal(r.status,200,path);return r.json();};
  try{
    await page.goto(origin+'/staff/#summary');await $('#bookQ').focus();
    const cdp=await page.context().newCDPSession(page);
    await $('#bookQ').evaluate(el=>window.originalQuery=el);
    await cdp.send('Input.imeSetComposition',{text:'lingjiang',selectionStart:9,selectionEnd:9});
    assert.equal(await $('.account-list [data-client]').count(),12);
    await cdp.send('Input.insertText',{text:'岭江'});
    assert.ok(await $('#bookQ').evaluate(el=>el===window.originalQuery && document.activeElement===el));
    assert.equal(await $('.account-list [data-client]').count(),2);await $('#bookClear').click();
    await $('#bookStatus').selectOption('unpaid');assert.equal(await $('.account-list [data-client]').count(),4);
    await $('#nav [data-view=project]').click();await $('#pjQ').waitFor();await shot('projects');
    if(await $('#pjFilter').isVisible())await $('#pjFilter').click();
    await $('#pjSales').click();await $('[data-pick=sales] input[value="许嘉宁"]').check();await $('[data-pick=sales] [data-apply]').click();
    await $('#pjCo').click();const menu=$('[data-pick=company]');await menu.locator('[type=search]').fill('医学院');
    await menu.locator('input[value="云溪医学院"]').check();await menu.locator('[type=search]').clear();
    await menu.locator('input[value="江湾大学医学院"]').check();await menu.locator('[data-apply]').click();
    await $('#pjInv').selectOption('unpaid');assert.equal(await $('.project-cash tbody tr').count(),2);
    await $('#pjPay').selectOption('partial');assert.equal(await $('.project-cash tbody tr').count(),1);
    assert.match(await $('.project-cash tbody').innerText(),/吴静/);assert.match(await $('.summary .s').last().innerText(),/4,000/);
    const result=page.waitForResponse(r=>r.url().endsWith('projects.xlsx'));await $('#bXlsx').click();
    const xlsx=await result;assert.equal(xlsx.status(),200);const book=new Excel.Workbook();await book.xlsx.load(await xlsx.body());
    assert.equal(book.worksheets.length,1);assert.equal(book.worksheets[0].rowCount,2);await shot('filtered');
    await $('#pjReset').click();assert.equal(await $('.project-cash tbody tr').count(),13);
    console.log('PASS',width,'中文组词、项目多选、票款组合、合计和导出');
    await page.goto(origin+'/lab/');await $('[data-open="lab-PO-1220-01"] .oc-open').click();await $('.top-prog [data-si="2"]').click();
    assert.deepEqual(await $('.sbox-h').evaluateAll(els=>els.map(h=>h.firstChild.textContent)),['整批共用','按样本填写']);
    const pg=$('.pg.on');const top=await pg.evaluate(el=>el.scrollTop=Math.min(640,el.scrollHeight-el.clientHeight-15));
    assert.ok(top>100);await shot('rail');
    const rail=$('.sample-rail');const bounds=await rail.boundingBox();assert.ok(bounds.y>=0 && bounds.y<300);
    await rail.locator('[data-tab-sid]').last().click();assert.ok(Math.abs(await pg.evaluate(el=>el.scrollTop)-top)<3);
    assert.ok(await pg.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await $('#railBack').click();await $('[data-open="lab-PO-1228-01"] .oc-open').click();await $('.top-prog [data-si="4"]').click();
    await $('[data-tab-sid="entry-TEST-04"]').click();assert.deepEqual(await $('[data-sh-fixed]').allTextContents(),['SPRI','SPRI']);
    assert.ok(await $('datalist[id^=idx-choices] option').count()>0);await shot('index');
    const field=$('[data-sh-key="idxp"]');const post=page.waitForResponse(r=>r.url().endsWith('/lab/api/state') && r.request().method()==='POST');
    await field.fill('IP-MAY');assert.ok((await post).ok());
    await page.goto(origin+'/gridsheet/d/demo');await $('#yzSyncBtn:enabled').waitFor();
    await page.waitForFunction(()=>window.YZ?.read && window.YZ.currentRevision?.() && /^已保存/.test(document.querySelector('#saveText').textContent.trim()));
    const row=await page.evaluate(()=>Array.from({length:100},(_,i)=>i).find(i=>window.YZ.read(i,0)==='HX260004'));
    assert.equal(typeof row,'number');assert.equal(await page.evaluate(r=>window.YZ.read(r,7),row),'SPRI');
    const put=page.waitForResponse(r=>r.request().method()==='PUT' && new URL(r.url()).pathname.endsWith('/workbook'));
    await page.evaluate(r=>window.YZ.write(r,8,'PC-AB'),row);assert.ok((await put).ok());
    await page.waitForFunction(()=>/^已保存/.test(document.querySelector('#saveText').textContent.trim()));
    const synced=page.waitForResponse(r=>r.url().endsWith('/api/sync') && r.request().method()==='POST');
    await $('#yzSyncBtn').click();const d=await (await synced).json();assert.ok(d.ok,JSON.stringify(d));
    assert.ok(d.stats.pulled && d.stats.pushed,JSON.stringify(d));
    await page.waitForFunction(r=>window.YZ.read(r,22)==='IP-MAY',row);
    assert.equal((await api('/lab/api/state')).state.LD['ref-TEST-04'].lib.purlot,'PC-AB');
    await shot('synced');assert.deepEqual(issues,[]);console.log('PASS',width,'左侧切换、滚动位置、固定值、编号候选及双向手动同步');
  }catch(e){await shot('failed');console.error(width,page.url(),issues,await $('#yzSyncHint,#saveText,#toast').allTextContents());throw e;}
  finally{await page.close();app.closeAllConnections();app.close();}
}
try{for(const w of (process.env.WIDTHS || '1303,375,820').split(','))await test(Number(w));}finally{await browser.close();}
