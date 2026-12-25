import {once} from 'node:events';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const b64=s=>Buffer.from(s).toString('base64');
const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const eml=(id,ref,title)=>Buffer.from([
  'From: sender@example.invalid','Message-ID: <'+id+'@example.invalid>',
  'Subject: =?utf-8?B?'+b64(title)+'?=','Date: Thu, 24 Dec 2026 09:22:00 +0800',
  'MIME-Version: 1.0','Content-Type: multipart/mixed; boundary="qa"','','--qa',
  'Content-Type: text/plain; charset="utf-8"','Content-Transfer-Encoding: base64','',
  b64('外送公司：南岛\n报告号：'+id+'\n文库编号：'+ref+'\n签收数（件）：0\n票号：0101'),
  '--qa','Content-Type: image/png','Content-Disposition: attachment; filename="'+ref+'_receipt.png"',
  'Content-Transfer-Encoding: base64','',pixel,'--qa--',''
].join('\r\n'));

const dir=mkdtempSync(join(tmpdir(),'yz-mail-ui-')),mailDir=join(dir,'inbox'),archiveDir=join(dir,'archive');
mkdirSync(mailDir,{mode:0o700});
const start=async()=>{
  const app=demo({original:true,liveUI:true,mailDir,archiveDir}).listen(0,'127.0.0.1');await once(app,'listening');return app;
};
const stop=app=>{app.closeAllConnections();app.close();};
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
let app=await start();
const root=()=>'http://127.0.0.1:'+app.address().port;
const data=async path=>{const r=await fetch(root()+path);assert.equal(r.status,200);return r.json();};
const mail='/mail-archive/api/library-archive?mail=1';
try{
  const page=await browser.newPage({viewport:{width:1366,height:850}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400)errors.push([r.status(),r.url()]);});
  page.setDefaultTimeout(6000);
  await page.goto(root()+'/console/#/mail-archive');
  const frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.frameLocator('.qc-mail iframe').locator(s);
  await frame.locator('#yzQc [data-pending]').click();
  await $('[data-status=all]').click();
  const tab=id=>page.locator('#tab-'+id).click();
  const upload=buffer=>$('#upload').setInputFiles({name:'raw.eml',mimeType:'message/rfc822',buffer});
  const rows=$('#rows tr'),first=eml('MAIL-001','CFX260007','回执 <b>甲</b>');
  await $('#empty').filter({hasText:'暂无回件'}).waitFor();
  writeFileSync(join(mailDir,'one.eml'),first);
  await rows.filter({hasText:'MAIL-001'}).waitFor({timeout:16000});
  assert.equal(await $('#rows b').count(),0);
  await upload(first);await $('#notice').filter({hasText:'重复邮件'}).waitFor();assert.equal(await rows.count(),1);
  await upload(eml('MAIL-002','EXT001','需要核对的回执'));await $('#pending').filter({hasText:'1'}).waitFor();
  await $('#query').fill('0101 receipt.png CFX260007');await $('#total').filter({hasText:'共 1 份'}).waitFor();
  await rows.first().click();await $('#detail img').evaluate(el=>el.decode());
  assert.deepEqual(await $('.values dd').allTextContents(),['0件','0101']);
  const download=page.waitForEvent('download');await $('.raw').click();
  assert.deepEqual(readFileSync(await (await download).path()),first);
  await $('.goto').click();await frame.locator('#orderQuery').waitFor();
  await frame.locator('.ocord-row [data-related=library-archive]').first().click();
  await frame.locator('dialog article').filter({hasText:'MAIL-001'}).waitFor();
  await tab('gridsheet');assert.equal(await $('#query').inputValue(),'0101 receipt.png CFX260007');
  await $('#close').click();await $('#clear').click();await $('[data-status=pending]').click();
  await rows.filter({hasText:'MAIL-002'}).click();
  await $('.mapping input').fill('CFX260008');await $('.mapping button').click();
  await $('#detail .goto').waitFor();assert.match(await $('#detail').innerText(),/原编号：EXT001/);
  const views=await Promise.all(['lab','register','gridsheet'].map(area=>data('/'+area+'/api/library-archive?orderNo=PO-20261216-02')));
  assert.deepEqual(views[0],views[1]);assert.deepEqual(views[0],views[2]);
  assert.deepEqual(views[0].rows.map(r=>r.reportCount),[1,1]);assert.equal(views[0].reports[0].files[0].ref,'CFX260008');
  await $('#close').click();await $('[data-status=all]').click();await $('#total').filter({hasText:'共 2 份'}).waitFor();
  for(const width of [1366,1024,810,375,320]){
    await page.setViewportSize({width,height:810});
    assert.ok(await page.locator('#tabs').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    assert.ok(await $('main').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await rows.first().click();await $('#detail img').evaluate(el=>el.decode());
    assert.ok(await $('#panel').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await $('#close').click();
  }
  await $('#from').fill('2026-12-25');await $('#empty').filter({hasText:'没有符合条件'}).waitFor();
  await $('#clear').click();await $('#vendor').selectOption('南岛');
  await $('#source').selectOption('manual');await $('#empty').filter({hasText:'没有符合条件'}).waitFor();
  assert.deepEqual(errors,[]);await page.close();
  stop(app);app=await start();
  const reread=await data(mail);assert.deepEqual(reread.counts,{all:2,pending:0,linked:2});
  const {record}=await data(mail+'&id='+reread.items.find(r=>r.externalNo==='MAIL-001').id);
  assert.deepEqual(Buffer.from(await (await fetch(root()+mail+'&file='+record.raw.id)).arrayBuffer()),first);
  console.log('PASS 自动入档、页面自动更新、重复导入、搜索筛选、图片、原件、待核关联、跨页定位、三端同源、重启回读、五种宽度');
}finally{stop(app);await browser.close();rmSync(dir,{recursive:true,force:true});}
