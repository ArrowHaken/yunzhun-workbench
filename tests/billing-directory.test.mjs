import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {demo} from './preview.mjs';

const taxA='A000000000000001',taxB='B000000000000002',taxC='C000000000000003';
const category='研发和技术服务';
const unit={id:'U1',name:'虚构单位甲',tax:taxA};
const teacher={id:'C01',name:'甲老师',companyId:unit.id,company:unit.name};
function order(c){
  return {id:'order-'+c.id,no:'PO-'+c.id,customerId:c.id,customerName:c.name,companyId:c.companyId,companyName:c.company,
    at:'2026-12-01',actualStartedAt:'2026-12-02',salesId:'seller',data:{salesname:'测试销售'},
    sign:{signedAt:'2026-12-03',snapshot:{customerId:c.id,total:1000,quantity:1,unitPrice:1000,serviceType:'测序服务'}}};
}

// 走预览宿主的真实档案和财务路由。每个用例独享随机回环端口和内存账本。
async function fixture(t,seed={}){
  let store=structuredClone({companies:[],customers:[],groups:[],orders:[],intakes:[],contracts:[],invoiceContracts:[],
    invoiceDocs:[],payments:[],...seed}),tail=Promise.resolve(),seq=0;
  const server=demo({accounts:true,persistence:{readStore:()=>store,writeStore:s=>{store=s;},serial:fn=>tail=tail.then(fn,fn)}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base=`http://127.0.0.1:${server.address().port}/staff/api/`;
  async function api(path,body,method=body?'POST':'GET',status=200){
    const res=await fetch(base+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,`${method} ${path}: ${res.status} ${data.error || ''}`);
    assert.equal(data.ok,status===200);return data;
  }
  const ledger=()=>api('settlement');
  async function post(action,body,status=200){
    const {revision}=await ledger();
    return api('settlement/'+action,{revision,requestId:'billing-'+(++seq),at:'2026-12-17',...body},'POST',status);
  }
  return {api,ledger,post,get store(){return store;}};
}

function byId(rows,id){
  const row=rows.find(c=>c.id===id);assert.ok(row,`缺少记录 ${id}`);return row;
}
function noContactTax(c){
  for(const key of ['tax','taxNo','taxNoOptions'])assert.ok(!(key in c),`联系人 ${c.id} 不应返回 ${key}`);
}
function direct(c,invNo,amount=100){
  return {customerId:c.id,issuerType:'self',issuer:'云准',title:c.company || c.name,titleTaxId:c.taxNo,
    invNo,amount,taxCategory:category};
}

test('两位老师共用单位税号；改号后旧表单失效，原发票和入账凭据不变',async t=>{
  const f=await fixture(t),{api,ledger,post}=f;
  const {company}=await api('companies',{name:unit.name,tax:taxA});
  const {customer:a}=await api('ct/customer',{companyId:company.id,name:'甲老师'});
  const {customer:b}=await api('ct/customer',{companyId:company.id,name:'乙老师',taxNo:taxC});
  [a,b,...f.store.customers,...(await api('ct/list')).customers].forEach(noContactTax);
  const before=await ledger();
  for(const id of [a.id,b.id])assert.equal(byId(before.customers,id).taxNo,taxA);
  const {id}=await post('invoice',direct(byId(before.customers,a.id),'FP-01'));
  const saved=await ledger(),oldDoc=structuredClone(f.store.invoiceDocs),journal=structuredClone(f.store.financeJournal);
  const stale={...direct(byId(saved.customers,b.id),'FP-02'),revision:saved.revision};
  await api('companies/'+company.id,{tax:taxB},'PUT');
  const current=await ledger();assert.ok(current.revision>saved.revision);
  for(const cid of [a.id,b.id])assert.equal(byId(current.customers,cid).taxNo,taxB);
  assert.equal(byId(current.entries,id).titleTaxId,taxA);
  assert.match((await post('invoice',stale,409)).error,/更新|刷新/);
  assert.deepEqual(f.store.invoiceDocs,oldDoc);assert.deepEqual(f.store.financeJournal,journal);
  await post('invoice',direct(byId(current.customers,b.id),'FP-02'));
  assert.deepEqual(f.store.invoiceDocs.map(d=>[d.customerId,d.title,d.titleTaxId]),[[a.id,unit.name,taxA],[b.id,unit.name,taxB]]);
  assert.deepEqual(f.store.invoiceContracts,[]);f.store.customers.forEach(noContactTax);
});

test('个人和旧个人档不带税号；个人抬头开票不借用旧联系人税号或信用代码',async t=>{
  const {api,ledger,post}=await fixture(t,{companies:[{id:'old',name:'个人乙',type:'个人',tax:taxA,code:taxB}],
    customers:[{id:'old-person',companyId:'old',company:'',name:'个人乙',taxNo:taxC}]});
  const {customer}=await api('ct/customer',{kind:'personal',name:'个人甲'});noContactTax(customer);
  await api('companies/'+customer.companyId,{tax:taxA},'PUT',400);
  const {companies}=await api('companies');
  for(const co of companies){
    assert.equal(co.kind,'personal');assert.ok(!co.tax && !co.taxNo && !co.taxNoOptions?.length);
  }
  (await api('ct/list')).customers.forEach(noContactTax);
  const {customers}=await ledger();
  for(const id of [customer.id,'old-person']){
    const person=byId(customers,id);assert.equal(person.personal,true);assert.equal(person.taxNo,undefined);
  }
  const {id}=await post('invoice',direct(byId(customers,customer.id),'FP-PERSON'));
  const doc=byId((await ledger()).entries,id);
  assert.equal(doc.title,customer.name);assert.ok(!doc.titleTaxId);
});

test('同名老师、同名单位和同名报销组按编号隔离；归属有歧义时不猜税号',async t=>{
  const companies=[unit,{...unit,id:'U2',tax:taxB}];
  const groups=companies.map((co,i)=>({id:'G'+i,name:'联合组',companyId:co.id}));
  const members=companies.map((co,i)=>({...teacher,id:'teacher-'+i,companyId:co.id,groupId:groups[i].id,groupName:groups[i].name}));
  const {ledger,post,api}=await fixture(t,{companies,groups,orders:members.map(order),
    customers:[...members,{id:'unassigned',name:teacher.name,company:unit.name}]});
  const move=i=>({customerId:members[i].id,projectId:'order-'+members[i].id,targetGroupId:groups[i].id,reason:'课题经费报销'});
  await post('reassign',{...move(0),targetGroupId:groups[1].id},409);
  for(const i of [0,1])await post('reassign',move(i));
  async function check(firstTax){
    const {customers}=await ledger();assert.equal(byId(customers,'unassigned').taxNo,undefined);
    for(const i of [0,1]){
      for(const id of [members[i].id,'group:'+groups[i].id]){
        const c=byId(customers,id);assert.deepEqual([c.companyId,c.taxNo],[companies[i].id,i?taxB:firstTax]);
      }
    }
    return customers;
  }
  const defaults=await check(taxA);
  await post('invoice',direct(byId(defaults,'group:G1'),'FP-GROUP'));
  await api('companies/U1',{tax:taxC},'PUT');await check(taxC);
  const {rows,entries}=await ledger();assert.equal(entries[0].titleTaxId,taxB);
  assert.deepEqual(members.map(c=>byId(rows,'order-'+c.id).invoiced),[0,100]);
});

test('单位改名改号后，已有报销组和老师的开票默认值同步更新，历史票仍为原名称和原税号',async t=>{
  const {api,ledger,post}=await fixture(t,{companies:[unit],customers:[teacher],orders:[order(teacher)],
    groups:[{id:'team',companyId:unit.id,name:'报销组'}]});
  await post('reassign',{customerId:teacher.id,projectId:'order-'+teacher.id,targetGroupId:'team',reason:'课题经费报销'});
  const group=byId((await ledger()).customers,'group:team');
  const {id}=await post('invoice',direct(group,'FP-ORIGINAL'));
  const name='虚构单位甲更名后';
  await api('companies/'+unit.id,{name,tax:taxB},'PUT');
  const {customers,entries}=await ledger(),original=byId(entries,id);
  assert.deepEqual([original.title,original.titleTaxId],[unit.name,taxA]);
  for(const cid of [teacher.id,group.id]){
    const c=byId(customers,cid);
    assert.deepEqual([c.companyId,c.company,c.taxNo],[unit.id,name,taxB],`${cid} 的默认购方和税号应同时取自当前单位`);
  }
});

test('旧税号冲突仅供单位核对，明确清空后不再从旧联系人、信用代码或历史发票恢复',async t=>{
  const {api,ledger}=await fixture(t,{companies:[{id:unit.id,name:unit.name,code:taxC}],
    customers:[{...teacher,taxNo:taxA},{...teacher,id:'C02',name:'乙老师',taxNo:taxB}],
    invoiceDocs:[{id:'old',customerId:teacher.id,amount:20,at:'2026-12-11',invNo:'OLD',title:unit.name,titleTaxId:taxA}]});
  const taxes=async()=> (await ledger()).customers.map(c=>c.taxNo);
  assert.deepEqual(await taxes(),[undefined,undefined]);
  (await api('ct/list')).customers.forEach(noContactTax);
  await api('companies/U1',{tax:taxB},'PUT');assert.deepEqual(await taxes(),[taxB,taxB]);
  await api('companies/U1',{tax:''},'PUT');assert.deepEqual(await taxes(),[undefined,undefined]);
  assert.equal(byId((await ledger()).entries,'old').titleTaxId,taxA);
});

test('新增购方只建单位；直开计实开和项目，代开只计项目，代收结算只计实开且不改变提成',async t=>{
  const partner={id:'partner',name:'虚构代收单位',taxNo:taxB};
  const other={id:'other',name:'虚构第三方单位',taxNo:'D000000000000004'};
  // 从识别后的待匹配状态开始，使用合成的单像素 PNG，不调用 OCR。
  const pending={id:'import-1',name:'结算票.png',type:'image/png',pages:1,status:'pending',
    data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    fields:{issuer:'云准',title:partner.name,titleTaxId:taxB,invNo:'FP-COLLECT',amount:'392.00',at:'2026-12-17',taxCategory:category}};
  const f=await fixture(t,{companies:[unit],customers:[teacher],orders:[order(teacher)],financePartners:[partner,other],invoiceImports:[pending]});
  const {api,ledger,post}=f;
  async function rejectThirdPartyTax(action,body){
    const saved=structuredClone(f.store);
    const result=await post(action,{...body,issuerTaxId:other.taxNo},409);
    assert.match(result.error,/销方税号.*合作方/);
    assert.deepEqual(f.store,saved,`${action} 拒绝第三方销方税号后，原账、档案和导入原件均应不变`);
  }
  const buyer='虚构代付单位',self={...direct(teacher,'FP-SELF',600),title:buyer,titleTaxId:taxC,createBuyer:true};
  await rejectThirdPartyTax('invoice',self);
  await post('invoice',self);
  assert.equal((await api('companies')).companies.find(c=>c.name===buyer).tax,taxC);
  assert.deepEqual(f.store.customers,[teacher]);assert.equal(byId((await ledger()).customers,teacher.id).taxNo,taxA);
  await post('invoice',{customerId:teacher.id,issuerType:'partner',partnerId:partner.id,title:unit.name,titleTaxId:taxA,
    amount:400,invNo:'FP-PARTNER',taxCategory:category});
  const {id:paymentId}=await post('payment',{customerId:teacher.id,amount:400,channel:'agency',partnerId:partner.id,evidence:'PAY-01'});
  const before=await ledger();assert.deepEqual([before.totals.issued,before.totals.selfIssued],[1000,600]);
  const bill={customerId:teacher.id,paymentId,amount:392,titleTaxId:partner.taxNo,invNo:'FP-COLLECT',taxCategory:category};
  await post('collection-invoice',{...bill,importId:pending.id,titleTaxId:taxA},409);
  assert.deepEqual(f.store.invoiceImports,[pending]);assert.deepEqual(await ledger(),before);
  const matched={...bill,importId:pending.id};
  await rejectThirdPartyTax('collection-invoice',matched);
  const {id}=await post('collection-invoice',matched);
  const imported=byId((await api('settlement/invoice-import')).items,pending.id);
  assert.deepEqual([imported.status,imported.action,imported.linkedId,imported.fields.titleTaxId],['posted','collection-invoice',id,taxB]);
  await post('collection-invoice',{...bill,invNo:'FP-REPEAT'},409);
  const after=await ledger(),d=byId(after.entries,paymentId).collectionInvoice;
  assert.deepEqual([d.id,d.paymentId,d.title,d.titleTaxId],[id,paymentId,partner.name,taxB]);
  assert.deepEqual([after.totals.issued,after.totals.invoiced,after.totals.selfIssued,after.totals.collectionIssued],[1000,1000,992,392]);
  assert.equal(after.rows[0].invoiced,1000);assert.deepEqual(after.allocations,before.allocations);
  assert.ok(before.commissions.items.length);assert.deepEqual(after.commissions,before.commissions);
  for(const doc of [...f.store.invoiceDocs,...f.store.collectionInvoices])assert.ok(!doc.invoiceItem && !doc.evidence && !doc.invoiceContractId);
});
