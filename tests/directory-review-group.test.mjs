import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {demo} from './preview.mjs';

const review='/staff/api/ct/customer-review';
async function fixture(t,beforeWrite){
  let store={directoryRevision:7,financeRevision:3,
    companies:[{id:'A',name:'同名单位'},{id:'B',name:'同名单位'},{id:'P',name:'个人甲',type:'个人'}],
    groups:[{id:'GA',companyId:'A',company:'同名单位',name:' 甲组 ',lead:'负责人甲'}],
    customers:['T1','T2','T3'].map(id=>({id,code:'TEMP-'+id,name:'同名老师',company:'现场暂填',pending:true,createdById:'销售甲'})),
    orders:[{id:'O1',customerId:'T1',companyName:'原单单位',sign:{snapshot:{customerId:'T1',total:600}}}],
    intakes:[{id:'I1',orderId:'O1',customerId:'T1',salesId:'销售甲'}]};
  let writes=0,tail=Promise.resolve();
  const server=demo({persistence:{readStore:()=>store,writeStore:s=>{beforeWrite?.(s);store=s;writes++;},serial:fn=>tail=tail.then(fn,fn)}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const origin='http://127.0.0.1:'+server.address().port;
  async function post(body,revision=7,path=review){
    const headers={'content-type':'application/json'};
    if(revision!==null)headers['X-Directory-Revision']=String(revision);
    const res=await fetch(origin+path,{method:'POST',headers,body:JSON.stringify(body)});
    return {status:res.status,...await res.json()};
  }
  return {post,get store(){return store;},get writes(){return writes;}};
}

test('补档一次写入新单位、新组和原客户，保留同名客户、专属码、来源及历史凭据',async t=>{
  const f=await fixture(t),before=structuredClone(f.store),groupName='组'.repeat(40);
  const body={id:'T1',name:'核实老师',company:'  新单位 ',groupId:'',newGroupName:` ${groupName}　`,
    code:'替换',createdById:'替换',groupLead:'替换',taxNo:'不应写入',note:'补档备注'};
  const {status,customer:c,directoryRevision}=await f.post(body);
  assert.deepEqual([status,directoryRevision,f.store.financeRevision,f.writes],[200,8,4,1]);
  const co=f.store.companies.at(-1),g=f.store.groups.at(-1);
  assert.deepEqual([f.store.companies.length,co.name,co.kind,f.store.groups.length],[4,'新单位','company',2]);
  assert.ok(co.id && g.id);assert.deepEqual([g.companyId,g.company,g.name,g.lead,g.note],[co.id,co.name,groupName,'','']);
  assert.deepEqual([c.id,c.code,c.createdById,c.pending,c.approvedBy,c.companyId,c.groupId,c.groupName,c.groupLead],
    ['T1','TEMP-T1','销售甲',false,'内勤',co.id,g.id,groupName,'']);
  assert.equal(c.taxNo,undefined);assert.equal(c.note,body.note);assert.deepEqual(f.store.customers[0],c);
  assert.deepEqual(f.store.customers.slice(1),before.customers.slice(1));
  for(const key of ['orders','intakes'])assert.deepEqual(f.store[key],before[key]);
  assert.equal((await f.post(body,8)).status,409);assert.equal(f.writes,1);
});

test('同名单位按编号隔离：本单位可新建、选已有组或未分组，跨单位允许同名组',async t=>{
  const f=await fixture(t);
  const {customer:a}=await f.post({id:'T1',companyId:'B',company:'同名单位',newGroupName:'甲组'});
  assert.ok(a.groupId && a.groupId!=='GA');assert.equal(f.store.groups.at(-1).companyId,'B');
  const {customer:b}=await f.post({id:'T2',companyId:'A',groupId:'GA'},8);
  const {customer:c}=await f.post({id:'T3',companyId:'B',groupId:''},9);
  assert.deepEqual([b.groupId,b.groupLead,c.groupId,c.groupName,c.groupLead],['GA','负责人甲','','','']);
  assert.deepEqual([f.store.companies.length,f.store.groups.length,f.writes],[3,2,3]);
});

test('重名、字段错误、个人、跨单位、无版本和越权均不留半条档案',async t=>{
  const f=await fixture(t),before=structuredClone(f.store),body={id:'T1',company:'待建单位',newGroupName:'待建组'};
  for(const newGroupName of [null,0,{},['组名'],'　 ','组'.repeat(41)]){
    assert.equal((await f.post({...body,newGroupName})).status,400);
  }
  for(const [fields,status] of [
    [{company:''},400],[{name:' '},400],[{phones:['123']},400],[{note:'字'.repeat(1001)},400],
    [{company:'同名单位'},409],[{companyId:'A'},409],[{companyId:'A',company:'同名单位',newGroupName:' 甲组'},409],
    [{companyId:'A',company:'同名单位',groupId:'GA'},400],[{groupId:'GA',newGroupName:undefined},400],
    [{companyId:'B',company:'同名单位',groupId:'GA',newGroupName:undefined},400],
    [{kind:'personal'},400],[{companyId:'P',company:'个人甲'},400],[{id:'不存在'},404]
  ])assert.equal((await f.post({...body,...fields})).status,status,JSON.stringify(fields));
  for(const rev of [null,6])assert.equal((await f.post(body,rev)).status,409);
  for(const role of ['sales','customer'])assert.ok([403,404].includes((await f.post(body,7,`/${role}/api/ct/customer-review`)).status));
  for(const role of ['sales','staff'])assert.equal((await f.post({name:'新客户',pending:true,...body,id:''},7,`/${role}/api/ct/customer`)).status,403);
  assert.equal(f.writes,0);assert.deepEqual(f.store,before);
});

test('两个补档请求并发使用同一版本，只提交先成功的一份',async t=>{
  const f=await fixture(t);
  const results=await Promise.all(['T1','T2'].map(id=>f.post({id,company:'新单位'+id,newGroupName:'新组'+id})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const {customer:c}=results.find(r=>r.ok);
  assert.deepEqual(f.store.companies.slice(3).map(co=>co.name),['新单位'+c.id]);
  assert.deepEqual(f.store.groups.slice(1).map(g=>[g.name,g.companyId]),[['新组'+c.id,c.companyId]]);
  assert.deepEqual(f.store.customers.filter(x=>!x.pending).map(x=>x.id),[c.id]);
  assert.deepEqual([f.store.directoryRevision,f.store.financeRevision,f.writes],[8,4,1]);
});

test('宿主拒绝整笔保存后仍可用原版本重试，不遗留单位或空组',async t=>{
  let attempts=0;
  const f=await fixture(t,next=>{
    assert.equal(next.customers[0].pending,false);
    assert.equal(next.customers[0].groupId,next.groups.at(-1).id);
    assert.equal(next.groups.at(-1).companyId,next.companies.at(-1).id);
    if(++attempts===1)throw Object.assign(new Error('本次写入失败'),{status:503});
  });
  const before=structuredClone(f.store),body={id:'T1',company:'新单位',newGroupName:'新组'};
  assert.equal((await f.post(body)).status,503);assert.deepEqual(f.store,before);
  assert.equal((await f.post(body)).status,200);
  assert.deepEqual([attempts,f.writes,f.store.companies.length,f.store.groups.length],[2,1,4,2]);
});
