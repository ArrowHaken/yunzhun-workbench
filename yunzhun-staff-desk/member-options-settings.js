// 由“成员与权限”挂载，传入同源管理接口及宿主已有的带 CSRF 校验的 fetch。
export async function mountMemberOptions(root,url,request=fetch){
  const form=document.createElement('form');
  form.className='yz-member-options';
  form.innerHTML=`<style>
    .yz-member-options .lists{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:16px}
    .yz-member-options fieldset{min-width:0;margin:0;border:1px solid #d4dfda;border-radius:6px;padding:10px 14px}
    .yz-member-options legend{font-weight:600;padding:0 5px}
    .yz-member-options label{display:flex;align-items:center;gap:8px;min-height:34px;overflow-wrap:anywhere;cursor:pointer}
    .yz-member-options input{accent-color:#17694f;flex:none}
    .yz-member-options .people{max-height:280px;overflow:auto;border-top:1px solid #d4dfda;margin-top:6px}
    .yz-member-options footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:14px}
    .yz-member-options button{font:inherit;padding:7px 14px;border-radius:5px;border:1px solid #d4dfda;cursor:pointer}
    .yz-member-options button[type=submit]{background:#17694f;color:white}
    .yz-member-options button:disabled{opacity:.55;cursor:default}
  </style><div class="lists"></div><footer><button type="submit" disabled>保存名单</button>
    <button type="button" hidden>重新读取</button><span role="status"></span></footer>`;
  root.replaceChildren(form);
  const lists=form.querySelector('.lists'),save=form.querySelector('[type=submit]');
  const reload=form.querySelector('[type=button]'),status=form.querySelector('[role=status]');
  let revision,changes;

  function draw(data){
    revision=data.revision;changes={};lists.replaceChildren();
    const seen=new Set(),duplicates=new Set();
    for(const {name} of data.members){if(seen.has(name))duplicates.add(name);seen.add(name);}
    for(const [key,title] of [['operator','操作人候选名单'],['checker','复核人候选名单']]){
      const field=document.createElement('fieldset');
      field.innerHTML=`<legend>${title}</legend><label><input type="checkbox">使用默认名单</label><div class="people"></div>`;
      const useDefault=field.querySelector('input'),people=field.querySelector('.people');
      useDefault.name=key+'Default';useDefault.checked=data[key]===null;
      people.hidden=useDefault.checked;
      const selected=new Set(data[key]);
      for(const {id,name} of data.members){
        const label=document.createElement('label'),box=document.createElement('input');
        box.type='checkbox';box.name=key;box.value=id;box.checked=selected.has(id);
        label.append(box,duplicates.has(name)?`${name}（${id}）`:name);people.append(label);
      }
      if(!data.members.length)people.textContent='暂无启用成员';
      field.onchange=()=>{
        people.hidden=useDefault.checked;
        const ids=Array.from(people.querySelectorAll(':checked'),box=>box.value);
        const unchanged=useDefault.checked ? data[key]===null :
          data[key]!==null && ids.length===selected.size && ids.every(id=>selected.has(id));
        if(unchanged)delete changes[key];else changes[key]=useDefault.checked?null:ids;
        save.disabled=!Object.keys(changes).length;
        status.textContent=save.disabled?'':'尚未保存';
      };
      lists.append(field);
    }
  }

  async function load(update){
    save.disabled=true;reload.hidden=true;
    for(const field of lists.children)field.disabled=true;
    status.textContent=update?'保存中…':'读取中…';
    try{
      const response=await request(url,{credentials:'same-origin',cache:'no-store',...(update && {
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision,...changes})
      })});
      const data=await response.json();
      if(!response.ok || !data.ok){
        if(response.status===403 || response.status===401)lists.replaceChildren();
        status.textContent=data.error || '名单读取失败';reload.hidden=false;return;
      }
      draw(data);status.textContent=update?'名单已保存':'';
    }catch{status.textContent='未能确认名单，请重新读取';reload.hidden=false;}
  }
  form.onsubmit=e=>{e.preventDefault();if(!save.disabled)load(true);};
  reload.onclick=()=>load(false);
  await load(false);
}
