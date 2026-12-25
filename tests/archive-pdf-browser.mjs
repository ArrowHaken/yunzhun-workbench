// Synthetic API replies exercise the shared browser module without an inbox or a PDF service.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';

const {chromium}=createRequire(import.meta.url)('playwright');
const script=readFileSync(new URL('../yunzhun-light-oa/library-archive.js',import.meta.url));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const orderNo='QA-ORDER',a='QA-0001',b='QA-0002',other='QA-0002-R2',locked='QA-0003';
const rows=[a,b,locked].map(ref=>({ref,orderNo,locked:ref===locked,vendor:'原公司',sent:1,total:4,remaining:3,
  batches:[{at:'2026-10-01',amount:1,vendor:'原公司'}]}));
const field=(ref,value,name='回执号',unit='')=>({ref,name,value,unit});
const image=ref=>({ref,name:`${ref || '整份'}.png`,data:'data:image/png;base64,'+png.toString('base64')});
const pdf=(tag,name='回单.pdf')=>({name,mimeType:'application/pdf',buffer:Buffer.from(`%PDF-1.4\n${tag}\n%%EOF`)});
const mixed={vendor:'识别公司',externalNo:'AUTO-01',reportDate:'2026-10-02',refs:[a,other,locked],
  fields:[field('','0000','页码'),field(a,'0','份数','份'),field(other,'0008'),field(locked,'不可自动关联')],
  files:[image(a),image(other),image(locked),image('')],warning:'请核对 <b>原件</b>'};
const single=ref=>({vendor:'识别公司',externalNo:ref,refs:[ref],fields:[field(ref,'来自'+ref)],files:[image(ref)]});
const fixtures={mixed,first:single(a),second:single(b),slow:single(a),foreign:single(other),
  unnumbered:{refs:[],fields:[field('','0007')],files:[image('')]}};
const pending=Promise.withResolvers(),saved=[],requests=[];
let canExtractPdf=true,reports=[];
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const send=(type,body)=>{res.setHeader('content-type',type);res.end(body);};
  const reply=object=>send('application/json',JSON.stringify({ok:true,...object}));
  if(url.pathname.endsWith('/library-archive.js'))return send('text/javascript',script);
  if(url.searchParams.has('file'))return send('image/png',png);
  if(req.method==='POST'){
    let body='';req.setEncoding('utf8');for await(const chunk of req)body+=chunk;
    const data=JSON.parse(body);
    if(data.action==='extractPdf'){
      requests.push(data);
      const tag=Buffer.from(data.data.split(',')[1],'base64').toString().split('\n')[1];
      if(tag==='slow')await pending.promise;
      if(!fixtures[tag]){res.statusCode=422;return reply({ok:false,error:'此原件不可读取'});}
      return reply({extracted:fixtures[tag]});
    }
    saved.push(data);
    reports=[{...data,files:data.files.map(({name,ref},id)=>({name,ref,id:String(id)}))}];
    return reply({revision:saved.length});
  }
  if(url.pathname.endsWith('/library-archive'))return reply(url.searchParams.has('orderNo')?
    {canWrite:true,canExtractPdf,rows,reports,revision:saved.length}:{rows,canExtractPdf:true});
  send('text/html; charset=utf-8',`<!doctype html><meta name="viewport" content="width=device-width"><script type="module">
    import {openArchive} from './api/library-archive.js';
    const ref=location.search.slice(1);openArchive(ref?{ref}:{orderNo:'QA-ORDER'});
  </script>`);
});
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const page=await browser.newPage({viewport:{width:1366,height:850},locale:'zh-CN'}),errors=[];
  page.setDefaultTimeout(4500);page.on('pageerror',e=>errors.push(e.message));
  const $=s=>page.locator(s),upload=f=>$('[data-library-file]').setInputFiles(f);
  const start=async(area='lab',ref='')=>{
    await page.goto(`${base}/${area}/?${ref}`);await $('[data-new]').click();
  };
  const checked=()=>$('[name=refs]:checked').evaluateAll(inputs=>inputs.map(i=>i.value));
  const done=()=>$('button[type=submit]:enabled').waitFor();
  const save=()=>$('button[type=submit]').click();
  const fit=async()=>assert.deepEqual(await $('dialog[open],.la-scroll,.la-fields,article').evaluateAll(
    els=>els.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[]);
  const remove=()=>page.getByRole('button',{name:'移除 回单.pdf',exact:true}).click();
  const large=async (n,name='大附件.csv')=>$('[data-library-file]').evaluate((input,[bytes,name])=>{
    const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(bytes)],name));
    input.files=dt.files;input.dispatchEvent(new Event('change'));
  },[n,name]);

  // An index response may advertise extraction; only the order detail grants it.
  canExtractPdf=undefined;await start('register',a);
  await large(8*1024*1024+1);assert.match(await $('[role=status]').innerText(),/8 MiB/);
  await upload(pdf('first'));assert.equal(requests.length,0);assert.equal(await $('[name=fileRef]').inputValue(),a);
  await save();await $('article').waitFor();assert.equal(saved[0].files.length,1);assert.deepEqual(saved[0].fields,[]);
  assert.equal(saved[0].reportDate,undefined);
  canExtractPdf=true;await start();await large(24*1024*1024+1);assert.match(await $('[role=status]').innerText(),/24 MiB/);
  await large(16*1024*1024+1,'超限.PDF');assert.match(await $('[role=status]').innerText(),/16 MiB/);assert.equal(requests.length,0);
  await large(8*1024*1024+1);assert.equal(await $('.la-file').count(),1);await $('.la-file button').click();
  await $('[name=receivedAt]').fill('2026-10-05');await $('[name=vendor]').fill('手填公司');await $('[name=externalNo]').fill('手填编号');
  await upload(pdf('mixed'));await done();
  assert.deepEqual(requests[0],{action:'extractPdf',name:'回单.pdf',data:'data:application/pdf;base64,'+pdf('mixed').buffer.toString('base64')});
  assert.deepEqual(await checked(),[a]);assert.equal(await $('.la-pdf b').count(),0);
  assert.match(await $('.la-pdf').innerText(),/请核对 <b>原件/);
  const maps=$('[name=pdfTarget]');assert.equal(await maps.count(),2);
  assert.equal(await maps.locator(`option[value="${locked}"]`).count(),0);
  await save();assert.equal(saved.length,1);
  await maps.nth(0).selectOption(a);await maps.nth(1).selectOption('-');
  await save();assert.match(await $('[role=status]').innerText(),/同一个文库/);assert.equal(saved.length,1);
  await maps.nth(0).selectOption(b);assert.deepEqual(await checked(),[a,b]);
  await $('[name=fieldValue]').evaluateAll(els=>els.find(i=>i.value==='0008').value='0009');
  await page.setViewportSize({width:375,height:810});await fit();await save();
  await $('article').filter({hasText:'手填编号'}).waitFor();await fit();
  const report=saved.at(-1);
  assert.deepEqual([report.vendor,report.externalNo,report.receivedAt],['手填公司','手填编号','2026-10-05']);
  assert.deepEqual(report.fields,[field('','0000','页码'),field(a,'0','份数','份'),field(b,'0009')]);
  assert.equal(report.reportDate,'2026-10-02');
  assert.deepEqual(report.files.map(f=>[f.name,f.ref]),[['回单.pdf',''],[a+'.png',a],[other+'.png',b],['整份.png','']]);
  assert.equal(report.files[0].data,requests[0].data);assert.equal(report.files[2].data,image(other).data);
  assert.match(await $('article dd').allTextContents().then(v=>v.join(' ')),/0份/);
  assert.equal(await $('article a[download]').last().innerText(),'回单.pdf');
  await $('article img').first().click();await $('.la-viewer img').click();await $('.la-viewer img.la-full').waitFor();
  await page.keyboard.press('Escape');await $('.la-viewer').waitFor({state:'detached'});
  await $('[data-filter]').selectOption(a);assert.ok(!(await $('article').innerText()).includes('0009'));
  await $('.la-summary summary').click();assert.match(await $('.la-summary').innerText(),/1 G/);

  reports=[{...reports[0],receivedAt:'',fields:Array.from({length:15},(_,i)=>field(a,String(i)))}];
  await page.goto(base+'/register/?'+a);
  await $('article .la-group summary').click();assert.ok(await $('article dl').isHidden());
  assert.match(await $('article').innerText(),/报告日期 2026-10-02/);assert.doesNotMatch(await $('article').innerText(),/收到日期/);
  await start('gridsheet',a);await $('[name=reportDate]').fill('2026-09-01');await upload(pdf('foreign'));await done();
  assert.deepEqual(await checked(),[]);assert.match(await $('.la-pdf').innerText(),/逐行选择本单文库编号/);
  await maps.selectOption(b);assert.deepEqual(await checked(),[b]);await remove();assert.deepEqual(await checked(),[a]);
  await upload(pdf('unnumbered'));await done();assert.deepEqual(await checked(),[]);
  assert.equal(await $('[name=fieldRef]').inputValue(),'');await remove();
  await upload(pdf('mixed'));await done();assert.equal(await $('[name=reportDate]').inputValue(),'2026-09-01');
  await upload(pdf('first'));await done();assert.equal(await $('[name=externalNo]').inputValue(),a);
  await upload(pdf('second'));await done();assert.deepEqual(await checked(),[b]);
  assert.equal(await $('[name=fieldValue]').inputValue(),'来自'+b);assert.equal(await $('.la-file').count(),2);
  await remove();assert.equal(await $('[name=externalNo]').inputValue(),'');assert.equal(await $('[name=vendor]').inputValue(),'原公司');
  await $('[name=fieldName]').fill('手填');await $('[name=fieldValue]').fill('001');
  const slow=page.waitForRequest(req=>req.method()==='POST');await upload(pdf('slow'));await slow;
  assert.ok(await $('button[type=submit]').isDisabled());await remove();await done();
  await upload(pdf('second'));await done();
  const reply=page.waitForResponse(r=>r.request().method()==='POST');pending.resolve();await reply;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.deepEqual(await $('[name=fieldValue]').evaluateAll(els=>els.map(e=>e.value)),['001','来自'+b]);
  await upload(pdf('broken'));await done();assert.match(await $('.la-pdf').innerText(),/提取失败/);
  assert.equal(await $('[name=fieldValue]').inputValue(),'001');assert.equal(await $('.la-file').count(),1);
  await remove();assert.equal(await $('.la-file').count(),0);assert.equal(await $('.la-pdf').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS PDF 提取、手填保护、精确归属、跨编号核对、原件与图片、大小限制、重传与移除、旧接口、桌面和手机');
}finally{
  pending.resolve();server.closeAllConnections();server.close();await browser.close();
}
