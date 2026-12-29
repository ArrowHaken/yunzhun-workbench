import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import {demo} from './preview.mjs';
import {exampleView,displayOrder} from '../demo/report-examples.mjs';
import {reportTemplateAt} from '../yunzhun-staff-desk/templates.mjs';
import {readReplacement} from '../yunzhun-staff-desk/forms.mjs';

async function host(t){
  const server=demo({monthly:true}).listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const get=path=>fetch(origin+path);
  const post=(path,data)=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  const update=(key,value,revision)=>post('/staff/api/templates',{key,value,revision});
  return {get,post,update};
}

test('模板限定内勤写入，通知仅给销售，禁止覆盖并发编辑或插入链接、未支持的变量',async t=>{
  const {get,post,update}=await host(t);
  for(const area of ['sales','customer']){
    assert.equal((await get('/'+area+'/api/templates')).status,403);
    assert.equal((await post('/'+area+'/api/templates',{key:'sign',value:'正文',revision:0})).status,403);
  }
  for(const area of ['staff','customer'])assert.equal((await get('/'+area+'/api/notification-templates')).status,403);
  for(const [key,value] of [['sign','{单价}'],['invite','https://invalid.example'],['report',{title:'质检单',note:''}],['companySeal','data:image/png;base64,AAAA'],['constructor','文字']])
    assert.equal((await update(key,value,0)).status,400);
  const edits=await Promise.all(['{销售}：{客户}，{服务}','{客户}，请登记{服务}'].map(value=>update('invite',value,0)));
  assert.deepEqual(edits.map(r=>r.status).sort(),[200,409]);
  const saved=await edits.find(r=>r.ok).json();
  assert.equal(saved.revision,1);
  assert.ok(!('report' in saved.items) && !('report' in saved.defaults));
  assert.equal((await update('reportMessage','{客户} {样本数} 份，订单 {订单号}',1)).status,200);
  const msgs=await (await get('/sales/api/notification-templates')).json();
  assert.deepEqual(Object.keys(msgs.messages).sort(),['invite','report','sign']);
  assert.equal(msgs.messages.invite,saved.items.invite);assert.equal(msgs.revision,2);
  assert.doesNotMatch(JSON.stringify(msgs),/companySeal|confirmationTemplate|data:image/);
});

test('Word 两张母版只给内勤，预览不落库，换错单与过期版本不可覆盖，恢复不改旧单',async t=>{
  const {get,post,update}=await host(t);
  const root='/staff/api/templates',load=async()=>await (await get(root)).json();
  const original=await load();
  const JSZip=createRequire(import.meta.url)('jszip');
  for(const key of ['confirmation','intake']){
    const download='/api/templates?download='+key;
    for(const role of ['customer','sales'])assert.equal((await get('/'+role+download)).status,403);
    const {editable,paper}=original.forms[key];
    const file=await get('/staff'+download),buf=Buffer.from(await file.arrayBuffer());
    assert.match(file.headers.get('content-type'),/wordprocessingml/);
    const zip=await JSZip.loadAsync(buf);
    assert.ok(!Object.keys(zip.files).some(name=>/docProps|media|comments|embeddings/.test(name)));
    assert.deepEqual(await readReplacement(key,{docx:buf.toString('base64')}),editable.map(n=>paper.lines[n]));
    assert.equal((await update('paper',{key:key==='intake'?'confirmation':'intake',docx:buf.toString('base64')},0)).status,400);
    zip.file('word/document.xml',(await zip.file('word/document.xml').async('string')).replace('云准','另一家'));
    assert.equal((await update('paper',{key,docx:await zip.generateAsync({type:'base64'})},0)).status,400);
  }
  const intake=original.forms.intake,issue=requestId=>post('/sales/api/intake',{requestId,customerId:'C01',count:1,names:['一号'],kit:'分析服务',paper:{lines:['外部输入']}});
  const earlier=await (await issue('earlier-form')).json();assert.ok(earlier.id);
  const text=intake.editable.map(n=>intake.paper.lines[n]);text[0]='新条文 A < B & C';
  const value={key:'intake',text};
  const preview=await (await post(root,{key:'paper',value,revision:0,preview:true})).json();
  assert.equal(preview.paper.lines[31],text[0]);assert.deepEqual(await load(),original);
  const revised=await (await update('paper',value,0)).json();assert.deepEqual(revised.forms.intake.paper,preview.paper);
  assert.equal((await get(root+'?download=intake&revision=0')).status,409);
  assert.equal((await update('paper',{key:'intake',restore:true},0)).status,409);
  const later=await (await issue('later-form')).json();assert.ok(later.id);
  assert.equal((await (await issue('earlier-form')).json()).id,earlier.id);
  const restored=await (await update('paper',{key:'intake',restore:true},1)).json();
  assert.equal(restored.forms.intake.paper.version,3);assert.deepEqual(restored.forms.intake.paper.lines,intake.paper.lines);
  const {intakes}=await (await get('/staff/api/intakes')).json();
  assert.deepEqual(intakes.find(r=>r.id===earlier.id).paper,intake.paper);
  assert.deepEqual(intakes.find(r=>r.id===later.id).paper,preview.paper);
});

test('确认单发起时固定电子章和标题附注，重发、清章换版不改原件，无效链接和列表不可见',async t=>{
  const {get,post,update}=await host(t);
  const sharp=createRequire(import.meta.url)('sharp');
  const img=await sharp({create:{width:12,height:12,channels:3,background:'#ad453a'}}).png().toBuffer();
  const seal='data:image/png;base64,'+img.toString('base64');
  assert.equal((await update('companySeal',seal,0)).status,200);
  assert.equal((await update('confirmation',{title:'确认书第一版',note:'备注 <b>不可执行</b>'},1)).status,200);
  const link=async()=>await (await post('/sales/api/orders/PO-1231-03/sign-link',{orderNo:'PO-1231-03'})).json();
  const draft=await link();assert.equal(draft.ok,true);
  const token=new URL(draft.url).searchParams.get('sign');
  const render=async key=>(await fetch(new URL('api/project-sign',draft.url),{headers:{'x-view-token':key}})).json();
  assert.equal((await render('wrong')).ok,false);
  const first=await render(token);
  assert.equal(first.document.companySeal,seal);assert.deepEqual(first.document.confirmationTemplate,{title:'确认书第一版',note:'备注 <b>不可执行</b>'});
  assert.equal(first.document.total,4000);assert.equal(first.canSign,false);
  assert.equal((await update('companySeal','',2)).status,200);
  assert.equal((await update('confirmation',{title:'确认书第二版',note:''},3)).status,200);
  const {editable,paper}= (await (await get('/staff/api/templates')).json()).forms.confirmation;
  assert.deepEqual(first.document.paper,paper);
  const text=editable.map(n=>paper.lines[n]);text[0]='新单条款';
  assert.equal((await update('paper',{key:'confirmation',text},4)).status,200);
  assert.deepEqual(await link(),draft);assert.deepEqual(await render(token),first);
  for(const area of ['staff','sales','customer'])assert.doesNotMatch(await (await get('/'+area+'/api/orders')).text(),/data:image|companySeal|confirmationTemplate|确认书第一版/);
});

test('未发报告只用现有字段，已发报告取发送时版本，早期报告沿用默认标题',()=>{
  const a={title:'一版',note:'原备注'},b={title:'二版',note:''};
  const store={documentTemplates:{report:b,reportHistory:[{at:'2026-12-20T09:00:00Z',value:a},{at:'2026-12-21T09:00:00Z',value:b}]}};
  assert.deepEqual(reportTemplateAt(store),{title:'质检报告',note:''});
  assert.deepEqual(store.documentTemplates.report,b);
  assert.deepEqual(reportTemplateAt(store,'2026-12-20T10:00:00Z'),a);
  assert.equal(reportTemplateAt(store,'2026-12-18T09:00:00Z').title,'质检报告');
});

test('质检图位保留已上传原图，零值、复审和转单不套用样例，显示不改原始等级',()=>{
  const row={id:'entry-TEST-45',oid:'lab-PO-1222-04',name:'NL-07-1'};
  const sample={name:row.name,grade:'B',at:'2026-12-23 11:00',items:Array.from({length:5},()=>({text:''}))};
  const report={samples:[sample]},order={id:row.oid,labPreview:true,code:'sample',qc:{report}};
  const state={SAMPLES:[row],D:{[row.id]:{dissoc:{grade:'B',dnote:'交接单 1222-04'}}}};
  const real={label:'收样图',key:'real',read:()=>({bytes:Buffer.from('original')})};
  const view=()=>exampleView({order,rows:[row],report,state,slots:[[real,{label:'细胞计数图'},{label:'油包水图'}]]});
  assert.equal(view().slots[0][0],real);assert.equal(view().slots[0][1].read().type,'image/webp');
  assert.equal(view().slots[0].length,2);
  assert.equal(displayOrder(order,state).qc.grade,'A');assert.equal(sample.grade,'B');
  sample.items[0].text='0';assert.equal(view().report.samples[0].items[0].text,'0');assert.equal(view().report.samples[0].grade,'B');
  sample.items[0].text='';sample.at='2026-12-23 13:45';assert.equal(view().slots[0][1].read,undefined);
  sample.at='2026-12-23 11:00';order.sourceOrderId='new';assert.equal(view().slots[0][1].read,undefined);
});
