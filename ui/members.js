const $=id=>document.getElementById(id);
const root=document.querySelector('.wrap'),head=root.querySelector('header');
head.querySelector('h1').textContent='成员与权限';
const about=head.querySelector('.sub');
const panel=$('accountEditor').closest('.panel'),names=$('memberOptions').closest('.panel'),devices=$('devBody').closest('.panel');
panel.id='accounts';names.id='roster';devices.id='devices';
const nav=document.createElement('nav');nav.className='audience';nav.setAttribute('aria-label','成员管理');
const parts=[['accounts','id-card','成员授权'],['roster','users-round','操作人和复核人'],['devices','smartphone','拍照设备'],['trialBanner','shield-check','准入设置']];
nav.innerHTML=parts.map(([id,icon,name])=>`<button type="button" aria-controls="${id}">${yzIcon(icon)}${name}</button>`).join('');
head.after(nav);
function openPart(id){
  for(const button of nav.children){
    const section=button.getAttribute('aria-controls'),selected=section===id;
    button.setAttribute('aria-pressed',String(selected));button.tabIndex=selected?0:-1;
    $(section).hidden=!selected;
  }
}
for(const b of nav.children)b.onclick=()=>openPart(b.getAttribute('aria-controls'));
nav.onkeydown=e=>{
  const i=[...nav.children].indexOf(e.target),len=nav.children.length;
  const sel={ArrowRight:(i+1)%len,ArrowLeft:(i+len-1)%len,Home:0,End:len-1}[e.key];
  if(sel==null)return;e.preventDefault();nav.children[sel].focus();nav.children[sel].click();
};
openPart('accounts');
const refresh=$('refreshBtn');refresh.title=refresh.textContent;refresh.setAttribute('aria-label',refresh.title);refresh.innerHTML=yzIcon('refresh-cw');
$('undoAccountsBtn').textContent='撤销更改';$('undoAccountsBtn').insertAdjacentHTML('afterbegin',yzIcon('undo-2'));
$('saveAccountsBtn').insertAdjacentHTML('afterbegin',yzIcon('save'));
const filters=document.createElement('div');filters.className='people-filters';
filters.innerHTML=`<label>${yzIcon('search')}<input id="personQuery" type="search" aria-label="搜索成员或账号" placeholder="搜索姓名、账号"></label>
  <select id="personStatus" aria-label="成员状态"><option value="">全部状态</option><option value="pending">待审批</option><option value="active">已启用</option><option value="disabled">已停用</option></select>`;
panel.querySelector('.account-head h2').replaceWith(filters);
const total=document.createElement('span');total.id='accCount';filters.append(total);
const body=$('accBody'),labels=['成员 / 账号','状态','当前角色','授权详情'];
panel.querySelectorAll('th').forEach((th,i)=>{th.textContent=labels[i];});
const empty=document.createElement('p');empty.className='empty-members';empty.textContent='未找到符合条件的成员';empty.hidden=true;
$('accountEditor').after(empty);
const description=document.createElement('details');description.className='role-explanation';description.innerHTML='<summary>角色与审核权限说明</summary>';description.append(about);panel.append(description);
const rows=()=>[...body.querySelectorAll('[data-acc-id]')];
const expanded=new Set();
function filter(){
  const q=$('personQuery').value.trim().toLowerCase(),status=$('personStatus').value;
  let n=0,pending=0;
  const list=rows();
  for(const tr of list){
    const st=tr.querySelector('select').value;
    if(st==='pending')pending++;
    tr.hidden=!!((status && status!==st)||!tr.cells[0].textContent.toLowerCase().includes(q));
    if(!tr.hidden)n++;
  }
  total.textContent=q||status?`${n} / ${list.length} 人`:`${list.length} 人`;
  empty.hidden=n>0 || !list.length;
  $('personStatus').options[1].textContent=pending?`待审批 (${pending})`:'待审批';
}
$('personQuery').oninput=$('personStatus').onchange=filter;
const update=tr=>{
  const name=tr.querySelector('[data-field=displayName]').value.trim()||'未命名成员';
  tr.querySelector('.person-name').textContent=name;
  tr.querySelector('.initial').textContent=Array.from(name)[0];
  const roleCell=tr.cells[2],assigned=[...tr.querySelectorAll('[data-role]:checked')];
  roleCell.replaceChildren();
  for(const box of assigned){
    const chip=document.createElement('span');chip.className='assigned '+box.dataset.role;chip.textContent=box.parentElement.textContent.trim();roleCell.append(chip);
  }
  if(!assigned.length)roleCell.textContent='未分配';
  const perms=tr.querySelectorAll('[data-perm]:checked').length,customers=tr.querySelectorAll('[data-cust]:checked').length;
  tr.querySelector('.scope-count').textContent=perms?`${perms} 项权限`:customers?`${customers} 位客户`:'未单独授权';
  tr.querySelector('.open-access').setAttribute('aria-label',name+'的授权详情');
};
function decorate(){
  for(const [i,tr] of rows().entries()){
    if(tr.dataset.ready)continue;
    tr.dataset.ready='true';
    const [person,state,roles,perm]=tr.cells,input=person.querySelector('input'),select=state.querySelector('select'),roleChecks=roles.firstElementChild;
    const handle=person.querySelector('.sub');handle.textContent=handle.textContent.replace(/^CatsCo: /,'@');
    const editor=tr.insertCell();editor.id='account-options-'+i;editor.className='grant-settings';
    editor.innerHTML='<div class="identity-edit"><label>姓名</label><label>成员状态</label></div><div class="role-edit"><strong>角色</strong></div><div class="perm-edit"><strong>财务与台账</strong></div>';
    editor.querySelector('label').append(input);editor.querySelector('label:last-child').append(select);
    editor.querySelector('.role-edit').append(roleChecks);editor.querySelector('.perm-edit').append(...perm.children);
    const nested=editor.querySelector('summary');if(nested)nested.textContent='销售可见客户';
    person.innerHTML=`<span class="initial tone-${i%4}" aria-hidden="true"></span><div><strong class="person-name"></strong></div>`;person.lastElementChild.append(handle);
    state.lastElementChild.remove();
    roles.removeAttribute('data-title');perm.removeAttribute('data-title');
    perm.innerHTML=`<button type="button" class="open-access" aria-controls="${editor.id}"><span class="scope-count"></span>${yzIcon('chevron-down')}</button>`;
    const trigger=perm.firstElementChild,uid=tr.dataset.accId;
    const toggle=on=>{
      if(on)expanded.add(uid);else expanded.delete(uid);
      editor.hidden=!on;trigger.setAttribute('aria-expanded',String(on));
    };
    trigger.onclick=()=>toggle(editor.hidden);
    tr.onclick=e=>{if(!e.target.closest('button,input,select,label,summary,.grant-settings')&&!getSelection().toString())trigger.click();};
    tr.onkeydown=e=>{if(e.key==='Escape' && !editor.hidden){toggle(false);trigger.focus();}};
    toggle(expanded.has(uid));update(tr);
  }
  filter();
}
new MutationObserver(decorate).observe(body,{childList:true});decorate();
for(const event of ['input','change'])body.addEventListener(event,e=>{
  const tr=e.target.closest('[data-acc-id]');if(tr)update(tr);
});
const rosterTitle=names.querySelector('h2');rosterTitle.firstChild.textContent='候选名单';rosterTitle.querySelector('.sub').textContent='仅影响人员选项，不授予审核权限';
const deviceTitle=devices.querySelector('h2');deviceTitle.firstChild.textContent='已配对手机';deviceTitle.querySelector('.sub').textContent='配对码由实验工作台生成';
const addIcons=()=>{
  for(const btn of names.querySelectorAll('.name-bar button,button[type="submit"]')){
    if(!btn.querySelector('svg'))btn.insertAdjacentHTML('afterbegin',yzIcon(btn.type==='submit'?'save':'upload'));
  }
};
new MutationObserver(addIcons).observe(names,{childList:true,subtree:true});addIcons();
