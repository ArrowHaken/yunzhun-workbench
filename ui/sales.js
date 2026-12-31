const $=id=>document.getElementById(id);
const form=$('sectNew'),list=$('list'),intro=form.firstElementChild;
const tabs=form.querySelector('.tabs');
const body=document.createElement('div');body.className='issue-body';
body.append(tabs,$('panelLink'),$('panelFill'));form.append(body);
const top=document.createElement('div');top.className='issue-heading';
top.innerHTML='<h2>发单</h2>';top.append(intro.querySelector('.newcu'));form.prepend(top);
const query=$('q');query.insertAdjacentHTML('beforebegin',`<div class="issue-search">${yzIcon('search')}</div>`);
query.previousElementSibling.append(query);
const addIcon=(el,name)=>{if(el && !el.querySelector('svg'))el.insertAdjacentHTML('afterbegin',yzIcon(name));};
const total=document.createElement('span');total.className='issue-count';
intro.querySelector('h2').append(total);
function customers(){
  const people=list.querySelectorAll('.item');
  total.textContent=people.length?String(people.length):'';
  for(const button of people){
    if(button.querySelector('.monogram'))continue;
    const name=button.querySelector('.nm').textContent;
    const initial=document.createElement('span');initial.setAttribute('aria-hidden','true');
    const hash=Array.from(name).reduce((sum,char)=>sum+char.codePointAt(0),0);
    initial.className='monogram shade-'+hash%6;initial.textContent=Array.from(name)[0] || '客';
    button.prepend(initial);button.insertAdjacentHTML('beforeend',yzIcon('chevron-right'));
  }
}
customers();new MutationObserver(customers).observe(list,{childList:true});
const links={btnNewCu:'user-plus',btnOpen:'arrow-up-right',btnNextInvite:'plus',btnSubmit:'check',pkClear:'arrow-left-right',ncSave:'user-check',copyIntake:'copy'};
for(const [id,icon] of Object.entries(links))addIcon($(id),icon);
addIcon(tabs.firstElementChild,'link-2');addIcon(tabs.lastElementChild,'square-pen');
const panels=['package','clipboard-list','list-filter','list-ordered','truck'];
$('panelFill').querySelectorAll('.card h2').forEach((h,i)=>addIcon(h,panels[i]));
$('kit').closest('.card').insertAdjacentHTML('beforebegin',`<h3 class="issue-service">${yzIcon('tag')}服务与报价</h3>`);
addIcon($('sayBox').querySelector('h2'),'send');
const copy=()=>addIcon($('btnCopy'),'copy');copy();new MutationObserver(copy).observe($('btnCopy'),{childList:true});
const completion=$('sectCommission');
function finance(){
  const results=$('mineResults');if(!results)return;
  const metrics=['wallet','clock-3','circle-check'];
  completion.querySelector('.mine-head h2').textContent='我的提成';
  const dates=completion.querySelector('.mine-range');
  if(!dates.querySelector('label'))dates.insertAdjacentHTML('afterbegin','<label for="mineFrom">归属日</label>');
  addIcon($('mineAll'),'calendar-days');
  function details(){
    results.querySelectorAll('.mine-totals small').forEach((el,i)=>addIcon(el,metrics[i]));
    for(const el of results.querySelectorAll('summary')){
      const title=el.querySelector('b');if(title.querySelector('span'))continue;
      const [customer,...service]=title.textContent.split(' · ');
      title.textContent=customer;
      const type=document.createElement('span');type.textContent=service.join(' · ');title.append(type);
      const state=el.querySelector('.mine-value small span:first-child');
      if(state)addIcon(state,({pending:'clock-3',confirmed:'circle-check',held:'pause',blocked:'circle-alert'})[state.className]);
    }
  }
  details();new MutationObserver(details).observe(results,{childList:true});
}
finance();new MutationObserver(finance).observe(completion,{childList:true});
for(const container of [$('sectNav'),tabs]){
  const items=()=>[...container.querySelectorAll('button:not([hidden])')];
  const sync=()=>{for(const b of items())b.tabIndex=b.getAttribute('aria-pressed')==='true'?0:-1;};
  sync();new MutationObserver(sync).observe(container,{attributes:true,subtree:true,attributeFilter:['aria-pressed']});
  container.addEventListener('keydown',e=>{
    const options=items(),i=options.indexOf(e.target),n=options.length;
    const next={ArrowLeft:(i+n-1)%n,ArrowRight:(i+1)%n,Home:0,End:n-1}[e.key];
    if(i<0||next==null)return;
    e.preventDefault();options[next].focus();options[next].click();
  });
}
