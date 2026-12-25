import {randomInt,randomUUID} from 'node:crypto';

const text=value=>String(value ?? '').trim();
const personal=co=>co.kind==='personal' || co.type==='个人';
const find=(rows,id)=>rows.find(row=>row.id===id);
function fail(message,status=400){throw Object.assign(new Error(message),{status});}
function field(value,max=200){
  if(value!=null && typeof value!=='string')fail('请核对档案字段格式');
  if(text(value).length>max)fail(`字段过长，最多 ${max} 字`);
  return text(value);
}
function phones(values){
  if(!Array.isArray(values))fail('请填写联系电话');
  const list=values.map(p=>field(p,32).replace(/[\s()+-]/g,'')).filter(Boolean);
  if(list.some(p=>!/^\d{6,15}$/.test(p)))fail('联系电话应为 6 至 15 位数字');
  return [...new Set(list)];
}
function codeFor(store){
  const alphabet='23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const used=new Set(['customers','orders','intakes'].flatMap(k=>(store[k] || []).map(r=>r.code)));
  let code;
  do { code=Array.from({length:8},()=>alphabet[randomInt(alphabet.length)]).join(''); } while(used.has(code));
  return code;
}

// 老样例只有客户上的单位名、组名。只在副本中补视图，GET 不落库，也不按人名合并客户。
function directory(store){
  const companies=store.companies ??= [],groups=store.groups ??= [],customers=store.customers ??= [];
  const byId=new Map(),byName=new Map();
  function index(co){
    const name=text(co.name);
    byId.set(co.id,co);
    byName.set(name,byName.has(name)?null:co);
  }
  companies.forEach(index);
  const companyOf=c=>c.companyId?byId.get(c.companyId):byName.get(text(c.company));
  const groupOf=c=>c.groupId || (text(c.groupName)?'demo-group-'+c.id:'');
  // 编号优先。全称有歧义时，让没有编号的旧客户留在“未归单位”。
  const identified=new Set(customers.filter(c=>c.companyId).map(c=>text(c.company)));
  for(const c of customers){
    const name=text(c.company);
    if(!name || (c.companyId?byId.has(c.companyId):identified.has(name) || byName.has(name)))continue;
    const co={id:c.companyId || (byId.has(c.id)?'demo-company-'+c.id:c.id),name,kind:'company'};
    companies.push(co);index(co);
  }
  for(const c of customers){
    const co=companyOf(c);
    const id=groupOf(c);
    if(co && !personal(co) && id && text(c.groupName) && !find(groups,id)){
      groups.push({id,name:text(c.groupName),companyId:co.id,company:co.name,lead:text(c.groupLead)});
    }
  }
  for(const g of groups){
    const co=companyOf(g);
    if(co){g.companyId=co.id;g.company=co.name;}
  }
  return {companies,groups,customers,companyOf,groupOf};
}

function referenced(store,id){
  const keys=['orders','intakes','invites','contracts','invoiceContracts','invoices','invoiceDocs','payments',
    'advances','advanceDeductions','openingBalances','collectionTransfers','commissionReviews','financeJournal'];
  return keys.some(k=>store[k]?.some(r=>[r.customerId,r.sign?.snapshot?.customerId,r.command?.customerId].includes(id))) ||
    Object.values(store.billingAssignments || {}).some(a=>a.customerId===id || a.originalCustomerId===id ||
      a.history?.some(h=>h.from===id || h.to===id));
}

function change(store,section,id,method,b,viewer){
  const {companies,groups,customers,companyOf,groupOf}=directory(store);
  const now=new Date().toISOString();
  const revise=()=>{store.financeRevision=(store.financeRevision || 0)+1;};
  if(section==='companies'){
    const co=id?find(companies,id):{id:randomUUID(),createdAt:now};
    if(!co)fail('单位或个人档案不存在',404);
    const members=customers.filter(c=>companyOf(c)===co),teams=groups.filter(g=>g.companyId===co.id);
    if(method==='DELETE'){
      if(members.length || teams.length || store.orders?.some(o=>o.companyId===id || o.companyName===co.name))
        fail('仍有关联客户、组别或订单，不能删除档案',409);
      companies.splice(companies.indexOf(co),1);
      return {};
    }
    const name=field(b.name ?? co.name);
    if(!name)fail('请填写单位或个人名称');
    if(name!==co.name && companies.some(x=>x!==co && text(x.name)===name))fail('已有同名档案，请选择已有档案',409);
    const kind=b.kind ?? (b.type==='个人' || personal(co)?'personal':'company');
    if(!['personal','company'].includes(kind))fail('请选择单位或个人');
    if(kind==='personal' && (teams.length || members.length>1))fail('已有组别或多位客户，不能改为个人',409);
    if(b.phones!==undefined){
      const list=phones(b.phones);
      if(companies.some(x=>x!==co && x.phones?.some(p=>list.includes(text(p).replace(/\D/g,'')))))fail('联系电话已被其他档案使用',409);
      co.phones=list;
    }
    for(const key of ['short','contact','addr','code','mail','bill','tax','type'])if(b[key]!==undefined)co[key]=field(b[key]);
    co.type=kind==='personal'?'个人':co.type==='个人'?'':co.type || '';
    co.bill ||= name;co.tax ||= co.code || '';
    if(id && co.name!==name){
      for(const c of members)c.company=name;
      for(const g of teams)g.company=name;
      if(members.length)revise();
    }
    Object.assign(co,{name,kind,updatedAt:now});
    if(!id)companies.push(co);
    return {company:co};
  }
  if(section==='groups'){
    const g=id?find(groups,id):{id:randomUUID(),at:now};
    if(!g)fail('组别不存在',404);
    const members=customers.filter(c=>groupOf(c)===g.id);
    if(method==='DELETE'){
      if(members.length)fail('组内还有客户，请先调整客户组别',409);
      groups.splice(groups.indexOf(g),1);
      return {};
    }
    const co=find(companies,field(b.companyId ?? g.companyId)),name=field(b.name ?? g.name,40);
    if(!name || !co || personal(co))fail('请填写组名并选择所属单位，个人不设组别');
    if(id && g.companyId!==co.id)fail('不能跨单位移动组别',409);
    if(groups.some(x=>x!==g && x.companyId===co.id && x.name===name))fail('该单位已有同名组别',409);
    if(members.length && g.name!==name)revise();
    Object.assign(g,{name,companyId:co.id,company:co.name,lead:field(b.lead ?? g.lead),note:field(b.note ?? g.note,1000),updatedAt:now});
    if(!id)groups.push(g);
    for(const c of members)Object.assign(c,{groupId:g.id,groupName:g.name,groupLead:g.lead});
    return {group:g};
  }

  const review=section==='ct/customer-review';
  if(method==='POST')id=field(b.id);
  if(review && !id)fail('请选择待审客户');
  const c=id?find(customers,id):{id:randomUUID(),code:codeFor(store),at:now,pending:false};
  if(!c)fail('客户不存在',404);
  if(method==='DELETE'){
    if(c.pending || referenced(store,id))fail('临时客户或已有业务记录的客户不能删除',409);
    customers.splice(customers.indexOf(c),1);
    return {};
  }
  if(review!==!!c.pending)fail(review?'客户已审核，请刷新档案':'临时客户请先审核',409);
  const name=field(b.name ?? c.name),old=companyOf(c);
  if(!name)fail('请填写客户姓名');
  const company=field(b.company ?? old?.name ?? c.company),companyId=field(b.companyId);
  let co=!companyId && old && text(old.name)===company?old:companyOf({companyId,company});
  if(companyId && (!co || (b.company!==undefined && text(co.name)!==company)))fail('单位已变化，请刷新档案',409);
  if(co===null)fail('存在同名档案，请选择具体单位或个人',409);
  if(!co && company){
    const kind=b.kind==='personal'?'personal':'company';
    co={id:randomUUID(),name:company,kind,type:kind==='personal'?'个人':'',createdAt:now};
    companies.push(co);
  }
  if(!co && (review || !id || old))fail('请选择单位或个人');
  if(co && b.kind!==undefined && b.kind!==(personal(co)?'personal':'company'))fail('档案类型不一致，请核对单位或个人',409);
  if(co && personal(co) && customers.some(x=>x!==c && companyOf(x)===co))fail('该个人档案已有客户，请直接编辑原档案',409);
  if(id && !review && old && co!==old && referenced(store,id))fail('已有业务记录，不能直接更换归属单位，请核对原始凭据',409);
  const groupId=field(b.groupId ?? groupOf(c)),g=groupId && find(groups,groupId);
  if(groupId && (!g || !co || personal(co) || g.companyId!==co.id))fail('组别与所属单位不匹配，请重新选择');
  if(id && (review || c.name!==name || co!==old || groupId!==groupOf(c)))revise();
  if(!id || co!==old)c.companyId=co?.id || '';
  Object.assign(c,{name,company:co?.name || '',groupId,groupName:g?.name || '',groupLead:g?.lead || '',updatedAt:now});
  if(b.phones!==undefined)c.phones=phones(b.phones);
  if(b.note!==undefined)c.note=field(b.note,1000);
  if(b.taxNo!==undefined)c.taxNo=field(b.taxNo);
  if(review)Object.assign(c,{pending:false,approvedAt:now,approvedBy:viewer.name || '内勤'});
  if(!id)customers.push(c);
  return {customer:c};
}

// A temporary contact is scoped to the creating seller until staff reviews the same ID.
function temporaryCustomer(store,body,viewer){
  if(body.pending!==true || body.id || !viewer.id || !Array.isArray(viewer.customerIds))fail('仅可新建待审核的客户',403);
  const name=field(body.name,80),company=field(body.company),numbers=phones(body.phones || []);
  if(!name || !company)fail('请填写客户和单位');
  const existing=store.customers.find(c=>c.pending && c.createdById===viewer.id && c.name===name && c.company===company &&
    JSON.stringify(c.phones)===JSON.stringify(numbers));
  if(existing)return {customer:existing};
  const customer={id:randomUUID(),name,company,phones:numbers,code:codeFor(store),pending:true,
    createdById:viewer.id,createdBy:viewer.name,at:new Date().toISOString()};
  store.customers.push(customer);
  return {customer};
}

export async function handleDirectory(req,res,rel,viewer,{readStore,writeStore,readBody,json}){
  const route=/^\/api\/(companies|groups|ct\/customer|ct\/customer-review)(?:\/([^/]+))?$/.exec(rel);
  const temp=viewer?.role==='sales' && rel==='/api/ct/customer' && req.method==='POST';
  if((viewer?.role!=='staff' && !temp) || !route)return false;
  const [,section,rawId]=route,method=req.method;
  if(section==='ct/customer-review' && rawId)return false;
  const read=method==='GET' && !rawId && !section.startsWith('ct/');
  const write=rawId ? method==='DELETE' || (method==='PUT' && !section.startsWith('ct/')) : method==='POST';
  try{
    if(!read && !write)fail('不支持该档案操作',405);
    if(read){
      const store=readStore();
      const {companies,groups,companyOf,customers}=directory({companies:structuredClone(store.companies),groups:structuredClone(store.groups),customers:store.customers});
      const owners=new Map(customers.map(c=>[c.id,companyOf(c)?.id]));
      const counts=new Map();
      for(const o of store.orders || []){
        const id=owners.get(o.customerId) || o.companyId;
        counts.set(id,(counts.get(id) || 0)+1);
      }
      const data=section==='groups'?{groups}:{companies:companies.map(co=>({...co,kind:personal(co)?'personal':'company',orderCount:counts.get(co.id) || 0}))};
      json(res,200,{ok:true,directoryRevision:store.directoryRevision || 0,...data});
    }else{
      const body=method==='DELETE'?{}:JSON.parse(await readBody(req) || '{}');
      if(!body || typeof body!=='object' || Array.isArray(body))fail('档案内容格式无效');
      const store=structuredClone(readStore()),revision=store.directoryRevision || 0;
      const expected=req.headers?.['x-directory-revision'];
      if(expected!=null && String(expected)!==String(revision))fail('档案已更新，请刷新后重新核对',409);
      const result=temp?temporaryCustomer(store,body,viewer):change(store,section,rawId?decodeURIComponent(rawId):'',method,body,viewer);
      store.directoryRevision=revision+1;
      await writeStore(store);
      json(res,200,{ok:true,directoryRevision:store.directoryRevision,...result});
    }
  }catch(error){
    if(error instanceof SyntaxError || error instanceof URIError)json(res,400,{ok:false,error:'档案内容或编号格式无效'});
    else if(error.status)json(res,error.status,{ok:false,error:error.message});
    else throw error;
  }
  return true;
}
