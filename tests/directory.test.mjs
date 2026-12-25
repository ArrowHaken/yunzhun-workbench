import test from 'node:test';
import assert from 'node:assert/strict';
import {handleDirectory} from '../demo/directory.mjs';

const staff={role:'staff',name:'内勤甲'};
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
    {id:'C0',name:'待分配',company:'同名单位'},
    {id:'C1',name:'陈老师',companyId:'A',company:'同名单位',groupName:'甲组'},
    {id:'C2',name:'陈老师',companyId:'B',company:'同名单位',groupName:'乙组'}
  ]}),send=f.request;
  assert.deepEqual((await send('GET','companies')).companies.map(c=>[c.id,c.orderCount]),[['A',1],['B',0]]);
  assert.deepEqual((await send('GET','groups')).groups.map(g=>[g.companyId,g.name]),[['A','甲组'],['B','乙组']]);
  assert.equal((await send('POST','ct/customer',{id:'C0',company:'同名单位'})).status,409);
  assert.equal((await send('POST','ct/customer',{id:'C0',companyId:'B',groupId:'demo-group-C1'})).status,400);
  assert.equal(f.writes,0);
  assert.equal((await send('POST','ct/customer',{id:'C0',companyId:'B',groupId:'demo-group-C2'})).customer.companyId,'B');
  assert.equal((await send('POST','ct/customer',{id:'C2',note:'仅改备注'})).customer.companyId,'B');
  assert.equal((await send('PUT','companies/B',{contact:'李老师'})).ok,true);
  assert.equal((await send('PUT','companies/B',{name:'乙单位'})).ok,true);
  assert.deepEqual(f.store.customers.map(c=>c.company),['乙单位','同名单位','乙单位']);
  assert.equal(f.store.orders[0].sign.snapshot.total,3800);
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
  assert.equal((await f.request('POST','ct/customer',body,{viewer})).customer.id,customer.id);
  assert.equal((await f.request('POST','ct/customer',{...body,id:'C1'},{viewer})).status,403);
});

test('新建空单位和空组、客户增改和删除；组别与单位不可跨挂或误删',async()=>{
  const f=fixture(),send=f.request;
  const {company:u}=await send('POST','companies',{name:'第三单位',contact:'赵老师',phones:['138-0000-1234'],code:'TAX',mail:'office@example.org'});
  assert.equal(u.tax,'TAX');assert.equal(u.bill,'第三单位');assert.deepEqual(u.phones,['13800001234']);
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
  f.store.customers.push({id:'T1',name:'王老师',pending:true,pendingAt:'2026-12-01',createdBy:'销售甲',code:'TEMP01'});
  const {customer:p}=await send('POST','ct/customer',{name:'赵老师',kind:'personal',company:'赵老师'});
  assert.equal(f.store.companies.find(c=>c.id===p.companyId).kind,'personal');
  assert.equal((await send('POST','groups',{companyId:p.companyId,name:'不适用'})).status,400);
  assert.equal((await send('POST','ct/customer',{companyId:p.companyId,name:'另一个客户'})).status,409);
  assert.equal((await send('POST','ct/customer',{id:'T1',name:'绕开审核'})).status,409);
  assert.equal((await send('POST','ct/customer-review',{id:'T1',company:'甲单位',groupId:'不存在'})).status,400);
  const {customer:c}=await send('POST','ct/customer-review',{id:'T1',name:'王老师',company:'甲单位',groupId:'demo-group-C1'});
  assert.equal(c.pending,false);assert.equal(c.groupName,'甲组');assert.equal(c.approvedBy,staff.name);
  assert.equal(c.code,'TEMP01');assert.equal(c.pendingAt,'2026-12-01');assert.equal(c.createdBy,'销售甲');
  assert.equal((await send('POST','ct/customer-review',{id:'T1'})).status,409);
});

test('校验失败、并发旧版本或历史引用阻止写入，不留下半条档案',async()=>{
  const f=fixture({advances:[{customerId:'C3',amount:500}],contracts:[{customerId:'C2'}]}),send=f.request;
  const headers={'x-directory-revision':'0'};
  assert.equal((await send('POST','companies',{name:'新增单位'},{headers})).ok,true);
  const before=structuredClone(f.store);
  assert.equal((await send('PUT','companies/C1',{name:'过期修改'},{headers})).status,409);
  assert.equal((await send('POST','ct/customer',{name:'孙老师',company:'临时新增',phones:['abc']})).status,400);
  for(const id of ['C1','C2','C3'])assert.equal((await send('DELETE','ct/customer/'+id)).status,409);
  assert.deepEqual(f.store,before);assert.equal(f.writes,1);
});
