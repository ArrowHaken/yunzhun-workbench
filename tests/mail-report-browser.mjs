import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const refs=Array.from({length:36},(_,i)=>'EXT-'+String(i+1).padStart(2,'0'));
const file=(id,ref,name,type)=>({id,ref,name,type,size:pixel.length});
const pdf={id:'pdf',source:'pdf',subject:'回件 <b>甲</b>',vendor:'虚构甲',externalNo:'QA-101',reportDate:'2026-01-15',receivedAt:'',
  pending:true,refs,links:[],warning:'待匹配编号',
  fields:[...refs.flatMap((ref,i)=>[{ref,name:'票号',value:i===0?'01010':i===30?'0101':'票-'+i,unit:''},
    {ref,name:'数量',value:'0',unit:'件'}]),{ref:refs[30],name:'数量',value:'02',unit:'箱'},
    {ref:refs[30],name:'原文 <i>',value:'<b>保留</b> & '+'X'.repeat(100),unit:''},
    {ref:'',name:'整单备注',value:'共用',unit:''}],
  files:[file('report','','报告.pdf','application/pdf'),file('image-1',refs[0],'同名.png','image/png'),file('image-31',refs[30],'同名.png','image/png'),
    file('table-31',refs[30],'回执.csv','text/csv'),file('shared','','整单.csv','text/csv')]};
const links=refs.slice(0,2).map((inputRef,i)=>({inputRef,ref:'CFX26000'+(7+i),orderNo:'PO-20261216-02',runName:'登记'+(i+1)}));
const html={id:'html',source:'html',vendor:'虚构乙',externalNo:'QA-102',reportDate:'2026-01-16',receivedAt:'2026-01-18',
  pending:false,refs:refs.slice(0,2),links,fields:pdf.fields.slice(0,4),files:[file('html-2',refs[1],'网页图.png','image/png')]};
const mail={...pdf,id:'mail',source:'mail',externalNo:'QA-103',subject:'附件回执',receivedAt:'2026-01-19',
  raw:file('mail-source','','原始邮件.eml','message/rfc822'),files:[file('mail-pdf','','附件.pdf','application/pdf')]};
const records=[pdf,html,mail],posts=[],errors=[];
let permissions={canImport:true,canExtractPdf:true};
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const archiveDir=mkdtempSync(join(tmpdir(),'yz-mail-report-'));
const app=demo({original:true,liveUI:true,archiveDir}).listen(0,'127.0.0.1');await once(app,'listening');
try{
  const page=await browser.newPage({viewport:{width:1366,height:820},locale:'zh-CN'});
  page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
  // Only the archive responses are synthetic. The console and iframe use the actual UI.
  await page.route('**/mail-archive/api/library-archive*',async route=>{
    const req=route.request(),p=new URL(req.url()).searchParams;
    const send=data=>route.fulfill({json:{ok:true,revision:1,labRevision:1,...permissions,...data}});
    if(req.method()==='POST'){
      const body=req.postDataJSON();posts.push(body);
      if(body.name==='失败.pdf')return send({ok:false,error:'报告不可读'});
      return send({pending:true,duplicate:body.action==='import'});
    }
    if(p.has('file'))return route.fulfill({contentType:'image/png',body:pixel});
    if(p.has('version'))return send({});
    if(p.has('id'))return send({record:records.find(r=>r.id===p.get('id')),options:links});
    const items=records.filter(r=>!p.get('source') || r.source===p.get('source')).map(r=>({...r,fieldCount:r.fields.length,fileCount:r.files.length}));
    return send({items,total:items.length,counts:{all:3,linked:1,pending:2},vendors:['虚构甲','虚构乙'],page:1,pages:1});
  });
  await page.goto('http://127.0.0.1:'+app.address().port+'/console/#/mail-archive');
  const frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.frameLocator('.qc-mail iframe').locator(s);
  await frame.locator('#yzQc [data-pending]').click();
  await $('[data-status=all]').click();
  const upload=$('#upload'),notice=text=>$('#notice').filter({hasText:text}).waitFor();
  const open=async id=>{await $(`#rows [data-id="${id}"] .subject`).click();await $('#refSelect').waitFor();};
  const fits=async selector=>assert.ok(await $(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1),selector);
  await $('#importLabel').filter({hasText:'PDF'}).waitFor();
  assert.match(await upload.getAttribute('accept'),/\.pdf/);
  const report={name:'回执.PDF',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n%%EOF')};
  const message={name:'回执.eml',mimeType:'message/rfc822',buffer:Buffer.from('Subject: QA\r\n\r\n')};
  await upload.setInputFiles([report,message,{...report,name:'失败.pdf'}]);
  await notice('报告不可读');assert.match(await $('#notice').innerText(),/已导入 1 份.*1 份未关联订单.*1 份重复文件/);
  assert.deepEqual(posts[0],{action:'importPdf',name:report.name,data:'data:application/pdf;base64,'+report.buffer.toString('base64')});
  assert.deepEqual(posts[1],{action:'import',eml:message.buffer.toString('base64')});
  const oversized=(ext,limit)=>upload.evaluate((el,{ext,limit})=>{
    const items=new DataTransfer();items.items.add(new File([new Uint8Array(limit*1024*1024+1)],'大文件.'+ext));
    el.files=items.files;el.dispatchEvent(new Event('change'));
  },{ext,limit});
  await oversized('pdf',16);await notice('16 MiB');await oversized('eml',24);await notice('24 MiB');assert.equal(posts.length,3);
  await $('#source').selectOption('pdf');await $('#total').filter({hasText:'共 1 份'}).waitFor();
  assert.match(await $('#rows').innerText(),/报告导入/);
  await $('#rows .show-grid').click();await $('#reportGrid').waitFor();assert.equal(await $('#gridRows tr').count(),36);
  await $('#gridClose').click();await $('#close').click();
  await $('#query').fill('虚构甲 0101');await $('#query').press('Enter');
  for(const width of [1366,1051,810,375,320]){
    await page.setViewportSize({width,height:750});await fits('main');await open('pdf');await fits('#panel');
    assert.match(await $('.intro').innerText(),/报告日期 2026-01-15/);assert.doesNotMatch(await $('#detail').innerText(),/收件日期/);
    assert.equal(await $('#refSelect').inputValue(),refs[30]);
    assert.equal(await $('.current-row .values dd').first().evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight),true);
    assert.deepEqual((await $('.current-row .values dd').allTextContents()).slice(0,2),['0101','0件']);
    assert.equal(await $('#detail b, #detail i').count(),0);assert.equal(await $('.mapping input:visible').count(),0);
    assert.match(await $('.current-row img').getAttribute('src'),/image-31$/);await $('.current-row img').evaluate(el=>el.decode());
    assert.equal(await $('.current-row a[download]').getAttribute('download'),'回执.csv');
    assert.equal(await $('#detail a[download="整单.csv"]').count(),1);assert.match(await $('#detail').innerText(),/共用/);
    assert.ok(await $('#detail a[download="报告.pdf"]').evaluate(el=>el.getBoundingClientRect().top>document.querySelector('.mapping').closest('details').getBoundingClientRect().bottom));
    await $('#nextRef').click();assert.equal(await $('.current-row img').count(),0);assert.equal(await $('#refSelect').inputValue(),refs[31]);
    await $('#prevRef').click();await $('#refSelect').selectOption(refs[0]);assert.match(await $('.current-row img').getAttribute('src'),/image-1$/);
    await $('#refSearch').fill('无匹配');assert.equal(await $('.current-row img').count(),0);assert.ok(await $('#nextRef').isDisabled());
    await $('#refSearch').fill('ext-31 0101');assert.equal(await $('#refSelect option').count(),1);assert.match(await $('.current-row').innerText(),/<b>保留<\/b>/);
    await $('#openGrid').click();await fits('#reportGrid');assert.equal(await $('#gridRows tr').count(),36);
    assert.deepEqual(await $('#gridHead th').allTextContents(),['原编号','附图','票号','数量件','数量箱','原文 <i>']);
    assert.equal(await $('#gridRows b, #gridHead i').count(),0);
    assert.deepEqual((await $('#gridRows tr:first-child td').allTextContents()).slice(2),['01010','0','','']);
    await $('#gridSearch').fill('EXT-31 0101');assert.equal(await $('#gridRows tr:visible').count(),1);
    assert.deepEqual((await $('#gridRows tr:visible td').allTextContents()).slice(2,5),['0101','0','02']);
    assert.match(await $('#gridRows tr:visible img').getAttribute('src'),/image-31$/);
    await $('#gridScroll').evaluate(el=>el.scrollLeft=el.scrollWidth);
    assert.ok(await $('#gridRows tr:visible td:first-child').evaluate(el=>Math.abs(el.getBoundingClientRect().left-document.querySelector('#gridScroll').getBoundingClientRect().left)<2));
    await $('#gridSearch').fill('不存在');await $('#gridEmpty').waitFor();await $('#gridSearch').fill('ext-02');
    await $('#gridRows tr:visible button').click();assert.equal(await $('#refSelect').inputValue(),refs[1]);
    await $('#openGrid').click();await page.keyboard.press('Escape');await $('#reportGrid').waitFor({state:'hidden'});await $('#panel').waitFor();
    await $('#close').click();
  }
  await page.setViewportSize({width:1366,height:820});await open('pdf');
  await $('details summary').filter({hasText:'关联文库'}).click();assert.equal(await $('.mapping input').count(),36);
  await $('.mapping input').first().fill('CFX260007');await $('#nextRef').click();assert.equal(await $('.mapping input').first().inputValue(),'CFX260007');
  page.once('dialog',dialog=>dialog.accept());await $('#close').click();
  await $('#query').fill('CFX260008');await $('#source').selectOption('html');await open('html');
  assert.match(await $('.intro').innerText(),/网页报告/);assert.match(await $('#detail').innerText(),/收件日期/);
  assert.equal(await $('#refSelect').inputValue(),refs[1]);assert.match(await $('.current-row').innerText(),/原编号：EXT-02/);
  await $('#refSearch').fill('CFX260007');assert.equal(await $('.current-row img').count(),0);
  await $('#refSearch').fill('EXT-02');assert.equal(await $('.goto').innerText(),links[1].orderNo);
  await $('.goto').click();await frame.locator('#orderQuery').waitFor();assert.equal(await frame.locator('#orderQuery').inputValue(),links[1].orderNo);
  await page.locator('#tab-gridsheet').click();assert.equal(await $('#refSearch').inputValue(),'EXT-02');await $('#close').click();
  await $('#query').fill('EXT-35');await $('#source').selectOption('mail');await open('mail');
  assert.equal(await $('#refSelect').inputValue(),refs[34]);assert.equal(await $('.raw').innerText(),'下载原始邮件');
  assert.equal(await $('#detail a[download="附件.pdf"]').count(),1);await $('#close').click();
  permissions={canImport:true};await $('#refresh').click();await $('#importLabel').filter({hasText:'导入邮件'}).waitFor();
  assert.doesNotMatch(await upload.getAttribute('accept'),/pdf/);await upload.setInputFiles(report);await notice('请选择 EML');
  await oversized('eml',12);await notice('12 MiB');assert.equal(posts.length,3);
  permissions={canImport:false,canExtractPdf:true};await $('#refresh').click();await $('#import').waitFor({state:'hidden'});
  assert.doesNotMatch(await upload.getAttribute('accept'),/pdf/);assert.deepEqual(errors,[]);
  console.log('PASS 邮件报告模拟接口：混合导入、大小及权限、来源与日期、36 行定位切换、字段与附件归属、关联保护、OA 跳转、五种宽度');
  if(process.env.YZ_MAIL_PYTHON){
    await page.unrouteAll();await page.goto('http://127.0.0.1:'+app.address().port+'/console/#/gridsheet/qc');
    await page.reload();await frame.locator('#yzQc [data-pending]').click();await $('[data-status=all]').click();
    await $('#importLabel').filter({hasText:'PDF'}).waitFor();
    const print=await browser.newPage();
    await print.setContent(`<style>table{border-collapse:collapse}td{border:1px solid black;padding:12px}</style>
      <table><tr><td>LibraryID</td><td>Ticket</td><td>Count(pcs)</td></tr>
      <tr><td>CFX260007</td><td>T-01</td><td>2</td></tr><tr><td>CFX260008</td><td>0009</td><td>0</td></tr></table>`);
    const buffer=await print.pdf();await print.close();
    await upload.setInputFiles({...report,buffer});await notice('已导入 1 份');
    await $('#query').fill('0009');await $('#query').press('Enter');await $('#rows .subject').click();
    await $('#refSelect').waitFor();assert.equal(await $('#refSelect').inputValue(),'CFX260008');
    assert.deepEqual((await $('.current-row .values dd').allTextContents()).slice(0,3),['CFX260008','0009','0pcs']);
    assert.equal(await $('.goto').innerText(),links[1].orderNo);
    const download=page.waitForEvent('download');await $('#detail a[download="回执.PDF"]').click();
    assert.deepEqual(readFileSync(await (await download).path()),buffer);assert.deepEqual(errors,[]);
    await $('#openGrid').click();
    assert.deepEqual(await $('#gridHead th').allTextContents(),['LibraryID','Ticket','Countpcs','原表页码']);
    assert.deepEqual(await $('#gridRows tr:last-child td').allTextContents(),['CFX260008','0009','0','1']);
    await $('#gridClose').click();await $('#close').click();
    await upload.setInputFiles({...report,name:'副本.pdf',buffer});await notice('跳过 1 份重复文件');
    const eml=Buffer.from(['From: qa@example.invalid','Subject: New report','Date: Fri, 25 Dec 2026 08:00:00 +0800',
      'MIME-Version: 1.0','Content-Type: multipart/mixed; boundary=report','', '--report','Content-Type: application/pdf',
      'Content-Disposition: attachment; filename=archive.pdf','Content-Transfer-Encoding: base64','',
      buffer.toString('base64').match(/.{1,76}/g).join('\r\n'),'--report--',''].join('\r\n'));
    await upload.setInputFiles({...message,buffer:eml});await notice('已导入 1 封');
    await $('#source').selectOption('mail');await $('#rows .subject').filter({hasText:'New report'}).click();
    await $('#refSelect').waitFor();assert.equal(await $('#refSelect').inputValue(),'CFX260008');
    assert.match(await $('.intro').innerText(),/收件日期 2026-12-25/);
    assert.deepEqual((await $('.current-row .values dd').allTextContents()).slice(0,3),['CFX260008','0009','0pcs']);
    const raw=page.waitForEvent('download');await $('.raw').click();assert.deepEqual(readFileSync(await (await raw).path()),eml);
    const views=await Promise.all(['lab','register','gridsheet'].map(async area=>{
      const response=await fetch(`http://127.0.0.1:${app.address().port}/${area}/api/library-archive?orderNo=${links[0].orderNo}`);
      assert.equal(response.status,200);return response.json();
    }));
    assert.deepEqual(views[0],views[1]);assert.deepEqual(views[0],views[2]);
    const [letter,original]=views[0].reports;
    assert.deepEqual([letter.source,original.source],['mail','pdf']);assert.deepEqual(letter.fields,original.fields);
    assert.equal(letter.raw,undefined);assert.equal(letter.sender,undefined);assert.deepEqual(errors,[]);
    console.log('PASS 隔离实例实际 PDF 导入、两行提取、原值与单位、按字段定位、OA 关联、原件逐字节核对');
    console.log('PASS 明细表、改名重复检测、EML 内 PDF 自动填表、原始邮件回读与三端一致');
  }
}finally{await browser.close();app.closeAllConnections();app.close();rmSync(archiveDir,{recursive:true,force:true});}
