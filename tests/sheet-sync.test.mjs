import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {preparePlan} from './feedback-flow.mjs';
import {fixedValues,initialCheckpoint,sequencingView,syncWorkbook,withSequencingDefaults} from '../demo/sheet-sync.mjs';
import {editorColumns,identityLayout} from '../yunzhun-gridsheet/server/sheet-layout.mjs';

function fixtures(){
  const lab={previewScenarios:1,rev:12,ORDERS:[{id:'O'}],SAMPLES:[{id:'S',oid:'O'}],D:{S:{}},
    LIBRARIES:[{id:'a',sid:'S',no:'A',st:{}},{id:'b',sid:'S',no:'B',st:{}}],
    LD:{a:{lib:{purlot:'PC-A'}},b:{seq:{seqlot:'SQ-B'}}}};
  const payload={sheets:editorColumns.map((cols,i)=>({id:i?'sheet-seq':'sheet-1',rowCount:6,colCount:cols.length,
    cells:{'0:0':{v:i?'B':'A'},'4:0':{v:i?'A':'B'},['0:'+cols.indexOf(i?'seqlot':'purlot')]:{v:i?'SQ-B':'PC-A',s:{color:'green'}}}}))};
  fixedValues(payload);
  return {lab,book:{document:{id:'demo',revision:6},payload,sync:initialCheckpoint(lab,payload)}};
}
const sync=({lab,book})=>syncWorkbook(book,lab,{baseRevision:book.document.revision,documentId:'demo'});
const demulCol=editorColumns[0].indexOf('demul');
function demul(book,ref){
  const {cells}=book.payload.sheets[0];
  const id=Object.keys(cells).find(k=>k.endsWith(':0') && cells[k].v===ref);
  return id && cells[id.split(':')[0]+':'+demulCol]?.v;
}

test('破乳方式按编号取本行、整批、订单的已登记类型，错序、多库、未选及归档互不串值',()=>{
  const {lab,book}=fixtures();
  lab.ORD={O:{order:{kittype:'登记 10X',noseq:true},load:{kittype2:'已核 华大 甲'}}};
  lab.SAMPLES.push({id:'T',oid:'O',sourceSampleId:'S'});
  lab.D.T={load:{kittype2:'已核 10X 乙'}};lab.LIBRARIES[1].sid='T';
  lab.LIBRARIES.push({id:'c',sid:'S',no:'C'});
  book.payload.sheets[0].cells['0:'+demulCol]={v:' ',s:{bold:true}};
  const before=structuredClone({lab,book}),opened=withSequencingDefaults(book,lab);
  assert.deepEqual({lab,book},before);assert.deepEqual(opened.sync,book.sync);
  assert.deepEqual(opened.payload.sheets[0].cells['0:'+demulCol],{v:'MGI',s:{bold:true}});
  assert.deepEqual(['A','B','C'].map(ref=>demul(opened,ref)),['MGI','10X',undefined]);
  const first=sync({lab,book});
  assert.deepEqual(['A','B','C'].map(ref=>demul(first.book,ref)),['MGI','10X','MGI']);
  assert.deepEqual(first.lab,lab);assert.equal(first.summary.stats.added,1);assert.equal(first.summary.stats.pulled,3);
  assert.equal(sync(first).summary.stats.pulled,0);
  first.lab.ORDERS[0].arch={at:'2026-12-01'};
  assert.equal(sync(first).summary.stats.locked,0);
  first.book.payload.sheets[0].cells['0:'+demulCol].v='10X';
  const blocked=sync(first);assert.equal(blocked.summary.stats.locked,1);assert.deepEqual(blocked.lab,first.lab);
  lab.ORD.O.load.kittype2='';lab.SAMPLES[1].loadExcluded=true;
  assert.deepEqual(['A','B'].map(ref=>demul(withSequencingDefaults(book,lab),ref)),['10X',undefined]);
  for(const kittype of ['','未知','华大 / 10X','=10X']){
    lab.ORD.O.order={kittype,platform:'华大',noseq:true};
    assert.equal(demul(withSequencingDefaults(book,lab),'A'),' ');
    assert.equal(sync({lab,book}).summary.stats.pulled,0);
  }
  lab.ORD.O.order={kittype:'10X'};lab.ORDERS[0].arch={at:'2026-12-01'};
  assert.equal(withSequencingDefaults(book,lab),book);assert.equal(sync({lab,book}).summary.stats.pulled,0);
});

test('破乳方式仅更新未动过的自动值，保留同值旧格、人工修订、提交锁和双方冲突',()=>{
  const {lab,book}=fixtures();
  lab.ORD={O:{order:{kittype:'10X'}}};
  const b='4:'+demulCol;
  book.payload.sheets[0].cells[b]={v:'10X'};
  book.sync=initialCheckpoint(lab,book.payload);
  const saved=sync({lab,book:withSequencingDefaults(book,lab)});
  assert.deepEqual(saved.lab,lab);assert.equal(saved.summary.stats.pulled,0);
  saved.lab.ORD.O.order.kittype='修订 华大';
  const view=withSequencingDefaults(saved.book,saved.lab),changed=sync(saved);
  for(const result of [view,changed.book])assert.deepEqual(['A','B'].map(ref=>demul(result,ref)),['MGI','10X']);
  assert.equal(changed.summary.stats.pulled,1);assert.deepEqual(changed.lab,saved.lab);
  const roundtrip=sync({lab:saved.lab,book:view});
  roundtrip.lab.ORD.O.order.kittype='未知';
  const unmatched=sync(roundtrip);
  assert.equal(demul(unmatched.book,'A'),'');assert.equal(demul(unmatched.book,'B'),'10X');
  assert.deepEqual(unmatched.lab,roundtrip.lab);
  changed.lab.LD.a.lib.demul='10X';
  const checked=sync(changed);assert.equal(demul(checked.book,'A'),'10X');
  assert.equal(demul(withSequencingDefaults(changed.book,changed.lab),'A'),'10X');
  checked.book.payload.sheets[0].cells['0:'+demulCol].v='MGI';
  const manual=sync(checked);assert.equal(manual.summary.stats.pushed,1);assert.equal(manual.lab.LD.a.lib.demul,'MGI');
  checked.lab.LIBRARIES[0].st.amplification={state:'已提交'};
  assert.equal(sync(checked).summary.stats.locked,1);
  checked.lab.LIBRARIES[0].st={};checked.lab.LD.a.lib.demul='旧值';
  const conflict=sync(checked);
  assert.deepEqual(conflict.summary.conflicts.map(c=>[c.no,c.key]),[['A','demul']]);
  assert.equal(demul(conflict.book,'A'),'MGI');assert.equal(conflict.lab.LD.a.lib.demul,'旧值');
});

test('云表身份列跟随编号而非行序，公式、选区与列宽往返不变，身份值不写回',()=>{
  const {book:{payload}}=fixtures();
  const [first,second]=payload.sheets;
  first.cells['0:15']={v:'=SUM(C1:D1)+G1'};first.colWidths={0:84,1:123,6:157};
  first.selection={r:0,c:0,ar:1,ac:6};second.colWidths={};
  const before=structuredClone(payload);
  const view=identityLayout(payload,[{ref:'A',ldate:'2026-12-11',custname:'甲'},{ref:'B',custname:'乙'}]);
  const [a,b]=view.sheets;
  assert.deepEqual([a.colCount,b.colCount],[25,23]);
  assert.deepEqual([a.cells['0:1'].v,b.cells['4:1'].v],['2026-12-11','2026-12-11']);
  assert.deepEqual([a.cells['4:2'].v,b.cells['0:2'].v],['乙','乙']);
  assert.equal(a.cells['4:1'],undefined);assert.equal(b.cells['0:1'],undefined);
  assert.equal(a.cells['0:17'].v,'=SUM(E1:F1)+I1');assert.equal(a.colWidths[8],157);assert.equal(a.selection.ac,8);
  a.cells['0:1']={v:'1900-01-01'};b.cells['0:2']={v:'丙'};
  assert.deepEqual(identityLayout(view),before);assert.deepEqual(payload,before);
  a.cells['0:17'].v='=C1';assert.throws(()=>identityLayout(view),/只读身份列/);
  assert.throws(()=>identityLayout(payload),/列结构/);
});
test('按编号而非行序双向同步，保留格式，重复同步不增加数据版本',()=>{
  const input=fixtures();
  input.lab.LD.a.lib.purlot='PC-X';input.book.payload.sheets[1].cells['0:7'].v='SQ-Y';
  const result=sync(input);
  assert.deepEqual(result.book.payload.sheets[0].cells['0:6'],{v:'PC-X',s:{color:'green'}});
  assert.equal(result.lab.LD.b.seq.seqlot,'SQ-Y');assert.equal(result.lab.LD.a.seq,undefined);
  assert.equal(input.lab.LD.b.seq.seqlot,'SQ-B');
  const twice=sync(result);assert.equal(twice.lab.rev,13);assert.equal(twice.book.document.revision,7);
  assert.equal(twice.summary.stats.pushed+twice.summary.stats.pulled,0);
});
test('双边异改、归档、已提交、空值和只读列保护',()=>{
  const data=fixtures(),sheet=data.book.payload.sheets[0];
  data.lab.LD.a.lib.purlot='PC-L';sheet.cells['0:6'].v='PC-G';
  const copy=sync(data);assert.equal(copy.summary.conflicts.length,1);
  assert.equal(sync(copy).summary.conflicts.length,1);assert.equal(copy.lab.LD.a.lib.purlot,'PC-L');
  assert.equal(copy.book.payload.sheets[0].cells['0:6'].v,'PC-G');
  data.lab.LIBRARIES[0].st.amplification={state:'已提交'};assert.equal(sync(data).summary.stats.locked,1);
  data.lab.ORDERS[0].arch={at:'2026-12-22'};data.lab.LIBRARIES[0].st={};assert.equal(sync(data).summary.stats.locked,1);
  sheet.cells['0:6'].v='';assert.equal(sync(data).book.payload.sheets[0].cells['0:6'].v,'PC-L');
  const old=structuredClone(data.book.payload);sheet.cells['0:5'].v='x';assert.throws(()=>fixedValues(data.book.payload,old),/固定值/);
});
test('新编号追加到两表，旧版本、错工作簿、重号、缺号均拒绝',()=>{
  const data=fixtures(),{book,lab}=data;
  lab.LIBRARIES.push({id:'c',sid:'S',no:'C',st:{}});
  const next=sync(data);assert.equal(next.summary.stats.added,1);
  for(const sheet of next.book.payload.sheets)assert.equal(sheet.cells['5:0'].v,'C');
  assert.equal(next.book.payload.sheets[0].cells['5:5'].v,'SPRI');
  assert.throws(()=>syncWorkbook(book,lab,{documentId:'demo',baseRevision:5}),/版本/);
  assert.throws(()=>syncWorkbook(book,lab,{documentId:'projects',baseRevision:6}),/版本/);
  book.payload.sheets[0].cells['4:0'].v='A';assert.throws(()=>sync(data),/重复/);
  delete book.payload.sheets[0].cells['4:0'];assert.throws(()=>sync(data),/缺少/);
});

const seqValues=(book,r)=>['plat','readlen'].map(key=>book.payload.sheets[1].cells[r+':'+editorColumns[1].indexOf(key)]?.v);
test('打开只补已有编号，按文库、样本和订单匹配，保留人工值、样式、版本及同步基准',()=>{
  const {book,lab}=fixtures();
  lab.ORDERS.push({id:'O2'});lab.SAMPLES.push({id:'S2',oid:'O2'});lab.LIBRARIES[1].sid='S2';
  lab.ORD={O:{order:{platform:'novaseq',readlen:'PE100'}},O2:{order:{platform:'华大',readlen:150}}};
  lab.LIBRARIES.push({id:'c',sid:'S',no:'C'});
  lab.LD.b.seq.readlen='PE50';
  const cells=book.payload.sheets[1].cells;
  cells['4:5']={v:'真迈'};cells['4:6']={v:' ',s:{color:'blue'}};
  const before=structuredClone({book,lab}),view=withSequencingDefaults(book,lab);
  assert.deepEqual({book,lab},before);assert.deepEqual(view.document,book.document);assert.deepEqual(view.sync,book.sync);
  assert.deepEqual(view.payload.sheets[0],book.payload.sheets[0]);
  assert.deepEqual(seqValues(view,0),['华大','PE50']);assert.deepEqual(seqValues(view,4),['真迈','PE100']);
  assert.deepEqual(view.payload.sheets[1].cells['4:6'].s,{color:'blue'});
  assert.equal(view.payload.sheets[1].cells['5:0'],undefined);
  assert.deepEqual(withSequencingDefaults(view,lab),view);
});

test('新旧行同单带入；打开后整簿保存或重同步均不反写默认值，人工双改仍报冲突',()=>{
  const {book,lab}=fixtures();
  lab.ORD={O:{order:{platform:'nova',readlen:150}}};
  lab.LIBRARIES.push({id:'c',sid:'S',no:'C'});
  const first=sync({book,lab});
  assert.equal(first.summary.stats.added,1);assert.equal(first.summary.stats.pulled,6);
  assert.equal(first.book.document.revision,7);assert.deepEqual(first.lab,lab);
  for(const r of [0,4,5])assert.deepEqual(seqValues(first.book,r),['NovaSeq','PE150']);
  const saved=sync({book:withSequencingDefaults(book,lab),lab});
  assert.equal(saved.summary.stats.pulled,2);assert.deepEqual(saved.lab,lab);
  const again=sync(first);assert.deepEqual(again.lab,lab);assert.equal(again.book.document.revision,7);
  assert.equal(again.summary.stats.pushed+again.summary.stats.pulled,0);
  again.lab.LD.a.seq={readlen:'PE100',plat:'华大'};
  again.book.payload.sheets[1].cells['4:5'].v='真迈';
  const changed=sync(again);
  assert.deepEqual(seqValues(changed.book,4),['真迈','PE100']);
  assert.deepEqual(changed.summary.conflicts.map(x=>[x.no,x.key]),[['A','plat']]);
  assert.equal(changed.lab.LD.a.seq.plat,'华大');
  changed.book.payload.sheets[1].cells['0:6'].v='PE50';
  assert.equal(sync(changed).lab.LD.b.seq.readlen,'PE50');
});

test('未填不推断，不测序、无效归属、重复编号及其他工作簿不套用登记值',()=>{
  const {book,lab}=fixtures();
  for(const [info,expected] of [[{platform:'ILLUMINA'},['illumina',undefined]],[{readlen:'pe100'},[undefined,'PE100']],
    [{platform:'=A1',readlen:'其他'},[undefined,undefined]],[{kittype:'已登记'},[undefined,undefined]]]){
    lab.ORD={O:{order:info}};
    assert.deepEqual(seqValues(withSequencingDefaults(book,lab),4),expected);
    assert.deepEqual(seqValues(sync({book,lab}).book,4),expected);
  }
  for(const flag of [{noseq:true},{noseq:'true'},{seqmode:'不测序'}]){
    lab.ORD={O:{order:{platform:'华大',readlen:'150',...flag}}};
    assert.equal(withSequencingDefaults(book,lab),book);assert.equal(sync({book,lab}).summary.stats.pulled,0);
  }
  lab.ORD={O:{order:{platform:'华大',readlen:'150'}}};
  for(const change of [(b)=>b.document.id='projects',(b)=>b.payload.sheets[1].cells['0:0'].v='A',
    (_,l)=>l.ORDERS[0].cancelled=true,(_,l)=>l.SAMPLES.push({...l.SAMPLES[0]}),(_,l)=>l.SAMPLES[0].oid='other']){
    const copy=structuredClone({book,lab});change(copy.book,copy.lab);
    assert.equal(withSequencingDefaults(copy.book,copy.lab),copy.book);
  }
});

test('分库按编号或唯一名称匹配，样本执行名不是关联键，已核对和手填优先',()=>{
  const {lab,book}=fixtures();
  lab.ORDERS[0].no='PO-1';
  lab.SAMPLES[0].name='同名';lab.SAMPLES[0].runName='同名-1';
  lab.ORD={O:{order:{platform:'illumina',model:'NovaSeq X Plus',readlen:'PE150',kittype:'原登记',
    parts:[{name:'附库',amount:'450',unit:'M'},{name:'主库',amount:'70.50',unit:'G'}]},load:{ldate:'20261221',kittype2:'已登记'}}};
  lab.LIBRARIES[0].partName='主库';lab.LIBRARIES[1].type='附库';
  lab.LD.b.seq.model='人工型号';
  lab.LIBRARIES.reverse();
  const before=structuredClone({book,lab}),view=sequencingView(lab);
  assert.equal(view.get('B').model,'人工型号');assert.equal(view.get('A').model,'NovaSeq X Plus');
  assert.equal(view.get('A').partsText,'附库 450 M；主库 70.50 G');
  assert.equal(view.get('A').ldate,'2026-12-21');assert.equal(view.get('A').kittype,'已登记');
  assert.equal(view.get('A').runName,'同名-1');assert.equal(view.get('B').orderNo,'PO-1');
  const projected=withSequencingDefaults(book,lab),cells=projected.payload.sheets[1].cells;
  assert.deepEqual([cells['4:8'].v,cells['4:9'],cells['0:8'],cells['0:9'].v],['70.50',undefined,undefined,'450']);
  assert.deepEqual(sync({book:projected,lab}).lab,lab);assert.deepEqual({book,lab},before);
  lab.LD.b.seq.orderG='61';book.payload.sheets[1].cells['4:9']={v:'590',s:{color:'blue'}};
  const manual=withSequencingDefaults(book,lab).payload.sheets[1].cells;
  assert.deepEqual([manual['4:8'],manual['4:9'],manual['0:8'].v,manual['0:9']],[undefined,{v:'590',s:{color:'blue'}},'61',undefined]);
  const info=lab.ORD.O.order;
  info.parts[0].ref='A';info.parts[1].ref='B';
  assert.equal(sequencingView(lab).get('A').orderM,'450');
  info.parts[1].ref='A';assert.equal(sequencingView(lab).get('A').orderM,'');
  info.noseq=true;assert.equal(sequencingView(lab).get('A').partsText,'');
});

test('执行行与未选行分离，旧用户行保留，独立编号按原单补主库',()=>{
  const {lab,book}=fixtures();
  lab.ORDERS[0].no='PO-2';lab.ORD={O:{order:{parts:[{name:'主库',amount:80,unit:'G'},{name:'附库',amount:50,unit:'M'}]}}};
  Object.assign(lab.SAMPLES[0],{name:'A',runName:'A-1'});
  lab.SAMPLES.push({id:'S2',oid:'O',name:'A',sourceSampleId:'S',runName:'A-2'},{id:'S3',oid:'O',name:'A',loadExcluded:true});
  lab.LIBRARIES[1].sid='S3';lab.LIBRARIES.push({id:'c',sid:'S2',no:'C'},{id:'d',sid:'S3',no:'D'});
  lab.D.S2={load:{ldate:'2026-12-24',kittype2:'执行行'}};
  book.payload.sheets[1].cells['0:7'].v='保留历史';
  const next=sync({book,lab}),cells=next.book.payload.sheets[1].cells;
  assert.deepEqual([cells['0:7'].v,cells['0:8'],cells['4:8'].v,cells['5:0'].v,cells['5:8'].v],['保留历史',undefined,'80','C','80']);
  assert.equal(next.summary.stats.added,1);assert.deepEqual(next.lab,lab);
  const view=sequencingView(lab);assert.equal(view.get('C').runName,'A-2');assert.equal(view.get('C').kittype,'执行行');
  assert.equal(view.get('C').ldate,'2026-12-24');assert.equal(view.get('B').loadExcluded,true);
  assert.equal(view.get('B').orderG,undefined);assert.equal(sync(next).summary.stats.pushed,0);
});

test('按收到顺序保留原文，完整量不重加，仅明确新增才相加，与加测及送出无关',()=>{
  const {lab,book}=fixtures();
  const cells=book.payload.sheets[1].cells;
  cells['4:11']={v:'10+100'};cells['0:12']={v:'0.1+新增0.2'};
  const first=sync({lab,book});
  assert.deepEqual(first.lab.LD.a.seq,{outG:'100',outGTrace:'10+100'});
  assert.equal(first.lab.LD.b.seq.outM,'0.3');assert.equal(first.lab.LD.b.seq.outMTrace,'0.1+新增0.2');
  assert.equal(sequencingView(first.lab).get('A').receivedG,'10+100');
  const again=sync(first);assert.deepEqual(again.lab,first.lab);assert.equal(again.summary.stats.pulled,0);
  assert.equal(again.book.payload.sheets[1].cells['4:11'].v,'10+100');
  first.book.payload.sheets[1].cells['4:11'].v='10+新增90';
  assert.deepEqual(sync(first).lab.LD.a.seq,{outG:'100',outGTrace:'10+新增90'});
  first.lab.LD.a.seq.outG='98';assert.equal(sync(first).summary.conflicts.length,1);
  cells['4:11'].v='10++100';assert.equal(sync({lab,book}).summary.conflicts[0].key,'outG');
});

test('实验台切换量的单位后，旧默认值不反写，两个单位不偷偷合并',()=>{
  const {lab,book}=fixtures();
  lab.ORD={O:{order:{parts:[{name:'主库',amount:'20',unit:'G'}]}}};
  lab.LIBRARIES[0].partName='主库';lab.LIBRARIES[1].partName='其他';
  const first=sync({book,lab});first.lab.LD.a.seq={orderM:'450'};
  const opened=withSequencingDefaults(first.book,first.lab),second=sync(first);
  for(const item of [opened,second.book]){
    assert.equal(item.payload.sheets[1].cells['4:8'].v,'20');assert.equal(item.payload.sheets[1].cells['4:9'],undefined);
  }
  assert.deepEqual(second.summary.conflicts.map(c=>[c.no,c.key]),[['A','orderG']]);
  assert.deepEqual(second.lab,first.lab);
});

test('隔离流程：客户邀约自填与销售代填分别确认，重名多行按单带入，不反写实验草稿',
  {skip:!process.env.YZ_UI_ROOT},async t=>{
  const {demo}=await import('./preview.mjs');
  let store;
  const app=demo({original:true,liveUI:true,financeExamples:false,checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(app,'listening');t.after(()=>{app.closeAllConnections();app.close();});
  const origin='http://127.0.0.1:'+app.address().port;
  const api=async(path,body,headers,method='POST')=>{
    const res=await fetch(origin+path,body && {method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
    assert.equal(res.status,200,path);return res.json();
  };
  const client=(await api('/sales/api/ct/list')).customers[0],kit='10X 3端 v3.1';
  const shared={kit,seq:true,send:'2026-12-24',names:['A','B'],count:2};
  const {inviteId}=await api('/sales/api/invites',{requestId:crypto.randomUUID(),customerId:client.id,serviceName:kit,unitPrice:'130.05'});
  const {token}=await api('/customer/api/lookup',{code:client.code,inviteId}),headers={'x-view-token':token};
  const self=await api('/customer/api/intake',{...shared,requestId:crypto.randomUUID(),inviteId,platform:'novaseq',readlen:'100'},headers);
  const customer=await api('/customer/api/intake/confirm',{id:self.id},headers);
  const proxy=await api('/sales/api/intake',{...shared,requestId:crypto.randomUUID(),customerId:client.id,platform:'华大',readlen:'150'});
  const sales=await api('/customer/api/intake/confirm',{id:proxy.id},headers);
  const unsigned=(await api('/lab/api/state')).state;
  for(const {orderId} of [customer,sales]){
    const oid=unsigned.ORDERS.find(o=>o.sourceOrderId===orderId).id;
    const ids=unsigned.SAMPLES.filter(s=>s.oid===oid).map(s=>s.id);
    assert.ok(!unsigned.LIBRARIES.some(l=>ids.includes(l.sid)));
    await preparePlan(api,orderId,[1,1]);
  }
  const {state}=await api('/lab/api/state'),path='/gridsheet/api/documents/demo/workbook';
  const before=await api(path),manual=baseRevision=>api('/gridsheet/api/sync',{documentId:'demo',baseRevision});
  const {stats}=await manual(before.revision),after=await api(path);
  const row=(book,no)=>Object.entries(book.payload.sheets[1].cells).find(([k,v])=>k.endsWith(':0') && v.v===no)?.[0].split(':')[0];
  let existing=0,filled=0,demulFilled=0;
  for(const lib of state.LIBRARIES){
    const r=row(before,lib.no);if(r===undefined)continue;
    const sid=state.SAMPLES.find(s=>s.id===lib.sid),info=state.ORD[sid.oid].order;
    const archived=state.ORDERS.find(o=>o.id===sid.oid).arch;
    assert.ok(info.kittype.includes('10X'));assert.equal(state.LD[lib.id]?.lib?.demul,undefined);
    if(!archived)demulFilled++;
    const checked=state.LD[lib.id]?.seq?.orderG;
    if(checked)existing++;
    else{
      assert.equal(info.parts.length,1);assert.equal(info.parts[0].unit,'G');
      assert.equal(state.LD[lib.id]?.seq?.orderM,undefined);filled++;
    }
    for(const book of [before,after]){
      assert.equal(demul(book,lib.no),archived?undefined:'10X',lib.no);
      const cells=book.payload.sheets[1].cells,at=row(book,lib.no);
      assert.equal(cells[at+':8'].v,checked || info.parts[0].amount,lib.no);
      assert.equal(cells[at+':9'],undefined);
    }
  }
  assert.deepEqual({existing,filled},{existing:11,filled:36});
  assert.equal(stats.added,4);assert.equal(stats.pulled,stats.added*3+filled+demulFilled);assert.equal(stats.pushed,0);
  let example;
  for(const [receipt,values] of [[customer,['NovaSeq','PE100']],[sales,['华大','PE150']]]){
    assert.ok(receipt.orderId);
    const {platform,readlen,noseq}=store.orders.find(o=>o.id===receipt.orderId).data;
    assert.deepEqual([platform,readlen,noseq],[values[0].toLowerCase(),values[1].slice(2),false]);
    const order=state.ORDERS.find(o=>o.sourceOrderId===receipt.orderId);
    const ids=new Set(state.SAMPLES.filter(s=>s.oid===order.id).map(s=>s.id));
    const libs=state.LIBRARIES.filter(l=>ids.has(l.sid));assert.equal(libs.length,2);
    for(const lib of libs){
      assert.equal(row(before,lib.no),undefined);
      assert.equal(demul(after,lib.no),'10X');
      assert.deepEqual(seqValues(after,row(after,lib.no)),values);
      example??=lib;
    }
  }
  const again=await manual(after.revision);
  assert.equal(again.stats.pulled+again.stats.pushed+again.stats.added,0);
  assert.equal(again.revision,after.revision);assert.deepEqual((await api('/lab/api/state')).state,state);

  // Save a historical gap alongside a manual override. GET must only project
  // the missing value; the following sync still sees the underlying gap.
  const r=row(after,example.no),cells=after.payload.sheets[1].cells;
  cells[r+':5'].v='真迈';delete cells[r+':6'];
  const saved=await api(path,{baseRevision:after.revision,payload:after.payload},{},'PUT');
  const reopened=await api(path);
  assert.deepEqual(seqValues(reopened,r),['真迈','PE100']);assert.equal(reopened.revision,saved.revision);
  assert.deepEqual(await api(path),reopened);assert.deepEqual((await api('/lab/api/state')).state,state);
  const merged=await manual(saved.revision);
  assert.equal(merged.stats.pulled,1);assert.equal(merged.stats.pushed,1);
  assert.deepEqual((await api('/lab/api/state')).state.LD[example.id].seq,{plat:'真迈'});

  const details={...shared,platform:'illumina',model:'NovaSeq 6000',readlen:'150',
    parts:[{name:'主库',amount:'45.5',unit:'G'},{name:'附库',amount:'450',unit:'M'}]};
  const other=await api('/sales/api/invites',{requestId:crypto.randomUUID(),customerId:client.id,serviceName:kit,unitPrice:'130.05'});
  const access=await api('/customer/api/lookup',{code:client.code,inviteId:other.inviteId});
  const auth={'x-view-token':access.token};
  const forms=[await api('/customer/api/intake',{...details,requestId:crypto.randomUUID(),inviteId:other.inviteId},auth),
    await api('/sales/api/intake',{...details,requestId:crypto.randomUUID(),customerId:client.id})];
  const newIds=[];
  for(const form of forms)newIds.push((await api('/customer/api/intake/confirm',{id:form.id},auth)).orderId);
  for(const id of newIds)await preparePlan(api,id,[1,1]);
  const full=(await api('/lab/api/state')).state,views=sequencingView(full);
  const pulled=await manual(merged.revision),newBook=await api(path);
  assert.equal(pulled.stats.added,4);assert.equal(pulled.stats.pulled,pulled.stats.added*4);assert.equal(pulled.stats.pushed,0);
  for(const id of newIds){
    const order=full.ORDERS.find(o=>o.sourceOrderId===id);
    assert.equal(full.ORD[order.id].order.model,details.model);assert.deepEqual(full.ORD[order.id].order.parts,details.parts);
    const lines=[...views].filter(([,v])=>v.orderNo===order.no);assert.equal(lines.length,2);
    for(const [ref,v] of lines){
      const r=row(newBook,ref),cells=newBook.payload.sheets[1].cells;
      assert.equal(demul(newBook,ref),'10X');
      assert.equal(v.partsText,'主库 45.5 G；附库 450 M');assert.equal(v.model,details.model);
      assert.deepEqual(seqValues(newBook,r),['illumina','PE150']);assert.equal(cells[r+':8'].v,'45.5');assert.equal(cells[r+':9'],undefined);
    }
  }
  assert.deepEqual((await api('/lab/api/state')).state,full);
  const display=await api(path+'?view=identity');
  assert.deepEqual(display.payload.sheets.map(s=>s.colCount),[25,23]);
  const first=display.payload.sheets[0],ref=first.cells['0:0'].v;
  const owner=display.oaRows.find(row=>row.ref===ref).custname;
  assert.ok(owner);assert.equal(first.cells['0:2'].v,owner);
  first.cells['0:2']={v:'外部更改'};
  await api(path+'?view=identity',{baseRevision:display.revision,payload:display.payload},{},'PUT');
  assert.equal((await api(path+'?view=identity')).payload.sheets[0].cells['0:2'].v,owner);
  assert.deepEqual((await api(path)).payload,newBook.payload);
  assert.deepEqual((await api('/lab/api/state')).state,full);
});
