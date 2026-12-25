// 云表文档与接口不一定在同一目录，三个工作台都把本模块挂在接口旁。
const api=new URL('./library-archive',import.meta.url).href;
const MiB=1024*1024;
const accept='.pdf,.xlsx,.xls,.csv,.docx,.png,.jpg,.jpeg,.webp';
const text=v=>String(v ?? '').trim();
const display=v=>text(v) || '—';
const amount=(v,unit='G')=>text(v)?`${text(v)} ${unit}`:'—';
const size=n=>n<1024?`${n} B`:n>=1048576?`${(n/1048576).toFixed(2)} MiB`:`${Math.ceil(n/1024)} KiB`;
const dateCN=date=>date.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
const time=v=>/(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v))
  ? new Date(v).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'}).slice(0,16) : display(v);
const isImage=file=>/^image\/(png|jpe?g|webp)$/i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name);

function add(parent,tag,content,cls){
  const el=document.createElement(tag);
  if(content!=null)el.textContent=content;
  if(cls)el.className=cls;
  parent.append(el);
  return el;
}

function readFile(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onabort=reader.onerror=()=>reject(Error('无法读取原件：'+file.name));
    reader.readAsDataURL(file);
  });
}

async function request(query,body){
  const res=await fetch(api+query,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(body?60000:15000),
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const result=await res.json();
  if(!res.ok || !result.ok){
    const error=Error(result.error || '档案请求失败，请稍后重试');
    error.status=res.status;
    throw error;
  }
  return result;
}

function viewImage(parent,file,url){
  const viewer=add(parent.closest('.yz-library-archive'),'dialog',null,'la-viewer');
  viewer.setAttribute('aria-label',file.name);
  const bar=add(viewer,'div',null,'la-line');
  add(bar,'strong',file.name);
  const close=add(bar,'button','×');close.type='button';close.setAttribute('aria-label','关闭大图');
  close.onclick=()=>viewer.close();viewer.onclose=()=>viewer.remove();
  const frame=add(viewer,'div'),image=add(frame,'img');
  image.src=url;image.alt=file.name;image.title='切换原始尺寸';
  image.onclick=()=>image.classList.toggle('la-full');
  viewer.showModal();
}

function attachment(parent,file){
  const url=api+'?file='+encodeURIComponent(file.id);
  const item=add(parent,'div',null,'la-attachment');
  if(isImage(file)){
    const preview=add(item,'a');
    preview.href=url;preview.target='_blank';preview.rel='noopener';preview.title='查看原图';
    preview.onclick=e=>{
      if(e.metaKey || e.ctrlKey || e.shiftKey)return;
      e.preventDefault();viewImage(parent,file,url);
    };
    const image=add(preview,'img');
    image.alt=file.name;image.loading='lazy';image.onerror=()=>{preview.textContent='无法预览';};image.src=url;
  }
  const download=add(item,'a',file.name);
  download.href=url;download.download=file.name;download.title='下载原件';
  if(file.size!=null)add(item,'small',size(file.size));
}

function history(parent,rows,reports,ref){
  parent.replaceChildren();
  const visible=rows.filter(r=>!ref || r.ref===ref);
  const overview=visible.length>4?add(parent,'details',null,'la-overview'):parent;
  if(overview!==parent)add(overview,'summary',`查看 ${visible.length} 个编号的送测记录`);
  for(const r of visible){
    const line=add(overview,'div',null,'la-summary');
    const id=add(line,'div');
    add(id,'strong',r.ref);add(id,'small',r.vendor);
    add(line,'span',r.unitConflict?'送测单位待核对':`已送 ${amount(r.sent,r.unit)} · 剩余 ${amount(r.remaining,r.unit)} · 总量 ${amount(r.total,r.unit)}`);
    add(line,'span',`${display(r.reportCount)} 份报告${r.locked?' · 只读':''}`);
    if(r.batches?.length){
      const batches=add(line,'details');
      add(batches,'summary',`送测 ${r.batches.length} 批`);
      for(const batch of r.batches)add(batches,'div',[time(batch.at),batch.vendor,amount(batch.amount,batch.unit)].filter(Boolean).join(' · '));
    }
  }
  if(!visible.length){add(parent,'p',ref?'本单未找到该编号':'本单尚无关联编号','la-empty');return;}
  const current=reports.filter(report=>!ref || report.refs.includes(ref));
  add(parent,'h3',`历史报告 · ${current.length} 份`);
  if(!current.length)add(parent,'p','暂无外送库检报告','la-empty');
  for(const report of current){
    const article=add(parent,'article');
    const head=add(article,'div',null,'la-line');
    add(head,'strong',display(report.vendor));
    if(report.externalNo)add(head,'span',report.externalNo);
    if(report.reportDate)add(head,'span','报告日期 '+report.reportDate);
    if(text(report.receivedAt))add(head,'small',`收到日期 ${time(report.receivedAt)}`);
    const ids=ref?[ref]:report.refs;
    const groups=new Map(['',...ids].map(id=>[id,{fields:[],files:[]}]));
    for(const field of report.fields)groups.get(field.ref || '')?.fields.push(field);
    for(const file of report.files)groups.get(file.ref || '')?.files.push(file);
    for(const [id,{fields,files}] of groups){
      if(!id && !fields.length)continue;
      const fold=id && (ids.length>3 || fields.length>12);
      const section=add(article,fold?'details':'section',null,'la-group');
      const title=add(section,fold?'summary':'h4',id || '整份报告');
      if(fold){
        section.open=id===ids[0];
        add(title,'small',` · ${fields.length} 项数据 · ${files.length} 份附件`);
      }
      const list=fields.length && add(section,'dl');
      for(const field of fields){
        add(list,'dt',field.name);
        const value=add(list,'dd',display(field.value));
        if(field.unit)add(value,'small',field.unit);
      }
      if(id)for(const file of files.filter(isImage))attachment(section,file);
    }
    if(report.note)add(article,'p',report.note,'la-note');
    // 先列各编号的数据和图片，原件按编号归组，整份报告的附件只出现一次。
    for(const id of [...ids,'']){
      const originals=groups.get(id).files.filter(file=>!id || !isImage(file));
      if(!originals.length)continue;
      const section=add(article,'section',null,'la-originals');
      add(section,'h4',id?`${id} · 原件`:'整份报告原件');
      for(const file of originals.sort((a,b)=>isImage(b)-isImage(a)))attachment(section,file);
    }
  }
}

const editor=`<h3>新增报告</h3>
  <div class="la-meta">
    <label>外送公司<input name="vendor" list="la-vendors" maxlength="160" required></label><datalist id="la-vendors"></datalist>
    <label>收到日期<input name="receivedAt" type="date" required></label>
    <label>外部报告号<input name="externalNo" maxlength="160"></label>
    <label hidden>报告日期<input name="reportDate" type="date"></label>
  </div>
  <div class="la-line"><b>关联编号</b><label class="la-check"><input type="checkbox" name="all">全选</label></div>
  <div class="la-refs"></div>
  <div class="la-pdfs" aria-live="polite"></div>
  <div class="la-line"><b>报告数据</b><button type="button" data-add>＋ 添加一行</button></div>
  <div class="la-fields"></div>
  <div class="la-line"><b>原件与图片</b><small data-size></small>
    <button type="button" data-upload>添加原件</button>
    <input type="file" data-library-file multiple accept="${accept}" hidden aria-label="选择原件"></div>
  <div class="la-files"></div>
  <label>备注<textarea name="note" rows="2" maxlength="6000"></textarea></label>`;

function startEditor(form,rows,ref,message,canExtractPdf,controls){
  form.innerHTML=editor;
  const $=selector=>form.querySelector(selector),{vendor,receivedAt,externalNo,reportDate,all}=form.elements;
  const files=new Map(),pdfs=new Map(),picker=$('[type=file]'),maxMiB=canExtractPdf?24:8;
  const pending=()=>Array.from(pdfs.values()).some(pdf=>pdf.pending);
  const refs=[...new Set(rows.map(r=>r.ref))];
  const selected=()=>Array.from(form.querySelectorAll('[name=refs]:checked'),el=>el.value);
  const manualRefs=new Map();
  const extractedValue=key=>{
    const values=new Set(Array.from(pdfs.values(),pdf=>text(pdf.meta?.[key])).filter(Boolean));
    return values.size===1?[...values][0]:'';
  };
  let dirty=false,manualVendor=false,manualNumber=false,manualDate=false;
  receivedAt.value=dateCN(new Date());
  reportDate.parentElement.hidden=!canExtractPdf;
  for(const name of new Set(rows.map(r=>r.vendor).filter(Boolean)))$('#la-vendors').append(new Option(name,name));
  vendor.oninput=()=>{manualVendor=true;};
  externalNo.oninput=()=>{manualNumber=true;};
  reportDate.oninput=()=>{manualDate=true;};
  form.oninput=()=>{dirty=true;};
  function options(select,ids,initial){
    const empty=select.name==='fieldRef' && !Array.from(select.parentElement.querySelectorAll('input')).some(input=>text(input.value));
    const old=initial ?? (empty && !ids.includes(select.value)?'':select.value);
    select.replaceChildren(new Option('整份报告',''));
    for(const id of ids)select.add(new Option(id,id));
    // 换选编号不应把已录入的数据、原图静默改挂到另一编号。
    if(old && !ids.includes(old))select.add(new Option('未勾选：'+old,old));
    select.value=old;
    select.setCustomValidity(old && !ids.includes(old)?'请重新指定所属编号':'');
    select.onchange=()=>select.setCustomValidity(select.value && !selected().includes(select.value)?'请重新指定所属编号':'');
  }
  function updateRefs(){
    const ids=selected();
    all.checked=ids.length===refs.length;all.indeterminate=ids.length>0 && !all.checked;
    const vendors=new Set(rows.filter(r=>ids.includes(r.ref)).map(r=>r.vendor));
    if(!manualVendor)vendor.value=extractedValue('vendor') || (vendors.size===1?[...vendors][0] || '':'');
    if(!manualNumber)externalNo.value=extractedValue('externalNo');
    if(!manualDate)reportDate.value=extractedValue('reportDate');
    for(const select of form.querySelectorAll('select:is([name=fieldRef],[name=fileRef]):enabled'))options(select,ids);
  }
  for(const id of refs){
    const label=add($('.la-refs'),'label',null,'la-check');
    const input=add(label,'input');input.type='checkbox';input.name='refs';input.value=id;
    input.defaultChecked=ref?id===ref:refs.length===1;
    input.onchange=()=>{manualRefs.set(id,input.checked);updateRefs();};
    label.append(id);
  }
  all.parentElement.hidden=refs.length<2;
  all.onchange=()=>{
    for(const box of form.querySelectorAll('[name=refs]')){box.checked=all.checked;manualRefs.set(box.value,all.checked);}
    updateRefs();
  };
  updateRefs();

  // 只回收由 PDF 勾选的编号。手填内容、手选编号和其他 PDF 的归属不随它一起删除。
  function syncImports(){
    const linked=new Set();
    for(const pdf of pdfs.values())for(const id of pdf.targets.values())if(id)linked.add(id);
    for(const row of form.querySelectorAll('.la-field:not([data-pdf]),.la-file:not([data-pdf])')){
      if(row.classList.contains('la-file') || Array.from(row.querySelectorAll('input')).some(i=>text(i.value)))
        linked.add(row.querySelector('select').value);
    }
    for(const box of form.querySelectorAll('[name=refs]'))
      box.checked=manualRefs.get(box.value) ?? (linked.has(box.value) || (!pdfs.size && box.defaultChecked));
    updateRefs();showSize();controls();
  }
  function assign(select,pdf,raw){
    const ids=selected();
    if(!pdf){options(select,ids,ids.length===1?ids[0]:'');return;}
    const target=raw?pdf.targets.get(raw):'';
    pdf.items.set(select,raw);
    select.parentElement.dataset.pdf=pdf.name;
    select.parentElement.hidden=target===null;
    select.disabled=!!raw && !target;
    if(select.disabled)select.replaceChildren(new Option('待指定：'+raw,''));
    else options(select,ids,target);
  }
  function addField(field,pdf){
    const row=add($('.la-fields'),'div',null,'la-field');
    row.innerHTML=`<select name="fieldRef" aria-label="数据所属编号"></select>
      <input name="fieldName" placeholder="原列名" aria-label="原列名" maxlength="160">
      <input name="fieldValue" placeholder="原值" aria-label="原值" maxlength="2048">
      <input name="fieldUnit" placeholder="单位" aria-label="单位" maxlength="80">
      <button type="button" title="删除此行" aria-label="删除此行">×</button>`;
    if(field)for(const [i,key] of ['name','value','unit'].entries())row.querySelectorAll('input')[i].value=field[key] ?? '';
    const select=row.querySelector('select');
    assign(select,pdf,field?.ref || '');
    row.querySelector('button').onclick=()=>{pdf?.items.delete(select);row.remove();};
    return row;
  }
  let placeholder=addField();
  $('[data-add]').onclick=()=>addField().querySelector('input').focus();
  const included=()=>Array.from(files).filter(([select])=>!select.parentElement.hidden);
  const bytes=items=>items.reduce((n,[,file])=>n+file.size,0);
  function showSize(){
    const items=included(),total=bytes(items),label=$('[data-size]');
    label.textContent=(items.length?size(total)+' / ':'上限 ')+maxMiB+' MiB'+(canExtractPdf?' · 单份 PDF 16 MiB':'');
    label.classList.toggle('la-error',total>maxMiB*MiB);
  }
  function removePdf(pdf){
    pdfs.delete(pdf.name);pdf.panel.remove();
    for(const select of pdf.items.keys()){
      files.delete(select);select.parentElement.remove();
    }
    if(!$('.la-field'))placeholder=addField();
    syncImports();message('');
  }
  function addFile(file,pdf){
    const item=add($('.la-files'),'div',null,'la-file');
    const label=add(item,'span',file.name);add(label,'small',size(file.size));
    const select=add(item,'select');select.name='fileRef';select.setAttribute('aria-label',file.name+' 所属编号');
    assign(select,pdf,file.ref || '');files.set(select,file);
    const remove=add(item,'button','×');remove.type='button';remove.title='移除原件';
    remove.setAttribute('aria-label','移除 '+file.name);
    remove.onclick=()=>{
      if(pdf && file===pdf.original)return removePdf(pdf);
      pdf?.items.delete(select);files.delete(select);item.remove();showSize();
    };
  }
  function mapping(pdf,raw){
    const label=add(pdf.panel,'label',null,'la-map');
    add(label,'span','原编号：'+raw);
    const select=add(label,'select');select.name='pdfTarget';select.required=true;
    select.add(new Option('请选择本单编号',''));
    for(const id of refs)select.add(new Option(id,id));
    if(pdf.targets.size>1)select.add(new Option('不导入此编号（保留原件）','-'));
    select.onchange=()=>{
      const target=select.value==='-'?null:select.value;
      pdf.targets.set(raw,target);
      if(target)manualRefs.delete(target);
      for(const [entry,id] of pdf.items)if(id===raw)assign(entry,pdf,raw);
      syncImports();message('');
    };
  }
  async function extract(file){
    const panel=add($('.la-pdfs'),'section',null,'la-pdf');
    const status=add(panel,'strong','正在提取 '+file.name+'…');
    const pdf={name:file.name,panel,pending:true,items:new Map(),targets:new Map(),original:{name:file.name,size:file.size,file}};
    pdfs.set(file.name,pdf);addFile(pdf.original,pdf);controls();
    // 文件可能在读取或请求期间被移除、同名替换，或整个草稿已关闭。
    const active=()=>panel.isConnected && pdfs.get(file.name)===pdf;
    try{
      const data=await readFile(file);
      if(!active())return;
      pdf.original.data=data;
      const {extracted}=await request('',{action:'extractPdf',name:file.name,data});
      if(!active())return;
      const {vendor,externalNo,reportDate,fields=[],files:images=[],refs:rawRefs=[],warning}=extracted;
      const rawIds=new Set([...rawRefs,...fields.map(f=>f.ref),...images.map(f=>f.ref)].filter(Boolean));
      for(const id of rawIds)pdf.targets.set(id,refs.includes(id)?id:'');
      const matched=[...pdf.targets.values()].filter(Boolean).length;
      pdf.meta={vendor,externalNo,reportDate};
      status.textContent=`${file.name} · ${fields.length} 项数据 · 匹配 ${matched}/${rawIds.size} 个编号`;
      if(warning)add(panel,'p',warning,'la-error');
      if(!matched || matched<rawIds.size)add(panel,'p',
        (matched?'部分编号未匹配。':'未匹配本单编号。')+'请逐行选择本单文库编号。','la-error');
      for(const [id,target] of pdf.targets)if(!target)mapping(pdf,id);
      if(fields.length && !Array.from(placeholder.querySelectorAll('input')).some(i=>text(i.value)))placeholder.remove();
      for(const field of fields)addField(field,pdf);
      for(const image of images){
        const encoded=/^data:image\/(?:png|jpe?g|webp);base64,/i.exec(image.data);
        if(!encoded || !isImage({name:image.name})){
          add(panel,'p','图片格式异常，未添加：'+image.name,'la-error');continue;
        }
        const n=(image.data.length-encoded[0].length)*3/4-(image.data.endsWith('==')?2:image.data.endsWith('=')?1:0);
        addFile({...image,size:n},pdf);
      }
    }catch(error){
      if(!active())return;
      status.textContent=file.name+' 提取失败，原件已保留。请重新上传或手工填写。';
      add(panel,'p',error.status?error.message:'未能读取 PDF 内容','la-error');
    }finally{
      if(active()){pdf.pending=false;syncImports();}
    }
  }
  showSize();
  $('[data-upload]').onclick=()=>picker.click();
  picker.onchange=()=>{
    const incoming=Array.from(picker.files);picker.value='';
    if(incoming.some(file=>!accept.split(',').includes(file.name.slice(file.name.lastIndexOf('.')).toLowerCase())))
      return message('支持 PDF、XLSX、XLS、CSV、DOCX、PNG、JPG、WEBP 原件');
    const automatic=file=>canExtractPdf && /\.pdf$/i.test(file.name);
    if(incoming.some(file=>automatic(file) && file.size>16*MiB))return message('单份 PDF 不能超过 16 MiB');
    const replaced=incoming.filter(automatic).map(file=>pdfs.get(file.name)).filter(Boolean);
    const retained=included().filter(([select])=>!replaced.some(pdf=>pdf.items.has(select)));
    if(incoming.reduce((n,f)=>n+f.size,bytes(retained))>maxMiB*MiB)return message(`原件合计不能超过 ${maxMiB} MiB`);
    message('');
    for(const file of incoming){
      if(!automatic(file)){addFile(file);continue;}
      if(pdfs.has(file.name))removePdf(pdfs.get(file.name));
      extract(file);
    }
    showSize();
  };
  return {
    pending,
    dirty:()=>dirty || files.size>0,
    async collect(){
      if(pending())throw Error('正在提取 PDF，请稍候');
      const refs=selected(),fields=[],items=included();
      if(bytes(items)>maxMiB*MiB)throw Error(`原件和图片合计不能超过 ${maxMiB} MiB，请移除多余附件`);
      for(const pdf of pdfs.values()){
        const targets=[...pdf.targets.values()].filter(id=>id!==null);
        if(pdf.targets.size && (!targets.length || targets.some(id=>!refs.includes(id))))throw Error('请核对 PDF 原编号与本单文库的对应关系');
        if(new Set(targets).size!==targets.length)throw Error('同一份 PDF 的不同编号不能对应同一个文库');
      }
      if(!text(vendor.value))throw Error('请填写外送公司');
      if(!refs.length)throw Error('请选择本报告对应的编号');
      for(const row of form.querySelectorAll('.la-field:not([hidden])')){
        const [name,value,unit]=Array.from(row.querySelectorAll('input'),i=>text(i.value));
        if(!name && !value && !unit)continue;
        const ref=row.querySelector('select').value;
        if(!name || !value)throw Error('请补齐数据的原列名和原值');
        fields.push({ref,name,value,unit});
      }
      const result={vendor:text(vendor.value),receivedAt:receivedAt.value,refs,externalNo:text(form.elements.externalNo.value),
        note:text(form.elements.note.value),fields,files:[]};
      if(canExtractPdf)result.reportDate=reportDate.value;
      for(const [select,file] of items)result.files.push({name:file.name,ref:select.value,data:file.data ?? await readFile(file.file || file)});
      return result;
    }
  };
}

const stageNames={order:'送样确认',plan:'上机计划',recv:'收样入库',dissoc:'组织解离',load:'上机',
  amplification:'回收扩增',library_prep:'建库',lib:'回收扩增与建库',seq:'测序',add:'加测'};

function snapshotFields(record){
  const stage=['amplification','library_prep'].includes(record.stage)?'lib':record.stage;
  const config=window.FIELDS?.stages?.find(s=>s.k===stage);
  const names=new Map((config?.pg || []).flatMap(g=>g.f.map(([key,label])=>[key,label])));
  const labels={planned:'计划次数',sampleNames:'样本',grade:'评级',parts:'文库',model:'平台型号',readlen:'读长',
    platform:'测序平台',noseq:'是否测序',remark:'备注',outGTrace:'返回量（G）',outMTrace:'返回量（M）'};
  const lines=[];
  for(const [key,value] of Object.entries(record.values)){
    if(!text(value) || /^_|^(execn|onmachine)$/.test(key))continue;
    const label=names.get(key) || labels[key];
    if(!label)continue;
    let shown=value;
    if(key==='parts' && Array.isArray(value))shown=value.map(p=>[p.name,p.amount,p.unit].filter(Boolean).join(' ')).join('、');
    else if(key==='noseq')shown=value===true || value==='true'?'否':'是';
    else if(key==='visit')shown=value===true || value==='true'?'上门':'送样';
    else if(key.endsWith('img') || /照片|图片|计数图/.test(label))shown='已登记';
    else if(typeof value==='boolean')shown=value?'是':'否';
    else if(typeof value==='object')continue;
    if(text(shown))lines.push([label,text(shown)]);
  }
  if(record.grade)lines.push(['审核等级',record.grade]);
  return lines;
}

export async function openSubmissions({orderNo}={}){
  if(!orderNo || document.querySelector('dialog.yz-library-archive[open]'))return;
  const dialog=document.createElement('dialog');
  dialog.className='yz-library-archive';dialog.setAttribute('aria-labelledby','la-log-title');
  dialog.innerHTML=`<style>${styles}</style><header><div><h2 id="la-log-title">交表记录</h2><span data-order></span></div>
    <button type="button" data-close title="关闭" aria-label="关闭">×</button></header>
    <div class="la-scroll"><div class="la-line" hidden><select aria-label="筛选环节"></select><button type="button">导出记录</button></div>
      <div data-entries>正在读取…</div></div>`;
  const $=s=>dialog.querySelector(s),list=$('[data-entries]'),filter=$('select');
  $('[data-order]').textContent=orderNo;$('[data-close]').onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();dialog.onkeydown=e=>e.stopPropagation();
  document.body.append(dialog);dialog.showModal();
  try{
    const {records}=await request('?submissions=1&orderNo='+encodeURIComponent(orderNo));
    if(!records?.length){list.textContent='这笔订单还没有交表记录';return;}
    $('.la-line').hidden=false;filter.add(new Option('全部环节',''));
    for(const key of new Set(records.map(r=>r.stage)))filter.add(new Option(stageNames[key],key));
    const selected=()=>records.filter(r=>!filter.value || r.stage===filter.value);
    const info=r=>[stageNames[r.stage],r.name,r.ref,r.action,r.by,time(r.at),'第 '+r.revision+' 版'];
    filter.onchange=()=>{
      list.replaceChildren();
      for(const row of selected()){
        const details=add(list,'details',null,'la-entry'),heading=add(details,'summary');
        const parts=info(row);
        add(heading,'strong',parts.slice(0,3).filter(Boolean).join(' · '));
        add(heading,'small',parts.slice(3).filter(Boolean).join(' · '));
        const fields=add(details,'dl');
        for(const [label,value] of snapshotFields(row)){
          add(fields,'dt',label);add(fields,'dd',value);
        }
        if(!fields.children.length)add(details,'p','此版本只记录了提交状态');
      }
    };
    $('.la-line button').onclick=()=>{
      const rows=[['订单号','环节','样本','编号','操作','提交人','时间','版本','字段','内容']];
      for(const row of selected()){
        const fields=snapshotFields(row);
        for(const pair of fields.length?fields:[['','']])rows.push([orderNo,...info(row),...pair]);
      }
      const quote=v=>'"'+String(v??'').replace(/^(?=\s*[=+@-])/,'\'').replaceAll('"','""')+'"';
      const csv=rows.map(r=>r.map(quote).join(',')).join('\r\n');
      const a=document.createElement('a');a.download=orderNo+'-交表记录.csv';
      a.href=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    };
    filter.onchange();
  }catch{list.textContent='未能读取交表记录，请重新打开';}
}

export async function openArchive({ref,orderNo,onChange}={}){
  if(document.querySelector('dialog.yz-library-archive[open]'))return;
  orderNo=text(orderNo);ref=text(ref);
  const dialog=document.createElement('dialog');
  dialog.className='yz-library-archive';dialog.setAttribute('aria-labelledby','la-title');
  dialog.innerHTML=`<style>${styles}</style>
    <header><div><h2 id="la-title">外送库检档案</h2><span data-order></span></div>
      <button type="button" class="la-primary" data-new hidden>新增报告</button>
      <button type="button" data-close title="关闭" aria-label="关闭">×</button></header>
    <div class="la-scroll">
      <form id="la-editor" autocomplete="off" hidden></form>
      <div class="la-line" data-toolbar hidden><h3>关联编号</h3><small data-readonly>只读</small>
        <select aria-label="筛选编号" data-filter></select></div>
      <div data-history></div>
    </div>
    <footer><span role="status" aria-live="polite"></span>
      <button type="button" data-dispatch hidden>外送记录</button>
      <button type="button" data-refresh hidden>刷新档案</button>
      <button type="button" data-cancel hidden>取消</button>
      <button type="submit" form="la-editor" class="la-primary" hidden>保存报告</button></footer>`;
  const $=s=>dialog.querySelector(s),form=$('form'),filter=$('[data-filter]'),scroll=$('.la-scroll');
  const create=$('[data-new]'),cancel=$('[data-cancel]'),submit=$('[type=submit]'),refresh=$('[data-refresh]');
  const status=$('[role=status]'),close=$('[data-close]');
  let rows=[],reports=[],revision,canWrite=false,canExtractPdf=false,draft=null,busy=false,stale=false;
  function message(value,error=true){
    status.textContent=value;status.classList.toggle('la-error',error);
  }
  function controls(){
    const available=canWrite && rows.some(r=>!r.locked && (!ref || r.ref===ref));
    create.hidden=!available || !!draft || stale;
    $('[data-dispatch]').hidden=!!draft || busy || stale || parent===window || !rows.length || !/\/(lab|lab-oa-demo|lab-oa)\/api\//.test(api);
    submit.hidden=cancel.hidden=form.hidden=!draft;
    create.disabled=cancel.disabled=refresh.disabled=filter.disabled=busy;
    submit.disabled=busy || stale || !canWrite || !!draft?.pending();
    form.inert=busy;close.disabled=busy && !!draft;
    $('[data-readonly]').hidden=available;
  }
  function draw(){
    history($('[data-history]'),rows,reports,ref);
    controls();
  }
  async function load(saved=false){
    busy=true;controls();message(saved?'已保存，正在刷新…':'正在读取档案…',false);
    try{
      if(!orderNo){
        if(!ref)throw Error('缺少订单号');
        const index=await request('');
        const orders=new Set(index.rows.filter(r=>r.ref===ref).map(r=>r.orderNo));
        if(orders.size!==1 || ![...orders][0])throw Error('无法唯一确定编号所属订单');
        orderNo=[...orders][0];
      }
      const data=await request('?orderNo='+encodeURIComponent(orderNo));
      if(!dialog.open)return;
      $('[data-order]').textContent=orderNo;
      rows=data.rows.filter(r=>r.orderNo===orderNo && r.ref);
      revision=data.revision;canWrite=data.canWrite===true && revision!=null;
      canExtractPdf=data.canExtractPdf===true;
      const refs=new Set(rows.map(r=>r.ref));
      reports=(data.reports || []).filter(r=>r.refs.length && r.refs.every(id=>refs.has(id)));
      filter.replaceChildren(new Option(`全部编号（${refs.size}）`,''));
      if(ref && !refs.has(ref))filter.add(new Option(ref,ref));
      for(const id of refs)filter.add(new Option(id,id));
      filter.value=ref;filter.hidden=refs.size<=1 && (!ref || refs.has(ref));
      $('[data-toolbar]').hidden=!rows.length;
      stale=false;refresh.hidden=true;draw();
      if(draft){
        message(canWrite?'已刷新，填写内容已保留，请核对历史报告。':'当前为只读，填写内容已保留。',!canWrite);
        $('[data-toolbar]').scrollIntoView({block:'start'});
      }else{
        scroll.scrollTop=0;message(saved?'报告已保存':'',false);
      }
    }catch(e){
      stale=true;refresh.hidden=false;
      const reason=e instanceof TypeError || e instanceof SyntaxError || e.name==='TimeoutError'?'未能读取档案，请重试':e.message;
      message((saved?'报告已保存，刷新失败。':'')+reason);
    }finally{busy=false;controls();}
  }
  function clearDraft(){
    draft=null;form.oninput=null;form.replaceChildren();scroll.scrollTop=0;
  }
  function dismiss(exit){
    if(draft && (busy || (draft.dirty() && !confirm('放弃本次填写的报告？'))))return;
    if(exit){dialog.close();return;}
    clearDraft();message('');controls();create.focus();
  }
  dialog.oncancel=e=>{e.preventDefault();dismiss(true);};
  dialog.onclose=()=>dialog.remove();
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.key==='Enter' && e.target.tagName==='INPUT' && !e.isComposing)e.preventDefault();
  };
  close.onclick=()=>dismiss(true);cancel.onclick=()=>dismiss(false);
  $('[data-dispatch]').onclick=()=>{
    if(draft || busy || stale || !orderNo)return;
    parent.postMessage({type:'yunzhun-open-order',target:'outsource',no:orderNo,refs:rows.map(r=>r.ref)},location.origin);
    dismiss(true);
  };
  refresh.onclick=()=>load();
  filter.onchange=()=>{ref=filter.value;draw();};
  create.onclick=()=>{
    if(!canWrite || busy || draft)return;
    draft=startEditor(form,rows.filter(r=>!r.locked),ref,message,canExtractPdf,controls);message('');controls();scroll.scrollTop=0;
    form.elements.vendor.focus({preventScroll:true});
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(busy || !draft || !canWrite || stale)return;
    busy=true;controls();message('正在保存…',false);
    let sent=false,body;
    try{
      body=await draft.collect();
      if(body.refs.some(id=>!rows.some(r=>r.ref===id && !r.locked)))throw Error('所选编号已变化，请重新核对');
      sent=true;
      const result=await request('',{...body,revision,orderNo});
      revision=result.revision;
    }catch(error){
      // 冲突或回执不确定时先重新读取，不自动重发含原件的请求。
      stale=sent && (!error.status || error.status===409 || error.status>=500);
      refresh.hidden=!sent;
      message(stale && !error.status?'未收到保存回执，请刷新档案核对。':error.message || '未能保存报告');
      busy=false;controls();return;
    }
    clearDraft();
    if(ref && !body.refs.includes(ref))ref='';
    if(onChange)Promise.resolve().then(()=>onChange({orderNo,refs:body.refs,revision})).catch(()=>{
      if(dialog.open)message('报告已保存，关联列表需刷新。');
    });
    await load(true);
  };
  $('[data-order]').textContent=orderNo || ref;
  document.body.append(dialog);dialog.showModal();
  await load();
}

const styles=`
dialog.yz-library-archive{--la-rule:#dce5e0;--la-accent:#136449;--la-sub:#576860;box-sizing:border-box;
  width:min(800px,calc(100% - 28px));max-width:none;max-height:min(90dvh,920px);padding:0;margin:auto;
  border:1px solid #c9d7d3;border-radius:8px;background:#fff;color:#202b29;overflow:hidden;text-align:left;
  font:14px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums;letter-spacing:0;overflow-wrap:anywhere}
dialog.yz-library-archive[open]{display:flex;flex-direction:column}
.yz-library-archive::backdrop{background:rgb(20 36 33 / .36)}
.yz-library-archive *{box-sizing:border-box;min-width:0;letter-spacing:0;white-space:normal}
.yz-library-archive [hidden],.yz-library-archive footer:not(:has(button:not([hidden]))):has(span:empty){display:none!important}
.yz-library-archive :is(header,footer,.la-line){display:flex;align-items:center;gap:8px 12px}
.yz-library-archive :is(footer,.la-line){flex-wrap:wrap}
.yz-library-archive :is(header,footer){flex:none;padding:13px 20px;border-bottom:1px solid var(--la-rule)}
.yz-library-archive header div{flex:1}
.yz-library-archive :is(h2,h3,h4,p,dl,dd,form){margin:0;font:inherit;color:inherit}
.yz-library-archive h2{font-weight:650;font-size:18px}
.yz-library-archive h3{font-size:15px;font-weight:650;margin:15px 0 10px}
.yz-library-archive h4{font-size:13px;font-weight:600;color:var(--la-accent);margin:10px 0 4px}
.yz-library-archive :is(small,[data-order],.la-summary span){color:var(--la-sub);font-size:13px}
.yz-library-archive :is(input:not(:where([type=checkbox])),textarea,select,button){border-radius:5px;border:1px solid #becfc6;
  padding:6px 9px;font:inherit;min-height:36px;color:inherit;background:#fff;margin:0;width:100%;max-width:100%}
.yz-library-archive select{appearance:auto;text-overflow:ellipsis;white-space:nowrap}
.yz-library-archive :is(button,summary,a){color:var(--la-accent);font-weight:550;cursor:pointer}
.yz-library-archive button{width:auto;flex:none;padding:6px 12px;white-space:nowrap}
.yz-library-archive button:hover{background:#eef6f1}
.yz-library-archive button.la-primary{background:var(--la-accent);color:#fff;border-color:var(--la-accent)}
.yz-library-archive button.la-primary:hover{background:#0e513a}
.yz-library-archive :is([data-close],.la-field button,.la-file button){font-size:21px;line-height:1;width:36px;padding:0;border:0;color:var(--la-sub)}
.yz-library-archive button:disabled{opacity:.55;cursor:default}
.yz-library-archive :focus-visible{outline:2px solid #1d755d;outline-offset:1px}
.yz-library-archive .la-scroll{padding:16px 20px 20px;overflow:auto;overscroll-behavior:contain;scroll-padding:16px}
.yz-library-archive .la-line h3,.yz-library-archive form h3{margin:0}
.yz-library-archive .la-line :is(select,button,.la-check){margin-left:auto;width:auto}
.yz-library-archive .la-line select{max-width:60%}
.yz-library-archive .la-summary{display:grid;grid-template-columns:1.25fr 1.5fr auto;align-items:center;
  gap:4px 12px;padding:10px 0;border-bottom:1px solid var(--la-rule)}
.yz-library-archive .la-summary small,.yz-library-archive dd small,.yz-library-archive .la-file small{margin-left:8px}
.yz-library-archive details{grid-column:1/-1;font-size:13px;color:var(--la-sub)}
.yz-library-archive .la-summary details div{padding:4px 12px;background:#f6f9f7}
.yz-library-archive .la-overview summary{padding:6px 0}
.yz-library-archive details.la-group{margin-top:10px;color:inherit;font:inherit}
.yz-library-archive .la-group summary{padding:5px 0;border-bottom:1px solid var(--la-rule)}
.yz-library-archive .la-group summary small{font-weight:400}
.yz-library-archive .la-entry{padding:13px 0;border-bottom:1px solid var(--la-rule)}
.yz-library-archive .la-entry summary strong{font-size:14px;color:#202b29}
.yz-library-archive .la-entry summary small{display:block;margin:4px 0 0 15px;font-weight:400}
.yz-library-archive details.la-entry dl{display:grid;grid-template-columns:minmax(76px,35%) 1fr;margin-top:12px;padding:12px;gap:6px 16px;background:#f6f9f7}
.yz-library-archive details.la-entry dd{color:#202b29}
.yz-library-archive article{padding:0 0 14px;border-bottom:1px solid var(--la-rule);margin-bottom:14px}
.yz-library-archive article:last-child{margin:0;border:0;padding-bottom:0}
.yz-library-archive article .la-line{padding:9px 12px;background:#edf4f0;color:#234839;border-radius:4px}
.yz-library-archive article .la-line small{margin-left:auto}
.yz-library-archive .la-note{margin-top:8px;white-space:pre-wrap}
.yz-library-archive dl{display:grid;grid-template-columns:2fr 3fr}
.yz-library-archive :is(dt,dd){padding:5px 0;border-bottom:1px solid #edf1ef}
.yz-library-archive dt{color:var(--la-sub);padding-right:10px}
.yz-library-archive .la-attachment{display:flex;align-items:center;gap:10px;padding:7px 0}
.yz-library-archive .la-attachment :is(small,a:first-child:has(img)){flex:none}
.yz-library-archive .la-attachment img{display:block;width:84px;height:66px;object-fit:contain;border:1px solid var(--la-rule);border-radius:4px}
.yz-library-archive .la-viewer{max-width:96vw;max-height:94dvh;padding:10px 14px;border:0;border-radius:6px;color:inherit;background:#fff;margin:auto}
.yz-library-archive .la-viewer::backdrop{background:rgb(12 23 20 / .68)}
.yz-library-archive .la-viewer .la-line{flex-wrap:nowrap;margin-bottom:8px}
.yz-library-archive .la-viewer button{font-size:22px;line-height:1;border:0}
.yz-library-archive .la-viewer div:last-child{overflow:auto;max-height:calc(94dvh - 76px)}
.yz-library-archive .la-viewer img{display:block;width:min(90vw,1280px);height:min(78dvh,940px);object-fit:contain;cursor:zoom-in}
.yz-library-archive .la-viewer img.la-full{width:auto;height:auto;max-width:none;max-height:none;cursor:zoom-out}
.yz-library-archive .la-empty{text-align:center;color:var(--la-sub);padding:22px 0}
.yz-library-archive form{display:grid;gap:12px;padding-bottom:18px;margin-bottom:16px;border-bottom:1px solid var(--la-rule)}
.yz-library-archive label{display:grid;gap:5px;color:#354b41;align-content:start}
.yz-library-archive textarea{resize:vertical}
.yz-library-archive .la-meta{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
@media(min-width:621px){.yz-library-archive .la-meta:not(:has([hidden])){grid-template-columns:repeat(4,minmax(0,1fr))}}
.yz-library-archive .la-refs{display:flex;flex-wrap:wrap;gap:4px 16px;max-height:145px;overflow:auto;padding:2px}
.yz-library-archive .la-pdf{padding:9px 12px;background:#f1f6f3;border-left:3px solid var(--la-accent);font-size:13px}
.yz-library-archive .la-pdf+.la-pdf{margin-top:8px}
.yz-library-archive .la-map{grid-template-columns:1fr 1fr;align-items:center;margin-top:6px}
.yz-library-archive .la-fields{max-height:40dvh;overflow:auto;scroll-padding:6px;padding:2px}
.yz-library-archive .la-check{display:flex;align-items:center;gap:6px;min-height:30px;cursor:pointer}
.yz-library-archive .la-check input{margin:0;height:17px;width:17px;flex:none;accent-color:var(--la-accent)}
.yz-library-archive :is(.la-field,.la-file){display:grid;align-items:center;gap:8px;grid-template-columns:1.3fr 1.3fr 1.1fr .7fr 36px}
.yz-library-archive .la-file{grid-template-columns:2fr 1fr 36px}
.yz-library-archive :is(.la-field,.la-file)+div{margin-top:8px}
.yz-library-archive :is(.la-fields,.la-files,.la-pdfs):empty{display:none}
.yz-library-archive footer{border:0;border-top:1px solid var(--la-rule);justify-content:flex-end}
.yz-library-archive [role=status]{flex:1;color:var(--la-accent);font-size:13px;max-height:18dvh;overflow:auto;white-space:pre-wrap}
.yz-library-archive .la-error{color:#97371e}
@media(max-width:620px){
  dialog.yz-library-archive{width:calc(100% - 12px);max-height:calc(100dvh - 18px)}
  .yz-library-archive :is(header,footer,.la-scroll){padding:12px;gap:6px}
  .yz-library-archive h2{font-size:16px}
  .yz-library-archive :is(input:not([type=checkbox]),select,textarea){font-size:16px;min-height:40px;padding:6px}
  .yz-library-archive button{min-height:40px;padding-inline:9px}
  .yz-library-archive .la-summary{grid-template-columns:1fr auto;gap:4px 8px}
  .yz-library-archive .la-summary span:first-of-type{grid-row:2;grid-column:1/-1}
  .yz-library-archive .la-meta{grid-template-columns:1fr 1fr}
  .yz-library-archive .la-meta:has([hidden]) label:first-child{grid-column:1/-1}
  .yz-library-archive .la-map{grid-template-columns:1fr}
  .yz-library-archive .la-field{grid-template-columns:1.6fr 1fr 36px;gap:6px}
  .yz-library-archive .la-field select{grid-column:1/3}
  .yz-library-archive .la-field button{grid-row:1;grid-column:3}
  .yz-library-archive .la-field input:first-of-type{grid-column:1/-1}
  .yz-library-archive .la-field input:last-of-type{grid-column:2/-1}
  .yz-library-archive .la-file{grid-template-columns:1fr 36px}
  .yz-library-archive .la-file span{grid-column:1/-1}
  .yz-library-archive :is(.la-field,.la-file)+div{margin-top:12px;padding-top:12px;border-top:1px solid var(--la-rule)}
  .yz-library-archive [role=status]:not(:empty){flex-basis:100%}
}`;
