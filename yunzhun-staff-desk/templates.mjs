import {formKeys,formLibrary,nextForm,readReplacement,wordFile} from './forms.mjs';

// Legal and contact details belong to the document, not to the notification link.
const defaults={
  confirmation:{title:'检测/分析服务项目确认单',note:'请核对服务项目、数量和金额，确认无误后签署。'},
  invite:'【云准】{客户}，您好！我是云准的{销售}。\n这批{服务}样本麻烦您点开链接登记一下，核对单位和联系人，补充送样日期、样本类型和样本数量（必填，1 至 24 的正整数）。样本名称均为选填。谢谢您！',
  reportMessage:'【云准】{客户}，您好！我是云准的{销售}。\n您这批 {样本数} 份样本的质检报告出来了（订单号：{订单号}）。\n请查看报告，有问题随时联系我。',
  sign:'【云准】{客户}，您好！我是云准的{销售}。\n这是您这次的项目服务确认单（订单号：{订单号}）。请核对服务内容和金额，有需要调整的地方请告诉我。谢谢您！'
};
const variables={invite:['客户','销售','服务'],reportMessage:['客户','销售','订单号','样本数'],sign:['客户','销售','订单号']};

export function templateLibrary(store){
  const config=store.documentTemplates || {};
  const items={...defaults,companySeal:store.seals?.companySeal || ''};
  for(const k of Object.keys(defaults))if(config[k]!=null)items[k]=config[k];
  return {items,defaults,variables,revision:config.revision || 0,updated:Object.fromEntries(Object.entries(config.updated || {}).filter(([k])=>Object.hasOwn(items,k)))};
}

// Old receipts retain their issued heading. There is no editable report body for new reports.
export function reportTemplateAt(store,sentAt){
  const history=store.documentTemplates?.reportHistory;
  const old=sentAt && Array.isArray(history) && history.findLast(r=>Date.parse(r.at)<=Date.parse(sentAt))?.value;
  return {title:old?.title || '质检报告',note:old?.note || ''};
}

function parseValue(key,value){
  if(key==='confirmation'){
    if(typeof value?.title!=='string' || typeof value.note!=='string' || !value.title.trim() || value.title.length>60 || /[\r\n]/.test(value.title) || value.note.length>2400)
      throw Error('请检查标题和正文长度');
    return {title:value.title.trim(),note:value.note.trim()};
  }
  if(!Object.hasOwn(variables,key) || typeof value!=='string' || !value.trim() || value.length>1200)throw Error('请检查通知正文');
  const literal=value.replace(/\{([^{}]+)\}/g,(token,name)=>variables[key].includes(name)?'':token);
  if(/[{}]/.test(literal))throw Error('正文含未支持的变量');
  if(/https?:\/\/|www\./i.test(value))throw Error('通知链接由系统生成');
  return value.trim();
}

export async function templateRoute(host,req,res,path,viewer,validateImage){
  const {json,serial,readBody,readStore,writeStore}=host;
  const send=(status,body)=>{json(res,status,{ok:status===200,...body});return true;};
  const fail=(status,error)=>send(status,{error});
  res.setHeader('Cache-Control','private, no-store');
  if(path==='/api/notification-templates'){
    if(!viewer?.id || viewer.role!=='sales')return fail(403,'仅销售可用');
    if(req.method!=='GET')return fail(405,'仅可查看');
    const {items,revision}=templateLibrary(await readStore());
    return send(200,{revision,messages:{invite:items.invite,report:items.reportMessage,sign:items.sign}});
  }
  if(!viewer?.id || viewer.role!=='staff' || viewer.canManageTemplates!==true)return fail(403,'无模板管理权限');
  const library=store=>({...templateLibrary(store),forms:formLibrary(store)});
  if(req.method==='GET'){
    const store=await readStore(),params=new URL(req.url,'http://localhost').searchParams;
    if(!params.has('download'))return send(200,library(store));
    const key=params.get('download');
    if(!formKeys.includes(key))return fail(400,'没有这个单据模板');
    if(params.has('revision') && params.get('revision')!==String(store.documentTemplates?.revision || 0))return fail(409,'模板已被更新，请刷新核对');
    const {file,bytes}=await wordFile(store,key);
    res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'content-disposition':`attachment; filename*=UTF-8''${encodeURIComponent(file)}`,'content-length':bytes.length});
    res.end(bytes);return true;
  }
  if(req.method!=='POST')return fail(405,'不支持此操作');
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return fail(415,'请求格式不正确');
  let key,value,revision,preview;
  try{({key,value,revision,preview}=JSON.parse(await readBody(req,485000)));}catch{return fail(400,'模板格式或大小不正确');}
  if(typeof key!=='string' || !Number.isSafeInteger(revision))return fail(400,'请重新载入模板');
  const form=key==='paper' && formKeys.includes(value?.key)?value.key:null;
  if(preview!==undefined && (!form || preview!==true))return fail(400,'请核对预览内容');
  if(form){
    try{value=await readReplacement(form,value);}catch{return fail(400,'请使用对应的空白 Word 模板，仅修改说明或条款，每段 1 至 500 字。');}
  }else if(key==='companySeal'){
    if(!await validateImage(value))return fail(400,'请选择 350 KB 以内的 PNG、JPEG 或 WebP 图片');
  }else{
    try{value=parseValue(key,value);}catch(e){return fail(400,e.message);}
  }
  return serial(async()=>{
    const store=structuredClone(await readStore()),lib=templateLibrary(store);
    if(lib.revision!==revision)return fail(409,'模板已被更新，请刷新后核对');
    const config=store.documentTemplates ??= {},updated={at:new Date().toISOString(),by:viewer.name || viewer.id};
    if(form){
      const paper=nextForm(store,form,value);
      if(preview)return send(200,{paper});
      if(JSON.stringify(paper.lines)===JSON.stringify(formLibrary(store)[form].paper.lines))return send(200,library(store));
      (config.forms ??= {})[form]={version:paper.version,text:value,updated};
    }else{
      if(key==='companySeal')(store.seals ??= {}).companySeal=value;
      else config[key]=value;
      (config.updated ??= {})[key]=updated;
    }
    config.revision=revision+1;
    await writeStore(store);
    return send(200,library(store));
  });
}
