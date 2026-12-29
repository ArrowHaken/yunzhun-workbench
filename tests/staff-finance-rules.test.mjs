import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {book,record,workbook} from '../yunzhun-staff-desk/finance.mjs';
import {fen} from '../yunzhun-staff-desk/settlement.mjs';

const staff={id:'clerk',name:'财务甲',canWriteFinance:true,canReassignFinance:true};
const source=s=>s.orders.map(o=>({orderId:o.id}));
const read=s=>book(s,source(s));
const post=(s,action,body,viewer=staff)=>record(s,source,action,{revision:s.financeRevision || 0,
  requestId:'request-'+(s.financeRevision || 0),at:'2026-12-15',customerId:'a',...body},viewer,new Date('2026-12-24'));
const move={projectId:'p',targetGroupId:'g',reason:'改用课题经费'};
const invoice={invNo:'FP-1',title:'甲单位',taxCategory:'研发和技术服务',invoiceItem:'技术服务',issuerType:'self',issuer:'云准',amount:100};
function example(){
  const customer={name:'甲老师',companyId:'u',company:'甲单位',groupId:'g'};
  return {customers:[{...customer,id:'a'},{...customer,id:'b',name:'乙老师'}],
    groups:[{id:'g',companyId:'u',name:'一组'},{id:'x',companyId:'other',name:'一组'}],
    orders:[{id:'p',no:'PO-1',at:'2026-12-01',customerId:'a',customerName:customer.name,companyId:'u',salesId:'s',
      actualStartedAt:'2026-12-01',data:{salesname:'销售甲'},sign:{signedAt:'2026-12-02',snapshot:{total:1000,serviceType:'普通测序',quantity:2,unitPrice:500}}}]};
}

test('混合签单按签认分项分摊减款至分；订单、回款和提成均不拆单',()=>{
  const s=example();
  s.orders[0].sign.snapshot={total:1000,serviceType:'纯生信',items:[
    {category:'分析',serviceType:'基础分析',quantity:5,unitPrice:60,total:300},
    {category:'实验',serviceType:'建库',quantity:6,unitPrice:100,total:600},
    {category:'测序',serviceType:'加测',quantity:1.25,unit:'G',unitPrice:80,total:100}]};
  const original=structuredClone(s.orders);
  post(s,'adjustment',{projectId:'p',amount:0.05,reason:'折让'});
  post(s,'payment',{amount:300});
  const b=read(s),p=b.rows[0],items=p.serviceItems;
  assert.deepEqual(items.map(i=>[i.category,i.quantity,i.actualIncome]),[['分析',5,299.99],['实验',6,599.97],['测序',1.25,99.99]]);
  assert.equal(items.reduce((n,i)=>n+fen(i.actualIncome),0),fen(p.actualIncome));
  assert.equal(items[2].unit,'G');assert.equal(p.execQty,null);
  assert.deepEqual([b.companies[0].count,b.totals.actualIncome,b.totals.paid,b.commissions.items.length],[1,999.95,300,1]);
  assert.deepEqual([b.commissions.items[0].estimate,b.commissions.items[0].rate],[10.5,3.5]);
  assert.equal(b.groups[0].serviceType,'基础分析、建库、加测');
  assert.deepEqual(s.orders,original);
});

test('旧签单、独立分析与加测各自分类，未签和作废不计，不向母单写入',()=>{
  const s=example(),parent=s.orders[0];
  const child=(id,kind,actualStartedAt)=>({...parent,id,no:'PO-'+id,parentOrderId:'p',serviceKind:kind,actualStartedAt,
    sign:{signedAt:'2026-12-05',snapshot:{total:100,serviceType:'技术服务'}}});
  s.orders.push(child('a','analysis',''),child('e','extra',parent.actualStartedAt),
    {...parent,id:'unsigned',sign:null},{...parent,id:'v',voided:true});
  const original=structuredClone(s.orders);
  post(s,'payment',{amount:1200});
  const b=read(s),items=Object.fromEntries(b.commissions.items.map(i=>[i.orderId,i]));
  assert.deepEqual(Object.fromEntries(b.rows.map(r=>[r.id,r.serviceItems[0].category])),{p:'测序',a:'分析',e:'测序'});
  assert.deepEqual([b.totals.actualIncome,items.p.estimate,items.a.estimate,items.e.estimate,items.e.actualStartedAt],[1200,35,5,3.5,'2026-12-01']);
  assert.deepEqual(s.orders,original);
});

test('分项合计异常不虚增项目，保留签认原额并单列待核',()=>{
  const s=example();s.orders[0].sign.snapshot.items=[{category:'分析',serviceType:'数据分析',quantity:1,unitPrice:1,total:1}];
  const b=read(s);assert.equal(b.rows[0].serviceItems[0].category,'待核对');
  assert.equal(b.totals.actualIncome,1000);assert.match(b.review[0].reason,/签认服务明细/);
});

test('随项目票新增购方只建单位：查重、权限、重试与客户分配相互独立',()=>{
  const s=example(),clerk={...staff,role:'staff'};
  s.financePartners=[{id:'other',name:'合作单位',taxNo:'A000000000000001'}];
  const body={...invoice,invoiceItem:undefined,title:'另行支付单位',titleTaxId:'x000000000000123',createBuyer:true,requestId:'new-buyer',revision:0};
  const before=structuredClone(s);
  for(const change of [{title:'甲单位'},{title:'合作 单位'},{titleTaxId:'a000000000000001'},{titleTaxId:''},{titleTaxId:'123'}]){
    assert.throws(()=>post(s,'invoice',{...body,...change},clerk),/税号|已建档/);assert.deepEqual(s,before);
  }
  assert.throws(()=>post(s,'invoice',body,{...staff,role:'sales'}),/内勤/);
  assert.throws(()=>post(s,'invoice',{...body,autoInvoiceContract:true},clerk),/内勤/);
  const first=post(s,'invoice',body,clerk);assert.equal(post(s,'invoice',body,clerk).id,first.id);
  assert.equal(s.companies.length,1);assert.equal(s.directoryRevision,1);assert.equal(s.financeRevision,1);
  assert.deepEqual([s.companies[0].name,s.companies[0].tax],[body.title,'X000000000000123']);
  assert.deepEqual(s.customers,before.customers);assert.deepEqual(s.orders,before.orders);
  assert.equal(s.invoiceDocs[0].customerId,'a');assert.equal(read(s).clients.find(c=>c.customerId==='a').issued,100);
  assert.ok(!('invoiceItem' in s.invoiceDocs[0]) && !('evidence' in s.invoiceDocs[0]));
  const saved=structuredClone(s);
  assert.throws(()=>post(s,'invoice',{...body,invNo:'FP-2',requestId:'dup-buyer',revision:1},clerk),/已建档/);
  assert.deepEqual(s,saved);
});

test('旧版显式关联合同仍校验合同及剩余额度；老票保留，失败不写半笔',()=>{
  const s=example();s.invoiceDocs=[{id:'old',customerId:'a',amount:20,invNo:'OLD',at:'2026-12-10'}];
  s.invoiceContracts=[{id:'other',customerId:'b',title:'甲单位'},{id:'bad',customerId:'a',title:'甲单位',voided:true}];
  const original=structuredClone(s);
  for(const option of [{invoiceContractId:'missing'},{invoiceContractId:'bad'},{invoiceContractId:'other'},
    {invoiceContractId:'bad',autoInvoiceContract:true},{autoInvoiceContract:true,invoiceContractTotal:99.99}]){
    assert.throws(()=>post(s,'invoice',{...invoice,...option}),/合同/);assert.deepEqual(s,original);
  }
  const body={...invoice,autoInvoiceContract:true,invoiceContractNo:'KP-1',invoiceContractTotal:100.01,requestId:'open-doc-1',revision:0};
  const first=post(s,'invoice',body);assert.equal(post(s,'invoice',body).id,first.id);
  const ic=s.invoiceContracts.at(-1);assert.equal(ic.at,'2026-12-15');assert.equal(s.invoiceDocs[1].invoiceContractId,ic.id);
  assert.equal(s.invoiceDocs[1].invoiceContractSnapshot.total,100.01);
  const second={...invoice,invNo:'FP-2',invoiceContractId:ic.id,amount:0.01};
  for(const option of [{amount:0.02},{title:'其他抬头'},{customerId:'b'},{issuer:'另一个开票方'},{invNo:'OLD'}])
    assert.throws(()=>post(s,'invoice',{...second,...option}),/合同|登记/);
  assert.throws(()=>post(s,'invoice',{...body,revision:1,requestId:'open-doc-2',invNo:'FP-2'}),/重复/);
  post(s,'invoice',second);
  assert.throws(()=>post(s,'invoice',{...second,invNo:'FP-3'}),/余额/);
  assert.deepEqual(s.invoiceDocs[0],original.invoiceDocs[0]);assert.equal(s.invoiceContracts.length,3);
  assert.equal(read(s).totals.issued,120.01);assert.equal(s.financeRevision,2);
});

test('旧版没有类别的原请求可以重放，不能用新请求漏填或补改原票',()=>{
  const s=example(),request={...invoice,autoInvoiceContract:true,requestId:'old-bill',revision:0};
  const {id}=post(s,'invoice',request);
  delete s.financeJournal[0].command.taxCategory;delete s.invoiceDocs[0].taxCategory;
  const original=structuredClone(s);
  assert.deepEqual(post(s,'invoice',{...request,taxCategory:undefined}),{id,replayed:true});
  assert.throws(()=>post(s,'invoice',request),/请求编号/);
  assert.throws(()=>post(s,'invoice',{...request,requestId:'new-bill',taxCategory:undefined,revision:1}),/税则号类别/);
  assert.deepEqual(s,original);
});

test('改挂只允许本单位有效组，原件不改，可改回；跨单位、临时客户、预留和明确关联票款均拒绝',()=>{
  const s=example();s.customers[1].pending=true;
  assert.throws(()=>post(s,'reassign',move,{...staff,canReassignFinance:false}),/权限/);
  for(const body of [{targetGroupId:'x'},{targetGroupId:'missing'},{targetId:'b'},{targetGroupId:'',targetId:'b'},{reason:''}])
    assert.throws(()=>post(s,'reassign',{...move,...body}),/归属|同一单位/);
  for(const [field,event] of [['advances',{at:'2026-12-01'}],['payments',{at:'2026-12-12'}],
    ['invoiceDocs',{at:'2026-12-12'}],['payments',{customerId:'b',orderId:'p',at:'2026-12-12'}]]){
    const linked={...s,[field]:[{customerId:'a',amount:1,id:'ref',...event}]};
    assert.throws(()=>post(linked,'reassign',move),/未分配/);assert.equal(linked.billingAssignments,undefined);
  }
  const initial=structuredClone(s.orders);post(s,'reassign',move);
  post(s,'reassign',{customerId:'group:g',targetId:'a',projectId:'p',reason:'恢复个人报销'});
  const b=read(s);assert.deepEqual(b.rows[0].billingHistory.map(h=>[h.from,h.to,h.by]),[['a','group:g','财务甲'],['group:g','a','财务甲']]);
  assert.equal(b.rows[0].customerId,'a');assert.deepEqual(s.orders,initial);
});

test('报销组独立收款和开票，保留原销售、下单人及导出凭据；组和老师不串账',async()=>{
  const s=example(),original=structuredClone(s.orders);
  post(s,'reassign',move);
  const cid='group:g';
  assert.throws(()=>post(s,'opening',{at:'2026-11-30',rows:[{customerId:cid,count:1,amount:50,paid:0,issued:0,advance:0}]}),/客户编号/);
  post(s,'advance',{customerId:'a',amount:50});
  post(s,'invoice',{...invoice,customerId:cid,autoInvoiceContract:true});
  assert.throws(()=>post(s,'reassign',{customerId:cid,projectId:'p',targetId:'a',reason:'恢复'}),/未分配/);
  post(s,'payment',{customerId:cid,amount:200});
  const b=read(s),p=b.rows[0],org=b.companies[0];
  assert.deepEqual([org.billingGroupCount,org.count,org.actualIncome,org.issued,org.paid,org.tailUnpaid,org.availableAdvance],[1,1,1000,100,200,800,50]);
  assert.deepEqual([p.customerId,p.originalCustomerId,p.originalCustomerName,p.sales,p.billingGroupName],[cid,'a','甲老师','销售甲','一组']);
  assert.equal(b.clients.find(c=>c.customerId===cid).availableAdvance,0);
  assert.deepEqual([b.commissions.items[0].salesId,b.commissions.items[0].estimate],['s',7]);
  assert.equal(s.invoiceContracts[0].billingGroupId,'g');assert.deepEqual(s.orders,original);assert.equal(s.customers.length,2);
  const excel=createRequire(import.meta.url)('exceljs'),wb=new excel.Workbook();
  await wb.xlsx.load(await workbook(b,excel));
  const line=name=>wb.getWorksheet(name).getRow(2).values.join(' ');
  assert.match(line('项目表'),/甲老师.*一组.*测序服务/);assert.match(line('改挂与减款历史'),/财务甲.*改用课题经费/);
  assert.match(wb.getWorksheet('票款流水').getSheetValues().flat().join(' '),/KP-20261215/);
});
