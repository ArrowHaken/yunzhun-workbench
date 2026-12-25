import test from 'node:test';
import assert from 'node:assert/strict';
import {annualOrders,syncLabOrders} from '../demo/order-sync.mjs';
import {recordOperationStarts,firstSubmittedReceipt} from '../yunzhun-light-oa/order-record.mjs';
import {syncOrderRecords} from '../yunzhun-staff-desk/handoff.mjs';
import {reportDesk,staffRows,portalRows} from '../demo/reports.mjs';
import {sellers} from '../demo/roles.mjs';

const lab=()=>({ORDERS:[1,2,3,4].map(n=>({id:'old'+n,no:'PO-1223-0'+n})),OID:'old1',ORD:{old1:{recv:{op:'已保存'}}},
  SAMPLES:[],D:{},LIBRARIES:[],LD:{},LOADPLAN:[{orderId:'old1',notice:{orderNo:'PO-1223-01'}}],rev:9});
const ids={customerId:'C02',salesId:sellers[1].id};
const order={...ids,id:'o1',no:'PO-20261223-01',unitPrice:'996.12',inviteId:'private',data:{intakeId:'i1',expPrice:996.12,
  custname:'林老师',custorg:'南澜研究院',stype:'新鲜组织',species:'小鼠',ship:'冰袋/碎冰',send:'2026-12-23',salesname:sellers[1].name},
  samples:['cell-1','cell-2','cell-3'].map(name=>({name}))};
const item={...ids,id:'i1',orderId:'o1',confirmedAt:'2026-12-23',status:'converted',code:'private'};
const store={orders:[order,{id:'history',no:'PO-20250101-01'}],intakes:[item]};
const clock=new Date('2026-12-23T03:00:00Z');
function receive(before,indate){
  const next=structuredClone(before);next.rev++;
  next.SAMPLES[0].st.recv={state:'已提交'};
  next.ORD[next.SAMPLES[0].oid].recv.indate=indate;
  return recordOperationStarts(before,next,{ok:true,id:'editor'},clock);
}

test('转单与照片不触发开工；收样确认证据仅回传原业务单一次',()=>{
  const staff=structuredClone(store),before=syncLabOrders(lab(),staff);
  before.D[before.SAMPLES[0].id].recv.recvimg__t='saved';
  assert.equal(firstSubmittedReceipt(before,'lab-o1',clock),null);
  assert.equal(syncOrderRecords(staff,before),false);
  const saved=receive(before,'2026-12-22');
  assert.equal(syncOrderRecords(staff,saved),true);
  assert.equal(staff.orders[0].actualStartedAt,'2026-12-22');assert.equal(staff.orders[0].startEvidence.sourceId,'lab-o1');
  assert.equal(syncLabOrders(saved,staff),saved);assert.equal(syncOrderRecords(staff,saved),false);
  assert.equal(staff.financeRevision,1);assert.deepEqual(staff.orders[1],store.orders[1]);
});

test('历史短号只允许明确绑定、唯一旧号和精确 2026 扩年号的收样回写',()=>{
  const no='PO-1209-01',id='lab-'+no,full='PO-20261209-01';
  const staff=()=>({orders:[{id:no,no,labOrderId:id}]});
  const before=syncLabOrders({rev:1,ORDERS:[{id,no,actualStartedAt:''}],ORD:{[id]:{recv:{arrive:'2026-12-09'}}},
    SAMPLES:[{id:'a',oid:id,st:{}}],D:{a:{recv:{}}}},staff());
  assert.deepEqual(before.ORDERS[0],{id,no:full,legacyNo:no,actualStartedAt:''});
  const s=staff();assert.equal(syncOrderRecords(s,before),false);assert.equal(s.orders[0].actualStartedAt,undefined);
  assert.equal(firstSubmittedReceipt(before,id,clock),null);
  const saved=receive(before,'2026-12-10');
  assert.equal(syncOrderRecords(s,saved),true);assert.equal(s.orders[0].actualStartedAt,'2026-12-10');
  assert.equal(s.orders[0].startEvidence.sourceId,id);assert.equal(syncOrderRecords(s,saved),false);
  for(const edit of [o=>delete o.labOrderId,o=>o.labOrderId='lab-other',o=>o.id='other',o=>o.sign={labOrderId:'other'},
    (_,r)=>r.id='lab-wrong',(_,r)=>r.legacyNo='PO-1209-02',(_,r)=>delete r.legacyNo,(_,r)=>r.no='PO-20251209-01',
    (_,r)=>r.no='PO-20261209-02',(_,r)=>r.sourceOrderId='other',(_,r)=>r.startEvidence.stage='load',
    (_,r)=>delete r.startEvidence.sampleId,(_,r)=>r.recordHistory[0].action='archive',
    (_,r,rows)=>rows.push({...r,id:'other'}),(_,r,rows)=>rows.push({...r,no:'other'}),
    (_,r,rows)=>rows.push({id:'other',no:'different',legacyNo:no}),(_,r,rows)=>rows.push({id:'other',no}),
    (o,r,rows,orders)=>orders.push({id:'other',no:full}),(o,r,rows,orders)=>orders.push({...o,id:'other'}),
    (o,r,rows,orders)=>orders.push({...o,no:'other'})]){
    const local=staff(),remote=structuredClone(saved);
    edit(local.orders[0],remote.ORDERS[0],remote.ORDERS,local.orders);
    const prior=structuredClone(local);
    assert.equal(syncOrderRecords(local,remote),false,String(edit));assert.deepEqual(local,prior);
  }
});

test('旧号冲突只顺延流程样例，保留通知、草稿、原单、三份样本；重复同步不覆盖',()=>{
  const before=lab(),s=syncLabOrders(before,store);
  assert.deepEqual(before,lab());assert.equal(s.rev,10);assert.equal(s.OID,'old1');
  assert.equal(s.ORDERS[0].no,'PO-20261223-05');assert.equal(s.ORDERS[0].legacyNo,'PO-1223-01');
  assert.equal(s.LOADPLAN[0].notice.orderNo,s.ORDERS[0].no);assert.deepEqual(s.ORD.old1,before.ORD.old1);
  assert.deepEqual(s.ORDERS.map(o=>o.no),['05','02','03','04','01'].map(n=>'PO-20261223-'+n));
  const row=s.ORDERS.at(-1);assert.equal(row.sourceOrderId,order.id);assert.equal(row.actualStartedAt,'');
  assert.equal(s.ORD[row.id].order.ship,order.data.ship);assert.deepEqual(s.ORD[row.id].recv,{});
  assert.deepEqual(s.SAMPLES.map(x=>x.name),order.samples.map(x=>x.name));
  assert.deepEqual(s.LIBRARIES,[]);assert.deepEqual(s.LD,{});
  assert.doesNotMatch(JSON.stringify(s),/private|Price|996\.12|inviteId|confirmedAt|code/);
  s.D[s.SAMPLES[0].id].recv.recvimg__t='saved';s.SAMPLES[0].st.recv={state:'已提交'};
  assert.equal(syncLabOrders(s,store),s);
  const restored=JSON.parse(JSON.stringify(s));assert.equal(syncLabOrders(restored,store),restored);
});

test('纯生信不新建关联单；恢复旧快照只保留原单原归属的历史关联',()=>{
  const history=syncLabOrders(lab(),store);
  const pure=structuredClone(store);pure.orders[0].data.kit='分析服务';
  const origin=annualOrders(lab(),pure),stamp=history.updatedAt;
  assert.equal(syncLabOrders(origin,pure),origin);
  const restored=syncLabOrders(origin,pure,stamp,history.ORDERS);
  assert.deepEqual(restored.ORDERS,history.ORDERS);
  assert.deepEqual(restored.SAMPLES,history.SAMPLES);
  assert.equal(syncLabOrders(restored,pure),restored);
  for(const key of ['sourceOrderId','id','no','customerId','salesId']){
    const changed={...history.ORDERS.at(-1),[key]:'other'};
    assert.equal(syncLabOrders(origin,pure,stamp,[changed]),origin);
  }
});

test('未确认、撤回、归属不符和历史财务单不进入实验端',()=>{
  for(const change of [{confirmedAt:''},{status:'new'},{discardedAt:'today'},{customerId:'C03'},{salesId:'other'},{id:'other'}]){
    assert.equal(syncLabOrders(lab(),{...store,intakes:[{...item,...change}]}).ORDERS.length,4);
  }
  assert.equal(syncLabOrders(lab(),{...store,orders:[{...order,cancelled:true}]}).ORDERS.length,4);
});

test('平台与读长逐项优先取订单快照，再取已确认登记；旧单只补明确归属的缺项',()=>{
  const staff=structuredClone(store);
  Object.assign(staff.intakes[0],{seq:true,platform:'华大',readlen:100});
  Object.assign(staff.orders[0].data,{platform:' novaseq ',readlen:' '});
  const next=syncLabOrders(lab(),staff),id=next.ORDERS.at(-1).id;
  assert.equal(next.ORD[id].order.platform,'novaseq');assert.equal(next.ORD[id].order.readlen,'100');
  assert.equal(next.ORD[id].order.noseq,false);
  next.ORD[id].order.platform='真迈';delete next.ORD[id].order.readlen;
  next.LIBRARIES.push({id:'legacy',sid:next.SAMPLES[0].id,no:'HX544',st:{}});
  next.LD.legacy={seq:{readlen:'PE50'}};
  const restored=syncLabOrders(next,staff);
  assert.equal(restored.rev,next.rev+1);assert.equal(next.ORD[id].order.readlen,undefined);
  assert.equal(restored.ORD[id].order.platform,'真迈');assert.equal(restored.ORD[id].order.readlen,'100');
  assert.deepEqual(restored.LD,next.LD);assert.deepEqual(restored.ORDERS,next.ORDERS);
  assert.equal(syncLabOrders(restored,staff),restored);
  for(const change of [(s)=>s.intakes[0].seq=false,(s)=>s.orders[0].data.noseq=true,
    (s)=>s.intakes.push({...s.intakes[0],id:'other'}),(s)=>s.orders[0].data.intakeId='other',
    (_,l)=>l.ORDERS.at(-1).salesId='other',(_,l)=>l.ORDERS.push({...l.ORDERS.at(-1),id:'other'}),
    (_,l)=>l.ORD[id].order.seqmode='不测序',(_,l)=>l.ORDERS.at(-1).arch={at:'2026-12-24'}]){
    const s=structuredClone(staff),l=structuredClone(next);change(s,l);
    assert.equal(syncLabOrders(l,s),l,String(change));
  }
});

test('同一客户、内勤、销售不重列，原单报价和实验报告分别保留，旧报告链接只因编号升级而不失效',()=>{
  const old=lab();old.ORDERS=[];old.LOADPLAN=[];
  const s=syncLabOrders(old,store),desk=reportDesk({sellers});
  for(const sample of s.SAMPLES)sample.st.dissoc={state:'已提交',review:{state:'passed',grade:'B',at:'2026-12-23'}};
  desk.sync(s);const viewer={...sellers[1],role:'sales'};
  const list=desk.list(viewer,store.orders);assert.equal(list.length,1);
  assert.equal(list[0].id,order.id);assert.equal(list[0].unitPrice,order.unitPrice);assert.equal(list[0].qc.report.samples.length,3);
  assert.ok(list[0].reportCode);assert.equal(desk.list({...sellers[0],role:'sales'},store.orders).length,0);
  assert.equal(staffRows(s,desk.snapshot(),store).length,0);assert.equal(portalRows(desk.snapshot(),ids.customerId,store.orders).length,0);
  const prior=structuredClone(desk.snapshot());prior[0].qc.report.no='PO-1223-01';prior[0].reportSentAt='2026-12-23';
  s.ORDERS[0].legacyNo=prior[0].qc.report.no;
  const restored=reportDesk({sellers,initialReports:prior});restored.sync(s);
  assert.equal(restored.snapshot()[0].code,list[0].reportCode);assert.equal(restored.snapshot()[0].reportSentAt,'2026-12-23');
});
