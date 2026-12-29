import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {businessRoutes} from '../yunzhun-staff-desk/bridge.mjs';
import {staffFixtures} from './preview.mjs';

const staff={id:'staff',role:'staff',name:'内勤',canReadFinance:true,canWriteFinance:true};
const at='2026-12-20';
const upload=(name='票据甲.pdf')=>({name,file:'data:application/pdf;base64,'+Buffer.from('%PDF-1.7\n'+name.repeat(12)).toString('base64')});
const invoice={amount:'100.00',at,invNo:'00100001',issuerType:'self',issuer:'云准',title:'代付研究院',taxCategory:'生物化学制品',invoiceItem:'样品套装',
  customerId:'C01',requestId:'import-receipt-01',revision:0};
const result={method:'text',pages:1,fields:{title:'待校正购方',amount:'100.00',invNo:invoice.invNo,at,taxCategory:'生物化学制剂'}};

// Use a controlled recognition step; the parser and its real OCR path have a separate suite.
function fixture(readPdf=async()=>result){
  let store=staffFixtures(),tail=Promise.resolve(),locked=false;
  const serial=fn=>{
    const step=async()=>{locked=true;try{return await fn();}finally{locked=false;}};
    return tail=tail.then(step,step);
  };
  const host={serial,readStore:()=>structuredClone(store),projectRows:s=>s.orders.map(o=>({orderId:o.id})),
    writeStore:s=>{assert.ok(locked);store=s;},readBody:req=>JSON.stringify(req.body),
    json:(res,status,body)=>Object.assign(res,{status,body}),readPdf,readInvoice:async()=>result.fields,
    financeNow:()=>new Date('2026-12-22T04:00:00Z')};
  const handle=businessRoutes(host);
  async function call(path,body,viewer=staff,method=body?'POST':'GET'){
    const res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;},writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);},end(bytes){this.bytes=bytes;}};
    assert.equal(await handle({body,method,headers:{'content-type':'application/json'}},res,'/api/settlement'+(path?'/'+path:''),viewer),true);
    return res;
  }
  return {call,store:()=>store,list:async()=> (await call('invoice-import')).body.items};
}

test('常用税则号类别按登记顺序返回；旧票不猜类别，签认、审核及发放凭据保持原值',async()=>{
  const {call,store}=fixture();
  const s=store(),old=s.invoiceDocs[0];delete old.taxCategory;
  const orig=structuredClone(s.orders),ledger=(await call('')).body;
  assert.deepEqual(ledger.taxCategories,['研发和技术服务','生物化学制剂','咨询服务费','会展会议费','劳务维修费','光学仪器','其他']);
  assert.equal(ledger.entries.find(e=>e.id===old.id).taxCategory,undefined);
  assert.doesNotMatch(JSON.stringify(ledger),/纯生信|普通测序/);
  const item=ledger.commissions.items.find(i=>i.serviceType==='分析服务' && i.status==='pending' && i.kind==='payment');
  assert.equal(item.rate,5);
  const review={ids:[item.id],operation:'approve',requestId:'review-approve',revision:0};
  assert.equal((await call('review',review)).status,200);
  assert.equal(s.commissionReviews?.length || 0,0);
  assert.equal(store().commissionReviews.at(-1).serviceType,'纯生信');
  assert.equal((await call('review',{...review,operation:'pay',requestId:'review-payout',revision:1,paidAt:'2026-12-22'})).status,200);
  const after=(await call('commissions')).body;
  assert.equal(after.items.find(i=>i.id===item.id).paidAt,'2026-12-22');
  assert.deepEqual(after.changes,[]);assert.deepEqual(store().orders,orig);
});

test('按档案编号带出单位税号，实际购方不同时不改客户档案，不自动生成合同',async()=>{
  const {store,call}=fixture(),s=store(),[one,two]=s.customers;
  one.taxNo='91000000000000001a';
  s.companies=[{id:two.companyId,name:two.company,tax:'910000000000000020'},
    {id:'unrelated',name:s.customers[2].company,tax:'910000000000000030'}];
  const snapshot=structuredClone(s.customers),read=(await call('')).body;
  assert.equal(read.supportsDirectInvoice,true);
  assert.deepEqual(read.customers.slice(0,3).map(c=>c.taxNo),['91000000000000001A','910000000000000020',undefined]);
  const doc={...invoice,titleTaxId:'910000000000000099'};
  assert.equal((await call('invoice',doc)).status,200);
  assert.deepEqual(store().customers,snapshot);assert.deepEqual(store().invoiceContracts,[]);
  const entry=store().invoiceDocs.at(-1);
  assert.deepEqual([entry.customerId,entry.title,entry.titleTaxId],[one.id,invoice.title,doc.titleTaxId]);
});

test('直接登记时，销方和云准实开标记须一致，识别结果不能代替人工核对',async()=>{
  const {call,store}=fixture(),s=store();
  s.financePartners=[{id:'PT1',name:'云准'}];
  const original=structuredClone(s);
  for(const change of [{issuer:'其他公司'},{issuer:'云准合作公司'},{issuerType:'partner'},
    {issuerType:'partner',issuer:'',partnerId:'PT1'}]){
    const r=await call('invoice',{...invoice,...change});
    assert.equal(r.body.ok,false);assert.match(r.body.error,/销方/);assert.deepEqual(store(),original);
  }
  const total=(await call('')).body.totals;
  assert.equal((await call('invoice',{...invoice,issuer:'云准医药科技（广州）有限公司'})).status,200);
  const next=(await call('')).body.totals;
  assert.equal(next.selfIssued-total.selfIssued,100);assert.equal(next.issued-total.issued,100);
  assert.equal(next.netReceived,total.netReceived);
});

test('并发导入按文件去重，原件限财务查看，上传、删除均不入账',async()=>{
  const {call,store,list}=fixture(),before=structuredClone(store()),pdf=upload();
  const readonly={...staff,canWriteFinance:false};
  const image=await createRequire(import.meta.url)('sharp')({create:{width:100,height:100,channels:3,background:'white'}}).png().toBuffer();
  const file='data:image/png;base64,'+image.toString('base64');
  const res=await Promise.all([pdf,{...pdf,name:'另存.pdf'},{name:'凭证.png',file},{name:'坏文件.pdf',file:'data:application/pdf;base64,AA=='}].map(b=>call('invoice-import',b)));
  assert.deepEqual(res.map(r=>r.status),[200,200,200,400]);
  assert.equal(res.filter(r=>r.body.duplicate).length,1);
  assert.equal(res[0].body.item.id,res[1].body.item.id);
  const rows=await list(),row=rows.find(r=>r.type==='application/pdf'),path='invoice-import/'+row.id;
  assert.equal(rows.length,2);assert.equal(row.status,'pending');assert.equal(row.fields.title,result.fields.title);
  assert.deepEqual(rows.map(r=>r.method).sort(),['ocr','text']);
  assert.deepEqual({...store(),invoiceImports:undefined},{...before,invoiceImports:undefined});
  assert.ok(!JSON.stringify([rows,res.map(r=>r.body),(await call('')).body]).includes(pdf.file.split(',')[1]));
  const original=await call(path,undefined,readonly);
  assert.equal(original.headers['content-type'],'application/pdf');assert.match(original.headers['cache-control'],/no-store/);
  assert.equal(original.bytes.toString('base64'),pdf.file.split(',')[1]);
  assert.equal((await call(path+'/page/2')).status,404);
  assert.equal((await call(path+'/page/1',undefined,staff,'DELETE')).status,405);
  for(const user of [{...staff,role:'sales'},{...staff,role:'customer'},{...staff,canReadFinance:false}]){
    assert.equal((await call('invoice-import',undefined,user)).status,403);
    assert.equal((await call(path,undefined,user)).status,403);
    assert.equal((await call(path+'/page/1',undefined,user)).status,403);
  }
  assert.equal((await call('invoice-import',pdf,readonly)).status,403);
  assert.equal((await call(path,undefined,readonly,'DELETE')).status,403);
  assert.equal((await call(path,undefined,staff,'DELETE')).status,200);
  assert.equal((await call(path)).status,404);assert.equal((await list()).length,1);
  assert.equal((await call('invoice',{...invoice,importId:row.id})).status,409);
  assert.equal(store().financeRevision,before.financeRevision);
});

test('识别不占用账本写锁；其间补录的付款不能被待匹配清单覆盖，旧入口也按水位分配',async()=>{
  const started=Promise.withResolvers(),parsed=Promise.withResolvers();
  const {call,store,list}=fixture(async()=>{started.resolve();return parsed.promise;});
  const job=call('invoice-import',upload());await started.promise;
  const receipt={at,customerId:'C01',amount:'2300.01',requestId:'payment-legacy',revision:0};
  const current=await call('advance',receipt);
  assert.equal(current.status,200);assert.equal((await call('advance',receipt)).body.replayed,true);
  parsed.resolve(result);assert.equal((await job).status,200);
  const ledger=(await call('')).body,entry=ledger.entries.find(e=>e.id===current.body.id);
  assert.deepEqual([entry.kind,entry.allocations[0].amount,entry.converted,ledger.revision],['payment',2000,300.01,1]);
  assert.equal(store().payments.at(-1).id,current.body.id);assert.equal((await list()).length,1);
});

test('匹配失败保留原票；两人同时确认只入账一次，重放按原凭据返回，保留内勤修正',async()=>{
  const {call,store,list}=fixture(),input=upload();
  const row=(await call('invoice-import',input)).body.item,request={...invoice,importId:row.id};
  const before=structuredClone(store());
  assert.equal(row.fields.taxCategory,result.fields.taxCategory);
  for(const taxCategory of [undefined,null,[],12,'','\t','技术\n服务','*技术*','＊类＊','类'.repeat(81)]){
    const failed=await call('invoice',{...request,taxCategory});
    assert.equal(failed.status,409);assert.match(failed.body.error,/税则号类别/);assert.deepEqual(store(),before);
  }
  for(const bad of [{customerId:'X'},{revision:9},{title:''},{invNo:'DEMO-20261201'},{importId:''},{invoiceImage:'bogus'}]){
    assert.equal((await call('invoice',{...request,...bad})).status,409);
    assert.deepEqual(store(),before);
  }
  const [one,two]=await Promise.all([call('invoice',request),call('invoice',{...request,requestId:'second-match'},{...staff,id:'clerk2'})]);
  assert.deepEqual([one.status,two.status],[200,409]);
  assert.equal((await call('invoice',request)).body.replayed,true);
  assert.equal((await call('invoice',{...request,taxCategory:'其他'})).status,409);
  assert.equal((await call('invoice',{...request,revision:1,invNo:'00200001',requestId:'second-match'})).status,409);
  assert.equal((await call('invoice-import/'+row.id,undefined,staff,'DELETE')).status,409);
  const [posted]=await list(),entry=(await call('')).body.entries.find(e=>e.id===one.body.id);
  assert.deepEqual([posted.status,posted.linkedId,posted.customerId,posted.fields.title],['posted',one.body.id,'C01',invoice.title]);
  assert.equal(store().invoiceImports[0].fields.taxCategory,result.fields.taxCategory);
  assert.deepEqual([entry.taxCategory,posted.fields.taxCategory,posted.fields.invoiceItem],[invoice.taxCategory,invoice.taxCategory,invoice.invoiceItem]);
  assert.deepEqual([entry.invoiceFileType,entry.invoiceFileName,entry.hasInvoiceImage],['application/pdf',input.name,true]);
  assert.equal(store().invoiceImports[0].data,undefined);assert.deepEqual(store().invoiceContracts,before.invoiceContracts);
  assert.equal(entry.invoiceContractId,undefined);
  assert.equal(store().financeRevision,1);assert.equal((await call('invoice-import',input)).body.duplicate,true);
  assert.ok(!JSON.stringify(store().financeJournal).includes(input.file.split(',')[1]));
  for(const path of ['invoice-image/'+one.body.id,'invoice-import/'+row.id]){
    const proof=await call(path);assert.equal(proof.bytes.toString('base64'),input.file.split(',')[1]);
  }
  store().invoiceDocs.find(i=>i.id===one.body.id).voided=true;
  for(const path of ['invoice-image/'+one.body.id,'invoice-import/'+row.id]){
    assert.equal((await call(path)).status,404);
    assert.equal((await call(path+'/page/1')).status,404);
  }
});

test('代收结算票只绑定原代收款，另一张继续待匹配，客户项目和实收无变化',async()=>{
  const {call,store,list}=fixture(),before=(await call('')).body;
  const a=(await call('invoice-import',upload())).body.item,b=(await call('invoice-import',upload('另一份.pdf'))).body.item;
  const body={paymentId:'HK-1208',customerId:'C02',at,amount:19000,invNo:'00130000',taxCategory:'研发和技术服务',invoiceItem:'技术服务',requestId:'match-collection',revision:0,importId:a.id};
  assert.equal((await call('collection-invoice',{...body,customerId:'C01'})).status,409);
  const saved=await call('collection-invoice',body);assert.equal(saved.status,200,saved.body.error);
  const after=(await call('')).body,bill=after.entries.find(e=>e.id===body.paymentId).collectionInvoice;
  assert.deepEqual([bill.id,bill.invoiceFileType,bill.title],[saved.body.id,'application/pdf','示例合作方甲']);
  assert.equal(bill.taxCategory,body.taxCategory);assert.equal((await list()).find(i=>i.id===a.id).fields.taxCategory,body.taxCategory);
  for(const key of ['issued','received','netReceived','paid','commission','advanceBalance'])assert.equal(after.totals[key],before.totals[key]);
  assert.equal(store().collectionInvoices.length,1);assert.equal((await list()).find(i=>i.id===b.id).status,'pending');
  assert.equal((await call('invoice',{...invoice,importId:b.id,invNo:body.invNo,revision:1})).status,409);
  assert.equal((await list()).find(i=>i.id===b.id).status,'pending');
});
