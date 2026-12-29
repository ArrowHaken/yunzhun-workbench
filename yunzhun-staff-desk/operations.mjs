import { createHash, randomUUID } from 'node:crypto';
import { fen } from './settlement.mjs';

const clean = s => String(s ?? '').trim();
const required = (condition,reason) => {if (!condition) throw new Error(reason);};
const select = (obj,keys) => Object.fromEntries(keys.filter(k=>Object.hasOwn(obj,k) &&
  ['string','number','boolean'].includes(typeof obj[k])).map(k=>[k,obj[k]]));

function canonical(value) {
  if(Array.isArray(value)) return value.map(canonical);
  if(value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}

// The host resolves roles and stable IDs from its authenticated session.
export function ownsOrder(viewer, order) {
  if (!viewer?.id || !order) return false;
  if (viewer.role==='staff') return true;
  if (viewer.role==='sales') return !!order.salesId && viewer.id===order.salesId;
  if (viewer.role==='customer') return viewer.scope==='order' ? !!viewer.orderId && viewer.orderId===order.id :
    viewer.scope==='customer' && !!viewer.customerId && viewer.customerId===order.customerId;
  return false;
}
export function canChangeOrder(viewer,order) {
  return viewer?.role==='sales' && ownsOrder(viewer,order) && !order.signed && !order.sign?.signedAt && !order.sign?.snapshot &&
    !order.archive?.at && !order.archivedAt && !order.cancelled && !order.voided && !order.deletedAt;
}

// The pre-signing portal is a separate projection, never a spread of a staff record.
export function customerOrder(viewer,o) {
  required(viewer?.role==='customer' && ownsOrder(viewer,o),'无权查看该订单');
  const data=select(o.data || {},['custname','custorg','salesname','senddate','type','species','kit','amt',
    ...(viewer.scope==='customer'?['platform','model','readlen','noseq']:[])]);
  return {...select(o,['id','no','legacyNo','at','stage','stageLabel','lifecycleLabel','sampleCount','signed']),data,
    ...(viewer.scope==='customer' && o.serviceKind==='analysis' && o.parentOrderId?{analysisParentId:o.parentOrderId}:{}),
    lifecycleGroup:['todo','doing','done'].includes(o.lifecycleGroup)?o.lifecycleGroup:(o.stage==='completed' || o.archive?.at?'done':'doing'),
    samples:(o.samples || []).map(s=>typeof s==='string'?s:select(s,['name','sampleName'])),
    progress:(o.progress || []).map(p=>p?select(p,['status','name','label','at','updatedAt']):null),
    qc:{ready:o.qc?.ready===true}};
}
export function customerIntake(viewer,item) {
  required(viewer?.id && viewer.role==='customer' && item?.id && !item.discardedAt &&
    ((viewer.scope==='customer' && viewer.customerId && viewer.customerId===item.customerId) ||
      (viewer.scope==='intake' && viewer.intakeId===item.id)),'无权查看该登记');
  return {...select(item,['id','no','at','customer','company','agent','phone','send','visit','addr','visitDate',
    'type','species','site','collect','ship','kit','seq','platform','model','readlen','sortHas','sort','sortNote','sales','count','status','orderId','confirmedAt']),
    ...(item.authorRole==='customer'?select(item,['remark']):{}),
    ...(item.paper?.key==='intake' && item.paper.layout===1?{paper:structuredClone(item.paper)}:{}),
    names:(item.names || []).filter(x=>typeof x==='string'),parts:(item.parts || []).map(p=>select(p,['name','amount','unit']))};
}

// Only an explicit business classification can waive the load milestone. No sequencing is not a waiver.
export function requiresLoad(order){
  const d=order.data || {},pure=order.pureAnalysis ?? d.pureAnalysis;
  if(order.mixed || d.mixed || order.requiresLoad===true || d.requiresLoad===true)return true;
  if(order.requiresLoad===false || d.requiresLoad===false || order.noLoad===true || pure===true)return false;
  const service=clean(order.serviceType || d.serviceType || order.quoteServiceName || d.kit || d.kittype);
  return pure===false || !['纯生信','纯生信分析','生信分析','分析服务'].includes(service);
}

export function signatureStage(order,{confirmed=false,loadJudge=order.loadJudge}={}){
  const needsLoad=requiresLoad(order);
  const progress=order.progress || [];
  const step=progress.find(p=>p?.k==='load') || (progress[2]?.k ? null : progress[2]);
  const complete=loadJudge ? loadJudge.done===true && (loadJudge.total==null ||
    (loadJudge.total>0 && (loadJudge.judged==null || loadJudge.judged===loadJudge.total))) :
    ['passed','done','completed'].includes(step?.status);
  if(order.quotePending)return '报价待核';
  if(order.lifecycle!=='sign' && !confirmed)return '业务待确认';
  if(needsLoad && !complete)return '待上机完成';
  return '待发起签认';
}

// The host resolves the stage under its write lock; the request body supplies no stage or price.
export function requestSignature(order,viewer,document,issue,context){
  required(canChangeOrder(viewer,order) && !order.signedAt && !order.sign?.archivedAt && !order.quotePending &&
    order.customerId && order.no && !order.labPreview && order.lifecycle!=='done' && order.lifecycleGroup!=='done','当前不能发起签认');
  required(document?.orderNo===order.no && (!document.customerId || document.customerId===order.customerId),'确认单归属不匹配');
  fen(document.total);
  const draft=structuredClone({...document,orderId:order.id,customerId:order.customerId});
  if(order.sign?.draft){
    required(order.sign.token && order.sign.version && !order.sign.revokedAt && JSON.stringify(canonical(order.sign.draft))===JSON.stringify(canonical(draft)),
      '确认单已变更，请核对原版本后再发起');
    return order.sign.version;
  }
  required(!order.sign?.token && !order.sign?.code && !order.sign?.revokedAt && !order.sign?.version &&
    !order.signLink && !order.signCode && !order.signedVersions?.length,'历史签认链接需先复核');
  required(!context?.invalid && signatureStage(order,context)==='待发起签认','当前不能发起签认');
  const issued=issue();
  required(issued?.token,'未取得签认入口');
  order.sign={...order.sign,...issued,draft,version:randomUUID(),requestedBy:viewer.id,requestedAt:new Date().toISOString()};
  return order.sign.version;
}

export function signatureDocument(order) {
  const sign=order.sign;
  const document=sign?.signedAt?sign.snapshot:sign?.draft;
  required(sign && !sign.revokedAt && document && document.orderId===order.id && document.orderNo===order.no &&
    document.customerId===order.customerId,'未找到对应的签认原件');
  return structuredClone(document);
}

export function acceptSignature(order,version,signer,at,signature) {
  required(version && order.sign?.version===version && !order.cancelled && !order.voided && !order.deletedAt,'签认版本失效');
  return freezeSignature(order,signatureDocument(order),signer,at,signature);
}

export function freezeSignature(order,document,signer,at,signature) {
  required(order.sign && !order.sign.revokedAt && !order.sign.signedAt && !order.sign.snapshot,'已签署或签署入口失效');
  required(clean(signer) && clean(at) && document.orderNo===order.no && (!document.customerId || document.customerId===order.customerId),'签署信息不匹配');
  if(document.kind==='project')required(typeof signature==='string' && signature.startsWith('data:image/png;base64,'),'请手写签名');
  if(order.sign.draft) required(JSON.stringify(canonical(document))===JSON.stringify(canonical(order.sign.draft)),'签认正文已变化');
  fen(document.total);
  const snapshot=structuredClone({...document,customerId:order.customerId,orderId:order.id,
    signedAt:at,signer,...(signature?{signature,version:order.sign.version}:{}),
    serviceType:document.serviceType || order.serviceType || order.data?.serviceType});
  order.sign={...order.sign,snapshot,signedAt:at,signer};
  delete order.sign.draft;
  order.signedVersions=[...(order.signedVersions || []),structuredClone(snapshot)];
  return structuredClone(snapshot);
}

// 网关的初始名单不含后来新建的档案。只在登记、核价时按当前档案补足，不改会话权限。
function registrationCustomerIds(store,viewer) {
  required(viewer?.id && viewer.role==='sales' && Array.isArray(viewer.customerIds),'未获邀约权限');
  const ids=new Set(viewer.customerIds),seen=new Set();
  for(const c of store.customers || []){
    if(!c.id || c.disabled || c.deletedAt || seen.has(c.id))ids.delete(c.id);
    else if(c.createdById===viewer.id && (c.pending===true || c.approvedAt))ids.add(c.id);
    seen.add(c.id);
  }
  return ids;
}

// An invitation is a quote reference, never an alternative to customer login.
export function saveInvite(store,viewer,body) {
  const {customerId,requestId}=body;
  required(registrationCustomerIds(store,viewer).has(customerId),'无权为该客户登记邀约');
  const customer=store.customers.find(c=>c.id===customerId && !c.deletedAt && !c.disabled);
  required(customer && typeof requestId==='string' && /^[\w-]{8,100}$/.test(requestId),'邀约编号或客户无效');
  const serviceName=clean(body.serviceName),unitPrice=clean(body.unitPrice);
  required(serviceName.length<=200,'服务名称过长');
  if(unitPrice!=='')fen(unitPrice);
  const prior=(store.invites || []).find(i=>i.salesId===viewer.id && i.requestId===requestId);
  if(prior){
    required(!prior.revokedAt && prior.customerId===customerId && prior.serviceName===serviceName &&
      prior.unitPrice===unitPrice,'原邀约已变更');
    return prior;
  }
  const invite={id:randomUUID(),requestId,customerId,customerName:customer.name,company:customer.company,
    salesId:viewer.id,sales:viewer.name,serviceName,unitPrice,at:new Date().toISOString(),status:'saved'};
  (store.invites ||= []).push(invite);
  return invite;
}

export function listInvites(store,viewer) {
  const customers=registrationCustomerIds(store,viewer);
  // Converted invitations keep their original quote and may still be marked 'filled'.
  const converted=new Set((store.orders || []).map(o=>o.inviteId).filter(Boolean));
  for(const item of store.intakes || []){
    if(item.inviteId && (item.orderId || item.confirmedAt || item.status==='converted'))converted.add(item.inviteId);
  }
  return (store.invites || []).filter(i=>i.id && i.salesId===viewer.id && customers.has(i.customerId) &&
    !i.revokedAt && !i.orderNo && !i.orderId && !converted.has(i.id) && ['saved','sent','filled'].includes(i.status))
    .reverse().map(i=>select(i,['id','at','customerId','customerName','company','serviceName','status','intakeNo']));
}

// Only the customer identified by the host can open an unused sales invitation.
export function openInvite(store,customerId,inviteId) {
  if(!customerId || !inviteId || typeof inviteId!=='string')return null;
  const invite=store.invites?.find(i=>i.id===inviteId && i.customerId===customerId && i.salesId && !i.revokedAt);
  if(!invite || invite.status!=='saved' || invite.orderNo || invite.intakeNo ||
    store.intakes?.some(i=>i.inviteId===inviteId && !i.discardedAt))return null;
  return select(invite,['serviceName','sales']);
}

export function confirmQuote(store,order,viewer,body) {
  required(canChangeOrder(viewer,order) && !order.sign?.token && !order.sign?.draft && order.no===body.orderNo &&
    registrationCustomerIds(store,viewer).has(order.customerId),'无报价确认权限');
  const invite=store.invites?.find(i=>i.id===order.inviteId && i.orderNo===order.no && !i.revokedAt &&
    i.customerId===order.customerId && i.salesId===viewer.id);
  const unitPrice=clean(body.unitPrice),reason=clean(body.reason);
  if(!order.quotePending && !order.quoteVersion && !body.version && !order.sign?.version && !order.signedAt && !order.parentOrderId &&
    !order.serviceItems?.length && store.confirmationTotals?.[order.id]==null && !clean(order.unitPrice) &&
    store.intakes?.some(i=>i.orderId===order.id && i.confirmedAt && !i.discardedAt && i.customerId===order.customerId && i.salesId===viewer.id)){
    required(fen(unitPrice)>0,'请填写服务单价');
    const at=new Date().toISOString();
    (order.quoteHistory ||= []).push({at,userId:viewer.id,by:viewer.name,reason:'补录单价',unitPrice});
    order.unitPrice=unitPrice;
    return at;
  }
  required(invite && body.version && order.quoteVersion===body.version && reason && reason.length<=500,'报价信息已变更');
  fen(unitPrice);
  if(!order.quotePending){
    const saved=order.quoteHistory?.at(-1);
    required(saved && saved.version===body.version && saved.unitPrice===unitPrice && saved.reason===reason &&
      saved.userId===viewer.id,'该报价已处理');
    return saved.at;
  }
  const at=new Date().toISOString();
  (order.quoteHistory ||= []).push({at,userId:viewer.id,by:viewer.name,version:body.version,reason,
    originalService:invite.serviceName,originalPrice:invite.unitPrice,serviceName:order.quoteServiceName,unitPrice});
  order.unitPrice=unitPrice;
  order.quotePending=invite.quotePending=false;
  return at;
}

// 只比较本次登记的原始名称，不改原文，也不检查后续排期拆出的执行行。
function checkIntakeNames(names) {
  if(!Array.isArray(names))return;
  const groups=new Map();
  names.forEach((name,i)=>{
    const key=clean(name).normalize('NFKC').toLowerCase();
    if(!key)return;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(i+1);
  });
  const conflicts=[...groups.values()].filter(rows=>rows.length>1);
  if(!conflicts.length)return;
  const message=conflicts.map(rows=>rows.map(n=>`第 ${n} 行`).join('、')+'样本名称重复').join('；');
  throw Object.assign(new Error(message+'，请修改后再提交。'),{code:'DUPLICATE_SAMPLE_NAME'});
}

// The request and resulting ID must be committed in the same transaction.
export function intakeOnce(store,viewer,body,create) {
  const {requestId,inviteId,...content}=body;
  required(viewer?.id && ['customer','sales'].includes(viewer.role),'无登记权限');
  required(/^[\w-]{8,100}$/.test(requestId || ''),'登记请求编号无效');
  const client=viewer.role==='customer'?viewer.customerId:content.customerId;
  required(client && (viewer.role!=='customer' || viewer.scope==='customer'),'无客户登记权限');
  if(viewer.role==='customer')required(typeof inviteId==='string' && inviteId,'请使用销售发来的下单链接');
  if(viewer.role==='sales') required(registrationCustomerIds(store,viewer).has(client),'客户不在本人负责范围');
  for(const key of ['id','no','authorId','authorRole','orderId','confirmedAt','discardedAt','status','salesId','requestDigest','quotePending']) delete content[key];
  if(viewer.role==='customer') for(const key of ['unitPrice','price','contractId','signedAmount']) delete content[key];
  content.customerId=client;
  let invite;
  if(inviteId!=null){
    invite=(store.invites || []).find(i=>i.id===inviteId && i.salesId && !i.revokedAt && i.customerId===client);
    required(viewer.role==='customer' && invite && inviteId,'邀约与客户不匹配');
    content.inviteId=invite.id;
    content.sales=invite.sales;
    content.quotePending=!!(invite.serviceName && clean(content.kit)!==invite.serviceName);
    if(!content.quotePending && invite.unitPrice!=='')content.unitPrice=invite.unitPrice;
  }
  const digest=createHash('sha256').update(JSON.stringify(canonical(content))).digest('hex');
  const prior=(store.intakes || []).find(i=>i.requestId===requestId && i.authorId===viewer.id && i.authorRole===viewer.role);
  if (prior) {
    required(prior.customerId===client && !prior.discardedAt && prior.requestDigest===digest,'登记内容已变化，请核对原登记记录');
    return prior;
  }
  if(invite)required(openInvite(store,client,inviteId),'该邀约已有登记或已失效');
  checkIntakeNames(content.names);
  const item=create(content);
  required(item?.id && item.no && !(store.intakes || []).some(i=>i.id===item.id || i.no===item.no),'缺少或重复的登记编号');
  if(viewer.role==='sales'){
    if(clean(content.unitPrice))fen(content.unitPrice);
    Object.assign(item,{salesId:viewer.id,sales:viewer.name,unitPrice:clean(content.unitPrice),status:'pending'});
  }
  if(invite){
    Object.assign(item,{inviteId:invite.id,salesId:invite.salesId,sales:invite.sales,quotePending:content.quotePending,
      quoteServiceName:clean(content.kit)});
    if(content.quotePending || invite.unitPrice==='')delete item.unitPrice;
    else item.unitPrice=invite.unitPrice;
    Object.assign(invite,{status:'filled',intakeNo:item.no,quotePending:content.quotePending});
  }
  Object.assign(item,{requestId,requestDigest:digest,authorId:viewer.id,authorRole:viewer.role,customerId:client});
  (store.intakes ||= []).push(item);
  return item;
}

export function confirmOnce(store,viewer,body,create) {
  const item=store.intakes.find(i=>i.id===body.id && (!body.no || i.no===body.no));
  required(viewer?.id && item && !item.discardedAt && viewer.role==='customer' &&
    ((viewer.scope==='customer' && viewer.customerId && viewer.customerId===item.customerId) ||
      (viewer.scope==='intake' && viewer.intakeId===item.id)), '请由客户确认送样信息');
  if (item.orderId) {
    const existing=store.orders.find(o=>o.id===item.orderId && o.customerId===item.customerId);
    required(existing,'原订单待核对，未重复生成');
    return existing;
  }
  required(!item.confirmedAt && item.status!=='converted','登记状态待核对');
  const invite=item.inviteId && (store.invites || []).find(i=>i.id===item.inviteId && i.customerId===item.customerId &&
    i.salesId===item.salesId && i.intakeNo===item.no && !i.revokedAt && !i.orderNo);
  if(item.inviteId)required(invite,'原邀约已变更');
  checkIntakeNames(item.names);
  const order=create(structuredClone(item));
  if(requiresLoad(order))order.planRequired=true;
  if(item.authorRole==='sales' && clean(item.unitPrice)!==''){
    fen(item.unitPrice);
    order.unitPrice=clean(item.unitPrice);
  }
  required(order.id && order.no && order.customerId===item.customerId && !store.orders.some(o=>o.id===order.id || o.no===order.no),'订单编号或客户归属冲突');
  if(item.salesId) {
    required(!order.salesId || order.salesId===item.salesId,'销售归属冲突');
    order.salesId=item.salesId;
  }
  if(invite){
    order.inviteId=invite.id;
    order.quotePending=item.quotePending;
    if(order.quotePending){order.quoteVersion=randomUUID();order.quoteServiceName=item.quoteServiceName;}
    if(!order.quotePending && invite.unitPrice!=='')order.unitPrice=invite.unitPrice;
    else delete order.unitPrice;
    invite.orderNo=order.no;
  }
  store.orders.push(order);
  Object.assign(item,{orderId:order.id,status:'converted',confirmedAt:new Date().toISOString()});
  return order;
}

export function saveReceipt(order,viewer,at=new Date().toISOString()) {
  required(viewer?.role==='sales' && ownsOrder(viewer,order) && order.qc?.ready,'不可标记转发');
  if (!order.reportSentAt) Object.assign(order,{reportSentAt:at,reportSentBy:viewer.id});
  return order.reportSentAt;
}

// Generic delivery receipts: persist the pending record with the source update.
// No network I/O or inferred successful delivery inside the write lock.
export function queueDelivery(order,viewer) {
  required(canChangeOrder(viewer,order),'无权更新此单');
  const revision=(order.planDelivery?.revision || 0)+1;
  order.planDelivery={id:randomUUID(),revision,delivered:null,retryable:true,by:viewer.id};
  return structuredClone(order.planDelivery);
}
export function linkOrder(order,receipt) {
  required(order.id && order.no && receipt?.accepted===true && receipt.orderNo===order.no && clean(receipt.targetId),'缺少本单接收回执');
  required(!order.labOrderId || order.labOrderId===receipt.targetId,'已有其他关联编号');
  order.labOrderId=receipt.targetId;
}
export function deliveryResult(order,receipt) {
  const state=order.planDelivery;
  required(state && receipt?.id===state.id && receipt.revision===state.revision,'已过期的送达回执');
  if (state.delivered===true) return state;
  const matched=order.labOrderId && receipt.targetId===order.labOrderId && receipt.orderNo===order.no;
  const delivered=matched && typeof receipt.accepted==='boolean' ? receipt.accepted : null;
  Object.assign(state,{delivered,retryable:delivered!==true,checkedAt:new Date().toISOString()});
  return state;
}
