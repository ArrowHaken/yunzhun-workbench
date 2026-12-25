import test from 'node:test';
import assert from 'node:assert/strict';
import {changeRecord,preserveRecords,validDay,recordOperationStarts,firstSubmittedReceipt} from '../yunzhun-light-oa/order-record.mjs';
import {estimateRate,labStartOf,syncOrderRecords,receiveNotice} from '../yunzhun-staff-desk/handoff.mjs';
import {reconcile,checkResult} from '../yunzhun-gridsheet/server/shared-fields.mjs';
import {editorLayout,storageLayout} from '../yunzhun-gridsheet/server/sheet-layout.mjs';
import {registerRoute} from '../shared-register.mjs';

test('台账按批保存送测时间，旧记录不补日期，后续提交不能改动流水',async()=>{
  const old={status:{a:'sent'},g:{a:10},total:{a:100},extra:[{id:'b',vendor:'site',parent:'a',g0:90}]};
  const store={registers:{test:{revision:5,data:old,at:'2026-01-01T00:00:00Z'}}};
  const handle=registerRoute({dataset:'test',read:()=>store,transaction:fn=>fn(store),readBody:req=>JSON.stringify(req.body),
    json:(_,code,json)=>({code,...json})});
  const call=(data,revision)=>handle({method:data?'PUT':'GET',headers:{'content-type':'application/json'},
    body:{dataset:'test',revision,data,sentAt:{a:'2020-01-01',b:'2020-02-02'}}},{setHeader(){}},
    {id:'member',canReadRegister:true,canWriteRegister:true});
  assert.deepEqual((await call()).sentAt,{});
  const next=structuredClone(old);
  Object.assign(next.status,{b:'sent',c:'sent'});next.g.b=90;
  const receipt=await call(next,5);
  assert.equal(receipt.code,200);assert.equal(receipt.revision,6);
  const {at,sentAt}=await call();
  assert.match(at,/Z$/);assert.deepEqual(sentAt,{b:at,c:at});assert.deepEqual(receipt.sentAt,sentAt);
  const before=structuredClone(store);
  for(const change of [r=>delete r.status.a,r=>r.status.b='cancel',r=>r.g.b=7,r=>r.total.a=50,r=>r.extra.pop(),
    r=>r.extra[0].g0=5,r=>r.extra[0].parent='c',r=>r.extra.push({id:'x',parent:'a',vendor:'site',g0:80})]){
    const altered=structuredClone(next);change(altered);
    assert.equal((await call(altered,6)).code,409);assert.deepEqual(store,before);
  }
  next.status.d='cancel';
  assert.equal((await call(next,5)).code,409);
  assert.deepEqual((await call(next,6)).sentAt,sentAt);
  assert.deepEqual((await call()).sentAt,sentAt);
});

test('分表按编号映射空行和错序行，保留独有值、列宽、样式及其他工作表',()=>{
  const source={sheets:[
    {id:'one',colCount:42,colWidths:{0:115,22:137,37:126,41:129},rowHeights:{2:45},
      cells:{'0:0':{v:'A'},'2:0':{v:'B'},'0:22':{v:'first'},'2:23':{v:'previous'},'2:37':{v:'two',s:{bold:true}},
        '0:39':{v:'note'},'2:41':{v:'last'},'3:41':{s:{bold:true}}}},
    {id:'sheet-seq',colCount:18,colWidths:{0:91,14:161,16:94,17:112},selection:{r:4,c:17,ar:4,ac:16},
      cells:{'0:0':{v:'B'},'4:0':{v:'A'},'4:14':{v:'local'},'4:16':{v:'third'},'0:17':{v:'fifth'}}},
    {id:'misc',cells:{'0:0':{v:'other'}}}
  ]};
  const copy=structuredClone(source),page=structuredClone(editorLayout(source));
  const [a,b]=page.sheets;
  assert.deepEqual([a.colCount,b.colCount],[23,21]);
  assert.deepEqual(Object.keys(a.cells).sort(),['0:0','0:22','2:0']);
  assert.deepEqual(a.colWidths,{0:115,22:137});assert.deepEqual(a.rowHeights,{2:45});
  assert.deepEqual(b.colWidths,{0:91,14:161,16:126,17:94,19:112,20:129});
  assert.deepEqual(b.selection,{r:4,c:19,ar:4,ac:17});
  assert.deepEqual(b.cells['0:16'],source.sheets[0].cells['2:37']);
  assert.deepEqual(['0:1','4:14','4:17','4:18','0:19','0:20'].map(k=>b.cells[k].v),['previous','local','third','note','fifth','last']);
  const saved=storageLayout(source,page);
  assert.deepEqual(saved.sheets[0],{...source.sheets[0],cells:{...source.sheets[0].cells,'0:38':{v:'third'},'2:40':{v:'fifth'}}});
  assert.deepEqual(saved.sheets[1].cells,{...source.sheets[1].cells,'0:1':{v:'previous'}});
  assert.deepEqual(saved.sheets[2],source.sheets[2]);
  delete b.cells['0:1'];b.cells['0:16'].v='changed';b.cells['4:19']={v:'new'};b.colWidths[20]=145;
  const next=storageLayout(saved,page);
  assert.equal(next.sheets[0].cells['2:23'],undefined);assert.equal(next.sheets[1].cells['0:1'],undefined);
  assert.equal(next.sheets[0].cells['2:37'].v,'changed');assert.equal(next.sheets[0].colWidths[41],145);
  assert.equal(next.sheets[0].cells['0:40'].v,'new');assert.equal(next.sheets[1].cells['4:17'].v,'new');
  assert.deepEqual(editorLayout(next),page);assert.deepEqual(source,copy);
});

test('分表遇到历史冲突、重号或旧列结构不覆盖，明确清空不回填',()=>{
  const original={sheets:[{id:'one',colCount:42,cells:{'2:0':{v:'A'},'2:23':{v:'old'}}},
    {id:'sheet-seq',colCount:18,cells:{'0:0':{v:'A'},'0:1':{v:'other'}}}]};
  assert.throws(()=>editorLayout(original),/不一致/);
  original.sharedPending=[[JSON.stringify(['A','seqdate']),'old']];
  assert.equal(editorLayout(original).sheets[1].cells['0:1'].v,'other');
  delete original.sheets[1].cells['0:1'];
  const view=editorLayout(original);
  assert.equal(view.sheets[1].cells['0:1'],undefined);
  assert.equal(storageLayout(original,view).sheets[0].cells['2:23'],undefined);
  assert.throws(()=>storageLayout(original,original),/列结构/);
  view.sheets[0].cells['3:0']={v:'A'};assert.throws(()=>storageLayout(original,view),/重复/);
  delete view.sheets[0].cells['3:0'];delete view.sheets[1].cells['0:0'];assert.throws(()=>storageLayout(original,view),/不对应/);
  const other={sheets:[{id:'unrelated',colCount:42}]};assert.equal(editorLayout(other),other);
});

const now=new Date('2026-12-21T16:01:02Z'),viewer={ok:true,id:'editor',name:'经办人'};
const order={id:'L',no:'PO-01'},initial={ORDERS:[order],rev:4};
const change=(state,action,extra={})=>changeRecord(state,{...order,action,revision:state.rev,...extra},viewer,now);
const desk=()=>({orders:[{id:'D',no:order.no,labOrderId:'L',sign:{snapshot:{total:500}}}]});
const archive={reason:'客户确认结束',delivered:'第一期已交付',by:'冒名'};
const submitted={state:'已提交',by:'填表人',at:'2026-12-21 16:00'};
function operationDraft(){
  return {...initial,ORD:{L:{recv:{arrive:'2026-09-01',opdate:'2026-09-01'},dissoc:{opdate:'2026-12-20'}}},
    SAMPLES:['a','b','c'].map(id=>({id,oid:'L',st:{}})),D:{a:{recv:{recvimg:'a.jpg'}},b:{},c:{}},
    LIBRARIES:[{id:'ref',sid:'b',st:{}}],LD:{ref:{lib:{ampdate:'2026-10-06',libdate:'2026-10-08'},seq:{seqdate:'2026-10-20'}}}};
}
function saveOperation(prev,edit){
  const next=structuredClone(prev);next.rev++;edit(next);
  return recordOperationStarts(prev,next,viewer,now);
}
test('送样、收样预填、草稿、照片、待审和其他环节不触发开工，禁止手填',()=>{
  const state=saveOperation(operationDraft(),s=>{
    s.ORD.L.order={senddate:'2026-09-01'};
    s.SAMPLES[0].st={recv:{at:submitted.at},dissoc:submitted,load:submitted};
    s.D.a.dissoc={operationDay:'2026-12-03'};s.D.a.load={onmachine:'是'};
    s.SAMPLES[1].st.recv={...submitted,state:'待审核'};s.SAMPLES[2].st.recv={...submitted,state:'草稿'};
    s.LIBRARIES[0].st={amplification:submitted,library_prep:submitted,seq:submitted};
  });
  assert.deepEqual(state.ORDERS,initial.ORDERS);assert.equal(firstSubmittedReceipt(state,'L',now),null);
  assert.equal(change(state,'start',{actualStartedAt:'2026-12-19'}).status,400);
  assert.equal(preserveRecords(state,{ORDERS:[{...order,actualStartedAt:'2026-12-19'}]}),false);
  assert.equal(preserveRecords(state,{ORDERS:[{...order,data:{actualStartedAt:'2026-12-19'}}]}),false);
  assert.equal(syncOrderRecords(desk(),state),false);
});
test('只认本单有效实收，不认作废、继承状态、错单或无效日期，缺日期不取当前日',()=>{
  for(const edit of [s=>s.SAMPLES[0].voided=true,s=>s.D.a.voided=true,s=>s.SAMPLES[0].sourceId='b',
    s=>s.SAMPLES[0].st.recv.splitInherited=true,s=>s.SAMPLES[0].splitFrom={sid:'b'},s=>s.D.a.recv.indate=123,
    s=>s.SAMPLES[0].oid='other',s=>s.ORDERS[0].cancelled=true,
    s=>s.D.a.recv.indate='2026-02-30',s=>s.ORD.L.recv.arrive='2026-12-23',
    s=>{s.ORD.L.recv={opdate:'2026-12-01'};delete s.SAMPLES[0].st.recv.at;}]){
    const state=saveOperation(operationDraft(),s=>{s.SAMPLES[0].st.recv={...submitted};edit(s);});
    assert.equal(state.ORDERS[0].actualStartedAt,undefined);assert.equal(firstSubmittedReceipt(state,'L',now),null);
  }
  const archived=change(operationDraft(),'archive',archive).state;
  assert.deepEqual(saveOperation(archived,s=>{s.SAMPLES[0].st.recv=submitted;}).ORDERS,archived.ORDERS);
});
test('首次同批取有效入库日期最早一份；后续跨天、重开、重试、改序都保留原件',()=>{
  const prev=operationDraft(),first=saveOperation(prev,s=>{
    s.D.a.recv.indate='2026-12-21';s.D.b.recv={arrive:'2026-12-18'};
    s.SAMPLES[0].st.recv=submitted;s.SAMPLES[1].st.recv=submitted;
  });
  const o=first.ORDERS[0],staff=desk(),row=staff.orders[0];
  assert.equal(o.actualStartedAt,'2026-12-18');assert.equal(o.recordHistory.length,1);
  assert.deepEqual(o.startEvidence,{day:o.actualStartedAt,source:'receipt',stage:'recv',field:'arrive',sampleId:'b',
    at:now.toISOString(),userId:viewer.id,by:viewer.name});
  assert.equal(o.recordHistory[0].action,'start');assert.equal(preserveRecords(first,prev),false);
  assert.equal(syncOrderRecords(staff,first),true);assert.equal(row.actualStartedAt,o.actualStartedAt);
  assert.equal(estimateRate(row,'2026-12-21').rate,3.5);assert.equal(row.startEvidence.sourceId,'L');
  const reopened=saveOperation(first,s=>{delete s.SAMPLES[1].st.recv;s.ORD.L.recv.arrive='2026-12-22';});
  const later=saveOperation(reopened,s=>{
    s.D.c.recv={indate:'2026-11-15'};s.SAMPLES[2].st.recv=submitted;s.SAMPLES[1].st.recv=submitted;
    s.SAMPLES.reverse();
  });
  for(const state of [reopened,later,saveOperation(later,()=>{}),first]){
    assert.deepEqual(state.ORDERS,first.ORDERS);assert.equal(syncOrderRecords(staff,state),false);
  }
  assert.equal(staff.financeRevision,1);assert.equal(row.labDateReview,undefined);
});
test('只读比对取北京时间、支持原实收清单，旧提交不因保存草稿而补写',()=>{
  const state=operationDraft(),sample=state.SAMPLES.shift();
  sample.st.recv={...submitted,at:'2026-12-21T16:00:00Z'};
  state.ORD.L.recv={};state.sampleLists={L:{received:[{id:'a'}],removed:{a:{sample,data:state.D.a}}}};
  const before=structuredClone(state);
  assert.deepEqual(firstSubmittedReceipt(state,'L',now),{day:'2026-12-22',sampleId:'a',stage:'recv',field:'at'});
  assert.equal(firstSubmittedReceipt(state,'other',now),null);assert.deepEqual(state,before);
  state.ORD.L.recv.indate='2026-12-20T23:00:00-05:00';
  assert.equal(firstSubmittedReceipt(state,'L',now).day,'2026-12-21');
  state.ORD.L.recv.indate='2026-12-20 23:00';
  assert.equal(firstSubmittedReceipt(state,'L',now).day,'2026-12-20');
  assert.deepEqual(saveOperation(state,s=>{s.D.b.recv={recvimg:'b.jpg'};}).ORDERS,initial.ORDERS);
  const later=saveOperation(state,s=>{s.SAMPLES[0].st.recv=submitted;s.D.b.recv={indate:'2026-12-22'};});
  assert.equal(later.ORDERS[0].actualStartedAt,'2026-12-20');assert.equal(later.ORDERS[0].startEvidence.sampleId,'a');
});
test('历史人工原件、已核和锁账提成不改；冲突仅列待核，错单不传',()=>{
  const manual=operationDraft(),day='2026-11-01';
  manual.ORDERS=[{...order,actualStartedAt:day,startEvidence:{day,userId:'old',at:'2026-11-01T12:00:00Z'},
    recordHistory:[{action:'start',actualStartedAt:day,userId:'old',revision:1}]}];
  const receive=s=>{s.SAMPLES[0].st.recv=submitted;};
  assert.deepEqual(saveOperation(manual,receive).ORDERS,manual.ORDERS);
  const nested={...manual,ORDERS:[{...order,data:{actualStartedAt:day}}]};
  assert.deepEqual(saveOperation(nested,receive).ORDERS,nested.ORDERS);
  for(const ORDERS of [[],[order],[{...nested.ORDERS[0],no:'other'}]])assert.equal(preserveRecords(nested,{ORDERS}),false);
  const first=saveOperation(operationDraft(),receive);
  for(const status of ['confirmed','held']){
    const store=desk();store.commissionReviews=[{orderId:'D',month:'2026-12',status}];
    if(status==='held')store.commissionLocks={'2026-12':{}};
    const reviews=structuredClone(store.commissionReviews);
    syncOrderRecords(store,first);assert.equal(store.orders[0].actualStartedAt,undefined);
    assert.equal(store.orders[0].labDateReview.day,'2026-09-01');assert.deepEqual(store.commissionReviews,reviews);
  }
  const wrong=structuredClone(first);wrong.ORDERS[0].sourceOrderId='other';
  assert.equal(syncOrderRecords(desk(),wrong),false);
});
test('旧明细和月结统一用自然月；缺凭据和旧方案不臆算',()=>{
  const o={actualStartedAt:'2026-07-01'};
  assert.equal(estimateRate(o,'2026-08-01').rate,3.5);
  assert.equal(estimateRate(o,'2026-08-02').rate,2.5);
  assert.equal(estimateRate({...o,serviceType:'纯生信'},'2026-12-01').rate,5);
  assert.equal(estimateRate(o,'2024-12-31').rate,null);
  assert.equal(estimateRate({at:o.actualStartedAt},'2026-10-01').rate,null);
});
test('归档受身份、版本和原单约束，撤销保留留痕，整包更新不能改写',()=>{
  assert.equal(changeRecord(initial,{},{}).status,403);
  assert.equal(change(initial,'archive',{...archive,revision:3}).status,409);
  assert.equal(change(initial,'archive',{...archive,no:'other'}).status,409);
  assert.equal(change(initial,'archive',{reason:'  '}).status,400);
  const saved=change(initial,'archive',archive);
  assert.equal(saved.body.archive.by,viewer.name);assert.equal(order.arch,undefined);
  assert.equal(change(saved.state,'archive',archive).status,409);
  assert.equal(preserveRecords(saved.state,structuredClone(saved.state)),true);
  for(const ORDERS of [[order],[],[order,order],[{...saved.state.ORDERS[0],no:'other'}]]){
    assert.equal(preserveRecords(saved.state,{ORDERS}),false);
  }
  const undone=change(saved.state,'undo');assert.equal(undone.body.archive,null);
  assert.equal(undone.state.ORDERS[0].recordHistory[1].previous.reason,archive.reason);
  assert.equal(change(undone.state,'undo').status,409);
});
test('归档及撤销跨端只作用于同单；旧快照、重号、无回执和独立归档均不覆盖',()=>{
  const s=desk(),first=change(initial,'archive',archive).state,second=change(first,'undo').state;
  const signed=structuredClone(s.orders[0].sign);
  assert.equal(syncOrderRecords(s,first),true);assert.equal(s.orders[0].archive.delivered,archive.delivered);
  assert.equal(syncOrderRecords(s,first),false);assert.equal(syncOrderRecords(s,{ORDERS:[]}),false);
  assert.equal(syncOrderRecords(s,second),true);assert.equal(syncOrderRecords(s,first),false);
  assert.equal(s.orders[0].archive,undefined);assert.deepEqual(s.orders[0].sign,signed);
  const local=desk();local.orders[0].archive={at:'other'};
  syncOrderRecords(local,first);syncOrderRecords(local,second);assert.equal(local.orders[0].archive.at,'other');
  const mixed=desk();mixed.orders[0].labOrderId='bad';assert.equal(syncOrderRecords(mixed,first),false);
  delete mixed.orders[0].labOrderId;
  assert.equal(syncOrderRecords(mixed,{ORDERS:[...first.ORDERS,{...order,id:'L2'}]}),false);
  assert.equal(syncOrderRecords(mixed,first),true);
});
test('开工日按北京时间校验，签名、建单和进度日期不能代替；已核原件保留',()=>{
  assert.equal(labStartOf({at:'2026-01-01',progress:[{status:'passed',updatedAt:'2026-01-01'}],sign:{signedAt:'2026-01-01'}}),'');
  assert.equal(validDay('2026-12-22',now),true);
  for(const day of ['2026-12-23','2026-02-29','2026-13-01',''])assert.equal(validDay(day,now),false);
  const start=saveOperation(operationDraft(),s=>{s.ORD.L.recv.indate='2026-12-10';s.SAMPLES[0].st.recv=submitted;});
  assert.equal(change(start,'start',{actualStartedAt:'2026-12-09'}).status,400);
  const s=desk();syncOrderRecords(s,start);assert.equal(s.orders[0].actualStartedAt,'2026-12-10');
  assert.equal(s.orders[0].startEvidence.userId,viewer.id);assert.equal(s.financeRevision,1);
  const locked=desk();locked.commissionReviews=[{orderId:'D',status:'confirmed',month:'2026-11'}];
  syncOrderRecords(locked,start);assert.equal(locked.orders[0].actualStartedAt,undefined);assert.ok(locked.orders[0].labDateReview);
  const other=desk();other.orders[0].actualStartedAt='2026-12-01';syncOrderRecords(other,start);
  assert.equal(other.orders[0].actualStartedAt,'2026-12-01');assert.equal(other.orders[0].labDateReview.day,'2026-12-10');
  syncOrderRecords(other,change(start,'archive',archive).state);
  assert.equal(other.financeRevision,1);assert.equal(other.orders[0].archive.reason,archive.reason);
});
test('通知送达、人工已读分别确认，错单、错版本或重复确认无效',()=>{
  const s=desk(),o=s.orders[0],notice={id:'N',revision:2,orderNo:o.no,targetId:'L',at:now.toISOString()};
  o.planDelivery={id:'N',revision:2,delivered:null};
  for(const x of [{id:'N2'},{revision:1},{targetId:'M'},{orderNo:'PO-02'}])assert.equal(receiveNotice(o,{...notice,...x}),false);
  const sample={...initial,LOADPLAN:[{orderId:'L',notice}]};
  syncOrderRecords(s,sample);assert.ok(o.planDelivery.delivered);assert.equal(o.planDelivery.readAt,undefined);
  const input={noticeId:'N',noticeRevision:2};
  assert.equal(change(sample,'read',{...input,noticeRevision:1}).status,409);
  const read=change(sample,'read',input);syncOrderRecords(s,read.state);
  assert.equal(o.planDelivery.readBy,viewer.name);assert.equal(change(read.state,'read',input).status,409);
});

const pair=(left,right)=>({left,right,fields:['note','label'],idField:'id'});
const a={id:'a',note:'原值',label:'甲'},b={id:'b',note:'保留',label:'乙'};
const previous=pair([a,b],[b,a]);
test('共享表按编号匹配，没传字段保留，主动清空跨保存保留；不接受回填、丢行或重复',()=>{
  const changed=pair([a,b],[b,{...a,note:''}]);
  const saved=reconcile(changed,{previous});assert.equal(saved.blocked,false);
  const reopened={...changed,pending:saved.pending};
  const result=reconcile(reopened);assert.equal(result.rows[0].note,'');assert.deepEqual(result.rows[1],b);
  assert.equal(checkResult(reopened,result,result.rows),true);
  for(const output of [[a,b],[b],[...result.rows,b]])assert.equal(checkResult(reopened,result,output),false);
  assert.equal(reconcile(pair([a],[{id:'a'}])).rows[0].note,'原值');
  const resave=reconcile(reopened,{previous:reopened});assert.deepEqual(resave.pending,saved.pending);
  const second=reconcile(pair([{...a,label:'丙'},b],changed.right),{previous:reopened});
  assert.deepEqual(second.rows[0],{...a,label:'丙',note:''});
  const same={...a,note:'共同修改'},agreed=pair([same,b],[b,same]);
  const both=reconcile(agreed,{previous});assert.equal(both.blocked,false);
  assert.equal(checkResult(agreed,both,[a,b]),false);
  assert.equal(checkResult(agreed,both,[b,same]),true);
});
test('双边异改、无基线分歧、漏号、重号、删行暂停，来源差额只统计',()=>{
  const x={...a,note:'新值'},y={...a,note:''};
  assert.ok(reconcile(pair([a],[y])).blocked);
  assert.ok(reconcile(pair([x,b],[y,b]),{previous}).counts.conflicts);
  assert.ok(reconcile(pair([a,a],[a,b])).counts.duplicates);
  assert.ok(reconcile(pair([{}],[b])).counts.missing);
  assert.ok(reconcile(pair([a],[a]),{previous}).counts.removed);
  const diff=reconcile(previous,{sourceIds:['c']});assert.equal(diff.counts.sheetOnly,2);
  assert.equal(diff.counts.sourceOnly,1);assert.equal(diff.blocked,false);assert.deepEqual(diff.rows,[a,b]);
});
