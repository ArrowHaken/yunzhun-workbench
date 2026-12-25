// Sample identity changes are an order-scoped transaction, never an autosaved form field.
import {randomUUID} from 'node:crypto';

const methods=new Set(['流式分选','磁珠分选']);
const describe=({id,name,sourceId})=>({id,name,...(sourceId?{sourceId}:{})});
const fail=error=>({error});
const locked=s=>s.voided || s.st?.dissoc?.review || ['待审核','已提交'].includes(s.st?.dissoc?.state) || s.st?.load?.state;

export function editSamples(state,body,actor,reports=[]){
  const {stage,orderId,rows}=body;
  if(body.rev!==state.rev)return fail('version_conflict');
  const order=state.ORDERS.find(o=>o.id===orderId);
  if(!order || order.arch?.at || order.voided || order.cancelled || order.deletedAt || !actor?.id)return fail('此订单不可编辑');
  const sorting=stage==='dissoc',reset=stage==='reset_sort';
  const current=state.SAMPLES.filter(s=>s.oid===orderId),ids=new Set(current.map(s=>s.id));
  const saved=state.sampleLists?.[orderId],batch=state.ORD[orderId];
  const method=batch.dissoc?.sort ?? batch.order?.sort;
  if(!current.length || current.some(locked) || state.LOADPLAN.some(p=>p.orderId===orderId && p.samples?.length) ||
      reports.some(o=>o.id===orderId && o.reportSentAt) || state.LIBRARIES.some(l=>ids.has(l.sid) && Object.values(l.st || {}).some(v=>v?.state)))
    return fail('已进入审核或后续环节，不能更改样本清单');
  if(sorting && !methods.has(method))return fail('请先选择流式分选或磁珠分选');
  if(reset && !saved?.received)return fail('没有已保存的分选清单');
  if(!reset && !sorting && (stage!=='recv' || saved?.received))return fail('请先撤销分选清单');
  const requested=reset?saved.received:rows;
  if(!Array.isArray(requested) || !requested.length || requested.length>200)return fail('样本数量须在 1 至 200 之间');
  const sources=new Map((saved?.received || current).map(s=>[s.id,s]));
  const seen=new Set(),names=new Set();
  for(const row of requested){
    const name=typeof row?.name==='string'?row.name.trim():'';
    if(!name || name.length>100 || /[\x00-\x1f]/.test(name))return fail('请填写有效的样本名称（最多 100 字）');
    if(names.has(name))return fail('本单样本名称不能重复');
    names.add(name);
    if(row.id!==undefined){
      if(seen.has(row.id) || !(reset?sources:ids).has(row.id))return fail('样本与本单不符，请重新核对');
      seen.add(row.id);
    }
    const original=current.find(s=>s.id===row.id);
    if(sorting && (original ? row.sourceId!==undefined && row.sourceId!==(original.sourceId || original.id) : !sources.has(row.sourceId)))
      return fail('请为新增样本选择本单的实收样本');
  }
  const next=structuredClone(state),at=new Date().toISOString();
  const list=(next.sampleLists ??= {})[orderId] ??= {ordered:current.map(describe),removed:{},history:[],serial:current.length};
  if(sorting && !list.received)list.received=current.map(describe);
  const samples=new Map(next.SAMPLES.filter(s=>ids.has(s.id)).map(s=>[s.id,s]));
  // Keep removed rows with their own references (including photos), out of active totals and reports.
  for(const [id,sample] of samples){
    if(seen.has(id))continue;
    const libs=next.LIBRARIES.filter(l=>l.sid===id);
    list.removed[id]={sample,data:next.D[id],libraries:libs.map(lib=>({lib,data:next.LD[lib.id]}))};
    for(const l of libs)delete next.LD[l.id];
    delete next.D[id];
  }
  next.SAMPLES=next.SAMPLES.filter(s=>!ids.has(s.id) || seen.has(s.id));
  next.LIBRARIES=next.LIBRARIES.filter(l=>!ids.has(l.sid) || seen.has(l.sid));
  const active=[];
  for(const row of requested){
    let sm=samples.get(row.id);
    if(reset && !sm){
      const old=list.removed[row.id];
      sm=old.sample;
      next.D[sm.id]=old.data;
      for(const {lib,data} of old.libraries){next.LIBRARIES.push(lib);next.LD[lib.id]=data;}
      delete list.removed[sm.id];
    }
    if(!sm){
      const id='entry-'+randomUUID();
      const source=sorting && (samples.get(row.sourceId) || list.removed[row.sourceId]?.sample);
      sm={id,oid:orderId,name:row.name.trim(),type:source?.type || batch.order?.stype || '',species:source?.species || batch.order?.species || '',st:{}};
      if(source?.st?.recv)sm.st.recv=structuredClone(source.st.recv);
      next.D[id]={recv:{sname:sorting?sources.get(row.sourceId).name:sm.name}};
    }
    sm.name=row.name.trim();
    if(sorting)sm.sourceId=sm.sourceId || row.sourceId || sm.id;
    else {
      delete sm.sourceId;
      ((next.D[sm.id] ??= {}).recv ??= {}).sname=sm.name;
    }
    active.push(sm);
  }
  // Preserve positions of unrelated orders and the requested order of the remaining rows.
  const pending=active.slice();
  next.SAMPLES=next.SAMPLES.map(s=>s.oid===orderId?pending.shift():s).concat(pending);
  if(reset){delete list.received;delete list.method;}
  if(sorting){list.method=method;(next.ORD[orderId].dissoc ??= {}).sort=method;}
  list.history.push({at,by:actor.name,actorId:actor.id,stage,...(sorting?{method}:{}),rows:active.map(describe)});
  next.rev++;next.updatedAt=at;next.editor=actor.name;next.OID=orderId;
  return {state:next};
}
