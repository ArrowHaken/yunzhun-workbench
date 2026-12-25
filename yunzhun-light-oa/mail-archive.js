const $=id=>document.getElementById(id);
const api='api/library-archive?mail=1';
const sources=new Map(Array.from($('source').options,option=>[option.value,option.text]));
let status='all',page=1,active='',version='',request=0,debounce,checking=false,editing=false;
let canExtractPdf=false,emlLimit=12;

function add(parent,tag,value,cls){
  const el=document.createElement(tag);
  if(value!=null)el.textContent=value;
  if(cls)el.className=cls;
  parent.append(el);
  return el;
}
function icon(el,name){
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  const use=document.createElementNS(ns,'use');
  use.setAttribute('href','order-icons.svg#'+name);svg.append(use);el.prepend(svg);
}
function notice(message='',error=false){
  $('notice').classList.toggle('error',error);$('notice').textContent=message;
}
async function load(params={},body){
  const response=await fetch(api+'&'+new URLSearchParams(params),{cache:'no-store',signal:AbortSignal.timeout(body?45000:15000),
    ...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await response.json();
  if(!response.ok || !data.ok)throw Error(data.error || '读取失败，请刷新重试');
  if(data.enabled===false)throw Error('当前工作台未启用库检档案');
  return data;
}
function updateStatus(data){
  const inbox=data.inbox;
  canExtractPdf=!!(data.canImport && data.canExtractPdf);
  emlLimit=data.canExtractPdf===undefined?12:24;
  $('import').hidden=!data.canImport;
  $('upload').accept='.eml,message/rfc822'+(canExtractPdf?',.pdf,application/pdf':'');
  $('importLabel').textContent=canExtractPdf?'导入 PDF / 邮件':'导入邮件';
  $('import').title=(canExtractPdf?'PDF ≤ 16 MiB，':'')+`EML ≤ ${emlLimit} MiB`;
  $('status').textContent=inbox?.unavailable?'收件目录不可用':inbox?.failures?`收件目录有 ${inbox.failures} 份未导入`:
    inbox?'本地收件夹 · 自动更新':data.canImport?'本地导入':'未连接邮箱';
}
function badge(parent,row){add(parent,'span',row.pending?'未关联':'已关联',row.pending?'badge pending':'badge');}
function title(row){
  if(row.refs.length && row.externalNo && (row.source==='pdf' || row.source==='html'))return `文库质检报告 · ${row.refs.length} 个文库`;
  return row.subject || row.externalNo || row.vendor+' · 库检报告';
}
function unique(items){return [...new Set(items.filter(Boolean))];}
function renderRow(row){
  const tr=add($('rows'),'tr');tr.dataset.id=row.id;
  tr.setAttribute('aria-current',String(row.id===active));
  const head=add(tr,'td'),button=add(head,'button',title(row),'subject');
  button.title=title(row);button.setAttribute('aria-controls','panel');
  add(head,'small',[sources.get(row.source || 'manual'),row.subject && row.externalNo].filter(Boolean).join(' · '));
  const company=add(tr,'td');add(company,'span',row.vendor,'single').title=row.vendor;
  if(row.sender && row.sender!==row.vendor)add(company,'small',row.sender).title=row.sender;
  const ref=add(tr,'td'),refs=row.links.length?row.links.map(l=>l.ref):row.refs;
  const orders=unique(row.links.map(l=>l.orderNo));
  add(ref,'span',refs.length?(refs[0]+(refs.length>1?' 等 '+refs.length+' 个':'')):'未识别编号','single').title=refs.join('、');
  if(orders.length || row.orderNo)add(ref,'small',orders.join('、') || row.orderNo);
  const counts=add(tr,'td');
  if(refs.length>1){
    const grid=add(counts,'button','查看明细表','show-grid');icon(grid,'Table2');grid.setAttribute('aria-haspopup','dialog');
    grid.onclick=async event=>{
      event.stopPropagation();await openDetail(row.id);
      if(active===row.id && !$('openGrid').hidden && !$('reportGrid').open)$('openGrid').click();
    };
    add(counts,'small',`${row.fieldCount} 项 · ${row.fileCount} 个附件`);
  }else{
    add(counts,'span',`${row.fieldCount} 项数据`);add(counts,'small',`${row.fileCount} 个附件`);
  }
  const date=add(tr,'td',row.receivedAt || row.reportDate);
  if(row.receivedAt || row.reportDate)add(date,'small',row.receivedAt?'收件日期':'报告日期');
  badge(add(tr,'td'),row);
  tr.onclick=()=>openDetail(row.id);
}
function filters(){return {q:$('query').value.trim(),vendor:$('vendor').value,source:$('source').value,from:$('from').value,to:$('to').value};}
const key=data=>data.revision+':'+data.labRevision;
async function list({reset=false,quiet=false}={}){
  const id=++request;
  if(reset)page=1;
  if(!quiet)notice();
  const values=filters(),filtered=Object.values(values).some(Boolean);
  $('clear').hidden=!filtered;
  if(values.from && values.to && values.from>values.to)return notice('起始日期不能晚于截止日期',true);
  try{
    const data=await load({...values,status,page});
    if(id!==request)return;
    version=key(data);page=data.page;updateStatus(data);
    if($('notice').classList.contains('error') && $('notice').dataset.network){notice();delete $('notice').dataset.network;}
    if(document.activeElement!==$('vendor')){
      $('vendor').replaceChildren(new Option('全部公司',''),...data.vendors.map(v=>new Option(v,v)));
      $('vendor').value=values.vendor;
    }
    for(const [name,count] of Object.entries(data.counts))$(name).textContent=count;
    $('pending').toggleAttribute('data-zero',!data.counts.pending);
    $('rows').replaceChildren();data.items.forEach(renderRow);
    $('empty').hidden=!!data.total;
    $('empty').querySelector('span').textContent=filtered?'没有符合条件的回件':status==='pending'?'没有未关联的回件':'暂无回件';
    $('total').textContent=`共 ${data.total} 份`;
    $('total').parentElement.hidden=!data.total;
    $('pages').hidden=data.pages<=1;$('page').textContent=page+' / '+data.pages;
    $('prev').disabled=page<=1;$('next').disabled=page>=data.pages;
    if(reset)$('main').scrollTop=0;
  }catch(e){
    if(id!==request)return;
    if(!version)$('empty').hidden=true;
    $('notice').dataset.network='1';notice(e.message,true);
  }
}
function fileLink(parent,file,original=false){
  const link=add(parent,'a',null,original?'raw':'file');
  link.href=api+'&file='+encodeURIComponent(file.id);
  if(file.type.startsWith('image/')){
    link.target='_blank';link.rel='noopener';link.title='查看原图';
    const img=add(link,'img');img.alt=file.name;img.loading='lazy';img.src=link.href;
  }else{
    icon(link,'Download');link.download=file.name;
  }
  add(link,'span',original?(file.type==='message/rfc822'?'下载原始邮件':'下载原始报告'):file.name);
}
function locater(parent,link){
  const button=add(parent,'button',link.orderNo,'goto');
  button.title='在实验工作台中查看原订单';
  button.onclick=()=>window.parent.postMessage({type:'yunzhun-open-order',target:'lab-oa',no:link.orderNo,refs:[link.ref]},location.origin);
  if(window.parent===window)button.replaceWith(link.orderNo);
}
function mapping(section,data){
  const {record,options}=data;
  if(record.refs.length>1){
    section=add(section,'details');
    add(section,'summary',`关联文库 · ${record.refs.length} 个编号`);
  }else add(section,'h3','关联文库');
  if(!options.length){add(section,'p','暂无可关联的文库','muted');return;}
  const form=add(section,'form',null,'mapping');
  const choices=add(form,'datalist');choices.id='choices';
  const indexes=new Map(options.map(item=>[item.ref,item]));
  for(const item of options)choices.append(new Option([item.orderNo,item.runName].filter(Boolean).join(' · '),item.ref));
  const inputs=(record.refs.length?record.refs:['']).map(ref=>{
    const label=add(form,'label',ref?'原编号：'+ref:'文库编号');
    const input=add(label,'input');input.setAttribute('list','choices');input.required=true;input.autocomplete='off';
    input.placeholder='搜索并选择完整文库编号';
    const match=add(label,'small');
    function hint(){
      const item=indexes.get(input.value.trim());
      match.textContent=item?[item.orderNo,item.runName].filter(Boolean).join(' · '):'';
    }
    input.oninput=()=>{editing=true;hint();};
    if(indexes.has(ref)){input.value=ref;hint();}
    return input;
  });
  const error=add(form,'p',null,'problem');error.setAttribute('role','alert');
  const submit=add(form,'button','确认关联','action primary');icon(submit,'Check');
  form.onsubmit=async event=>{
    event.preventDefault();
    const targets=inputs.map(input=>input.value.trim());
    if(!targets.every(ref=>indexes.has(ref)) || new Set(targets).size!==targets.length){error.textContent='请选择有效且不重复的文库编号';return;}
    submit.disabled=true;
    try{
      await load({},{action:'link',id:record.id,targets,revision:data.revision,labRevision:data.labRevision});
      if(active===record.id){editing=false;await openDetail(active,true);}
      await list({quiet:true});
    }catch(e){error.textContent=e.message;submit.disabled=false;}
  };
}
// The supplier's ref owns the fields and attachments, even after mapping to a different OA ref.
function reportRows(record){
  const rows=new Map(),attachments=[];
  function group(ref=''){
    if(!rows.has(ref))rows.set(ref,{ref,fields:[],files:[]});
    return rows.get(ref);
  }
  record.refs.forEach(ref=>group(ref));
  for(const field of record.fields)group(field.ref).fields.push(field);
  for(const file of record.files){
    if(!file.ref && !file.type.startsWith('image/'))attachments.push(file);
    else group(file.ref).files.push(file);
  }
  for(const link of record.links)group(link.inputRef).link=link;
  const shared=rows.get('');
  if(!shared?.link)rows.delete('');
  return {rows:[...rows.values()],shared:shared?.link?null:shared,attachments};
}
function showRow(section,{ref,link,fields,files}){
  section.replaceChildren();
  const bar=add(section,'div',null,'bar between');
  add(bar,'h3',link?.ref || ref || '整份报告','ref');
  if(link){
    locater(bar,link);
    const info=[link.runName,ref && link.ref!==ref?'原编号：'+ref:''].filter(Boolean);
    if(info.length)add(section,'small',info.join(' · '));
  }
  if(fields.length){
    const units=fields.some(f=>f.unit),grid=add(section,'div',null,units?'with-units':'');
    const columns=add(grid,'div',null,'columns');
    add(columns,'span','字段');const original=add(columns,'span',null,'original');
    add(original,'span','原值');if(units)add(original,'span','单位');
    const values=add(grid,'dl',null,'values');
    for(const item of fields){
      add(values,'dt',item.name);const val=add(values,'dd');
      add(val,'span',item.value);if(item.unit)add(val,'small',item.unit);
    }
  }
  for(const file of files)fileLink(section,file);
}
function openGrid(record,index,selected,choose){
  const dialog=$('reportGrid'),head=$('gridHead'),body=$('gridRows'),search=$('gridSearch');
  $('gridMeta').textContent=[record.vendor,record.externalNo,record.reportDate || record.receivedAt].filter(Boolean).join(' · ');
  const columns=new Map();
  // Use the original identifier column as the frozen column; never merge different units.
  const idName=index[0].row.fields.find(f=>!f.unit && /^(样本ID|样本名称|文库名称|文库编号|测序编号|编号|LibraryID|LibraryName)$/i.test(f.name) &&
    index.every(({row})=>row.fields.some(v=>v.name===f.name && !v.unit && v.value===row.ref)))?.name;
  const lines=index.map(({row,text})=>{
    const cells=new Map();
    for(const field of row.fields){
      if(field.name===idName && !field.unit && field.value===row.ref)continue;
      const key=JSON.stringify([field.name,field.unit || '']);
      columns.set(key,field);
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push(field.value);
    }
    return {row,text,cells,images:row.files.filter(file=>file.type.startsWith('image/'))};
  });
  const pictures=lines.some(line=>line.images.length);
  head.replaceChildren();body.replaceChildren();
  add(head,'th',idName || '原编号');
  if(pictures)add(head,'th','附图');
  for(const {name,unit} of columns.values()){
    const th=add(head,'th',name);if(unit)add(th,'small',unit);
  }
  for(const line of lines){
    const {row,images,cells}=line,tr=add(body,'tr');line.tr=tr;
    if(row.ref===selected)tr.setAttribute('aria-current','true');
    const first=add(tr,'td');add(first,'button',row.ref || row.link?.ref).title='查看这条明细';
    if(row.ref && row.link && row.link.ref!==row.ref)add(first,'small',row.link.ref).title=row.link.ref;
    if(pictures){const td=add(tr,'td');for(const file of images)fileLink(td,file);}
    for(const key of columns.keys())add(tr,'td',cells.get(key)?.join('\n'));
    tr.onclick=event=>{
      if(event.target.closest('a') || !window.getSelection().isCollapsed)return;
      dialog.close();choose(row.ref);
    };
  }
  search.value='';
  search.oninput=()=>{
    const words=search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let count=0;
    for(const {tr,text} of lines){
      tr.hidden=!words.every(word=>text.includes(word));if(!tr.hidden)count++;
    }
    $('gridCount').textContent=count===lines.length?`${count} 条`:`${count} / ${lines.length} 条`;
    $('gridEmpty').hidden=!!count;$('gridScroll').scrollTop=0;
  };
  search.oninput();dialog.showModal();$('gridScroll').scrollLeft=0;
  body.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
}
$('gridClose').onclick=()=>$('reportGrid').close();
$('reportGrid').onclose=()=>{
  $('gridHead').replaceChildren();$('gridRows').replaceChildren();$('gridSearch').oninput=null;
};
function rowBrowser(section,rows,previous,record){
  if(rows.length===1)return showRow(section,rows[0]);
  const nav=add(section,'div',null,'ref-nav'),label=add(nav,'label',null,'query');icon(label,'Search');
  const search=add(label,'input');search.type='search';search.id='refSearch';search.autocomplete='off';search.maxLength=250;
  search.placeholder='搜文库、原编号或字段值';search.setAttribute('aria-label','搜索报告内文库');
  const select=add(nav,'select');select.id='refSelect';select.setAttribute('aria-label','选择报告内文库');
  const count=add(nav,'small');count.setAttribute('role','status');
  const step=(id,name,delta)=>{
    const button=add(nav,'button',null,'square');button.id=id;button.title=name;button.setAttribute('aria-label',name);
    icon(button,'ArrowLeft');button.onclick=()=>{select.selectedIndex+=delta;render();};return button;
  };
  const prev=step('prevRef','上一文库',-1),next=step('nextRef','下一文库',1);
  const body=add(section,'div',null,'current-row');
  const index=rows.map(row=>{
    const {ref,link,fields,files}=row;
    const name=unique([link?.ref,ref]).join(' · ');
    const exact=new Set([ref,link?.ref,...fields.map(f=>f.value)].map(v=>String(v??'').toLowerCase()));
    const text=[name,link?.orderNo,link?.runName,...fields.flatMap(f=>[f.name,f.value,f.unit]),...files.map(f=>f.name)].join('\n').toLowerCase();
    return {row,name,exact,text};
  });
  let matches;
  function render(){
    const i=select.selectedIndex;
    prev.disabled=i<=0;next.disabled=i<0 || i===matches.length-1;select.disabled=i<0;
    count.textContent=`${i+1} / ${matches.length}`;
    if(i<0){body.textContent='没有匹配的文库';return;}
    showRow(body,matches[i].row);
  }
  function filter(initial=false){
    // A list query may include a vendor or subject. Use it to select a row, not to hide other rows.
    const local=search.value.trim().toLowerCase();
    const words=(local || (initial?$('query').value.trim().toLowerCase():'')).split(/\s+/).filter(Boolean);
    matches=local?index.filter(item=>words.every(w=>item.text.includes(w))):index;
    let best=0,score=-1;
    const options=matches.map(({name,row,exact,text},i)=>{
      const value=words.reduce((sum,w)=>sum+(text.includes(w)?words.length+1:0)+(exact.has(w)?1:0),0);
      if(value>score || (value===score && !matches[best].row.fields.length && row.fields.length)){best=i;score=value;}
      return new Option(name,row.ref);
    });
    select.replaceChildren(...options);
    if(matches.length)select.selectedIndex=best;
    if(initial && previous && matches.some(x=>x.row.ref===previous.ref))select.value=previous.ref;
    render();
  }
  search.value=previous?.query || '';
  search.oninput=()=>filter();select.onchange=render;filter(true);
  $('openGrid').hidden=false;
  $('openGrid').onclick=()=>openGrid(record,index,select.value,ref=>{
    search.value='';filter();select.value=ref;render();$('panel').scrollTop=0;select.focus({preventScroll:true});
  });
}
function detail(data,previous){
  const {record:r}=data,root=$('detail');root.replaceChildren();
  const intro=add(root,'section',null,'intro'),head=add(intro,'div',null,'bar between');
  const heading=r.externalNo || title(r);
  add(head,'h2',heading).title=heading;badge(head,r);
  const summary=add(intro,'div',null,'bar muted');
  add(summary,'span',r.vendor,'vendor').title=r.vendor;
  add(summary,'span',sources.get(r.source || 'manual'));
  if(r.reportDate)add(summary,'span','报告日期 '+r.reportDate);
  else if(r.receivedAt)add(summary,'span','收件日期 '+r.receivedAt);
  const {rows,shared,attachments}=reportRows(r);
  if(rows.length)rowBrowser(add(root,'section'),rows,previous,r);
  if(shared)showRow(add(root,'section'),shared);
  if(r.pending || r.warning){
    const section=add(root,'section');
    if(r.warning)add(section,'p',r.warning,'warning');
    if(r.pending && data.options)mapping(section,data);
  }
  const meta=[['主题',r.source==='mail' && r.subject!==heading && r.subject],['发件人',r.sender],['收件日期',r.reportDate && r.receivedAt],['原单号',r.orderNo]].filter(([,value])=>value);
  if(meta.length){
    const section=add(root,'section'),dl=add(section,'dl',null,'meta');
    for(const [label,value] of meta){add(dl,'dt',label);add(dl,'dd',value);}
  }
  if(r.note){
    const content=add(add(root,'section'),'details');content.open=!r.fields.length;
    add(content,'summary',r.source==='mail'?'邮件正文':'备注');add(content,'p',r.note);
  }
  if(attachments.length || r.raw){
    const section=add(root,'section');add(section,'h3','原件与附件');
    for(const file of attachments)fileLink(section,file);
    if(r.raw)fileLink(section,r.raw,true);
  }
}
function canLeave(){return !editing || confirm('放弃尚未确认的关联？');}
function highlight(){
  for(const row of $('rows').children)row.setAttribute('aria-current',String(row.dataset.id===active));
}
async function openDetail(id,refresh=false){
  if(!canLeave())return;
  const previous=refresh && $('refSelect')?{ref:$('refSelect').value,query:$('refSearch').value}:null;
  active=id;editing=false;highlight();$('workspace').classList.add('active');$('panel').hidden=false;
  $('openGrid').hidden=true;$('openGrid').onclick=null;
  $('detail').textContent='正在读取回件';$('panel').scrollTop=0;
  $('close').focus({preventScroll:true});
  try{
    const data=await load({id});
    if(active===id)detail(data,previous);
  }catch(e){if(active===id)$('detail').textContent=e.message;}
}
function closeDetail(){
  if(!canLeave())return false;
  if($('reportGrid').open)$('reportGrid').close();
  const target=$('rows').querySelector('[aria-current=true] button');
  active='';editing=false;highlight();$('panel').hidden=true;$('detail').replaceChildren();$('workspace').classList.remove('active');
  target?.focus({preventScroll:true});return true;
}
$('close').onclick=closeDetail;
document.addEventListener('keydown',e=>{if(e.key==='Escape' && active && !$('reportGrid').open && e.target.tagName!=='INPUT')closeDetail();});
function changeStatus(next){
  if(active && !closeDetail())return;
  status=next;
  for(const b of $('controls').children)b.setAttribute('aria-pressed',String(b.dataset.status===status));
  list({reset:true});
}
for(const b of $('controls').children)b.onclick=()=>changeStatus(b.dataset.status);
$('filters').onsubmit=e=>{e.preventDefault();clearTimeout(debounce);list({reset:true});};
$('filters').oninput=e=>{
  clearTimeout(debounce);
  if(e.target.id==='query')debounce=setTimeout(()=>list({reset:true}),170);
  else list({reset:true});
};
$('clear').onclick=()=>{$('filters').reset();list({reset:true});};
$('prev').onclick=()=>{page--;list();$('main').scrollTop=0;};
$('next').onclick=()=>{page++;list();$('main').scrollTop=0;};
$('refresh').onclick=async()=>{await list();if(active && !editing)openDetail(active,true);};
$('import').onclick=()=>$('upload').click();
async function importFile(file){
  const pdf=canExtractPdf && /\.pdf$/i.test(file.name);
  if(!pdf && !/\.eml$/i.test(file.name))throw Error(canExtractPdf?'请选择 PDF 或 EML 文件':'请选择 EML 文件');
  const limit=pdf?16:emlLimit;
  if(file.size>limit*1024*1024)throw Error(`${pdf?'PDF':'EML'} 不能超过 ${limit} MiB`);
  const data=await new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(Error('未能读取文件'));
    reader.readAsDataURL(pdf?file.slice(0,file.size,'application/pdf'):file);
  });
  return load({},pdf?{action:'importPdf',name:file.name,data}:{action:'import',eml:data.split(',')[1]});
}
$('upload').onchange=async()=>{
  const files=[...$('upload').files];$('upload').value='';
  if(!files.length || $('import').hidden || $('import').disabled)return;
  $('import').disabled=true;
  const mailOnly=files.every(file=>/\.eml$/i.test(file.name)),unit=mailOnly?'封':'份';
  let saved=0,duplicate=0,pending=0;
  const failed=[];
  for(const [i,file] of files.entries()){
    notice(`正在导入 ${i+1} / ${files.length}`);
    try{
      const result=await importFile(file);
      if(result.duplicate)duplicate++;
      else{saved++;if(result.pending)pending++;}
    }catch(e){failed.push(file.name+'：'+e.message);}
  }
  $('import').disabled=false;
  await list({quiet:true});
  notice([`已导入 ${saved} ${unit}`,pending && `${pending} ${unit}未关联订单`,duplicate && `跳过 ${duplicate} ${unit}重复${mailOnly?'邮件':'文件'}`,...failed].filter(Boolean).join(' · '),!!failed.length);
};
async function poll(){
  if(checking || document.hidden || window.frameElement?.hidden || $('reportGrid').open)return;
  checking=true;
  try{
    const data=await load({version:1});updateStatus(data);
    if(key(data)!==version){
      await list({quiet:true});
      if(active && !editing && $('detail').querySelector('.mapping'))openDetail(active,true);
    }
  }catch{$('status').textContent='更新中断，正在重试';}
  finally{checking=false;}
}
window.addEventListener('message',e=>{
  if(e.origin!==location.origin || e.source!==parent || parent===window)return;
  if(e.data?.type==='yunzhun-resume')poll();
  if(e.data?.type==='yunzhun-focus-order' && typeof e.data.no==='string' && !editing){
    $('filters').reset();$('query').value=e.data.no;changeStatus('all');
  }
});
document.addEventListener('visibilitychange',poll);
setInterval(poll,5000);
list();
