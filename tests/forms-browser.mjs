import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
async function run(width){
  const server=demo({original:true,monthly:true,liveUI:true,financeExamples:false}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const page=await browser.newPage({viewport:{width,height:860},locale:'zh-CN',isMobile:width<700});
  const errors=[],$=s=>page.locator(s),read=async()=>await (await page.request.get(origin+'/staff/api/templates')).json();
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(5500);
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  async function select(key){
    if(await $('#tplSelect').isVisible())await $('#tplSelect').selectOption(key);
    else await $(`[data-template="${key}"]`).click();
  }
  async function shot(name){
    assert.ok(await $('.tpl-desk').evaluate(el=>el.scrollWidth<=el.clientWidth+1),name);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/form-${name}-${width}.png`,scale:'css'});
  }
  try{
    await page.goto(origin+'/staff/#templates');await $('.yz-confirmation').waitFor();
    const lib=await read();
    for(const key of ['confirmation','intake']){
      await select(key);await $(`.yz-${key}`).waitFor();
      const {file,editable,paper}=lib.forms[key];
      assert.deepEqual(await $('yz-sheet [data-paragraph]').allTextContents(),editable.map(i=>paper.lines[i]));
      assert.equal(await $('.yz-lines th').count(),key==='intake'?8:7);
      assert.equal(await $('.yz-lines th').first().evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
      if(key==='confirmation')assert.equal(await $('.yz-parties td').first().evaluate(el=>getComputedStyle(el).textAlign),'left');
      assert.ok((await $('.yz-lines tbody:first-of-type td').allTextContents()).every(x=>x===''));
      await shot(key);
      if(width<700){await $('#tplZoom').click();await $('yz-sheet[expanded]').waitFor();await $('#tplZoom').click();}
      const [download]=await Promise.all([page.waitForEvent('download'),$('#tplDownload').click()]);
      assert.equal(download.suggestedFilename(),file);
      assert.deepEqual(await readFile(await download.path()),await readFile(new URL('../yunzhun-staff-desk/forms/'+key+'.docx',import.meta.url)));
      const input=$('#tplUpload'),text=paper.lines[editable[0]]+' <版本二>';
      const other=key==='intake'?'confirmation':'intake';
      await input.setInputFiles(new URL('../yunzhun-staff-desk/forms/'+other+'.docx',import.meta.url).pathname);
      await $('#tplError').filter({hasText:'对应的空白'}).waitFor();
      await $('#tplEdit').click();await $('#tplEditor textarea').first().fill(text);
      assert.equal(await $('.yz-changed').textContent(),text);await shot('edit-'+key);
      assert.equal((await read()).forms[key].paper.version,1);
      await $('#tplCancel').click();assert.equal(await $('.yz-changed').count(),0);
      await $('#tplEdit').click();await $('#tplEditor textarea').first().fill(text);await $('#tplSave').click();
      await $('#tplMeta').filter({hasText:'使用中 · V2'}).waitFor();
      const [changed]=await Promise.all([page.waitForEvent('download'),$('#tplDownload').click()]);
      const buffer=await readFile(await changed.path());
      await $('#tplRestore').click();await $('#tplSave:enabled').waitFor();
      assert.equal(await $('.yz-changed').textContent(),paper.lines[editable[0]]);
      await $('#tplSave').click();await $('#tplMeta').filter({hasText:'使用中 · V3'}).waitFor();
      assert.equal((await read()).forms[key].original,true);
      await input.setInputFiles({name:file,mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buffer});
      await $('.yz-changed').waitFor();assert.equal(await $('.yz-changed').textContent(),text);
      assert.equal((await read()).forms[key].paper.version,3);await $('#tplSave').click();
      await $('#tplMeta').filter({hasText:'使用中 · V4'}).waitFor();
      assert.equal((await read()).forms[key].paper.lines[editable[0]],text);
    }
    await select('companySeal');await $('#tplImprint .yz-confirmation').waitFor();
    assert.equal(await $('#tplImprint .yz-lines td').first().textContent(),'');
    await select('invite');await $('#tplText').fill('通知 {客户}');assert.equal(await $('#tplPreview').textContent(),'通知 陈老师');
    await $('#tplSave').click();await $('#tplSave:disabled').waitFor();await $('#tplMeta').filter({hasText:'更新于'}).waitFor();
    assert.deepEqual(errors,[]);console.log('PASS',width,'两张原单、下载、错版拒绝、编辑取消、启用与恢复、上传回读、印章与通知');
  }finally{await page.close();server.closeAllConnections();server.close();}
}
try{for(const width of [1440,375,320])await run(width);}finally{await browser.close();}
