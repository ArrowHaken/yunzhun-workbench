// Internal vendor records are independent of customer-facing reports and workbook saves.
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {join} from 'node:path';
import {sequencingView} from './sheet-sync.mjs';
import {linkedReports,linkMail,mailView} from './mail-records.mjs';
import {parseMail,parsePdf,pdfReport} from './mail-inbox.mjs';

const MiB=1024*1024;
const ledgerCompanies=['诺禾','瑞普基因','海普洛斯 · 华大'];
const types=new Map(Object.entries({
  png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',pdf:'application/pdf',
  csv:'text/csv',xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
}));
class Invalid extends Error {}
function check(ok,message){if(!ok)throw new Invalid(message);}
function text(value='',max=160){
  check(typeof value==='string' && value.length<=max && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value),'字段过长或含有无效字符');
  return value.trim();
}
function amount(v){
  const s=String(v??'').trim();
  return /^\d{1,9}(?:\.\d{1,3})?$/.test(s) && +s>0 ? Math.round(+s*1000) : null;
}
function validFile(ext,b){
  const prefix=b.subarray(0,8).toString('hex');
  switch(ext){
    case 'png':return prefix==='89504e470d0a1a0a' && b.toString('ascii',12,16)==='IHDR';
    case 'jpeg':case 'jpg':return prefix.startsWith('ffd8ff') && b.subarray(-2).toString('hex')==='ffd9';
    case 'webp':return prefix.startsWith('52494646') && b.toString('ascii',8,12)==='WEBP';
    case 'pdf':return b.toString('ascii',0,5)==='%PDF-';
    case 'xlsx':case 'docx':return prefix.startsWith('504b0304') && b.includes('[Content_Types].xml') && b.includes(ext==='xlsx'?'xl/':'word/');
    case 'xls':return prefix==='d0cf11e0a1b11ae1';
    case 'csv':return b.length>0 && !b.includes(0);
    default:return false;
  }
}
function attachment(input,refs,blobs){
  const name=text(input?.name,240),ref=text(input?.ref);
  const ext=name.split('.').at(-1).toLowerCase(),type=types.get(ext);
  check(type && name.includes('.') && !/[\\/\t\r\n]/.test(name),'不支持此附件名称或类型');
  check(!ref || refs.includes(ref),'请核对附件所属编号');
  const data=input?.data;
  check(typeof data==='string' && /^data:[\w.+/-]*;base64,/.test(data),'请重新选择原件');
  const raw=data.slice(data.indexOf(',')+1),bytes=Buffer.from(raw,'base64');
  check(bytes.toString('base64')===raw && validFile(ext,bytes),'请核对文件内容和扩展名：'+name);
  const id=randomUUID();blobs.set(id,bytes);
  return {id,name,ref,type,size:bytes.length};
}

function reportData(body,refs,blobs,imported=false){
  const receivedAt=text(body.receivedAt,10),reportDate=text(body.reportDate,10);
  const validDate=s=>/^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
  check((imported && !receivedAt) || validDate(receivedAt),'请核对收到日期');
  check(!reportDate || validDate(reportDate),'请核对报告日期');
  check(Array.isArray(body.fields) && body.fields.length<=2000 && Array.isArray(body.files) && body.files.length<=64,'请核对数据或附件数量');
  const fields=body.fields.map(field=>{
    const ref=text(field?.ref),name=text(field?.name),value=text(field?.value,2048),unit=text(field?.unit,80);
    check((!ref || refs.includes(ref)) && name && value,'请核对数据的所属编号、名称和内容');
    return {ref,name,value,unit};
  });
  const files=body.files.map(f=>attachment(f,refs,blobs));
  check(files.reduce((n,f)=>n+f.size,0)<=24*MiB,'每份报告的原件与图片合计不能超过 24 MiB');
  const externalNo=text(body.externalNo),note=text(body.note,6000);
  return {receivedAt,reportDate,refs,externalNo,note,fields,files};
}
function reportOf(body,rows,blobs){
  const refs=body.refs;
  check(Array.isArray(refs) && refs.length>0 && refs.length<=rows.size && new Set(refs).size===refs.length &&
    refs.every(ref=>rows.has(ref) && !rows.get(ref).locked),'请核对订单、编号和归档状态');
  const report=reportData(body,refs,blobs);
  check(report.files.length || report.fields.length || report.externalNo || report.note,'请添加报告数据、原件、报告号或备注');
  return {...report,libraryIds:refs.map(ref=>rows.get(ref).libraryId)};
}

function dispatchRecords(body,byRef,by){
  const batch=body.action==='dispatchBatch',items=batch?body.items:[body];
  check(Array.isArray(items) && items.length && items.length<=byRef.size,'请核对送测条数');
  const seen=new Set(),at=new Date().toISOString();
  return items.map(item=>{
    const row=byRef.get(item?.ref),vendor=text(item?.vendor),units=amount(item?.amount);
    check(row && row.orderNo===item.orderNo && !seen.has(row.ref),'请核对送测订单和文库编号，不能重复登记');
    check(vendor && (!batch || ledgerCompanies.includes(vendor)),'请确认送测公司');
    const unit=batch?item.unit:item.unit ?? 'G';
    check(!row.locked && !row.unitConflict && unit===row.unit && units && row.remaining>0 &&
      units<=amount(row.remaining),'请核对编号、单位、剩余量和本次送测量');
    seen.add(row.ref);
    return {id:randomUUID(),orderId:row.orderId,libraryId:row.libraryId,ref:row.ref,vendor,by,at,
      source:'manual',amount:units/1000,unit:row.unit};
  });
}

// A reference is usable only with its original order and library identities. The
// static supplier catalogue and similarly named customers do not establish a link.
function indexOf(lab,archive){
  const orders=new Map(lab.ORDERS.map(o=>[o.id,o])),samples=new Map(lab.SAMPLES.map(s=>[s.id,s]));
  const byRef=new Map();
  check(orders.size===lab.ORDERS.length && samples.size===lab.SAMPLES.length &&
    new Set(lab.ORDERS.map(o=>o.no)).size===orders.size && new Set(lab.LIBRARIES.map(l=>l.id)).size===lab.LIBRARIES.length,
    '订单或编号不唯一，请先核对');
  let defaults;
  try{defaults=sequencingView(lab);}catch(e){throw new Invalid(e.message);}
  for(const lib of lab.LIBRARIES){
    const ref=text(lib.no),sample=samples.get(lib.sid),order=orders.get(sample?.oid);
    check(lib.id && ref && order?.no && sample?.id && !byRef.has(ref),'有编号重复或缺少订单，请先核对');
    const projection=defaults.get(ref);
    const locked=!!(order.arch || order.archivedAt || order.cancelled || order.deletedAt || order.voided ||
      lib.voided || sample.voided || projection.loadExcluded || lab.D?.[sample.id]?.voided);
    const seq=lab.LD?.[lib.id]?.seq;
    const unitConflict=!!(projection.orderG && projection.orderM);
    const unit=projection.orderM && !projection.orderG?'M':'G';
    const planned=amount(projection['order'+unit]);
    const total=unitConflict || planned===null?null:planned/1000;
    const plannedVendor=String(seq?.seqco || '').trim();
    const cancelled=!!(order.cancelled || order.deletedAt || order.voided || lib.voided || sample.voided || lab.D?.[sample.id]?.voided);
    const vendorEditable=!locked && (!lib.st?.seq?.state || ['in_progress','填写中','未开始'].includes(lib.st.seq.state));
    byRef.set(ref,{...projection,orderId:order.id,libraryId:lib.id,orderNo:order.no,ref,locked,unit,unitConflict,
      plannedVendor,vendorEditable,cancelled,vendor:plannedVendor,total,sent:0,remaining:total,batches:[],reportCount:0});
  }
  // Older entries were always G. An edited workbook must not relabel historical batches.
  for(const {id,orderId,libraryId,ref,amount,at,vendor,unit='G'} of archive.dispatches){
    const row=byRef.get(ref);
    if(!row || row.orderId!==orderId || row.libraryId!==libraryId)continue;
    row.batches.push({id,at,amount,vendor,unit});row.vendor=vendor;
    if(row.unitConflict || unit!==row.unit){
      row.unitConflict=true;row.remaining=null;row.sent=null;continue;
    }
    row.sent=Math.round((row.sent+amount)*1000)/1000;
    row.remaining=row.total===null?null:Math.round((row.total-row.sent)*1000)/1000;
  }
  const reports=archive.reports.filter(report=>report.refs.every((ref,i)=>{
    const r=byRef.get(ref);
    return r && r.libraryId===report.libraryIds[i] && r.orderId===report.orderId;
  }));
  if(archive.mail.length){
    reports.push(...archive.mail.flatMap(mail=>linkedReports(mail,byRef)));
    reports.sort((a,b)=>b.at.localeCompare(a.at));
  }
  for(const report of reports)for(const ref of report.refs){
    const row=byRef.get(ref);row.reportCount++;row.vendor ||= report.vendor;
  }
  return {byRef,reports};
}

// A row belongs to a report and a verified library identity, never to a sheet position.
function qcSheet(byRef,reports,mail){
  const linkedIds=new Set(),rows=[];
  for(const report of reports){
    const {id,vendor,externalNo,receivedAt,reportDate,at,source,note}=report;
    linkedIds.add(id);
    const groups=new Map(report.refs.map(ref=>[ref,{fields:[],files:[]}]));
    for(const key of ['fields','files'])for(const item of report[key]){
      if(item.ref)groups.get(item.ref)?.[key].push(item);
      else for(const bucket of groups.values())bucket[key].push(item);
    }
    for(const [ref,items] of groups){
      const {orderNo,runName}=byRef.get(ref);
      rows.push({ref,orderNo,runName,id,vendor,externalNo,receivedAt,reportDate,at,source,note,...items});
    }
  }
  return {rows,pendingCount:mail.filter(m=>!linkedIds.has(m.id)).length};
}

// The caller serializes writes. Bytes never enter the OA state, workbook or customer snapshots.
export function libraryArchive({dir,readBody,json,getLab,commitLab,getSubmissions=()=>[],inboxStatus=()=>null,allowPdf=false}){
  const memory=new Map(),file=dir && join(dir,'archive.json');
  let state=file && fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{schema:1,revision:0,reports:[],dispatches:[]};
  if(state.mail===undefined)state.mail=[];
  if(state.schema!==1 || !Number.isSafeInteger(state.revision) || !Array.isArray(state.reports) || !Array.isArray(state.dispatches) || !Array.isArray(state.mail))throw Error('外送档案格式不匹配');
  function save(next,blobs){
    const raw=JSON.stringify(next);
    check(Buffer.byteLength(raw)<=24*MiB,'档案空间不足');
    const total=[...next.reports,...next.mail].reduce((n,r)=>n+(r.raw?.size || 0)+r.files.reduce((sum,f)=>sum+f.size,0),0);
    check(total<=256*MiB,'原件空间不足，请联系管理员');
    if(dir){
      fs.mkdirSync(dir,{mode:0o700,recursive:true});
      const tmp=join(dir,randomUUID()+'.tmp'),added=[];
      const write=(path,bytes)=>fs.writeFileSync(path,bytes,{flag:'wx',mode:0o600,flush:true});
      try{
        for(const [id,bytes] of blobs){const path=join(dir,id);write(path,bytes);added.push(path);}
        write(tmp,raw);fs.renameSync(tmp,file);
      }catch(e){for(const path of added)fs.rmSync(path,{force:true});throw e;}
      finally{fs.rmSync(tmp,{force:true});}
    }else for(const [id,bytes] of blobs)memory.set(id,bytes);
    state=next;
  }
  function ingest(body,bytes,by='mail-inbox'){
    check(body && typeof body==='object' && !Array.isArray(body),'回件格式不正确');
    const sender=text(body.sender,512),messageId=text(body.messageId,998),subject=text(body.subject,1024);
    check(sender || subject || messageId,'缺少来信信息');
    const source=!bytes && ['pdf','html'].includes(body.source)?body.source:'mail';
    const original=source==='pdf' && body.files?.[0]?.data;
    const digest=createHash('sha256').update(bytes || original || JSON.stringify(body)).digest('hex');
    const prior=state.mail.find(m=>m.digest===digest || (messageId && m.messageId===messageId && m.sender===sender));
    if(prior)return {id:prior.id,duplicate:true,revision:state.revision,pending:!prior.links.length};
    const blobs=new Map(),at=new Date().toISOString();
    const fields=body.fields ?? [],files=body.files ?? [];
    check(Array.isArray(body.refs ?? []) && Array.isArray(fields) && Array.isArray(files),'回件数据格式不正确');
    const refs=[...new Set([...(body.refs ?? []),...fields.map(f=>f?.ref),...files.map(f=>f?.ref)].map(ref=>text(ref)).filter(Boolean))];
    check(refs.length<=500,'回件编号过多');
    const receivedAt=body.receivedAt || (source==='mail'?new Date(at).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}):'');
    const data=reportData({...body,receivedAt,fields,files},refs,blobs,true);
    let raw;
    if(bytes){
      check(Buffer.isBuffer(bytes) && bytes.length>0 && bytes.length<=24*MiB,'原始邮件超过 24 MiB');
      raw={id:randomUUID(),name:'原始邮件.eml',type:'message/rfc822',size:bytes.length};
      blobs.set(raw.id,bytes);
    }
    const record={...data,id:randomUUID(),at,source,by,raw,digest,sender,messageId,subject,
      orderNo:text(body.orderNo),vendor:text(body.vendor) || sender.slice(0,160) || '未注明公司',warning:text(body.warning,2048)};
    const {byRef}=indexOf(getLab(),state);
    record.links=record.warning?[]:linkMail(record,refs,byRef,true);
    save({...state,revision:state.revision+1,mail:[record,...state.mail]},blobs);
    return {id:record.id,revision:state.revision,pending:!record.links.length};
  }
  async function route(req,res,viewer){
    res.setHeader('cache-control','private, no-store');
    const fail=(code,error)=>json(res,code,{ok:false,error});
    if(viewer?.role!=='staff' || !viewer.id || viewer.canReadArchive===false)return fail(403,'仅限内部查看');
    const canWrite=viewer.canWriteArchive!==false;
    const params=new URL(req.url,'http://localhost').searchParams;
    const mail=params.get('mail')==='1';
    if(mail && viewer.canReadMail!==true)return fail(403,'没有邮件档案权限');
    const canImport=canWrite && viewer.canImportMail===true;
    const canExtractPdf=allowPdf && canWrite && (!mail || canImport);
    try{
      if(req.method==='GET'){
        if(params.get('submissions')==='1'){
          const orders=getLab().ORDERS.filter(o=>o.no===params.get('orderNo'));
          if(orders.length!==1)return fail(404,'请核对订单号');
          const records=getSubmissions().filter(r=>r.orderId===orders[0].id).reverse();
          return json(res,200,{ok:true,records});
        }
        const lab=getLab();
        const base={ok:true,revision:state.revision,labRevision:lab.rev ?? 0,canWrite,canImport,canExtractPdf,inbox:inboxStatus()};
        const qc=!mail && params.get('sheet')==='qc';
        if((mail || qc) && params.has('version'))return json(res,200,base);
        const {byRef,reports}=indexOf(lab,state);
        if(params.has('file')){
          const id=params.get('file');
          const f=reports.flatMap(r=>r.files).find(f=>f.id===id) || (mail && state.mail.flatMap(m=>m.raw?[m.raw,...m.files]:m.files).find(f=>f.id===id));
          if(!f || !/^[a-f0-9-]{36}$/.test(id))return fail(404,'未找到原件');
          const bytes=dir?fs.readFileSync(join(dir,id)):memory.get(id);
          const mode=f.type.startsWith('image/')?'inline':'attachment';
          res.writeHead(200,{'content-type':f.type,'content-length':bytes.length,'x-content-type-options':'nosniff',
            'content-disposition':`${mode}; filename*=UTF-8''${encodeURIComponent(f.name).replaceAll("'",'%27')}`});
          return res.end(bytes);
        }
        if(mail){
          const result=mailView(params,state.mail,reports,byRef);
          if(!result)return fail(404,'未找到这封回件');
          if(result.record?.pending && !result.record.expired && canWrite)result.options=[...byRef.values()].filter(r=>!r.locked)
            .map(({ref,orderNo,runName})=>({ref,orderNo,runName}));
          return json(res,200,{...base,...result});
        }
        if(qc)return json(res,200,{ok:true,revision:state.revision,labRevision:base.labRevision,
          canWrite:canWrite && [...byRef.values()].some(r=>!r.locked),...qcSheet(byRef,reports,state.mail)});
        const no=params.get('orderNo');
        const rows=[...byRef.values()].filter(r=>no==null || r.orderNo===no).map(({orderId,libraryId,...r})=>r);
        const result={ok:true,revision:state.revision,labRevision:base.labRevision,companies:ledgerCompanies,
          canSetVendor:canWrite && !!commitLab,canWrite:canWrite && rows.some(r=>!r.locked),canExtractPdf,rows};
        if(no)result.reports=reports.filter(r=>r.orderId===byRef.get(rows[0]?.ref)?.orderId)
          .map(({orderId,libraryIds,by,...report})=>report);
        return json(res,200,result);
      }
      if(req.method!=='POST')return fail(405,'不支持此操作');
      if(!canWrite)return fail(403,'没有登记权限');
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return fail(415,'提交格式不正确');
      let body;
      try{body=JSON.parse(await readBody(req,(canImport || canExtractPdf?36:12)*MiB));}catch{return fail(400,'请核对附件大小和提交格式');}
      if(body?.action==='extractPdf' || body?.action==='importPdf'){
        if(!canExtractPdf || mail!==(body.action==='importPdf'))return fail(403,'此入口未开放 PDF 导入');
        const name=text(body.name,240);
        check(/\.pdf$/i.test(name) && !/[\\/\t\r\n]/.test(name),'请选择 PDF 原件');
        check(typeof body.data==='string' && /^data:[\w.+/-]*;base64,/.test(body.data),'请重新选择原件');
        const raw=body.data.slice(body.data.indexOf(',')+1),bytes=Buffer.from(raw,'base64');
        check(bytes.length<=16*MiB && validFile('pdf',bytes) && bytes.toString('base64')===raw,'请核对 PDF 格式，单份不超过 16 MiB');
        let extracted;
        try{extracted=await (mail?pdfReport(name,bytes):parsePdf(bytes));}
        catch{return fail(400,'无法提取报告，请核对 PDF 是否完整、加密或解析环境是否可用');}
        if(mail)return json(res,200,{ok:true,...ingest(extracted,null,viewer.id)});
        return json(res,200,{ok:true,extracted});
      }
      if(mail && body?.action==='import'){
        if(!canImport)return fail(403,'此入口未开放邮件导入');
        check(typeof body.eml==='string','请选择原始邮件');
        const bytes=Buffer.from(body.eml,'base64');
        check(bytes.length && bytes.length<=24*MiB && bytes.toString('base64')===body.eml,'请核对原始邮件，单封不超过 24 MiB');
        let parsed;
        try{parsed=await parseMail(bytes);}catch{return fail(400,'未能读取邮件，请核对 .eml 原件');}
        return json(res,200,{ok:true,...ingest(parsed,bytes,viewer.id)});
      }
      if(body?.revision!==state.revision)return fail(409,'档案有更新，请刷新核对后再保存');
      const lab=getLab(),{byRef}=indexOf(lab,state);
      if(mail){
        check(body.action==='link','不支持此操作');
        if(body.labRevision!==(lab.rev ?? 0))return fail(409,'订单有更新，请刷新核对');
        const record=state.mail.find(m=>m.id===body.id);
        check(record && !record.links.length,'该邮件不存在或已处理');
        const links=linkMail(record,body.targets,byRef);
        check(links.length,'请逐项选择有效且不重复的文库编号');
        const linked={...record,links,linkedBy:viewer.id,linkedAt:new Date().toISOString()};
        save({...state,revision:state.revision+1,mail:state.mail.map(m=>m===record?linked:m)},new Map());
        return json(res,200,{ok:true,id:record.id,revision:state.revision});
      }
      if(body.action==='dispatch' || body.action==='dispatchBatch'){
        const batch=body.action==='dispatchBatch';
        if((batch || body.labRevision!=null) && body.labRevision!==(lab.rev ?? 0))return fail(409,'订单有更新，请刷新核对');
        // Validate the entire selection against one snapshot before appending any receipts.
        const records=dispatchRecords(body,byRef,viewer.id);
        save({...state,revision:state.revision+1,dispatches:state.dispatches.concat(records)},new Map());
        const receipt=batch?{ids:records.map(r=>r.id)}:{id:records[0].id};
        return json(res,200,{ok:true,...receipt,revision:state.revision});
      }
      const rows=new Map([...byRef].filter(([,r])=>r.orderNo===body.orderNo));
      const vendor=text(body.vendor),orderId=rows.values().next().value?.orderId;
      check(orderId && vendor,'请确认订单和外送公司');
      if(body.action==='setVendor'){
        if(!commitLab)return fail(403,'当前只可查看送测公司');
        if(body.labRevision!==(lab.rev ?? 0))return fail(409,'订单有更新，请刷新核对');
        const row=rows.get(body.ref);
        check(row?.vendorEditable && row.remaining!==0 && ledgerCompanies.includes(vendor),'请确认文库、送测公司与订单状态');
        // The order owns the planned company. A change must not create or rewrite a receipt.
        if(row.plannedVendor===vendor)return json(res,200,{ok:true,revision:state.revision,labRevision:lab.rev ?? 0});
        const updated=structuredClone(lab);
        const record=(updated.LD??={})[row.libraryId]??={};
        (record.seq??={}).seqco=vendor;
        updated.rev=(lab.rev ?? 0)+1;updated.updatedAt=new Date().toISOString();
        await commitLab(updated);
        return json(res,200,{ok:true,revision:state.revision,labRevision:updated.rev});
      }
      const record={id:randomUUID(),orderId,vendor,by:viewer.id,at:new Date().toISOString(),source:'manual'};
      const next={...state,revision:state.revision+1},blobs=new Map();
      check(!body.action,'不支持此登记方式');
      next.reports=[{...record,...reportOf(body,rows,blobs)},...state.reports];
      save(next,blobs);
      return json(res,200,{ok:true,id:record.id,revision:state.revision});
    }catch(e){return e instanceof Invalid?fail(400,e.message):fail(500,'档案读写失败，请刷新核对');}
  }
  return Object.assign(route,{ingest});
}
