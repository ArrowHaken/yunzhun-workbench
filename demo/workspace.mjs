// Mounted only in the existing isolated staff process, under its write queue.
import fs from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {changeRecord,recordOperationStarts} from '../yunzhun-light-oa/order-record.mjs';
import {syncOrderRecords} from '../yunzhun-staff-desk/handoff.mjs';
import {workbookApi,previewDraft} from './host.mjs';
import {reviewScenario} from './lab-scenarios.mjs';
import {reviewSessions} from './review-session.mjs';
import {mayReview} from '../yunzhun-light-oa/review-policy.mjs';
import {reportDesk,staffRows} from './reports.mjs';
import {displayOrder,exampleView} from './report-examples.mjs';
import {reportTemplateAt} from '../yunzhun-staff-desk/templates.mjs';
import {attachedPhotos,photoPreview} from './photos.mjs';
import {countQueue} from './count-queue.mjs';
import {labStaff,sellers} from './roles.mjs';
import {syncLabOrders,signatureContext} from './order-sync.mjs';
import {confirmationPreview,orderSummary,projectDocument,projectStatus,signableSnapshot} from './project-confirmation.mjs';
import {editSamples} from './sample-edits.mjs';
import {libraryArchive} from './library-archive.mjs';
import {mailInbox} from './mail-inbox.mjs';
import {captureSubmissions} from './submissions.mjs';
import {cleanDemoReferences} from './demo-references.mjs';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function replace(file,object){
  const raw=JSON.stringify(object);
  if(Buffer.byteLength(raw)>24000000)throw Error('工作台记录空间不足');
  const tmp=file+'.'+randomUUID()+'.tmp';
  try {
    fs.writeFileSync(tmp,raw,{mode:0o600,flag:'wx',flush:true});
    fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
}

export function createWorkspace({dir,readBody,serial,json,readStore,writeStore,readCount,enableMailInbox=false}){
  if(process.env.ISOLATED_TEST!=='1')throw Error('只允许隔离演示服务加载');
  fs.mkdirSync(dir,{mode:0o700,recursive:true});
  const file=join(dir,'records.json'),gridFile=join(dir,'books.json');
  // The isolated process owns both files. Keep a rollback image until BOTH renames
  // have finished so a restart cannot expose only half of a two-way sync.
  const pending=join(dir,'sheet-rollback.json');
  function rollbackSync(){
    const prior=read(pending);
    replace(file,prior.records);replace(gridFile,prior.books);fs.unlinkSync(pending);
  }
  if(fs.existsSync(pending))rollbackSync();
  const seed=read(fileURLToPath(new URL('./seed.json',import.meta.url)));
  const saved=fs.existsSync(file)?read(file):seed;
  if(saved.schema!==1 || !saved.lab?.previewScenarios || !Array.isArray(saved.reports))throw Error('工作台快照不兼容');
  let lab=saved.lab,books=new Map(fs.existsSync(gridFile)?read(gridFile):seed.books);
  let submissions=saved.submissions ?? [];
  if(!Array.isArray(submissions))throw Error('交表记录格式不匹配');
  if(process.env.YZ_DEMO_CLEAN_PLACEHOLDERS==='1' && fs.existsSync(file) && fs.existsSync(gridFile)){
    const path=join(dir,'library-archive','archive.json');
    const cleaned=cleanDemoReferences(saved,books,readStore(),fs.existsSync(path)?read(path):null);
    if(cleaned.stats.removedRows || cleaned.stats.removedLibraries){
      replace(pending,{records:saved,books:[...books]});
      try{
        replace(file,cleaned.records);replace(gridFile,[...cleaned.books]);fs.unlinkSync(pending);
      }catch(e){rollbackSync();throw e;}
      lab=cleaned.records.lab;books=cleaned.books;
    }
    console.log('隔离样例编号核对',cleaned.stats);
  }
  const labUser={ok:true,id:'lab-demo',name:labStaff[0]};
  // Both isolated demo mounts use the same review desk, without a second sign-in.
  const reviewers=reviewSessions(labUser,null,true,{previewDesk:true});
  const storage={
    add(name,bytes){fs.writeFileSync(join(dir,name),bytes,{mode:0o600,flag:'wx',flush:true});},
    remove(name){fs.rmSync(join(dir,name),{force:true});}
  };
  const attached=attachedPhotos(lab),initialPhotos={};
  for(const name of fs.readdirSync(dir)){
    if(!/^local-[a-f0-9-]{36}\.(?:jpg|png|webp)$/.test(name))continue;
    const photo=join(dir,name);
    if(!attached.has(name) && Date.now()-fs.statSync(photo).mtimeMs>1800000)storage.remove(name);
    else initialPhotos[name]=fs.readFileSync(photo,'base64');
  }
  const photos=photoPreview({initialPhotos,readBody,json,storage});
  photos.validate(lab);
  const reports=reportDesk({sellers,initialReports:saved.reports,readBody,readStore,getReportView(input){
    const view=exampleView(input);
    const at=input.order.reportFieldsOnly?null:input.order.reportSentAt;
    return {slots:view.slots,report:{...view.report,...reportTemplateAt(readStore(),at)}};
  },json:(res,code,body)=>{
    if(code===200 && body.reportSentAt)commit(lab);
    json(res,code,body);
  }});
  reports.sync(lab);
  // Only converted orders belong to the billing store. Replay a missed handoff
  // on startup if the process stopped between the two atomic file writes.
  function syncStarts(state,revision){
    const ORDERS=state.ORDERS.filter(o=>o.sourceOrderId && o.startEvidence &&
      (!revision || o.recordHistory?.at(-1)?.revision===revision && o.recordHistory.at(-1).action==='start'));
    if(!ORDERS.length)return;
    const store=readStore();
    if(syncOrderRecords(store,{ORDERS}))writeStore(store);
  }
  syncStarts(lab);
  function commit(next){
    photos.validate(next);
    const previous=lab,previousReports=reports.snapshot();
    const history=captureSubmissions(submissions,previous,next);
    reports.sync(next);
    try {
      replace(file,{schema:1,lab:next,reports:reports.snapshot(),submissions:history});
      try {if(next.rev!==previous.rev)syncStarts(next,next.rev);}
      catch(e){replace(file,{schema:1,lab:previous,reports:previousReports,submissions});throw e;}
    }
    catch(e){reports.sync(previous);throw e;}
    lab=next;submissions=history;
    photos.clean(previous,next);
  }
  function syncOrders(store=readStore()){
    const next=syncLabOrders(lab,store);
    if(next!==lab)commit(next);
  }
  syncOrders();
  if(!fs.existsSync(file))commit(lab);
  if(!fs.existsSync(gridFile))replace(gridFile,[...books]);
  const saveLab=countQueue({get:()=>lab,commit,serial,image:photos.image,readCount});
  let inbox;
  // The demo may extract an explicitly selected PDF without ever opening a mailbox.
  const allowPdf=enableMailInbox===true || process.env.YZ_DEMO_QC_PDF==='1';
  const archive=libraryArchive({dir:join(dir,'library-archive'),allowPdf,readBody,json,getLab:()=>lab,commitLab:commit,getSubmissions:()=>submissions,
    inboxStatus:()=>inbox?.status() ?? null});
  // Only a dedicated host may opt into its own spool. Public demos never read a configured mailbox.
  if(enableMailInbox===true)inbox=mailInbox({dir:join(dir,'mail-inbox'),serial,ingest(body,bytes){
    if(fs.existsSync(pending))throw Error('工作台正在恢复上一次同步');
    syncOrders();
    return archive.ingest(body,bytes);
  }});

  async function route(req,res,path){
    const method=req.method,get=method==='GET';
    const ok=body=>json(res,200,{ok:true,...body});
    const fail=(code,error)=>json(res,code,{ok:false,error});
    res.setHeader('cache-control','private, no-store');
    if(fs.existsSync(pending))return fail(503,'工作台正在恢复上一次同步');
    if(!get && method!=='DELETE' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return fail(415,'仅支持 JSON');
    if(path.startsWith('/customer/') || path.startsWith('/sales/')){
      const area=path.split('/')[1];
      if(req.viewer?.role!==area)return fail(403,'无权访问');
      const rel=path.slice(area.length+1);
      if(area==='customer' && rel==='/api/project-sign'){
        const store=structuredClone(readStore());
        const local=process.env.YZ_DEMO_PROJECT_SIGN==='1'?{
          save:writeStore,ready(order){
            const context=signatureContext(lab,store,order);
            return signableSnapshot(store,order,context);
          }
        }:null;
        return confirmationPreview(req,res,{pathname:rel},store,{json,readBody},local);
      }
      const lookup=rel==='/api/lookup' && method==='POST'?JSON.parse(await readBody(req,4096)):{};
      if(!await reports.handle(req,res,area,rel,req.viewer,lookup,lab,commit,photos))return fail(403,'无效的报告请求');
      return;
    }
    if(req.viewer?.role!=='staff')return fail(403,'无权访问');
    if(path==='/mail-archive/api/library-archive' && get){
      if(new URL(req.url,'http://localhost').searchParams.get('mail')!=='1')return fail(403,'仅限邮件档案');
      syncOrders();
      return archive(req,res,{...req.viewer,canReadMail:true,canWriteArchive:false});
    }
    if(path==='/lab/api/library-archive'){
      syncOrders();
      return archive(req,res,req.viewer);
    }
    if(get && (path==='/lab/api/state' || path==='/lab/api/photo-needs'))syncOrders();
    if(path.startsWith('/gridsheet/api/')){
      const next=get?books:structuredClone(books);
      if(!get && method==='POST' && path!=='/gridsheet/api/sync' && next.size>=20)return fail(409,'工作簿数量已达上限');
      let nextLab;
      const save=()=>{
        if(get)return;
        if(nextLab){
          photos.validate(nextLab);
          const history=captureSubmissions(submissions,lab,nextLab,true);
          replace(pending,{records:read(file),books:[...books]});
          try{
            replace(file,{schema:1,lab:nextLab,reports:reports.snapshot(),submissions:history});
            replace(gridFile,[...next]);fs.unlinkSync(pending);
          }catch(e){rollbackSync();throw e;}
          lab=nextLab;submissions=history;
        }else replace(gridFile,[...next]);
        books=next;
      };
      return workbookApi(next,readBody,{get:()=>lab,commit:s=>{nextLab=s;}})(req,res,path,body=>{save();ok(body);},json,()=>{save();res.writeHead(204).end();});
    }
    if(path.startsWith('/lab/api/photo') && await photos.handle(req,res,path,lab,saveLab))return;
    if(get && path==='/lab/api/me')return ok(reviewers.profile(req,true));
    const desk=path==='/lab/api/review-desk';
    if(desk && get)return ok(reviewers.profile(req,true));
    if(desk && !reviewers.desk)return fail(403,'未开放独立评审');
    if(path==='/lab/api/state' || desk){
      if(get)return ok({state:lab,rev:lab.rev,editor:lab.editor,updatedAt:lab.updatedAt,me:{id:reviewers.current(req).id}});
      if(method!=='POST')return fail(405,'仅支持提交');
      const body=JSON.parse(await readBody(req,2000000));
      if(desk && body.action!=='grade_review')return fail(403,'仅限确认评级');
      const viewer=desk?reviewers.desk:reviewers.current(req);
      if(body.action==='edit_samples'){
        const result=editSamples(lab,body,viewer,reports.snapshot());
        if(result.error)return fail(409,result.error);
        saveLab(result.state);return ok({state:lab,rev:lab.rev});
      }
      const review=body.action==='grade_review';
      if(review && !desk)return fail(403,'请进入评级审核');
      if((review ? body.rev : body.baseState?.rev)!==lab.rev)return fail(409,'version_conflict');
      if(review && !mayReview(lab,lab.SAMPLES.find(s=>s.id===body.sampleId),viewer))return fail(403,'当前账号不能审核这份样本');
      const next=review?reviewScenario(lab,body,viewer):previewDraft(lab,body,{viewer});
      if(!next)return fail(409,'请刷新后再提交');
      saveLab(recordOperationStarts(lab,next,viewer));return ok({state:lab,rev:lab.rev});
    }
    if(path==='/lab/api/order-record'){
      let receipt;
      if(method==='POST'){
        const result=changeRecord(lab,JSON.parse(await readBody(req,32000)),reviewers.current(req));
        if(!result.state)return json(res,result.status,result.body);
        saveLab(result.state);receipt=result.body;
      }else if(!get)return fail(405,'仅支持提交');
      const orders=lab.ORDERS.map(({id,no,arch,actualStartedAt})=>({id,no,arch,actualStartedAt,notice:lab.LOADPLAN.find(p=>p.orderId===id)?.notice}));
      return ok({...receipt,orders,rev:lab.rev,canWrite:true,...(!get?{state:lab}:{})});
    }
    return fail(404,'没有此接口');
  }
  return {
    stopMailInbox:()=>inbox?.stop(),
    syncOrders,
    reservedOrders:()=>lab.ORDERS,
    signatureContext:(store,order)=>signatureContext(lab,store,order),
    canSign:(store,order,viewer,context)=>['待发起签认','待客户签认'].includes(projectStatus(store,order,context)),
    signDocument:projectDocument,
    orderSummary:(o,store,viewer)=>orderSummary(o,lab,store,viewer,viewer.role==='staff'),
    salesOrders(viewer,existing,req){
      const rows=reports.list(viewer,existing);
      return req?.headers['x-report-view']==='display'?rows.map(o=>displayOrder(o,lab)):rows;
    },
    staffOrders:store=>staffRows(lab,reports.snapshot(),store),
    suggestedSeller:()=>lab.ORD[lab.OID]?.order?.salesname,
    async handle(req,res,path){
      try {
        if(path==='/lab/api/photo-preview' && req.method==='POST')await route(req,res,path);
        else await serial(()=>route(req,res,path));
      }
      catch(err){
        if(res.headersSent)return res.end();
        const bad=err instanceof SyntaxError;
        json(res,bad?400:409,{ok:false,error:bad?'请求格式不正确':'保存未完成，请刷新核对'});
      }
    }
  };
}
