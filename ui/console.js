const $=id=>document.getElementById(id);
const bar=document.querySelector('.top-row'),tabs=$('tabs');
const icons={'lab-oa':'flask-conical',gridsheet:'table-2','index-ledger':'notebook-tabs',outsource:'package-open',
  'staff-desk':'panels-top-left',sales:'briefcase-business',admin:'id-card'};
const active=()=>tabs.querySelector('[aria-selected=true]');
const compact=matchMedia('(max-width:1000px)');
const picker=document.createElement('button');
function paint(){
  if(!active())return;
  picker.innerHTML=active().innerHTML+yzIcon('chevron-down');
}
function expanded(show,restore){
  document.querySelector('header.top').classList.toggle('expanded',show);
  picker.setAttribute('aria-expanded',String(show));
  if(restore)picker.focus({preventScroll:true});
}
function init(){
  bar.querySelector('h1').innerHTML=`<span>${yzIcon('cloud-check')}</span>云准`;
  picker.id='viewPicker';picker.type='button';picker.setAttribute('aria-expanded','false');picker.setAttribute('aria-controls','tabs');
  tabs.before(picker);
  picker.addEventListener('click',()=>{
    const show=picker.getAttribute('aria-expanded')!=='true';expanded(show);
    if(show)active()?.focus({preventScroll:true});
  });
  tabs.addEventListener('click',e=>{if(compact.matches && e.target.closest('button') && e.detail)expanded(false,true);});
  tabs.addEventListener('keydown',e=>{
    if(!compact.matches)return;
    if(e.key===' ' || e.key==='Enter'){e.preventDefault();e.target.click();expanded(false,true);}
    if(['ArrowDown','ArrowUp'].includes(e.key)){
      e.preventDefault();
      const options=[...tabs.children],n=options.indexOf(e.target)+(e.key==='ArrowDown'?1:-1);
      const b=options[(n+options.length)%options.length];b.focus();b.click();
    }
  });
  compact.addEventListener('change',()=>expanded(false));
  document.addEventListener('keydown',e=>{if(e.key==='Escape' && picker.getAttribute('aria-expanded')==='true')expanded(false,true);});
  document.addEventListener('pointerdown',e=>{if(!tabs.contains(e.target) && !picker.contains(e.target))expanded(false);});
  document.addEventListener('focusin',e=>{if(!tabs.contains(e.target) && !picker.contains(e.target))expanded(false);});
  window.addEventListener('blur',()=>expanded(false));
  $('backToOrder').insertAdjacentHTML('afterbegin',yzIcon('arrow-left'));
}
init();
function decorate(){
  for(const b of tabs.children){
    if(!b.firstElementChild)b.insertAdjacentHTML('afterbegin',yzIcon(icons[b.id.slice(4)]));
  }
  paint();
}
const observe=new MutationObserver(decorate);
observe.observe(tabs,{childList:true,attributes:true,subtree:true,attributeFilter:['aria-selected']});
decorate();
