import {customerKeys} from './lab-scenarios.mjs';
import {firstSubmittedReceipt} from '../yunzhun-light-oa/order-record.mjs';
import {requiresLoad} from '../yunzhun-staff-desk/operations.mjs';
import {judgeRuns,currentSamples} from './run-plan.mjs';

// Only the original December 2026 scenarios used short numbers. Their IDs are
// also attachment and draft keys, and must survive a change of display number.
export function annualOrders(state,store) {
  const old=state.ORDERS.filter(o=>customerKeys.has(o.no) && !o.sourceOrderId);
  if(!old.length)return state;
  const next=structuredClone(state);
  const assigned=new Set([...store.orders,...state.ORDERS].map(o=>o.no));
  const proposed=new Set(old.map(o=>'PO-2026'+o.no.slice(3)));
  for(const row of next.ORDERS){
    if(row.sourceOrderId || !customerKeys.has(row.no))continue;
    const legacyNo=row.no, prefix='PO-2026'+legacyNo.slice(3,8);
    let no=prefix+legacyNo.slice(8);
    if(assigned.has(no)){
      let n=1;
      do { no=prefix+String(n++).padStart(2,'0'); } while(assigned.has(no) || proposed.has(no));
    }
    assigned.add(no);
    Object.assign(row,{legacyNo,no});
    // The sparse original fixtures have no start field. Only the populated
    // scenario snapshot has receipt data; preserve explicit blanks and logs.
    if(state.previewScenarios===1 && !Object.hasOwn(row,'actualStartedAt') && !row.data?.actualStartedAt &&
        !row.startEvidence && !row.recordHistory?.length){
      const receipt=firstSubmittedReceipt(state,row.id);
      if(receipt)row.actualStartedAt=receipt.day;
    }
    for(const plan of next.LOADPLAN || []){
      if(plan.orderId===row.id && plan.notice?.orderNo===legacyNo)plan.notice.orderNo=no;
    }
  }
  return next;
}

const text=value=>typeof value==='string'?value.trim():'';
const readLength=value=>Number.isSafeInteger(value) && value>0?String(value):text(value);
function sequencingInfo(d,item){
  const platform=text(d.platform) || text(item.platform),readlen=readLength(d.readlen) || readLength(item.readlen);
  const noseq=d.noseq===true || d.noseq==='true' || d.seqmode==='不测序' || item.seq===false || item.seq==='false' ||
    (d.noseq==null && item.seq==null && !platform && !readlen);
  const model=text(d.model) || text(item.model);
  return {platform,readlen,noseq,...(model?{model}:{})};
}
function intakeInfo(order,item){
  const d=order.data || {};
  const info={custorg:text(d.custorg || item.company),custname:text(d.custname || item.customer),
    salesname:text(d.salesname || item.sales),agent:text(item.agent),phone:text(item.phone),
    stype:text(d.stype || d.type || item.type),species:text(d.species || item.species),site:text(d.site || item.site),
    visit:!!(d.visit ?? item.visit),collect:text(d.collect || item.collect),ship:text(d.ship || item.ship),
    kittype:text(d.kit || item.kit),lab:text(d.lab || item.lab),remark:text(d.remark || item.remark),
    ...sequencingInfo(d,item),
    sort:text(d.sort || (item.sortHas==='有' && item.sort)) || '无',sortoth:text(d.sortoth || item.sortNote),
    parts:[]};
  const parts=d.parts || item.parts;
  if(Array.isArray(parts))info.parts=parts.map(p=>({name:text(p?.name),amount:String(p?.amount ?? ''),unit:text(p?.unit)}));
  if(info.visit)Object.assign(info,{addr:text(d.addr || item.addr),visitDate:text(d.visitDate || item.visitDate)});
  else info.senddate=text(d.send || d.senddate || item.send || order.at);
  return info;
}

// Derive current evidence without adding fields to business, lab or report snapshots.
export function signatureContext(state,store,order){
  const intake=store.intakes?.find(i=>i.orderId===order.id && i.status==='converted' && i.confirmedAt && !i.discardedAt &&
    i.salesId===order.salesId && i.customerId===order.customerId && (!order.data?.intakeId || order.data.intakeId===i.id));
  const linked=state.ORDERS.filter(row=>row.sourceOrderId===order.id || (order.labOrderId && row.id===order.labOrderId));
  const lab=linked[0];
  const invalid=linked.length>1 || (lab && ((lab.sourceOrderId && lab.sourceOrderId!==order.id) ||
    (order.labOrderId && lab.id!==order.labOrderId) || (lab.no!==order.no && lab.legacyNo!==order.no) ||
    (lab.sourceOrderId && (lab.customerId!==order.customerId || lab.salesId!==order.salesId)) ||
    lab.arch?.at || lab.archivedAt || lab.cancelled || lab.voided || lab.deletedAt));
  const context={confirmed:!!intake,intake,invalid:!!invalid || !!(order.data?.intakeId && !intake)};
  if(order.parentOrderId){
    const parent=store.orders.find(o=>o.id===order.parentOrderId && o.no===order.parentOrderNo &&
      o.customerId===order.customerId && o.salesId===order.salesId && !o.cancelled && !o.voided && !o.deletedAt);
    const valid=parent?.additions?.some(a=>a.orderId===order.id && a.kind===order.serviceKind);
    return {confirmed:!!valid,invalid:!valid,hasLabOrder:!!linked.length,intake:{phone:order.data?.phone,agent:order.data?.agent}};
  }
  if(!context.invalid && lab){
    const samples=new Map(currentSamples(state,lab.id).filter(s=>!s.loadExcluded).map(s=>[s.id,s]));
    const grouped=new Map();
    for(const l of state.LIBRARIES)if(!l.voided && samples.has(l.sid)){
      if(!grouped.has(l.sid))grouped.set(l.sid,[]);
      grouped.get(l.sid).push(l);
    }
    context.serviceSamples=[...samples.values()].flatMap(s=>{
      const original=samples.get(s.sourceSampleId) || s;
      return (grouped.get(s.id) || []).map(l=>({id:l.id,ref:l.no,name:s.runName || s.name,sourceId:original.id,sourceName:original.name}));
    });
    context.plan=state.LOADPLAN?.find(p=>p.orderId===lab.id);
  }
  if(!requiresLoad(order) || (!lab && !intake && !order.labOrderId))return context;
  context.loadJudge=judgeRuns(state,lab);
  return context;
}

function uniqueLinks(rows,key){
  const map=new Map();
  for(const row of rows)if(row[key])map.set(row[key],map.has(row[key])?null:row);
  return map;
}

// Conversion is the durable source of truth. Repeat after a restart or a missed
// write without replacing any existing lab record (including its photo slots).
export function syncLabOrders(state,store,at=new Date().toISOString(),priorOrders=[]){
  let next=annualOrders(state,store);
  const converted=uniqueLinks((store.intakes || []).filter(i=>i.confirmedAt && i.status==='converted' && !i.discardedAt),'orderId');
  const known=uniqueLinks(next.ORDERS,'sourceOrderId');
  const numbers=new Set(next.ORDERS.map(o=>o.no));
  const ids=new Set(next.ORDERS.map(o=>o.id));
  for(const order of store.orders){
    const item=converted.get(order.id);
    if(!item || !order.no || !order.customerId || !order.salesId ||
      item.customerId!==order.customerId || item.salesId!==order.salesId ||
      (order.data?.intakeId && order.data.intakeId!==item.id) || order.cancelled || order.deletedAt || order.voided ||
      order.archive?.at || order.archivedAt)continue;
    if(known.has(order.id)){
      // Older handoffs may lack the registration snapshot. Only fill missing
      // order metadata on an unambiguous link, never the per-library draft.
      const row=known.get(order.id),info=next.ORD?.[row?.id]?.order;
      if(!row || !info || row.no!==order.no || row.customerId!==order.customerId || row.salesId!==order.salesId ||
        (order.labOrderId && order.labOrderId!==row.id) || row.arch || row.archivedAt || row.cancelled || row.voided || row.deletedAt ||
        info.noseq===true || info.noseq==='true' || info.seqmode==='不测序')continue;
      const source=sequencingInfo(order.data || {},item);
      if(source.noseq)continue;
      for(const key of ['platform','model','readlen']){
        if(!source[key] || String(info[key] ?? '').trim())continue;
        if(next===state)next=structuredClone(state);
        next.ORD[row.id].order[key]=source[key];
      }
      if(!info.parts?.length && (order.data?.parts || item.parts)?.length){
        if(next===state)next=structuredClone(state);
        next.ORD[row.id].order.parts=intakeInfo(order,item).parts;
      }
      continue;
    }
    if(order.labOrderId)continue;
    const id='lab-'+order.id;
    // Older previews linked analysis-only orders too. Rebuild only the exact link in a trusted handoff.
    if(!requiresLoad(order) && !priorOrders.some(row=>row.sourceOrderId===order.id && row.id===id &&
      row.no===order.no && row.customerId===order.customerId && row.salesId===order.salesId))continue;
    if(numbers.has(order.no) || ids.has(id))throw Error('实验订单编号冲突：'+order.no);
    const names=(order.samples || []).map(s=>text(typeof s==='string'?s:s?.name || s?.sampleName));
    if(!names.length || names.some(n=>!n))continue;
    if(next===state)next=structuredClone(state);
    const info=intakeInfo(order,item);
    next.ORDERS.push({id,no:order.no,sourceOrderId:order.id,customerId:order.customerId,salesId:order.salesId,actualStartedAt:'',
      ...(order.planRequired?{planRequired:true}:{})});
    next.ORD[id]={order:info,recv:{}};
    for(const [index,name] of names.entries()){
      const sid='entry-'+order.id+'-'+(index+1);
      next.SAMPLES.push({id:sid,oid:id,name,type:info.stype,species:info.species,st:{}});
      next.D[sid]={recv:{sname:name}};
    }
    known.set(order.id,next.ORDERS.at(-1));numbers.add(order.no);ids.add(id);
  }
  if(next!==state){next.rev++;next.updatedAt=at;}
  return next;
}
