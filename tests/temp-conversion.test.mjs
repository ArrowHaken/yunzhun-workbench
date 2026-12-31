import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {handleDirectory} from '../demo/directory.mjs';
import {demoCustomers,sellers} from '../demo/roles.mjs';
import {businessRoutes} from '../yunzhun-staff-desk/bridge.mjs';
import {openInvite} from '../yunzhun-staff-desk/operations.mjs';

// 与隔离网关一致：销售会话只带初始名单，不能靠预览动态补入新客户。
const [other,owner]=sellers.map((seller,i)=>({...seller,role:'sales',
  customerIds:Object.freeze(demoCustomers().filter(c=>c.owner===i).map(c=>c.id))}));
const staff={role:'staff',id:'staff',name:'内勤'};
const temp={name:'同名客户',company:'临时单位',pending:true};

function fixture(){
  let store={customers:[],orders:[],intakes:[],invites:[]};
  const host={readStore:()=>store,writeStore:next=>{store=next;},serial:fn=>fn(),
    readBody:req=>JSON.stringify(req.body),json:(res,status,body)=>Object.assign(res,{status,...body}),
    createIntake:(s,v,data)=>({...data,id:'i'+s.intakes.length,no:'IK-'+s.intakes.length}),
    createOrder:(s,v,item)=>({id:'o'+s.orders.length,no:'PO-'+s.orders.length,customerId:item.customerId})};
  const business=businessRoutes(host);
  async function request(viewer,path,body,status=200){
    const req={method:body?'POST':'GET',headers:{'content-type':'application/json'},body};
    const res={setHeader(){}};
    if(!await handleDirectory(req,res,path,viewer,host))assert.ok(await business(req,res,path,viewer));
    assert.equal(res.status,status,`${path}: ${res.error || res.status}`);
    return res;
  }
  return {request,get store(){return store;}};
}

test('静态销售名单：临时档及原 ID 转正后，创建人均可邀约、自填核对、代填和补价',async()=>{
  const f=fixture(),send=f.request;
  const {customer:c}=await send(owner,'/api/ct/customer',temp);
  const {customer:d}=await send(other,'/api/ct/customer',temp);
  assert.notEqual(c.id,d.id);
  const customer={id:'visitor-'+c.id,role:'customer',scope:'customer',customerId:c.id};
  const wrong={...customer,id:'visitor-'+d.id,customerId:d.id};
  const invites=async seller=>(await send(seller,'/api/invites')).invites;
  for(const phase of ['pending','approved']){
    if(phase==='approved'){
      const {customer}=await send(staff,'/api/ct/customer-review',{id:c.id});
      assert.deepEqual([customer.id,customer.code,customer.pending],[c.id,c.code,false]);
      assert.ok(!('taxNo' in customer) && !('taxNo' in f.store.customers[0]));
    }
    const body={customerId:c.id,requestId:'invite-'+phase};
    await send(other,'/api/invites',{...body,createdById:other.id},409);
    await send(other,'/api/intake',{...body,createdById:other.id},409);
    const {inviteId}=await send(owner,'/api/invites',body);
    assert.deepEqual((await invites(owner)).map(i=>i.id),[inviteId]);
    assert.deepEqual(await invites(other),[]);
    assert.ok(openInvite(f.store,c.id,inviteId));assert.equal(openInvite(f.store,d.id,inviteId),null);
    for(const delegated of [false,true]){
      const before=f.store.orders.length;
      const fields={requestId:`intake-${phase}-${delegated}`,names:['临时-1'],count:1};
      const draft=delegated?await send(owner,'/api/intake',{...fields,customerId:c.id}):
        await send(customer,'/api/intake',{...fields,inviteId,customerId:d.id});
      const confirm={id:draft.id,no:draft.no};
      await send(owner,'/api/intake/confirm',confirm,403);
      await send(wrong,'/api/intake/confirm',confirm,409);
      assert.equal(f.store.orders.length,before);
      const {orderId,orderNo}=await send(customer,'/api/intake/confirm',confirm);
      assert.equal((await send(customer,'/api/intake/confirm',confirm)).orderId,orderId);
      assert.equal(f.store.orders.length,before+1);
      assert.deepEqual(await invites(owner),[]);
      const quote='/api/orders/'+orderId+'/confirm-quote';
      await send(other,quote,{orderNo,unitPrice:'150'},403);
      await send(owner,quote,{orderNo,unitPrice:'150'});
      const order=f.store.orders.at(-1);
      assert.deepEqual([order.id,order.customerId,order.salesId,order.unitPrice],[orderId,c.id,owner.id,'150']);
      assert.equal(f.store.customers.find(x=>x.id===c.id).pending,phase==='pending');
      assert.ok(!owner.customerIds.includes(c.id));
    }
  }
});

test('档案停用、删除、编号重复或归属不符，不能凭姓名或请求字段继续登记、看邀约或补价',async()=>{
  for(const invalidate of [c=>c.disabled=true,c=>c.deletedAt='2026-12-28',c=>c.createdById=other.id,
    c=>c.createdById='',(c,s)=>s.customers.push({...c,createdById:other.id})]){
    const f=fixture(),send=f.request;
    const {customer:c}=await send(owner,'/api/ct/customer',temp);
    const body={customerId:c.id,requestId:'test-temporary',createdById:owner.id,pending:true};
    await send(owner,'/api/invites',body);
    const {id}=await send(owner,'/api/intake',{customerId:c.id,requestId:'initial-intake',count:1});
    const customer={id:'visitor',role:'customer',scope:'customer',customerId:c.id};
    const {orderId,orderNo}=await send(customer,'/api/intake/confirm',{id});
    invalidate(f.store.customers[0],f.store);
    const before=structuredClone(f.store);
    assert.deepEqual((await send(owner,'/api/invites')).invites,[]);
    await send(owner,'/api/invites',body,409);
    await send(owner,'/api/intake',body,409);
    await send(owner,'/api/orders/'+orderId+'/confirm-quote',{orderNo,unitPrice:'150'},409);
    assert.deepEqual(f.store,before);
  }
});

test('独立预览：内勤与销售的联系人列表不回传历史税号，销售看不到开票合同',async t=>{
  const {demo,staffFixtures}=await import('./preview.mjs');
  const store=staffFixtures(),client=store.customers[0],tax='91000000000000001A';
  client.taxNo=tax;
  store.invoiceContracts=[{id:'IC',customerId:client.id,taxNo:tax}];
  const before=structuredClone(store);
  const app=demo({persistence:{readStore:()=>store}}).listen(0,'127.0.0.1');
  await once(app,'listening');t.after(()=>{app.closeAllConnections();app.close();});
  const get=async path=>{
    const response=await fetch('http://127.0.0.1:'+app.address().port+path);
    assert.equal(response.status,200);return response.json();
  };
  const sales=await get('/sales/api/ct/list'),staff=await get('/staff/api/ct/list');
  for(const list of [sales,staff])assert.ok(!('taxNo' in list.customers.find(c=>c.id===client.id)));
  assert.ok(!JSON.stringify(sales).includes(tax));assert.deepEqual(staff.invoiceContracts,store.invoiceContracts);
  const unit=(await get('/staff/api/companies')).companies.find(u=>u.id===client.companyId);
  assert.deepEqual([unit.tax,unit.taxNoOptions],[tax,[tax]]);assert.deepEqual(store,before);
});

test('独立预览：临时专属码自填和代填核对，转正免税号，单位补录后仅内勤财务可取默认税号',
  {skip:!process.env.YZ_UI_ROOT},async t=>{
    const {demo}=await import('./preview.mjs');
    const app=demo({original:true,financeExamples:false}).listen(0,'127.0.0.1');
    await once(app,'listening');t.after(()=>{app.closeAllConnections();app.close();});
    const origin='http://127.0.0.1:'+app.address().port;
    async function api(path,headers,body,method=body?'POST':'GET'){
      const r=await fetch(origin+path,{method,headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)});
      const j=await r.json();assert.ok(r.ok && j.ok,`${path}: ${j.error}`);return j;
    }
    const sales={'x-demo-seller':'2'};
    const {customer:c}=await api('/sales/api/ct/customer',sales,{name:temp.name,pending:true});
    const waiting=async()=> (await api('/staff/api/ct/pending-customers')).customers.some(x=>x.id===c.id);
    assert.equal(await waiting(),true);
    const mine=async()=> (await api('/sales/api/orders',sales)).orders.filter(o=>o.customerId===c.id);
    const lab=async()=> (await api('/lab/api/state')).state.ORDERS.filter(o=>o.customerId===c.id);
    for(const delegated of [false,true]){
      const fields={requestId:'preview-'+delegated,names:['登记-1'],count:1,kit:'普通服务',send:'2026-12-29'};
      const before=(await mine()).length;
      const draft=delegated?await api('/sales/api/intake',sales,{...fields,customerId:c.id}):null;
      const inviteId=delegated?undefined:(await api('/sales/api/invites',sales,{customerId:c.id,requestId:'invite-preview'})).inviteId;
      const login=await api('/customer/api/lookup',{}, {code:c.code,inviteId,intakeId:draft?.id});
      assert.equal(login.customer.id,c.id);
      if(!delegated)assert.ok(login.invitation);
      const headers={'x-view-token':login.token};
      const item=delegated?login.intakes.find(i=>i.id===draft.id):await api('/customer/api/intake',headers,{...fields,inviteId});
      assert.ok(item?.id);assert.equal((await mine()).length,before);assert.equal((await lab()).length,before);
      const {orderId,orderNo}=await api('/customer/api/intake/confirm',headers,{id:item.id,no:item.no});
      const orders=await mine(),rows=await lab();
      assert.equal(orders.length,before+1);assert.equal(rows.length,before+1);
      assert.ok(orders.some(o=>o.id===orderId && o.no===orderNo && o.salesId===c.createdById));
      assert.ok(rows.some(o=>o.sourceOrderId===orderId && o.no===orderNo && o.salesId===c.createdById));
      assert.ok(!(await api('/sales/api/orders',{})).orders.some(o=>o.customerId===c.id));
      const list=await api('/customer/api/orders',headers);
      assert.equal(list.orders.length,before+1);assert.ok(list.orders.some(o=>o.id===orderId));assert.deepEqual(list.intakes,[]);
    }
    const ids=async()=>[(await mine()).map(o=>o.id).sort(),(await lab()).map(o=>o.sourceOrderId).sort()];
    const original=await ids();assert.deepEqual(original[0],original[1]);assert.equal(original[0].length,2);
    assert.equal(await waiting(),true);
    const {customer:saved}=await api('/staff/api/ct/customer-review',{}, {id:c.id,company:'补录单位',name:'补录姓名'});
    assert.deepEqual([saved.id,saved.code,saved.createdById,saved.pending],[c.id,c.code,c.createdById,false]);
    assert.equal(await waiting(),false);assert.deepEqual(await ids(),original);
    const inList=async(area,headers)=> (await api(`/${area}/api/ct/list`,headers)).customers.find(x=>x.id===c.id);
    const unit=async()=> (await api('/staff/api/companies')).companies.find(u=>u.id===saved.companyId);
    const billing=async()=> (await api('/staff/api/settlement')).customers.find(x=>x.id===c.id);
    assert.ok(saved.companyId && !('taxNo' in saved));
    assert.deepEqual((await unit()).taxNoOptions,[]);assert.equal((await billing()).taxNo,undefined);
    for(const tax of ['91000000000000001A','91000000000000002B','']){
      await api('/staff/api/companies/'+saved.companyId,{}, {tax},'PUT');
      const co=await unit();assert.deepEqual([co.tax,co.taxNoOptions],[tax,tax?[tax]:[]]);
      assert.equal((await billing()).taxNo,tax || undefined);
      for(const row of [await inList('staff'),await inList('sales',sales)]){
        assert.equal(row.companyId,saved.companyId);
        assert.ok(!('taxNo' in row) && !('tax' in row) && !('taxNoOptions' in row));
      }
    }
    assert.deepEqual(await ids(),original);
    const after=await api('/customer/api/lookup',{}, {code:c.code});
    assert.equal(after.customer.id,c.id);assert.deepEqual(after.orders.map(o=>o.id).sort(),original[0]);
  });
