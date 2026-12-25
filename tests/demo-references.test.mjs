import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanDemoReferences,checkDemoReferences} from '../demo/demo-references.mjs';
import {planRuns} from '../demo/run-plan.mjs';

function snapshot(){
  const order={id:'lab-1',sourceOrderId:'o-1',no:'PO-20261223-01'};
  const lab={rev:36,previewScenarios:1,ORDERS:[order],ORD:{'lab-1':{order:{kittype:'10X 5端 v3（GEMX）+TCR'}}},LOADPLAN:[],SAMPLES:[],LIBRARIES:[],D:{},LD:{}};
  for(let n=1;n<=3;n++){
    const sid='e-'+n,id='ref-o-1-'+n;
    lab.SAMPLES.push({id:sid,oid:order.id,st:{},name:'sample-'+n});lab.D[sid]={load:{emul:'1'},recv:{sname:'sample-'+n}};
    lab.LIBRARIES.push({id,sid,no:order.no+'-0'+n,st:{}});lab.LD[id]={lib:{},seq:{},add:{}};
  }
  const sheets=['sheet-1','sheet-seq'].map((id,i)=>{
    const cells={};for(let n=48;n<=126;n++){
      cells[n+':0']={v:'YZ26'+String(n).padStart(4,'0')};if(!i)cells[n+':5']={v:'SPRI'};
    }
    return {id,cells};
  });
  return [{schema:1,lab,reports:[],submissions:[]},new Map([['demo',{document:{id:'demo',revision:19},payload:{sheets}}]]),{},{}];
}
test('只移除无人使用的旧占位，保留样本和草稿；重跑不动版本，发计划后按同组规则分配',()=>{
  const args=snapshot(),before=structuredClone(args),{records,books,stats}=cleanDemoReferences(...args);
  assert.deepEqual(args,before);assert.deepEqual(stats,{removedLibraries:3,removedRows:79,libraries:0,sheetRows:0});
  const {lab}=records;assert.equal(lab.rev,37);assert.equal(books.get('demo').document.revision,20);
  assert.deepEqual(lab.D,before[0].lab.D);assert.deepEqual(lab.SAMPLES,before[0].lab.SAMPLES);assert.ok(lab.ORDERS[0].planRequired);
  const again=cleanDemoReferences(records,books,{},{});assert.deepEqual(again.records,records);assert.deepEqual(again.books,books);
  const {next}=planRuns(lab,lab.ORDERS[0],lab.SAMPLES.map(s=>({name:s.name,execCount:1})),null,{name:'QA'});
  assert.deepEqual(next.LIBRARIES.map(l=>l.no),['CFX1','TFX1','CFX2','TFX2','CFX3','TFX3']);
  assert.equal(checkDemoReferences(next,books.get('demo')).libraries,6);
  for(const invalid of ['CFX1','TFX5','TFX2','TFX1G','YZ260001']){
    next.LIBRARIES[1].no=invalid;assert.throws(()=>checkDemoReferences(next,books.get('demo')));
  }
});
test('任一占位有下游引用、编辑或缺行时整批停止',()=>{
  for(const change of [([r])=>r.lab.LD['ref-o-1-1'].seq.outG='0',([r])=>r.submissions.push({id:'ref-o-1-1'}),
    ([,b])=>b.get('demo').payload.sheets[0].cells['48:7']={v:'保留'},([,b])=>delete b.get('demo').payload.sheets[0].cells['51:0'],
    ([,,s])=>s.extra=['PO-20261223-01-01'],([,,,a])=>a.reports=[{ref:'YZ260110'}]]){
    const args=snapshot();change(args);const before=structuredClone(args);
    assert.throws(()=>cleanDemoReferences(...args));assert.deepEqual(args,before);
  }
});
