import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo,staffFixtures} from './preview.mjs';

const require=createRequire(import.meta.url),{chromium}=require('playwright'),sharp=require('sharp');
const issuer='云准医药科技（广州）有限公司',buyer='虚构代付研究院',partner='虚构开票服务公司';
const partnerTax='910000000000000021',unitTax='910000000000000022',personal='虚构个人甲';
const fields={issuer,title:buyer,at:'2026-12-09',amount:'1800.05',invNo:'00123456',invoiceItem:'技术服务',taxCategory:'生物化学制品',
  issuerTaxId:'910000000087654321',titleTaxId:'910000000012345678'};
const sample=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="1500"><rect width="100%" height="100%" fill="white"/>'+
  '<path d="M120 400H2880V1300H120ZM120 750H2880M1500 400V750" fill="none" stroke="#933" stroke-width="8"/>'+
  '<text x="1000" y="250" font-size="98" fill="#933">TEST INVOICE</text><text x="160" y="600" font-size="60">No: 00123456</text></svg>');
const camera={name:'camera.jpg',mimeType:'image/jpeg',buffer:await sharp(sample).withMetadata({orientation:6}).jpeg().toBuffer()};
const upload={name:'sample.png',mimeType:'image/png',buffer:await sharp(sample).png().toBuffer()};

async function verify(browser,width){
  let store=staffFixtures(),queue=Promise.resolve();
  store.customers[0].taxNo='910000000000000018';store.customers[1].taxNo='910000000000000019';
  store.customers.push({id:'C08',name:personal,company:personal,companyId:'U08',taxNo:'910000000000000099'});
  store.companies=[{id:'U01',name:store.customers[0].company,tax:unitTax,code:'910000000000000017'},
    {id:'U08',kind:'personal',name:personal,bill:'废弃的个人抬头',tax:'910000000000000098'},
    {id:'U09',name:'已清空税号单位',taxCleared:true,code:'910000000000000016'}];
  store.financePartners=[{id:'P1',name:partner,taxNo:partnerTax},{id:'P2',name:'另一家代开公司'},
    {id:'P3',name:'示例合作方甲有限公司',taxNo:'910000000000000023'}];
  store.payments.find(e=>e.id==='HK-1208').partnerId='P3';
  const server=demo({accounts:true,persistence:{readStore:()=>store,writeStore:s=>{store=s;},serial:fn=>queue=queue.then(fn,fn)}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`,base=origin+'/staff/',endpoint=base+'api/settlement/';
  const page=await browser.newPage({viewport:{width,height:width<600?812:900},isMobile:width<600,hasTouch:width<600,locale:'zh-CN',reducedMotion:'reduce'});
  const $=s=>page.locator(s),row=text=>$('.account-flow tbody tr').filter({hasText:text}),errors=[],posts=[],reads=[];
  page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST' && !r.url().endsWith('/invoice-read'))posts.push(r.postDataJSON());});
  const replies=[];
  // Only OCR is stubbed. The local ledger validates, writes and serves actual JPEG bytes.
  await page.route('**/*',async r=>{
    const req=r.request();
    if(new URL(req.url()).origin!==origin)return r.abort();
    if(req.url()!==endpoint+'invoice-read')return r.continue();
    const result=await replies.shift();
    await r.fulfill(result?{json:{ok:true,fields:result}}:{status:503,json:{ok:false,error:'无法识别'}});
  });
  const open=async()=>{await $('#top [data-post="invoice"]').click();await $('#moneyForm').waitFor();};
  const idle=()=>$('#bkSave:enabled').waitFor();
  async function scan(button,file,result,wait=true){
    replies.push(result);
    const sent=page.waitForRequest(r=>r.url()===endpoint+'invoice-read');
    if(file){
      const chooser=page.waitForEvent('filechooser');await $(button).click();await (await chooser).setFiles(file);
    }else await $(button).click();
    const body=(await sent).postDataJSON();reads.push(body);if(wait)await idle();
    assert.deepEqual(Object.keys(body),['image']);
    assert.match(body.image,/^data:image\/jpeg;base64,/);
    const bytes=Buffer.from(body.image.split(',')[1],'base64');assert.ok(bytes.length<=3000000);
    const meta=await sharp(bytes).metadata();assert.equal(meta.format,'jpeg');assert.ok(Math.max(meta.width,meta.height)<=2400);
    return [meta.width,meta.height];
  }
  async function fit(label){
    const spill=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.modal-in,.modal-b,.invoice-actions,.invoice-category,.invoice-check,.invoice-view,.invoice-view header,.buyer-actions,.invoice-route')]
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
    assert.deepEqual(spill,[],label);assert.deepEqual(errors,[]);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/invoice-${label}-${width}.png`,animations:'disabled'});
  }
  async function save(action='invoice'){
    assert.doesNotMatch(await $('#moneyForm').innerText(),/合同/);
    const sent=page.waitForResponse(r=>r.url()===endpoint+action);
    await $('#bkSave').click();const response=await sent,j=await response.json();
    assert.ok(response.ok() && j.id,j.error);await $('#moneyForm').waitFor({state:'detached'});
    assert.ok(!Object.keys(posts.at(-1)).some(k=>/contract/i.test(k)));assert.deepEqual(store.invoiceContracts,[]);
    await row(posts.at(-1).invNo).first().waitFor();return j.id;
  }
  async function proof(id,original){
    const loaded=page.waitForResponse(r=>r.url()===endpoint+'invoice-image/'+encodeURIComponent(id));
    await $('#invoiceProof').click();const response=await loaded;assert.ok(response.ok());
    assert.ok((await response.body()).equals(Buffer.from(original.split(',')[1],'base64')));
    await $('.invoice-view img:visible').waitFor();await fit('proof');
    await $('.invoice-view button').first().click();await $('.invoice-view img.full').waitFor();
    await page.keyboard.press('Escape');await $('.invoice-view').waitFor({state:'detached'});
    assert.ok(await $('#modal.on').isVisible());await $('#mX').click();
  }
  try{
    await page.goto(base+'#summary/flow');await open();
    assert.equal(await $('#invoiceCamera').getAttribute('capture'),'environment');
    assert.equal(await $('#invoiceFile').getAttribute('capture'),null);
    let release,complete;
    const late=new Promise(resolve=>{release=resolve;}),current=new Promise(resolve=>{complete=resolve;});
    assert.deepEqual(await scan('#invoiceTake',camera,late,false),[1200,2400]);
    assert.ok(await $('#bkSave').isDisabled());assert.match(await $('#invoiceReadState').innerText(),/正在识别/);
    assert.deepEqual(await scan('#invoiceUpload',upload,current,false),[2400,1200]);
    await $('#lgAmt').fill('1899.15');complete(fields);await idle();release({...fields,title:'旧图错误购方',amount:'9.50',taxCategory:'咨询服务费'});
    assert.equal(await $('#bkCustomer').inputValue(),'');assert.equal(await $('#lgAmt').inputValue(),'1899.15');
    assert.equal(await $('#lgInvNo').inputValue(),fields.invNo);assert.equal(await $('#lgAt').inputValue(),fields.at);
    assert.equal(await $('#issuer').inputValue(),issuer);assert.equal(await $('#invoiceTitle').inputValue(),buyer);
    assert.equal(await $('#issuerTaxId').inputValue(),fields.issuerTaxId);assert.equal(await $('#titleTaxId').inputValue(),fields.titleTaxId);
    assert.equal(await $('#taxCategory').inputValue(),'其他');assert.equal(await $('#taxCategoryOther').inputValue(),fields.taxCategory);
    assert.match(await $('#invoiceReadState').innerText(),/保留手填/);await fit('before-client');
    await $('#invoicePreview').click();await $('.invoice-view img:visible').waitFor();await page.keyboard.press('Escape');
    await $('.invoice-view').waitFor({state:'detached'});assert.ok(await $('#moneyForm').isVisible());
    await $('#bkSave').click();assert.equal(posts.length,0);
    await $('#bkCustomer').selectOption('C01');assert.equal(await $('#invoiceTitle').inputValue(),buyer);
    assert.equal(await $('#titleTaxId').inputValue(),fields.titleTaxId);assert.equal(await $('#invoiceConflict').textContent(),'');
    await $('#invoiceChecked').check();await $('#bkCustomer').selectOption('C02');assert.ok(!await $('#invoiceChecked').isChecked());
    assert.equal(await $('#titleTaxId').inputValue(),fields.titleTaxId);assert.ok(await $('#invoiceChecked').isEnabled());
    assert.equal(await $('#invoiceTitle').inputValue(),buyer);assert.equal(await $('#issuer').inputValue(),issuer);
    assert.equal(await $('#invoiceItem').count(),0);assert.match(await $('#invoiceCheckText').innerText(),/林老师.*C02/);
    assert.equal(await $('#taxCategoryOther').inputValue(),fields.taxCategory);
    await $('#bkSave').click();assert.equal(posts.length,0);await $('#invoiceChecked').check();
    await $('#taxCategoryOther').fill('生物制品');assert.ok(!await $('#invoiceChecked').isChecked());
    await $('#invoiceChecked').check();await $('#taxCategory').selectOption('生物化学制剂');
    assert.ok(!await $('#invoiceChecked').isChecked());assert.ok(await $('#taxCategoryOther').isHidden());
    await $('#taxCategory').selectOption('其他');assert.equal(await $('#taxCategoryOther').inputValue(),'生物制品');
    await $('#invoiceChecked').check();
    await $('#buyerNew').click();assert.ok(!await $('#invoiceChecked').isChecked());await $('#buyerNew').click();
    await $('#invoiceChecked').check();await fit('check');const bill=await save();
    const body=posts.at(-1);assert.equal(body.invoiceImage===reads[1].image,true);
    assert.equal(body.taxCategory,'生物制品');assert.ok(!('taxCategoryOther' in body));
    assert.deepEqual([body.customerId,body.title,body.invoiceItem,body.amount,body.createBuyer],['C02',buyer,undefined,'1899.15',undefined]);
    assert.deepEqual([body.issuerTaxId,body.titleTaxId],[fields.issuerTaxId,fields.titleTaxId]);
    await row(fields.invNo).locator('[data-ledger]').click();assert.match(await $('#modal').innerText(),/910000000087654321/);await proof(bill,body.invoiceImage);

    await open();await $('#bkCustomer').selectOption('C04');
    await $('#issuerType').selectOption('partner');await $('#bkPartner').selectOption('id:P2');
    const third={...fields,issuer:partner,issuerTaxId:partnerTax,invNo:'00123457',invoiceItem:'',taxCategory:'生物化学制剂'};
    await scan('#invoiceUpload',upload,third);assert.match(await $('#invoiceReadState').innerText(),/已识别/);
    assert.equal(await $('#invoiceEvidence').count(),0);assert.match(await $('#invoiceConflict').innerText(),/代开公司/);
    assert.equal(await $('#taxCategory').inputValue(),third.taxCategory);assert.ok(await $('#taxCategoryOther').isHidden());
    await $('#bkPartner').selectOption('id:P1');
    await $('#issuerTaxId').fill('910000000000000000');assert.match(await $('#invoiceConflict').innerText(),/税号/);
    await $('#issuerTaxId').fill(partnerTax);await $('#invoiceChecked').check();await save();
    assert.equal(posts.at(-1).partnerId,'P1');assert.equal(store.invoiceDocs.at(-1).issuer,partner);
    assert.equal(store.invoiceDocs.at(-1).taxCategory,third.taxCategory);
    assert.equal(store.invoiceDocs.at(-1).customerId,'C04');assert.ok(store.invoiceDocs.at(-1).hasInvoiceImage);

    const pay=store.payments.find(p=>p.id==='HK-1212');
    await row(pay.agent).locator('[data-collection-invoice]').click();
    const collection={...fields,invNo:'00123458',amount:'12000.00',title:pay.agent};
    await scan('#invoiceTake',camera,{...collection,title:'不相符的购方'});
    assert.match(await $('#invoiceConflict').innerText(),/原代收方/);assert.ok(await $('#invoiceChecked').isDisabled());
    await $('#bkSave').click();assert.equal(posts.length,2);
    await $('#taxCategory').selectOption('光学仪器');
    assert.deepEqual(await scan('#invoiceTurn',null,collection),[2400,1200]);
    assert.equal(await $('#taxCategory').inputValue(),'光学仪器');assert.match(await $('#invoiceReadState').innerText(),/已保留手填：税则号类别/);
    assert.equal(await $('#ciAmount').inputValue(),collection.amount);assert.equal(await $('#ciNo').inputValue(),collection.invNo);
    await $('#ciAmount').fill('13000');assert.match(await $('#invoiceConflict').innerText(),/代收款/);
    await $('#ciAmount').fill('12000');await $('#invoiceChecked').check();await fit('collection');
    const settlement=await save('collection-invoice'),posted=posts.at(-1);
    assert.equal(posted.taxCategory,'光学仪器');assert.equal(store.collectionInvoices.at(-1).taxCategory,'光学仪器');
    assert.deepEqual([posted.customerId,posted.paymentId,posted.title,posted.issuer,posted.titleTaxId],[pay.customerId,pay.id,undefined,undefined,fields.titleTaxId]);
    assert.equal(posted.invoiceImage===reads.at(-1).image,true);assert.notEqual(settlement,pay.id);
    await row(collection.invNo).filter({has:$('.flow-badge.collection')}).locator('[data-ledger]').click();await proof(settlement,posted.invoiceImage);

    await open();await scan('#invoiceUpload',upload,null);
    assert.match(await $('#invoiceReadState').innerText(),/识别失败/);assert.ok(await $('#invoicePreview').isVisible());
    await $('#bkCustomer').selectOption('C01');await $('#lgInvNo').fill('00000077');
    assert.equal(await $('#invoiceTitle').inputValue(),store.customers[0].company);
    assert.equal(await $('#titleTaxId').inputValue(),unitTax);
    await $('#lgAmt').fill('500');await $('#lgAt').fill('2026-12-11');
    await $('#issuer').fill('云准');await $('#invoiceTitle').fill('手填购方');assert.ok(await $('#invoiceChecked').isDisabled());
    assert.equal(await $('#titleTaxId').inputValue(),'');
    await $('#taxCategory').selectOption('会展会议费');await $('#invoiceChecked').check();await save();
    assert.equal(posts.at(-1).taxCategory,'会展会议费');
    assert.equal(posts.at(-1).invoiceImage===reads.at(-1).image,true);

    await open();await $('#bkCustomer').selectOption('C03');
    await $('#invoiceFile').setInputFiles({name:'bad.jpg',mimeType:'image/jpeg',buffer:Buffer.from('bad')});
    await $('#invoiceReadState').filter({hasText:'图片无法读取'}).waitFor();assert.ok(await $('#bkSave').isDisabled());
    await scan('#invoiceUpload',upload,fields);await $('#lgNote').fill('保留手改');await $('#invoiceRemove').click();
    assert.ok(await $('#invoiceCheck').isHidden());assert.equal(await $('#lgInvNo').inputValue(),'');
    assert.equal(await $('#taxCategory').inputValue(),'');assert.equal(await $('#taxCategoryOther').inputValue(),'');
    await $('#taxCategory').selectOption('劳务维修费');
    assert.equal(await $('#invoiceTitle').inputValue(),store.customers[2].company);assert.equal(await $('#lgNote').inputValue(),'保留手改');
    await $('#lgInvNo').fill('00000078');await $('#lgAmt').fill('1500');await $('#invoiceTaxes summary').click();
    assert.equal(await $('#issuerTaxId').inputValue(),'');await $('#bkCustomer').selectOption('C02');
    assert.equal(await $('#titleTaxId').inputValue(),store.customers[1].taxNo);
    await $('#invoiceTitle').fill(buyer);assert.equal(await $('#titleTaxId').inputValue(),'');
    await $('#issuerTaxId').fill('12345678901234');assert.match(await $('#invoiceTaxError').innerText(),/15 至 20/);
    await $('#bkSave').click();assert.equal(posts.length,4);
    await $('#issuerTaxId').fill('A12345678901234');await $('#titleTaxId').fill('A12345678901234567890');
    assert.match(await $('#invoiceTaxError').innerText(),/购方税号应为/);await $('#titleTaxId').fill('A1234567890123456789');await save();
    assert.ok(!('invoiceImage' in posts.at(-1)));assert.equal(posts.at(-1).issuerTaxId,'A12345678901234');
    assert.equal(posts.at(-1).taxCategory,'劳务维修费');
    await row('00000078').locator('[data-ledger]').click();assert.equal(await $('#invoiceProof').count(),0);await $('#mX').click();
    assert.equal(posts.length,5);assert.equal(Object.keys(store.invoiceImages).length,4);

    await open();await $('#bkCustomer').selectOption('C08');
    assert.equal(await $('#invoiceTitle').inputValue(),personal);assert.ok(await $('#titleTaxId').isHidden());
    const individual={...fields,invNo:'00123459',title:personal,titleTaxId:'',issuerTaxId:''};
    await scan('#invoiceUpload',upload,individual);
    assert.ok(await $('#titleTaxId').isHidden());assert.ok(await $('#titleTaxId').isDisabled());
    assert.match(await $('#invoiceReadState').innerText(),/^已识别/);assert.ok(await $('#invoiceRetry').isHidden());
    await scan('#invoiceUpload',upload,{...fields,invNo:individual.invNo});
    assert.equal(await $('#invoiceTitle').inputValue(),buyer);assert.equal(await $('#titleTaxId').inputValue(),fields.titleTaxId);
    await $('#buyerDefault').click();assert.equal(await $('#invoiceTitle').inputValue(),personal);
    assert.ok(await $('#titleTaxId').isHidden());assert.equal(await $('#titleTaxId').inputValue(),'');
    await $('#buyerOriginal').click();assert.equal(await $('#titleTaxId').inputValue(),fields.titleTaxId);
    await $('#buyerPick').click();const choices=$('#combop .ci[data-i]');
    await choices.filter({hasText:personal}).waitFor();assert.equal(await choices.filter({hasText:/废弃的个人抬头|91000000000000001[67]/}).count(),0);
    await choices.filter({hasText:'已清空税号单位'}).click();assert.ok(await $('#titleTaxId').isVisible());assert.equal(await $('#titleTaxId').inputValue(),'');
    await $('#bkCustomer').selectOption('C01');await $('#buyerDefault').click();assert.equal(await $('#titleTaxId').inputValue(),unitTax);
    await $('#invoiceChecked').check();await $('#buyerPick').click();await choices.filter({hasText:personal}).click();
    assert.ok(!await $('#invoiceChecked').isChecked());assert.ok(await $('#titleTaxId').isDisabled());assert.ok(await $('label[for="titleTaxId"]').isHidden());
    await $('#invoiceChecked').check();await fit('personal');await save();
    assert.deepEqual([posts.at(-1).customerId,posts.at(-1).title,posts.at(-1).issuerTaxId],['C01',personal,fields.issuerTaxId]);
    assert.ok(!('titleTaxId' in posts.at(-1)));assert.ok(!store.invoiceDocs.at(-1).titleTaxId);

    await open();await $('#bkCustomer').selectOption('C03');await scan('#invoiceUpload',upload,third);
    assert.equal(await $('#issuerType').inputValue(),'partner');assert.equal(await $('#bkPartner').inputValue(),'id:P1');
    await $('#invoiceChecked').check();await scan('#invoiceUpload',upload,{...fields,issuer:'未建档的销方',issuerTaxId:''});
    assert.equal(await $('#issuerType').inputValue(),'partner');assert.equal(await $('#bkPartner').inputValue(),'');
    assert.ok(await $('#invoiceChecked').isDisabled());assert.match(await $('#invoiceConflict').innerText(),/未匹配/);
    await scan('#invoiceUpload',upload,{...third,issuer:'同税号待核销方'});
    assert.equal(await $('#bkPartner').inputValue(),'id:P1');assert.equal(await $('#issuer').inputValue(),'同税号待核销方');
    assert.match(await $('#invoiceConflict').innerText(),/代开公司不符/);
    await scan('#invoiceUpload',upload,{...fields,issuerTaxId:partnerTax});
    assert.match(await $('#invoiceConflict').innerText(),/销方税号/);assert.ok(await $('#invoiceChecked').isDisabled());
    await scan('#invoiceUpload',upload,{...fields,issuer:'',issuerTaxId:''});
    assert.equal(await $('#issuerType').inputValue(),'');assert.match(await $('#invoiceReadState').innerText(),/识别不全，请核对：销方$/);
    assert.ok(await $('#invoiceChecked').isDisabled());assert.equal(posts.length,6);
    const agent=store.financePartners.find(p=>p.id==='P3');
    const settlementPhoto={...fields,invNo:'00123460',title:agent.name,titleTaxId:agent.taxNo,amount:'19000.00'};
    await scan('#invoiceUpload',upload,settlementPhoto);
    assert.equal(await $('#issuerType').inputValue(),'self');assert.ok(await $('#partnerPicker').isHidden());
    assert.equal(await $('#importPayment').inputValue(),'');assert.ok(await $('#invoiceChecked').isDisabled());
    await $('#importPayment').selectOption('HK-1208');assert.equal(await $('#bkCustomer').inputValue(),'C02');
    await $('#invoiceChecked').check();await $('#importPayment').selectOption('');assert.ok(!await $('#invoiceChecked').isChecked());
    assert.equal(await $('#bkCustomer').inputValue(),'C03');assert.equal(await $('#invoiceTitle').inputValue(),agent.name);
    await $('#importPayment').selectOption('@direct');await $('#invoiceChecked').check();await save();
    assert.equal(posts.at(-1).customerId,'C03');assert.equal(posts.at(-1).issuerType,'self');assert.ok(!('paymentId' in posts.at(-1)));
    await open();await scan('#invoiceUpload',upload,{...settlementPhoto,invNo:'00123461'});
    await $('#importPayment').selectOption('HK-1208');assert.equal(await $('#bkCustomer').inputValue(),'C02');
    await $('#invoiceChecked').check();await save('collection-invoice');
    assert.deepEqual([posts.at(-1).customerId,posts.at(-1).paymentId,posts.at(-1).titleTaxId],['C02','HK-1208',agent.taxNo]);
    assert.ok(!('title' in posts.at(-1)));assert.equal(posts.at(-1).invoiceImage,reads.at(-1).image);
    assert.equal(posts.length,8);assert.equal(Object.keys(store.invoiceImages).length,7);assert.deepEqual(errors,[]);
    console.log('PASS',width,'拍照换图、个人购方与选填税号、销方匹配与冲突、明确直开、原款重选、手工结算与图片回读');
  }catch(e){console.error(width,errors,await $('#modal').innerText().catch(()=>''));throw e;}
  finally{await page.close();server.closeAllConnections();server.close();}
}

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{for(const width of [1366,375])await verify(browser,width);}finally{await browser.close();}
