import test from 'node:test';
import assert from 'node:assert/strict';
import {editSamples} from '../demo/sample-edits.mjs';
import {syncLabOrders} from '../demo/order-sync.mjs';
import {reportDesk} from '../demo/reports.mjs';
import {attachedPhotos,photoPreview} from '../demo/photos.mjs';
import {previewDraft} from '../demo/host.mjs';
import {sellers} from '../demo/roles.mjs';

const actor={id:'lab-demo',name:'顾晴'},orderId='lab-test1';
const create=()=>{
  const orders=['test1','test2'].map(id=>({id,no:'PO-20261223-0'+id.at(-1),salesId:sellers[0].id,customerId:'C01',
    samples:['1','2','3'].map(name=>({name})),data:{sort:'流式分选',custname:'林知远'}}));
  const intakes=orders.map(o=>({...o,orderId:o.id,status:'converted',confirmedAt:'2026-12-23'}));
  const state=syncLabOrders({rev:0,previewScenarios:1,OID:orderId,ORDERS:[],ORD:{},SAMPLES:[],D:{},LIBRARIES:[],LD:{},LOADPLAN:[]},{orders,intakes});
  return {state,orders};
};
const rows=s=>s.SAMPLES.filter(sm=>sm.oid===orderId);
const edit=(s,stage,rows)=>editSamples(s,{stage,orderId,rows,rev:s.rev},actor);
const [a,b,c]=rows(create().state).map(s=>s.id);
const photo='local-145e2238-c5ea-4716-9783-31ce993dd813.jpg';

test('收样按标识改名、删中间行和补收，保留照片、原始清单和其他订单',()=>{
  const {state}=create();state.D[c].recv.recvimg__t=photo;
  const next=edit(state,'recv',[{id:a,name:' 甲 '},{id:c,name:'丙'},{name:'补收'}]).state;
  assert.deepEqual(rows(state).map(x=>x.name),['1','2','3']);
  assert.deepEqual(next.sampleLists[orderId].ordered.map(x=>x.name),['1','2','3']);
  assert.deepEqual(rows(next).map(x=>x.name),['甲','丙','补收']);
  assert.deepEqual(next.D[c].recv,{sname:'丙',recvimg__t:photo});
  assert.deepEqual(next.LIBRARIES,[]);assert.deepEqual(next.LD,{});
  assert.equal(next.D[b],undefined);assert.ok(next.sampleLists[orderId].removed[b].data);
  assert.deepEqual(next.SAMPLES.filter(s=>s.oid!==orderId),state.SAMPLES.filter(s=>s.oid!==orderId));
  assert.equal(next.sampleLists[orderId].history[0].actorId,actor.id);
});

test('分选来源与收样图独立；撤销恢复原名、原标识、原文库，不复制审核',async()=>{
  const {state}=create();state.D[b].recv.recvimg__t=photo;
  state.LIBRARIES.push({id:'legacy',sid:b,no:'HX544',st:{}});state.LD.legacy={};
  state.SAMPLES[1].st.recv={state:'已提交'};state.D[b].dissoc={dnote:'原始记录'};
  const next=edit(state,'dissoc',[{id:a,name:'甲'},{name:'乙-1',sourceId:b},{name:'乙-2',sourceId:b}]).state;
  assert.deepEqual([...attachedPhotos(next)],[photo]);assert.deepEqual(rows(next)[1].st,{recv:{state:'已提交'}});
  assert.deepEqual(next.D[rows(next)[1].id],{recv:{sname:'2'}});
  assert.deepEqual(next.LIBRARIES,[]);
  assert.deepEqual(next.sampleLists[orderId].received.map(s=>s.name),['1','2','3']);
  let result;
  const photos=photoPreview({json:(res,status,data)=>{result=data;},readBody:async req=>JSON.stringify(req.body)});
  await photos.handle({method:'GET'},null,'/lab/api/photo-needs',next);
  const entry=result.orders.find(o=>o.id===orderId);
  assert.deepEqual(entry.receipts.map(s=>s.name),['1','2','3']);
  assert.equal(entry.receipts[1].slots[0].file,photo);assert.equal(entry.samples.some(s=>s.slots.some(p=>p.stage==='recv')),false);
  const restored=edit(next,'reset_sort').state;
  assert.deepEqual(rows(restored),rows(state));assert.deepEqual(restored.D[b],state.D[b]);
  assert.deepEqual(restored.LIBRARIES.filter(l=>[a,b,c].includes(l.sid)),state.LIBRARIES.slice(0,3));
  assert.equal(restored.sampleLists[orderId].received,undefined);
});

test('空名、重名、跨单、过期、归档、已审核、已发报告或计划均不能改清单',()=>{
  const {state}=create(),foreign=state.SAMPLES.at(-1),ok=[{id:a,name:'甲'}];
  for(const rows of [[],[{name:' '}],[{name:'同名'},{name:' 同名'}],[{id:a,name:'甲'},{id:a,name:'乙'}],[foreign],Array(201).fill({name:'甲'})]){
    assert.ok(edit(state,'recv',rows).error);
  }
  for(const row of [{id:a,sourceId:b},{sourceId:foreign.id},{}])assert.ok(edit(state,'dissoc',[{...row,name:'错管'}]).error);
  const body={rev:state.rev,orderId,rows:ok,stage:'recv'};
  assert.ok(editSamples(state,{...body,rev:0},actor).error);
  assert.ok(editSamples(state,body,actor,[{id:orderId,reportSentAt:'today'}]).error);
  for(const change of [s=>s.ORDERS[0].arch={at:'today'},s=>s.SAMPLES[0].st.dissoc={state:'待审核'},
    s=>s.SAMPLES[1].st.dissoc={review:{state:'passed'}},s=>s.LOADPLAN.push({orderId,samples:ok})]){
    const copy=structuredClone(state);change(copy);assert.ok(edit(copy,'recv',ok).error);
  }
  state.ORD[orderId].order.sort='无';assert.ok(edit(state,'dissoc',ok).error);
});

test('普通草稿不能改名、伪造来源或替换清单；销售使用实验清单，业务原单不变',()=>{
  const {state,orders}=create();
  const next=edit(state,'dissoc',[{id:a,name:'甲'},{name:'甲二',sourceId:a}]).state;
  const push=sent=>previewDraft(next,{state:sent,baseState:next});
  for(const change of [s=>s.SAMPLES[0].name='错名',s=>s.D[a].recv.sname='错名',s=>s.SAMPLES[0].sourceId=b,
    s=>s.SAMPLES.reverse(),s=>s.ORD[orderId].dissoc.sort='无']){
    const copy=structuredClone(next);change(copy);assert.equal(push(copy),null);
  }
  assert.deepEqual(push({...next,sampleLists:{}}).sampleLists,next.sampleLists);
  const desk=reportDesk({sellers});desk.sync(next);
  const [view]=desk.list({...sellers[0],role:'sales'},orders);
  assert.deepEqual(view.labSamples.map(s=>s.name),['甲','甲二']);assert.equal(view.qc.total,2);
  assert.deepEqual(view.samples.map(s=>s.name),['1','2','3']);
});
