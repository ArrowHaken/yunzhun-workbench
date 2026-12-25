import test from 'node:test';
import assert from 'node:assert/strict';
import {addService,deleteReason} from '../yunzhun-staff-desk/services.mjs';
import {businessRoutes} from '../yunzhun-staff-desk/bridge.mjs';
import {orderSummary} from '../demo/project-confirmation.mjs';
import {signatureContext} from '../demo/order-sync.mjs';

const seller={id:'s',role:'sales',customerIds:['c']};
const lab={ORDERS:[]};
function fixture(){
  const parent={id:'p',customerId:'c',salesId:'s',no:'PO-1',signed:true,actualStartedAt:'2026-12-24'};
  let store={orders:[parent],payments:[{orderId:'p'}]};
  const add=(requestId,kind='analysis')=>addService(store,store.orders[0],{orderNo:'PO-1',kind,requestId,
    sampleIds:['a'],quantity:1,unitPrice:20},{confirmed:true,serviceSamples:[{id:'a',sourceId:'a',name:'A',sourceName:'A',ref:'L1'}]},seller);
  const first=add('request1'),second=add('request2','extra');
  const route=businessRoutes({readStore:()=>store,writeStore:s=>store=s,readBody:req=>JSON.stringify(req.body),
    serial:fn=>fn(),signatureContext:(s,o)=>signatureContext(lab,s,o),json:(r,status,data)=>Object.assign(r,{status,data})});
  const remove=async({id=first.orderId,no=first.orderNo,viewer=seller}={})=>{
    const res={setHeader(){}};
    await route({method:'POST',headers:{'content-type':'application/json'},body:{orderNo:no}},res,'/api/orders/'+id+'/delete',viewer);
    return res;
  };
  return {get:()=>store,first,second,add,remove};
}

test('删除未发签的本人追加单，保留原单、其他子单和票款，旧请求和旧号不复用',async()=>{
  const {get,first,second,add,remove}=fixture();
  const order=get().orders[1];
  assert.equal(orderSummary(order,lab,get(),seller,false).canDelete,true);
  assert.equal(orderSummary(order,lab,get(),{role:'customer'},false).canDelete,undefined);
  assert.equal((await remove({no:'PO-1'})).status,409);
  assert.equal((await remove({id:'p',no:'PO-1'})).status,409);
  for(const viewer of [{...seller,id:'other'},{role:'customer',id:'c'},{role:'staff',id:'k'}])assert.equal((await remove({viewer})).status,403);
  assert.equal((await remove({viewer:{...seller,customerIds:[]}})).status,409);
  assert.equal(get().orders.length,3);
  assert.deepEqual((await remove()).data,{ok:true,...first});
  assert.deepEqual(get().orders.map(o=>o.id),['p',second.orderId]);
  assert.deepEqual(get().orders[0].additions.map(a=>a.orderId),[second.orderId]);
  assert.equal(get().removedAdditions[0].deletedBy,'s');assert.equal(get().payments.length,1);
  assert.throws(()=>add('request1'));assert.equal(add('request3').orderNo,'PO-1-FX2');
  assert.equal((await remove({id:second.orderId,no:second.orderNo})).status,200);
});

test('按钮出现后签认或产生业务关联，提交时仍会拒绝删除',async()=>{
  for(const update of [{sign:{token:'issued'}},{sign:{draft:{}}},{signed:true},{reportSentAt:'yesterday'},
    {archivedAt:'today'},{labOrderId:'x'},{voided:true},{additions:[{}]},{progress:[{}]}]){
    const {get,remove}=fixture();Object.assign(get().orders[1],update);
    assert.equal((await remove()).status,409);assert.equal(get().orders.length,3);
  }
  for(const key of ['payments','invoiceDocs','commissionReviews','contracts','intakes']){
    const {get,first,remove}=fixture();get()[key]=[{orderId:first.orderId}];
    assert.equal((await remove()).status,409);
  }
  const {get,first}=fixture();
  const order=get().orders[1],context=signatureContext({ORDERS:[{sourceOrderId:first.orderId}]},get(),order);
  assert.ok(deleteReason(get(),order,seller,context));
});
