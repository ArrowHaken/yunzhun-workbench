import {randomInt,randomUUID} from 'node:crypto';

const text=value=>String(value ?? '').trim();
const personal=co=>co.kind==='personal' || co.type==='个人';
const needsReview=c=>c.pending && !c.deletedAt && !c.disabled;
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
function taxNumber(value){
  const number=typeof value==='string'?value.trim().normalize('NFKC').toUpperCase():'';
  return /^[0-9A-Z]{15,20}$/.test(number)?number:'';
}

export function directoryCustomer({taxNo,tax,taxNoOptions,taxCleared,legacyTaxNos,...customer}){
  return customer;
}
function codeFor(store){
  const alphabet='23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const used=new Set(['customers','orders','intakes'].flatMap(k=>(store[k] || []).map(r=>r.code)));
  let code;
  do { code=Array.from({length:8},()=>alphabet[randomInt(alphabet.length)]).join(''); } while(used.has(code));
  return code;
}

// 老样例只有客户上的单位名、组名。只在副本中补视图，GET 不落库，也不按人名合并客户。
function companyRecords(store){
  const companies=store.companies ??= [],customers=store.customers ??= [];
  const byId=new Map(),byName=new Map();
  function index(co){
    const name=text(co.name);
    byId.set(co.id,co);
    byName.set(name,byName.has(name)?null:co);
  }
  companies.forEach(index);
  const companyOf=c=>c.companyId?byId.get(c.companyId):c.pending?undefined:byName.get(text(c.company));
  // 编号优先。全称有歧义时，让没有编号的旧客户留在“未归单位”。
  const identified=new Set(customers.filter(c=>c.companyId && !c.pending).map(c=>text(c.company)));
  for(const c of customers){
    // 销售填的是待核的单位名称，不能因读取或保存别的档案就建成正式单位。
    if(c.pending)continue;
    const name=text(c.company);
    if(!name || (c.companyId?byId.has(c.companyId):identified.has(name) || byName.has(name)))continue;
    const co={id:c.companyId || (byId.has(c.id)?'demo-company-'+c.id:c.id),name,kind:'company'};
    companies.push(co);index(co);
  }
  return {companies,customers,companyOf};
}

function duplicateIds(rows){
  const seen=new Set(),duplicates=new Set();
  for(const {id} of rows){if(seen.has(id))duplicates.add(id);seen.add(id);}
  return duplicates;
}

// 旧档里的空 tax 可能只是默认值；明确清空后不能再从联系人恢复。信用代码、专属码和票面都不是税号来源。
function resolveTaxes({companies,customers,companyOf}){
  const active=row=>row.id && !row.pending && !row.disabled && !row.deletedAt && !row.archivedAt &&
    !row.voided && !row.voidedAt && !row.cancelled && !row.cancelledAt && !personal(row);
  const repeatedUnits=duplicateIds(companies),repeatedCustomers=duplicateIds(customers);
  const byCompany=new Map(),byCustomer=new Map(),legacy=new Map(),owners=new Map();
  for(const co of companies){
    if(!active(co) || repeatedUnits.has(co.id))continue;
    const tax=taxNumber(co.tax);
    if(tax)byCompany.set(co.id,tax);
    else if(!co.taxCleared){
      const saved=Array.isArray(co.legacyTaxNos)?co.legacyTaxNos:[];
      legacy.set(co.id,new Set(saved.map(taxNumber).filter(Boolean)));
    }
  }
  for(const c of customers){
    if(!active(c) || repeatedCustomers.has(c.id))continue;
    const co=companyOf(c);
    if(!co || (text(c.company) && text(c.company)!==text(co.name)))continue;
    owners.set(c.id,co.id);
    const number=taxNumber(c.taxNo);
    if(number)legacy.get(co.id)?.add(number);
  }
  for(const [id,numbers] of legacy){
    if(!numbers.size)legacy.delete(id);
    else if(numbers.size===1)byCompany.set(id,[...numbers][0]);
  }
  for(const [id,owner] of owners)if(byCompany.has(owner))byCustomer.set(id,byCompany.get(owner));
  return {byCompany,byCustomer,legacy};
}

// 两个索引只含确定值，legacy 留给内勤核对、查重。只复制单位数组以容纳按旧档推导的单位。
export function companyTaxIndex(store){
  const records=companyRecords({companies:store.companies?.slice(),customers:store.customers});
  return resolveTaxes(records);
}

function companyView({tax,taxNo,taxNoOptions,taxCleared,legacyTaxNos,...co},number){
  if(!personal(co))return {...co,kind:'company',tax:number || ''};
  const {bill,code,...person}=co;
  return {...person,kind:'personal'};
}

// 删除或迁出旧联系人时，原单位仍可核对历史候选，不能把其中一项直接当成已确认税号。
function retainLegacyTax(records,c){
  const number=taxNumber(c.taxNo),co=records.companyOf(c);
  if(!number || !co)return;
  const candidates=resolveTaxes(records).legacy.get(co.id);
  if(candidates?.has(number))co.legacyTaxNos=[...candidates];
}

function directory(store){
  const {companies,customers,companyOf}=companyRecords(store),groups=store.groups ??= [];
  const groupOf=c=>c.groupId || (text(c.groupName)?'demo-group-'+c.id:'');
  for(const c of customers){
    if(c.pending)continue;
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
    'advances','advanceDeductions','openingBalances','collectionTransfers','collectionInvoices','commissionReviews','financeJournal'];
  return keys.some(k=>store[k]?.some(r=>[r.customerId,r.sign?.snapshot?.customerId,r.command?.customerId].includes(id))) ||
    Object.values(store.billingAssignments || {}).some(a=>a.customerId===id || a.originalCustomerId===id ||
      a.history?.some(h=>h.from===id || h.to===id));
}

function saveGroup(groups,co,b,now,current){
  const name=field(b.name ?? current?.name,40);
  if(!name || !co || personal(co))fail('请填写组名并选择所属单位，个人不设组别');
  if(current && current.companyId!==co.id)fail('不能跨单位移动组别',409);
  if(groups.some(x=>x!==current && x.companyId===co.id && text(x.name)===name))fail('该单位已有同名组别',409);
  const g=current || {id:randomUUID(),at:now};
  Object.assign(g,{name,companyId:co.id,company:co.name,lead:field(b.lead ?? g.lead),note:field(b.note ?? g.note,1000),updatedAt:now});
  if(!current)groups.push(g);
  return g;
}

function change(store,section,id,method,b,viewer){
  const records=directory(store);
  const {companies,groups,customers,companyOf,groupOf}=records;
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
    const wasPersonal=personal(co),kind=b.kind ?? (text(b.type)==='个人' || wasPersonal?'personal':'company');
    if(!['personal','company'].includes(kind) || (kind==='company' && text(b.type)==='个人'))fail('请选择单位或个人');
    if(kind==='personal' && (teams.length || members.length>1))fail('已有组别或多位客户，不能改为个人',409);
    const taxes=id?resolveTaxes(records):null,previous=taxes?.byCompany.get(id) || '';
    let tax=previous;
    if(b.tax!==undefined){
      tax=taxNumber(b.tax);
      if(typeof b.tax!=='string' || (text(b.tax) && !tax))fail('单位税号应为 15 至 20 位字母或数字');
      if(kind==='personal' && tax)fail('个人档案不能填写税号');
    }
    if(kind==='personal'){
      tax='';delete co.tax;delete co.taxCleared;delete co.legacyTaxNos;
    }else if(!id || wasPersonal || b.tax!==undefined){
      co.tax=tax;
      if(id && !tax)co.taxCleared=true;
      else delete co.taxCleared;
    }
    if(b.phones!==undefined){
      const list=phones(b.phones);
      if(companies.some(x=>x!==co && x.phones?.some(p=>list.includes(text(p).replace(/\D/g,'')))))fail('联系电话已被其他档案使用',409);
      co.phones=list;
    }
    const defaultBill=!co.bill || co.bill===co.name;
    for(const key of ['short','contact','addr','code','mail','bill','type'])if(b[key]!==undefined)co[key]=field(b[key]);
    co.type=kind==='personal'?'个人':co.type==='个人'?'':co.type || '';
    if(kind!=='personal' && (!co.bill || (defaultBill && co.bill===co.name)))co.bill=name;
    if(id && co.name!==name){
      for(const c of members)if(kind!=='personal' || c.company)c.company=name;
      for(const g of teams)g.company=name;
    }
    const clearedOptions=b.tax!==undefined && !tax && taxes?.legacy.has(id);
    if(previous!==tax || clearedOptions || (members.length && (co.name!==name || wasPersonal!==(kind==='personal'))))revise();
    Object.assign(co,{name,kind,updatedAt:now});
    if(!id)companies.push(co);
    return {company:companyView(co,tax)};
  }
  if(section==='groups'){
    const current=id?find(groups,id):undefined;
    if(id && !current)fail('组别不存在',404);
    const members=id?customers.filter(c=>groupOf(c)===id):[];
    if(method==='DELETE'){
      if(members.length)fail('组内还有客户，请先调整客户组别',409);
      groups.splice(groups.indexOf(current),1);
      return {};
    }
    const co=find(companies,field(b.companyId ?? current?.companyId)),previousName=current?.name;
    const g=saveGroup(groups,co,b,now,current);
    if(members.length && previousName!==g.name)revise();
    for(const c of members)Object.assign(c,{groupId:g.id,groupName:g.name,groupLead:g.lead});
    return {group:g};
  }

  const review=section==='ct/customer-review';
  if(method==='POST')id=field(b.id);
  if(review && !id)fail('请选择待审客户');
  const c=id?find(customers,id):{id:randomUUID(),code:codeFor(store),at:now,pending:false};
  if(!c || (review && (c.disabled || c.deletedAt)))fail('客户不存在',404);
  if(method==='DELETE'){
    if(c.pending || referenced(store,id))fail('临时客户或已有业务记录的客户不能删除',409);
    retainLegacyTax(records,c);
    customers.splice(customers.indexOf(c),1);
    return {};
  }
  if(review!==!!c.pending)fail(review?'客户已审核，请刷新档案':'临时客户请先审核',409);
  const name=field(b.name ?? c.name),old=companyOf(c);
  if(!name)fail('请填写客户姓名');
  const companyId=field(b.companyId);
  const company=b.kind==='personal' && !companyId?name:field(b.company ?? old?.name ?? c.company);
  let co=!companyId && old && text(old.name)===company?old:companyOf({companyId,company});
  if(companyId && (!co || (b.company!==undefined && text(co.name)!==company)))fail('单位已变化，请刷新档案',409);
  if(co===null)fail('存在同名档案，请选择具体单位或个人',409);
  if(!co && company){
    const kind=b.kind==='personal'?'personal':'company';
    co={id:randomUUID(),name:company,kind,type:kind==='personal'?'个人':'',createdAt:now};
    companies.push(co);
  }
  if(!co || !text(co.name))fail('请选择单位或个人');
  const individual=personal(co);
  if(b.kind!==undefined && b.kind!==(individual?'personal':'company'))fail('档案类型不一致，请核对单位或个人',409);
  if(individual && customers.some(x=>x!==c && companyOf(x)===co))fail('该个人档案已有客户，请直接编辑原档案',409);
  if(id && !review && old && co!==old && referenced(store,id))fail('已有业务记录，不能直接更换归属单位，请核对原始凭据',409);
  const creatingGroup=b.newGroupName!==undefined,selected=field(b.groupId ?? (creatingGroup?'':groupOf(c)));
  if(creatingGroup && selected)fail('请选择已有组别或新增组别，不能同时提交');
  // 补档只接收组名；归属取自本次核对的单位，和客户一起写入同一个副本。
  const g=creatingGroup?saveGroup(groups,co,{name:b.newGroupName},now):selected && find(groups,selected);
  if(selected && (!g || individual || g.companyId!==co.id))fail('组别与所属单位不匹配，请重新选择');
  const groupId=g?.id || '';
  // 忽略旧表单提交的税号。同单位的历史原值只读，不能随转正或换单位带出。
  if(review || co!==old || individual){
    if(id && !review && old && co!==old)retainLegacyTax(records,c);
    delete c.taxNo;delete c.tax;delete c.taxNoOptions;
  }
  if(id && (review || c.name!==name || co!==old || groupId!==groupOf(c)))revise();
  if(!id || review || co!==old)c.companyId=co.id;
  // 个人通过个人档案编号归属，不把姓名写成企业名称，也不带入上一个单位的税号。
  const companyName=individual?(co===old && !review?c.company || '':''):co.name;
  Object.assign(c,{name,company:companyName,groupId,groupName:g?.name || '',groupLead:g?.lead || '',updatedAt:now});
  if(b.phones!==undefined)c.phones=phones(b.phones);
  if(b.note!==undefined)c.note=field(b.note,1000);
  if(review)Object.assign(c,{pending:false,approvedAt:now,approvedBy:viewer.name || '内勤'});
  if(!id)customers.push(c);
  return {customer:c};
}

// A temporary contact is scoped to the creating seller until staff reviews the same ID.
function temporaryCustomer(store,body,viewer){
  if(body.pending!==true || body.id || !viewer.id || !Array.isArray(viewer.customerIds))fail('仅可新建待审核的客户',403);
  const name=field(body.name,80),company=field(body.company),numbers=phones(body.phones || []);
  if(!name)fail('请填写客户姓名');
  // 只有姓名时不能断定是同一个人。单位、电话任一有值时，才按本人完整资料识别重试。
  const existing=(company || numbers.length) && store.customers.find(c=>needsReview(c) && c.createdById===viewer.id && c.name===name && text(c.company)===company &&
    JSON.stringify(c.phones)===JSON.stringify(numbers));
  if(existing)return {customer:existing};
  const at=new Date().toISOString();
  const customer={id:randomUUID(),name,company,phones:numbers,code:codeFor(store),pending:true,
    createdById:viewer.id,createdBy:viewer.name,at,pendingAt:at};
  store.customers.push(customer);
  return {customer};
}

export async function handleDirectory(req,res,rel,viewer,{readStore,writeStore,readBody,json}){
  if(viewer?.role==='staff' && rel==='/api/ct/pending-customers' && req.method==='GET'){
    const store=readStore();
    const customers=(store.customers || []).filter(needsReview).map(({id,name,company,createdBy,phones})=>{
      const notice={id,name,company,createdBy};
      if(!text(company) && phones?.[0])notice.phoneTail=text(phones[0]).replace(/\D/g,'').slice(-4);
      return notice;
    });
    json(res,200,{ok:true,customers});
    return true;
  }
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
      const records=directory({companies:structuredClone(store.companies),groups:structuredClone(store.groups),customers:store.customers});
      const {companies,groups,companyOf,customers}=records;
      const owners=new Map(customers.map(c=>[c.id,companyOf(c)?.id]));
      const counts=new Map();
      for(const o of store.orders || []){
        const id=owners.get(o.customerId) || o.companyId;
        counts.set(id,(counts.get(id) || 0)+1);
      }
      const taxes=section==='companies' && resolveTaxes(records);
      const data=section==='groups'?{groups}:{supportsReviewGroup:true,companies:companies.map(co=>{
        const number=taxes.byCompany.get(co.id);
        return {...companyView(co,number),taxNoOptions:number?[number]:[...(taxes.legacy.get(co.id) || [])],orderCount:counts.get(co.id) || 0};
      })};
      json(res,200,{ok:true,directoryRevision:store.directoryRevision || 0,...data});
    }else{
      const body=method==='DELETE'?{}:JSON.parse(await readBody(req) || '{}');
      if(!body || typeof body!=='object' || Array.isArray(body))fail('档案内容格式无效');
      const expected=req.headers?.['x-directory-revision'];
      if(body.newGroupName!==undefined){
        if(section!=='ct/customer-review')fail('仅内勤补档时可同时新增组别',403);
        if(expected==null)fail('新增组别需要档案版本，请刷新后重新核对',409);
      }
      const store=structuredClone(readStore()),revision=store.directoryRevision || 0;
      if(expected!=null && String(expected)!==String(revision))fail('档案已更新，请刷新后重新核对',409);
      const result=temp?temporaryCustomer(store,body,viewer):change(store,section,rawId?decodeURIComponent(rawId):'',method,body,viewer);
      if(result.customer)result.customer=directoryCustomer(result.customer);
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
