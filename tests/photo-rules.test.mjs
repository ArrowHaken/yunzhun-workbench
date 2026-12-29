import test from 'node:test';
import assert from 'node:assert/strict';
import {photoPreview,attachedPhotos,isReportPhoto} from '../demo/photos.mjs';
import {planRuns} from '../demo/run-plan.mjs';

const file='local-11111111-1111-1111-1111-111111111111.png';
const photos=photoPreview({json:(res,status,data)=>Object.assign(res,{status,...data}),readBody:req=>req.body});
const state=sort=>({rev:1,ORDERS:[{id:'o',no:'QA',planRequired:true}],ORD:{o:{order:{sort}}},LOADPLAN:[],
  SAMPLES:['A','B'].map(id=>({oid:'o',id,name:id,st:{recv:{state:'已提交'}}})),D:{A:{},B:{}},
  LIBRARIES:[{sid:'A',id:'1',no:'L1'},{sid:'B',id:'2',no:'L2'}],LD:{}});
async function photoOrder(data){
  const res={};await photos.handle({method:'GET'},res,'/lab/api/photo-needs',data);
  return res.orders[0];
}
const list=async data=>(await photoOrder(data)).samples;

test('收样图选填：零张、一张和历史文件都不计入缺图',async()=>{
  const data=state('无');
  data.D.B.recv={recvimg:'旧留档-23.jpg'};
  for(const saved of [false,true]){
    if(saved)data.sampleLists={o:{received:[{id:'A'},{id:'B'}],removed:{}}};
    for(const ref of ['',file]){
      data.D.A.recv=ref?{recvimg__t:ref}:{};
      const {samples,receipts,missing,total}=await photoOrder(data);
      const slots=(saved?receipts:samples).flatMap(s=>s.slots.filter(p=>p.field==='recvimg'));
      assert.deepEqual(slots.map(p=>[p.file,p.due]),[[ref,false],['',false]]);
      assert.deepEqual([missing,total,...samples.map(s=>s.missing)],[4,4,2,2]);
      assert.ok(receipts.every(s=>s.missing===0));
    }
  }
});

test('分选图按方式显示；磁珠仅可内部留档，改为流式不串图，其他及无不展示历史图',async()=>{
  const data=state('磁珠分选');data.D.A.sort={beadimg__t:file};
  const keys=async()=> (await list(data))[0].slots.filter(slot=>slot.stage==='sort');
  assert.deepEqual((await keys()).map(p=>[p.field,p.label,p.file,isReportPhoto(p)]),[['beadimg','磁珠分选图',file,false]]);
  assert.equal((await list(data))[1].slots.find(p=>p.field==='beadimg').due,false);
  assert.equal(photos.reportSlots(data,data.SAMPLES[0],'磁珠分选','qa').length,3);
  data.ORD.o.dissoc={sort:'流式分选'};
  assert.deepEqual((await keys()).map(p=>[p.field,p.file,p.due]),[['sortimg','',true]]);
  assert.deepEqual(photos.reportSlots(data,data.SAMPLES[0],'流式分选','qa')[3],{label:'流式分选图'});
  for(const sort of ['无','其他','其他（流式）']){
    data.ORD.o.dissoc.sort=sort;assert.deepEqual(await keys(),[]);
  }
  assert.ok(attachedPhotos(data).has(file));
});

test('油包水仅按销售计划列图位，未上机和未选不列，执行图阻止错误改挂',async()=>{
  const data=state('无'),order=data.ORDERS[0],user={name:'QA'};
  for(const sample of data.SAMPLES)sample.st.dissoc={review:{state:'passed'}};
  assert.ok((await list(data)).every(s=>!s.slots.some(p=>p.field==='gem')));
  const res={};await photos.handle({method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({sid:'A',stage:'load',field:'gem',file:''})},res,'/lab/api/photo-link',data);
  assert.equal(res.status,403);
  const items=[{name:'A',execCount:2},{name:'B',execCount:0}];
  const {next}=planRuns(data,order,items,null,user);
  const rows=await list(next);
  assert.deepEqual(rows.filter(s=>s.slots.some(p=>p.field==='gem')).map(s=>s.name),['A-1','A-2']);
  assert.deepEqual(rows[1].slots.map(p=>p.field),['gem']);
  next.D[rows[1].id].load={gem__t:file};
  assert.throws(()=>planRuns(next,order,[{name:'A',execCount:1},items[1]],next.LOADPLAN[0],user),/已有执行记录/);
});
