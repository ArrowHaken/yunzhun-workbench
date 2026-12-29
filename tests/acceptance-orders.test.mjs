import assert from 'node:assert/strict';
import {once} from 'node:events';
import test from 'node:test';
import {demo} from './preview.mjs';
import {client} from './feedback-flow.mjs';
import gradeInputs from '../yunzhun-light-oa/grade-inputs.cjs';

const options={original:true,monthly:true,liveUI:true,acceptance:true};
async function start(t){
  const server=demo(options).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return client('http://127.0.0.1:'+server.address().port);
}

test('试用订单不能加进已有的工作台或写入持久存储',()=>{
  for(const extra of [{initialStore:{}},{initialLab:{}},{initialBooks:[]},{checkpoint:()=>{}},{persistence:{}}]){
    assert.throws(()=>demo({...options,...extra}),/全新的本机预览/);
  }
});

test('两份邀约、八张试用单：未收样、缺项、草稿、免审和同单待审状态一致',async t=>{
  const api=await start(t),{state}=await api('/lab/api/state');
  const orders=[];
  for(const [seller,name,status] of [['1','罗嘉敏','saved'],['2','方雅琴','filled']]){
    const headers={'x-demo-seller':seller};
    const {invites}=await api('/sales/api/invites',null,headers);
    assert.deepEqual(invites.map(i=>[i.customerName,i.status]),[[name,status]]);
    const view=await api('/sales/api/orders',null,headers);
    assert.deepEqual(view.intakes.map(i=>i.customer),seller==='2'?[name]:[]);
    orders.push(...view.orders.filter(o=>o.id.startsWith('batch-')));
  }
  assert.equal(orders.length,8);
  assert.equal(new Set(orders.map(o=>o.no)).size,8);
  for(const order of orders){
    const match=state.ORDERS.filter(o=>o.sourceOrderId===order.id);
    assert.deepEqual(match.map(o=>[o.id,o.no]),[[order.labOrderId,order.no]]);
  }
  const row=key=>orders.find(o=>o.no==='PO-202612'+key);
  assert.ok(!row('29-01').actualStartedAt);
  assert.equal(row('28-02').qc.pendingReview,0);
  assert.equal(row('27-02').qc.pendingReview,0);
  assert.equal(row('27-01').qc.pendingReview,2);
  const mixed=row('28-03').qc;
  assert.deepEqual([mixed.total,mixed.pendingReview,mixed.pending,mixed.ready],[4,2,3,false]);
  const sample=name=>state.SAMPLES.find(s=>s.name===name);
  const data=name=>state.D[sample(name).id].dissoc;
  assert.equal(sample('HT-28-C').st.dissoc.review.auto,true);
  assert.ok(!gradeInputs.complete(data('HT-28-D')));
  assert.ok(gradeInputs.complete(data('NL-27-A')));
  assert.ok(!sample('NL-27-A').st.dissoc?.state);
  for(const s of state.SAMPLES)if(s.st.dissoc?.review)assert.ok(gradeInputs.complete(state.D[s.id].dissoc),s.name);
});

test('发布计划才发号：同单多条执行记录，Index 和手动同步后的两张云表没有重号或缺行',async t=>{
  const api=await start(t);
  const book=()=>api('/gridsheet/api/documents/demo/workbook?view=identity');
  async function check(){
    const {state}=await api('/lab/api/state'),{rows}=await api('/register/api/library-archive');
    const {oaRows,payload}=await book();
    const references=state.LIBRARIES.map(l=>l.no).sort();
    assert.equal(new Set(references).size,references.length);
    for(const ref of references)assert.match(ref,/^(?:H|HX|CF|CFX)26\d{4}$/);
    assert.deepEqual(rows.map(r=>r.ref).sort(),references);
    const identity=r=>[r.ref,r.orderNo,r.runName,r.orderG];
    assert.deepEqual(oaRows.map(identity).sort(),rows.map(identity).sort());
    for(const sheet of payload.sheets.slice(0,2)){
      const refs=Object.entries(sheet.cells).filter(([pos])=>pos.endsWith(':0')).map(([,cell])=>cell.v);
      assert.deepEqual(refs.sort(),references);
    }
    for(const o of state.ORDERS){
      const plan=state.LOADPLAN.find(p=>p.orderId===o.id);
      if(o.planRequired && !plan)assert.ok(!rows.some(r=>r.orderNo===o.no),o.no);
      if(plan)assert.ok(o.actualStartedAt && plan.samples.length,o.no);
    }
    return rows;
  }
  const before=await check();
  assert.deepEqual(before.filter(r=>r.orderNo==='PO-20261225-01').map(r=>r.runName),['NL-25-A-1','NL-25-A-2','NL-25-B']);
  const order=(await api('/sales/api/orders')).orders.find(o=>o.no==='PO-20261226-01');
  const path='/sales/api/orders/'+order.labOrderId,code=order.reportCode;
  assert.ok(code && !order.reportSentAt);
  await api(path+'/report-sent',{code});
  assert.ok(!(await api('/register/api/library-archive')).rows.some(r=>r.orderNo===order.no));
  await api(path+'/load-plan',{code,samples:order.samples.map(s=>({name:s.name,execCount:1}))});
  const sync=async()=>api('/gridsheet/api/sync',{documentId:'demo',baseRevision:(await book()).revision});
  assert.equal((await sync()).stats.added,2);
  assert.equal((await sync()).stats.added,0);
  assert.equal((await check()).filter(r=>r.orderNo===order.no).length,2);
});

test('试用单可直接发起签认：只含两份计费项目，带测试签章但不替客户签名',async t=>{
  const api=await start(t),orderNo='PO-20261224-01';
  const order=(await api('/sales/api/orders')).orders.find(o=>o.no===orderNo);
  assert.ok(order.canIssueProject);
  const link=await api('/sales/api/orders/'+order.id+'/sign-link',{orderNo});
  const {canSign,document}=await api('/customer/api/project-sign',null,{'x-view-token':new URL(link.url).searchParams.get('sign')});
  assert.ok(canSign && !document.signature);
  assert.deepEqual([document.orderNo,document.quantity,document.total],[orderNo,2,6400]);
  assert.deepEqual(document.samples,['YX-24-A','YX-24-B']);
  assert.ok(document.companySeal && document.sellerSignature.signature && document.providerPhone);
});
