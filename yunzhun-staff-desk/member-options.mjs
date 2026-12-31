const lists=['operator','checker'];

// 登录成员按 ID 动态解析；手工姓名只用于表单候选，不绑定身份或授权。
async function directory(host){
  const names=new Map();
  for(const member of await host.listMembers()){
    const name=typeof member.name==='string' && member.name.trim();
    if(member.active===true && !member.disabled && !member.deletedAt && typeof member.id==='string' && member.id.trim() && name && name!=='其他'){
      names.set(member.id,name);
    }
  }
  return names;
}

// 已通过业务页访问检查后，宿主每次加载页面时将返回值注入 window.YZ_MEMBER_OPTIONS，
// 早于 app.js 和 yz-adapter.js；不要把管理接口的成员目录、ID 或权限下发到表单。
// 缺少键沿用旧候选；显式空名单（包括全部停用）不能退回旧名单。
export async function readMemberOptions(host){
  const {memberOptions:config} = await host.readStore();
  if(!lists.some(key=>config?.[key]!=null))return {};
  const names=await directory(host),options={};
  for(const key of lists){
    if(config[key]==null)continue;
    const linked=config[key].map(id=>names.get(id)).filter(Boolean);
    options[key]=[...new Set([...linked,...(config[key+'Names'] ?? [])])];
  }
  return options;
}

// 工作台切换页签时保留 iframe。只更新候选姓名，不重载正在编辑的表单。
export function withMemberOptions(html,choices,endpoint=''){
  const serialize=value=>JSON.stringify(value).replaceAll('<','\\u003c');
  return html.replace('<head>',()=>`<head><script>
    window.YZ_MEMBER_OPTIONS=${serialize(choices)};
    (function(){
      let version=0;
      async function refresh(){
        const current=++version;
        try{
          const url=${serialize(endpoint)} || (window.__YZ_BASE__ ? window.__YZ_BASE__+'/' : '')+'api/member-choices';
          const response=await fetch(url,{cache:'no-store'});
          const data=response.ok && await response.json();
          if(!data?.ok || current!==version || JSON.stringify(data.choices)===JSON.stringify(window.YZ_MEMBER_OPTIONS))return;
          window.YZ_MEMBER_OPTIONS=data.choices;
          window.dispatchEvent(new Event('yunzhun-member-options'));
        }catch{ /* 下次切回页签时重试。 */ }
      }
      window.addEventListener('message',event=>{
        if(event.source===parent && event.origin===location.origin && event.data?.type==='yunzhun-resume')refresh();
      });
      window.addEventListener('focus',refresh);
    })();
  </script>`);
}

function settings(config,names){
  const result={revision:config.revision ?? 0,members:Array.from(names,([id,name])=>({id,name}))};
  for(const key of lists){
    result[key]=config[key]?.filter(id=>names.has(id)) ?? null;
    result[key+'Names']=config[key+'Names'] ?? [];
  }
  return result;
}

function manualNames(values){
  if(!Array.isArray(values))return null;
  const names=new Set();
  for(const value of values){
    if(typeof value!=='string' || /[\p{Cc}<>,，、;；]/u.test(value))return null;
    const name=value.trim();
    if(!name)continue;
    if(name==='其他' || /^[=+@-]/.test(name) || [...name].length>40)return null;
    names.add(name);
    if(names.size>200)return null;
  }
  return [...names];
}

// 挂在宿主已有的成员管理鉴权和 CSRF 检查之后，viewer 只取自服务端会话。
export async function memberOptionsRoute(host,req,res,viewer){
  const send=async(status,body)=>{await host.json(res,status,{ok:status===200,...body});return true;};
  const denied=()=>send(403,{error:'无成员管理权限'});
  res.setHeader('Cache-Control','private, no-store');
  if(!viewer?.id || await host.canManageMembers?.(viewer)!==true)return denied();
  if(req.method==='GET'){
    const store=await host.readStore();
    return send(200,settings(store.memberOptions || {},await directory(host)));
  }
  if(req.method!=='POST')return send(405,{error:'不支持此操作'});
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return send(415,{error:'请提交 JSON 名单'});
  let body;
  try{body=JSON.parse(await host.readBody(req,128000));}catch{return send(400,{error:'名单格式或大小不正确'});}
  if(!Number.isSafeInteger(body?.revision) || !lists.some(k=>Object.hasOwn(body,k)) ||
      Object.keys(body).some(k=>k!=='revision' && !lists.some(key=>k===key || (k===key+'Names' && Array.isArray(body[key])))))
    return send(400,{error:'请核对名单和版本'});
  return host.serial(async()=>{
    if(await host.canManageMembers?.(viewer)!==true)return denied();
    const store=await host.readStore(),config=store.memberOptions || {};
    if(body.revision!==(config.revision ?? 0))return send(409,{error:'名单已更新，请重新读取后核对'});
    const names=await directory(host),next={...config,revision:body.revision+1};
    for(const key of lists){
      if(!Object.hasOwn(body,key))continue;
      const ids=body[key],namesKey=key+'Names';
      if(ids===null){delete next[key];delete next[namesKey];continue;}
      if(!Array.isArray(ids) || ids.some(id=>!names.has(id)))return send(400,{error:'名单包含无效或已停用的成员'});
      next[key]=[...new Set(ids)];
      if(Object.hasOwn(body,namesKey)){
        const manual=manualNames(body[namesKey]);
        if(!manual)return send(400,{error:'请核对手工姓名，每栏最多 200 人，每人最多 40 字，不能包含公式或保留选项'});
        if(manual.length)next[namesKey]=manual;
        else delete next[namesKey];
      }
    }
    await host.writeStore({...store,memberOptions:next});
    return send(200,settings(next,names));
  });
}
