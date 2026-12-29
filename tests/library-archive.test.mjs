import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {libraryArchive} from '../demo/library-archive.mjs';

const staff={id:'clerk',role:'staff'};
const fixture=()=>({ORDERS:[{id:'o1',no:'A'},{id:'o2',no:'B'}],SAMPLES:[{id:'s1',oid:'o1'},{id:'s2',oid:'o2'}],
  LIBRARIES:[{id:'a',sid:'s1',no:'L1'},{id:'b',sid:'s1',no:'L2'},{id:'c',sid:'s2',no:'L3'}],
  LD:{a:{seq:{seqco:'甲方',orderG:'10.5'}},b:{},c:{}}});
const post={revision:0,orderNo:'A',refs:['L1','L2'],vendor:'乙方',receivedAt:'2026-12-21',externalNo:'R1',
  fields:[{name:'回执号',value:'017',ref:'L2',unit:''}],files:[{ref:'',name:'原件.csv',data:'data:text/csv;base64,YSxiCg=='}]};
function api(lab,dir,commitLab){
  const archive=libraryArchive({dir,getLab:()=>lab,commitLab,readBody:req=>JSON.stringify(req.body),json:(res,code,data)=>Object.assign(res,{code,data})});
  const call=async (url,body,expected=200,viewer=staff)=>{
    const res={setHeader(){},writeHead(code,headers){Object.assign(this,{code,headers});},end(b){this.data=b;}};
    await archive({method:body?'POST':'GET',url:'/api/library-archive'+url,body,headers:{'content-type':'application/json'}},res,viewer);
    assert.equal(res.code,expected,JSON.stringify(res.data));return res.data;
  };
  return Object.assign(call,{ingest:archive.ingest});
}

const viewer={...staff,canReadMail:true},inbox='?mail=1';
const incoming={...post,subject:'回件核对',messageId:'<m1@example.invalid>',sender:'sender@example.invalid',
  fields:[...post.fields,{name:'数量',value:'0',ref:'L1',unit:'份'}]};

test('云表库检按文库拆行、保留同号历次回件，未关联与被复用编号不串行',async()=>{
  const lab=fixture(),call=api(lab),sheet='?sheet=qc';
  const manual=await call('',post);
  const mail=call.ingest({...incoming,files:[...incoming.files,{...post.files[0],ref:'L2',name:'L2.csv'}]});
  call.ingest({...incoming,messageId:'pending',refs:['EXT'],fields:[],subject:'未匹配的回件'});
  const result=await call(sheet);
  assert.equal(result.pendingCount,1);assert.equal(result.rows.length,4);
  assert.deepEqual(new Set(result.rows.filter(r=>r.ref==='L1').map(r=>r.id)),new Set([manual.id,mail.id]));
  const [a,b]=result.rows.filter(r=>r.id===mail.id);
  assert.deepEqual([a.ref,a.orderNo,a.fields[0].value,a.files.length],['L1','A','0',1]);
  assert.deepEqual([b.ref,b.fields[0].value,b.files.length],['L2','017',2]);
  assert.doesNotMatch(JSON.stringify(result),/example.invalid|未匹配的回件|EXT/);
  await call(sheet,null,403,{role:'customer',id:'c'});
  lab.LIBRARIES[0].id='different';
  assert.deepEqual((await call(sheet)).rows,[]);assert.equal((await call(sheet)).pendingCount,2);
});

test('回件持久保存、去重、同库多封保留；按原字段、附件、单号和收件范围搜索',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'yz-mail-'));
  try{
    const lab=fixture(),call=api(lab,dir),raw=Buffer.from('From: sender@example.invalid\r\n\r\nDocument');
    await call('',post);
    const first=call.ingest(incoming,raw);
    assert.equal(first.pending,false);
    const read=api(lab,dir),get=(suffix='')=>read(inbox+suffix,null,200,viewer);
    assert.equal(read.ingest(incoming,raw).duplicate,true);
    assert.equal(read.ingest(incoming,null).duplicate,true);
    assert.equal(read.ingest({...incoming,messageId:'<m2@example.invalid>',externalNo:'R2',receivedAt:'2026-12-22'}).revision,3);
    const list=await get('&q='+encodeURIComponent('017 份 原件.csv 回件')+'&from=2026-12-20&to=2026-12-21');
    assert.equal(list.total,1);assert.equal(list.items[0].id,first.id);
    assert.equal((await get('&source=manual')).total,1);
    assert.equal((await get('&q=L1&status=linked')).total,3);
    assert.equal((await get('&q=sender&vendor='+encodeURIComponent('乙方'))).total,2);
    const {record}=await get('&id='+first.id);
    assert.equal(record.fields[1].value,'0');assert.deepEqual(await get('&file='+record.raw.id),raw);
    await read('?file='+record.raw.id,null,404);
    await read(inbox,null,403);await read(inbox,null,403,{...viewer,role:'sales'});
    await read(inbox,{action:'import',eml:raw.toString('base64')},403,viewer);
    const oa=await read('?orderNo=A');
    assert.equal(oa.rows[0].reportCount,3);assert.equal(oa.reports.length,3);
    assert.ok(!JSON.stringify(oa).includes('example.invalid'));
    assert.ok(!JSON.stringify(oa).includes(record.raw.id));
    lab.LIBRARIES[0].id='reassigned';
    assert.equal((await read('?orderNo=A')).reports.length,0);
    assert.equal((await get('&status=pending')).total,2);
    const expired=await get('&id='+first.id);
    assert.equal(expired.record.expired,true);
    assert.match(expired.record.warning,/原订单或文库已变更/);
    assert.equal(expired.options,undefined);
    assert.deepEqual(await get('&file='+record.raw.id),raw);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('待核邮件不回写；人工关联校验权限、版本、锁定状态和编号，保留原编号',async()=>{
  const lab=fixture(),call=api(lab);
  const pending=call.ingest({...incoming,orderNo:'B',refs:['EXT1','EXT2'],fields:[{ref:'EXT1',name:'票号',value:'001'}]});
  assert.equal(pending.pending,true);
  assert.equal((await call('?orderNo=A')).reports.length,0);
  const link={id:pending.id,action:'link',revision:pending.revision,labRevision:0,targets:['L1','L2']};
  await call(inbox,link,403,{...viewer,canWriteArchive:false});
  await call(inbox,{...link,labRevision:1},409,viewer);
  await call(inbox,{...link,targets:['L1','L1']},400,viewer);
  await call(inbox,{...link,targets:['L1']},400,viewer);
  lab.ORDERS[0].arch=true;await call(inbox,link,400,viewer);lab.ORDERS[0].arch=false;
  await call(inbox,link,200,viewer);await call(inbox,link,409,viewer);
  const {record}=await call(inbox+'&id='+pending.id,null,200,viewer);
  assert.equal(record.pending,false);assert.equal(record.fields[0].ref,'EXT1');
  const [report]=(await call('?orderNo=A')).reports;
  assert.deepEqual(report.refs,['L1','L2']);assert.equal(report.fields[0].ref,'L1');assert.equal(report.fields[0].value,'001');
});

test('跨订单回件仅显示本单编号的数据与图片，公共原件只存邮件档案',async()=>{
  const call=api(fixture());
  call.ingest({...incoming,orderNo:'',refs:['L1','L3'],fields:[{ref:'L3',name:'签收人',value:'B'}],files:[...post.files,{...post.files[0],ref:'L1',name:'明细.csv'}]});
  const [a]=(await call('?orderNo=A')).reports,[b]=(await call('?orderNo=B')).reports;
  assert.deepEqual(a.refs,['L1']);assert.equal(a.fields.length,0);assert.deepEqual(a.files.map(f=>f.name),['明细.csv']);
  assert.deepEqual(b.refs,['L3']);assert.equal(b.fields.length,1);assert.equal(b.files.length,0);
});

test('报告按订单和编号留档：重开不丢数据、原件和历史，不随行序变化',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'yz-archive-'));
  try{
    const lab=fixture(),call=api(lab,dir);
    await call('',post);
    await call('',post,409);
    await call('',{...post,revision:1,externalNo:'R2',refs:['L2'],files:[],fields:[{ref:'L2',name:'凭据',value:'second'}]});
    lab.LIBRARIES.reverse();
    const restored=api(lab,dir),list=await restored('');
    assert.deepEqual(list.rows.map(r=>[r.ref,r.reportCount]),[['L3',0],['L2',2],['L1',1]]);
    assert.equal(list.reports,undefined);
    const a=await restored('?orderNo=A');
    assert.deepEqual(a.reports.map(r=>r.externalNo),['R2','R1']);
    assert.deepEqual(a.reports[1].fields,post.fields);
    const file='?file='+a.reports[1].files[0].id;
    assert.equal((await restored(file)).toString(),'a,b\n');
    assert.deepEqual((await restored('?orderNo=B')).reports,[]);
    await restored(file,null,403,{id:'c',role:'customer'});
    lab.LIBRARIES.find(l=>l.no==='L1').id='other';
    await restored(file,null,404);
    assert.equal((await restored('?orderNo=A')).reports.length,1);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('禁止跨单、无效附件、错误编号和越权写入，失败不占版本',async()=>{
  const lab=fixture(),call=api(lab);
  for(const extra of [
    {refs:['L1','L3']},{refs:['L1','L1']},{refs:['L1']},{receivedAt:'2026-02-30'},
    {files:[{...post.files[0],ref:'L3'}]},{files:[{...post.files[0],name:'abc.jpg'}]},
    {files:[{...post.files[0],name:'../abc.csv'}]},{files:[{...post.files[0],name:'abc.html'}]}
  ])await call('',{...post,...extra},400);
  await call('',post,403,{...staff,canWriteArchive:false});
  await call('',null,403,{role:'sales',id:'s'});
  lab.ORDERS[0].arch={at:'2026-12-23'};
  assert.equal((await call('?orderNo=A')).canWrite,false);
  await call('',post,400);
  assert.equal((await call('')).revision,0);
  lab.LIBRARIES[2].no='L1';
  await call('',null,400);
});
test('台账按原单编号选择公司，不改数量、同单其他行、历史回件与送测流水',async()=>{
  const lab=fixture(),call=api(lab,null,next=>Object.assign(lab,next));
  const change={action:'setVendor',orderNo:'A',ref:'L1',vendor:'诺禾',revision:0,labRevision:0};
  assert.deepEqual((await call('')).companies,['诺禾','瑞普基因','海普洛斯 · 华大']);
  await api(lab)('',change,403);
  await call('',change,403,{...staff,canWriteArchive:false});
  await call('',change,403,{role:'sales',id:'s'});
  for(const patch of [{vendor:'其他'},{ref:'L3'},{orderNo:'B'}])await call('',{...change,...patch},400);
  for(const patch of [{revision:1},{labRevision:1},{labRevision:undefined}])await call('',{...change,...patch},409);
  assert.deepEqual(await call('',change),{ok:true,revision:0,labRevision:1});
  assert.deepEqual(lab.LD,{a:{seq:{seqco:'诺禾',orderG:'10.5'}},b:{},c:{}});
  const get=async()=>(await call('?orderNo=A')).rows;
  let [a,b]=await get();
  assert.deepEqual([a.plannedVendor,a.remaining,a.sent,a.batches,b.plannedVendor],['诺禾',10.5,0,[],'']);
  const batch={...change,action:'dispatch',amount:3,unit:'G'};
  await call('',batch,409);
  await call('',{...batch,labRevision:1});
  await call('',{...change,labRevision:1},409);
  await call('',{...change,revision:1,labRevision:1,vendor:'瑞普基因'});
  await call('',{...post,revision:1});
  [a,b]=await get();
  assert.deepEqual([a.plannedVendor,a.remaining,a.batches.map(r=>r.vendor),b.plannedVendor,b.reportCount],['瑞普基因',7.5,['诺禾'],'',1]);
  const update={...change,revision:2,labRevision:2};
  lab.LIBRARIES[0].st={seq:{state:'已提交'}};
  await call('',update,400);
  lab.ORDERS[0].cancelled=true;
  await call('',{...update,ref:'L2'},400);
  assert.ok((await get()).every(r=>r.cancelled && !r.vendorEditable));
  assert.equal(lab.rev,2);
});

test('送测批量登记：跨单逐条核对，任一错误整批不写，重试不重复扣量',async()=>{
  const lab=fixture(),call=api(lab);
  lab.LD.c.seq={orderM:'300',seqco:'诺禾'};
  const a={orderNo:'A',ref:'L1',amount:1.125,unit:'G',vendor:'诺禾'};
  const b={orderNo:'B',ref:'L3',amount:100,unit:'M',vendor:'瑞普基因'};
  const batch={action:'dispatchBatch',revision:0,labRevision:0,items:[a,b]};
  await call('',batch,403,{...staff,canWriteArchive:false});
  for(const patch of [{revision:1},{labRevision:2},{labRevision:undefined}])await call('',{...batch,...patch},409);
  for(const items of [[],[a,null],[a,a],[a,{...b,orderNo:'A'}],[a,{...b,unit:'G'}],[a,{...b,vendor:'未知'}],
    [a,{...b,amount:0}],[a,{...b,amount:300.001}],[a,{...b,amount:0.0001}]])await call('',{...batch,items},400);
  lab.ORDERS[1].cancelled=true;await call('',batch,400);delete lab.ORDERS[1].cancelled;
  const before=await call('');assert.equal(before.revision,0);assert.ok(before.rows.every(r=>!r.batches.length));
  const {revision,ids}=await call('',batch);
  assert.equal(revision,1);assert.equal(new Set(ids).size,2);
  await call('',batch,409);
  await call('',{...batch,revision,items:[a,{...b,amount:201}]},400);
  const {rows:[first,other,last]}=await call('');
  assert.deepEqual([first.remaining,other.sent,last.remaining,last.plannedVendor],[9.375,0,200,'诺禾']);
  assert.deepEqual([first.batches[0].id,last.batches[0].id],ids);
  assert.equal(first.batches[0].at,last.batches[0].at);
  assert.equal(last.batches[0].vendor,'瑞普基因');
  await call('',{...batch,revision,items:[{...a,amount:9.375},{...b,amount:200}]});
  assert.deepEqual((await call('')).rows.map(r=>[r.remaining,r.batches.length]),[[0,2],[null,0],[0,2]]);
});

test('分批登记按编号累计、拒绝超量，未填总量不代填',async()=>{
  const lab=fixture(),call=api(lab);
  const batch={action:'dispatch',orderNo:'A',vendor:'甲方',ref:'L1',amount:'0.125',revision:0};
  await call('',{...batch,ref:'L2'},400);
  await call('',{...batch,amount:'1.0001'},400);
  await call('',batch);
  await call('',batch,409);
  await call('',{...batch,amount:10.376,revision:1},400);
  await call('',{...batch,amount:10.375,revision:1});
  const [one,two]=(await call('?orderNo=A')).rows;
  assert.deepEqual([one.sent,one.remaining,one.batches.length,two.total,two.remaining],[10.5,0,2,null,null]);
  assert.equal(lab.LD.a.seq.orderG,'10.5');
});

test('按编号分开登记 G 和 M，换单位不改旧批次、不混算剩余量',async()=>{
  const lab=fixture(),call=api(lab);
  lab.LD.b.seq={orderM:'450'};
  const send={action:'dispatch',orderNo:'A',vendor:'甲方',ref:'L2',amount:125,revision:0};
  await call('',send,400);
  await call('',{...send,unit:'G'},400);
  await call('',{...send,unit:'M'});
  const get=async()=>(await call('?orderNo=A')).rows[1];
  const row=await get();
  assert.deepEqual([row.total,row.sent,row.remaining,row.unit,row.batches[0].unit],[450,125,325,'M','M']);
  lab.LD.b.seq.orderG='80';
  assert.equal((await get()).unitConflict,true);
  delete lab.LD.b.seq.orderM;
  const changed=await get();
  assert.deepEqual([changed.unitConflict,changed.sent,changed.remaining,changed.batches[0].unit],[true,null,null,'M']);
  await call('',{...send,revision:1,amount:10,unit:'G'},400);
});
