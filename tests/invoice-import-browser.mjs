import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {invoiceImportRoute} from '../yunzhun-staff-desk/invoice-import.mjs';
import {demo,staffFixtures} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const buyer='虚构技术研究院',issuer='云准医药科技（广州）有限公司',partner='虚构开票服务公司';
const tax='910000000012345678',invNo='00003456',collectionNo='00002345',partnerNo='00005678';
const unknown='云准虚构器材有限公司',unknownTax='910000000000000090',agent='示例合作方乙',agentTax='910000000000000091';
const person='虚构个人甲',printedTax='910000000000000092';

// 全部样张在内存内生成。PDF 走真实文本解析和逐页渲染，仅为 PNG 注入可控的图片识别结果。
async function samples(browser){
  const page=await browser.newPage({viewport:{width:900,height:500}});
  async function pdf(name,no,title,complete,titleTaxId=''){
    const sections=(complete?[1,2]:[1]).map(i=>`<section>虚构测试样张 ${i}<br>发票号码：${no}<br>
      购买方名称：${title}<br>${titleTaxId?'购买方税号：'+titleTaxId+'<br>':''}销售方名称：${issuer}<br>*${complete?'生物化学制品':'研发和技术服务'}*技术服务费<br>
      ${complete?'开票日期：2026年12月08日<br>价税合计（小写）￥1800.05':''}</section>`);
    await page.setContent('<meta charset="utf-8"><style>section{break-before:page;font:24px sans-serif;line-height:2}</style>'+sections.join(''));
    return {name,mimeType:'application/pdf',buffer:await page.pdf()};
  }
  async function picture(name,no,seller){
    await page.setContent(`<main style="border:2px solid #933;padding:28px;font:22px sans-serif;line-height:2">虚构测试样张<br>发票号码：${no}<br>
      购买方名称：${buyer}<br>销售方名称：${seller}<br>技术服务费<br>开票日期：2026年12月10日<br>价税合计（小写）￥500.00</main>`);
    return {name,mimeType:'image/png',buffer:await page.screenshot()};
  }
  try{
    return {project:await pdf('两页项目票.pdf',invNo,buyer,true),collection:await pdf('代收结算原件.pdf',collectionNo,agent,false),
      personal:await pdf('姓名抬头.pdf','00007001',person,true),withTax:await pdf('同名有税号.pdf','00007002',person,true,printedTax),
      agency:await picture('代开原件.png',partnerNo,partner),other:await picture('临时移除.png','00009999',unknown)};
  }finally{await page.close();}
}

async function verify(browser,width,{project,collection,agency,other,personal,withTax}){
  let store=staffFixtures(),queue=Promise.resolve(),attempts=0;
  store.invoiceContracts=[{id:'IC1',customerId:'C02',title:'历史抬头',taxNo:'910000000000000010',total:10,issuerType:'self',issuer:'云准'}];
  store.customers[0].taxNo='910000000000000011';store.customers[1].taxNo='910000000000000012';
  store.customers.push({id:'C08',name:person,companyId:'U08',company:'',taxNo:'910000000000000093'});
  store.companies=[{id:'U08',name:person,kind:'personal',bill:'旧个人抬头',tax:'910000000000000094'}];
  store.financePartners=[{id:'P1',name:partner},{id:'P2',name:agent,taxNo:agentTax}];
  const original=store.payments.find(p=>p.id==='HK-1212');original.partnerId='P2';
  store.advances.push({...original,id:'YF-1220',customerId:'C06',at:'2026-12-20',agent:'乙方历史简称',evidence:'DS-03'});
  store.payments.push({...original,id:'HK-POSTED',customerId:'C07',evidence:'DS-04'});
  store.collectionInvoices=[{id:'CI-POSTED',paymentId:'HK-POSTED',customerId:'C07',invNo:'YZ-POSTED',issuerType:'self',issuer:'云准',
    title:agent,amount:12000,at:'2026-12-20',taxCategory:'咨询服务费'}];
  const initial=structuredClone(store),persistence={readStore:()=>store,writeStore:s=>{store=s;},serial:fn=>queue=queue.then(fn,fn)};
  const imageUpload=invoiceImportRoute({...persistence,readBody:req=>req.body,json:(route,status,json)=>route.fulfill({status,json}),
    async readInvoice(bytes){
      if(bytes.equals(agency.buffer) && !attempts++)throw Error('模拟单个文件识别失败');
      return {title:buyer,amount:'500.00',at:'2026-12-10',invoiceItem:'技术服务费',...(bytes.equals(agency.buffer)?
        {issuer:partner,invNo:partnerNo}:{issuer:unknown,issuerTaxId:unknownTax,invNo:'00009999'})};
    }});
  const server=demo({accounts:true,persistence}).listen(0,'127.0.0.1');await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`,base=origin+'/staff/',api=base+'api/settlement/',imports=api+'invoice-import';
  const page=await browser.newPage({viewport:{width,height:width>800?900:812},locale:'zh-CN',isMobile:width<600,hasTouch:width<600,reducedMotion:'reduce'});
  const errors=[],posts=[],uploads=[];let desk;
  const $=s=>desk.locator(s),row=f=>$('[data-import-id]').filter({hasText:f.name}),job=name=>$('.import-job').filter({hasText:name});
  const totals=async()=> (await (await page.request.get(base+'api/settlement')).json()).totals;
  const candidates=()=>$('#importPayment option').evaluateAll(es=>es.map(e=>e.value).filter(id=>id && id!=='@direct').sort());
  const amounts=t=>[t.issued,t.selfIssued,t.collectionIssued].map(n=>Math.round(n*100));
  page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const req=route.request();if(new URL(req.url()).origin!==origin)return route.abort();
    if(req.method()==='POST' && req.url()===imports){
      const body=req.postDataJSON();uploads.push(body);
      if(body.file.startsWith('data:image/'))return imageUpload({method:'POST',headers:req.headers(),body:req.postData()},route,
        '/api/settlement/invoice-import',{canWriteFinance:true,id:'test',name:'测试内勤'});
    }else if(req.method()==='POST')posts.push({path:req.url().slice(api.length),body:req.postDataJSON()});
    return route.continue();
  });
  async function fit(label){
    const spill=await desk.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#view,#top,.import-row,.import-file,.import-tools,.import-job,.invoice-view,.invoice-view header,.modal-in,.modal-b,.invoice-category,.buyer-actions,.invoice-route,.invoice-check')]
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
    assert.deepEqual(spill,[],`${width} ${label}: ${JSON.stringify(spill)}`);assert.deepEqual(errors,[]);
  }
  async function preview(button,file,url,pages=1){
    await button.click();await $('.invoice-view img').nth(pages-1).waitFor();
    const images=await $('.invoice-view img').evaluateAll(es=>es.map(img=>{
      const c=document.createElement('canvas');c.width=220;c.height=180;
      const ctx=c.getContext('2d');ctx.drawImage(img,0,0,c.width,c.height);
      const data=ctx.getImageData(0,0,c.width,c.height).data;
      return {src:img.src,valid:img.complete && img.naturalWidth>100 && img.naturalHeight>100 && data.some((n,i)=>i%4===0 && n<220)};
    }));
    assert.deepEqual(images,Array.from({length:pages},(_,i)=>({src:file.mimeType==='application/pdf'?url+'/page/'+(i+1):url,valid:true})));
    const link=$('.invoice-view a[download]');assert.equal(await link.getAttribute('download'),file.name);
    assert.equal(await link.evaluate(a=>a.href),url);assert.ok((await (await page.request.get(url)).body()).equals(file.buffer));
    await $('.invoice-view button').first().click();assert.equal(await $('.invoice-view img.full').count(),pages);
    await fit('原件预览');await $('.invoice-view button[aria-label="关闭凭证"]').click();await $('.invoice-view').waitFor({state:'detached'});
  }
  async function post(action){
    const saved=page.waitForResponse(r=>r.url()===api+action && r.request().method()==='POST');
    await $('#bkSave').click();const res=await saved,data=await res.json();assert.ok(res.ok() && data.id,data.error);
    await $('#moneyForm').waitFor({state:'detached'});return data.id;
  }
  async function match(file,action='invoice'){
    assert.doesNotMatch(await $('#moneyForm').innerText(),/合同/);
    const id=await row(file).getAttribute('data-import-id');await $('#invoiceChecked').check();
    const linked=await post(action);await $('#importList').waitFor();assert.equal(await row(file).count(),0);
    const {body}=posts.at(-1);assert.equal(body.importId,id);assert.ok(!('invoiceImage' in body));
    assert.ok(body.taxCategory);assert.ok(!('taxCategoryOther' in body));
    assert.ok(!Object.keys(body).some(k=>/contract/i.test(k)));assert.deepEqual(store.invoiceContracts,initial.invoiceContracts);
    assert.equal(store.invoiceImports.find(i=>i.id===id).linkedId,linked);return linked;
  }
  try{
    if(width<600){
      await page.goto(origin+'/console/#/staff-desk');await page.frameLocator('iframe[src*="staff-desk"]').locator('#openInvoiceImport').waitFor();
      desk=page.frames().find(f=>f.url().startsWith(base));
    }else{await page.goto(base+'#summary');desk=page.mainFrame();}
    await $('#openInvoiceImport').click();await $('#importFiles').waitFor({state:'attached'});
    assert.equal(new URL(desk.url()).hash,'#invoiceImport');assert.equal(await $('#nav .on').getAttribute('data-view'),'invoiceImport');
    const pick=page.waitForEvent('filechooser');await $('#importChoose').click();const chooser=await pick;assert.ok(chooser.isMultiple());
    await chooser.setFiles([project,agency,collection,other,{...project,name:'副本.pdf'}]);
    await job('副本.pdf').filter({hasText:'重复文件'}).waitFor();assert.equal(uploads.length,5);
    assert.ok(uploads.every(b=>Object.keys(b).sort().join(',')==='file,name'));
    assert.equal(await $('[data-import-id]').count(),3);assert.match(await row(project).innerText(),/2 页/);
    await job(agency.name).locator('[data-retry-file]').click();await row(agency).waitFor();assert.equal(uploads.length,6);
    await $('#importFiles').evaluate(input=>{
      const dt=new DataTransfer();for(const [type,size] of [['application/pdf',8],['image/png',3]])
        dt.items.add(new File([new Uint8Array(size*1024*1024+1)],'超限'+size,{type}));
      input.files=dt.files;input.dispatchEvent(new Event('change'));
    });
    for(const n of [3,8]){const t=job('超限'+n);await t.filter({hasText:n+' MB'}).waitFor();await t.locator('[data-dismiss-file]').click();}
    assert.equal(uploads.length,6);assert.deepEqual({...store,invoiceImports:undefined},{...initial,invoiceImports:undefined});
    await row(other).locator('[data-import-match]').click();
    assert.equal(await $('#importCollection,#importProject,.import-file .tabs').count(),0);
    assert.equal(await $('#issuer').inputValue(),unknown);assert.equal(await $('#issuerTaxId').inputValue(),unknownTax);
    assert.equal(await $('#issuerType').inputValue(),'partner');assert.equal(await $('#bkPartner').inputValue(),'');
    await $('#bkCustomer').selectOption('C01');await $('#taxCategory').selectOption('咨询服务费');
    assert.match(await $('#invoiceConflict').innerText(),/未匹配.*合作方/);assert.ok(await $('#invoiceChecked').isDisabled());
    await $('#bkSave').click();assert.deepEqual(posts,[]);
    await $('#bkPartner').selectOption('id:P1');assert.match(await $('#invoiceConflict').innerText(),/代开公司不符/);
    await $('#partnerNew').click();assert.equal(await $('#partnerName').inputValue(),unknown);assert.equal(await $('#partnerTax').inputValue(),unknownTax);
    assert.ok(await $('#invoiceChecked').isEnabled());await fit('未知销方待核对');await $('#mCancel').click();
    assert.deepEqual(store.financePartners,initial.financePartners);assert.deepEqual(posts,[]);
    page.once('dialog',d=>d.accept());await row(other).locator('[data-import-delete]').click();await row(other).waitFor({state:'detached'});
    assert.equal(store.invoiceImports.length,3);await fit('上传清单');
    await $('#importQuery').fill('生物化学制品');assert.equal(await $('[data-import-id]').count(),1);
    assert.match(await row(project).innerText(),/税则号类别：生物化学制品/);assert.doesNotMatch(await row(project).innerText(),/技术服务费/);
    await $('#importQuery').fill('未登记');assert.equal(await $('[data-import-id]').count(),1);assert.ok(await row(agency).isVisible());
    await $('#importSummary').click();await $('#nav [data-view="invoiceImport"]').click();await row(project).waitFor();
    const source=imports+'/'+await row(project).getAttribute('data-import-id');
    await preview(row(project).locator('[data-import-preview]'),project,source,2);
    const [baseIssued,baseSelf,baseCollection]=amounts(await totals());
    await row(project).locator('[data-import-match]').click();assert.equal(await $('#bkCustomer').inputValue(),'');
    assert.equal(await $('#issuerType').inputValue(),'self');assert.ok(await $('#importPayment').isHidden());
    assert.match(await $('#invoiceRoute').innerText(),/云准实开.*回填项目/);
    assert.equal(await $('#lgAt').inputValue(),'2026-12-08');assert.equal(await $('#lgAmt').inputValue(),'1800.05');assert.equal(await $('#lgInvNo').inputValue(),invNo);
    assert.equal(await $('#taxCategory').inputValue(),'其他');assert.equal(await $('#taxCategoryOther').inputValue(),'生物化学制品');
    assert.equal(await $('#invoiceItem').count(),0);await $('#bkCustomer').selectOption('C08');
    assert.equal(await $('#invoiceTitle').inputValue(),buyer);assert.ok(await $('#titleTaxId').isVisible());
    await $('#bkCustomer').selectOption('C01');
    assert.equal(await $('#invoiceTitle').inputValue(),buyer);assert.equal(await $('#titleTaxId').inputValue(),'');
    assert.equal(await $('#invoiceConflict').textContent(),'');assert.ok(await $('#invoiceChecked').isEnabled());
    await $('#invoiceChecked').check();await $('#buyerNew').click();assert.ok(!await $('#invoiceChecked').isChecked());
    assert.equal(await $('#invoiceTitle').inputValue(),buyer);assert.equal(store.companies?.length || 0,initial.companies?.length || 0);
    await $('#titleTaxId').fill('错误税号');assert.match(await $('#invoiceConflict').innerText(),/税号/);await $('#bkSave').click();
    await $('#invoiceTitle').fill('手改购方');await $('#titleTaxId').fill(tax);await $('#bkCustomer').selectOption('C02');
    assert.equal(await $('#invoiceTitle').inputValue(),'手改购方');assert.equal(await $('#titleTaxId').inputValue(),tax);
    await $('#bkSave').click();assert.deepEqual(posts,[]);
    await $('#invoiceChecked').check();await $('#lgAmt').fill('1800.15');assert.ok(!await $('#invoiceChecked').isChecked());await fit('项目票核对');
    const bill=await match(project),doc=store.invoiceDocs.at(-1);
    assert.equal(await job('副本.pdf').count(),0);
    assert.deepEqual([doc.customerId,doc.title,doc.amount,doc.invoiceItem,doc.titleTaxId],['C02','手改购方',1800.15,undefined,tax]);
    assert.equal(store.companies.at(-1).name,doc.title);assert.equal(store.companies.at(-1).tax,tax);
    assert.equal(doc.taxCategory,'生物化学制品');
    assert.equal(posts.at(-1).body.issuerType,'self');assert.ok(!('paymentId' in posts.at(-1).body));
    assert.deepEqual(amounts(await totals()),[baseIssued+180015,baseSelf+180015,baseCollection]);
    await row(collection).locator('[data-import-match]').click();assert.equal(await $('#lgAt').inputValue(),'');assert.equal(await $('#lgAmt').inputValue(),'');
    const form=await $('#moneyForm').elementHandle(),originPayment=$('#importPayment');
    assert.equal(await $('#ciAmount,#ciAt,#importCollection,#importProject').count(),0);
    assert.ok(await originPayment.isVisible());assert.equal(await originPayment.inputValue(),'');
    assert.deepEqual(await candidates(),['HK-1212','YF-1220']);assert.match(await originPayment.innerText(),/乙方历史简称.*C06.*DS-03/);
    await $('#bkCustomer').selectOption('C01');assert.ok(await $('#invoiceChecked').isDisabled());
    assert.equal(await $('#taxCategory').inputValue(),'研发和技术服务');assert.ok(await $('#taxCategoryOther').isHidden());
    await $('#taxCategory').selectOption('其他');await $('#taxCategoryOther').fill('核对后结算类别');
    await originPayment.selectOption('HK-1212');assert.equal(await $('#bkCustomer').inputValue(),'C04');assert.ok(await $('#bkCustomer').isDisabled());
    assert.equal(await $('#lgAt').inputValue(),'');assert.equal(await $('#lgAmt').inputValue(),'');
    await $('#invoiceChecked').check();await $('#bkSave').click();assert.equal(posts.length,1);
    await $('#lgAt').fill('2026-12-19');await $('#lgAmt').fill('13000');assert.match(await $('#invoiceConflict').innerText(),/代收款/);
    await $('#lgAmt').fill('7999.99');assert.match(await $('#invoiceConflict').innerText(),/已转回/);
    await $('#lgAmt').fill('12000');await $('#lgNote').fill('保留核对备注');await $('#invoiceChecked').check();
    await originPayment.selectOption('YF-1220');assert.equal(await $('#bkCustomer').inputValue(),'C06');assert.ok(!await $('#invoiceChecked').isChecked());
    assert.match(await $('#invoiceCheckText').innerText(),/C06.*DS-03.*YF-1220/);
    await originPayment.selectOption('');assert.ok(await $('#bkCustomer').isEnabled());assert.equal(await $('#bkCustomer').inputValue(),'C01');
    assert.ok(await $('#invoiceChecked').isDisabled());await $('#bkSave').click();assert.equal(posts.length,1);
    await originPayment.selectOption('@direct');assert.ok(await $('#invoiceChecked').isEnabled());await $('#invoiceChecked').check();
    await originPayment.selectOption('HK-1212');assert.ok(!await $('#invoiceChecked').isChecked());
    await $('#issuer').fill(partner);assert.ok(await originPayment.isHidden());assert.equal(await $('#bkCustomer').inputValue(),'C01');
    assert.equal(await $('#issuerType').inputValue(),'partner');assert.equal(await $('#bkPartner').inputValue(),'id:P1');
    await $('#issuer').fill(issuer);assert.equal(await originPayment.inputValue(),'');assert.ok(await $('#invoiceChecked').isDisabled());
    await $('#titleTaxId').fill(tax);await originPayment.selectOption('HK-1212');
    assert.match(await $('#invoiceConflict').innerText(),/购方税号/);assert.ok(await $('#invoiceChecked').isDisabled());
    await $('#buyerPick').click();await $('#combop .ci').filter({hasText:'手改购方'}).click();
    assert.equal(await $('#titleTaxId').inputValue(),tax);assert.ok(await originPayment.isHidden());assert.equal(await $('#bkCustomer').inputValue(),'C01');
    await $('#titleTaxId').fill(agentTax);assert.deepEqual(await candidates(),['HK-1212','YF-1220']);
    await originPayment.selectOption('HK-1212');assert.match(await $('#invoiceConflict').innerText(),/原代收方/);
    await $('#invoiceTitle').fill('示例合作方甲');assert.deepEqual(await candidates(),['HK-1208']);
    assert.equal(await originPayment.inputValue(),'');assert.ok(await $('#invoiceChecked').isDisabled());
    await $('#buyerOriginal').click();assert.equal(await $('#invoiceTitle').inputValue(),agent);assert.equal(await $('#titleTaxId').inputValue(),'');
    await originPayment.selectOption('HK-1212');assert.match(await $('#invoiceRoute').innerText(),/仅计云准实开.*不回填项目/);
    assert.ok(await form.evaluate(f=>f===document.querySelector('#moneyForm')));
    assert.deepEqual(await Promise.all(['lgAt','lgAmt','lgInvNo','lgNote','taxCategoryOther'].map(id=>$('#'+id).inputValue())),
      ['2026-12-19','12000',collectionNo,'保留核对备注','核对后结算类别']);
    await fit('结算票核对');const receipt=await match(collection,'collection-invoice');
    assert.deepEqual([posts.at(-1).body.paymentId,posts.at(-1).body.customerId],['HK-1212','C04']);
    for(const field of ['issuerType','issuer','title','partnerId','partner','createBuyer'])assert.ok(!(field in posts.at(-1).body));
    assert.equal(store.collectionInvoices.at(-1).taxCategory,'核对后结算类别');
    assert.equal(store.invoiceDocs.length,initial.invoiceDocs.length+1);
    assert.deepEqual(amounts(await totals()),[baseIssued+180015,baseSelf+180015+1200000,baseCollection+1200000]);
    await row(agency).locator('[data-import-match]').click();await preview($('#importPreview'),agency,imports+'/'+await row(agency).getAttribute('data-import-id'));
    assert.equal(await $('#issuerType').inputValue(),'partner');assert.equal(await $('#bkPartner').inputValue(),'id:P1');
    await $('#bkCustomer').selectOption('C03');assert.equal(await $('#issuer').inputValue(),partner);
    assert.equal(await $('#taxCategory').inputValue(),'');assert.ok(await $('#invoiceChecked').isDisabled());
    await $('#taxCategory').selectOption('咨询服务费');
    await match(agency);assert.equal(store.invoiceDocs.at(-1).issuer,partner);assert.equal(posts.at(-1).body.partnerId,'P1');
    assert.equal(store.invoiceDocs.at(-1).taxCategory,'咨询服务费');
    assert.deepEqual(amounts(await totals()),[baseIssued+180015+50000,baseSelf+180015+1200000,baseCollection+1200000]);
    await $('#importFiles').setInputFiles(project);await job(project.name).filter({hasText:'已入账'}).waitFor();assert.equal(store.invoiceImports.length,3);
    await $('#importTabs [data-s="posted"]').click();assert.equal(await $('[data-import-match],[data-import-delete]').count(),0);
    assert.match(await row(project).innerText(),/林老师.*C02/);assert.match(await row(project).innerText(),/1,800\.15/);assert.match(await row(collection).innerText(),/代收结算票/);
    await $('#importQuery').fill('核对后结算类别');assert.equal(await $('[data-import-id]').count(),1);assert.ok(await row(collection).isVisible());
    await $('#importQuery').fill('C04');assert.equal(await $('[data-import-id]').count(),1);await fit('已入账');
    await $('#importTabs [data-s="pending"]').click();await $('#importTabs [data-s="posted"]').click();
    assert.equal(await $('[data-import-id]').count(),3);await $('#importQuery').fill('C04');assert.equal(await $('[data-import-id]').count(),1);
    await $('#importFiles').setInputFiles([personal,withTax]);await row(withTax).waitFor();
    await row(personal).locator('[data-import-match]').click();assert.equal(await $('#invoiceTitle').inputValue(),person);
    assert.ok(await $('#titleTaxId').isVisible());await $('#bkCustomer').selectOption('C08');
    assert.ok(await $('#titleTaxId').isHidden());assert.ok(await $('#titleTaxId').isDisabled());assert.equal(await $('#titleTaxId').inputValue(),'');
    await $('#buyerPick').click();await $('#combop .ci').filter({hasText:'手改购方'}).click();
    assert.ok(await $('#titleTaxId').isVisible());assert.equal(await $('#titleTaxId').inputValue(),tax);
    await $('#buyerOriginal').click();assert.equal(await $('#invoiceTitle').inputValue(),person);assert.ok(await $('#titleTaxId').isHidden());
    await $('#bkCustomer').selectOption('C01');assert.ok(await $('#titleTaxId').isVisible());assert.equal(await $('#titleTaxId').inputValue(),'');
    await $('#bkCustomer').selectOption('C08');assert.ok(await $('#titleTaxId').isHidden());await fit('同名个人票');
    await match(personal);assert.equal(posts.at(-1).body.title,person);assert.ok(!('titleTaxId' in posts.at(-1).body));
    await row(withTax).locator('[data-import-match]').click();await $('#bkCustomer').selectOption('C08');
    assert.equal(await $('#invoiceTitle').inputValue(),person);assert.ok(await $('#titleTaxId').isVisible());
    assert.equal(await $('#titleTaxId').inputValue(),printedTax);await match(withTax);assert.equal(posts.at(-1).body.titleTaxId,printedTax);
    await $('#importSummary').click();await $('[data-s="flow"]').click();
    for(const [no,id,sample,count] of [[invNo,bill,project,2],[collectionNo,receipt,collection,1]]){
      const r=$('.account-flow tbody tr').filter({hasText:no}).filter({has:$('.flow-badge.'+(no===invNo?'invoice':'collection'))});
      await r.locator('[data-ledger]').click();await preview($('#invoiceProof'),sample,api+'invoice-image/'+id,count);await $('#mX').click();
    }
    await $('#bookKind').selectOption('payment');assert.equal(await $('[data-post="advance"]').count(),0);
    assert.ok(await $('.account-flow .flow-badge.direct').filter({hasText:'直收余额'}).count());assert.equal(await $('.account-flow .flow-badge.invoice').count(),0);
    await $('#top [data-post="payment"]').click();assert.equal(await $('#moneyTitle').innerText(),'记回款');
    await $('#bkCustomer').selectOption('C01');await $('#bkAmount').fill('2300.01');await $('#bkAt').fill('2026-12-20');await post('payment');
    await $('.account-flow').filter({hasText:'超额留存 300.01'}).waitFor();assert.deepEqual(store.advances,initial.advances);
    const ledger=await (await page.request.get(base+'api/settlement')).json(),client=ledger.clients.find(c=>c.customerId==='C01');
    assert.deepEqual([client.paid,client.reserved,client.availableAdvance,client.tailUnpaid],[2000,3000,300.01,0]);
    await $('.account-flow tr').filter({hasText:'陈老师'}).locator('[data-redeem]').click();await $('#reviewDeductions').click();
    await $('#cmAll').check();await $('#cmApprove').click();assert.equal(await $('#cmSubmit').innerText(),'确认并抵扣');await $('#cmSubmit').click();
    await $('#moneyForm').waitFor({state:'detached'});assert.equal(store.advanceDeductions.at(-1).amount,3000);
    assert.deepEqual(posts.map(r=>r.path),['invoice','collection-invoice','invoice','invoice','invoice','payment','review']);assert.deepEqual(errors,[]);
    console.log('PASS',width,'批传、原件预览、未知销方与自动代开、统一表单、多笔原款筛选与重选、项目与实开分账、同名个人票与票面税号、余额抵扣');
  }catch(error){console.error(width,errors,await desk?.locator('#importQueue,#bkError,.invoice-view p').allTextContents());throw error;}
  finally{await page.close();server.closeAllConnections();server.close();}
}

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{const files=await samples(browser);for(const width of [1366,375])await verify(browser,width,files);}finally{await browser.close();}
