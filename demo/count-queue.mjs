import {createHash,randomUUID} from 'node:crypto';
import {createCountReader} from './count-reader.mjs';

const fields=['fconc','fviab'];
const blank=v=>!String(v??'').trim();
const record=(lab,id)=>lab.D?.[id]?.dissoc;
function countReadable(lab,sample){
  if(!sample || sample.voided || sample.deletedAt || lab.D?.[sample.id]?.voided)return false;
  const order=lab.ORDERS.find(o=>o.id===sample.oid);
  return !!order && !order.arch?.at && !order.archivedAt && !order.voided && !order.cancelled && !order.deletedAt;
}
export function countEditable(lab,sample){
  const stage=sample?.st?.dissoc;
  return countReadable(lab,sample) && !['待审核','已提交','已通过'].includes(stage?.state) && stage?.review?.state!=='passed';
}

// Other samples may finish OCR while this photo is being checked.
export function countVersion(lab,sample){
  if(!countReadable(lab,sample))return;
  const row=record(lab,sample.id);
  if(!row?.countimg__t || row.countRead?.status==='pending')return;
  return createHash('sha256').update(JSON.stringify([sample.oid,sample.id,row.countimg__t,
    sample.st?.dissoc,row.fconc,row.fviab,row.countRead])).digest('base64url');
}

function checkedValues(input){
  if(!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(k=>!fields.includes(k)) ||
    fields.some(k=>typeof input[k]!=='string' || input[k].length>48))return {error:'请检查图片读数'};
  const count=input.fconc.trim().replace(/([×xX*])\s*10([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/gu,(_,x,n)=>'e'+n.normalize('NFKC'))
    .normalize('NFKC').replace(/\s*[×xX*]\s*10\s*\^\s*/,'e').replace(/\s+e/i,'e');
  const rate=input.fviab.trim().normalize('NFKC').replace(/\s*%$/,'');
  if(count){
    const match=/^(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,2}))?$/i.exec(count);
    // Reject fractional tails even when Number() would round them to an integer.
    const [,whole,fraction='',power='0']=match || [];
    if(!match || !Number.isSafeInteger(Number(count)) || /[1-9]/.test((whole+fraction).slice(Math.max(0,whole.length+Number(power)))))
      return {error:'浓度需为非负整数，可用科学计数法',field:'fconc'};
  }
  if(input.fviab.trim() && (!/^\d{1,3}(?:\.\d{1,3})?$/.test(rate) || Number(rate)>100))
    return {error:'活率需在 0% 至 100% 之间，最多三位小数',field:'fviab'};
  if(!count && !rate)return {error:'请至少填写一项读数',field:'fconc'};
  return {values:{fconc:count && String(Number(count)),fviab:rate && String(Number(rate))}};
}

function appliedToDraft(meta,row,key){
  return meta?.checked?.applied?.includes(key) && row[key]===meta.checked.values?.[key];
}

function reading(values){
  return {status:!values?'failed':fields.every(key=>!blank(values[key]))?'ready':'review',values:values || {}};
}

// The client can relinquish ownership of an automatic value, never claim one.
// This transition runs inside the same write as the new picture or draft.
function prepare(previous,next,image,retry){
  const digests=new Map(),uses=new Map();
  const priorSamples=new Map(previous.SAMPLES.map(s=>[s.id,s]));
  for(const s of next.SAMPLES){
    const file=record(next,s.id)?.countimg__t;
    if(!file || s.voided || next.D[s.id].voided)continue;
    const digest=image(file)?.digest;
    if(digest){digests.set(s.id,digest);uses.set(digest,(uses.get(digest) || 0)+1);}
  }
  for(const s of next.SAMPLES){
    const id=s.id,before=record(previous,id),after=record(next,id);
    if(!after || typeof after!=='object' || Array.isArray(after))continue;
    const prior=before?.countRead,changed=before?.countimg__t!==after.countimg__t;
    const duplicate=uses.get(digests.get(id))>1;
    const reopened=after.countimg__t && !changed && priorSamples.has(id) && !countEditable(previous,priorSamples.get(id)) &&
      countEditable(next,s) && !s.st?.dissoc?.review && image(after.countimg__t);
    if(!prior && !after.countRead && !changed && id!==retry && !duplicate && !reopened)continue;
    const row={...after};delete row.countRead;
    const editable=countEditable(next,s);
    if(changed && editable){
      for(const key of fields)if(prior?.auto?.[key] && row[key]===prior.auto[key])delete row[key];
    }
    if(row.countimg__t){
      const meta=!changed && prior ? structuredClone(prior) : {auto:{},status:'review'};
      meta.auto??={};
      if(!changed && prior && editable)for(const key of fields){
        const claimed=meta.auto[key];
        if(claimed && (row[key]!==claimed || after.countRead?.auto?.[key]!==claimed))delete meta.auto[key];
        if(meta.checked?.applied && !appliedToDraft(meta,row,key))meta.checked.applied=meta.checked.applied.filter(k=>k!==key);
        if(meta.status==='pending' && !blank(before[key]) && blank(row[key]))(meta.cleared??={})[key]=true;
      }
      // A read-only photo may have been checked on the phone before the form
      // was reopened. Prefer that check; never fill a deliberately cleared item.
      if(reopened && meta.checked && !meta.checked.applied?.length){
        for(const key of fields){
          const value=meta.checked.values?.[key];
          if(blank(value) || (!blank(row[key]) && row[key]!==meta.auto[key]))continue;
          row[key]=value;delete meta.auto[key];
          if(!meta.checked.applied.includes(key))meta.checked.applied.push(key);
        }
      }else if(editable && (changed || id===retry || (reopened && !meta.checked && !prior?.values && fields.some(k=>blank(row[k]))))){
        meta.status='pending';meta.request=randomUUID();delete meta.cleared;delete meta.values;
      }else if(!editable && meta.status==='pending'){
        meta.status='review';delete meta.request;delete meta.cleared;
      }
      if(editable)meta.duplicate=duplicate;
      if(editable || (!changed && prior))row.countRead=meta;
    }
    if(previous.D===next.D)next.D={...next.D};
    next.D[id]={...next.D[id],dissoc:row};
  }
}

export function countQueue({get,commit,serial,image,readCount=createCountReader()}){
  let running=false,readerTail=Promise.resolve();
  const cache=new Map(),inFlight=new Map();
  // The worker reads one line at a time. Phone and OA share a job, never a write lock.
  function recognize(photo){
    if(!photo)return Promise.resolve(null);
    const {digest,bytes}=photo;
    if(cache.has(digest))return Promise.resolve(cache.get(digest));
    if(inFlight.has(digest))return inFlight.get(digest);
    const task=readerTail.then(()=>readCount(bytes)).catch(()=>null).then(values=>{
      inFlight.delete(digest);
      if(values?.fconc && values.fviab){
        if(cache.size>=64)cache.delete(cache.keys().next().value);
        cache.set(digest,values);
      }
      return values;
    });
    inFlight.set(digest,task);readerTail=task;
    return task;
  }
  function pending(){
    const lab=get();
    return lab.SAMPLES.find(s=>record(lab,s.id)?.countRead?.status==='pending' && countEditable(lab,s));
  }
  async function processOne({id,oid}){
    const row=record(get(),id),file=row.countimg__t,request=row.countRead.request,photo=image(file);
    const values=await recognize(photo);
    // Acquire the write queue *after* OCR; neither uploads nor manual saves wait for it.
    await serial(()=>{
      const lab=get(),sample=lab.SAMPLES.find(s=>s.id===id && s.oid===oid),current=record(lab,id);
      if(!countEditable(lab,sample) || current?.countimg__t!==file || current?.countRead?.status!=='pending' ||
        current.countRead.request!==request)return;
      const next=structuredClone(lab),target=record(next,id),meta=target.countRead;
      meta.auto??={};
      Object.assign(meta,reading(values));
      for(const key of fields){
        if(blank(values?.[key]) || meta.cleared?.[key] || (!blank(target[key]) && target[key]!==meta.auto[key]))continue;
        target[key]=meta.auto[key]=String(values[key]);
      }
      delete meta.cleared;delete meta.request;
      next.rev++;next.updatedAt=new Date().toISOString();commit(next);
    });
  }
  function wake(){
    if(running || !pending())return;
    running=true;
    setImmediate(async()=>{
      try{
        let sample;
        while((sample=pending()))await processOne(sample);
      }catch{console.error('计数图结果未能保存，请核对工作台存储');}
      finally{running=false;}
    });
  }
  function save(next,retry){
    prepare(get(),next,image,retry);
    commit(next);
    if(retry)cache.delete(image(record(next,retry).countimg__t)?.digest);
    wake();
  }
  // Only an explicit check can change the photo annotation. Ordinary draft saves
  // preserve it; approved records never take these values as official fields.
  save.check=({sid,file,version,values:input})=>{
    const lab=get(),sample=lab.SAMPLES.find(s=>s.id===sid),row=record(lab,sid);
    if(!countReadable(lab,sample))return {code:403,error:'此样本不可核对'};
    if(typeof file!=='string' || !file || file!==row?.countimg__t || !image(file) || !version || version!==countVersion(lab,sample))
      return {code:409,error:'照片或读数已更新，请重新核对'};
    const result=checkedValues(input);
    if(result.error)return {code:400,...result};
    const next=structuredClone(lab),target=record(next,sid),values=result.values;
    const meta=target.countRead??={auto:{},status:'review'};
    const applied=[],kept=[];
    if(countEditable(lab,sample))for(const key of fields){
      if(!blank(target[key]) && target[key]!==meta.auto?.[key] && !appliedToDraft(meta,target,key)){
        if(target[key]!==values[key])kept.push(key);
        continue;
      }
      if(!values[key] && blank(target[key]))continue;
      target[key]=values[key];applied.push(key);
      if(meta.auto)delete meta.auto[key];
    }
    next.rev++;next.updatedAt=new Date().toISOString();
    meta.checked={id:randomUUID(),at:next.updatedAt,values,applied};
    commit(next);
    return {next,sample,kept};
  };
  // A preview is not a draft change, even when the review finishes during OCR.
  save.preview=async (sid,file)=>{
    const lab=get(),sample=lab.SAMPLES.find(s=>s.id===sid);
    if(!countReadable(lab,sample))return {code:403,error:'此样本不可识别'};
    const stale={code:409,error:'照片已变更，请刷新后重试'};
    if(typeof file!=='string' || !file || record(lab,sid)?.countimg__t!==file)return stale;
    const photo=image(file);
    if(!photo)return stale;
    const values=await recognize(photo);
    const now=get(),current=now.SAMPLES.find(s=>s.id===sid && s.oid===sample.oid);
    if(!countReadable(now,current) || record(now,sid)?.countimg__t!==file)return stale;
    return {read:reading(values)};
  };
  wake(); // Resume only a previously committed job, never backfill historic records on boot.
  return save;
}
