import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {agencyTransfer,businessDate, fen, settle} from './settlement.mjs';
import {openingGroups,openingTemplate,readOpening} from './opening.mjs';
import {commissionLedger,commissionReason,reviewCommand,applyReview,myCommissions,monthSummary,monthWorkbook,commissionWorkbook,stateNames} from './commissions.mjs';

const str = x => String(x ?? '').trim();
const toMap = rows => new Map((rows || []).map(item=>[item.id,item]));
const positive = v => fen(v) > 0;
const safeKeys = ['id','at','amount','note','method','invNo','invContractNo','invoiceContractId',
  'contractId','receiptId','by','voided','readOnly','title','company_of_invoice','createdAt',
  'channel','agent','partnerId','sequence','issuer','issuerType','invoiceItem','evidence'];
const projectKeys = ['rowKey','orderId','contract','contractId','contractNo','sales','company','custName',
  'isAddTest','isExtra','separatelySigned','includedInParent','voided','cancelled','free','newFromCustomer',
  'serviceUnitPrice','execQty','qtySource','addQty','addPriceUnit','addUnitPrice','lab','species','tissue',
  'qtyQualified','qtyUnits','qtyJudged','planQty','seqMode','execCount','execCountDetail','seqQty','addData'];
const pick = (obj,keys) => Object.fromEntries(keys.filter(k=>['string','boolean','number'].includes(typeof obj[k])).map(k=>[k,obj[k]]));
const partnerFields=['name','taxNo','contact','contactInfo','terms'];
const partyName=e=>str(e.kind==='invoice' ? (e.issuerType==='partner'?e.issuer:'') : e.agent);
const partyRef=e=>JSON.stringify([e.kind,e.id,partyName(e)]);
const nameKey=name=>str(name).normalize('NFKC').replace(/\s+/g,'').toLowerCase();
const active=c=>c && !c.deletedAt && !c.voided && !c.voidedAt && !c.cancelled && !c.cancelledAt && !c.archivedAt;
const groupKey=id=>'group:'+id;

// 组是独立的结算账户，不向客户字典写入假客户，也不继承成员的预付或历史流水。
function billingGroups(store){
  const companies=toMap(store.companies),clients=toMap(store.customers),groups=store.groups || [];
  const seen=new Set(),duplicates=new Set();
  for(const g of groups){if(seen.has(g.id))duplicates.add(g.id);seen.add(g.id);}
  return groups.filter(g=>{
    const co=companies.get(g.companyId);
    return active(g) && str(g.id) && str(g.name) && str(g.companyId) && !duplicates.has(g.id) &&
      !clients.has(groupKey(g.id)) && (!co || (active(co) && co.kind!=='personal' && co.type!=='个人'));
  }).map(g=>({id:g.id,name:g.name,companyId:g.companyId,company:companies.get(g.companyId)?.name || g.company || ''}));
}

function groupAccounts(store){
  const accounts=new Map();
  for(const a of Object.values(store.billingAssignments || {})){
    if(!a.groupId)continue;
    if(a.customerId!==groupKey(a.groupId) || !a.companyId || !a.groupName ||
       store.customers?.some(c=>c.id===a.customerId) || (accounts.has(a.customerId) && accounts.get(a.customerId).companyId!==a.companyId))
      throw Error('课题组报销归属冲突，请核对原凭据');
    accounts.set(a.customerId,{id:a.customerId,billingGroupId:a.groupId,name:'课题组报销 · '+a.groupName,
      companyId:a.companyId,company:a.company,groupName:a.groupName});
  }
  return accounts;
}

function partnerDetails(data){
  if(!data || partnerFields.some(k=>data[k]!=null && typeof data[k]!=='string'))throw Error('请核对合作方资料');
  const p=Object.fromEntries(partnerFields.map(k=>[k,str(data[k])]));
  p.taxNo=p.taxNo.toUpperCase();
  if(!p.name || p.name.length>160)throw Error('请填写合作方公司全称，最多 160 字');
  if(p.taxNo && !/^[0-9A-Z]{18}$/.test(p.taxNo))throw Error('统一社会信用代码应为 18 位字母或数字');
  if(p.contact.length>60 || p.contactInfo.length>120 || p.terms.length>500)throw Error('合作方联系资料或结算约定过长');
  return p;
}

function savePartner(clone,command,id,by,timestamp,projectRows){
  const {partnerId,historyName}=command,partners=clone.financePartners || [];
  const old=partners.find(p=>p.id===partnerId);
  if(partnerId && !old)throw Error('合作方档案不存在，请重新选择');
  const partner=command.partner || old;
  for(const p of partners){
    if(p===old)continue;
    if(nameKey(p.name)===nameKey(partner.name))throw Error('该合作方已建档，请选择已有公司');
    if(partner.taxNo && p.taxNo===partner.taxNo)throw Error('该统一社会信用代码已用于其他合作方');
  }
  const row={...old,...partner,id:old?.id || id,by,updatedAt:timestamp};
  // Only bind the specific entries reviewed now. Future namesakes are not linked by name.
  if(historyName){
    const prior=book(clone,projectRows(clone)).entries.filter(e=>!e.partnerId && partyName(e)===historyName);
    if(!prior.length || prior.length!==command.historyCount)throw Error('历史流水已变化，请重新核对合作方');
    row.historyRefs=[...(old?.historyRefs || []),...prior.map(partyRef)];
  }
  clone.financePartners=old?partners.map(p=>p===old?row:p):[...partners,row];
  return row;
}

// Pass in existing project rows for descriptive fields only. Old allocations and
// commission estimates are not a source of dates, signed amounts or cash.
export function book(store, sourceRows) {
  const orders=toMap(store.orders), contracts=toMap(store.contracts), issues=[];
  const clients=(store.customers || []).map(({id,name,company,companyId,groupName,pending})=>({id,name,company,companyId,groupName,pending}));
  clients.push(...groupAccounts(store).values());
  const byClient=toMap(clients);
  const orgIds=new Map();
  const rows=[];
  for (const source of sourceRows) {
    const order=orders.get(source.orderId);
    if (!order || order.voided || order.cancelled || order.deletedAt) continue;
    const extra=source.isAddTest || source.isExtra;
    if(!extra && order.labDateReview)issues.push({ref:order.no,customerId:order.customerId,reason:commissionReason(order.labDateReview.reason)});
    const snapshot=extra ? source.signedSnapshot : order.sign?.snapshot;
    const signedAt=businessDate(extra ? snapshot?.signedAt || source.signedAt : order.sign?.signedAt);
    if(!signedAt || (extra ? source.revokedAt || snapshot?.revokedAt || !source.separatelySigned : order.sign?.revokedAt)){
      if(extra && source.separatelySigned && !signedAt)issues.push({ref:source.rowKey,customerId:order.customerId,reason:'追加服务缺独立签名日期'});
      continue;
    }
    const agreement=contracts.get(order.contractId);
    const id=snapshot?.customerId || order.customerId || agreement?.customerId;
    if((snapshot?.orderId && snapshot.orderId!==order.id) || (snapshot?.orderNo && snapshot.orderNo!==order.no) ||
       (id && [order.customerId,agreement?.customerId].some(cid=>cid && cid!==id))) {
      issues.push({ref:order.no,reason:'签认原件、订单或约价的归属不一致',customerId:id});continue;
    }
    const override=store.projects?.[order.id] || {};
    if(order.companyId && id){
      if(!orgIds.has(id))orgIds.set(id,new Set());
      orgIds.get(id).add(order.companyId);
    }
    const assignment=store.billingAssignments?.[source.rowKey || order.id];
    if(assignment && (assignment.originalCustomerId!==id || !byClient.has(assignment.customerId) || byClient.get(assignment.customerId).pending)){
      issues.push({ref:order.no,customerId:id,reason:'结算改挂的原客户或目标客户待核'});continue;
    }
    const row={...pick(source,projectKeys), signed:true, customerId:assignment?.customerId || id, date:order.at, no:order.no,
      signedAt,signNo:str(snapshot?.signNo || snapshot?.confirmationNo || (extra?source.signNo:order.sign.no)),
      originalCustomerId:id,originalCustomerName:str(snapshot?.customerName || order.customerName || order.data?.custname || byClient.get(id)?.name),
      billingGroupId:assignment?.groupId || '',billingGroupName:assignment?.groupName || '',
      billingHistory:(assignment?.history || []).map(item=>pick(item,['from','to','fromName','toName','fromGroupId','toGroupId','by','at','reason'])),
      salesId:snapshot?.salesId || order.salesId,sales:snapshot?.sales || source.sales || order.data?.salesname,
      contractId:order.contractId || source.contractId,contractNo:agreement?.no || source.contractNo,
      actualStartedAt:source.actualStartedAt || (extra ? '' : order.actualStartedAt || order.data?.actualStartedAt),
      ...(!extra && order.archive?.at ? {archiveReason:str(order.archive.reason),deliveryNote:str(order.archive.delivered)} : {}),
      signedAmount:snapshot?.total ?? source.signedAmount,
      serviceType:snapshot?.serviceType || source.serviceType || order.serviceType || order.data?.serviceType || snapshot?.items?.[0]?.serviceType,
      category:str(snapshot?.category),items:snapshot?.items,serviceKind:extra && source.isAddTest?'extra':str(order.serviceKind),
      ...(order.serviceKind==='analysis' && order.parentOrderId?{analysisParentId:order.parentOrderId}:{}),
      pureAnalysis:snapshot?.pureAnalysis ?? (order.serviceKind==='analysis'?true:source.pureAnalysis),
      mixed:snapshot?.mixed ?? source.mixed,
      discount:extra ? source.discount : override.discount ?? source.discount,
      discountReason:extra ? source.discountReason : override.discountReason ?? source.discountReason,
      discountLog:extra ? [] : (override.discountLog || source.discountLog || []).map(item=>pick(item,['at','by','from','to','reason'])),
      remark:extra ? source.remark : override.remark ?? source.remark};
    if (snapshot?.quantity != null) { row.execQty=snapshot.quantity; row.qtySource='signed'; }
    if (snapshot?.unitPrice != null) row.serviceUnitPrice=snapshot.unitPrice;
    if(Array.isArray(snapshot?.items) && snapshot.items.length){
      const single=snapshot.items.length===1?snapshot.items[0]:null;
      row.execQty=single?.quantity ?? null;row.serviceUnitPrice=single?.unitPrice ?? null;row.qtySource='signed';
    }
    if(row.qtySource!=='signed' && row.qtySource!=='lab' && !extra) row.execQty=null;
    rows.push(row);
  }
  for(const client of clients){
    const ids=orgIds.get(client.id);
    if(!ids)continue;
    if(client.companyId)ids.add(client.companyId);
    if(ids.size===1)client.companyId=[...ids][0];
    else {client.companyId='';issues.push({ref:client.id,customerId:client.id,reason:'同一客户对应多个单位，未并入单位汇总'});}
  }
  const entries=[];
  function entry(item,kind,legacy=false){
    const contract=contracts.get(item.contractId);
    if(item.voided || item.voidedAt || item.deletedAt) return;
    if(item.customerId && contract?.customerId && item.customerId!==contract.customerId) {
      issues.push({ref:item.id,reason:'流水与约价的客户归属不一致',customerId:item.customerId});return;
    }
    entries.push({...pick(item,safeKeys),kind,legacy,
      customerId:item.customerId || contract?.customerId || '',contractNo:contract?.no || '',
      readOnly:!!item.readOnly || legacy || kind==='advance'});
  }
  for (const i of store.invoiceDocs || []) entry(i,'invoice');
  for (const p of store.payments || []) entry(p,p.isPrepayment || p.kind==='advance' ? 'advance':'payment');
  for (const p of store.advances || []) entry(p,'advance');
  for (const i of store.invoices || []) {
    if(i.voided || i.voidedAt || i.deletedAt) continue;
    const matches=(store.contracts || []).filter(c=>c.no && c.no===i.projContractNo);
    if (!i.customerId && !i.contractId && matches.length!==1) {
      if (i.invAmount || i.payAmount) issues.push({ref:i.id,reason:'历史流水缺唯一客户归属'});
      continue;
    }
    for (const [kind,amount,at] of [['invoice',i.invAmount,i.invDate],['payment',i.payAmount,i.payDate]]) {
      if (!amount) continue;
      entry({id:i.id && 'legacy-'+i.id,customerId:i.customerId,contractId:i.contractId || matches[0]?.id,
        amount,at,invNo:i.invNo,note:i.remark,receiptId:kind==='payment'?i.receiptId:i.invoiceReceiptId},kind,true);
    }
  }
  const ledger=commissionLedger(store,clients);
  const result=settle({rows,entries,customers:clients,deductions:store.advanceDeductions || [],issues,reviewPart:ledger.reviewPart,
    openings:store.openingBalances || [],transfers:store.collectionTransfers || []});
  const links=new Map((store.financePartners || []).flatMap(p=>(p.historyRefs || []).map(ref=>[ref,p.id])));
  if(links.size)for(const e of result.entries){
    const partnerId=links.get(partyRef(e));
    if(!e.partnerId && partnerId)e.partnerId=partnerId;
  }
  return {...result,commissions:ledger.finish(result),customers:clients.filter(c=>!c.pending),billingGroups:billingGroups(store),revision:store.financeRevision || 0};
}

export function customerBalance(result,viewer){
  if(!viewer?.id || viewer.role!=='customer' || viewer.scope!=='customer' || !viewer.customerId || viewer.canReadBalance!==true)return {};
  const client=result.clients.find(c=>c.customerId===viewer.customerId);
  if(!client || result.review.some(r=>r.customerId===viewer.customerId && /预付|归属不一致/.test(r.reason)))return {};
  return {advanceBalance:client.advanceBalance};
}

export function financeAlerts(result,today,{invoiceDays=30,payDays=30}={}){
  const alerts=[];
  for(const p of result.rows){
    if(p.opening || !p.signedAt || p.signedAmount==null)continue;
    function add(code,since,limit,title,amount){
      const days=(Date.parse(today)-Date.parse(since))/86400000;
      if(amount>0 && days>limit)alerts.push({kind:'finance',level:'high',orderId:p.orderId,orderNo:p.no,
        customerId:p.customerId,companyName:p.company,target:p.custName,code,since,days,title,amount:amount/100,
        detail:[p.custName,p.serviceType,p.signNo || p.no,title].join(' · ')});
    }
    add('not_invoiced',p.signedAt,invoiceDays,'签认后仍有未开票金额',fen(p.uninvoiced));
    // Settle the earliest invoiced portions first; never chase a reserved advance.
    let covered=fen(p.paid)+fen(p.reserved),due=0,oldest;
    for(const a of p.allocations.filter(a=>a.kind==='invoice')){
      const amount=fen(a.amount),used=Math.min(covered,amount);covered-=used;
      if(amount>used && (Date.parse(today)-Date.parse(a.at))/86400000>payDays){
        oldest ||= a.at;due+=amount-used;
      }
    }
    if(due)add('part_paid',oldest,payDays,'已开票，仍需客户支付',due);
  }
  return alerts;
}

// 合同可不挂约价。已开金额只取实际票据，不采信表单或合同缓存的累计数。
function invoiceOptions(store){
  const used=new Map(),contracts=store.invoiceContracts || [],ids=new Set(),duplicates=new Set();
  for(const d of store.invoiceDocs || []){
    if(!d.invoiceContractId || d.voided || d.voidedAt || d.deletedAt)continue;
    try {used.set(d.invoiceContractId,(used.get(d.invoiceContractId) ?? 0)+fen(d.amount));}
    catch {used.set(d.invoiceContractId,NaN);}
  }
  for(const c of contracts){if(ids.has(c.id))duplicates.add(c.id);ids.add(c.id);}
  return contracts.flatMap(c=>{
    if(!active(c) || !c.id || duplicates.has(c.id) || !c.customerId || !str(c.title))return [];
    const issued=used.get(c.id) ?? 0;
    let total;
    try {total=fen(c.total || 0);} catch {return [];}
    if(!Number.isSafeInteger(issued))return [];
    return [{...pick(c,['id','customerId','no','title','issuerType','issuer','partnerId']),
      invoiced:issued/100,total:total/100,remaining:total?Math.max(0,total-issued)/100:null}];
  });
}

function registerInvoice(store,command,base,viewer,issuer,createInvoiceContract){
  const {customerId,contractId,invoiceContractId,autoInvoiceContract,invNo,amount,issuerType,title,invoiceItem,evidence}=command;
  if(!!invoiceContractId===!!autoInvoiceContract)throw Error('请选择已有开票合同或当场新建合同');
  if(contractId && !store.contracts?.some(c=>c.id===contractId && c.customerId===customerId && active(c)))
    throw Error('约价档案与客户不匹配');
  const contracts=store.invoiceContracts || [];
  let ic;
  if(autoInvoiceContract){
    if(contractId){
      if(typeof createInvoiceContract!=='function')throw Error('请先选择已关联的开票合同');
      ic=createInvoiceContract(structuredClone(store),viewer,structuredClone(command));
    }else{
      const no=command.invoiceContractNo || 'KP-'+base.at.replaceAll('-','')+'-'+base.id.slice(0,8).toUpperCase();
      const client=groupAccounts(store).get(customerId) || store.customers.find(c=>c.id===customerId);
      ic={id:randomUUID(),no,at:base.at,customerId,contractIds:[],title,total:command.invoiceContractTotal ?? amount,
        issuer,issuerType,company:issuer,createdAt:base.createdAt,createdBy:viewer.id,by:base.by,
        ...(base.partnerId?{partnerId:base.partnerId}:{}),...(client.billingGroupId?{billingGroupId:client.billingGroupId,customer:client.name}:{})};
    }
    if(!ic?.id || contracts.some(c=>c.id===ic.id || (ic.no && nameKey(ic.no)===nameKey(c.no))))throw Error('开票合同编号无效或已重复');
    store.invoiceContracts=[...contracts,ic];
  }else ic=contracts.find(c=>c.id===invoiceContractId);
  if(!active(ic) || ic.customerId!==customerId)throw Error('开票合同不存在、已失效或与客户不匹配');
  if(contractId && (!Array.isArray(ic.contractIds) || !ic.contractIds.includes(contractId)))throw Error('开票合同与当前约价不匹配');
  const option=invoiceOptions(store).find(c=>c.id===ic.id);
  if(!option)throw Error('开票合同资料或历史金额待核');
  if(!contractId && str(ic.title)!==title)throw Error('发票抬头与开票合同不一致');
  if(!contractId && ((ic.issuerType && ic.issuerType!==issuerType) ||
     (ic.partnerId?ic.partnerId!==base.partnerId:ic.issuer && nameKey(ic.issuer)!==nameKey(issuer))))throw Error('开票主体与合同不一致');
  if(option.remaining!=null && fen(amount)>fen(option.remaining))throw Error('开票金额超出合同可开余额');
  const doc={...base,...(contractId?{contractId}:{issuerType,issuer,invoiceItem,evidence}),
    invoiceContractId:ic.id,invContractNo:ic.no || '',invNo,title:ic.title,taxNo:ic.taxNo || '',company:ic.company || '',
    invoiceContractSnapshot:structuredClone(ic),readOnly:true};
  store.invoiceDocs=[...(store.invoiceDocs || []),doc];
}

// Invoke inside the application's write queue, AFTER authentication. Always
// re-read the store under that lock. The caller persists only on success.
export function record(store, projectRows, action, body, viewer, now=new Date(), createInvoiceContract) {
  if (!viewer?.id || !viewer.canWriteFinance) throw new Error('无财务写入权限');
  if(action==='deduction')throw Error('预付抵扣须在提成结算中统一审核');
  if (!['invoice','payment','advance','review','adjustment','reassign','transfer','opening','partner'].includes(action)) throw new Error('未知操作');
  if(action==='reassign' && viewer.canReassignFinance!==true)throw Error('无改挂权限');
  const by=str(viewer.name || viewer.id), at=businessDate(body.at), requestId=str(body.requestId);
  const timestamp=now.toISOString();
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)) throw new Error('缺少有效请求编号');
  const command=action==='review'?reviewCommand(body):action==='opening'?{action,at,rows:body.rows}:action==='partner'?{action}:{action,customerId:str(body.customerId),projectId:str(body.projectId),
    at,amount:action==='reassign'?0:fen(body.amount)/100,note:str(body.note),method:str(body.method),reason:str(body.reason)};
  const thirdParty=(['payment','advance'].includes(action) && body.channel==='agency') ||
    (action==='invoice' && !body.contractId && body.issuerType==='partner');
  if(action==='partner' || body.partner!=null || body.partnerId || body.historyName){
    if(action!=='partner' && !thirdParty)throw Error('该业务不能关联合作方');
    if(body.partnerId){
      if(typeof body.partnerId!=='string' || !str(body.partnerId))throw Error('请核对合作方编号');
      command.partnerId=str(body.partnerId);
    }
    if(body.partner!=null || (action==='partner' && !(command.partnerId && body.historyName))){
      if(action!=='partner' && command.partnerId)throw Error('请选择已有合作方或新建档案');
      command.partner=partnerDetails(body.partner);
    }
    if(body.historyName){
      if(!(command.partner || command.partnerId) || !str(body.historyName) || !Number.isSafeInteger(body.historyCount) || body.historyCount<1)throw Error('请核对历史合作方');
      Object.assign(command,{historyName:str(body.historyName),historyCount:body.historyCount});
    }
  }
  const linked=!!(command.partnerId || command.partner);
  if(action==='reassign'){
    command.targetId=str(body.targetId);
    if(body.targetGroupId){
      if(command.targetId || typeof body.targetGroupId!=='string' || !str(body.targetGroupId))throw Error('请只选择一个报销归属');
      command.targetGroupId=str(body.targetGroupId);
    }
  }
  if(body.transferAt!=null || body.transferAmount!=null){
    if(!['payment','advance'].includes(action) || body.channel!=='agency')throw Error('只有第三方代收可同时登记转回');
    const transferAt=businessDate(body.transferAt),transferAmount=fen(body.transferAmount)/100;
    if(!transferAt || transferAt!==body.transferAt || !at || transferAt<at || transferAt>businessDate(timestamp))
      throw Error('云准到账日须在客户付款日至今天之间');
    if(!positive(transferAmount) || fen(transferAmount)>fen(command.amount))throw Error('实际到账金额须大于零且不超过代收金额');
    Object.assign(command,{transferAt,transferAmount});
  }
  // 旧请求不带模式，仍可重放原分次转回；新请求不采信客户端计算的费用。
  if(body.transferMode!==undefined){
    const mode=body.transferMode;
    if(!['settle','partial','feeOnly'].includes(mode) || (action!=='transfer' && (!command.transferAt || mode==='feeOnly')))
      throw Error('请核对代收转回方式');
    if(body.fee!=null || body.transferFee!=null || command.reason)throw Error('税费/损耗由系统按到账差额计算');
    command.transferMode=mode;
  }
  if(action==='payment' || action==='advance'){
    if(body.channel && !['agency','direct'].includes(body.channel))throw Error('请核对收款渠道');
    if(body.channel==='agency'){
      Object.assign(command,{channel:'agency',agent:str(body.agent),evidence:str(body.evidence)});
      if((!linked && !command.agent) || command.agent.length>160 || !command.evidence)throw Error('请填写代收公司及授权或收款凭据');
    }
  }
  if(action==='transfer'){
    command.paymentId=str(body.paymentId);
    if(!command.transferMode)command.fee=fen(body.fee??0)/100;
    if(command.fee && !command.reason)throw Error('请填写确认费用的原因或凭据');
  }
  if(action==='invoice' && [body.invoiceContractId,body.contractId,body.invoiceContractNo].some(v=>v!=null && typeof v!=='string'))
    throw Error('请核对合同编号');
  if(action==='invoice' && !body.contractId){
    const {issuerType}=body;
    Object.assign(command,{invNo:str(body.invNo),issuerType,issuer:str(body.issuer),title:str(body.title),
      invoiceItem:str(body.invoiceItem),evidence:str(body.evidence)});
    if(!['self','partner'].includes(issuerType) ||
       (!linked && !command.issuer) || !command.title || !command.invoiceItem || !command.invNo || command.invNo.length>120)
      throw Error('请核对开票主体、抬头、票面项目和发票号码');
    if(body.invoiceContractId)command.invoiceContractId=str(body.invoiceContractId);
    if(body.autoInvoiceContract===true){
      command.autoInvoiceContract=true;
      if(str(body.invoiceContractNo))command.invoiceContractNo=str(body.invoiceContractNo);
      if(str(body.invoiceContractTotal))command.invoiceContractTotal=fen(body.invoiceContractTotal)/100;
      if(command.invoiceContractNo?.length>120 || command.invoiceContractTotal===0)throw Error('请核对开票合同号和合同金额');
    }else if(str(body.invoiceContractNo) || str(body.invoiceContractTotal))throw Error('请选择新建开票合同');
  }else if(action==='invoice'){
    Object.assign(command,{contractId:str(body.contractId),invoiceContractId:str(body.invoiceContractId),
      invNo:str(body.invNo),autoInvoiceContract:body.autoInvoiceContract===true});
    if(!command.contractId || command.invNo.length>120 || !!command.invoiceContractId===command.autoInvoiceContract)
      throw Error('请核对合同、开票合同及发票号');
  }
  if ([command.note,command.method,command.reason,command.evidence,command.issuer,command.title,command.invoiceItem].some(s=>s?.length>1000)) throw new Error('说明过长');
  const prior=(store.financeJournal || []).find(i=>i.requestId===requestId);
  if (prior) {
    // The pre-review version included an empty paymentId even on ordinary receipts and invoices.
    const previous={...prior.command};
    if (action!=='review' && previous.paymentId==='') delete previous.paymentId;
    if (prior.userId!==viewer.id || !isDeepStrictEqual(previous,command)) throw new Error('请求编号已被使用');
    return {id:prior.id,replayed:true};
  }
  if (body.revision!==(store.financeRevision || 0)) throw new Error('账目已更新，请刷新后复核');
  const {customerId,amount,projectId,note,reason,method}=command;
  const id=(action==='partner' && command.partnerId) || randomUUID(), base={id,customerId,by,createdAt:timestamp,at,amount,note};
  const clone={...store};
  let refs,partner,reviewLines;
  if(action==='partner'){
    savePartner(clone,command,id,by,timestamp,projectRows);
  }else if(action==='review'){
    ({refs,reviewLines}=applyReview(clone,book(store,projectRows(store)).commissions,command,{by,userId:viewer.id,reviewedAt:timestamp}));
  }else if(action==='opening'){
    const groups=openingGroups(command.rows,at,businessDate(timestamp),book(store,projectRows(store)));
    clone.openingBalances=[...(store.openingBalances || []),...groups.map(g=>({...g,by,id:randomUUID(),batchId:id,createdAt:timestamp}))];
    refs=groups.map(g=>g.customerId);
  }else{
    if (!store.customers.some(c=>c.id===customerId && !c.pending) && !groupAccounts(store).has(customerId))
      throw new Error('请选择已复核的客户档案或已有报销项目的课题组');
    if (!['adjustment','reassign'].includes(action)){
      if((!positive(amount) && !command.fee && command.transferMode!=='feeOnly') || !at || at>businessDate(timestamp)) throw new Error('请核对金额与业务日期');
      if(store.openingBalances?.some(o=>o.customerId===customerId && at<=o.at))throw Error('业务日期必须晚于客户期初日期');
    }
  }
  if(thirdParty && linked){
    partner=command.partner || command.historyName?savePartner(clone,command,randomUUID(),by,timestamp,projectRows):
      store.financePartners?.find(p=>p.id===command.partnerId);
    if(!partner)throw Error('合作方档案不存在，请重新选择');
    const supplied=action==='invoice'?command.issuer:command.agent;
    if(supplied && supplied!==partner.name)throw Error('公司名称与合作方档案不符');
    base.partnerId=partner.id;
  }
  const issuer=partner?.name || command.issuer;
  if(action==='invoice' && command.invNo && store.invoiceDocs?.some(i=>!i.voided && !i.deletedAt && !i.voidedAt &&
    i.invNo===command.invNo && (!issuer || !i.issuer || i.issuer===issuer || (partner &&
      (i.partnerId===partner.id || partner.historyRefs?.includes(partyRef({...i,kind:'invoice'})))))))throw Error('该发票号码已登记');
  if(action==='invoice')registerInvoice(clone,command,base,viewer,issuer,createInvoiceContract);
  if(action==='payment' || action==='advance'){
    const key=action==='advance'?'advances':'payments';
    clone[key]=[...(store[key] || []),{...base,method,readOnly:true,channel:command.channel || 'direct',
      agent:partner?.name || command.agent || '',evidence:command.evidence || '',sequence:(store.financeRevision || 0)+1}];
    if(command.transferAt){
      const costs=agencyTransfer(amount,command.transferAmount,{transferMode:command.transferMode});
      clone.collectionTransfers=[...(store.collectionTransfers || []),{id:randomUUID(),paymentId:id,customerId,by,createdAt:timestamp,
        at:command.transferAt,amount:command.transferAmount,...costs,note:''}];
    }
  }
  if(action==='transfer'){
    const {paymentId,transferMode}=command;
    const e=book(store,projectRows(store)).entries.find(e=>e.id===paymentId && e.kind!=='invoice' && e.agent && e.customerId===customerId);
    if(!e?.agencyPending || at<e.at || (transferMode && transferMode!=='partial' && e.transfers.some(t=>t.at>at)))
      throw Error('请核对代收原款、转回日期和待转回金额');
    const costs=agencyTransfer(e.agencyPending,amount,command,e.netReceived);
    clone.collectionTransfers=[...(store.collectionTransfers || []),{...base,paymentId,...costs}];
  }
  if (action==='adjustment' || action==='reassign') {
    const before=book(store,projectRows(store));
    const p=before.rows.find(p=>p.id===projectId && p.customerId===customerId);
    if (!p || p.opening) throw new Error('该客户没有此已签项目');
    if(action==='reassign'){
      const current=before.customers.find(c=>c.id===customerId);
      const original=before.customers.find(c=>c.id===p.originalCustomerId);
      const group=command.targetGroupId && before.billingGroups.find(g=>g.id===command.targetGroupId);
      const target=group ? {id:groupKey(group.id),companyId:group.companyId,name:'课题组报销 · '+group.name} :
        before.customers.find(c=>!c.billingGroupId && c.id===command.targetId);
      if(!target || !current?.companyId || original?.companyId!==current.companyId || target.companyId!==current.companyId || target.id===customerId || !reason)
        throw Error('请选择同一单位的课题组或其他已核客户，并填写改挂原因');
      const linked=['invoiceDocs','payments','advances','invoices'].some(k=>store[k]?.some(e=>active(e) &&
        (e.orderId===p.orderId || e.projectId===p.id || e.rowKey===p.id)));
      if(!p.originalCustomerId || p.signedAmount==null || !p.actualIncome || p.allocations.length || p.reserved || linked || p.isExtra || p.isAddTest)
        throw Error('仅可改挂未分配票款且有签认金额的主项目');
      if(current.billingGroupId && !before.rows.some(r=>r.customerId===customerId && r.id!==p.id) &&
         before.entries.some(e=>e.customerId===customerId))throw Error('课题组仍有票款，不能移出最后一个报销项目');
      const old=store.billingAssignments?.[p.id];
      const item={from:customerId,to:target.id,fromName:current.name,toName:target.name,
        fromGroupId:current.billingGroupId || '',toGroupId:group?.id || '',by,userId:viewer.id,at:timestamp,reason};
      clone.billingAssignments={...store.billingAssignments,[p.id]:{originalCustomerId:p.originalCustomerId,
        ...(group?{groupId:group.id,groupName:group.name,companyId:group.companyId,company:group.company || current.company}:{}),
        customerId:target.id,history:[...(old?.history || []),item]}};
    } else {
      if (p.isAddTest || p.isExtra || amount>p.contract || fen(p.contract)-fen(amount)<fen(p.advanceUsed)) throw new Error('减款与签认金额或已抵扣金额冲突');
      const changed=fen(amount)!==fen(p.discount);
      if (changed && !reason) throw new Error('请填写本次减款变更原因');
      const log=[...(store.projects?.[p.orderId]?.discountLog || p.discountLog || [])];
      if (changed) log.push({at:timestamp,by,userId:viewer.id,from:p.discount,to:amount,reason});
      clone.projects={...store.projects,[p.orderId]:{...store.projects?.[p.orderId],remark:note,
        discount:amount,discountReason:changed?reason:p.discountReason,discountLog:log}};
    }
  }
  clone.financeJournal=[...(store.financeJournal || []),{id,requestId,userId:viewer.id,by,at:timestamp,command,refs,...(reviewLines?{reviewLines}:{})}];
  const result=book(clone,projectRows(clone));
  if(action==='invoice' && !result.entries.some(e=>e.id===id && e.kind==='invoice'))throw Error('开票记录未能入账');
  if(action==='reassign'){
    const moved=result.rows.find(p=>p.id===projectId && p.customerId===clone.billingAssignments[projectId].customerId);
    if(!moved || moved.allocations.length || moved.reserved)throw Error('改挂会影响历史票款分配，请先人工核对');
  }
  if(result.commissions.changes.length)throw Error('操作影响已确认提成或已锁月份，请先核对历史分配');
  clone.financeRevision=(store.financeRevision || 0)+1;
  Object.assign(store,clone);
  return {id,replayed:false};
}

export async function workbook(book,ExcelJS,projectsOnly=false) {
  const wb=new ExcelJS.Workbook();
  const amounts={contract:'签认金额',discount:'减款',actualIncome:'应收',invoiced:'已分配开票',uninvoiced:'未开票',
    paid:'已结算',bookUnpaid:'账面未结',reserved:'待抵扣',tailUnpaid:'还需支付',invoicedUnpaid:'已开未回',advanceUsed:'预付抵扣',commission:'已核提成',pending:'提成待核笔数'};
  function sheet(name,fields,items) {
    const ws=wb.addWorksheet(name,{views:[{state:'frozen',xSplit:1,ySplit:1}]});
    ws.columns=Object.entries(fields).map(([key,header])=>({key,header,width:Math.max(16,Math.min(44,...items.slice(0,100).map(i=>str(i[key]).length+4)))}));
    for (const item of items) ws.addRow(Object.keys(fields).map(k=>item[k] ?? null));
    ws.getRow(1).font={bold:true,color:{argb:'FF155541'}};
    ws.autoFilter={from:'A1',to:{row:1,column:ws.columns.length}};
    for (const col of ws.columns) if (col.key!=='pending' && (col.key in amounts || col.key in balances ||
      ['amount','remaining','fee','openingPaid','openingIssued','openingAdvance','serviceUnitPrice','lossRate'].includes(col.key))) col.numFmt='#,##0.00';
  }
  const cust={customerId:'客户编号',companyId:'单位编号',company:'单位',name:'客户',group:'组别'};
  const balances={received:'客户付款',netReceived:'云准实收',agencyGross:'其中代收',agencyPending:'待转回',agencyFee:'税费/损耗',issued:'开票总额',
    advanceReceived:'预付到账',converted:'超额转预付',advanceBalance:'预存余额',availableAdvance:'可用预付',unassigned:'待核普通款',preissued:'预开'};
  if(!projectsOnly){
    sheet('客户总表',{...cust,count:'订单数',...amounts,...balances,openingPaid:'期初已结算',openingIssued:'期初已开票',openingAdvance:'期初预付'},book.clients);
    sheet('服务汇总',{...cust,serviceType:'服务类型',...amounts},book.groups);
  }
  sheet('项目表',{no:'订单号',date:'日期',signedAt:'签名日期',signNo:'确认单号',openingCount:'历史订单数',sales:'销售',company:'单位',custName:'结算客户',customerId:'结算客户编号',originalCustomerId:'原客户编号',serviceType:'服务类型',execQty:'数量',serviceUnitPrice:'单价',...amounts,discountReason:'减款原因',remark:'备注',
    actualStartedAt:'收样入库日',archiveReason:'归档原因',deliveryNote:'交付说明',originalCustomerName:'原下单人',billingGroupId:'报销组编号',billingGroupName:'报销课题组',
    itemText:'签认分项（类别 / 服务 / 数量 × 单价 / 净额）'},book.rows.map(p=>({...p,
      itemText:p.serviceItems?.map(i=>[i.category,i.serviceType,(i.quantity ?? '待核')+' × '+(i.unitPrice ?? '待核'),i.actualIncome].join(' / ')).join('；')})));
  if(projectsOnly)return wb.xlsx.writeBuffer();
  const kinds={advance:'预付款',invoice:'开票',payment:'普通回款'};
  sheet('票款流水',{id:'流水号',at:'日期',kind:'类型',customerId:'客户编号',customerName:'客户',amount:'金额',remaining:'未分配或余额',converted:'超额转预付',reserved:'待抵扣',
    agent:'代收公司',netReceived:'云准实收',agencyPending:'待转回',agencyFee:'税费/损耗',lossRate:'确认损耗率（%）',invNo:'发票号',issuer:'开票方',issuerType:'主体类别',title:'抬头',invoiceItem:'票面项目',evidence:'凭据',note:'备注',by:'经手人',partnerId:'合作方编号',invoiceContractId:'开票合同编号',invContractNo:'开票合同号'},
    book.entries.map(e=>({...e,kind:e.opening?(e.kind==='invoice'?'期初预开':'期初余额'):kinds[e.kind],issuerType:({partner:'合作方',self:'云准'})[e.issuerType],lossRate:e.agent?Number((100*e.agencyFee/e.amount).toFixed(2)):null})));
  sheet('分配与提成',{no:'订单号',serviceType:'服务',customerId:'客户编号',salesId:'销售编号',sales:'销售',kind:'类型',entryId:'原流水',deductionId:'抵扣编号',actualStartedAt:'收样入库日',receivedAt:'原流水日期',at:'分配或抵扣日期',month:'提成所属月',amount:'金额',rate:'点数（%）',commission:'已核提成',status:'审核状态',reason:'待核原因',by:'经手人',paidAt:'提成发放日',paidBy:'发放登记人'},book.allocations.map(e=>({...e,status:stateNames[e.status],kind:e.deductionId?'预付抵扣':kinds[e.kind]})));
  sheet('待核',{ref:'凭据',customerId:'客户编号',reason:'待核事项'},book.review);
  sheet('单位总表',{companyId:'单位编号',company:'单位',count:'订单数',...amounts,...balances},book.companies);
  sheet('销售汇总',{salesId:'销售编号',sales:'销售',count:'服务项',...amounts},book.sellers);
  sheet('改挂与减款历史',{no:'订单号',id:'项目编号',kind:'变更类型',at:'时间',by:'经手人',from:'原值',to:'新值',reason:'原因',fromName:'原结算对象',toName:'新结算对象',fromGroupId:'原报销组编号',toGroupId:'新报销组编号'},
    book.rows.flatMap(p=>[['改挂',p.billingHistory],['减款',p.discountLog]].flatMap(([kind,log])=>(log || []).map(i=>({...i,no:p.no,id:p.id,kind})))));
  sheet('代收转回',{paymentId:'代收原流水',agent:'代收公司',customerId:'客户编号',paidAt:'客户付款日期',at:'转回或费用日期',amount:'实收',fee:'税费/损耗',reason:'费用依据',note:'备注',by:'经手人',partnerId:'合作方编号'},
    book.entries.flatMap(e=>e.transfers.map(t=>({...t,paymentId:e.id,agent:e.agent,partnerId:e.partnerId,customerId:e.customerId,paidAt:e.at}))));
  return wb.xlsx.writeBuffer();
}

export function financeRoutes({readStore,writeStore,projectRows,readBody,json,ExcelJS,createInvoiceContract,financeRules,financeNow=()=>new Date()}) {
  return async function route(req,res,rel,viewer) {
    res.setHeader('Cache-Control','private, no-store');
    const mine=rel==='/api/settlement/mine' && req.method==='GET';
    if (!viewer?.id || (mine?viewer.role!=='sales':!viewer.canReadFinance || viewer.role!=='staff')) return json(res,403,{ok:false,error:'无财务查看权限'});
    const commissionExport=rel==='/api/settlement/commissions.xlsx';
    if(req.method==='POST' && (commissionExport || rel==='/api/settlement/projects.xlsx')){
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return json(res,415,{ok:false,error:'请提交 JSON'});
      let query;
      try{query=JSON.parse(await readBody(req,1000000));}catch{return json(res,400,{ok:false,error:'导出请求无效'});}
      if(!Array.isArray(query?.ids) || !query.ids.length || !query.ids.every(id=>typeof id==='string'))return json(res,400,{ok:false,error:'请选择要导出的记录'});
      const store=await readStore(),result=book(store,projectRows(store)),ids=new Set(query.ids);
      const rows=commissionExport?result.commissions.items.filter(r=>ids.has(r.id)):result.rows.filter(r=>ids.has(r.rowKey));
      if(query.revision!==result.revision || rows.length!==query.ids.length || ids.size!==rows.length)
        return json(res,409,{ok:false,error:(commissionExport?'提成':'项目表')+'已更新，请重新筛选'});
      const data=commissionExport?await commissionWorkbook(result.commissions,rows,ExcelJS):await workbook({rows},ExcelJS,true);
      res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition':'attachment; filename="yunzhun-'+(commissionExport?'commissions':'projects')+'.xlsx"'});
      return res.end(data);
    }
    if(req.method==='GET' && rel==='/api/settlement/opening.xlsx'){
      if(!viewer.canWriteFinance)return json(res,403,{ok:false,error:'无导入权限'});
      const data=await openingTemplate(ExcelJS,(await readStore()).customers);
      res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition':'attachment; filename="yunzhun-opening.xlsx"'});
      return res.end(data);
    }
    const report=/^\/api\/settlement\/commissions\/(\d{4}-(?:0[1-9]|1[0-2]))\.xlsx$/.exec(rel);
    if (req.method==='GET' && (mine || report || ['/api/settlement','/api/settlement/alerts','/api/settlement/commissions','/api/settlement/export.xlsx'].includes(rel))) {
      const store=await readStore();
      const today=businessDate(financeNow().toISOString());
      let result;
      try{result=book(store,projectRows(store));}
      catch(e){return json(res,409,{ok:false,error:mine?'账目待核对，请联系内勤':e.message});}
      if(mine)return json(res,200,{ok:true,today,items:myCommissions(result.commissions,viewer.id)});
      if(rel==='/api/settlement/alerts')return json(res,200,{ok:true,today,alerts:financeAlerts(result,today,financeRules)});
      if(rel==='/api/settlement/commissions'){
        const {items,locks,history,changes}=result.commissions;
        const months=Array.from(new Set(items.map(r=>r.month))).sort().reverse();
        const summaries=Object.fromEntries(months.map(m=>[m,monthSummary(items.filter(r=>r.month===m))]));
        return json(res,200,{ok:true,today,months,summaries,items,locks,history,changes,revision:result.revision,
          operator:str(viewer.name || viewer.id),canWrite:!!viewer.canWriteFinance});
      }
      if (rel.endsWith('xlsx')) {
        if(report && !result.commissions.items.some(r=>r.month===report[1]))return json(res,404,{ok:false,error:'该月暂无提成'});
        const data=report?await monthWorkbook(result.commissions,report[1],ExcelJS):await workbook(result,ExcelJS);
        const filename=report?'yunzhun-commissions-'+report[1]:'yunzhun-settlement';
        res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition':'attachment; filename="'+filename+'.xlsx"'});
        return res.end(data);
      }
      const partners=(store.financePartners || []).map(p=>pick(p,['id',...partnerFields]));
      return json(res,200,{ok:true,today,...result,partners,supportsAgencySettlement:true,
        supportsInvoiceContracts:true,invoiceContracts:invoiceOptions(store),
        canWrite:!!viewer.canWriteFinance,canAutoInvoice:typeof createInvoiceContract==='function',
        canReassign:viewer.canWriteFinance===true && viewer.canReassignFinance===true});
    }
    const action=/^\/api\/settlement\/(invoice|advance|review|deduction|payment|adjustment|reassign|transfer|opening|opening-preview|partner)$/.exec(rel);
    if (!action || req.method!=='POST') return json(res,405,{ok:false,error:'不支持该请求'});
    if (!viewer.canWriteFinance || (action[1]==='reassign' && viewer.canReassignFinance!==true)) return json(res,403,{ok:false,error:'无财务写入权限'});
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return json(res,415,{ok:false,error:'请提交 JSON'});
    let result,store;
    try {
      const body=JSON.parse(await readBody(req,action[1].startsWith('opening')?4000000:action[1]==='review'?360000:16000));
      store=await readStore();
      if(action[1]==='opening-preview'){
        const rows=await readOpening(body,ExcelJS),current=book(store,projectRows(store));
        const groups=openingGroups(rows,businessDate(body.at),businessDate(financeNow().toISOString()),current);
        return json(res,200,{ok:true,groups,rows,revision:current.revision});
      }
      result=record(store,projectRows,action[1],body,viewer,financeNow(),createInvoiceContract);
    }
    catch (e) { return json(res,409,{ok:false,error:e instanceof SyntaxError?'请求格式错误':e.message}); }
    if (!result.replayed) await writeStore(store);
    return json(res,200,{ok:true,...result});
  };
}
