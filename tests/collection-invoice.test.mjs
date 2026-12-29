import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {book,financeAlerts,record,workbook} from '../yunzhun-staff-desk/finance.mjs';

const staff={id:'staff',name:'内勤',canWriteFinance:true};
const invoice={amount:40000,issuerType:'partner',partnerId:'p',title:'代付单位',taxCategory:'研发和技术服务',invoiceItem:'技术服务',invNo:'FP-40'};
const cash={amount:40000,channel:'agency',partnerId:'p',evidence:'DS-40'};
const bill={amount:39000,taxCategory:'咨询服务费',invNo:'YZ-39'};
function setup(){
  const s={customers:[{id:'a',name:'客户甲',companyId:'org'},{id:'b',name:'客户乙'}],financePartners:[{id:'p',name:'代收公司'}],
    orders:[15000,25000].map((total,i)=>({id:'o'+i,no:'PO-'+i,customerId:'a',salesId:'sales',at:'2026-01-0'+(1+i),
      actualStartedAt:'2026-01-03',sign:{signedAt:'2026-01-04',snapshot:{total}}}))};
  const source=()=>s.orders.map(o=>({orderId:o.id,serviceType:'技术服务'}));
  const post=(action,data,user=staff)=>record(s,source,action,{customerId:'a',at:'2026-01-10',revision:s.financeRevision || 0,
    requestId:'request-'+(s.financeRevision || 0),...data},user,new Date('2026-12-20'));
  return {s,post,read:()=>book(s,source())};
}

test('项目代开四万，云准开结算票三万九；客户、购方和代收方独立，转回不重算提成',async()=>{
  const {s,post,read}=setup();
  post('invoice',invoice);
  assert.equal(read().entries[0].invoiceDue,40000);
  const {id:paymentId}=post('payment',cash),before=read();
  assert.equal(before.totals.invoicedUnpaid,0);
  assert.equal(before.totals.agencyDue,40000);
  const command={...bill,paymentId,requestId:'collection-39',revision:2};
  const saved=post('collection-invoice',command);
  assert.deepEqual(post('collection-invoice',command),{...saved,replayed:true});
  assert.equal(s.invoiceDocs.length,1);assert.equal(s.collectionInvoices.length,1);
  assert.equal(s.invoiceContracts,undefined);
  for(const d of [...s.invoiceDocs,...s.collectionInvoices])assert.ok(!d.invoiceContractId && !d.invContractNo && !d.invoiceContractSnapshot);
  const b=read(),d=b.entries.find(r=>r.id===paymentId).collectionInvoice;
  assert.deepEqual([d.title,d.issuer,d.customerName,d.invoiceDue],['代收公司','云准','客户甲',39000]);
  for(const row of [b.entries.find(r=>r.id===paymentId),b.clients.find(c=>c.customerId==='a'),b.companies.find(c=>c.customerIds.includes('a')),b.totals])
    assert.deepEqual([row.agencyDue,row.agencyPending,row.agencyFee],[39000,40000,0]);
  assert.deepEqual([b.totals.issued,b.totals.invoiced,b.totals.paid,b.totals.selfIssued,b.totals.collectionDue,b.totals.netReceived,b.totals.preissued],
    [40000,40000,40000,39000,39000,0,0]);
  assert.deepEqual(b.allocations,before.allocations);assert.deepEqual(b.commissions,before.commissions);
  assert.deepEqual(b.rows.map(r=>[r.invoiced,r.paid]),[[25000,25000],[15000,15000]]);
  assert.deepEqual(financeAlerts(b,'2026-03-01').map(r=>[r.code,r.amount,r.target]),[['collection_due',39000,'代收公司']]);
  const ExcelJS=createRequire(import.meta.url)('exceljs'),wb=new ExcelJS.Workbook();
  await wb.xlsx.load(await workbook(b,ExcelJS));
  assert.equal(wb.getWorksheet('已开票未回款').rowCount,2);
  const sheet=wb.getWorksheet('票款流水'),cols=sheet.getRow(1).values;
  const payment=sheet.getRows(2,2).find(row=>row.values.includes(paymentId));
  const project=sheet.getRows(2,2).find(row=>row.values.includes(invoice.invNo));
  assert.equal(project.getCell(cols.indexOf('税则号类别')).value,invoice.taxCategory);
  for(const name of ['代收结算票','已开票未回款']){
    const ws=wb.getWorksheet(name),headers=ws.getRow(1).values;
    assert.equal(ws.getRow(2).getCell(headers.indexOf('税则号类别')).value,bill.taxCategory);
    assert.ok(!headers.includes('票面项目') && !cols.includes('票面项目'));
  }
  assert.deepEqual(['待转回','未结毛额（含待确认损耗）'].map(name=>payment.getCell(cols.indexOf(name)).value),[39000,40000]);
  assert.match(wb.getWorksheet('代收结算票').getRow(2).values.join(' '),/YZ-39 云准 代收公司.*39000 39000/);
  post('transfer',{paymentId,at:'2026-02-11',amount:39000,transferMode:'settle'});
  const final=read();assert.deepEqual(final.commissions,before.commissions);
  assert.deepEqual([final.totals.netReceived,final.totals.agencyFee,final.totals.agencyPending,final.totals.collectionDue],[39000,1000,0,0]);
  assert.deepEqual(financeAlerts(final,'2026-03-12'),[]);
});

test('拒绝跨客户、直收、改写购销方、超额、重复发票及跨用途合同，失败不写入',()=>{
  const {s,post}=setup();
  const direct=post('payment',{amount:1}),{id:paymentId}=post('payment',cash);
  const check=(action,data,user)=>{const before=structuredClone(s);assert.throws(()=>post(action,data,user));assert.deepEqual(s,before);};
  for(const bad of [{customerId:'b'},{paymentId:direct.id},{paymentId:'missing'},{amount:40000.01},{amount:0},{title:'其他购方'},
    {invNo:''},{taxCategory:undefined},{taxCategory:'  '},{issuerType:'partner'},{partnerId:'p'},{revision:1},{invoiceContractId:'bad'},{at:'2027-01-01'}])
    check('collection-invoice',{...bill,paymentId,...bad});
  check('collection-invoice',{...bill,paymentId},{id:'readonly'});
  post('collection-invoice',{...bill,paymentId});
  check('collection-invoice',{...bill,paymentId,invNo:'YZ-02'});
  const self={...invoice,partnerId:'',issuer:'云准',issuerType:'self',amount:39000,title:'代收公司'};
  check('invoice',{...self,invNo:'yz-39'});check('invoice',{...self,paymentId});
  s.invoiceContracts=[{id:'historical',customerId:'a',title:self.title,purpose:'collection'}];
  check('invoice',{...self,invoiceContractId:'historical'});
});

test('同一客户多票部分付款，代收方分次转回和后补票均只冲对应原流水',()=>{
  const {post,read}=setup();
  post('invoice',{...invoice,amount:17000});post('invoice',{...invoice,amount:23000,at:'2026-01-11',invNo:'FP-2'});
  const {id:paymentId}=post('payment',{...cash,amount:20000});
  const due=()=>read().entries.filter(r=>r.kind==='invoice').map(r=>[r.invNo,r.invoiceDue]);
  assert.deepEqual(due(),[['FP-2',20000],['FP-40',0]]);
  post('collection-invoice',{...bill,amount:19000,paymentId});
  post('transfer',{paymentId,amount:8000,transferMode:'partial'});
  assert.deepEqual([read().totals.collectionDue,read().totals.agencyDue,read().totals.agencyPending],[11000,11000,12000]);
  const other=post('advance',{...cash,amount:3000,transferAt:'2026-01-12',transferAmount:2900,transferMode:'settle'});
  post('collection-invoice',{...bill,amount:2900,paymentId:other.id,invoiceContractNo:'',invNo:'YZ-2'});
  assert.equal(read().totals.collectionDue,11000);assert.equal(read().totals.selfIssued,21900);
  post('transfer',{paymentId,amount:11000,transferMode:'settle'});
  assert.equal(read().totals.collectionDue,0);assert.equal(read().totals.agencyFee,1100);
  assert.deepEqual(due(),[['FP-2',20000],['FP-40',0]]);
});

test('结算票未收齐不能冲成损耗，不允许超收，补票与已结清实收一致',()=>{
  const {s,post,read}=setup(),{id:paymentId}=post('payment',cash);
  post('collection-invoice',{...bill,paymentId});
  post('transfer',{paymentId,amount:10000,transferMode:'partial'});
  const before=structuredClone(s);
  for(const bad of [{amount:28999,transferMode:'settle'},{amount:29001,transferMode:'partial'},
    {amount:0,transferMode:'feeOnly'},{amount:15000,fee:1001,reason:'凭据'}]){
    assert.throws(()=>post('transfer',{paymentId,...bad}),/结算票/);assert.deepEqual(s,before);
  }
  post('transfer',{paymentId,amount:29000,transferMode:'partial'});
  assert.deepEqual([read().totals.agencyDue,read().totals.agencyFee,read().totals.agencyPending],[0,0,1000]);
  post('transfer',{paymentId,amount:0,transferMode:'feeOnly'});
  assert.deepEqual([read().totals.agencyFee,read().totals.agencyPending],[1000,0]);
  const other=post('payment',{...cash,transferAmount:39000,transferAt:'2026-01-11',transferMode:'settle'});
  const later={...bill,paymentId:other.id,invoiceContractNo:'',invNo:'YZ-39001'};
  for(const amount of [38999.99,39000.01])assert.throws(()=>post('collection-invoice',{...later,amount}),/结算票/);
  post('collection-invoice',later);
  assert.deepEqual([read().totals.collectionDue,read().totals.netReceived,read().totals.agencyFee],[0,78000,2000]);
});
