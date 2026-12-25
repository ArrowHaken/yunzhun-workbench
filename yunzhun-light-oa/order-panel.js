const labels={archive:'确认归档',undo:'撤销归档',read:'确认已读'};
const success={archive:'已归档',undo:'已撤销归档',read:'已确认阅读'};
const time=value=>typeof value==='string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : value;

export function jumpToOrder(target,no,refs){
  if(parent===window)return;
  parent.postMessage({type:'yunzhun-open-order',target,no,refs},location.origin);
}

export function openSampleEditor({stage,order,rows,sources,sorted,icon,save}){
  if(document.querySelector('dialog.yz-record'))return;
  const sorting=stage==='dissoc',title=sorting?'分选后样本':'实收样本';
  const dialog=document.createElement('dialog');
  dialog.className='yz-record sample-editor';
  dialog.setAttribute('aria-labelledby','sample-title');
  dialog.innerHTML=`<form novalidate>
    <header><div><h2 id="sample-title">${title}</h2><span></span></div>
      <div class="sample-count"><button type="button" data-less title="减少一份" aria-label="减少一份">${icon('Minus')}</button>
      <input type="number" min="1" max="200" aria-label="${title}数量" inputmode="numeric">
      <button type="button" data-more title="增加一份" aria-label="增加一份">${icon('Plus')}</button></div></header>
    <div class="sample-table"><div class="sample-grid sample-labels"><span>序号</span><span>${sorting?'实收来源':'下单名称'}</span><span>${sorting?'分选后名称':'实收名称'}</span></div>
      <div class="sample-rows"></div><button type="button" data-add>${icon('Plus')}添加样本</button></div>
    <div role="alert"></div><footer>${sorted?'<button type="button" data-reset>撤销分选清单</button>':''}
    <button type="button" data-cancel>取消</button><button type="submit">保存</button></footer></form>`;
  const $=s=>dialog.querySelector(s),form=$('form'),count=$('input[type=number]'),container=$('.sample-rows'),error=$('[role=alert]');
  const original=new Map(sources.map(s=>[s.id,s.name]));
  const items=rows.map(({id,name,sourceId})=>({id,name,...(sorting?{sourceId:sourceId || id}:{})})),tail=[];
  let busy=false;
  $('header span').textContent=order.no;
  function draw(){
    error.textContent='';count.value=items.length;
    $('[data-less]').disabled=items.length===1;
    $('[data-more]').disabled=$('[data-add]').disabled=items.length>=200;
    container.replaceChildren();
    items.forEach((item,index)=>{
      const row=document.createElement('div'),n=index+1;
      row.className='sample-grid';
      row.innerHTML=`<span>${n}</span><span class="sample-source"></span><input maxlength="100" aria-label="第 ${n} 份${title}名称" placeholder="样本名称" autocomplete="off" spellcheck="false">
        <button type="button" aria-label="移除第 ${n} 份样本" title="移除这份样本">${icon('X')}</button>`;
      const src=row.querySelector('.sample-source'),field=row.querySelector('input'),remove=row.querySelector('button');
      if(sorting && !item.id){
        const select=document.createElement('select');select.setAttribute('aria-label',`第 ${n} 份实收来源`);
        select.add(new Option('选择来源',''));
        for(const [id,name] of original)select.add(new Option(name,id));
        select.value=item.sourceId || '';select.onchange=()=>{item.sourceId=select.value;error.textContent='';};src.append(select);
      }else src.textContent=original.get(sorting?item.sourceId:item.id) || '新增';
      field.value=item.name;
      field.oninput=()=>{item.name=field.value;error.textContent='';};
      remove.disabled=items.length===1;
      remove.onclick=()=>{tail.length=0;items.splice(index,1);draw();focusRow(Math.min(index,items.length-1));};
      container.append(row);
    });
  }
  function focusRow(i){container.children[i]?.querySelector('input')?.focus();}
  function resize(n,focus=false){
    if(!Number.isInteger(n) || n<1 || n>200){error.textContent='数量须为 1 至 200 的整数';count.focus();return false;}
    const first=items.length;
    while(items.length>n)tail.push(items.pop());
    while(items.length<n)items.push(tail.pop() || {name:'',...(sorting && sources.length===1?{sourceId:sources[0].id}:{})});
    if(n!==first)draw();
    if(focus && first<n)focusRow(first);
    return true;
  }
  count.onchange=()=>resize(count.valueAsNumber);
  $('[data-more]').onclick=$('[data-add]').onclick=()=>resize(items.length+1,true);
  $('[data-less]').onclick=()=>resize(items.length-1);
  $('[data-cancel]').onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  dialog.onclose=()=>dialog.remove();
  form.onkeydown=e=>{
    if(e.key!=='Enter' || e.isComposing || e.target.tagName!=='INPUT')return;
    e.preventDefault();e.stopPropagation();
    if(e.target===count)resize(count.valueAsNumber,true);
    else (e.target.parentElement.nextElementSibling?.querySelector('input') || $('[type=submit]')).focus();
  };
  async function submit(action){
    if(busy)return;
    if(action!=='reset_sort'){
      if(!resize(count.valueAsNumber))return;
      const seen=new Set();
      for(const [i,item] of items.entries()){
        if(sorting && !item.sourceId){error.textContent=`请选择第 ${i+1} 份的实收来源`;container.children[i].querySelector('select').focus();return;}
        const name=item.name.trim();
        if(!name || seen.has(name)){
          error.textContent=!name?`请填写第 ${i+1} 份样本名称`:`第 ${i+1} 份样本名称重复`;
          focusRow(i);return;
        }
        seen.add(name);
      }
    }
    busy=true;form.inert=true;error.textContent='';$('[type=submit]').textContent='保存中';
    try{await save(action,items);dialog.close();}
    catch(e){error.textContent=e.message || '未能保存，请重试';}
    finally{busy=false;form.inert=false;$('[type=submit]').textContent='保存';}
  }
  form.onsubmit=e=>{e.preventDefault();submit(stage);};
  if(sorted)$('[data-reset]').onclick=()=>{
    if(confirm('撤销分选后的名称和数量，恢复为实收清单？'))submit('reset_sort');
  };
  draw();document.body.append(dialog);dialog.showModal();focusRow(0);
  container.querySelector('input')?.select();
}

export function openRecord({order,revision,action,notice,samples,formatPlanTime=time,customer='',delivered='',stage='',accept,latest,ready}){
  if(document.querySelector('dialog.yz-record'))return;
  const dialog=document.createElement('dialog');
  dialog.className='yz-record';
  dialog.setAttribute('aria-labelledby','record-title');
  dialog.innerHTML=`<style>
    dialog.yz-record{box-sizing:border-box;width:min(430px,calc(100% - 28px));max-height:90dvh;overflow:auto;
      padding:22px;border:1px solid #c9d7d3;border-radius:8px;color:#202b29;background:#fff;font:14px/1.55 system-ui,sans-serif}
    .yz-record::backdrop{background:rgb(20 36 33 / .35)}
    .yz-record h2{font:600 18px/1.4 system-ui,sans-serif;margin:0 0 3px}
    .yz-record .ref,.yz-record .facts{color:#47605c;white-space:pre-wrap;overflow-wrap:anywhere;margin-bottom:12px}
    .yz-record .ref{font-variant-numeric:tabular-nums;border-bottom:1px solid #dce5e0;padding:4px 0 12px}
    .yz-record .facts:empty,.yz-record [hidden]{display:none}
    .yz-record .plan-items{max-height:40dvh;overflow:auto;overscroll-behavior:contain}
    .plan-items table{width:100%;border-collapse:collapse;text-align:left;font:inherit;font-variant-numeric:tabular-nums}
    .plan-items :is(th,td){padding:7px 10px;border-bottom:1px solid #dce5e0;overflow-wrap:anywhere}
    .plan-items th{position:sticky;top:0;background:#f1f6f3;color:#40564c;font-weight:600;text-align:left}
    .plan-items tr>:last-child{text-align:right;white-space:nowrap;width:6em}
    .plan-items tfoot{font-weight:600}
    .yz-record .discard{color:#873d1a;margin-top:14px}
    .yz-record .discard button{margin:6px 6px 0 0}
    .yz-record .discard [name=drop]{color:#932f20}
    .yz-record label{display:block;margin-top:14px;font-weight:500}
    .yz-record input,.yz-record textarea{display:block;box-sizing:border-box;min-width:0;width:100%;margin-top:6px;
      font:400 16px/1.5 system-ui,sans-serif;color:inherit;border:1px solid #a0b9b3;background:white;border-radius:4px;padding:7px}
    .yz-record textarea{resize:vertical;min-height:96px}
    .yz-record .controls{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:18px}
    .yz-record button{padding:7px 14px;border-radius:5px;font:inherit;min-height:38px;border:1px solid #abbdb9;color:inherit;background:white;cursor:pointer}
    .yz-record button[type=submit]{color:white;background:#0f5f57;border-color:#0f5f57}
    .yz-record button:disabled{opacity:.65;cursor:wait}.yz-record [role=status]{margin-top:9px;color:#983417}
    .yz-record :focus-visible{outline:2px solid #126b62;outline-offset:2px}
  </style><form><h2 id="record-title"></h2><div class="ref"></div><div class="facts"></div>
    <div class="fields"></div><div role="status" aria-live="polite"></div>
    <div class="discard" hidden>放弃本次填写？<br><button type="button" name="keep">继续填写</button>
      <button type="button" name="drop">放弃填写</button></div>
    <div class="controls"><button type="button" name="cancel">关闭</button>
    <button type="button" name="refresh" hidden>核对最新记录</button><button type="submit"></button></div></form>`;
  const $=selector=>dialog.querySelector(selector);
  const form=$('form'),submit=$('[type=submit]'),refresh=$('[name=refresh]'),status=$('[role=status]');
  const fields=$('.fields'),facts=$('.facts');
  let busy=false, stale=false;
  $('h2').textContent=({undo:'归档记录',read:'销售计划通知',archive:'归档订单'})[action];
  $('.ref').textContent=[order.no,customer].filter(Boolean).join('\n');
  submit.textContent=labels[action];
  if(action==='archive'){
    fields.innerHTML=`<label>归档原因（必填）<textarea name="reason" maxlength="200" required></textarea></label>
      <label>实际交付说明（选填）<input name="delivered" maxlength="60"></label>`;
    form.elements.delivered.value=delivered;
  }else if(action==='read'){
    facts.textContent=`第 ${notice.revision} 版 · ${formatPlanTime(notice.at)} 送达`;
    if(Array.isArray(samples) && samples.length){
      fields.classList.add('plan-items');
      fields.innerHTML=`<table aria-label="销售上机计划"><thead><tr><th>样本</th><th>计划次数</th></tr></thead><tbody></tbody></table>`;
      const body=fields.querySelector('tbody');
      let total=0;
      for(const item of samples){
        const row=body.insertRow(),count=String(item?.execCount ?? '').trim();
        row.insertCell().textContent=item?.name || '未命名样本';
        const n=/^\d+$/.test(count)?Number(count):NaN;
        row.insertCell().textContent=Number.isSafeInteger(n)?`${n} 次`:'未登记';
        total+=n;
      }
      if(Number.isSafeInteger(total)){
        const row=fields.querySelector('table').createTFoot().insertRow();
        row.insertCell().textContent=`合计 ${samples.length} 份`;
        row.insertCell().textContent=`${total} 次`;
      }
    }else fields.textContent='该版未留存样本明细';
  }else{
    const a=order.arch;
    facts.textContent=`归档人：${a.by || '未记录'}\n归档时间：${time(a.at)}\n实际交付：${a.delivered || '未填写'}\n归档原因：${a.reason || '未填写'}`;
  }
  const lock=value=>{
    busy=value;
    for(const field of form.elements)field.disabled=value;
    submit.disabled=busy || stale;
    submit.textContent=busy?'正在核对…':labels[action];
  };
  const conflict=message=>{
    stale=true;status.textContent=message;refresh.hidden=false;
  };
  const discard=$('.discard'),controls=$('.controls');
  const original=JSON.stringify([...new FormData(form)]);
  function cancel(){
    if(busy)return;
    if(!discard.hidden){resume();return;}
    if(JSON.stringify([...new FormData(form)])===original){dialog.close();return;}
    controls.hidden=true;discard.hidden=false;fields.inert=true;$('[name=keep]').focus();
  }
  function resume(){
    controls.hidden=false;discard.hidden=true;fields.inert=false;
    fields.querySelector('textarea,input')?.focus();
  }
  dialog.oncancel=e=>{e.preventDefault();cancel();};
  dialog.onclose=()=>dialog.remove();
  $('[name=cancel]').onclick=cancel;
  $('[name=keep]').onclick=resume;
  $('[name=drop]').onclick=()=>{if(!busy)dialog.close();};
  refresh.onclick=async()=>{
    if(busy)return;
    lock(true);
    try{
      const current=await latest();
      const row=current.orders.find(o=>o.id===order.id && o.no===order.no);
      if(!row || action==='read' || JSON.stringify(row.arch)!==JSON.stringify(order.arch)){
        status.textContent='云端记录已变化，请关闭后查看订单，未重复提交。';refresh.hidden=true;
        return;
      }
      revision=current.rev;stale=false;refresh.hidden=true;
      status.textContent='已核对最新版本，请确认本次填写后重新提交。';
    }catch{status.textContent='核对失败，填写内容仍在，请稍后重试。';}
    finally{lock(false);}
  };
  form.onsubmit=async e=>{
    e.preventDefault();if(busy || stale || !discard.hidden)return;
    const fields=Object.fromEntries(new FormData(form));
    if(action==='archive' && !fields.reason.trim()){status.textContent='请填写归档原因。';return;}
    if(ready && !ready()){status.textContent='请先核对工作台的保存状态，本次尚未提交。';return;}
    const body={...fields,id:order.id,no:order.no,action,revision,stageAtArch:stage};
    if(action==='read')Object.assign(body,{noticeId:notice.id,noticeRevision:notice.revision});
    lock(true);status.textContent='';
    try{
      const res=await fetch('./api/order-record',{method:'POST',credentials:'same-origin',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
      const result=await res.json();
      if(res.status===409){conflict('未提交：'+result.error);return;}
      if(res.status>=500)throw Error();
      if(!res.ok || !result.ok){status.textContent=result.error || '未提交，请核对订单。';return;}
      if(result.id!==order.id || result.no!==order.no || result.action!==action || result.revision!==revision+1 ||
          (action==='read' && (result.read?.id!==notice.id || result.read.revision!==notice.revision || !result.read.at)) ||
          (action==='archive' && (!result.archive?.at || result.archive.reason!==body.reason.trim() || result.archive.delivered!==body.delivered.trim())) ||
          (action==='undo' && result.archive!==null))throw Error();
      await accept(result,success[action]+'：'+order.no);
      dialog.close();
    }catch{conflict('保存结果未确认，填写内容仍在。请核对最新记录。');}
    finally{lock(false);}
  };
  document.body.append(dialog);dialog.showModal();
  fields.querySelector('textarea,input')?.focus({preventScroll:true});
}
