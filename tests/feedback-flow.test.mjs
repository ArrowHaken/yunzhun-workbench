import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {client,preparePlan} from './feedback-flow.mjs';
import {captureSubmissions} from '../demo/submissions.mjs';
import {signatureContext} from '../demo/order-sync.mjs';
import {projectDocument} from '../demo/project-confirmation.mjs';

test('交表留底：普通草稿不生成版本，云表推送改动保留新旧值',()=>{
  const original={rev:1,ORDERS:[{id:'o',no:'O-1'}],SAMPLES:[{id:'s',oid:'o',name:'A'}],
    LIBRARIES:[{id:'l',sid:'s',no:'01'}],LD:{l:{seq:{note:'初稿'}}}};
  const draft=structuredClone(original);draft.rev++;draft.LD.l.seq.note='待核对';
  assert.deepEqual(captureSubmissions([],original,draft),[]);
  const first=captureSubmissions([],original,draft,true);
  const next=structuredClone(draft);next.rev++;next.LD.l.seq.note='已核对';
  const log=captureSubmissions(first,draft,next,true);
  next.LD.l.seq.note='新草稿';
  assert.deepEqual(log.map(r=>[r.stage,r.ref,r.values.note]),[['seq','01','待核对'],['seq','01','已核对']]);
});

test('主单按登记型号生成服务全称，不改变计费分类、分析服务或既有分项',()=>{
  const kit='10X 3端 v3.1',full=kit+'单细胞测序服务';
  const doc=(data,order={},intake={})=>projectDocument({orders:[]},
    {data,unitPrice:150.25,quantity:3,...order},{confirmed:true,intake},'TEST');
  for(const row of [doc({kit}),doc({kittype:kit}),doc({kit:'  '},{},{kit}),doc({},{quoteServiceName:kit})]){
    assert.deepEqual([row.kit,row.serviceType,row.category,row.total],[kit,full,'实验',450.75]);
  }
  assert.equal(doc({kit},{serviceType:'分析服务',pureAnalysis:true}).serviceType,'分析服务');
  assert.equal(doc({kit},{parentOrderId:'main',serviceType:'加测服务'}).serviceType,'加测服务');
  assert.equal(doc({kit:'历史自定义'}).serviceType,'历史自定义');
  assert.equal(doc({kit:full}).serviceType,full);
  assert.equal(doc({}).serviceType,'检测/分析服务');
  const serviceItems=[{category:'实验',serviceType:'原服务',quantity:2,unitPrice:120,total:240}];
  const previous=doc({kit},{serviceType:'原组合',serviceItems});
  assert.deepEqual([previous.serviceType,previous.items,previous.total],['原组合',serviceItems,240]);
});

test('销售代填到客户签认：计划、重做、交表历史、补测、加测与按原样本追加分析',{skip:!process.env.YZ_UI_ROOT},async t=>{
  let store;
  const app=demo({original:true,liveUI:true,financeExamples:false,checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(app,'listening');t.after(()=>{app.closeAllConnections();app.close();});
  const api=client('http://127.0.0.1:'+app.address().port),other={'x-demo-seller':'2'};
  const {customer}=await api('/sales/api/ct/customer',{name:'核对老师',company:'测试单位',pending:true});
  assert.ok(customer.pending && customer.code);
  assert.ok(!(await api('/sales/api/ct/list',null,other)).customers.some(c=>c.id===customer.id));
  const {id}=await api('/sales/api/intake',{requestId:crypto.randomUUID(),customerId:customer.id,kit:'10X 3端 v3.1',seq:true,
    names:['A','B','C','D','E'],count:5,unitPrice:'',agent:'联系人',send:'2026-12-24',phone:'00000000000',parts:[{name:'主库',amount:'100',unit:'G'}]});
  await api('/sales/api/intakes/'+id+'/convert',{id},{},403);
  const login=await api('/customer/api/lookup',{code:customer.code});
  assert.equal(login.intakes.find(i=>i.id===id).unitPrice,undefined);
  const token={'x-view-token':login.token};
  const {orderId,orderNo}=await api('/customer/api/intake/confirm',{id},token);
  assert.equal((await api('/customer/api/intake/confirm',{id},token)).orderId,orderId);
  assert.ok(!(await api('/sales/api/intakes')).intakes.some(i=>i.id===id));
  const row=async(id=orderId)=>(await api('/sales/api/orders')).orders.find(o=>o.id===id);
  const path='/sales/api/orders/'+orderId;
  const issue=(status=200)=>api(path+'/sign-link',{orderNo},{},status);
  await api(path+'/confirm-quote',{orderNo,unitPrice:'1000'});
  await api(path+'/confirm-quote',{orderNo,unitPrice:'750'},{},409);
  assert.equal((await row()).loadJudge.total,0);
  const {plan,code,lab}=await preparePlan(api,orderId,[1,1,1,1,1]);
  await plan([2,1,1,1,0],1);await plan([1,1,1,1,1],1,409);
  const state=async()=>(await api('/lab/api/state')).state;
  const active=s=>s.SAMPLES.filter(r=>r.oid===lab && !r.loadExcluded);
  const planned=await state(),runs=active(planned);
  assert.deepEqual(runs.map(s=>s.runName),['A-1','A-2','B','C','D']);
  assert.equal(runs[1].sourceSampleId,runs[0].id);
  assert.equal((await row()).reportCode,code);assert.equal((await row()).qc.total,5);
  const update=async results=>{
    const old=await state(),next=structuredClone(old);next.OID=lab;
    active(next).forEach((s,i)=>{
      s.st.load=results[i]===null?{}:{state:'已提交',by:'值班人员'};
      next.D[s.id].load={emul:i===0?'2':'1',qc2:results[i] || ''};
    });
    await api('/lab/api/state',{state:next,baseState:old});
  };
  const ok='合格',fail='不合格';
  await update([ok,null,null,null,null]);await issue(409);
  assert.equal((await row()).loadJudge.missing.length,4);
  await update([ok,ok,ok,ok,'']);await issue(409);
  assert.deepEqual((await row()).loadJudge.missing,['D']);
  await update([ok,ok,ok,ok,ok]);assert.equal((await row()).loadJudge.qty,5);
  const main=store.orders.find(o=>o.id===orderId);
  assert.equal(projectDocument(store,main,signatureContext(await state(),store,main),orderNo).total,5000);
  await plan([1,1,1,1,1],2,409);
  const sharp=createRequire(import.meta.url)('sharp');
  const signature='data:image/png;base64,'+(await sharp(Buffer.from('<svg width="200" height="80"><path d="M10 20L170 60L55 21L120 40" stroke="#333" stroke-width="4" fill="none"/></svg>')).png().toBuffer()).toString('base64');
  const seller=await api('/sales/api/my-signature');
  await api('/sales/api/my-signature',{...seller,phone:'020-00000001',signature});
  await api('/staff/api/templates',{key:'companySeal',revision:0,value:signature});
  await update([ok,ok,ok,ok,null]);await update([ok,ok,ok,ok,fail]);
  const history=async()=>(await api('/lab/api/library-archive?submissions=1&orderNo='+orderNo)).records;
  const records=await history();
  assert.equal(records.filter(r=>r.stage==='plan').length,2);
  assert.equal(records.filter(r=>r.stage==='dissoc').length,5);
  assert.deepEqual(records.filter(r=>r.stage==='load' && r.name==='D').map(r=>r.values.qc2),[fail,ok,'']);
  assert.equal(records.at(-1).stage,'order');
  const link=await issue(),auth={'x-view-token':new URL(link.url).searchParams.get('sign')};
  const {document}=await api('/customer/api/project-sign',null,auth);
  assert.equal(document.kit,'10X 3端 v3.1');assert.equal(document.serviceType,'10X 3端 v3.1单细胞测序服务');
  assert.equal(document.total,4000);assert.equal(document.quantity,4);assert.ok(document.planNote.includes('D 未通过'));
  assert.deepEqual(document.samples,['A-1','A-2','B','C']);
  assert.equal(document.customerContact,'联系人');assert.doesNotMatch(JSON.stringify(document),/emul|乳化|sourceSampleId/);
  const sign=(link)=>api('/customer/api/project-sign',{version:link.version,signer:'核对老师',signature,agreed:true},{'x-view-token':new URL(link.url).searchParams.get('sign')});
  await sign(link);
  const parent=await row(),ids=parent.serviceSamples.slice(0,3).map(s=>s.id);
  assert.deepEqual(parent.serviceSamples.slice(0,3).map(s=>s.name),['A-1','A-2','B']);
  const add=kind=>({orderNo,kind,requestId:crypto.randomUUID(),sampleIds:ids.slice(0,1),quantity:25,unit:'G',unitPrice:'10'});
  const makeup=add('makeup'),before=store.orders.length;
  await api(path+'/add-service',makeup);await api(path+'/add-service',makeup);
  assert.equal(store.orders.length,before);assert.equal((await row()).additions.length,1);
  const staffPath='/staff/api/orders/'+orderId+'/add-service';
  await api(staffPath,add('analysis'),{},403);
  const extra=await api(staffPath,add('extra'));
  await api(path+'/add-service',add('extra'),other,403);
  const analysis=await api(path+'/add-service',{...add('analysis'),sampleIds:ids,quantity:99,unitPrice:'500'});
  for(const [sub,total] of [[analysis,1000],[extra,250]]){
    const order=await row(sub.orderId);assert.equal(order.parentOrderId,orderId);assert.ok(order.canIssueProject);
    const result=await api('/sales/api/orders/'+sub.orderId+'/sign-link',{orderNo:sub.orderNo});
    assert.equal((await api('/customer/api/project-sign',null,{'x-view-token':new URL(result.url).searchParams.get('sign')})).document.total,total);
    await sign(result);
  }
  assert.equal((await api('/customer/api/project-sign',null,auth)).document.total,4000);
  assert.equal((await state()).ORDERS.filter(o=>[orderId,analysis.orderId,extra.orderId].includes(o.sourceOrderId)).length,1);
  const ledger=await api('/staff/api/settlement');
  assert.ok(JSON.stringify(ledger).includes(extra.orderNo) && JSON.stringify(ledger).includes(analysis.orderNo));
  const account=ledger.clients.find(c=>c.customerId===customer.id);
  assert.equal(account.count,2);assert.equal(account.actualIncome,5250);
  assert.equal(ledger.companies.find(c=>c.customerIds.includes(customer.id)).count,2);
  assert.equal(ledger.rows.filter(r=>r.customerId===customer.id).length,3);
});
