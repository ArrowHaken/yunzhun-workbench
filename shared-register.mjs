// The host supplies an authenticated principal, dataset identifier and an atomic
// transaction. Only administrative overrides, never embedded source rows, travel.
const plain=value=>value && Object.getPrototypeOf(value)===Object.prototype;
const key=value=>typeof value==='string' && value.length>0 && value.length<=200 && !/[\x00-\x1f]/.test(value) && !Object.hasOwn(Object.prototype,value);
const numeric=value=>typeof value==='number' && Number.isFinite(value) && value>=0;
export function cleanRegister(input){
  if(!plain(input) || !Array.isArray(input.extra) || input.extra.length>10000) throw Error('台账格式不正确');
  const data={};
  for(const name of ['status','g','total']) {
    if(!plain(input[name]) || Object.keys(input[name]).length>50000) throw Error('缺少台账字段');
    const pairs=Object.entries(input[name]);
    for(const [id,value] of pairs){
      if(!key(id) || !(name==='status'?['wait','sent','cancel'].includes(value):numeric(value))) throw Error('状态条目不合法');
    }
    data[name]=Object.fromEntries(pairs);
  }
  const seen=new Set();
  data.extra=input.extra.map(({id,parent,vendor,g0})=>{
    if(!key(id) || !key(parent) || !key(vendor) || seen.has(id) || !numeric(g0) || id===parent) throw Error('附加行不合法');
    seen.add(id);return {id,parent,vendor,g0};
  });
  return data;
}

// A sent row is the receipt for one batch. A later full-state write may append
// new batches, but must not rewrite the quantities or links behind a receipt.
function keepsReceipts(previous,data){
  for(const [id,status] of Object.entries(previous.status)){
    if(status==='sent' && (data.status[id]!=='sent' || previous.g[id]!==data.g[id] || previous.total[id]!==data.total[id]))return false;
  }
  const extras=new Map(data.extra.map(e=>[e.id,e]));
  for(const old of previous.extra){
    const next=extras.get(old.id);
    if(!next || next.g0!==old.g0 || next.vendor!==old.vendor || next.parent!==old.parent)return false;
    extras.delete(old.id);
  }
  for(const {id,parent} of extras.values())if(previous.status[id]==='sent' || previous.status[parent]==='sent')return false;
  return true;
}

export function registerRoute({dataset,read,transaction,readBody,json}) {
  if(!key(dataset)) throw Error('缺少台账数据集编号');
  function state(store){return store.registers?.[dataset] || {revision:0,data:{status:{},g:{},total:{},extra:[]}};}
  return async (req,res,viewer)=>{
    res.setHeader('cache-control','private, no-store');
    if(!viewer?.id || !viewer.canReadRegister) return json(res,403,{ok:false,error:'无权查看台账'});
    if(req.method==='GET') return json(res,200,{ok:true,dataset,sentAt:{},...state(await read()),canWrite:!!viewer.canWriteRegister});
    if(req.method!=='PUT' || !viewer.canWriteRegister) return json(res,403,{ok:false,error:'无权修改台账'});
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return json(res,415,{ok:false});
    let body,data;
    try {body=JSON.parse(await readBody(req,2000000));data=cleanRegister(body.data);}
    catch {return json(res,400,{ok:false,error:'台账内容无效'});}
    const update=await transaction(store=>{
      const old=state(store);
      if(body.dataset!==dataset || body.revision!==old.revision) return null;
      if(!keepsReceipts(old.data,data))return null;
      const at=new Date().toISOString(),sentAt={...old.sentAt};
      // Legacy sent rows have no reliable per-row date. Never infer it from old.at.
      for(const [id,status] of Object.entries(data.status)){
        if(status==='sent' && old.data.status[id]!=='sent')sentAt[id]=at;
      }
      const next={data,revision:old.revision+1,by:viewer.id,at,sentAt};
      store.registers={...store.registers,[dataset]:next};
      return next;
    });
    if(!update) return json(res,409,{ok:false,error:'台账已有更新'});
    return json(res,200,{ok:true,dataset,revision:update.revision,sentAt:update.sentAt});
  };
}

// Keep the existing record file as the source of truth. The host's transaction
// must compare the revision and persist the update under the same write lock.
export function recordsRoute({read,transaction,readBody,json,products}) {
  const columns=new Map(products.map(p=>[p.k,new Set(['id',...p.cols])]));
  if(!columns.size || ![...columns.keys()].every(key))throw Error('缺少记录分组');
  function valid(data){
    if(!plain(data) || Object.keys(data).length!==columns.size) return false;
    const seen=new Set();
    for(const [name,fields] of columns){
      const group=data[name];
      if(!Array.isArray(group) || group.length>50000)return false;
      for(const row of group){
        if(!plain(row) || !key(row.id) || seen.has(row.id))return false;
        seen.add(row.id);
        for(const [field,value] of Object.entries(row)){
          if(!fields.has(field) || !(value===null || typeof value==='boolean' || Number.isFinite(value) ||
            (typeof value==='string' && value.length<=32000)))return false;
        }
      }
    }
    return true;
  }
  return async(req,res,viewer)=>{
    res.setHeader('cache-control','private, no-store');
    if(!viewer?.id || viewer.canReadRecords!==true)return json(res,403,{ok:false});
    if(req.method==='GET'){
      const {revision,data}=await read();
      const canWrite=viewer.canWriteRecords===true && Number.isSafeInteger(revision) && revision>=0 && valid(data);
      return json(res,200,{ok:true,revision,data,canWrite});
    }
    if(req.method!=='POST' || viewer.canWriteRecords!==true)return json(res,403,{ok:false});
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return json(res,415,{ok:false});
    let body;
    try{body=JSON.parse(await readBody(req,8000000));} catch{return json(res,400,{ok:false});}
    if(!Number.isSafeInteger(body?.revision) || body.revision<0 || !valid(body.data))return json(res,400,{ok:false});
    const revision=await transaction(current=>{
      if(body.revision!==current.revision || !valid(current.data))return null;
      Object.assign(current,{revision:current.revision+1,data:body.data,by:viewer.id,at:new Date().toISOString()});
      return current.revision;
    });
    return revision==null?json(res,409,{ok:false,error:'记录已变更'}):json(res,200,{ok:true,revision});
  };
}
