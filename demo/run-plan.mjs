import {randomUUID} from 'node:crypto';
import {libraryAllocator} from './lab-rules.mjs';

export const currentSamples=(state,id)=>state.SAMPLES.filter(s=>s.oid===id && !s.voided && !state.D?.[s.id]?.voided);
export const originalSamples=(state,id)=>currentSamples(state,id).filter(s=>!s.sourceSampleId);

// Receipt, review and customer report identities never change when a plan is revised.
// Keep retired references reserved: they may already occur in a saved workbook.
export function planRuns(state,order,items,previous,viewer){
  const all=currentSamples(state,order.id),sources=all.filter(s=>!s.sourceSampleId);
  const total=items.reduce((n,x)=>n+x.execCount,0);
  if(total>1000 || items.length!==sources.length)throw Error('请核对样本和计划数量');
  const copies=new Map(all.filter(s=>s.sourceSampleId).map(s=>[s.sourceSampleId+':'+s.runIndex,s]));
  const names=new Set();
  const next=structuredClone(state),rows=new Map(next.SAMPLES.map(s=>[s.id,s]));
  const allocate=libraryAllocator(next);
  const numbered=new Set(next.LIBRARIES.map(l=>l.sid));
  const scheduled=new Set(),runs=[];
  for(const [i,source] of sources.entries()){
    const count=items[i].execCount;
    if(source.name!==items[i].name)throw Error('样本已变更，请刷新计划');
    for(let n=1;n<=count;n++){
      const name=count===1?source.name:source.name+'-'+n;
      if(names.has(name))throw Error('排期后样本名称重复，请核对：'+name);
      names.add(name);
      let row=n===1?rows.get(source.id):rows.get(copies.get(source.id+':'+n)?.id);
      if(!row){
        const id='entry-'+randomUUID();
        const {recv,dissoc,sort}=state.D[source.id];
        row={id,oid:order.id,name,sourceSampleId:source.id,type:source.type,species:source.species,st:{}};
        for(const k of ['recv','dissoc','sort'])if(source.st?.[k])row.st[k]=structuredClone(source.st[k]);
        next.D[id]=structuredClone({recv:recv || {},dissoc,sort});
        rows.set(id,row);
      }
      // Only an actual scheduled execution gets a number, including the first one.
      if(!numbered.has(row.id))allocate(state.ORD[order.id]?.order,row.id,'ref-'+randomUUID());
      Object.assign(row,{runName:name,runIndex:n,executionCount:1});
      delete row.loadExcluded;
      scheduled.add(row.id);runs.push(row);
    }
  }
  for(const s of all){
    const row=rows.get(s.id);
    if(!scheduled.has(s.id)){
      row.loadExcluded=true;delete row.runName;delete row.runIndex;
      if(s.sourceSampleId)row.runIndex=s.runIndex;
    }
    if(previous && (s.runName!==row.runName || !!s.loadExcluded!==!!row.loadExcluded)){
      const load=state.D[s.id]?.load;
      const started=s.st?.load?.state==='已提交' || load?.qc2 || load?.oilimg || load?.oilimg__t || load?.gem__t ||
        state.LIBRARIES.some(l=>l.sid===s.id && Object.values(l.st || {}).some(t=>t.state==='已提交'));
      if(started)throw Error((s.runName || s.name)+' 已有执行记录，请先核对原记录');
    }
  }
  const grouped=sources.flatMap(s=>[rows.get(s.id),...runs.filter(r=>r.sourceSampleId===s.id)]);
  grouped.push(...all.filter(s=>s.sourceSampleId && !scheduled.has(s.id)).map(s=>rows.get(s.id)));
  const keys=new Set(all.map(s=>s.id));
  next.SAMPLES=next.SAMPLES.flatMap(s=>s.id===sources[0].id?grouped:keys.has(s.id)?[]:[s]);
  const at=new Date().toISOString();
  const notice={targetId:order.id,orderNo:order.no,id:randomUUID(),revision:(previous?.notice?.revision || 0)+1,at};
  const plan={orderId:order.id,by:viewer.name,at,notice,samples:items.map(({name,execCount})=>({name,execCount}))};
  if(previous)plan.history=[...(previous.history || []),{by:previous.by,at:previous.at,notice:previous.notice,samples:previous.samples}];
  next.LOADPLAN=[...next.LOADPLAN.filter(p=>p.orderId!==order.id),plan];
  next.rev++;next.updatedAt=at;
  return {next,notice};
}

export function judgeRuns(state,order){
  if(order?.planRequired && !state.LOADPLAN?.some(p=>p.orderId===order.id))
    return {total:0,judged:0,qty:0,missing:[],passed:[],failed:[],done:false};
  const rows=order?currentSamples(state,order.id).filter(s=>!s.loadExcluded):[];
  const missing=[],passed=[],failed=[];
  for(const row of rows){
    const load=state.D[row.id]?.load,name=row.runName || row.name;
    if(row.st?.load?.state!=='已提交')missing.push(name);
    else if(!row.runName && load?.onmachine==='否')failed.push(name);
    else if(load?.qc2==='合格')passed.push(name);
    else if(load?.qc2==='不合格')failed.push(name);
    else missing.push(name);
  }
  const total=rows.length,judged=total-missing.length;
  return {total,judged,qty:passed.length,missing,passed,failed,done:total>0 && !missing.length};
}
