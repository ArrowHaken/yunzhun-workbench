import {isDeepStrictEqual} from 'node:util';

const sampleStages=['recv','dissoc','load'];
const libraryStages=['amplification','library_prep','seq','add'];
const finished=s=>s?.state==='已提交' || s?.state==='待审核';

// Keep submitted values outside the editable lab payload. A copied row inherits
// earlier stages but must not create another receipt or review in the journal.
export function captureSubmissions(log,before,after,fromSheet=false){
  if(before===after || before.rev===after.rev)return log;
  const orders=new Map(after.ORDERS.map(o=>[o.id,o])),samples=new Map(after.SAMPLES.map(s=>[s.id,s]));
  const entries=[];
  const seen=new Set(before.ORDERS.map(o=>o.id));
  for(const order of orders.values())if(order.sourceOrderId && !seen.has(order.id)){
    const names=after.SAMPLES.filter(s=>s.oid===order.id && !s.sourceSampleId).map(s=>s.name);
    entries.push({orderId:order.id,orderNo:order.no,stage:'order',revision:after.rev,at:after.updatedAt,
      action:'客户已确认',values:{...structuredClone(after.ORD[order.id].order),sampleNames:names.join('、')}});
  }
  const plans=new Map((before.LOADPLAN || []).map(p=>[p.orderId,p.notice?.id]));
  for(const plan of after.LOADPLAN || []){
    const order=orders.get(plan.orderId);
    if(!order || !plan.notice?.id || plan.notice.id===plans.get(plan.orderId))continue;
    entries.push({orderId:order.id,orderNo:order.no,stage:'plan',revision:after.rev,at:plan.at,by:plan.by,
      action:plans.has(plan.orderId)?'已更正':'已发送',values:{planned:plan.samples.map(s=>s.name+'：'+s.execCount+' 次').join('；')}});
  }
  function collect(rows,prior,library){
    const old=new Map(prior.map(r=>[r.id,r]));
    for(const row of rows){
      const sample=library?samples.get(row.sid):row,order=orders.get(sample?.oid),prev=old.get(row.id);
      if(!order || !prev || sample.loadExcluded || sample.voided || row.voided)continue;
      const table=library?'LD':'D';
      for(const stage of (fromSheet?['lib','seq','add']:library?libraryStages:sampleStages)){
        if(sample.sourceSampleId && !library && stage!=='load')continue;
        const key=['amplification','library_prep'].includes(stage)?'lib':stage;
        const status=row.st?.[stage],was=prev.st?.[stage];
        const values=after[table]?.[row.id]?.[key] || {};
        if(fromSheet){
          if(isDeepStrictEqual(values,before[table]?.[row.id]?.[key] || {}))continue;
        }else{
          if(!finished(status))continue;
          // Correcting a submitted result need not change its timestamp or submitter.
          const resultChanged=stage==='load' && values.qc2!==before.D?.[row.id]?.load?.qc2;
          if(!resultChanged && isDeepStrictEqual(status,was))continue;
        }
        const data={...after.ORD?.[order.id]?.[key],...values};
        const reviewed=stage==='dissoc' && status?.review?.state==='passed';
        entries.push({orderId:order.id,orderNo:order.no,stage,revision:after.rev,at:after.updatedAt,
          by:fromSheet?'云表':(reviewed?status.review.by:status.by) || '',
          action:fromSheet?'同步':reviewed?(status.review.auto?'免审':'审核通过'):status.state,
          name:library || stage==='load'?sample.runName || sample.name:sample.name,
          ref:library?row.no:'',values:structuredClone(data),...(reviewed?{grade:status.review.grade}:{})});
      }
    }
  }
  if(!fromSheet)collect(after.SAMPLES,before.SAMPLES,false);
  collect(after.LIBRARIES,before.LIBRARIES,true);
  return entries.length?log.concat(entries):log;
}
