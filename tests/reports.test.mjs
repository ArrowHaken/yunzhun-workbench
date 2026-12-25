import test from 'node:test';
import assert from 'node:assert/strict';
import {reportDesk} from '../demo/reports.mjs';
import {sellers} from '../demo/roles.mjs';

const viewer={role:'customer',scope:'customer',id:'session',customerId:'client'};
const json=(res,status,body)=>Object.assign(res,{status,body});
function fixture(){
  const order={id:'lab-one',sourceOrderId:'business-one',salesId:sellers[0].id,customerId:'client',no:'PO-20261222-01'};
  const state={ORDERS:[order],ORD:{[order.id]:{order:{sort:'无'}}},LIBRARIES:[],LOADPLAN:[],
    SAMPLES:['a','b','c'].map(id=>({id,name:id,oid:order.id,st:{dissoc:{review:{state:'passed',grade:'B',at:'2026-12-23'}}}})),
    D:{a:{dissoc:{grade:'A',fviab:0,fclump:'0',fdebris:' ',dnote:'private'}},
      b:{dissoc:{ftotal:0}},c:{voided:true,dissoc:{fviab:'private'}}}};
  const desk=reportDesk({sellers,json});
  desk.sync(state);
  return {order,state,desk};
}
async function read(desk,state,{id='lab-one',token='',user=viewer,path='/api/qc-report/'+id,query=''}={}){
  const req={url:'/customer'+path+query,method:'GET',headers:{'x-view-token':token}};
  const res={setHeader(){}};
  await desk.handle(req,res,'customer',path,user,{},state);
  return res;
}

test('客户报告按有效样本显示五项，保留定稿等级、零值和缺项；销售快照仍为原四项',async()=>{
  const {state,desk}=fixture();
  const before=structuredClone(state),saved=structuredClone(desk.snapshot());
  const {body:{report}}=await read(desk,state,{id:'business-one'});
  assert.deepEqual(report.samples.map(s=>[s.name,s.grade]),[['a','B'],['b','B']]);
  assert.deepEqual(report.gradeCounts,{A:0,B:2,C:0,D:0});
  assert.deepEqual(report.samples[0].items.map(i=>i.name),['活细胞总数','活细胞浓度','活率','结团率','碎片率']);
  assert.deepEqual(report.samples[0].items.map(i=>i.unit),['个','个/mL','%','%','%']);
  assert.deepEqual(report.samples[0].items.map(i=>i.text),['','','0','0','']);
  assert.deepEqual(report.samples[1].items.map(i=>i.text),['0','','','','']);
  assert.deepEqual(report.gradeGuide.map(g=>[g.grade,g.gradeDesc]),[['A','合格'],['B','低风险'],['C','中风险'],['D','高风险']]);
  assert.ok(report.samples.every(s=>s.gradeDesc==='低风险' && s.risks.length));
  assert.equal(report.recvStatus,'');assert.equal(report.senddate,'');assert.deepEqual(report.parts,[]);
  assert.deepEqual(report.samples[0].photos.map(p=>p.label),['收样图','细胞计数图','显微镜下图']);
  assert.ok(report.samples.every(s=>s.photos.every(p=>p.url==='')));
  assert.doesNotMatch(JSON.stringify(report),/private|salesId|customerId|dnote|__t|__abs|YQ-|上机建议|推荐上机|--force/);
  assert.deepEqual(state,before);
  assert.deepEqual(desk.snapshot(),saved);
  assert.equal(saved[0].qc.report.format,2);
  assert.deepEqual(saved[0].qc.report.samples[0].items.map(i=>i.name),['活细胞总数','活力','结团率','杂质比']);
  Object.assign(state.D.a.dissoc,{fvol:'1',fconc:'2×10⁴'});
  Object.assign(state.D.b.dissoc,{fvol:0,fconc:'1',ftotal:'',__ftotal:' '});
  state.ORD['lab-one'].dissoc={sort:'流式分选'};
  desk.sync(state);
  const fresh=(await read(desk,state)).body.report;
  assert.deepEqual(fresh.samples.map(s=>s.items[0].text),['2 万','0']);
  assert.deepEqual(fresh.samples.map(s=>s.items[1].text),['2×10⁴','1']);
  assert.equal(fresh.samples[0].photos[3].label,'流式分选图');
  delete state.D.b.dissoc.fconc;
  state.D.b.dissoc.__ftotal='3';
  desk.sync(state);
  assert.equal((await read(desk,state)).body.report.samples[1].items[0].text,'3');
});

test('送样、收样和文库数据只在查看时投影，兼容上门、旧总量和不测序，不公开内部备注',async()=>{
  const {state,desk,order}=fixture();
  const batch=state.ORD[order.id];
  Object.assign(batch.order,{senddate:'2026-12-22',kittype:'10X 5端 v2',remark:'private',
    parts:[{name:'主库',amount:0,unit:'G',price:'private'},{name:'TCR',amount:'',unit:'M'}]});
  batch.recv={ok:'合格',op:'private',warn:'private'};
  state.D.a.dissoc.fconc=0;
  state.SAMPLES[0].st.dissoc.review.grade='C';state.SAMPLES[1].st.dissoc.review.grade='D';
  desk.sync(state);
  const [saved]=structuredClone(desk.snapshot());
  const token='qc:'+saved.code;
  const get=async()=> (await read(desk,state,{token})).body.report;
  const report=await get();
  assert.equal(report.senddate,'2026-12-22');assert.equal(report.recvStatus,'合格');assert.equal(report.kit,batch.order.kittype);
  assert.equal(report.samples[0].items[1].text,'0');assert.equal(report.note,'');
  assert.deepEqual(report.gradeCounts,{A:0,B:0,C:1,D:1});
  assert.deepEqual(report.samples.map(s=>s.gradeDesc),['中风险','高风险']);
  assert.deepEqual(report.parts,[{name:'主库',amount:'0',unit:'G'},{name:'TCR',amount:'',unit:'M'}]);
  assert.doesNotMatch(JSON.stringify(report),/private/);
  Object.assign(batch.order,{visit:true,visitDate:batch.order.senddate,senddate:'',parts:[],seqamount:0,sequnit:'M'});
  batch.recv.ok='不合格';
  desk.sync(state);
  const visit=await get();
  assert.equal(visit.visit,true);assert.equal(visit.visitDate,'2026-12-22');assert.equal(visit.senddate,'');
  assert.equal(visit.recvStatus,'不合格');assert.deepEqual(visit.parts,[{name:'',amount:'0',unit:'M'}]);
  batch.order.noseq=true;
  const none=await get();assert.equal(none.noseq,true);assert.deepEqual(none.parts,[]);
  assert.deepEqual(desk.snapshot()[0].qc.report,saved.qc.report);
});

test('单份和本人授权均先投影再生成说明，图片也按回调图位读取；旧码、销售原件与回执不变',async()=>{
  const {state,desk}=fixture();
  const [old]=structuredClone(desk.snapshot());
  Object.assign(old,{reportSentAt:'2026-12-23',reportSentBy:'seller'});
  const token='qc:'+old.code, key='k'.repeat(43), query='?photo=0.'+key;
  let calls=0,reads=0;
  const custom=reportDesk({sellers,json,initialReports:[old],getReportView({order,report,rows,state,slots}){
    calls++;
    assert.equal(order.no,old.no);assert.deepEqual(rows.map(s=>s.id),['a','b']);
    assert.equal(slots.length,2);assert.equal(slots[0][1].label,'细胞计数图');
    assert.equal(report.gradeCounts,undefined);assert.equal(report.samples[0].gradeDesc,undefined);
    const first=report.samples[0];
    first.grade=state.D[rows[0].id].dissoc.grade;
    first.items.find(i=>i.name==='碎片率').text=0;
    first.items.reverse();first.dnote='private';first.photos=[{url:'private'}];
    const photos=slots.map(row=>row.slice());
    photos[0][1]={label:slots[0][1].label,key,read(){reads++;return null;}};
    photos[0].push({label:'油包水图',key:'z'.repeat(43),read(){reads++;throw Error('不应读取旧图');}});
    return {report:{...report,title:'质检单',note:'仅本单可见',internal:'private'},slots:photos};
  }});
  custom.sync(state);
  const before=structuredClone({state,orders:custom.snapshot()});
  assert.equal(calls,0);
  for(const access of [{token},{id:'business-one'}]){
    const {body:{report}}=await read(custom,state,access);
    assert.equal(report.title,'质检单');assert.equal(report.note,'仅本单可见');
    assert.doesNotMatch(JSON.stringify(report),/油包水图/);
    assert.equal((await read(custom,state,{...access,query:'?photo=0.'+'z'.repeat(43)})).status,404);
    assert.deepEqual(report.gradeCounts,{A:1,B:1,C:0,D:0});
    assert.deepEqual(report.samples.map(s=>[s.grade,s.gradeDesc]),[['A','合格'],['B','低风险']]);
    assert.deepEqual(report.samples[0].risks,[]);assert.match(report.samples[1].risks[0],/双胞率/);
    assert.equal(report.samples[0].items.at(-1).text,'0');assert.match(report.riskNotes.join(''),/碎片/);
    assert.doesNotMatch(JSON.stringify(report),/private|dnote|customerId|salesId|YQ-/);
    assert.equal(report.samples[0].photos[1].url,'api/qc-report/'+(access.id || old.id)+query);
    assert.equal((await read(custom,state,{...access,query})).status,404);
    assert.equal((await read(custom,state,{...access,query:'?photo=1.'+key})).status,404);
  }
  assert.equal(calls,8);assert.equal(reads,2);
  assert.equal((await read(custom,state,{token:'qc:expired',query})).status,403);
  assert.equal((await read(custom,state,{user:{...viewer,customerId:'other'},query})).status,404);
  assert.equal((await read(custom,state,{token,id:'business-one',query})).status,403);
  assert.equal(calls,8);
  custom.sync(state);
  assert.deepEqual({state,orders:custom.snapshot()},before);
  assert.deepEqual(custom.snapshot()[0].qc.report,old.qc.report);
  assert.equal(custom.snapshot()[0].reportSentAt,old.reportSentAt);assert.equal(custom.snapshot()[0].code,old.code);
  state.SAMPLES[0].st.dissoc.review.state='pending';
  assert.equal((await read(custom,state,{token,query})).status,403);assert.equal(calls,8);
});

test('模板不得调换样本或错配图位',async()=>{
  const {state}=fixture();
  for(const getReportView of [({report})=>({report:{samples:report.samples.reverse()}}),({slots})=>({slots:slots.slice(1)})]){
    const custom=reportDesk({sellers,json,getReportView});custom.sync(state);
    assert.equal((await read(custom,state)).status,403);
  }
});

test('模板或照片读取失败不会把内部路径发给客户',async()=>{
  const {state}=fixture();
  const key='x'.repeat(43),query='?photo=0.'+key;
  const unavailable=()=>{throw Object.assign(Error('/private/not-for-customers'),{code:'ENOENT'});};
  const desk=reportDesk({sellers,json,getReportView({slots}){
    slots[0][0]={label:'收样图',key,read:unavailable};return {slots};
  }});
  desk.sync(state);
  const missing=await read(desk,state,{query});
  assert.equal(missing.status,404);assert.equal(missing.body.error,'照片未上传');
  const failed=reportDesk({sellers,json,getReportView:unavailable});failed.sync(state);
  const response=await read(failed,state);
  assert.equal(response.status,503);assert.equal(response.body.error,'报告暂时无法读取');
});

test('PO-20261222-02 LU-22 保留原报告 0.03、旧查询码及回执，不用备用字段覆盖原读数',async()=>{
  const {state,desk,order}=fixture();
  order.no='PO-20261222-02';state.SAMPLES[0].name='LU-22';state.SAMPLES[1].voided=true;
  const values=state.D.a.dissoc={__ftotal:'0.03',fvol:'0.03',fconc:'1.06*100000'};
  const before=structuredClone(state);
  desk.sync(state);
  const [old]=JSON.parse(JSON.stringify(desk.snapshot()));
  delete old.qc.report.format;
  old.qc.report.samples[0].items=[{name:'活细胞总数',text:'0.03'}];
  old.reportSentAt='2026-12-23';
  const restored=reportDesk({sellers,json,initialReports:[old]});
  restored.sync(state);
  const token='qc:'+old.code;
  const sample=(await read(restored,state,{token})).body.report.samples[0];
  assert.equal(sample.name,'LU-22');assert.equal(sample.items[0].text,'0.03');assert.equal(sample.grade,'B');
  assert.equal(sample.items[1].text,'1.06*100000');
  assert.deepEqual(state,before);
  values.fconc='1.06×10⁵';restored.sync(state);
  assert.equal(restored.snapshot()[0].code,old.code);assert.equal(restored.snapshot()[0].reportSentAt,old.reportSentAt);
  assert.equal((await read(restored,state,{token})).body.report.samples[0].items[0].text,'0.03');
});

test('只在无原读数时补算，区分明确指数、普通乘法、未记录和零',()=>{
  const {state,desk}=fixture();
  const display=(values)=>{
    state.D.a.dissoc=values;desk.sync(state);
    return desk.snapshot()[0].qc.report.samples[0].items[0].text;
  };
  const fields={fvol:'0.03',fconc:'1.06*100000'};
  assert.equal(display({...fields,__ftotal:0}),'0');
  assert.equal(display({...fields,ftotal:'0.0300'}),'0.0300');
  assert.equal(display({...fields,__ftotal:'0.03',ftotal:'0'}),'0.03');
  for(const fconc of ['1.06x10^5','1.06×10⁵','1.06 * 100000','1.06e5','106000']){
    assert.equal(display({fvol:'0.03',fconc}),'3180',fconc);
  }
  assert.equal(display({fvol:'0.03',fconc:'1'}),'0.03');
  assert.equal(display({fvol:'1',fconc:'2*10'}),'20');
  assert.equal(display({fvol:'1',fconc:'0'}),'0');
  for(const fconc of ['',null,'1.06x10 5','1*2*3','1e999','1.06×10^','not a number']){
    assert.equal(display({fvol:'0.03',fconc}),'',String(fconc));
  }
});

test('紧凑版旧快照、旧编号、缺失可选字段和无关更新不重发，报告内容变更使原码过期',async()=>{
  const {state,desk,order}=fixture();
  const [old]=JSON.parse(JSON.stringify(desk.snapshot()));
  const prior=old.qc.report;
  delete prior.format;
  prior.no=order.legacyNo='PO-1222-01';
  prior.samples[0].items=[{name:'活力',text:'0'},{name:'结团率',text:'0'}];
  prior.samples[1].items=[];
  old.reportSentAt='2026-12-23';old.reportSentBy='seller';
  const restored=reportDesk({sellers,json,initialReports:[old]});
  restored.sync(state);
  state.D.a.dissoc.dnote='other';state.rev=42;
  restored.sync(state);
  const [upgraded]=restored.snapshot();
  assert.equal(upgraded.code,old.code);assert.equal(upgraded.reportSentAt,old.reportSentAt);
  assert.equal(upgraded.reportSentBy,old.reportSentBy);
  const token='qc:'+old.code;
  assert.equal((await read(restored,state,{token})).status,200);
  state.D.a.dissoc.fclump='1';
  restored.sync(state);
  assert.notEqual(restored.snapshot()[0].code,old.code);
  assert.equal((await read(restored,state,{token})).status,403);
  assert.equal((await read(restored,state,{token,path:'/api/session'})).status,403);
  const stale=reportDesk({sellers,json,initialReports:[old]});stale.sync(state);
  assert.notEqual(stale.snapshot()[0].code,old.code);
});

test('单份码不借用完整会话，其他客户和单次登记不可读；撤审、改归属、归档、作废均使旧码失效',async()=>{
  const {state,desk}=fixture();
  const token='qc:'+desk.snapshot()[0].code;
  assert.equal((await read(desk,state,{token,id:'business-one'})).status,403);
  assert.equal((await read(desk,state,{token,path:'/api/profile'})).status,403);
  assert.equal((await read(desk,state,{user:{...viewer,customerId:'other'}})).status,404);
  assert.equal((await read(desk,state,{user:{...viewer,scope:'intake'}})).body,undefined);
  for(const change of [s=>s.SAMPLES[1].st.dissoc.review.state='pending',s=>s.ORDERS[0].customerId='second',
    s=>s.ORDERS[0].salesId=sellers[1].id,s=>s.ORDERS[0].arch={at:'today'},s=>s.ORDERS[0].voided=true,
    s=>s.ORDERS[0].deletedAt='today',s=>s.ORDERS[0].cancelled=true]){
    const f=fixture(),key='qc:'+f.desk.snapshot()[0].code;
    change(f.state);f.desk.sync(f.state);
    assert.equal((await read(f.desk,f.state,{token:key})).status,403);
  }
});
