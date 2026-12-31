import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {client as flowClient,preparePlan} from './feedback-flow.mjs';
import {intakeOnce,confirmOnce,confirmQuote,saveInvite,listInvites,openInvite,ownsOrder,canChangeOrder,freezeSignature,queueDelivery,customerOrder,customerIntake,
  deliveryResult,linkOrder,saveReceipt,requestSignature,signatureDocument,acceptSignature} from '../yunzhun-staff-desk/operations.mjs';

const sales={id:'s',role:'sales',name:'同名销售'};
const staff={id:'f',role:'staff'};
const customer={id:'c-user',role:'customer',scope:'customer',customerId:'c1'};
const order=()=>({id:'order1',no:'PO-1',customerId:'c1',salesId:'s',sign:{},qc:{ready:true}});
const signingToken=issued=>new URL(issued.url).searchParams.get('sign');
const readDocument=async(issued,key=signingToken(issued))=>{
  const res=await fetch(new URL('api/project-sign',issued.url),{headers:{'x-view-token':key}});
  return res.json();
};

test('个人签名按销售隔离，拒绝无效图片及旧版本，换图和清除不改变已发确认单',async t=>{
  const sharp=createRequire(import.meta.url)('sharp');
  const image=async format=>'data:image/'+format+';base64,'+(await sharp({create:{width:32,height:12,channels:3,background:'#1d5b45'}}).toFormat(format).toBuffer()).toString('base64');
  const server=demo({monthly:true}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const root='http://127.0.0.1:'+server.address().port,endpoint=root+'/sales/api/my-signature';
  const read=async seller=>(await fetch(endpoint,{headers:{'x-demo-seller':seller}})).json();
  const post=(target,data,seller='1')=>fetch(target,{method:'POST',headers:{'x-demo-seller':seller,'content-type':'application/json'},body:JSON.stringify(data)});
  const a=await read('1'),b=await read('2');
  assert.notEqual(a.sellerId,b.sellerId);assert.equal(b.signature,'');
  assert.deepEqual([a.revision,a.displayName,a.phone,a.signature],[0,undefined,'','']);
  for(const role of ['staff','customer']){
    const denied=root+'/'+role+'/api/my-signature';
    assert.equal((await fetch(denied)).status,403);assert.equal((await post(denied,a)).status,403);
    assert.equal((await fetch(root+'/'+role+'/api/my-profile')).status,403);
  }
  for(const displayName of ['  ','甲\n乙','<姓名>','名'.repeat(41),'\ud800',null,42]){
    assert.equal((await post(endpoint,{...a,displayName})).status,400);
  }
  const png=await image('png'),jpeg=await image('jpeg'),webp=await image('webp');
  for(const signature of ['data:image/png;base64,aGVsbG8=',png.replace('png','webp'),png.slice(0,55),'data:image/svg+xml;base64,PHN2Zy8+',
    'data:image/png;base64,'+Buffer.alloc(350*1024+1).toString('base64'),null]){
    assert.equal((await post(endpoint,{...a,signature})).status,400);
  }
  assert.equal((await post(endpoint,{...a,signature:png},'2')).status,403);
  const changes=await Promise.all([1,2].map(()=>post(endpoint,{...a,displayName:' '+b.name+' ',signature:png,phone:'020-00000001'})));
  assert.deepEqual(changes.map(r=>r.status).sort(),[200,409]);
  assert.equal((await read('1')).signature,png);assert.deepEqual(await read('2'),b);
  const summary=await fetch(root+'/sales/api/my-profile');
  assert.match(summary.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await summary.json(),{ok:true,sellerId:a.sellerId,name:a.name,displayName:b.name,revision:1});
  assert.equal((await post(endpoint,{sellerId:a.sellerId,revision:1,displayName:'其他姓名'},'2')).status,403);
  const link=async()=>post(root+'/sales/api/orders/PO-1231-03/sign-link',{orderNo:'PO-1231-03',total:1});
  const draft=await (await link()).json();assert.ok(draft.ok);
  assert.equal(new URL(draft.url).pathname,'/customer/');assert.equal(draft.code,undefined);
  assert.equal((await fetch(draft.url)).headers.get('referrer-policy'),'no-referrer');
  assert.equal((await readDocument(draft,'x')).ok,false);
  const original=await readDocument(draft);
  assert.equal(original.document.sellerSignature.name,b.name);
  assert.equal(original.document.sellerSignature.signature,png);assert.equal(original.document.total,4000);
  assert.equal(original.document.providerPhone,'020-00000001');assert.ok(original.document.providerDate);
  assert.equal(original.canSign,false);
  assert.equal((await post(new URL('api/project-sign',draft.url),{})).status,404);
  const retry=(await (await fetch(root+'/sales/api/orders')).json()).orders.find(r=>r.id===draft.orderId);
  assert.equal(new URL(retry.signLink,root).href,draft.url);assert.equal(retry.signCode,undefined);
  assert.equal(retry.sign.token,undefined);assert.equal(retry.sign.code,undefined);
  for(const signature of [jpeg,webp,'']){
    const next=await (await post(endpoint,{...await read('1'),displayName:'新姓名',signature,phone:'020-00000002'})).json();assert.equal(next.signature,signature);
    assert.deepEqual(await (await link()).json(),draft);assert.deepEqual(await readDocument(draft),original);
  }
  for(const area of ['staff','customer','sales'])assert.doesNotMatch(await (await fetch(root+'/'+area+'/api/orders')).text(),/data:image|sellerSignature/);
  assert.deepEqual(await read('2'),b);
});

test('工作姓名按 UID 固定在新邀约中，同名账号、旧邀约和登记归属互不影响',()=>{
  const agent={...sales,customerIds:['c1']},other={...agent,id:'other'};
  const s={customers:[{id:'c1'}],sellerSignatures:[{sellerId:other.id,displayName:'其他销售'},{sellerId:agent.id,displayName:'工作甲'}]};
  const data={requestId:'invite-a',customerId:'c1',sales:'伪造姓名',salesId:other.id};
  const first=saveInvite(s,agent,data);
  s.sellerSignatures[1].displayName='工作乙';
  assert.equal(saveInvite(s,agent,data).sales,'工作甲');
  assert.deepEqual(openInvite(s,'c1',first.id),{sales:'工作甲',serviceName:''});
  assert.equal(saveInvite(s,agent,{...data,requestId:'invite-b'}).sales,'工作乙');
  assert.equal(saveInvite(s,other,data).sales,'其他销售');
  assert.deepEqual(listInvites(s,agent).map(i=>i.sales),['工作乙','工作甲']);
  const item=intakeOnce(s,customer,{requestId:'intake-a',inviteId:first.id,count:1},()=>({id:'d',no:'IK-1'}));
  assert.equal(item.salesId,agent.id);assert.equal(item.sales,'工作甲');assert.equal(agent.name,sales.name);
  const entered=intakeOnce(s,agent,{requestId:'intake-b',customerId:'c1',count:1},()=>({id:'e',no:'IK-2'}));
  assert.equal(entered.sales,'工作乙');assert.equal(entered.salesId,agent.id);
});

test('两次报价分别绑定原邀约，重试不重复，客户不能指定单价或借用其他人的邀约',()=>{
  const s={customers:[{id:'c1',name:'示例联系人'}],intakes:[],orders:[]};
  const agent={...sales,customerIds:['c1']},data={requestId:'invite-01',customerId:'c1',unitPrice:'195.00'};
  const first=saveInvite(s,agent,data);
  assert.equal(saveInvite(s,agent,data).id,first.id);
  assert.throws(()=>saveInvite(s,agent,{...data,unitPrice:'900'}));
  assert.throws(()=>saveInvite(s,agent,{...data,requestId:'another-01',unitPrice:'1.009'}));
  assert.throws(()=>saveInvite(s,{...agent,customerIds:[]},data));
  const second=saveInvite(s,agent,{...data,requestId:'invite-02',unitPrice:'980'});
  assert.notEqual(first.id,second.id);assert.equal(listInvites(s,agent).length,2);
  assert.equal(listInvites(s,{...agent,id:'same-name'}).length,0);
  const submit={inviteId:first.id,requestId:'intake-01',unitPrice:3,salesId:'other',count:1};
  for(const inviteId of [null,undefined,'','not-mine'])assert.throws(()=>intakeOnce(s,customer,{...submit,inviteId},()=>assert.fail()),/销售|邀约/);
  assert.deepEqual(openInvite(s,'c1',first.id),{sales:sales.name,serviceName:''});
  assert.equal(openInvite(s,'c2',first.id),null);
  second.revokedAt='2026-12-23';
  assert.equal(openInvite(s,'c1',second.id),null);
  assert.throws(()=>intakeOnce(s,customer,{...submit,inviteId:second.id},()=>assert.fail()),/邀约/);
  assert.throws(()=>intakeOnce(s,{...customer,customerId:'c2'},submit,()=>assert.fail()));
  const i=intakeOnce(s,customer,submit,()=>({id:'d',no:'IK-1'}));
  assert.equal(openInvite(s,'c1',first.id),null);
  assert.equal(i.unitPrice,'195.00');assert.equal(i.salesId,sales.id);
  assert.equal(intakeOnce(s,customer,submit,()=>assert.fail()),i);
  assert.throws(()=>intakeOnce(s,customer,{...submit,requestId:'intake-02'},()=>assert.fail()),/已有登记/);
  assert.equal(confirmOnce(s,customer,i,order).unitPrice,'195.00');
  assert.equal(first.orderNo,'PO-1');assert.equal(second.orderNo,undefined);
  assert.doesNotMatch(JSON.stringify(customerIntake(customer,i)),/195|inviteId/);
});

test('待转单按邀约编号独立跟进，同一客户的另一份链接和原报价保留',()=>{
  const s={customers:[{id:'c1'}],invites:[],intakes:[],orders:[]},agent={...sales,customerIds:['c1']};
  const send=serviceName=>saveInvite(s,agent,{requestId:'invite-0'+s.invites.length,customerId:'c1',unitPrice:'850',serviceName});
  const first=send('服务甲'),second=send('服务乙');
  const pending=()=>listInvites(s,agent).map(i=>[i.id,i.status,i.serviceName]);
  const next=[second.id,'saved','服务乙'];
  assert.deepEqual(pending(),[next,[first.id,'saved','服务甲']]);
  assert.deepEqual(listInvites(s,{...agent,customerIds:[]}),[]);
  const item=intakeOnce(s,customer,{inviteId:first.id,requestId:'intake-01',kit:'服务甲',count:1},()=>({id:'d',no:'IK-1'}));
  assert.deepEqual(pending(),[next,[first.id,'filled','服务甲']]);
  assert.equal(listInvites(s,agent)[1].intakeNo,item.no);
  assert.doesNotMatch(JSON.stringify(listInvites(s,agent)),/unitPrice|quotePending|orderNo|requestId/);
  confirmOnce(s,customer,item,order);
  assert.deepEqual(pending(),[next]);
  assert.equal(s.invites.length,2);assert.equal(first.unitPrice,'850');assert.equal(s.orders[0].inviteId,first.id);
  assert.deepEqual([first.status,first.orderId,s.orders[0].intakeId],['converted',item.orderId,item.id]);
  delete first.orderNo;delete first.orderId;first.status='filled';assert.deepEqual(pending(),[next]);
  delete s.orders[0].inviteId;assert.deepEqual(pending(),[next]);
  second.revokedAt='2026-12-24';assert.deepEqual(pending(),[]);
});

test('待转单按订单、登记、邀约 ID 反查，旧状态和其他销售的记录不串单',()=>{
  const agent={...sales,customerIds:['c1']},owner={salesId:agent.id,customerId:'c1'};
  const invites=['a','b'].map(id=>({...owner,id,status:'saved',serviceName:'同一服务'}));
  const intakes=[{...owner,id:'draft-a',inviteId:'a',no:'IK-01'}];
  const pending=orders=>listInvites({orders,invites,intakes},agent).map(i=>i.id);
  for(const link of [{intakeId:'draft-a'},{data:{intakeId:'draft-a'}}]){
    assert.deepEqual(pending([{...owner,...link}]),['b']);
    assert.deepEqual(pending([{...owner,...link,salesId:'other'},{...owner,...link,customerId:'c2'}]),['b','a']);
  }
  assert.deepEqual(pending([{...owner,inviteId:'b',salesId:'other'},{...owner,inviteId:'a',customerId:'c2'}]),['b','a']);
  assert.deepEqual(invites.map(i=>i.status),['saved','saved']);
});

test('旧登记漏写订单 ID 时，重复确认只返回同一客户同一销售的唯一主单',()=>{
  for(const delegated of [false,true]){
    const item={id:'d',no:'IK-1',customerId:'c1',salesId:'s',
      ...(delegated?{authorRole:'sales'}:{authorRole:'customer',inviteId:'a'})};
    const existing={...order(),...(delegated?{intakeId:item.id}:{data:{intakeId:item.id}})};
    const s={intakes:[item],orders:[existing],invites:[{id:'a',customerId:'c1',salesId:'s',status:'filled',intakeNo:item.no}]};
    const before=structuredClone(s),retry=()=>confirmOnce(s,customer,{id:item.id},()=>assert.fail('不得重复转单'));
    assert.equal(retry(),existing);assert.deepEqual(s,before);
    for(const change of [{salesId:'other'},{customerId:'c2'},{inviteId:'b'}]){
      s.orders=[{...existing,...change}];assert.throws(retry,/原订单待核对/);
    }
    s.orders=[existing,{...existing,id:'another'}];assert.throws(retry,/原订单待核对/);
  }
});

test('待转单兼容旧的已发链接，排除仅有成单标记或仅有关联订单的记录',()=>{
  const agent={...sales,customerIds:['c1']};
  const invites=[{status:'sent'},{status:'converted'},{orderId:'o'},{orderNo:'PO-1'},{},{status:'expired'}]
    .map((fields,n)=>({salesId:agent.id,customerId:'c1',id:`i${n}`,status:'filled',...fields}));
  const s={invites,orders:[{inviteId:'i4'}]};
  assert.deepEqual(listInvites(s,agent).map(i=>i.id),['i0']);
});

test('变更服务不沿用原价，仅本人可重新核价，记录原价、新价及原因',()=>{
  const s={customers:[{id:'c1'}],intakes:[],orders:[]},agent={...sales,customerIds:['c1']};
  const invite=saveInvite(s,agent,{requestId:'invite-01',customerId:'c1',unitPrice:'850',serviceName:'服务甲'});
  const item=intakeOnce(s,customer,{inviteId:invite.id,requestId:'intake-01',kit:'服务乙',count:1},()=>({id:'d',no:'IK-1'}));
  const o=confirmOnce(s,customer,item,order);
  assert.deepEqual(listInvites(s,agent),[]);
  o.lifecycle='sign';assert.equal(o.quotePending,true);assert.equal(o.unitPrice,undefined);
  assert.throws(()=>requestSignature(o,agent,{orderNo:o.no,total:850},()=>assert.fail()),/不能发起/);
  const b={version:o.quoteVersion,unitPrice:'670.25',orderNo:o.no,reason:'已重新议价'};
  assert.throws(()=>confirmQuote(s,o,{...agent,id:'other'},b));
  assert.throws(()=>confirmQuote(s,o,agent,{...b,version:'expired'}));
  assert.throws(()=>confirmQuote(s,o,agent,{...b,reason:' '}));
  const at=confirmQuote(s,o,agent,b);
  assert.equal(confirmQuote(s,o,agent,b),at);
  assert.throws(()=>confirmQuote(s,o,agent,{...b,unitPrice:'1200'}));
  assert.deepEqual([o.unitPrice,o.quotePending,o.quoteHistory.length,o.quoteHistory[0].originalPrice],['670.25',false,1,'850']);
  assert.doesNotMatch(JSON.stringify(customerOrder(customer,o)),/850|670|quote|议价/);
});

test('员工只读，销售和客户按稳定编号及单据范围隔离',()=>{
  const o=order();
  assert.equal(ownsOrder(staff,o),true);
  assert.equal(canChangeOrder(staff,o),false);
  assert.equal(canChangeOrder({...sales,id:'other'},o),false);
  assert.equal(ownsOrder({...customer,scope:'order',orderId:'other'},o),false);
  assert.equal(ownsOrder({...customer,customerId:'other'},o),false);
  assert.equal(ownsOrder(customer,o),true);
  assert.throws(()=>saveReceipt(o,staff));
  saveReceipt(o,sales,'first');saveReceipt(o,sales,'second');
  assert.equal(o.reportSentAt,'first');
});

test('签认原件不随现价变动；重复签署不会替换历史',()=>{
  const o=order(),doc={orderNo:o.no,total:28000,items:[{amount:28000}]};
  const result=freezeSignature(o,doc,'签认人','2026-01-01');
  doc.items[0].amount=42;result.total=2;
  assert.equal(o.sign.snapshot.items[0].amount,28000);
  assert.equal(o.signedVersions[0].total,28000);
  assert.throws(()=>freezeSignature(o,doc,'签认人','2026-02-01'));
  assert.equal(canChangeOrder(sales,o),false);
});

test('销售只能发起本人待签单；复用同版入口，改价与过期签署均拒绝',()=>{
  const o={...order(),lifecycle:'sign',loadJudge:{done:true,total:2,judged:2}},doc={orderNo:o.no,total:28000,items:[{amount:28000}]};
  const issue=()=>({token:'demo',code:'demo'});
  assert.throws(()=>requestSignature(o,staff,doc,issue));
  assert.throws(()=>requestSignature(o,{...sales,id:'other'},doc,issue));
  const version=requestSignature(o,sales,doc,issue);
  assert.equal(requestSignature(o,sales,doc,()=>assert.fail()),version);
  doc.total=9000;doc.items[0].amount=9000;
  assert.throws(()=>requestSignature(o,sales,doc,issue),/已变更/);
  assert.equal(signatureDocument(o).items[0].amount,28000);
  assert.throws(()=>acceptSignature(o,'expired','模拟签认人','2026-01-02'),/失效/);
  acceptSignature(o,version,'模拟签认人','2026-01-02');
  o.data={total:9000};assert.equal(signatureDocument(o).total,28000);
  assert.throws(()=>acceptSignature(o,version,'模拟签认人','2026-01-02'));
  assert.equal(o.signedVersions.length,1);
});

test('项目单必须有完整上机回执；纯生信按业务确认放行，混合及不测序不豁免',()=>{
  const doc={orderNo:'PO-1',total:12},issue=()=>({code:'demo',token:'demo'});
  const base={...order(),lifecycle:'sign',serviceType:'普通测序'};
  for(const fields of [{},{loadJudge:{done:false,total:2,judged:1}},{loadJudge:{done:true,total:0,judged:0}},
    {data:{noseq:true}},{serviceType:'纯生信',mixed:true},{serviceType:'分析服务',pureAnalysis:false},
    {progress:[null,null,{status:'in_progress'}]}, {lifecycle:'sign',signedVersions:[doc]}, {sign:{revokedAt:'取消'}}]){
    assert.throws(()=>requestSignature({...base,...fields},sales,doc,()=>assert.fail()),/不能发起|复核/);
  }
  for(const fields of [{pureAnalysis:true},{serviceType:'纯生信'},{serviceType:'分析服务'},{requiresLoad:false},
    {progress:[null,null,{status:'passed',k:'load'}]}])assert.ok(requestSignature({...base,...fields},sales,doc,issue));
  const o={...base,sign:{version:'old',token:'old',code:'321',draft:{...doc,orderId:base.id,customerId:base.customerId}}};
  const before=structuredClone(o);
  assert.equal(requestSignature(o,sales,doc,()=>assert.fail()),'old');assert.deepEqual(o,before);
});

test('从送样到项目单：待上机、部分完成、撤回、核价、纯生信分流和已发重开', {skip:!process.env.YZ_UI_ROOT}, async t=>{
  let store;
  const app=demo({original:true,liveUI:true,financeExamples:false,checkpoint:value=>{store=value;}}).listen(0,'127.0.0.1');
  await once(app,'listening');t.after(()=>{app.closeAllConnections();app.close();});
  const origin='http://127.0.0.1:'+app.address().port;
  const get=async path=>(await fetch(origin+path)).json();
  const post=(path,body,extra={})=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json',...extra},body:JSON.stringify(body)});
  const client=(await get('/sales/api/ct/list')).customers[0];
  const login=await (await post('/customer/api/lookup',{code:client.code})).json();
  const headers={'x-view-token':login.token};
  const submit=async (kit,proposed=kit)=>{
    const {inviteId}=await (await post('/sales/api/invites',{requestId:crypto.randomUUID(),customerId:client.id,serviceName:proposed,unitPrice:'130.05'})).json();
    const receipt=await (await post('/customer/api/intake',{requestId:crypto.randomUUID(),inviteId,kit,seq:false,send:'2026-12-23',
      phone:'00000000000',count:2,names:['A-1','B-2'],remark:'示例 <核对>',unitPrice:'1',requiresLoad:false,loadJudge:{done:true}},headers)).json();
    assert.ok(receipt.ok);assert.doesNotMatch(JSON.stringify(receipt),/unitPrice|130\.05|requiresLoad|loadJudge|signCode/);
    assert.equal(store.intakes.find(i=>i.id===receipt.id).orderId,undefined);
    const {orderId,orderNo}=await (await post('/customer/api/intake/confirm',{id:receipt.id},headers)).json();
    assert.ok(orderId);assert.equal(store.orders.find(o=>o.id===orderId).sign,undefined);
    return {row:async()=>(await get('/sales/api/orders')).orders.find(o=>o.id===orderId),id:orderId,no:orderNo,
      issue:(who={})=>post('/sales/api/orders/'+orderId+'/sign-link',{orderNo,total:1,requiresLoad:false,loadJudge:{done:true}},who)};
  };
  const item=await submit('常规服务');
  assert.equal((await item.issue()).status,409);
  await preparePlan(flowClient(origin),item.id,[1,1]);
  const receipt=async count=>{
    const {state}=await get('/lab/api/state');
    const lab=state.ORDERS.find(o=>o.sourceOrderId===item.id);
    const next=structuredClone(state);next.OID=lab.id;
    const rows=next.SAMPLES.filter(s=>s.oid===lab.id);
    rows.forEach((row,i)=>{row.st.load={state:i<count?'已提交':'未提交'};next.D[row.id].load={qc2:'合格',emul:'1'};});
    assert.equal((await post('/lab/api/state',{state:next,baseState:state})).status,200);
  };
  await receipt(1);assert.equal((await item.row()).canIssueProject,false);assert.equal((await item.issue()).status,409);
  await receipt(2);assert.equal((await item.row()).canIssueProject,true);
  await receipt(1);assert.equal((await item.issue()).status,409);
  await receipt(2);assert.equal((await item.issue({'x-demo-seller':'2'})).status,403);
  const missing=await item.issue();assert.equal(missing.status,409);assert.match((await missing.json()).error,/销售签名、销售电话、公司电子章/);
  const seller=await get('/sales/api/my-signature');
  const seal='data:image/png;base64,'+(await createRequire(import.meta.url)('sharp')({create:{width:10,height:10,channels:3,background:'#a13333'}}).png().toBuffer()).toString('base64');
  assert.ok((await post('/staff/api/templates',{key:'companySeal',value:seal,revision:0})).ok);
  assert.ok((await post('/sales/api/my-signature',{...seller,phone:'020-00000001',signature:seal})).ok);
  const link=await (await item.issue()).json();assert.ok(link.version);
  const view=()=>readDocument(link);
  const first=await view();assert.equal(first.document.confirmationTemplate.title,'检测/分析服务项目确认单');
  assert.equal(first.document.total,260.10);assert.equal(first.document.phone,'00000000000');
  assert.deepEqual(first.document.samples,['A-1','B-2']);assert.equal(first.document.uppercaseYuan,'贰佰陆拾元壹角');
  assert.equal(first.document.note,'示例 <核对>');assert.equal(first.canSign,true);
  assert.doesNotMatch(JSON.stringify(first),/customerId|orderId|sellerId|signCode|token/);
  assert.equal((await readDocument(link,login.token)).ok,false);
  assert.equal((await readDocument(link,store.orders.find(o=>o.id===item.id).sign.token)).ok,false);
  assert.equal((await fetch(origin+'/customer/api/session',{headers:{'x-view-token':signingToken(link)}})).status,401);
  const sharp=createRequire(import.meta.url)('sharp');
  const ink=async path=>'data:image/png;base64,'+(await sharp(Buffer.from(`<svg width="200" height="80" xmlns="http://www.w3.org/2000/svg">${path}</svg>`)).png().toBuffer()).toString('base64');
  const signature=await ink('<path d="M20 52L40 20L38 60Q64 29 78 46L150 32" stroke="#234" stroke-width="3" fill="none"/>');
  const accept=(issued,fields={})=>post('/customer/api/project-sign',{version:issued.version,agreed:true,signer:'登记人',signature,...fields},
    {'x-view-token':signingToken(issued)});
  await receipt(0);assert.deepEqual(await (await item.issue()).json(),link);
  const withdrawn=await view();assert.equal(withdrawn.document.total,260.10);assert.equal(withdrawn.canSign,false);
  assert.equal((await accept(link)).status,409);
  await receipt(2);assert.deepEqual(await view(),first);
  assert.equal((await item.row()).canIssueProject,false);
  const pure=await submit('分析服务','常规服务');
  const pending=await pure.row();assert.ok(pending.quotePending);assert.equal((await pure.issue()).status,409);
  assert.ok(!(await get('/lab/api/state')).state.ORDERS.some(o=>o.sourceOrderId===pure.id));
  const quote=await post('/sales/api/orders/'+pure.id+'/confirm-quote',{orderNo:pure.no,version:pending.quoteVersion,unitPrice:'200',reason:'客户变更服务'});
  assert.ok(quote.ok);assert.equal((await pure.row()).canIssueProject,true);
  const issued=await (await pure.issue()).json();
  assert.equal(store.orders.find(o=>o.id===pure.id).sign.draft.total,400);
  const before=await get('/staff/api/settlement');
  assert.ok(!before.rows.some(x=>x.orderId===pure.id));
  assert.ok(!before.commissions.items.some(x=>x.orderId===pure.id));
  assert.equal((await accept(issued,{version:'outdated'})).status,409);
  assert.equal((await accept(issued,{agreed:'no'})).status,409);
  assert.equal((await accept(issued,{signer:' '})).status,409);
  assert.equal((await accept(issued,{version:link.version})).status,409);
  for(const bad of ['',null,await ink(''),await ink('<rect width="200" height="80"/>'),'data:image/png;base64,aGVsbG8=',signature.replace('png','jpeg'),signature+'a'.repeat(400000)])
    assert.equal((await accept(issued,{signature:bad})).status,400);
  assert.ok(!store.orders.find(o=>o.id===pure.id).sign.signedAt);
  const signed=await Promise.all([accept(issued,{total:'1'}),accept(issued,{total:'1'})]);
  assert.deepEqual(signed.map(x=>x.status).sort(),[200,409]);
  const original=store.orders.find(o=>o.id===pure.id);
  assert.equal(original.signedVersions.length,1);assert.equal(original.sign.snapshot.total,400);
  assert.equal(original.sign.snapshot.signer,'登记人');assert.equal(original.sign.draft,undefined);
  const result=await signed.find(x=>x.ok).json();assert.equal(result.canSign,false);
  assert.equal(result.document.signature,signature);assert.equal(original.signedVersions[0].signature,signature);
  assert.equal(original.sign.snapshot.version,issued.version);assert.deepEqual(await readDocument(issued),result);
  for(const area of ['staff','sales'])assert.doesNotMatch(JSON.stringify(await get('/'+area+'/api/orders')),/data:image/);
  const after=await get('/staff/api/settlement');
  assert.equal(after.revision,before.revision+1);
  assert.equal(after.rows.filter(x=>x.orderId===pure.id).length,1);
  assert.ok(!after.commissions.items.some(x=>x.orderId===pure.id));
  const paid=await post('/staff/api/settlement/payment',{customerId:client.id,amount:'400',at:after.today,
    method:'银行转账',revision:after.revision,requestId:crypto.randomUUID()});
  assert.equal(paid.status,200);
  const received=await get('/staff/api/settlement');
  const earned=received.commissions.items.filter(x=>x.orderId===pure.id);
  assert.equal(earned.length,1);assert.equal(earned[0].amount,400);assert.equal(earned[0].estimate,20);
  assert.equal((await pure.issue()).status,409);
});

test('同一次登记或确认重复调用只产生一条；不能代其他客户确认',()=>{
  const s={customers:[{id:'c1'}],intakes:[],orders:[]};
  const {id:inviteId}=saveInvite(s,{...sales,customerIds:['c1']},{requestId:'invite-01',customerId:'c1'});
  const data={requestId:'request-123',customerId:'other',inviteId,count:1};
  const i=intakeOnce(s,customer,data,row=>({...row,id:'draft1',no:'IK-01'}));
  assert.equal(i.customerId,'c1');
  assert.equal(intakeOnce(s,customer,data,()=>assert.fail()),i);
  assert.throws(()=>intakeOnce(s,customer,{...data,remark:'修改内容'},()=>assert.fail()),/登记内容已变化/);
  assert.throws(()=>confirmOnce(s,{...customer,customerId:'other'},i,order));
  assert.throws(()=>confirmOnce(s,staff,i,order));
  assert.throws(()=>confirmOnce(s,customer,{...i,no:'IK-02'},order));
  const first=confirmOnce(s,customer,i,order);
  assert.equal(confirmOnce(s,customer,i,()=>assert.fail()),first);
  assert.deepEqual([s.intakes.length,s.orders.length],[1,1]);
});

test('仅本人负责的客户可代填，代填和自填都只有客户确认后转单',()=>{
  const s={customers:[{id:'c1'}],intakes:[],orders:[]};
  const agent={...sales,customerIds:['c1']};
  const data={customerId:'c1',salesId:'foreign',orderId:'spoof',requestId:'request-sales',count:1};
  assert.throws(()=>intakeOnce(s,agent,{...data,customerId:'c2'},()=>assert.fail()));
  const item=intakeOnce(s,agent,data,body=>({...body,id:'d',no:'IK-1'}));
  assert.equal(item.salesId,agent.id);assert.equal(item.orderId,undefined);
  assert.throws(()=>confirmOnce(s,{...agent,customerIds:[]},item,order));
  assert.throws(()=>confirmOnce(s,agent,item,order));
  assert.equal(confirmOnce(s,customer,item,order).id,'order1');
  const {id:inviteId}=saveInvite(s,agent,{requestId:'invite-01',customerId:'c1'});
  const other=intakeOnce(s,customer,{requestId:'request-mine',inviteId,count:1},body=>({...body,id:'d2',no:'IK-2',salesId:sales.id}));
  assert.throws(()=>confirmOnce(s,agent,other,order));
});

test('客户列表和单据接口不含内部报价、签认快照、其他客户或内部凭据',async t=>{
  const o={...order(),sign:{snapshot:{total:375}},data:{unitPrice:375},samples:[{name:'示例',price:375}]};
  const i={...o,names:['示例'],parts:[{name:'示例',internalPrice:375}],unitPrice:375};
  for(const value of [customerOrder(customer,o),customerIntake(customer,i)])assert.doesNotMatch(JSON.stringify(value),/375|price|snapshot|customerId/i);
  assert.throws(()=>customerOrder({...customer,customerId:'c2'},o));
  const server=demo().listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port+'/customer/api/';
  for(const path of ['session','orders','orders/order-0','intakes','ct/list','orders/order-1']){
    const r=await fetch(base+path);
    if(['intakes','ct/list','orders/order-1'].includes(path)) {assert.ok([403,404].includes(r.status));continue;}
    assert.equal(r.status,200);assert.doesNotMatch(await r.text(),/snapshot|unitPrice|DEMO01|示例单位二/);
  }
});

test('回执须同时对应原单和版本；旧回执不会把新请求标成成功',()=>{
  const o=order();
  const first=queueDelivery(o,sales);
  assert.equal(first.delivered,null);
  assert.throws(()=>linkOrder(o,{orderNo:'wrong',targetId:'receiver-1',accepted:true}));
  linkOrder(o,{orderNo:o.no,targetId:'receiver-1',accepted:true});
  assert.equal(o.labOrderId,'receiver-1');
  const now=queueDelivery(o,sales);
  assert.throws(()=>deliveryResult(o,{...first,accepted:true}));
  assert.equal(deliveryResult(o,{...now,orderNo:o.no,targetId:'wrong',accepted:true}).delivered,null);
  const receipt={...now,orderNo:o.no,targetId:o.labOrderId};
  assert.equal(deliveryResult(o,{...receipt,accepted:false}).retryable,true);
  assert.equal(deliveryResult(o,{...receipt,accepted:true}).delivered,true);
  assert.equal(deliveryResult(o,{...receipt,accepted:false}).delivered,true);
});

test('两个并发抵扣只受理一个，重试得到原凭证；非财务无权读取',async t=>{
  const server=demo().listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const path=base+'/staff/api/settlement';
  assert.equal((await fetch(base+'/sales/api/settlement')).status,403);
  const list=await (await fetch(path+'/commissions')).json();
  const ids=list.items.filter(r=>r.kind==='advance').map(r=>r.id);
  assert.equal(ids.length,3);
  const submit=requestId=>fetch(path+'/review',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({revision:0,month:'2026-12',operation:'approve',requestId,ids})});
  const id=['test-request-1','test-request-2'];
  const r=await Promise.all(id.map(submit));
  assert.deepEqual(r.map(e=>e.status).sort(),[200,409]);
  const n=r.findIndex(e=>e.ok),original=await r[n].json(),again=await (await submit(id[n])).json();
  assert.equal(again.id,original.id);assert.equal(again.replayed,true);
  const b=await (await fetch(path)).json();
  assert.equal(b.totals.advanceBalance,0);
  assert.equal(b.clients.find(c=>c.customerId==='C03').commission,350);
  assert.equal(b.allocations.filter(r=>r.kind==='advance').length,3);
  const response=await fetch(path+'/export.xlsx');assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/spreadsheet/);
});

test('合作方资料仅财务可读写，销售提成和客户查询不返回档案联系方式',async t=>{
  const server=demo({accounts:true}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const send=area=>fetch(base+'/'+area+'/api/settlement/partner',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({requestId:'partner-test-01',revision:0,partner:{name:'测试合作方',taxNo:'910000000000000001',contactInfo:'内部对账联系方式',extra:'未授权字段'}})});
  for(const role of ['customer','sales']){
    assert.equal((await send(role)).status,403);
    assert.equal((await fetch(base+'/'+role+'/api/settlement')).status,403);
  }
  const created=await (await send('staff')).json();assert.ok(created.id);
  assert.equal((await (await send('staff')).json()).replayed,true);
  const b=await (await fetch(base+'/staff/api/settlement')).json();
  assert.equal(b.partners.length,1);assert.equal(b.partners[0].contactInfo,'内部对账联系方式');
  assert.equal(b.partners[0].extra,undefined);
  for(const path of ['sales/api/settlement/mine','customer/api/session','staff/api/settlement/commissions','sales/api/ct/list']){
    const result=await fetch(base+'/'+path);assert.equal(result.status,200);
    assert.doesNotMatch(await result.text(),/内部对账联系方式|未授权字段|financePartners/);
  }
});

test('两个并发开票仅一次入账，重试不会再建合同，非财务无法提交',async t=>{
  const server=demo().listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const submit=(requestId,role='staff')=>fetch(base+'/'+role+'/api/settlement/invoice',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({customerId:'C02',contractId:'ctr1',autoInvoiceContract:true,invNo:'DEMO-A',requestId,revision:0,amount:51.36,at:'2026-12-11'})});
  assert.equal((await submit('test-1234','sales')).status,403);
  const ids=['inv-test-1','inv-test-2'];
  const responses=await Promise.all(ids.map(id=>submit(id)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const success=responses.findIndex(r=>r.ok);
  const first=await responses[success].json(),again=await (await submit(ids[success])).json();
  assert.equal(first.id,again.id);assert.equal(again.replayed,true);
  const list=await (await fetch(base+'/staff/api/ct/list')).json();
  assert.equal(list.invoiceContracts.length,1);
  const b=await (await fetch(base+'/staff/api/settlement')).json();
  assert.equal(b.entries.filter(e=>e.invNo==='DEMO-A').length,1);
  assert.equal(b.clients.find(c=>c.customerId==='C02').issued,51.36);
});
