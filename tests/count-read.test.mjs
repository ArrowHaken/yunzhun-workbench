import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {countValues,createCountReader} from '../demo/count-reader.mjs';
import {countEditable,countQueue,countVersion} from '../demo/count-queue.mjs';
import {photoPreview} from '../demo/photos.mjs';

const line=(i,label,value,score=0.99)=>[[label,0.99,0,i*40,90,i*40+20],[value,score,100,i*40,180,i*40+20]];
const values={fconc:'846000',fviab:'96.6'};
test('只匹配明确标签同一行唯一的高置信度读数',()=>{
  for(const n of ['8.46E+05','8.46×10⁵','8.46 x 10^5','846000']){
    assert.deepEqual(countValues([...line(0,'活细胞数 / mL',n),...line(1,'存活率：','96.6％'),
      ...line(2,'总细胞数/ml','876000'),...line(3,'死细胞数/ml','30000')]),values);
  }
  assert.deepEqual(countValues([...line(0,'live cells/ml','1.22E6'),...line(1,'viability','0%')]),{fconc:'1220000',fviab:'0'});
  assert.deepEqual(countValues([...line(0,'活细胞浓度','12:34'),...line(1,'活率','100.1%')]),{});
  assert.deepEqual(countValues([...line(0,'活细胞数','846000'),...line(1,'活率','96',0.65)]),{});
  assert.deepEqual(countValues([...line(0,'活细胞浓度','846000'),['813000',1,195,0,290,21]]),{});
  assert.deepEqual(countValues([...line(0,'活率','96%'),...line(1,'活率','95%')]),{});
  assert.deepEqual(countValues([...line(0,'活细胞浓度','846000'),...line(1,'总细胞数/ml','946000'),...line(2,'活率','96.6%')]),{});
});

function state(){
  return {rev:0,ORDERS:[{id:'o'}],SAMPLES:['a','b'].map(id=>({id,oid:'o',st:{}})),D:{a:{dissoc:{}},b:{dissoc:{}}}};
}
function setup(lab=state()){
  const jobs=[];
  const save=countQueue({get:()=>lab,commit:next=>{lab=next;},serial:fn=>Promise.resolve(fn()),
    image:file=>file?{digest:file.split('-')[0],bytes:Buffer.from(file)}:undefined,
    readCount:bytes=>{const job=Promise.withResolvers();jobs.push({...job,file:bytes.toString()});return job.promise;}});
  const row=(id='a')=>lab.D[id].dissoc;
  const edit=(fn,retry)=>{const next=structuredClone(lab);next.rev++;fn(next.D.a.dissoc,next.D.b.dissoc,next);save(next,retry);};
  const current=()=>({sid:'a',file:row().countimg__t,version:countVersion(lab,lab.SAMPLES[0])});
  return {jobs,row,edit,lab:()=>lab,preview:save.preview,current,check:save.check};
}

test('核对输入支持仪器指数、上标和整数，区分零与空值，不默默舍入',()=>{
  const initial=state();initial.D.a.dissoc.countimg__t='one';
  const {current,check,row,lab}=setup(initial);
  for(const fconc of ['1.65e+05','1.65 × 10⁵','1.65 x 10^5','165000','1650000e-1']){
    const result=check({...current(),values:{fconc,fviab:'77.80％'}});
    assert.deepEqual(result.kept,[]);assert.deepEqual(row().countRead.checked.values,{fconc:'165000',fviab:'77.8'});
  }
  check({...current(),values:{fconc:'0',fviab:''}});assert.deepEqual([row().fconc,row().fviab],['0','']);
  check({...current(),values:{fconc:'',fviab:'0'}});assert.deepEqual([row().fconc,row().fviab],['','0']);
  const before=structuredClone(lab());
  for(const values of [null,{},[],{fconc:'',fviab:''},{fconc:1,fviab:''},{fconc:'1',fviab:'10',extra:'other'},
    ...['-10','0.1','100.00000000000000001','1e+30','3.5 × 105','NaN','1e','2^3'].map(fconc=>({fconc,fviab:'10'})),
    ...['100.01','-1','%','100.0001','0.1111','1e1','10%%'].map(fviab=>({fconc:'1',fviab}))]){
    assert.equal(check({...current(),values}).code,400,JSON.stringify(values));
  }
  assert.deepEqual(lab(),before);
});

test('核对只接管草稿中的空值、自动值或本图上次回填值，保留原识别和 OA 手填',async()=>{
  const {jobs,edit,check,current,row}=setup();
  edit(a=>{a.countimg__t='one';});await tick();jobs[0].resolve(values);await tick();
  const first=current();edit((a,b)=>{b.fconc='123';});
  assert.deepEqual(check({...first,values:{fconc:'123000',fviab:'80'}}).kept,[]);
  const meta=row().countRead;
  assert.deepEqual(meta.values,values);assert.deepEqual(meta.auto,{});assert.deepEqual(meta.checked.applied,['fconc','fviab']);
  assert.deepEqual([row().fconc,row().fviab],['123000','80']);
  assert.equal(check({...first,values}).code,409);
  edit(a=>{a.fviab='87';a.countRead.checked={id:'forged',values,applied:['fviab']};});
  assert.deepEqual(row().countRead.checked,{...meta.checked,applied:['fconc']});
  const result=check({...current(),values:{fconc:'254000',fviab:'85'}});
  assert.deepEqual(result.kept,['fviab']);assert.deepEqual([row().fconc,row().fviab],['254000','87']);
  assert.notEqual(row().countRead.checked.id,meta.checked.id);assert.deepEqual(row().countRead.checked.applied,['fconc']);
  assert.deepEqual(row().countRead.checked.values,{fconc:'254000',fviab:'85'});
  edit(a=>{a.countimg__t='new';});await tick();assert.equal(row().countRead.checked,undefined);
  assert.equal(check({...current(),file:'one',values}).code,409);assert.equal(current().version,undefined);
  jobs[1].resolve(values);await tick();assert.deepEqual([row().fconc,row().fviab],['254000','87']);
});

test('提交或通过后只记录图片核对；审核变化、重拍、归档均拒绝旧表单',()=>{
  const initial=state();initial.D.a.dissoc={countimg__t:'one',fconc:'123',grade:'A'};
  const {edit,check,current,row,lab}=setup(initial);
  const draft=current();edit((a,b,next)=>{next.SAMPLES[0].st.dissoc={state:'待审核'};});
  assert.equal(check({...draft,values}).code,409);
  const pending=current();check({...pending,values});assert.deepEqual(row().countRead.checked.applied,[]);
  const saved=current();edit((a,b,next)=>{next.SAMPLES[0].st.dissoc={state:'已提交',review:{state:'passed'}};});
  assert.equal(check({...saved,values}).code,409);
  const before=structuredClone(lab());check({...current(),values:{fconc:'125000',fviab:'80'}});
  const {countRead,...formal}=row();assert.deepEqual(formal,initial.D.a.dissoc);assert.deepEqual(countRead.checked.applied,[]);
  assert.deepEqual(lab().SAMPLES,before.SAMPLES);assert.deepEqual(lab().ORDERS,before.ORDERS);
  const old=current();edit(a=>{a.countimg__t='new';});assert.equal(check({...old,values}).code,409);
  const latest=current();edit((a,b,next)=>{next.ORDERS[0].archivedAt='today';});
  assert.equal(check({...latest,values}).code,403);assert.equal(current().version,undefined);
});

test('图片核对接口拒绝访客，核对后不允许重新识别覆盖结果',async()=>{
  const file='local-11111111-1111-1111-1111-111111111111.png';
  const initial=state();initial.D.a.dissoc.countimg__t=file;const {current,check,lab}=setup(initial);
  const api=photoPreview({initialPhotos:{[file]:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='},
    readBody:req=>JSON.stringify(req.body),json:(res,code,body)=>Object.assign(res,{code,body})});
  async function call(role,headers={},operation='photo-check'){
    const res={};
    await api.handle({method:'POST',headers:{'content-type':'application/json',...headers},viewer:{role},body:{...current(),values}},
      res,'/lab/api/'+operation,lab(),{check});
    if(operation==='photo-retry')assert.match(res.body.error,/已核对/);
    return res.code;
  }
  for(const role of ['customer','sales'])assert.equal(await call(role),403);
  assert.equal(await call('staff',{'x-view-token':'qc:token'}),403);assert.equal(lab().rev,0);
  assert.equal(await call('staff'),200);assert.equal(await call('staff',{},'photo-retry'),409);assert.equal(lab().rev,1);
});

test('上传不阻塞；人工输入、清空和提交期间的晚到结果受保护',async()=>{
  const {jobs,row,edit,lab}=setup();
  edit(a=>{a.countimg__t='one';a.fviab='87';});await tick();
  const request=row().countRead.request;
  edit(a=>{a.fconc='9000';a.fviab='';a.countRead={status:'ready',request:'forged',auto:{fconc:'9000'}};});
  assert.equal(row().countRead.request,request);assert.equal(row().countRead.status,'pending');
  jobs[0].resolve(values);await tick();
  assert.deepEqual([row().fconc,row().fviab,row().countRead.auto],['9000','',{}]);
  assert.deepEqual(row().countRead.values,values);
  edit(a=>{a.countimg__t='two';});await tick();
  edit((a,b,next)=>{next.SAMPLES[0].st.dissoc={state:'已通过'};});
  const before=structuredClone(lab());jobs[1].resolve(values);await tick();assert.deepEqual(lab(),before);
});

test('已审核补图只读，手机和 OA 共用一次识别，原件、人工值和版本不变',async()=>{
  const lab=state();lab.SAMPLES[0].st.dissoc={state:'已提交',review:{state:'passed'}};
  const view=setup(lab);
  view.edit(a=>Object.assign(a,{countimg__t:'one',fconc:'1234',grade:'A'}));
  const before=structuredClone(view.lab());
  const a=view.preview('a','one'),b=view.preview('a','one');await tick();
  assert.equal(view.jobs.length,1);view.jobs[0].resolve(values);
  for(const result of [await a,await b,await view.preview('a','one')])assert.deepEqual(result,{read:{status:'ready',values}});
  assert.equal(view.jobs.length,1);assert.deepEqual(view.lab(),before);
});

test('重新编辑：补读原图，只回填空项，已核对优先；保留人工值和其他样本',async()=>{
  const initial=state();initial.SAMPLES[0].st.dissoc={state:'已提交',review:{state:'passed'}};
  initial.D.a.dissoc={countimg__t:'one',fviab:'80'};
  const reopen=(a,b,next)=>{next.SAMPLES[0].st.dissoc={};};
  const a=setup(structuredClone(initial));
  a.edit(reopen);await tick();assert.equal(a.jobs.length,1);a.jobs[0].resolve(values);await tick();
  assert.deepEqual([a.row().fconc,a.row().fviab,a.row('b')],[values.fconc,'80',{}]);
  assert.deepEqual(a.row().countRead.auto,{fconc:values.fconc});
  const b=setup(initial);b.check({...b.current(),values});b.edit(reopen);await tick();
  assert.equal(b.jobs.length,0);assert.equal(b.row().fconc,values.fconc);assert.equal(b.row().fviab,'80');
  assert.deepEqual(b.row().countRead.checked.applied,['fconc']);
});

test('已审核补图即开始识别，关闭拍照页后不依赖前端请求，也不阻塞关联回执',async()=>{
  let lab=state();lab.ORD={o:{}};lab.LIBRARIES=[];
  lab.SAMPLES[0].st.dissoc={state:'已提交',review:{state:'passed'}};
  const file='local-11111111-1111-1111-1111-111111111111.png';
  const api=photoPreview({initialPhotos:{[file]:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='},
    readBody:req=>JSON.stringify(req.body),json:(res,code,body)=>Object.assign(res,{code,body})});
  let calls=0;const task=Promise.withResolvers();
  const save=countQueue({get:()=>lab,commit:next=>{lab=next;},serial:fn=>fn(),image:api.image,
    readCount:()=>{calls++;return task.promise;}});
  const response={};
  await api.handle({method:'POST',headers:{'content-type':'application/json'},body:{sid:'a',stage:'dissoc',field:'countimg',file}},
    response,'/lab/api/photo-link',lab,save);
  assert.equal(response.code,200);assert.equal(response.body.countRead.previewOnly,true);assert.equal(calls,1);
  const linked=structuredClone(lab);assert.deepEqual(linked.D.a.dissoc,{countimg__t:file});
  task.resolve(values);await tick();
  assert.deepEqual(await save.preview('a',file),{read:{status:'ready',values}});
  assert.equal(calls,1);assert.deepEqual(lab,linked);
});

test('只读预览和自动回填共用单个识别进程，换图后拒绝旧结果，故障可恢复',async()=>{
  const lab=state();lab.SAMPLES[0].st.dissoc={state:'待审核'};
  const view=setup(lab);
  view.edit((a,b)=>{a.countimg__t='old';b.countimg__t='draft';});
  const pending=view.preview('a','old');await tick();
  assert.deepEqual(view.jobs.map(job=>job.file),['old']);
  view.edit(a=>{a.countimg__t='new';});view.jobs[0].resolve(values);await tick();
  assert.equal((await pending).code,409);assert.equal(view.jobs[1].file,'draft');
  const preview=view.preview('a','new');await tick();assert.equal(view.jobs.length,2);
  view.jobs[1].resolve(values);await tick();assert.deepEqual(view.row('b').countRead.values,values);
  assert.equal(view.jobs[2].file,'new');view.jobs[2].reject(Error('offline'));
  assert.deepEqual(await preview,{read:{status:'failed',values:{}}});
  const next=view.preview('a','new');await tick();view.jobs[3].resolve({fviab:'0'});
  assert.deepEqual(await next,{read:{status:'review',values:{fviab:'0'}}});
  assert.deepEqual(view.row(),{countimg__t:'new'});
});

test('只读接口仅识别当前样本实际关联的计数图，拒绝报告访客、移除或归档记录',async()=>{
  const lab=state();lab.D.a.dissoc={countimg__t:'one',microimg__t:'other'};
  const view=setup(lab);
  const api=photoPreview({readBody:req=>JSON.stringify(req.body),json:(res,code,body)=>Object.assign(res,{code,body})});
  async function call(body,viewer,headers={}){
    const res={};
    await api.handle({method:'POST',headers:{'content-type':'application/json',...headers},viewer,body},res,
      '/lab/api/photo-preview',view.lab(),{preview:view.preview});
    return res.code;
  }
  const request={sid:'a',file:'one'};
  assert.equal(await call(request,{role:'customer'}),403);
  assert.equal(await call(request,null,{'x-view-token':'qc:token'}),403);
  assert.equal(await call(request,null,{'content-type':'text/plain'}),415);
  assert.equal(await call({sid:'b',file:'one'}),409);
  assert.equal(await call({sid:'a',file:'other'}),409);
  assert.equal(await call({sid:'missing',file:'one'}),403);
  for(const key of ['voided','deletedAt']){
    lab.SAMPLES[0][key]=true;assert.equal(await call(request),403);delete lab.SAMPLES[0][key];
  }
  lab.ORDERS[0].archivedAt='today';assert.equal(await call(request),403);assert.equal(view.jobs.length,0);
});

test('换图或删除后丢弃旧任务；明确改过的值不随图片删除',async()=>{
  const {jobs,row,edit}=setup();
  edit(a=>{a.countimg__t='old';});await tick();
  edit(a=>{a.countimg__t='new';});jobs[0].resolve({fconc:'1'});await tick();
  assert.equal(jobs[1].file,'new');assert.equal(row().fconc,undefined);
  jobs[1].resolve(values);await tick();assert.deepEqual(row().countRead.auto,values);
  edit(a=>{delete a.countRead.auto.fviab;});
  edit(a=>{a.countimg__t='other';});await tick();
  assert.equal(row().fconc,undefined);assert.equal(row().fviab,values.fviab);
  edit(a=>{delete a.countimg__t;});jobs[2].resolve(values);await tick();
  assert.deepEqual(row(),{fviab:values.fviab});
});

test('同图不同文件只读一次，两边提示重复；单图重试跳过缓存，失败可恢复',async()=>{
  const {jobs,row,edit}=setup();
  edit((a,b)=>{a.countimg__t='same-1';b.countimg__t='same-2';b.fconc='9500';});await tick();
  jobs[0].resolve(values);await tick();assert.equal(jobs.length,1);
  assert.ok(row().countRead.duplicate && row('b').countRead.duplicate);
  assert.deepEqual(row('b').countRead.auto,{fviab:values.fviab});
  edit(a=>{delete a.countimg__t;},'b');await tick();assert.equal(row('b').countRead.duplicate,false);
  jobs[1].reject(Error('offline'));await tick();assert.equal(row('b').countRead.status,'failed');
  edit(()=>{},'b');await tick();jobs[2].resolve({fviab:'95'});await tick();
  assert.equal(row('b').countRead.status,'review');assert.deepEqual([row('b').fconc,row('b').fviab],['9500','95']);
});

test('恢复时仅续跑已排队的识别，旧图、已提交、已归档和已移出的记录保持不变',async()=>{
  const lab=state();lab.D.a.dissoc={countimg__t:'one',countRead:{request:'queued',status:'pending'}};
  lab.D.b.dissoc={countimg__t:'legacy'};
  const {jobs,row}=setup(lab);await tick();assert.equal(jobs.length,1);jobs[0].resolve(values);await tick();
  assert.deepEqual(row().countRead.auto,values);assert.deepEqual(row('b'),{countimg__t:'legacy'});
  for(const st of [{state:'已提交'},{state:'待审核'},{state:'已通过'},{review:{state:'passed'}}]){
    const copy=structuredClone(lab);copy.SAMPLES[0].st.dissoc=st;assert.equal(countEditable(copy,copy.SAMPLES[0]),false);
    const paused=setup(copy);await tick();assert.equal(paused.jobs.length,0);
  }
  for(const fields of [{arch:{at:'yesterday'}},{archivedAt:'today'},{voided:true},{cancelled:true},{deletedAt:'today'}]){
    const copy=state();Object.assign(copy.ORDERS[0],fields);assert.equal(countEditable(copy,copy.SAMPLES[0]),false);
  }
  lab.D.a.voided=true;assert.equal(countEditable(lab,lab.SAMPLES[0]),false);assert.equal(countEditable(lab,undefined),false);
});

test('识别进程启动失败可以再次尝试，不让主进程退出',async t=>{
  const original=process.env.YZ_COUNT_PYTHON;
  t.after(()=>{if(original===undefined)delete process.env.YZ_COUNT_PYTHON;else process.env.YZ_COUNT_PYTHON=original;});
  process.env.YZ_COUNT_PYTHON='/missing-yunzhun-reader/python';
  const read=createCountReader();
  for(let i=0;i<2;i++)await assert.rejects(read(Buffer.from('test')),/识别失败/);
});
