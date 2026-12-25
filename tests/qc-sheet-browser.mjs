import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const archiveDir=mkdtempSync(join(tmpdir(),'yz-qc-sheet-'));
const app=demo({original:true,liveUI:true,archiveDir}).listen(0,'127.0.0.1');await once(app,'listening');
const base='http://127.0.0.1:'+app.address().port,archive='/gridsheet/api/library-archive';
const no='PO-20261216-02',a='CFX260007',b='CFX260008';
const b64=s=>Buffer.from(s).toString('base64');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const api=async(path,body)=>{
  const res=await fetch(base+path,body && {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const data=await res.json();assert.equal(res.status,200,data.error || path);return data;
};
const books=()=>Promise.all(['demo','projects','payments'].map(id=>api(`/gridsheet/api/documents/${id}/workbook`)));
try{
  const before=await books();
  const report={orderNo:no,refs:[a,b],vendor:'虚构甲',externalNo:'QA-101',revision:0,reportDate:'2026-10-07',receivedAt:'2026-10-09',
    fields:[{ref:a,name:'数量',value:'0',unit:'件'},{ref:b,name:'回执',value:'0008',unit:''},
      {ref:'',name:'整份',value:'<i>保留原文</i>',unit:''}],note:'核对备注',
    files:[{ref:a,name:'配图.png',data:'data:image/png;base64,'+png},
      {ref:'',name:'回执.pdf',data:'data:application/pdf;base64,'+b64('%PDF-1.4\n%%EOF')}]};
  const one=await api(archive,report);
  await api(archive,{...report,refs:[a],vendor:'虚构乙',revision:one.revision,externalNo:'QA-102',
    fields:Array.from({length:15},(_,i)=>({ref:a,name:'字段'+i,value:'V'+i,unit:''})),files:[]});
  const eml=b64(['Message-ID: <qc-sheet@qa.invalid>','From: qa@example.invalid','Subject: QA-103','Date: Thu, 24 Dec 2026 14:00:00 +0800',
    'Content-Type: text/plain; charset=utf-8','Content-Transfer-Encoding: base64','',b64('文库编号：EXT-0001\n外送公司：虚构丙\n报告号：QA-103\n回执：0003')].join('\r\n'));
  assert.equal((await api('/mail-archive/api/library-archive?mail=1',{action:'import',eml})).pending,true);
  const page=await browser.newPage({viewport:{width:1366,height:840},locale:'zh-CN',serviceWorkers:'block'}),errors=[];
  page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base || (url.pathname.startsWith('/gridsheet/api/documents') && req.method()!=='GET')){
      errors.push(req.method()+' '+url.pathname);return route.abort();
    }
    return route.continue();
  });
  const $=s=>page.locator(s),q=s=>$('#yzQc '+s),rows=q('tbody tr'),search=q('.qc-tools input');
  const choice=q('.qc-tools select'),detail=q('.qc-detail'),pending=q('[data-pending]');
  const row=(id,ref)=>q(`tr[data-id="${id}"][data-ref="${ref}"]`);
  const fit=async()=>assert.deepEqual(await $('#yzQc, #yzQc header, #yzQc .qc-tools, #yzQc dialog[open], #yzQc .qc-body').evaluateAll(
    els=>els.filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[]);
  await page.goto(base+'/gridsheet/');await $('#yzQcEntry button').waitFor();
  assert.equal(await $('.doc-list .doc-row').count(),4);assert.equal(await $('#yzQcEntry .doc-action').count(),0);
  await $('#yzQcEntry .doc-open').click();await row(one.id,a).waitFor();
  assert.equal(new URL(page.url()).hash,'#qc');assert.equal(await q('th').first().innerText(),'文库编号');
  assert.equal(await rows.count(),3);assert.equal(await q(`tr[data-ref="${a}"]`).count(),2);
  assert.match(await row(one.id,a).innerText(),/0 件/);assert.doesNotMatch(await row(one.id,a).innerText(),/0008/);
  assert.equal(await row(one.id,b).locator('img').count(),0);assert.equal(await pending.innerText(),'待关联 1');
  for(const [key,word,count] of [['ref',a,2],['vendor','虚构甲',2],['externalNo','qa-102',1],['orderNo',no,3],['','v14',1]]){
    await choice.selectOption(key);await search.fill(word);assert.equal(await rows.count(),count);
  }
  await rows.first().locator('button').click();assert.match(await detail.innerText(),/V14/);await detail.locator('button').click();
  await q('[data-reset]').click();await row(one.id,a).locator('button').click();
  await detail.locator('img').evaluate(e=>e.decode());assert.equal(await detail.locator('i').count(),0);
  assert.match(await detail.innerText(),/<i>保留原文<\/i>/);assert.match(await detail.innerText(),/核对备注/);
  const link=detail.locator('a[download]');assert.equal(await link.innerText(),'回执.pdf');
  assert.equal(await (await fetch(await link.getAttribute('href'))).text(),'%PDF-1.4\n%%EOF');
  for(const width of [1366,768,375,320]){await page.setViewportSize({width,height:780});await fit();}
  await detail.locator('button').click();await q('.qc-scroll').evaluate(el=>el.scrollLeft=el.scrollWidth);
  assert.ok(await q('td').first().evaluate(el=>Math.abs(el.getBoundingClientRect().left-el.closest('.qc-scroll').getBoundingClientRect().left)<2));
  await search.fill(a);await pending.click();
  const mail=page.frameLocator('#yzQc iframe'),m=s=>mail.locator(s);
  await m('[data-status=pending][aria-pressed=true]').waitFor();await m('#rows .subject').filter({hasText:'QA-103'}).click();
  await m('.mapping input').fill(a);page.once('dialog',d=>d.dismiss());await q('.qc-mail header button').click();
  assert.equal(await m('.mapping input').inputValue(),a);
  await m('.mapping button').click();await m('#detail .goto').waitFor();await q('.qc-mail header button').click();
  await pending.filter({hasText:'待关联 0'}).waitFor();assert.equal(await search.inputValue(),a);
  assert.equal(await rows.count(),3);assert.match(await rows.first().innerText(),/0003/);
  await q('[data-new]').click();await q('.qc-orders input').fill(no);await q('.qc-choices button').filter({hasText:no}).first().click();
  const panel=$('dialog.yz-library-archive');await panel.locator('[data-new]').click();
  await panel.locator(`[name=refs][value="${a}"]`).check();await panel.locator('[name=vendor]').fill('虚构丁');
  await panel.locator('[name=externalNo]').fill('QA-104');await page.evaluate(()=>history.back());await page.waitForURL('**/#qc');
  assert.equal(await panel.locator('[name=externalNo]').inputValue(),'QA-104');
  await panel.locator('button[type=submit]').click();await panel.locator('article').filter({hasText:'QA-104'}).waitFor();
  await panel.locator('[data-close]').click();await rows.filter({hasText:'QA-104'}).waitFor();
  assert.equal(await rows.count(),4);await q('[data-back]').click();await $('#yzQcEntry').waitFor();
  assert.deepEqual(await books(),before);
  await $('.doc-open').filter({hasText:'项目表'}).click();await $('#cellsLayer .cell').first().waitFor();
  await $('#cellsLayer .cell[data-row="1"][data-col="1"]').click();await page.keyboard.press('F2');await $('#cellEditor').fill('尚未提交');
  await page.evaluate(()=>location.hash='qc');await $('#toast').filter({hasText:'完成当前编辑'}).waitFor();
  assert.equal(await $('#cellEditor').inputValue(),'尚未提交');assert.ok(await $('#yzQc').isHidden());await page.keyboard.press('Escape');
  await page.goto(base+'/gridsheet/#qc');await rows.filter({hasText:'QA-104'}).waitFor();assert.equal(await rows.count(),5);
  await page.route('**/api/library-archive?sheet=qc',r=>r.fulfill({json:{ok:true,rows:[]}}),{times:1});
  await q('[data-refresh]').click();await q('.qc-empty').filter({hasText:'暂不可用'}).waitFor();
  await q('[data-refresh]').click();await rows.first().waitFor();assert.equal(await rows.count(),5);
  assert.deepEqual(errors,[]);await page.close();
  console.log('PASS 第四张库检表、同号历次回件、多编号与共用附件、筛选和详情、待关联回填、新增刷新、编辑保护、旧接口重试、四种宽度');
}finally{await browser.close();app.closeAllConnections();app.close();rmSync(archiveDir,{recursive:true,force:true});}
