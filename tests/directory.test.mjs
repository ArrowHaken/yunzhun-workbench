import test from 'node:test';
import assert from 'node:assert/strict';
import {companyTaxIndex,handleDirectory} from '../demo/directory.mjs';

const staff={role:'staff',name:'内勤甲'};
const taxA='91000000000000001A',taxB='91000000000000002B';
function noTax(customer){
  for(const key of ['taxNo','tax','taxNoOptions','legacyTaxNos','taxCleared'])assert.ok(!Object.hasOwn(customer,key),key);
}
async function unit(f,id){return (await f.request('GET','companies')).companies.find(co=>co.id===id);}
function fixture(extra={}){
  let store={customers:[
    {id:'C1',name:'陈老师',company:'甲单位',groupName:'甲组',code:'CODE01',note:'旧档案'},
    {id:'C2',name:'陈老师',company:'乙单位',companyId:'U2',code:'CODE02'},
    {id:'C3',name:'吴老师',company:'甲单位',code:'CODE03'}
  ],orders:[{id:'O1',customerId:'C1',companyId:'C1',sign:{snapshot:{customerId:'C1',total:3800}}}],
  seals:{companySeal:'留存公章'},commissionReviews:[{id:'R1',status:'confirmed',customerId:'C1'}],
  commissionLocks:{'2026-11':{by:'财务'}},financeRevision:4,financeJournal:[],...extra};
  let writes=0;
  async function request(method,path,body,options={}){
    let status,data;
    const handled=await handleDirectory({method,headers:options.headers},{},'/api/'+path,options.viewer || staff,{
      readStore:()=>store,writeStore:next=>{store=next;writes++;},readBody:async()=>options.raw ?? JSON.stringify(body),
      json:(_,code,value)=>{status=code;data=value;}
    });
    return {handled,status,...data};
  }
  return {request,get store(){return store;},get writes(){return writes;}};
}

test('旧单位按完整单位名归档，保留不同单位的同名客户；读接口无写入',async()=>{
  const f=fixture(),before=structuredClone(f.store);
  const result=await f.request('GET','companies');
  assert.equal(result.handled,true);assert.equal(result.directoryRevision,0);
  assert.deepEqual(result.companies.map(c=>[c.id,c.name,c.orderCount]),[['C1','甲单位',1],['U2','乙单位',0]]);
  assert.deepEqual((await f.request('GET','groups')).groups.map(g=>[g.id,g.companyId]),[['demo-group-C1','C1']]);
  assert.equal(f.writes,0);assert.deepEqual(f.store,before);
});

test('同名单位按编号区分，无编号且有歧义的客户等待指定，组别和订单不串档',async()=>{
  const f=fixture({customers:[
    {id:'C0',name:'待分配',company:'同名单位',taxNo:taxA},
    {id:'C1',name:'陈老师',companyId:'A',company:'同名单位',groupName:'甲组',taxNo:taxA},
    {id:'C2',name:'陈老师',companyId:'B',company:'同名单位',groupName:'乙组',taxNo:taxB}
  ]}),send=f.request;
  assert.deepEqual((await send('GET','companies')).companies.map(c=>[c.id,c.orderCount,c.taxNoOptions]),[['A',1,[taxA]],['B',0,[taxB]]]);
  assert.deepEqual([...companyTaxIndex(f.store).byCustomer],[['C1',taxA],['C2',taxB]]);
  assert.deepEqual((await send('GET','groups')).groups.map(g=>[g.companyId,g.name]),[['A','甲组'],['B','乙组']]);
  assert.equal((await send('POST','ct/customer',{id:'C0',company:'同名单位'})).status,409);
  assert.equal((await send('POST','ct/customer',{id:'C0',companyId:'B',groupId:'demo-group-C1'})).status,400);
  assert.equal(f.writes,0);
  const {customer}=await send('POST','ct/customer',{id:'C0',companyId:'B',groupId:'demo-group-C2'});
  assert.equal(customer.companyId,'B');noTax(customer);noTax(f.store.customers[0]);
  assert.equal(companyTaxIndex(f.store).byCustomer.get('C0'),taxB);
  assert.equal((await send('POST','ct/customer',{id:'C2',note:'仅改备注'})).customer.companyId,'B');
  assert.equal((await send('PUT','companies/B',{contact:'李老师'})).ok,true);
  assert.equal((await send('PUT','companies/B',{name:'乙单位'})).ok,true);
  assert.deepEqual(f.store.customers.map(c=>c.company),['乙单位','同名单位','乙单位']);
  assert.equal(f.store.orders[0].sign.snapshot.total,3800);
});

test('新建、编辑和临时转正仍需姓名与归属，不收客户税号；校验失败不落库',async()=>{
  const f=fixture(),send=f.request;
  const viewer={role:'sales',id:'S1',customerIds:[]};
  const {customer:temp}=await send('POST','ct/customer',{pending:true,name:'临时甲',taxNo:taxA},{viewer});
  noTax(temp);noTax(f.store.customers.at(-1));
  f.store.customers.push({id:'C4',name:'未归档'});
  const before=structuredClone(f.store);
  for(const data of [{name:'',company:'单位甲'},{name:'甲',taxNo:taxA},{id:'C4'},{id:'C1',name:'  '},{name:' ',kind:'personal'}]){
    assert.equal((await send('POST','ct/customer',data)).status,400);
  }
  assert.equal((await send('POST','ct/customer-review',{id:temp.id})).status,400);
  assert.equal((await send('POST','ct/customer-review',{id:temp.id,name:' ',company:'单位甲'})).status,400);
  assert.equal((await send('POST','ct/customer',{name:'甲',companyId:'U2',kind:'personal'})).status,409);
  assert.deepEqual(f.store,before);
  const {customer:a}=await send('POST','ct/customer',{id:'C1',note:'编辑备注'});
  assert.equal(a.code,'CODE01');assert.equal(a.note,'编辑备注');assert.equal(f.store.financeRevision,before.financeRevision);
  const {customer:b}=await send('POST','ct/customer',{name:'新客户',company:'新单位'});
  const {customer:c}=await send('POST','ct/customer-review',{id:temp.id,companyId:b.companyId});
  assert.deepEqual([c.id,c.name,c.company,c.pending],[temp.id,temp.name,'新单位',false]);
  const {customer:d}=await send('POST','ct/customer',{name:'同单位成员',companyId:b.companyId,taxNo:taxA,tax:taxB});
  const {customer:e}=await send('POST','ct/customer',{id:d.id,taxNo:'过期表单',tax:taxA});
  for(const row of [a,b,c,d,e,...f.store.customers])noTax(row);
  assert.deepEqual((await unit(f,b.companyId)).taxNoOptions,[]);
  assert.deepEqual(f.store.customers[2],before.customers[2]);assert.deepEqual(f.store.orders,before.orders);
});

test('单位税号可暂缺或补录，校验 15 至 20 位并规范化，信用代码不能代填',async()=>{
  const f=fixture(),send=f.request,before=structuredClone(f.store);
  for(const tax of [null,{},123,'A'.repeat(14),'A'.repeat(21),'91000000000000-001','91000000000000 001']){
    for(const [method,path] of [['POST','companies'],['PUT','companies/C1']]){
      const result=await send(method,path,{name:'新单位',tax});
      assert.equal(result.status,400);assert.match(result.error,/税号/);
    }
  }
  assert.equal(f.writes,0);assert.deepEqual(f.store,before);
  const {company:co}=await send('POST','companies',{name:'第三单位',code:taxB});
  assert.equal(co.tax,'');assert.deepEqual((await unit(f,co.id)).taxNoOptions,[]);
  const {company:saved}=await send('PUT','companies/'+co.id,{tax:' ９１００００００００００００００１ａ '});
  assert.equal(saved.tax,taxA);assert.equal(f.store.companies.find(x=>x.id===co.id).tax,taxA);
  assert.equal((await send('PUT','companies/'+co.id,{mail:'unit@example.org'})).company.tax,taxA);
  assert.deepEqual((await unit(f,co.id)).taxNoOptions,[taxA]);
  for(const length of [15,20]){
    const {company}=await send('POST','companies',{name:'测试单位'+length,tax:'a'.repeat(length)});
    assert.equal(company.tax,'A'.repeat(length));
  }
});

test('个人无税号，旧值不展示，单位改为个人后不能恢复原税号',async()=>{
  const f=fixture({companies:[{id:'P',name:'个人甲',type:'个人',tax:taxA,code:taxB}]});
  f.store.customers.push({id:'P1',name:'个人甲',companyId:'P',company:'',taxNo:taxB});
  for(const [method,path,body] of [['POST','companies',{name:'个人乙',kind:'personal'}],['PUT','companies/P',{}],['PUT','companies/U2',{type:'个人'}]]){
    const result=await f.request(method,path,{...body,tax:taxA});
    assert.equal(result.status,400);assert.match(result.error,/个人.*税号/);
  }
  const p=await unit(f,'P');assert.ok(!('tax' in p) && !('code' in p) && !('bill' in p));assert.deepEqual(p.taxNoOptions,[]);
  assert.equal(companyTaxIndex(f.store).byCustomer.has('P1'),false);assert.equal(f.writes,0);
  f.store.customers[1].taxNo=taxA;
  const change=body=>f.request('PUT','companies/U2',body);
  assert.equal((await change({tax:taxB})).company.tax,taxB);
  assert.ok(!('tax' in (await change({kind:'personal'})).company));
  assert.deepEqual((await unit(f,'U2')).taxNoOptions,[]);
  assert.equal((await change({kind:'company'})).company.tax,'');
  assert.deepEqual((await unit(f,'U2')).taxNoOptions,[]);
});

test('历史税号只认同单位有效正式客户，唯一值去重且只读，不从旧票、专属码或其他档案猜测',async()=>{
  const f=fixture({companies:[{id:'C1',name:'甲单位',tax:'',code:taxB}],
    invoiceDocs:[{id:'INV',customerId:'C1',titleTaxId:taxB}],invoiceContracts:[{id:'IC',customerId:'C1',taxNo:taxB}]});
  f.store.customers[0].taxNo=taxA.toLowerCase();f.store.customers[2].code=taxB;
  for(const flag of ['pending','disabled','deletedAt','archivedAt','cancelled','voidedAt'])f.store.customers.push({id:flag,companyId:'C1',taxNo:taxB,[flag]:true});
  f.store.customers.push({id:'same',companyId:'C1',taxNo:taxA},{id:'invalid',companyId:'C1',taxNo:'无效'},
    {id:'mismatch',companyId:'C1',company:'乙单位',taxNo:taxB},{id:'no-org',taxNo:taxB});
  const before=structuredClone(f.store),{byCompany,byCustomer,legacy}=companyTaxIndex(f.store);
  assert.deepEqual([...byCompany],[['C1',taxA]]);assert.deepEqual(legacy,new Map([['C1',new Set([taxA])]]));
  assert.deepEqual([...byCustomer],[['C1',taxA],['C3',taxA],['same',taxA],['invalid',taxA]]);
  const co=await unit(f,'C1');assert.equal(co.tax,taxA);assert.deepEqual(co.taxNoOptions,[taxA]);
  assert.deepEqual(f.store,before);assert.equal(f.writes,0);
  const {customer}=await f.request('POST','ct/customer',{id:'C1',note:'只改备注',taxNo:taxB});
  noTax(customer);assert.equal(f.store.customers[0].taxNo,before.customers[0].taxNo);
  assert.equal((await f.request('PUT','companies/C1',{contact:'只改联系人'})).company.tax,taxA);
  assert.equal(f.store.companies[0].tax,'');assert.equal(f.store.financeRevision,before.financeRevision);
  assert.deepEqual((await unit(f,'C1')).taxNoOptions,[taxA]);
});

test('多个旧候选不阻塞客户操作；仅单位可确认、更改或明确清空，原档及历史凭据不改',async()=>{
  const f=fixture({invoiceDocs:[{id:'INV',customerId:'C1',titleTaxId:taxA}],invoiceContracts:[{id:'IC',customerId:'C1',taxNo:taxB}]});
  f.store.customers[0].taxNo=taxA;f.store.customers[2].taxNo=taxB;
  const before=structuredClone(f.store),send=f.request;
  const check=async(number,options)=>{
    const co=await unit(f,'C1'),index=companyTaxIndex(f.store);
    assert.equal(co.tax,number || '');assert.deepEqual(co.taxNoOptions,options);
    assert.equal(index.byCompany.get('C1'),number);
    for(const id of ['C1','C3'])assert.equal(index.byCustomer.get(id),number);
    assert.ok(!('taxCleared' in co) && !('legacyTaxNos' in co));
  };
  await check(undefined,[taxA,taxB]);assert.deepEqual(f.store,before);
  assert.deepEqual(companyTaxIndex(f.store).legacy.get('C1'),new Set([taxA,taxB]));
  const {customer:same}=await send('POST','ct/customer',{name:'新客户',companyId:'C1'});
  noTax(same);noTax((await send('POST','ct/customer',{id:same.id,note:'同单位'})).customer);
  await send('PUT','companies/C1',{contact:'张老师',code:taxB});await check(undefined,[taxA,taxB]);
  for(const tax of [taxA,taxB,'',taxA]){
    const previous=f.store.financeRevision;
    assert.equal((await send('PUT','companies/C1',{tax})).company.tax,tax);
    assert.equal(f.store.financeRevision,previous+1);
    assert.equal(companyTaxIndex(f.store).legacy.has('C1'),false);
    assert.equal(companyTaxIndex(f.store).byCustomer.get(same.id),tax || undefined);
    await send('PUT','companies/C1',{short:'甲'});await check(tax || undefined,tax?[tax]:[]);
    assert.equal(f.store.financeRevision,previous+1);
  }
  assert.deepEqual(f.store.customers.slice(0,3),before.customers);
  for(const key of ['orders','invoiceDocs','invoiceContracts','financeJournal','commissionReviews'])assert.deepEqual(f.store[key],before[key]);
});

test('删除或迁走旧联系人，唯一值和多项候选留在原单位，不转给新单位',async()=>{
  for(const multiple of [false,true])for(const move of [false,true]){
    const f=fixture({customers:[{id:'A',name:'甲',company:'旧单位',taxNo:taxA},
      {id:'B',name:'乙',company:'旧单位',taxNo:multiple?taxB:undefined}]});
    const options=multiple?[taxA,taxB]:[taxA];
    if(move){
      const {customer:moved}=await f.request('POST','ct/customer',{id:'A',company:'新单位',taxNo:taxB});
      noTax(moved);noTax(f.store.customers[0]);
      assert.deepEqual((await unit(f,moved.companyId)).taxNoOptions,[]);
    }else assert.equal((await f.request('DELETE','ct/customer/A')).ok,true);
    assert.deepEqual((await unit(f,'A')).taxNoOptions,options);
    assert.equal((await f.request('DELETE','ct/customer/B')).ok,true);
    const original=await unit(f,'A');assert.deepEqual(original.taxNoOptions,options);
    assert.equal(original.tax,multiple?'':taxA);assert.ok(!('legacyTaxNos' in original));
    assert.deepEqual(companyTaxIndex(f.store).legacy.get('A'),new Set(options));
    const previous=f.store.financeRevision;
    await f.request('PUT','companies/A',{tax:''});
    assert.equal(f.store.financeRevision,previous+1);
    assert.deepEqual((await unit(f,'A')).taxNoOptions,[]);
  }
});

test('重复编号、停用单位及其成员不参与税号归集',()=>{
  const companies=[{id:'A',name:'甲',tax:taxA},{id:'A',name:'甲二',tax:taxB},{id:'B',name:'乙',disabled:true,tax:taxA}];
  const customers=[{id:'a',companyId:'A',taxNo:taxA},{id:'b',companyId:'B',taxNo:taxB},
    {id:'c',companyId:'C',company:'丙',taxNo:taxA},{id:'c',companyId:'D',company:'丁',taxNo:taxB}];
  const index=companyTaxIndex({companies,customers});
  for(const map of [index.byCompany,index.byCustomer,index.legacy])assert.equal(map.size,0);
  assert.equal(companies.length,3);
});

test('销售只能创建本人临时客户，不能改正式档案；其余档案仅限内勤',async()=>{
  const f=fixture();
  for(const role of ['sales','customer','lab']){
    for(const [method,path] of [['GET','companies'],['POST','ct/customer'],['DELETE','groups/123']]){
      const response=await f.request(method,path,{}, {viewer:{role}});
      if(role==='sales' && path==='ct/customer')assert.equal(response.status,403);
      else assert.equal(response.handled,false);
    }
  }
  for(const path of ['ct/list','ct/contract','ct/customer-review/123','companies/a/b','seals','orders','settlement/review'])
    assert.equal((await f.request('GET',path)).handled,false);
  assert.equal((await f.request('PATCH','companies')).status,405);
  assert.equal((await f.request('POST','companies',null,{raw:'{'})).status,400);
  assert.equal(f.writes,0);
  const viewer={role:'sales',id:'s1',customerIds:[],name:'对接销售'};
  const body={company:'新单位',name:'新客户',pending:true,createdBy:'冒名'};
  const {customer}=await f.request('POST','ct/customer',body,{viewer});
  assert.ok(customer.code && customer.pending);assert.equal(customer.createdById,viewer.id);
  Object.assign(f.store.customers.at(-1),{taxNo:taxA,tax:taxB,taxNoOptions:[taxB]});
  const {customer:retry}=await f.request('POST','ct/customer',body,{viewer});
  assert.equal(retry.id,customer.id);noTax(retry);
  assert.equal(f.store.customers.at(-1).taxNo,taxA);
  assert.equal((await f.request('POST','ct/customer',{...body,id:'C1'},{viewer})).status,403);
});

test('新建空单位和空组、客户增改和删除；组别与单位不可跨挂或误删',async()=>{
  const f=fixture(),send=f.request;
  const {company:u}=await send('POST','companies',{name:'第三单位',contact:'赵老师',phones:['138-0000-1234'],code:'TAX',mail:'office@example.org'});
  assert.equal(u.code,'TAX');assert.equal(u.tax,'');assert.equal(u.bill,'第三单位');assert.deepEqual(u.phones,['13800001234']);
  assert.equal((await send('POST','companies',{name:'第三单位'})).status,409);
  assert.equal((await send('POST','companies',{name:'第四单位',phones:['13800001234']})).status,409);
  const {group:g}=await send('POST','groups',{companyId:u.id,name:'新组',lead:'李老师',note:'保留'});
  assert.equal((await send('POST','groups',{companyId:u.id,name:'新组'})).status,409);
  assert.equal((await send('PUT','groups/'+g.id,{companyId:'U2'})).status,409);
  assert.equal((await send('DELETE','companies/'+u.id)).status,409);
  assert.equal((await send('POST','ct/customer',{name:'赵老师',company:'甲单位',groupId:g.id})).status,400);
  const {customer:c}=await send('POST','ct/customer',{companyId:u.id,groupId:g.id,name:'陈老师',code:'CODE01',phones:['13988887777'],salesId:'不接收'});
  assert.equal(c.company,u.name);assert.equal(c.groupName,g.name);assert.equal(c.salesId,undefined);
  assert.match(c.code,/^[2-9A-HJ-NP-Z]{8}$/);assert.notEqual(c.code,'CODE01');
  assert.equal((await send('DELETE','groups/'+g.id)).status,409);
  await send('PUT','groups/'+g.id,{name:'改名组'});
  assert.equal(f.store.customers.at(-1).groupName,'改名组');assert.equal(f.store.groups.at(-1).note,'保留');
  const {customer:next}=await send('POST','ct/customer',{id:c.id,name:'赵老师',groupId:'',note:'未分组'});
  assert.equal(next.code,c.code);assert.equal(next.groupName,'');assert.equal(next.companyId,u.id);
  for(const path of ['groups/'+g.id,'ct/customer/'+c.id,'companies/'+u.id])assert.equal((await send('DELETE',path)).ok,true);
  assert.equal((await send('GET','companies')).companies.length,2);
});

test('单位改名时默认开票名称随之更新，另设的抬头保留',async()=>{
  const f=fixture(),{company}=await f.request('POST','companies',{name:'更名前单位',tax:taxA});
  const path='companies/'+company.id;
  await f.request('PUT',path,{name:'更名后单位',bill:company.bill,tax:taxB});
  const renamed=await unit(f,company.id);
  assert.deepEqual([renamed.bill,renamed.tax],['更名后单位',taxB]);
  await f.request('PUT',path,{bill:'另设的开票抬头'});
  await f.request('PUT',path,{name:'再次更名'});
  assert.equal((await unit(f,company.id)).bill,'另设的开票抬头');
});

test('旧组更名、单位更名只更新档案，客编、专属码、签认、账本和公章保持不变',async()=>{
  const f=fixture(),before=structuredClone(f.store),send=f.request;
  assert.equal((await send('PUT','groups/demo-group-C1',{name:'组名修改',lead:'老师甲'})).ok,true);
  assert.equal((await send('PUT','companies/C1',{name:'甲新单位'})).ok,true);
  assert.deepEqual(f.store.customers.map(c=>[c.id,c.company,c.code]),[['C1','甲新单位','CODE01'],['C2','乙单位','CODE02'],['C3','甲新单位','CODE03']]);
  assert.equal(f.store.customers[0].groupName,'组名修改');assert.equal(f.store.groups[0].company,'甲新单位');
  assert.equal(f.store.customers[0].note,'旧档案');assert.equal(f.store.customers[0].companyId,undefined);
  assert.equal((await send('DELETE','ct/customer/C1')).status,409);
  assert.equal((await send('POST','ct/customer',{id:'C1',name:'陈老师',company:'乙单位',groupId:''})).status,409);
  for(const key of ['orders','seals','commissionReviews','commissionLocks','financeJournal'])assert.deepEqual(f.store[key],before[key]);
});

test('个人客户直达、不建组；临时客户仅复核通过后转正，保留来源和历史代码',async()=>{
  const f=fixture(),send=f.request;
  f.store.customers.push({id:'T1',name:'王老师',pending:true,pendingAt:'2026-12-01',createdBy:'销售甲',code:'TEMP01',taxNo:taxB});
  const {customer:p}=await send('POST','ct/customer',{name:'赵老师',kind:'personal',taxNo:taxA});
  assert.equal(p.company,'');noTax(p);noTax(f.store.customers.at(-1));
  assert.equal(f.store.companies.find(c=>c.id===p.companyId).kind,'personal');
  assert.equal((await send('POST','groups',{companyId:p.companyId,name:'不适用'})).status,400);
  assert.equal((await send('POST','ct/customer',{companyId:p.companyId,name:'另一个客户'})).status,409);
  assert.equal((await send('POST','ct/customer',{id:'T1',name:'绕开审核'})).status,409);
  assert.equal((await send('POST','ct/customer-review',{id:'T1',company:'甲单位',groupId:'不存在'})).status,400);
  const {customer:c}=await send('POST','ct/customer-review',{id:'T1',name:'王老师',company:'甲单位',taxNo:taxA,groupId:'demo-group-C1'});
  noTax(c);noTax(f.store.customers.find(x=>x.id===c.id));assert.deepEqual((await unit(f,'C1')).taxNoOptions,[]);
  assert.equal(c.pending,false);assert.equal(c.groupName,'甲组');assert.equal(c.approvedBy,staff.name);
  assert.equal(c.code,'TEMP01');assert.equal(c.pendingAt,'2026-12-01');assert.equal(c.createdBy,'销售甲');
  assert.equal((await send('POST','ct/customer-review',{id:'T1'})).status,409);
});

test('待补档通知只给内勤，排除停用和已删除的客户；暂填单位不落档',async()=>{
  const f=fixture(),send=f.request,path='ct/pending-customers';
  const viewer={role:'sales',id:'s1',name:'销售甲',customerIds:[]};
  const {customer:c}=await send('POST','ct/customer',{name:'陈老师',company:'销售暂填',phones:['13800000000'],pending:true},{viewer});
  f.store.customers.push({...c,id:'disabled',disabled:true},{...c,id:'deleted',deletedAt:'2026-12-28'});
  const before=structuredClone(f.store);
  for(const role of ['customer','lab','sales'])assert.equal((await send('GET',path,null,{viewer:{role}})).handled,false);
  assert.equal((await send('POST',path,{})).handled,false);
  assert.deepEqual((await send('GET',path)).customers,[{id:c.id,name:c.name,company:c.company,createdBy:viewer.name}]);
  assert.ok(!(await send('GET','companies')).companies.some(co=>co.name===c.company));
  assert.deepEqual(f.store,before);assert.equal(f.writes,1);
  await send('POST','companies',{name:'其他单位'});
  assert.ok(!f.store.companies.some(co=>co.name===c.company));
  assert.equal((await send('POST','ct/customer-review',{id:'disabled',company:'甲单位'})).status,404);
  assert.equal((await send('POST','ct/customer-review',{id:'deleted',company:'甲单位'})).status,404);
});

test('临时档只需姓名，不凭姓名合并；缺单位同名不同电话各自补单位或转个人',async()=>{
  const f=fixture(),send=f.request,viewer={role:'sales',id:'s1',name:'销售甲',customerIds:[]};
  const create=values=>send('POST','ct/customer',{pending:true,name:'同名老师',...values},{viewer});
  assert.equal((await create({name:'  ',phones:['13800000001']})).status,400);assert.equal(f.writes,0);
  const {customer:a}=await create({company:'  ',phones:['138-0000-0001']});
  const {customer:b}=await create({phones:['13800000002']});
  assert.equal(a.company,'');assert.equal(b.company,'');assert.ok(a.pending && b.pending);
  assert.notEqual(a.id,b.id);assert.notEqual(a.code,b.code);
  assert.equal((await create({phones:['13800000001']})).customer.id,a.id);
  const {customers}=await send('GET','ct/pending-customers');
  assert.deepEqual(customers.map(c=>[c.id,c.phoneTail]),[[a.id,'0001'],[b.id,'0002']]);
  assert.ok(customers.every(c=>!('phones' in c) && !('code' in c)));
  const path='ct/customer-review',before=structuredClone(f.store);
  assert.equal((await send('POST',path,{id:a.id})).status,400);assert.deepEqual(f.store,before);
  const {customer:member}=await send('POST',path,{id:a.id,companyId:'U2'});
  const {customer:person}=await send('POST',path,{id:b.id,kind:'personal'});
  assert.deepEqual([member.id,member.code,member.company,member.pending],[a.id,a.code,'乙单位',false]);
  assert.deepEqual([person.id,person.code,person.company,person.taxNo,person.pending],[b.id,b.code,'',undefined,false]);
  assert.equal(f.store.companies.find(u=>u.id===person.companyId).kind,'personal');
  assert.deepEqual((await send('GET','ct/pending-customers')).customers,[]);
  const {customer:onlyName}=await create({});assert.ok(onlyName.pending && onlyName.code);
  assert.notEqual((await create({})).customer.id,onlyName.id);
});

test('同名临时客户按 ID 分别补录现有单位和新单位，转正原子保存且不改订单与确认单',async()=>{
  const f=fixture(),send=f.request;
  const add=async (id,company)=>(await send('POST','ct/customer',{name:'陈老师',company,pending:true},
    {viewer:{role:'sales',id,name:'销售'+id,customerIds:[]}})).customer;
  const a=await add('A','甲单位'),b=await add('B','现场单位');
  const waiting=async()=>(await send('GET','ct/pending-customers')).customers.map(c=>c.id);
  f.store.orders.push({id:'O2',customerId:b.id,companyName:b.company,sign:{snapshot:{customerId:b.id,total:12000}}});
  f.store.intakes=[{id:'I2',customerId:b.id,orderId:'O2',salesId:'B'}];
  const before=structuredClone(f.store),headers={'x-directory-revision':String(f.store.directoryRevision)};
  assert.deepEqual(await waiting(),[a.id,b.id]);
  const path='ct/customer-review';
  assert.equal((await send('POST',path,{id:b.id,company:b.company,phones:['123']},{headers})).status,400);
  assert.deepEqual(f.store,before);
  const {customer:first}=await send('POST',path,{id:a.id,company:'甲单位',companyId:'C1',groupId:'demo-group-C1'},{headers});
  assert.deepEqual([first.id,first.companyId,first.groupName,first.code,first.pending],[a.id,'C1','甲组',a.code,false]);
  assert.equal((await send('POST',path,{id:b.id,company:b.company},{headers})).status,409);
  assert.deepEqual(await waiting(),[b.id]);assert.ok(!f.store.companies.some(co=>co.name===b.company));
  const {customer:second}=await send('POST',path,{id:b.id,company:b.company,name:'陈老师乙',code:'替换',createdById:'A',note:'已核实'});
  noTax(first);noTax(second);
  assert.deepEqual([second.id,second.name,second.code,second.createdById,second.pending,second.approvedBy],[b.id,'陈老师乙',b.code,'B',false,staff.name]);
  assert.ok(second.companyId);assert.deepEqual(f.store.companies.filter(co=>co.name===b.company).map(co=>co.id),[second.companyId]);
  assert.equal(f.store.customers.length,before.customers.length);assert.deepEqual(await waiting(),[]);
  assert.equal((await send('POST',path,{id:b.id,company:'误操作'})).status,409);
  for(const key of ['orders','intakes','financeJournal','commissionLocks','commissionReviews'])assert.deepEqual(f.store[key],before[key]);
});

test('校验失败、并发旧版本或历史引用阻止写入，不留下半条档案',async()=>{
  const f=fixture({advances:[{customerId:'C3',amount:500}],contracts:[{customerId:'C2'}]}),send=f.request;
  const headers={'x-directory-revision':'0'};
  assert.equal((await send('POST','companies',{name:'新增单位'},{headers})).ok,true);
  const before=structuredClone(f.store);
  assert.equal((await send('PUT','companies/C1',{name:'过期修改'},{headers})).status,409);
  assert.equal((await send('PUT','companies/C1',{tax:taxA},{headers})).status,409);
  assert.equal((await send('POST','ct/customer',{name:'孙老师',company:'临时新增',phones:['abc']})).status,400);
  for(const id of ['C1','C2','C3'])assert.equal((await send('DELETE','ct/customer/'+id)).status,409);
  assert.deepEqual(f.store,before);assert.equal(f.writes,1);
});
