// Demo attachments use the form fields. Bytes stay out of autosave.
import {createHash,randomUUID} from 'node:crypto';
import {countEditable,countVersion} from './count-queue.mjs';

const fields = [
  ['recv','recvimg','收样图'],
  ['dissoc','countimg','细胞计数图'],
  ['dissoc','microimg','显微镜下图'],
  ['sort','sortimg','流式分选图'],
  ['sort','beadimg','磁珠分选图'],
  ['load','gem','油包水图']
];
// Internal bead photos must not turn into report photos when the method changes.
const reportFields=fields.filter(([,field])=>['recvimg','countimg','microimg','sortimg'].includes(field));
function sortField(method){
  if(['流式','流式分选'].includes(method))return 'sortimg';
  if(['磁珠','磁珠分选'].includes(method))return 'beadimg';
}
export const isReportPhoto=slot=>reportFields.some(([stage,field,label])=>
  slot?.label===label && (!slot.stage || slot.stage===stage) && (!slot.field || slot.field===field));
const maxImage=12*1024*1024;
const mime={jpg:'image/jpeg',png:'image/png',webp:'image/webp'};
const localName=/^local-[a-f0-9-]{36}\.(jpg|png|webp)$/;
const photoKey=field=>field+'__t';
function imageRef(data,stage,field){
  const values=data?.[stage];
  return values?.[photoKey(field)] || (field==='gem' && values?.oilimg__t) || '';
}
// A split sample can inherit only the receipt of its own recorded source.
function receiptData(state,sample){
  const list=state.sampleLists?.[sample.oid];
  if(!list?.received)return state.D?.[sample.id];
  const id=sample.sourceId || sample.id;
  if(!list.received.some(row=>row.id===id))return;
  const removed=list.removed?.[id];
  const source=removed?.sample || state.SAMPLES.find(row=>row.id===id);
  const data=removed?.data || state.D?.[id];
  if(source?.oid===sample.oid && !source.voided && !data?.voided)return data;
}
export function attachedPhotos(state){
  const files=new Set();
  const removed=Object.values(state.sampleLists || {}).flatMap(list=>Object.values(list.removed).map(row=>row.data));
  for(const data of [...Object.values(state.D || {}),...removed])for(const [stage,field] of fields){
    const file=imageRef(data,stage,field);
    if(localName.test(file))files.add(file);
  }
  return files;
}
function photoReading(state,sample,file,archived){
  const meta=state.D?.[sample.id]?.dissoc?.countRead;
  const previewOnly=!countEditable(state,sample);
  const hasValues=['fconc','fviab'].some(key=>String(meta?.values?.[key]??'').trim()!=='');
  const preview=!archived && localName.test(file) && !meta?.checked && (previewOnly || !meta) && (!hasValues || meta.status==='failed');
  if(!meta && !preview)return;
  return {status:meta?.status,duplicate:meta?.duplicate,auto:meta?.auto,values:meta?.values,previewOnly,preview,
    checked:meta?.checked,version:localName.test(file)?countVersion(state,sample):undefined};
}
function orderPhotos(state){
  const orders=[];
  for(const order of state.ORDERS){
    if(order.voided || order.cancelled || order.deletedAt)continue;
    const contact=state.ORD[order.id] || {}, archived=!!(order.arch?.at || order.archivedAt);
    const samples=[],receipts=[],list=state.sampleLists?.[order.id];
    const sort=list?.method || contact.dissoc?.sort || contact.order?.sort || '';
    const hasPlan=state.LOADPLAN?.some(p=>p.orderId===order.id);
    // A receipt photo belongs to the incoming tube, even if its output is renamed or split.
    const rows=state.SAMPLES.filter(s=>s.oid===order.id);
    for(const sample of [...rows,...(list?.received || [])]){
      const receipt=!!list?.received && !sample.oid;
      const data=state.D?.[sample.id] || list?.removed[sample.id]?.data;
      if(sample.voided || sample.deletedAt || data?.voided)continue;
      const slots=[];
      for(const [stage,field,label] of fields){
        if((sample.sourceSampleId && stage!=='load') || (sample.loadExcluded && stage==='load'))continue;
        if(list?.received && (stage==='recv')!==receipt)continue;
        const file=imageRef(data,stage,field);
        if(stage==='sort' && field!==sortField(sort))continue;
        if(stage==='load' && !file && !sample.st?.load?.state &&
          (order.planRequired ? !hasPlan : !hasPlan && sample.st?.dissoc?.review?.state!=='passed'))continue;
        const due=field!=='recvimg' && (!!file || !!sample.st?.[stage] ||
          (stage==='dissoc' && sample.st?.recv?.state==='已提交') || stage==='load' ||
          (stage==='sort' && field==='sortimg' && sample.st?.recv?.state==='已提交'));
        const countRead=field==='countimg' && file && photoReading(state,sample,file,archived);
        slots.push({stage,field,label,file,due,url:!file?'':file.startsWith('data:image/')?file:'api/photo/'+encodeURIComponent(file),
          ...(countRead?{countRead}:{})});
      }
      const ref=state.LIBRARIES.find(l=>l.sid===sample.id)?.no;
      if(!slots.length)continue;
      (receipt?receipts:samples).push({id:sample.id,no:sample.no || ref || '',name:sample.runName || sample.name || '',slots,
        missing:slots.filter(s=>s.due && !s.file).length});
    }
    const all=receipts.concat(samples),missing=all.reduce((n,s)=>n+s.missing,0);
    orders.push({id:order.id,no:order.no,legacyNo:order.legacyNo,customer:contact.order?.custname || '',archived,sort,samples,receipts,
      sampleCount:samples.length,missing,total:all.reduce((n,s)=>n+s.slots.filter(sl=>sl.due).length,0)});
  }
  return orders.sort((a,b)=>Number(a.archived)-Number(b.archived) || Number(!a.missing)-Number(!b.missing) || String(b.no).localeCompare(String(a.no)));
}
function typeOf(bytes){
  if(bytes.length<12)return '';
  if(bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff && bytes.at(-2)===0xff && bytes.at(-1)===0xd9)return 'jpg';
  if(bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a' && bytes.toString('ascii',12,16)==='IHDR')return 'png';
  if(bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP')return 'webp';
  return '';
}
export function photoPreview({initialPhotos={},readBody,json,storage}){
  const images=new Map();
  let total=0;
  function remember(file,bytes){
    if(!localName.test(file) || !typeOf(bytes) || !file.endsWith('.'+typeOf(bytes)) || bytes.length>maxImage)throw Error('照片格式或大小不正确');
    if(total+bytes.length>256*1024*1024)throw Error('照片空间不足');
    images.set(file,{bytes,at:Date.now(),digest:createHash('sha256').update(bytes).digest('hex')});total+=bytes.length;
  }
  for(const [file,data] of Object.entries(initialPhotos))remember(file,Buffer.from(data,'base64'));
  function validate(state){
    for(const file of attachedPhotos(state))if(!images.has(file))throw Error('找不到已关联的照片，请重新上传');
  }
  // Called only after the report and its viewer have been checked. No file lookup by request input.
  function reportSlots(state,sample,sort,code){
    const data=state.D?.[sample.id];
    return reportFields.filter(([stage,field])=>stage!=='sort' || sortField(sort)===field).map(([stage,field,label])=>{
      const file=imageRef(stage==='recv'?receiptData(state,sample):data,stage,field);
      if(!file || typeof file!=='string')return {label};
      const local=images.get(file);
      const inline=!local && file.length<=maxImage*4/3+64 && /^data:image\/(jpe?g|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(file);
      if(!local && !inline)return {label};
      const key=createHash('sha256').update(JSON.stringify([code,sample.id,field])).update(file).digest('base64url');
      // Keep legacy inline bytes out of both the JSON report and the sales snapshot.
      return {label,key,read(){
        const bytes=local?.bytes ?? Buffer.from(inline[2],'base64');
        const ext=typeOf(bytes);
        if(!ext || bytes.length>maxImage || (inline && inline[1].toLowerCase().replace('jpeg','jpg')!==ext))return null;
        return {bytes,type:mime[ext]};
      }};
    });
  }
  function clean(old,next){
    const retained=attachedPhotos(next),previous=attachedPhotos(old);
    for(const [file,image] of images)if(!retained.has(file) && (previous.has(file) || Date.now()-image.at>30*60*1000)){
      storage?.remove(file);
      images.delete(file);total-=image.bytes.length;
    }
  }
  async function handle(req,res,path,state,update){
    const send=(status,body)=>{json(res,status,{ok:status===200,...body});return true;};
    const error=(message,status=400)=>send(status,{error:message});
    if(req.viewer?.role==='customer' || req.headers?.['x-view-token'])return error('请从已授权的报告查看照片',403);
    if(req.method==='GET' && path==='/lab/api/photo-needs')return send(200,{rev:state.rev,orders:orderPhotos(state)});
    if(req.method==='GET' && path.startsWith('/lab/api/photo/')){
      const file=path.slice('/lab/api/photo/'.length),image=images.get(file);
      if(!image)return error('照片不存在',404);
      res.writeHead(200,{'content-type':mime[typeOf(image.bytes)],'x-content-type-options':'nosniff','content-length':image.bytes.length});
      res.end(image.bytes);return true;
    }
    const retry=path==='/lab/api/photo-retry',preview=path==='/lab/api/photo-preview',check=path==='/lab/api/photo-check';
    if(path!=='/lab/api/photo' && path!=='/lab/api/photo-link' && !retry && !preview && !check)return false;
    if(req.method!=='POST')return error('请提交照片',405);
    if(!req.headers['content-type']?.startsWith('application/json'))return error('请求格式不正确',415);
    const upload=path==='/lab/api/photo';
    let body;
    try {body=JSON.parse(await readBody(req,upload?maxImage*4/3+2048:4096));}
    catch {return error(upload?'图片无效或大于 12 MB':'照片信息无效');}
    if(upload){
      const match=/^data:image\/(jpe?g|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(body?.image);
      if(!match)return error('请上传 JPG、PNG 或 WebP 图片');
      const bytes=Buffer.from(match[2],'base64'),ext=match[1].toLowerCase().replace('jpeg','jpg');
      if(typeOf(bytes)!==ext || bytes.length>maxImage)return error('图片格式或大小不正确');
      const file='local-'+randomUUID()+'.'+ext;
      clean(state,state);remember(file,bytes);
      try { storage?.add(file,bytes); }
      catch { images.delete(file);total-=bytes.length;return error('照片未保存，请稍后重试',503); }
      return send(200,{file,url:'api/photo/'+file,size:bytes.length});
    }
    const {sid,stage,field,file,previous}=body || {};
    if(preview){
      const result=await update.preview(sid,file);
      return result.error?error(result.error,result.code):send(200,result);
    }
    if(check){
      if(req.viewer && req.viewer.role!=='staff')return error('无权核对图片',403);
      const result=update.check(body || {});
      if(result.error)return send(result.code,{error:result.error,field:result.field});
      const {next,sample,kept}=result;
      return send(200,{rev:next.rev,countRead:photoReading(next,sample,file,false),kept});
    }
    if(retry){
      const sample=state.SAMPLES.find(s=>s.id===sid),record=state.D?.[sid]?.dissoc;
      if(!sample || !countEditable(state,sample))return error('此样本不可重新识别',403);
      if(!file || file!==record?.countimg__t || !images.has(file))return error('照片已变更，请刷新后重试',409);
      if(record.countRead?.checked)return error('已核对的读数请在照片上修改',409);
      if(record.countRead?.status==='pending')return send(200,{rev:state.rev});
      const next=structuredClone(state);next.rev++;next.updatedAt=new Date().toISOString();
      update(next,sid);return send(200,{rev:next.rev});
    }
    const orders=orderPhotos(state);
    const rows=o=>stage==='recv' && o.receipts.length?o.receipts:o.samples;
    const order=orders.find(o=>rows(o).some(s=>s.id===sid));
    const slot=order && rows(order).find(s=>s.id===sid).slots.find(s=>s.stage===stage && s.field===field);
    if(!slot || order.archived)return error('此样本或照片位置不可修改',403);
    if(typeof file!=='string' || (file && !images.has(file)))return error('请重新选择照片');
    if(file===slot.file)return send(200,{rev:state.rev,countRead:slot.countRead});
    if((previous ?? '')!==slot.file)return error('这张照片已更新，请刷新后再操作',409);
    const next=structuredClone(state);
    const data=next.sampleLists?.[order.id]?.removed[sid]?.data || ((next.D ??= {})[sid] ??= {});
    const record=data[stage] ??= {};
    if(field==='gem')delete record.oilimg__t;
    if(file)record[photoKey(field)]=file;
    else delete record[photoKey(field)];
    delete record[field+'__abs'];
    next.rev++;next.updatedAt=new Date().toISOString();
    update(next);
    const countRead=field==='countimg' && file?photoReading(next,next.SAMPLES.find(s=>s.id===sid),file,false):undefined;
    // Start on attachment even if the phone closes before displaying the receipt.
    if(countRead?.preview)void update.preview(sid,file);
    return send(200,{rev:next.rev,countRead});
  }
  return {handle,validate,clean,reportSlots,image:file=>images.get(file)};
}
