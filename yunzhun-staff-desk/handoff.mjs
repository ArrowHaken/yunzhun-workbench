import {businessDate,commission} from './settlement.mjs';

export function labStartOf(order) {
  return businessDate(order.actualStartedAt || order.data?.actualStartedAt);
}

// Legacy views display an estimate only. The reviewed ledger owns posted amounts.
export function estimateRate(order,payDate) {
  const date=businessDate(payDate);
  if (!date) return {rate:null,label:'缺到账日期'};
  if (!order || order.labDateReview) return {rate:null,label:'项目或开工日期待核'};
  const snapshot=order.sign?.snapshot;
  const serviceType=snapshot?.serviceType || order.serviceType || order.data?.serviceType ||
    (order.data?.serviceOnly==='analysis'?'分析服务':'');
  const result=commission({actualStartedAt:labStartOf(order),serviceType,
    pureAnalysis:snapshot?.pureAnalysis ?? order.pureAnalysis,mixed:snapshot?.mixed ?? order.mixed},10000,date);
  return {rate:result.rate,label:result.reason || (result.rate===5?'分析服务':`按实际开工日计 ${result.rate}%`)};
}

// The sales revision identifies the notice. The workspace revision is a separate lock.
export function matchNotice(order, notice) {
  const pending=order.planDelivery;
  const target=order.labOrderId || order.sign?.labOrderId;
  return !!(pending?.id && target && pending.id===notice?.id && Number.isSafeInteger(pending.revision) &&
    pending.revision===notice.revision && target===notice.targetId && order.no===notice.orderNo);
}

export function receiveNotice(order, notice) {
  if (!matchNotice(order,notice) || !notice.at) return false;
  const status=order.planDelivery;
  const read=notice.read?.id===notice.id && notice.read.revision===notice.revision && notice.read.userId && notice.read.at;
  if (status.delivered && (!read || status.readAt===read)) return false;
  Object.assign(status,{delivered:true,retryable:false,deliveredAt:notice.at});
  if (read) Object.assign(status,{readAt:read,readBy:notice.read.by});
  return true;
}

function uniqueIndex(rows,key) {
  const map=new Map();
  for (const row of rows) if (row[key]) map.set(row[key],map.has(row[key])?null:row);
  return map;
}

// Only the original 2026 fixtures retained the short business ID after the
// lab number was expanded. This exception is for receipt dates, not notices.
function boundLegacyReceipt(order,remote){
  const match=/^PO-(\d\d)(\d\d)-\d{2}$/.exec(order.no);
  return !!match && !!businessDate(`2026-${match[1]}-${match[2]}`) &&
    order.id===order.no && order.labOrderId==='lab-'+order.id && remote.id===order.labOrderId &&
    remote.legacyNo===order.no && remote.no==='PO-2026'+order.no.slice(3);
}

// Never infer a cancellation from a missing row, or overwrite a separate staff archive.
export function syncOrderRecords(store,state) {
  const rows=state.ORDERS || [],byNo=uniqueIndex(rows,'no'),byId=uniqueIndex(rows,'id');
  const local=uniqueIndex(store.orders,'no'),legacy=uniqueIndex(rows,'legacyNo');
  const localIds=uniqueIndex(store.orders,'id'),bindings=uniqueIndex(store.orders,'labOrderId');
  let changed=false;
  for (const order of store.orders) {
    const bound=order.labOrderId || order.sign?.labOrderId;
    if (!order.no || order.voided || order.cancelled || order.deletedAt ||
        (order.sign?.labOrderId && order.sign.labOrderId!==bound)) continue;
    const remote=bound ? byId.get(bound) : local.get(order.no)===order && byNo.get(order.no);
    if (!remote?.id || byId.get(remote.id)!==remote || remote.deletedAt || remote.voided || remote.cancelled) continue;
    const sameNumber=remote.no===order.no;
    if (remote.legacyNo && bindings.has(remote.id) && bindings.get(remote.id)!==order) continue;
    if (!sameNumber && (!boundLegacyReceipt(order,remote) || local.get(order.no)!==order || local.has(remote.no) ||
        localIds.get(order.id)!==order || byNo.has(order.no) || byNo.get(remote.no)!==remote || legacy.get(order.no)!==remote)) continue;
    if (remote.sourceOrderId && (remote.sourceOrderId!==order.id || remote.customerId!==order.customerId || remote.salesId!==order.salesId)) continue;
    const event=remote.recordHistory?.at(-1);
    if (!event?.userId || !Number.isSafeInteger(event.revision) || event.revision<1) continue;
    if (order.labRecord && (order.labRecord.id!==remote.id || order.labRecord.revision>=event.revision)) continue;
    const evidence=remote.startEvidence,day=labStartOf(remote);
    const receipt=day && evidence?.source==='receipt' && evidence.stage==='recv' && evidence.sampleId &&
      evidence.day===day && evidence.userId && evidence.at && event.actualStartedAt===day &&
      remote.recordHistory.some(e=>e.action==='start' && e.actualStartedAt===day && e.userId===evidence.userId &&
        e.startEvidence?.source==='receipt' && e.startEvidence.sampleId===evidence.sampleId && e.startEvidence.day===day);
    if ((!sameNumber || event.action==='start') && !receipt) continue;
    const archive=remote.arch;
    if (sameNumber && archive?.at && archive.userId && event.archive?.at===archive.at &&
        (!order.archive || order.archive.sourceId===remote.id)) {
      const {at,by,reason,delivered}=archive;
      order.archive={at,by,reason,delivered,sourceId:remote.id};
    } else if (sameNumber && !archive && order.archive?.sourceId===remote.id &&
               remote.recordHistory.some(e=>e.action==='undo' && e.previous?.at===order.archive.at)) {
      delete order.archive;
    }
    if (receipt && !order.labDateReview) {
      const existing=labStartOf(order);
      const protectedDate=(store.commissionReviews || []).some(r=>r.orderId===order.id &&
        (r.status==='confirmed' || store.commissionLocks?.[r.month]));
      if ((existing && existing!==day) || (!existing && (protectedDate || order.startEvidence || order.actualStartedAt || order.data?.actualStartedAt))) {
        order.labDateReview={day,reason:'开工日与原记录或已核提成冲突'};
        store.financeRevision=(store.financeRevision || 0)+1;
      } else if (!existing) {
        order.actualStartedAt=day;
        order.startEvidence={...evidence,sourceId:remote.id};
        store.financeRevision=(store.financeRevision || 0)+1;
      }
    }
    order.labRecord={id:remote.id,revision:event.revision};
    changed=true;
  }
  for (const {notice} of state.LOADPLAN || []) {
    if (!notice?.orderNo) continue;
    const order=local.get(notice.orderNo);
    if (order && byId.get(notice.targetId)?.no===order.no && receiveNotice(order,notice)) changed=true;
  }
  return changed;
}
