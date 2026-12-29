// Isolated demo only. These records never enter the settlement ledger.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { customerOrder, ownsOrder, saveReceipt } from '../yunzhun-staff-desk/operations.mjs';
import {customerKeys} from './lab-scenarios.mjs';
import gradeInputs from '../yunzhun-light-oa/grade-inputs.cjs';
import {labRules} from './lab-rules.mjs';
import {demoCustomers} from './roles.mjs';
import {photoPreview,isReportPhoto} from './photos.mjs';
import {originalSamples as activeSamples,currentSamples,planRuns} from './run-plan.mjs';

const summary = [ ['__ftotal','活细胞总数'], ['fviab','活力'], ['fclump','结团率'], ['fdebris','杂质比'] ];
const submitted = step => step?.state === '已提交';
const recorded=value=>typeof value==='string' || Number.isFinite(value) ? String(value).trim() : '';
const emptyPhotos=photoPreview({});

// Only a caret or superscript denotes a power: *100000 is a decimal multiplier.
function reading(value){
  const parts=recorded(value).split(/\s*[×xX*]\s*/);
  if(parts.length>2)return null;
  let result=1;
  for(const part of parts){
    const text=part.replace(/^10\s*\^\s*([+-]?\d+)$/,'1e$1')
      .replace(/^10\s*([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)$/,(_,power)=>'1e'+power.replace(/./g,c=>'0123456789+-'['⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻'.indexOf(c)]));
    if(!/^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text))return null;
    const n=Number(text);
    if(!Number.isFinite(n) || (n===0 && /[1-9]/.test(text.split(/e/i)[0])))return null;
    if(result!==0 && n!==0 && result*n===0)return null;
    result*=n;
  }
  return Number.isFinite(result)?result:null;
}
function totalText(data){
  const saved=recorded(data.__ftotal) || recorded(data.ftotal);
  if(saved)return saved;
  const volume=reading(data.fvol),concentration=reading(data.fconc);
  if(volume===null || concentration===null)return '';
  const total=volume*concentration;
  if(!Number.isFinite(total) || (total===0 && volume!==0 && concentration!==0))return '';
  if(total<1)return String(Number(total.toPrecision(15)));
  if(total<10000)return String(Math.round(total*10)/10);
  const n=total/10000;
  return (Number.isInteger(n)?n:n.toFixed(1))+' 万';
}
function reviewedSample(state, sample) {
  const review = sample.st?.dissoc?.review;
  const data = state.D?.[sample.id]?.dissoc || {};
  const grade = String(review?.grade || data.grade || '').trim().toUpperCase();
  if (review?.state !== 'passed' || !/^[ABCD]$/.test(grade)) return null;
  const items=summary.map(([key,name])=>({name,text:key==='__ftotal'?totalText(data):recorded(data[key]),
    unit:key==='__ftotal'?'':'%'}));
  return {name:sample.name,grade,at:review.at || sample.st.dissoc.at || '',items};
}

function project(state, order, sellers, clients) {
  const info = state.ORD[order.id]?.order || {};
  const seller = sellers.find(s=>order.sourceOrderId ? s.id===order.salesId : s.name===info.salesname);
  const client = clients.get(customerKeys.get(order.legacyNo || order.no));
  if (!seller) return null;
  const samples = activeSamples(state,order.id);
  const total = samples.length;
  const reviewed = samples.map(s=>reviewedSample(state,s)).filter(Boolean);
  const pending = total - reviewed.length;
  const pendingReview = order.arch?.at || order.archivedAt || order.cancelled || order.voided || order.deletedAt ? 0 :
    samples.filter(s=>!s.deletedAt && s.st?.dissoc?.state==='待审核' &&
      gradeInputs.pendingReview(s.st.dissoc,state.D[s.id]?.dissoc,info,labRules().grade)).length;
  const ready = total>0 && pending===0 && !order.voided && !order.cancelled && !order.deletedAt && !order.archivedAt;
  const plan = state.LOADPLAN.find(p=>p.orderId===order.id && p.samples?.length);
  const runs=currentSamples(state,order.id).filter(s=>!s.loadExcluded);
  const started = runs.some(s=>submitted(s.st?.load));
  const complete = runs.length && runs.every(s=>{
    const libs=state.LIBRARIES.filter(l=>l.sid===s.id && !l.voided && !l.loadExcluded);
    return libs.length>0 && libs.every(l=>!l.pendingNumber && submitted(l.st?.seq));
  });
  const [lifecycle,lifecycleLabel] = order.arch?.at ? ['done','已归档'] : complete ? ['done','已完成'] :
    started ? ['running','实验中'] : plan ? ['load','计划已确认'] : ready ? ['loadplan','待发质检报告'] :
    pendingReview ? ['loadplan','质检待审核'] : samples.some(s=>submitted(s.st?.recv)) ? ['sample','质检中'] : ['pre','待收样'];
  const qc = {ready,pending,pendingReview,total};
  if (ready) {
    qc.grade = new Set(reviewed.map(s=>s.grade)).size===1 ? reviewed[0].grade : '混合';
    qc.at = reviewed.map(s=>s.at).sort().at(-1);
    qc.report = {format:2,no:order.no,cust:info.custname,org:info.custorg,type:info.stype,species:info.species,
      site:info.site,kit:info.kittype,sort:state.sampleLists?.[order.id]?.method || state.ORD[order.id]?.dissoc?.sort || info.sort,
      issuedAt:qc.at,grade:qc.grade,samples:reviewed,preview:true};
  }
  return {id:order.id,labOrderId:order.id,no:order.no,at:info.senddate || info.visitDate,labPreview:true,
    ...(order.legacyNo?{legacyNo:order.legacyNo}:{}),...(order.sourceOrderId?{sourceOrderId:order.sourceOrderId}:{}),
    customerId:order.sourceOrderId?order.customerId:client?.id,salesId:seller.id,data:{custname:info.custname,custorg:info.custorg,salesname:seller.name,
      stype:info.stype,type:info.stype,species:info.species,kit:info.kittype,senddate:info.senddate},
    sampleCount:total,samples:samples.map(s=>({name:s.name,execCount:plan?.samples.find(x=>x.name===s.name)?.execCount})),
    lifecycle,lifecycleLabel,lifecycleGroup:lifecycle==='done'?'done':'doing',archive:order.arch,qc,
    planDelivery:plan ? {...plan.notice,delivered:true,readAt:plan.notice.read?.at} : undefined};
}

function sameReport(prior,order,state){
  if(!prior)return false;
  const snapshot=order.legacyNo && prior.no===order.legacyNo?{...prior,no:order.no}:prior;
  let next=order.qc.report;
  if(prior.format===undefined){
    // Compare the old compact projection once, before upgrading persisted reports in memory.
    const samples=activeSamples(state,order.id);
    const {format,...legacy}=next;
    legacy.sort=state.sampleLists?.[order.id]?.method || state.ORD[order.id]?.order?.sort;
    legacy.samples=next.samples.map((sample,i)=>{
      const data=state.D?.[samples[i].id]?.dissoc || {};
      return {...sample,items:summary.map(([key,name])=>({name,text:String(data[key] ?? '').trim()})).filter(it=>it.text)};
    });
    next=legacy;
  }
  // JSON persistence drops optional undefined fields. They are not an approval change.
  return isDeepStrictEqual(snapshot,next) || isDeepStrictEqual(snapshot,JSON.parse(JSON.stringify(next)));
}

// 仅 serveReport 的对客视图，绝不写回 format:2 快照。getReportView 同步接收
// {order,report,rows,state,slots}；order/rows/state 只读，返回 {report,slots}（均可省略）。
// report: 可选 title、note（仅对客附注）；senddate、visitDate、recvStatus、kit、noseq、
// parts:[{name,amount,unit}]（各文库原值 G/M）；samples 按 rows 原序，保留 name，
// 可覆盖 grade (A/B/C/D)、items:[{name,text,unit}]（下列顺序，缺项 ''，0 是有效读数）。
// slots[i]: [{label,key,read}]；空位仅 label；key 为 43 位 base64url，read() => {type,bytes}。
// JSON 与图片请求均回调；gradeCounts、各样本 gradeDesc 和 risks 在回调后按最终等级生成。
const customerReadings=[
  ['活细胞总数','个','活细胞总数'],['活细胞浓度','个/mL'],['活率','%','活力'],
  ['结团率','%','结团率'],['碎片率','%','杂质比']
];

// 《信息更新--20261210》中的对客说明。只解释已有等级，不从读数推断等级或处置方式。
const gradeGuide=[
  {grade:'A',gradeDesc:'合格',risks:[]},
  {grade:'B',gradeDesc:'低风险',risks:['细胞捕获数可能偏低或偏高，基因检出中位数可能偏低，双胞率可能偏高。']},
  {grade:'C',gradeDesc:'中风险',risks:['细胞捕获数可能偏低或偏高，基因检出中位数和细胞有效读段数可能偏低，后续分析也可能难以改善数据质量。']},
  {grade:'D',gradeDesc:'高风险',risks:['数据极有可能无法使用。']}
];
const readingNotes=[
  ['活率','活率偏低时，细胞捕获数和基因检出中位数可能偏低，背景游离 RNA 可能增多。'],
  ['结团率','结团率偏高时，双胞或多胞率可能升高，影响数据分析。'],
  ['碎片率','细胞碎片等杂质可能降低目标细胞的捕获效率，增加背景 RNA。']
];

function reportParts(parts){
  return Array.isArray(parts)?parts.map(p=>({name:recorded(p?.name),amount:recorded(p?.amount),unit:recorded(p?.unit)})):[];
}
function customerView(order,rows,state){
  const source=order.qc.report, batch=state.ORD[order.id] || {}, info=batch.order || {};
  const noseq=info.noseq===true || info.noseq==='true' || info.seqmode==='不测序';
  let parts=noseq?[]:reportParts(info.parts);
  if(!noseq && !parts.some(p=>p.amount) && recorded(info.seqamount))
    parts=[{name:'',amount:recorded(info.seqamount),unit:recorded(info.sequnit) || 'G'}];
  const samples=source.samples.map((sample,i)=>{
    const data=state.D?.[rows[i].id]?.dissoc;
    const items=customerReadings.map(([name,unit,oldName])=>({name,unit,
      text:recorded(oldName?sample.items.find(it=>it.name===oldName)?.text:data?.fconc)}));
    return {name:sample.name,grade:sample.grade,at:sample.at,items};
  });
  return {...source,senddate:recorded(info.senddate),visitDate:recorded(info.visitDate),
    visit:info.visit===true || info.visit==='true',recvStatus:recorded(batch.recv?.ok),noseq,parts,samples};
}

// Only allow public report fields and slot URLs out, even if a template returns additional metadata.
function publicReport(source,view,slots,path){
  const gradeCounts={A:0,B:0,C:0,D:0};
  const samples=view.samples.map((sample,i)=>{
    const {grade,gradeDesc,risks}=gradeGuide.find(g=>g.grade===sample.grade);
    gradeCounts[grade]++;
    const items=customerReadings.map(([name,unit])=>({name,unit,text:recorded(sample.items.find(it=>it.name===name)?.text)}));
    const photos=slots[i].map(({label,key,read})=>({label:recorded(label),
      url:typeof read==='function' && /^[\w-]{43}$/.test(key)?path.slice(1)+'?photo='+i+'.'+key:''}));
    return {name:source.samples[i].name,at:source.samples[i].at,grade,gradeDesc,risks,items,photos};
  });
  const riskNotes=readingNotes.filter(([name])=>samples.some(s=>s.items.some(it=>it.name===name && it.text))).map(([,note])=>note);
  const grade=gradeCounts[samples[0].grade]===samples.length?samples[0].grade:'混合';
  return {format:source.format,no:source.no,issuedAt:source.issuedAt,preview:source.preview,
    org:source.org,cust:source.cust,type:source.type,species:source.species,site:source.site,sort:source.sort,
    title:recorded(view.title),note:recorded(view.note),kit:recorded(view.kit),visit:view.visit===true,
    senddate:recorded(view.senddate),visitDate:recorded(view.visitDate),recvStatus:recorded(view.recvStatus),
    noseq:view.noseq===true,parts:view.noseq===true?[]:reportParts(view.parts),grade,gradeCounts,gradeGuide,riskNotes,samples};
}

// Only an authorized report can resolve its current attachments. A replacement
// expires the old image URL without changing the approval or the send receipt.
function serveReport(req,res,order,path,state,photos,send,fail,getReportView){
  const report=order.qc.report;
  const rows=activeSamples(state,order.id);
  if(!rows.length || rows.length!==report.samples.length || rows.some((s,i)=>s.name!==report.samples[i].name || s.st?.dissoc?.review?.state!=='passed'))
    return fail('报告已更新，请重新打开',403);
  const query=new URL(req.url || path,'http://localhost').searchParams;
  res.setHeader('cache-control','private, no-store');
  let ref;
  if(query.has('photo')){
    ref=/^(0|[1-9]\d*)\.([\w-]{43})$/.exec(query.get('photo'));
    if(!ref || !rows[ref[1]] || query.getAll('photo').length!==1)return fail('照片不存在',404);
  }
  // Without a template, an image request still only resolves its own row.
  const slots=rows.map((row,i)=>ref && !getReportView && i!==Number(ref[1])?[]:photos.reportSlots(state,row,report.sort,order.code));
  const base=customerView(order,rows,state);
  let override;
  try {
    override=getReportView?.({order:structuredClone(order),report:base,rows:structuredClone(rows),state,slots});
  } catch {
    return fail('报告暂时无法读取',503);
  }
  const view=override?.report?{...base,...override.report}:base;
  const supplied=override?.slots ?? slots;
  // Apply the same allowlist to JSON and image lookups, including legacy view providers.
  const pictures=Array.isArray(supplied) && supplied.map(row=>Array.isArray(row)?row.filter(isReportPhoto):null);
  if(!Array.isArray(view.samples) || view.samples.length!==rows.length || !Array.isArray(pictures) || pictures.length!==rows.length ||
    rows.some((row,i)=>view.samples[i]?.name!==row.name || !gradeGuide.some(g=>g.grade===view.samples[i]?.grade) ||
      !Array.isArray(view.samples[i]?.items) || !Array.isArray(pictures[i])))return fail('报告已更新，请重新打开',403);
  if(ref){
    // A template may read a local file. Never send its path or an I/O error to a customer.
    let image;
    try {image=pictures[ref[1]].find(s=>s.key===ref[2])?.read?.();}
    catch (error){return error?.code==='ENOENT'?fail('照片未上传',404):fail('照片暂时无法读取',503);}
    if(!(image?.bytes instanceof Uint8Array) || !image.bytes.length || !/^image\/(?:jpeg|png|webp)$/.test(image.type))return fail('照片不存在',404);
    res.writeHead(200,{'content-type':image.type,'content-length':image.bytes.length,'x-content-type-options':'nosniff'});
    res.end(image.bytes);
    return true;
  }
  return send(200,{report:publicReport(report,view,pictures,path)});
}

// Project the same sample list into the read-only desk, never into the financial store.
export function staffRows(state,orders,store){
  const known=new Set(store.orders.map(o=>o.no));
  return orders.filter(o=>!o.sourceOrderId && !known.has(o.no) && !known.has(o.legacyNo)).map(o=>{
    const info=state.ORD[o.id].order;
    const archived=o.lifecycle==='done';
    const company=store.companies?.find(c=>c.name===info.custorg);
    return {id:o.id,no:o.no,legacyNo:o.legacyNo,at:o.at,customerId:o.customerId,customerName:info.custname,
      companyName:info.custorg,companyId:company?.id || info.custorg,labPreview:true,
      data:{...info,send:info.senddate,kit:info.kittype},sampleCount:o.samples.length,samples:o.samples,
      lifecycle:o.lifecycle,lifecycleLabel:o.lifecycleLabel,lifecycleGroup:archived?'done':o.lifecycle==='loadplan' && o.qc.ready?'staff':'lab',
      archive:o.archive,actualStartedAt:state.ORDERS.find(row=>row.id===o.id)?.actualStartedAt,
      stage:archived?'completed':o.lifecycle==='pre'?'receiving':'processing',passedSteps:o.lifecycle==='pre'?0:undefined};
  });
}

export function portalRows(orders,customerId,existing){
  const known=new Set(existing.map(o=>o.no));
  const viewer={role:'customer',scope:'customer',customerId,id:'demo-portal'};
  return orders.filter(o=>!o.sourceOrderId && ownsOrder(viewer,o) && !known.has(o.no) && !known.has(o.legacyNo)).map(o=>{
    const item=customerOrder(viewer,o);
    delete item.qc;
    delete item.lifecycleLabel;
    return item;
  });
}

export function reportDesk({sellers,customers=demoCustomers(),initialReports=[],readBody,json,getReportView,readStore}) {
  const clients=new Map(customers.map(c=>[c.key,c]));
  // Retain the link and receipt only while the approved snapshot and owner still match.
  let orders = initialReports;
  function sync(state) {
    const previous = new Map(orders.map(o=>[o.id,o]));
    orders = state.ORDERS.map(row=>project(state,row,sellers,clients)).filter(Boolean);
    for (const o of orders) {
      if (!o.qc.ready || o.archive?.at) continue;
      const old = previous.get(o.id);
      if (old?.code && old.salesId===o.salesId && old.customerId===o.customerId && old.sourceOrderId===o.sourceOrderId &&
          sameReport(old.qc?.report,o,state)) {
        o.code = old.code;
        if (old.reportSentAt) {
          o.reportSentAt = old.reportSentAt;
          o.reportSentBy = old.reportSentBy;
          if(old.reportFieldsOnly)o.reportFieldsOnly=true;
          if (o.lifecycle==='loadplan') o.lifecycleLabel='待确认上机次数';
        }
      } else o.code = 'YQ-' + randomUUID().replaceAll('-','').toUpperCase();
    }
  }
  function list(viewer,existing) {
    const known = new Set(existing.map(o=>o.no));
    const mine=orders.filter(o=>ownsOrder(viewer,o));
    const linked=new Map(mine.filter(o=>o.sourceOrderId).map(o=>[o.sourceOrderId,o]));
    const extra=mine.filter(o=>!o.sourceOrderId && !known.has(o.no) && !known.has(o.legacyNo));
    const rows=existing.filter(o=>ownsOrder(viewer,o)).map(o=>{
      const lab=linked.get(o.id);
      if(!lab || lab.no!==o.no || lab.customerId!==o.customerId || o.archive?.at || o.cancelled || o.voided || o.deletedAt)return o;
      // Keep the business ID for quotes and signatures. Only lab actions target the lab ID.
      return {...o,labOrderId:lab.id,labReports:true,qc:lab.qc,reportCode:lab.code,reportSentAt:lab.reportSentAt,
        ...(lab.reportSentBy?{reportSentBy:lab.reportSentBy}:{}),...(lab.reportFieldsOnly?{reportFieldsOnly:true}:{}),
        labSamples:lab.samples,
        planDelivery:lab.planDelivery,archive:lab.archive,
        ...(o.lifecycle==='sign' || o.signed?{}:{lifecycle:lab.lifecycle,lifecycleLabel:lab.lifecycleLabel,lifecycleGroup:lab.lifecycleGroup})};
    });
    return extra.concat(rows);
  }
  async function handle(req,res,area,rel,viewer,lookup,state,update,photos=emptyPhotos) {
    const send = (status,obj)=>{json(res,status,{ok:status===200,...obj});return true;};
    const fail = (error,status=409)=>send(status,{error});
    if (area==='customer') {
      const login = rel==='/api/lookup';
      const token = String(req.headers['x-view-token'] || '');
      const key = login ? String(lookup.code || '').trim().toUpperCase() : token.slice(3);
      if (login ? !key.startsWith('YQ-') : !token.startsWith('qc:')) {
        const match=/^\/api\/qc-report\/([^/]+)$/.exec(rel);
        if(!match || viewer?.role!=='customer' || viewer.scope!=='customer')return false;
        if(req.method!=='GET')return fail('仅支持查看',405);
        // The existing accounting fixtures use their old order number as the business ID.
        const id=match[1];
        const order=orders.find(o=>ownsOrder(viewer,o) && (o.id===id || o.sourceOrderId===id ||
          (!o.sourceOrderId && o.legacyNo===id && o.id==='lab-'+id)));
        if(!order?.code || !order.qc.ready || order.archive?.at)return fail('暂无质检报告',404);
        return serveReport(req,res,order,rel,state,photos,send,fail,getReportView);
      }
      if (rel==='/api/exit') return send(200,{});
      const order = orders.find(o=>o.code && o.code===key && o.qc.ready && !o.archive?.at);
      if (!order) return fail('invalid_code',403);
      const guest = {role:'customer',scope:'order',orderId:order.id,id:'local-report'};
      const item = customerOrder(guest,order);
      if (login || rel==='/api/session') return send(200,{token:'qc:'+key,scope:'order',reportOnly:true,
        orders:[item],intakes:[],customer:{name:order.data.custname,company:order.data.custorg}});
      if (req.method==='GET') {
        if (rel==='/api/orders') return send(200,{orders:[item],intakes:[]});
        if (rel==='/api/orders/'+order.id) return send(200,{order:item});
        if (rel==='/api/qc-report/'+order.id) return serveReport(req,res,order,rel,state,photos,send,fail,getReportView);
      }
      return fail('此链接仅限查看指定单据',403);
    }
    const match = /^\/api\/orders\/([^/]+)\/(report-sent|load-plan)$/.exec(rel);
    if (area!=='sales' || !match || !match[1].startsWith('lab-')) return false;
    if (req.method!=='POST') return fail('仅支持提交',405);
    if (!req.headers['content-type']?.startsWith('application/json')) return fail('请提交 JSON',415);
    const body = JSON.parse(await readBody(req,64000));
    const order = orders.find(o=>o.id===match[1] && ownsOrder(viewer,o));
    if (!order) return fail('无权操作该单',403);
    if (!order.qc.ready || !order.code || body.code!==order.code || order.archive?.at) return fail('报告已更新，请重新打开');
    if (match[2]==='report-sent') {
      if (!order.reportSentAt && order.lifecycle!=='loadplan') return fail('订单状态已改变');
      const first=!order.reportSentAt;
      const at=saveReceipt(order,viewer);
      if(first)order.reportFieldsOnly=true;
      if (order.lifecycle==='loadplan') order.lifecycleLabel='待确认上机次数';
      return send(200,{at,reportSentAt:at});
    }
    const previous=state.LOADPLAN.find(p=>p.orderId===order.id);
    const parent=order.sourceOrderId && readStore?.().orders.find(o=>o.id===order.sourceOrderId);
    if (!order.reportSentAt || (previous ? previous.notice?.revision!==body.revision || order.lifecycle!=='load' :
      order.lifecycle!=='loadplan' || !!body.revision) || parent?.signed || parent?.sign?.draft || parent?.sign?.snapshot ||
      parent?.cancelled || parent?.voided || parent?.deletedAt) return fail('请核对报告、已执行记录和最新计划');
    const items = body.samples;
    if (!Array.isArray(items) || items.length!==order.samples.length ||
        new Set(items.map(x=>x?.name)).size!==items.length || items.some((x,i)=>!x?.name || x.name!==order.samples[i].name ||
          !Number.isSafeInteger(x.execCount) || x.execCount<0 || x.execCount>999)) return fail('请核对本单样本和次数',400);
    let planned;
    try{planned=planRuns(state,order,items,previous,viewer);}catch(error){return fail(error.message);}
    const {next,notice}=planned;
    update(next);
    return send(200,{planDelivery:{...notice,delivered:true}});
  }
  return {sync,list,handle,snapshot:()=>orders};
}
