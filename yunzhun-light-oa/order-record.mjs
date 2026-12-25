import {isDeepStrictEqual} from 'node:util';

// Administrative records use a narrow write instead of resubmitting the whole workspace.
const text = value => typeof value === 'string' ? value.trim() : '';
export function validDay(day, now = new Date()) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0,10) === day &&
    day <= new Date(now.getTime()+8*3600000).toISOString().slice(0,10);
}

const inactive=row=>row?.voided || row?.cancelled || row?.deletedAt;
const submitted=sample=>sample?.st?.recv?.state==='已提交';

// The form stores Beijing wall time. Only timestamps with an explicit offset
// need conversion; never let the host's local time zone decide the day.
function receiptDay(value,now){
  const match=/^(\d{4}-\d\d-\d\d)(?:[ T]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?$/.exec(value);
  if(!match)return '';
  let day=match[1];
  if(match[4]){
    const ms=Date.parse(value.replace(' ','T'));
    if(!Number.isFinite(ms) || new Date(day).toISOString().slice(0,10)!==day)return '';
    day=new Date(ms+28800000).toISOString().slice(0,10);
  }
  return validDay(day,now)?day:'';
}

function receiptOf(sample,data,batch,now){
  const status=sample.st?.recv;
  if(!sample.id || !sample.oid || !submitted(sample) || status.splitInherited || sample.splitFrom?.sid ||
    (sample.sourceId && sample.sourceId!==sample.id) || [sample,data,status,data?.recv,batch].some(inactive))return null;
  // indate mirrors arrive. Older receipts may have only the submission stamp.
  for(const [row,field] of [[data?.recv,'indate'],[data?.recv,'arrive'],[batch,'indate'],[batch,'arrive'],[status,'at']]){
    if(row?.[field]!=null && typeof row[field]!=='string')return null;
    const value=text(row?.[field]);
    if(!value)continue;
    const day=receiptDay(value,now);
    return day?{day,stage:'recv',field,sampleId:sample.id}:null;
  }
  return null;
}

// Read-only comparison for historical snapshots, including original receipts
// retained in the pre-sort list. A removed, unrelated sample is not a receipt.
export function firstSubmittedReceipt(state,orderId,now=new Date()){
  const order=state.ORDERS?.find(o=>o.id===orderId);
  if(!order || inactive(order))return null;
  const list=state.sampleLists?.[orderId],batch=state.ORD?.[orderId]?.recv;
  let first=null;
  function consider(sample,data){
    if(sample?.oid!==orderId)return;
    const receipt=receiptOf(sample,data,batch,now);
    if(receipt && (!first || receipt.day<first.day))first=receipt;
  }
  for(const sample of state.SAMPLES || [])consider(sample,state.D?.[sample.id]);
  for(const {id} of list?.received || []){
    const row=list.removed?.[id];
    if(row?.sample?.id===id)consider(row.sample,row.data);
  }
  return first;
}

// Keep the existing save hook and audit event used by both hosts. A draft or
// replay must never backfill an old order or amend an already frozen date.
export function recordOperationStarts(previous,next,viewer,now=new Date()) {
  if(!viewer?.ok || !viewer.id || !Number.isSafeInteger(next.rev) || next.rev!==(previous.rev || 0)+1)return next;
  const priorSamples=new Map((previous.SAMPLES || []).map(s=>[s.id,s]));
  const earliest=new Map();
  for(const sample of next.SAMPLES || []){
    const prior=priorSamples.get(sample.id);
    if(submitted(prior) || (prior && prior.oid!==sample.oid))continue;
    const receipt=receiptOf(sample,next.D?.[sample.id],next.ORD?.[sample.oid]?.recv,now);
    if(!receipt)continue;
    const best=earliest.get(sample.oid);
    if(!best || receipt.day<best.day)earliest.set(sample.oid,receipt);
  }
  if(!earliest.size)return next;
  const stamp={at:now.toISOString(),by:text(viewer.name) || String(viewer.id),userId:String(viewer.id)};
  let changed=false;
  const ORDERS=next.ORDERS.map(order=>{
    if(!earliest.has(order.id) || !order.no || inactive(order) || order.arch?.at)return order;
    if(order.actualStartedAt || order.data?.actualStartedAt || order.startEvidence || order.recordHistory?.some(e=>e.action==='start'))return order;
    // An older snapshot may already contain receipts but no frozen date.
    const source=firstSubmittedReceipt(previous,order.id,now) || earliest.get(order.id);
    changed=true;
    const startEvidence={...stamp,source:'receipt',...source};
    const event={...stamp,action:'start',revision:next.rev,actualStartedAt:source.day,startEvidence,
      previousDay:order.actualStartedAt || ''};
    return {...order,actualStartedAt:source.day,startEvidence,recordHistory:[...(order.recordHistory || []),event]};
  });
  return changed?{...next,ORDERS}:next;
}

export function changeRecord(state, input, viewer, now = new Date()) {
  const error=(status,message)=>({status,body:{ok:false,error:message}});
  if (!viewer?.ok || !viewer.id) return error(403,'请重新登录后再提交');
  if (!text(input?.id) || !text(input.no) || !Number.isSafeInteger(input.revision)) return error(400,'请核对订单和版本');
  const matches=(state.ORDERS || []).filter(o=>o.id===input.id);
  const order=matches[0];
  if (matches.length!==1 || order.no!==input.no || order.voided || order.cancelled || order.deletedAt ||
      input.revision!==(state.rev || 0)) return error(409,'记录已更新，请先核对最新版本');
  const at=now.toISOString(), by=text(viewer.name) || String(viewer.id);
  const stamp={at,by,userId:String(viewer.id)};
  const next={...order};
  const revision=(state.rev || 0)+1;
  if (input.action==='read') {
    const plans=(state.LOADPLAN || []).filter(p=>p.orderId===order.id);
    const notice=plans[0]?.notice;
    if (plans.length!==1 || !notice?.id || notice.read || notice.id!==input.noticeId ||
        notice.orderNo!==order.no || notice.targetId!==order.id || notice.revision!==input.noticeRevision ||
        !Number.isSafeInteger(notice.revision)) return error(409,'通知版本已变化，请重新核对');
    const read={...stamp,id:notice.id,revision:notice.revision};
    const LOADPLAN=state.LOADPLAN.map(p=>p!==plans[0]?p:{...p,notice:{...notice,read}});
    return {status:200,state:{...state,LOADPLAN,rev:revision,editor:by,updatedAt:at},
      body:{ok:true,id:order.id,no:order.no,revision,action:'read',read}};
  }
  switch (input.action) {
    case 'archive': {
      if (order.arch?.at) return error(409,'订单已归档');
      const reason=text(input.reason),delivered=text(input.delivered);
      if (!reason || reason.length>200 || delivered.length>60) return error(400,'请填写归档原因，核对交付说明长度');
      next.arch={...stamp,reason,delivered,stageAtArch:text(input.stageAtArch).slice(0,40)};
      break;
    }
    case 'undo':
      if (!order.arch?.at) return error(409,'归档状态已变化');
      delete next.arch;
      break;
    default: return error(400,'不支持的订单操作');
  }
  const audit={...stamp,action:input.action,revision,previous:order.arch || null,archive:next.arch || null,
    actualStartedAt:next.actualStartedAt || ''};
  next.recordHistory=[...(order.recordHistory || []),audit];
  const updated={...state,ORDERS:state.ORDERS.map(o=>o===order?next:o),rev:revision,editor:by,updatedAt:at};
  return {status:200,state:updated,body:{ok:true,id:order.id,no:order.no,revision,action:input.action,
    archive:next.arch || null,actualStartedAt:next.actualStartedAt || ''}};
}

// The ordinary autosave path must not rewrite an acknowledgement or its audit history.
export function preserveRecords(previous, incoming) {
  const records=new Map((previous.ORDERS || []).map(o=>[o.id,o]));
  if (records.size!==(previous.ORDERS || []).length || !Array.isArray(incoming.ORDERS)) return false;
  const seen=new Set();
  const protectedKeys=['arch','recordHistory','actualStartedAt','startEvidence'];
  const hasRecord=order=>order.data?.actualStartedAt || protectedKeys.some(k=>order[k]);
  for (const row of incoming.ORDERS) {
    if (!row?.id || seen.has(row.id)) return false;
    seen.add(row.id);
    const old=records.get(row.id);
    if(!isDeepStrictEqual(old?.data?.actualStartedAt,row.data?.actualStartedAt))return false;
    if (old && old.no!==row.no && hasRecord(old)) return false;
    for (const k of protectedKeys) {
      if (!isDeepStrictEqual(old?.[k],row[k])) return false;
    }
    records.delete(row.id);
  }
  return ![...records.values()].some(hasRecord);
}
