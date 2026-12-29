// Uses real offline OCR, not a mocked HTTP response. All details on the image are fictional.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const server=demo({accounts:true}).listen(0,'127.0.0.1');
await once(server,'listening');
try{
  const page=await browser.newPage({viewport:{width:1366,height:900},locale:'zh-CN'});
  const url=`http://127.0.0.1:${server.address().port}/staff/`;
  const images=await page.evaluate(()=>{
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    canvas.width=1800;canvas.height=900;ctx.fillStyle='white';ctx.fillRect(0,0,1800,900);
    const text=(s,x,y,size=34,color='#202428')=>{
      ctx.font=`${size}px "PingFang SC", "Noto Sans CJK SC", sans-serif`;ctx.fillStyle=color;ctx.fillText(s,x,y);
    };
    text('发票识别测试（无效样张）',440,102,52,'#963427');
    text('发票号码：26000000001234567890',1160,80);
    text('开票日期：2026年12月08日',1160,144);
    ctx.strokeStyle='#974b38';ctx.lineWidth=2;ctx.strokeRect(40,200,1720,604);
    for(const y of [401,680])ctx.strokeRect(40,y,1720,1);
    ctx.strokeRect(895,200,1,201);
    text('购买方信息',75,256,32,'#974b38');text('销售方信息',925,256,32,'#974b38');
    text('名称：远山技术有限公司',75,316);text('名称：云准医药科技（广州）有限公司',925,316);
    text('纳税人识别号：910000000012345678',75,379);
    text('纳税人识别号：910000000087654321',925,379);
    text('项目名称',75,464);text('金额',1150,464);text('税额',1450,464);
    text('36792.45',1150,550);text('2207.55',1450,550);
    text('合计',75,644);text('¥36792.45',1150,644);text('¥2207.55',1450,644);
    text('价税合计（大写）',75,757);text('叁万玖仟元整',480,757);text('（小写）¥39,000.00',1170,757,42);
    return [['*技术服务*技术服务费','*生物化学制品*LibraryB'],['*研发和技术服务*测试服','务费'],['*生物化学制品*LibraryB']].map(lines=>{
      ctx.fillStyle='white';ctx.fillRect(60,480,1000,125);
      lines.forEach((s,i)=>text(s,75,530+i*58));
      return canvas.toDataURL('image/jpeg',0.92);
    });
  });
  const endpoint=url+'api/settlement',ledger=async()=>await (await page.request.get(endpoint)).json();
  const before=await ledger();
  const $=s=>page.locator(s),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url+'#summary/flow');
  await $('[data-post="invoice"]').click();
  async function upload(image){
    const pending=page.waitForResponse(r=>r.url()===endpoint+'/invoice-read');
    await $('#invoiceFile').setInputFiles({name:'识别测试.jpg',mimeType:'image/jpeg',buffer:Buffer.from(image.split(',')[1],'base64')});
    const response=await pending;
    assert.equal(response.status(),200,await response.text());
    const {fields}=await response.json();
    await page.waitForFunction(()=>document.querySelector('#lgInvNo').value==='26000000001234567890');
    return fields;
  }
  const mixed=await upload(images[0]);
  assert.equal(mixed.taxCategory,'');assert.equal(await $('#taxCategory').inputValue(),'');
  assert.match(await $('#invoiceReadState').innerText(),/核对.*税则号类别/);
  const common=await upload(images[1]);
  assert.equal(common.taxCategory,'研发和技术服务');assert.equal(common.invoiceItem,'测试服务费');
  assert.equal(await $('#taxCategory').inputValue(),common.taxCategory);
  assert.equal(await $('#taxCategoryOther').isVisible(),false);
  const fields=await upload(images[2]);
  assert.deepEqual(fields,{title:'远山技术有限公司',issuer:'云准医药科技(广州)有限公司',titleTaxId:'910000000012345678',issuerTaxId:'910000000087654321',
    at:'2026-12-08',invNo:'26000000001234567890',invoiceItem:'LibraryB',taxCategory:'生物化学制品',amount:'39000.00'});
  assert.equal(await $('#bkCustomer').inputValue(),'');
  assert.equal(await $('#invoiceChecked').isChecked(),false);
  await $('#bkCustomer').selectOption('C02');assert.equal(await $('#newInvoiceContract,#invoiceContract').count(),0);
  assert.equal(await $('#taxCategory').inputValue(),'其他');
  assert.equal(await $('#taxCategoryOther').isVisible(),true);
  assert.equal(await $('#taxCategoryOther').inputValue(),fields.taxCategory);
  assert.equal(await $('#invoiceItem').count(),0);
  assert.deepEqual(await Promise.all(['issuer','invoiceTitle','lgAt','lgAmt','lgInvNo','issuerTaxId','titleTaxId'].map(id=>$('#'+id).inputValue())),
    [fields.issuer,fields.title,fields.at,fields.amount,fields.invNo,fields.issuerTaxId,fields.titleTaxId]);
  if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/invoice-real-reader.png`});
  assert.equal((await ledger()).revision,before.revision);
  await $('#invoiceChecked').check();
  const write=page.waitForResponse(r=>r.url()===endpoint+'/invoice');
  await $('#bkSave').click();const result=await write;
  assert.equal(result.status(),200,await result.text());
  const row=(await ledger()).entries.find(e=>e.invNo===fields.invNo);
  assert.equal(row.invoiceContractId,undefined);assert.equal((await ledger()).invoiceContracts.length,before.invoiceContracts.length);
  assert.deepEqual([row.customerId,row.issuerType,row.title,row.amount,row.taxCategory,row.invoiceItem,row.hasInvoiceImage],
    ['C02','self',fields.title,39000,fields.taxCategory,undefined,true]);
  const attachment=await page.request.get(endpoint+'/invoice-image/'+row.id);
  assert.equal(attachment.headers()['content-type'],'image/jpeg');
  assert.deepEqual(errors,[]);
  console.log('PASS 真实离线 OCR 9 字段 → 异类提示、常用项与其他原文 → 匹配非购方客户 → 确认入账 → 查阅原票');
}finally{server.closeAllConnections();server.close();await browser.close();}
