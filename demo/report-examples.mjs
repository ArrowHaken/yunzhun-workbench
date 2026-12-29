import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isReportPhoto} from './photos.mjs';

// Display fixtures only. Neither the approval snapshot nor the photo registry is edited.
const readings=[['326000','652000','94','3','5'],['218000','436000','86','8','11'],['142000','284000','72','14','19']];
export function exampleInputs(index){
  const [,fconc,fviab,fclump,fdebris]=readings[index];
  return {fvol:'0.5',fconc,fviab,fclump,fdebris};
}
const images=new Map([['收样图','receipt'],['细胞计数图','count'],['显微镜下图','micro']]);

function fixture(order,row,sample,state){
  const data=state.D?.[row.id]?.dissoc;
  if(order.sourceOrderId || !order.labPreview || !/^entry-TEST-\d\d$/.test(row.id) || row.oid!==order.id ||
    state.sampleLists?.[order.id] || sample.name!==row.name || sample.grade!=='B' ||
    !/^2026-12-\d\d 11:00$/.test(sample.at) || data?.grade!=='B' || !data.dnote?.startsWith('交接单 ') ||
    sample.items.some(it=>it.text!=='' && it.text!=null) || String(data.fconc ?? '').trim())return null;
  const n=Number(row.id.slice(-2));
  if(order.id==='lab-PO-1222-04' && n>=45 && n<=47 && row.name==='NL-07-'+(n-44) && sample.at==='2026-12-23 11:00')
    return {index:n-45,grade:'ABC'[n-45]};
  return {index:n%3,grade:sample.grade};
}

export function displayOrder(order,state){
  if(!order.qc?.report || !order.labPreview || order.sourceOrderId)return order;
  const report=order.qc.report,rows=state.SAMPLES.filter(s=>s.oid===order.id && !s.sourceSampleId && !s.voided && !state.D[s.id]?.voided);
  if(rows.length!==report.samples.length)return order;
  const samples=report.samples.map((s,i)=>({...s,grade:fixture(order,rows[i],s,state)?.grade || s.grade}));
  const grade=samples.every(s=>s.grade===samples[0].grade)?samples[0].grade:'混合';
  return {...order,qc:{...order.qc,grade,report:{...report,grade,samples}}};
}

export function exampleView({order,rows,report,state,slots}){
  slots=slots.map(list=>list.filter(isReportPhoto));
  const fixtures=report.samples.map((s,i)=>fixture(order,rows[i],s,state));
  if(!fixtures.some(Boolean))return {report,slots};
  const samples=report.samples.map((s,i)=>{
    const example=fixtures[i];
    if(!example)return s;
    return {...s,grade:example.grade,items:s.items.map((it,j)=>({...it,text:readings[example.index][j]}))};
  });
  const pictures=slots.map((list,i)=>list.map(slot=>{
    const example=fixtures[i],kind=images.get(slot.label);
    if(!example || !kind || slot.read)return slot;
    const file=new URL(`./report-assets/${example.index+1}-${kind}.webp`,import.meta.url);
    const key=createHash('sha256').update(JSON.stringify([order.code,rows[i].id,kind,example.index])).digest('base64url');
    return {label:slot.label,key,read:()=>({type:'image/webp',bytes:readFileSync(file)})};
  }));
  return {report:{...report,samples},slots:pictures};
}
