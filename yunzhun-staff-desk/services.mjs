import {randomUUID} from 'node:crypto';
import {fen,businessDate} from './settlement.mjs';

const check=(ok,message)=>{if(!ok)throw Error(message);};
const labels={extra:'加测',analysis:'分析服务',makeup:'免费补测'};
const text=v=>typeof v==='string'?v.trim():'';

export function serviceCategory(service){
  if(/分析|生信/.test(service))return '分析';
  if(/测序|加测/.test(service))return '测序';
  return '实验';
}

function milli(value){
  check(/^\d{1,7}(?:\.\d{1,3})?$/.test(String(value)) && Number(value)>0,'请核对服务数量');
  return Math.round(Number(value)*1000);
}
function serviceItem({serviceType,category,unitPrice,quantity,unit}){
  const price=fen(unitPrice),count=milli(quantity),raw=price*count;
  check(['实验','测序','分析'].includes(category) && text(serviceType) && serviceType.length<=80,'请核对服务类型');
  check(Number.isSafeInteger(raw) && Math.round(raw/1000)>0,'请核对单价和金额');
  if(category!=='测序')check(count%1000===0,'按份收费的数量应为整数');
  return {category,serviceType:text(serviceType),unitPrice:price/100,quantity:count/1000,total:Math.round(raw/1000)/100,
    ...(['G','M'].includes(unit)?{unit}:{})};
}

export function setServiceItems(order,body,context,viewer){
  check(!order.parentOrderId && !order.quotePending && context?.confirmed && !context.invalid &&
    order.no===body.orderNo && !order.sign?.token && !order.sign?.version && !order.sign?.draft && !order.signedAt,'请核对签署状态');
  check(Array.isArray(body.items) && body.items.length && body.items.length<=30,'请填写服务明细');
  const items=body.items.map(serviceItem),judge=context.loadJudge;
  if(judge){
    check(judge.done && judge.qty>0,'请等上机结果全部确认');
    const experiment=items.filter(i=>i.category==='实验');
    check((experiment.length?experiment.reduce((n,i)=>n+i.quantity,0):items[0].quantity)===judge.qty,'计费份数与合格数量不一致');
  }
  fen(items.reduce((n,i)=>n+fen(i.total),0)/100);
  (order.serviceItemHistory??=[]).push({items,at:new Date().toISOString(),by:viewer.id});
  order.serviceItems=items;
  return {items};
}

export function deleteReason(store,order,viewer,context){
  if(!order || order.labPreview)return '实验记录不能从销售端删除';
  if(viewer?.role!=='sales' || !viewer.id || viewer.id!==order.salesId || !viewer.customerIds?.includes(order.customerId))return '仅归属销售可删除';
  if(order.signed || order.signedAt || order.signLink || order.signCode || order.signedVersions?.length ||
    Object.values(order.sign || {}).some(Boolean))return '已发起签认或已签署，不能删除';
  if(!order.parentOrderId || !['extra','analysis'].includes(order.serviceKind))return '主单已有客户确认或业务记录，不能删除';
  if(order.lifecycle!=='sign' || order.cancelled || order.deletedAt || order.voided || order.archivedAt || order.archive?.at)return '单据状态不允许删除';
  const parent=store.orders.find(o=>o.id===order.parentOrderId && o.no===order.parentOrderNo);
  const records=parent?.additions?.filter(r=>r.orderId===order.id);
  if(!context?.confirmed || context.invalid || records?.length!==1 || records[0].orderNo!==order.no ||
    parent.salesId!==viewer.id || parent.customerId!==order.customerId || parent.archive?.at || parent.archivedAt ||
    records[0].by!==viewer.id || records[0].kind!==order.serviceKind)return '请核对原单和追加人';
  if(context.hasLabOrder || order.labOrderId || order.reportSentAt || order.reportCode || order.qc?.ready ||
    order.progress?.some(Boolean) || order.additions?.length || store.orders.some(o=>o.parentOrderId===order.id) ||
    store.intakes?.some(i=>i.orderId===order.id))return '已有业务记录，不能删除';
  const linked=r=>r?.orderId===order.id || r?.orderNo===order.no || r?.projectId===order.id || r?.rowKey===order.id;
  if(order.contractId || ['projects','billingAssignments','confirmationTotals'].some(key=>store[key]?.[order.id]!=null) ||
    ['contracts','invoiceDocs','invoices','payments','advances','advanceDeductions','commissionReviews'].some(key=>store[key]?.some(linked)) ||
    store.financeJournal?.some(j=>linked(j.command) || j.reviewLines?.some(linked)))return '已有合同、票款或提成记录，不能删除';
  return '';
}

// Called inside the store transaction after checking ownership, number and deleteReason.
export function removeAddition(store,order,viewer){
  const parent=store.orders.find(o=>o.id===order.parentOrderId);
  const [record]=parent.additions.splice(parent.additions.findIndex(r=>r.orderId===order.id),1);
  store.orders.splice(store.orders.indexOf(order),1);
  (store.removedAdditions??=[]).push({order,record,deletedAt:new Date().toISOString(),deletedBy:viewer.id});
  return {orderId:order.id,orderNo:order.no};
}

// Never derive a billable service from an outsourced return or an internal retry.
export function addService(store,order,body,context,viewer){
  const {kind,requestId,sampleIds}=body,available=context?.serviceSamples || [];
  const allowed=viewer.role==='staff'?viewer.canWriteFinance===true && kind==='extra':
    viewer.role==='sales' && viewer.id===order.salesId && viewer.customerIds?.includes(order.customerId);
  check(allowed && context?.confirmed && !context.invalid && !order.parentOrderId && !order.cancelled && !order.voided && !order.deletedAt && !order.archive?.at &&
    !order.archivedAt && order.no===body.orderNo && !order.sign?.revokedAt,'请核对原单');
  check(Object.hasOwn(labels,kind) && typeof requestId==='string' && /^[\w-]{8,100}$/.test(requestId),'请重新提交服务项目');
  check(Array.isArray(sampleIds) && sampleIds.length && sampleIds.length<=available.length && new Set(sampleIds).size===sampleIds.length,'请选择要追加的样本');
  const selection=sampleIds.map(id=>available.find(row=>row.id===id));
  check(selection.every(Boolean),'编号已改变，请重新选择');
  const analysis=kind==='analysis',free=kind==='makeup';
  const chosen=analysis?[...new Map(selection.map(s=>[s.sourceId,s])).values()]:selection;
  const names=chosen.map(s=>analysis?s.sourceName:s.name),remark=text(body.remark);
  check(remark.length<=500,'备注不得超过 500 字');
  const unit=analysis?'份':body.unit || 'G';
  check(analysis || ['G','M'].includes(unit),'请核对加测单位');
  const quantity=analysis?chosen.length:milli(body.quantity)/1000;
  const amounts=[];
  if(!analysis && chosen.length>1)check(body.amounts,'请核对各编号的数量');
  if(!analysis && body.amounts!=null){
    check(Array.isArray(body.amounts) && body.amounts.length===chosen.length,'请核对各编号的数量');
    for(const s of chosen){
      const entry=body.amounts.find(a=>a?.id===s.id);
      amounts.push({id:s.id,ref:s.ref,quantity:milli(entry?.quantity)/1000});
    }
    check(amounts.reduce((n,a)=>n+milli(a.quantity),0)===milli(quantity),'明细与合计不一致');
  }
  const item=free?null:serviceItem({serviceType:labels[kind],category:analysis?'分析':'测序',quantity,unit,unitPrice:body.unitPrice});
  const details={kind,sampleIds:chosen.map(s=>s.id),names,refs:chosen.map(s=>s.ref),quantity,unit,amounts,unitPrice:item?.unitPrice || 0,remark};
  check(!store.removedAdditions?.some(r=>r.order.parentOrderId===order.id && r.record.requestId===requestId),'该追加单已删除');
  const prior=order.additions?.find(a=>a.requestId===requestId);
  if(prior){
    check(Object.keys(details).every(k=>JSON.stringify(details[k])===JSON.stringify(prior[k])),'本次登记已有变动，请刷新');
    return free?{recorded:true}:{orderId:prior.orderId,orderNo:prior.orderNo};
  }
  const at=new Date().toISOString(),record={...details,requestId,by:viewer.id,at};
  if(!free){
    const prefix=order.no+(analysis?'-FX':'-JC');
    let i=1;
    while(store.orders.some(o=>o.no===prefix+i) || store.removedAdditions?.some(r=>r.order.no===prefix+i))i++;
    const no=prefix+i,id=randomUUID(),d=order.data || {};
    // An analysis line can be signed after the parent is frozen. It has its own
    // signature identity, but always refers to the original order and samples.
    store.orders.push({id,no,at:businessDate(at),parentOrderId:order.id,parentOrderNo:order.no,serviceKind:kind,
      customerId:order.customerId,customerName:order.customerName || d.custname,companyId:order.companyId,
      companyName:order.companyName || d.custorg,salesId:order.salesId,serviceType:item.serviceType,serviceItems:[item],
      unitPrice:item.unitPrice,quantity,requiresLoad:false,pureAnalysis:analysis,signed:false,actualStartedAt:order.actualStartedAt,
      lifecycle:'sign',lifecycleLabel:'待发起签认',lifecycleGroup:'staff',samples:names.map((name,j)=>({name,ref:chosen[j].ref})),
      sampleCount:names.length,data:{custname:d.custname,custorg:d.custorg,salesname:d.salesname,kit:item.serviceType,
        phone:context.intake?.phone || d.phone,agent:context.intake?.agent,senddate:d.senddate}});
    Object.assign(record,{orderId:id,orderNo:no});
  }
  (order.additions??=[]).push(record);
  return free?{recorded:true}:{orderId:record.orderId,orderNo:record.orderNo};
}
