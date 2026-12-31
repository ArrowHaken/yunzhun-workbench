import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {signatureStage,requiresLoad,signatureDocument,acceptSignature} from '../yunzhun-staff-desk/operations.mjs';
import {fen} from '../yunzhun-staff-desk/settlement.mjs';
import {signatureContext} from './order-sync.mjs';
import {labRules} from './lab-rules.mjs';
import {serviceCategory,deleteReason} from '../yunzhun-staff-desk/services.mjs';

// A quote only becomes a document at explicit issue time. Never post these values to a ledger.
function projectTerms(store,order,context){
  const fixed=store.confirmationTotals?.[order.id];
  const judge=context.loadJudge;
  const quantity=Number(judge?.qty ?? order.loadJudge?.qty ?? order.quantity ?? (order.sampleCount || order.samples?.length || (fixed!=null?1:0)));
  if(fixed==null && (!context.confirmed || (judge && !judge.done)))return null;
  try{
    if(order.serviceItems?.length && fixed==null){
      const items=order.serviceItems;
      const experiments=items.filter(i=>i.category==='实验');
      if(judge && (!judge.qty || (experiments.length?experiments.reduce((n,i)=>n+i.quantity,0):items[0].quantity)!==judge.qty))return null;
      const total=items.reduce((n,i)=>n+fen(i.total),0)/100;
      if(!fen(total))return null;
      return {total,quantity:items[0].quantity,unitPrice:items[0].unitPrice,items};
    }
    if(!Number.isSafeInteger(quantity) || quantity<1)return null;
    const total=fixed==null ? fen(order.unitPrice)*quantity : fen(fixed);
    if(!Number.isSafeInteger(total) || total<=0 || total%quantity || total>9999999999999)return null;
    return {total:total/100,quantity,unitPrice:total/quantity/100};
  }catch{return null;}
}

export function projectStatus(store,order,context){
  if(order.signed || order.signedAt || order.sign?.signedAt || order.sign?.snapshot)return '已签认';
  if(order.cancelled || order.deletedAt || order.voided || order.archive?.at || order.archivedAt || order.sign?.archivedAt ||
    order.lifecycle==='done' || order.lifecycleGroup==='done' || order.sign?.revokedAt || context.invalid)return '不可发起';
  if(order.sign?.draft && order.sign.token && order.sign.version)return '待客户签认';
  if(order.sign?.token || order.sign?.code || order.signLink || order.sign?.draft || order.sign?.version || order.signCode ||
    order.signedVersions?.length)return '历史单据待核';
  const stage=signatureStage(order,context);
  if(stage==='待发起签认' && context.loadJudge?.qty===0)return '无合格份数';
  return stage==='待发起签认' && !projectTerms(store,order,context) ? '项目金额或数量待核' : stage;
}

// 原始型号用于匹配登记与实验记录。服务全称只用于展示和新签单，不参与计费分类。
function projectService(order,context){
  const d=order.data || {};
  const kit=String(d.kit || '').trim() || String(d.kittype || '').trim() || String(context.intake?.kit || '').trim();
  const original=String(order.serviceType || d.serviceType || order.quoteServiceName || '').trim() || kit;
  const model=kit || original;
  if(model && !order.parentOrderId && !order.serviceItems?.length && requiresLoad(order) && labRules().rules.has(model)){
    return {kit:model,serviceType:model+'单细胞测序服务',category:serviceCategory(original)};
  }
  return {kit,serviceType:original,category:serviceCategory(original || '检测/分析服务')};
}

export function projectDocument(store,order,context,displayNo){
  const {intake={},loadJudge:judge}=context,d=order.data || {};
  const customer=store.customers?.find(c=>c.id===order.customerId);
  const {kit,serviceType,category}=projectService(order,context);
  const terms=projectTerms(store,order,context);
  if(!terms)throw Error('项目金额或数量待核');
  const company=store.companies?.find(c=>c.id===(customer?.companyId || order.companyId));
  const type=company?.kind==='personal'?'个人':company?.type || (order.companyName || d.custorg?'单位':'');
  const parent=order.parentOrderId && store.orders.find(o=>o.id===order.parentOrderId);
  const added=parent?.additions?.find(a=>a.orderId===order.id);
  const planNote=added?(order.serviceKind==='analysis'?'原单 '+parent.no+'，按选中的 '+added.quantity+' 份样本计费。':
    '原单 '+parent.no+'，本次加测 '+added.quantity+added.unit+'。'+(added.amounts?.length?added.amounts.map(a=>a.ref+' '+a.quantity+added.unit).join('、'):added.refs.join('、'))):
    judge?.done?'原送 '+(intake.count || order.sampleCount || order.samples?.length || judge.total)+' 份，计划 '+judge.total+' 份，合格 '+judge.qty+
      ' 份，本次计费 '+judge.qty+' 份。'+(judge.failed?.length?judge.failed.join('、')+' 未通过，不计费。':''):'';
  return {kind:'project',orderNo:order.no,displayNo,...terms,
    category,customerContact:intake.agent || d.agent || order.customerName || d.custname,companyType:type,planNote,
    customerName:order.customerName || d.custname,companyName:order.companyName || d.custorg,
    sendDate:d.senddate || d.send || intake.send || d.visitDate || intake.visitDate || order.at,phone:intake.phone || d.phone || customer?.phone || customer?.phones?.[0] || '',
    provider:'云准医药科技（广州）有限公司',serviceType:serviceType || '检测/分析服务',kit,
    libraryType:[...new Set((intake.parts?.length?intake.parts:d.parts || []).map(p=>p.name).filter(Boolean))].join('、'),
    note:intake.authorRole==='customer'?intake.remark || '':'',
    samples:judge?.passed || (order.samples || []).map(s=>typeof s==='string'?s:s.name || s.sampleName || '')};
}

// A pending signature may be reopened, but changed results must not authorize a stale amount.
export function signableSnapshot(store,order,context){
  if(context.invalid || signatureStage(order,context)!=='待发起签认')return false;
  const draft=order.sign?.draft;
  if(!draft || !context.loadJudge)return true;
  const terms=projectTerms(store,order,context);
  return !!terms && terms.total===draft.total && terms.quantity===draft.quantity &&
    JSON.stringify(context.loadJudge.passed)===JSON.stringify(draft.samples);
}

function uppercaseYuan(value){
  const amount=fen(value),digits='零壹贰叁肆伍陆柒捌玖';
  const yuan=String(Math.floor(amount/100)),jiao=Math.floor(amount/10)%10,cents=amount%10;
  let text='',zero=false,section=false;
  for(const [i,c] of [...yuan].entries()){
    const pos=yuan.length-i-1;
    if(c==='0')zero=!!text;
    else{
      text+=(zero?'零':'')+digits[c]+['','拾','佰','仟'][pos%4];
      zero=false;section=true;
    }
    if(pos%4===0){
      if(section)text+=['','万','亿'][pos/4];
      section=false;
    }
  }
  return (text || '零')+'元'+(jiao?digits[jiao]+'角':cents && text?'零':'')+
    (cents?digits[cents]+'分':jiao?'':'整');
}


// A forwarded link is good for one frozen version only. Old sign.html tokens
// and ordinary customer sessions must not grant access to this endpoint.
export function projectKey(sign){
  if(!sign?.token || !sign.version || sign.revokedAt)return '';
  return createHash('sha256').update(JSON.stringify(['project-sign',sign.token,sign.version])).digest('hex');
}
export function projectLink(sign,portalBase='/customer/'){
  const key=projectKey(sign);
  return key?portalBase+'?sign='+key:'';
}

async function handwriting(src){
  if(typeof src!=='string' || src.length>400000 || !src.startsWith('data:image/png;base64,'))return false;
  const data=src.slice('data:image/png;base64,'.length),bytes=Buffer.from(data,'base64');
  if(!bytes.length || bytes.toString('base64')!==data)return false;
  const sharp=createRequire(import.meta.url)('sharp');
  try{
    const input=sharp(bytes,{failOn:'warning',limitInputPixels:4000000}),meta=await input.metadata();
    if(meta.format!=='png' || meta.pages>1 || meta.width<32 || meta.height<16)return false;
    // Count visible ink on white, excluding blank, solid and single-tap canvases.
    const pixels=await input.flatten({background:'#fff'}).greyscale().raw().toBuffer();
    let left=meta.width,top=meta.height,right=0,bottom=0,ink=0;
    for(let i=0;i<pixels.length;i++)if(pixels[i]<200){
      const x=i%meta.width,y=Math.floor(i/meta.width);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);ink++;
    }
    return ink>=24 && ink<pixels.length*0.8 && right-left>=8 && bottom-top>=4;
  }catch{return false;}
}

export async function confirmationPreview(req,res,url,store,{json,readBody},local=null){
  res.setHeader('Cache-Control','private, no-store');
  const fail=(status,error)=>json(res,status,{ok:false,error});
  const key=req.headers['x-view-token'];
  if(!url.pathname.endsWith('/api/project-sign'))return fail(410,'请联系销售重新发送客户签署链接');
  const order=typeof key==='string' && /^[a-f0-9]{64}$/.test(key) && store.orders.find(o=>projectKey(o.sign)===key);
  if(!order || order.cancelled || order.voided || order.deletedAt)return fail(404,'确认单已失效');
  const {sign}=order;
  let doc;
  try{doc=signatureDocument(order);}catch{return fail(404,'确认单已失效');}
  if(doc.kind!=='project')return fail(404,'确认单需重新核对');
  const canSign=()=>!!local && !order.signed && !order.signedAt && !sign.signedAt && !sign.snapshot &&
    !sign.archivedAt && !order.archive?.at && !order.archivedAt && !order.quotePending &&
    order.lifecycle!=='done' && order.lifecycleGroup!=='done' && local.ready(order);
  if(req.method==='POST'){
    if(!canSign())return fail(409,'确认单已签署或状态已更新，请重新查看');
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return fail(415,'请提交签署信息');
    let body;
    try{body=JSON.parse(await readBody(req,405000));}catch{return fail(400,'请检查签名格式和大小');}
    const signer=typeof body?.signer==='string' && body.signer.trim();
    if(!signer || signer.length>60 || /[\x00-\x1f]/.test(signer) || body.version!==sign.version || body.agreed!==true)
      return fail(409,'请重新核对确认单和签署信息');
    if(!await handwriting(body.signature))return fail(400,'请在签名区手写完整签名');
    doc=acceptSignature(order,body.version,signer,new Date().toISOString(),body.signature);
    order.signed=true;order.lifecycle='running';order.lifecycleLabel='已签认';order.lifecycleGroup='lab';
    order.sign.no ||= 'QR-'+order.no.replace(/^PO-/,'');
    store.financeRevision=(store.financeRevision || 0)+1;
    await local.save(store);
  }else if(req.method!=='GET')return fail(405,'不支持此操作');
  const document={uppercaseYuan:uppercaseYuan(doc.total)};
  for(const name of ['orderNo','displayNo','total','quantity','unitPrice','customerName','companyName','sendDate','phone',
    'provider','serviceType','kit','libraryType','note','samples','companySeal','confirmationTemplate','providerPhone',
    'providerDate','signedAt','signer','signature','companyType','customerContact','planNote','items','paper'])if(doc[name]!=null)document[name]=doc[name];
  if(doc.sellerSignature){
    const {name,phone,signature}=doc.sellerSignature;
    document.sellerSignature={name,phone,signature};
  }
  return json(res,200,{ok:true,document,version:sign.version,canSign:canSign()});
}

export function orderSummary(o,labState,store,viewer,staffView,portalBase){
  const source=viewer.role!=='customer' && !o.labPreview && store.orders.find(row=>row.id===o.id);
  const context=source && signatureContext(labState,store,source);
  if(viewer.role==='sales'){
    const reason=deleteReason(store,source,viewer,context);
    o={...o,canDelete:!reason,deleteReason:reason};
  }
  if(source && !source.parentOrderId && (viewer.role==='sales' || (staffView && viewer.canWriteFinance))){
    o={...o,serviceSamples:context.confirmed && !context.invalid?context.serviceSamples || []:[],
      canEditServiceItems:viewer.role==='sales' && !!context.confirmed && store.confirmationTotals?.[source.id]==null};
  }
  let signLink='';
  if(source && !o.signed && !o.sign?.signedAt && !o.sign?.snapshot){
    const projectStage=projectStatus(store,source,context);
    // 在列表脱敏前按原单版本生成链接，不采用旧列表缓存的阶段或地址。
    if(!staffView && viewer.role==='sales' && source.salesId===viewer.id && projectStage==='待客户签认'){
      signLink=projectLink(source.sign,portalBase);
    }
    const serviceType=o.sign?.draft?.serviceType || projectService(source,context).serviceType;
    const ready=['待发起签认','待客户签认'].includes(projectStage);
    o={...o,projectStage,...(serviceType?{serviceType}:{}),requiresLoad:requiresLoad(source),canIssueProject:projectStage==='待发起签认',
      ...(context.loadJudge?{loadJudge:context.loadJudge}:{}),
      ...(ready?{lifecycle:'sign',lifecycleGroup:'staff',lifecycleLabel:projectStage}:
        projectStage==='无合格份数'?{lifecycleLabel:'无合格份数，不计费'}:
        o.lifecycle==='sign'?{lifecycle:'pending',lifecycleLabel:projectStage}:{})};
  }
  if(o.sign || o.signedVersions || o.signLink || signLink){
    o=structuredClone(o);
    for(const doc of [o.sign?.draft,o.sign?.snapshot,...(o.signedVersions || [])])if(doc){
      delete doc.sellerSignature;delete doc.companySeal;delete doc.confirmationTemplate;delete doc.signature;delete doc.providerPhone;delete doc.paper;
      if(doc.kind==='project'){delete doc.phone;delete doc.note;delete doc.samples;}
    }
    delete o.signCode;
    if(signLink)o.signLink=signLink;
    else delete o.signLink;
    if(o.sign){delete o.sign.token;delete o.sign.code;delete o.sign.signature;}
  }
  return o;
}
