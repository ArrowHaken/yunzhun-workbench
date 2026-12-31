import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {companyTaxIndex} from '../demo/directory.mjs';
import {agencyTransfer,businessDate,fen,serviceName,settle} from './settlement.mjs';
import {openingGroups,openingTemplate,readOpening} from './opening.mjs';
import {createInvoiceReader,invoiceBodyLimit,invoicePhoto} from './invoice-photo.mjs';
import {invoiceImportRoute,postImport,serveInvoiceFile} from './invoice-import.mjs';
import {commissionLedger,commissionReason,reviewCommand,applyReview,myCommissions,monthSummary,monthWorkbook,commissionWorkbook,stateNames} from './commissions.mjs';

const str = x => String(x ?? '').trim();
const toMap = rows => new Map((rows || []).map(item=>[item.id,item]));
const positive = v => fen(v) > 0;
const taxCategories=['研发和技术服务','生物化学制剂','咨询服务费','会展会议费','劳务维修费','光学仪器','其他'];
const safeKeys = ['id','at','amount','note','method','invNo','invContractNo','invoiceContractId',
  'contractId','receiptId','by','voided','readOnly','title','company_of_invoice','createdAt',
  'channel','agent','partnerId','sequence','issuer','issuerType','taxCategory','invoiceItem','evidence','issuerTaxId','titleTaxId','hasInvoiceImage','invoiceFileType','invoiceFileName','invoiceFilePages'];
const projectKeys = ['rowKey','orderId','contract','contractId','contractNo','sales','company','custName',
  'isAddTest','isExtra','separatelySigned','includedInParent','voided','cancelled','free','newFromCustomer',
  'serviceUnitPrice','execQty','qtySource','addQty','addPriceUnit','addUnitPrice','lab','species','tissue',
  'qtyQualified','qtyUnits','qtyJudged','planQty','seqMode','execCount','execCountDetail','seqQty','addData'];
const pick = (obj,keys) => Object.fromEntries(keys.filter(k=>['string','boolean','number'].includes(typeof obj[k])).map(k=>[k,obj[k]]));
const partnerFields=['name','taxNo','contact','contactInfo','terms'];
const partyName=e=>str(e.kind==='invoice' ? (e.issuerType==='partner'?e.issuer:'') : e.agent);
const partyRef=e=>JSON.stringify([e.kind,e.id,partyName(e)]);
const nameKey=name=>str(name).normalize('NFKC').replace(/\s+/g,'').toLowerCase();
const ownIssuer=name=>['云准','云准医药科技(广州)有限公司'].includes(nameKey(name));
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
  p.taxNo=p.taxNo.normalize('NFKC').toUpperCase();
  if(!p.name || p.name.length>160)throw Error('请填写合作方单位全称，最多 160 字');
  if(p.taxNo && !/^[0-9A-Z]{15,20}$/.test(p.taxNo))throw Error('合作方税号应为 15 至 20 位字母或数字');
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
    if(partner.taxNo && nameKey(p.taxNo)===nameKey(partner.taxNo))throw Error('该税号已用于其他合作方');
  }
  if(command.partner && !partner.taxNo)throw Error('请填写合作方税号');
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

// 代收结算票只认原代收流水；不进客户水位、预开余额或提成计算。
function attachCollectionInvoices(result,store){
  const receipts=toMap(result.entries.filter(e=>e.agent && e.kind!=='invoice' && !e.opening));
  let issued=0,due=0,self=0;
  for(const e of result.entries){
    if(e.kind==='invoice' && !e.opening && e.issuerType==='self')self+=fen(e.amount);
  }
  for(const d of store.collectionInvoices || []){
    if(!active(d))continue;
    const e=receipts.get(d.paymentId),at=businessDate(d.at),amount=fen(d.amount);
    if(!e || e.collectionInvoice || e.customerId!==d.customerId || !at || !amount || !d.id || !d.invNo ||
       d.issuerType!=='self' || !d.title || amount>fen(e.amount))throw Error('请核对代收结算票与原代收流水：'+str(d.invNo));
    const balance=amount-fen(e.netReceived);
    e.collectionInvoice={...pick(d,safeKeys),kind:'collection',paymentId:e.id,customerId:e.customerId,customerName:e.customerName,
      company:e.company,partnerId:e.partnerId,at,amount:amount/100,invoiceDue:Math.max(0,balance)/100,
      netReceived:e.netReceived,paidAt:e.at,agencyPending:e.agencyPending,agencyFee:e.agencyFee};
    if((!e.agencyPending && balance) || balance<0)result.review.push({ref:d.invNo,customerId:e.customerId,reason:'代收结算票金额与实际转回不一致'});
    issued+=amount;due+=Math.max(0,balance);
  }
  if(!Number.isSafeInteger(self+issued))throw Error('开票合计超出精度范围');
  // 未结毛额仍用于结清时计算损耗；有结算票后，催款只看票面剩余金额。
  const byClient=new Map();
  for(const e of receipts.values()){
    e.agencyDue=e.collectionInvoice?.invoiceDue ?? e.agencyPending;
    byClient.set(e.customerId,(byClient.get(e.customerId) || 0)+fen(e.agencyDue));
  }
  const dueFor=ids=>ids.reduce((sum,id)=>sum+(byClient.get(id) || 0),0)/100;
  for(const c of result.clients)c.agencyDue=dueFor([c.customerId]);
  for(const org of result.companies)org.agencyDue=dueFor(org.customerIds);
  Object.assign(result.totals,{agencyDue:dueFor([...byClient.keys()]),collectionIssued:issued/100,collectionDue:due/100,selfIssued:(self+issued)/100});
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
      ...(order.legacyNo?{legacyNo:str(order.legacyNo)}:{}),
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
        amount,at,invNo:i.invNo,...(kind==='invoice'?pick(i,['taxCategory','invoiceItem']):{}),note:i.remark,receiptId:kind==='payment'?i.receiptId:i.invoiceReceiptId},kind,true);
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
  attachCollectionInvoices(result,store);
  return {...result,commissions:ledger.finish(result),customers:clients.filter(c=>!c.pending),billingGroups:billingGroups(store),revision:store.financeRevision || 0};
}

export function customerBalance(result,viewer){
  if(!viewer?.id || viewer.role!=='customer' || viewer.scope!=='customer' || !viewer.customerId || viewer.canReadBalance!==true)return {};
  const client=result.clients.find(c=>c.customerId===viewer.customerId);
  if(!client || client.unassigned || result.review.some(r=>r.customerId===viewer.customerId && /预付|余额|归属不一致/.test(r.reason)))return {};
  return {advanceBalance:client.availableAdvance};
}

export function financeAlerts(result,today,{invoiceDays=30,payDays=30}={}){
  const alerts=[];
  for(const p of result.rows){
    if(p.opening || !p.signedAt || p.signedAmount==null)continue;
    function add(code,since,limit,title,amount){
      const days=(Date.parse(today)-Date.parse(since))/86400000;
      if(amount>0 && days>limit)alerts.push({kind:'finance',level:'high',orderId:p.orderId,orderNo:p.no,
        customerId:p.customerId,companyName:p.company,target:p.custName,code,since,days,title,amount:amount/100,
        detail:[p.custName,serviceName(p.serviceType,p.serviceItems),p.signNo || p.no,title].join(' · ')});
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
  for(const e of result.entries){
    const d=e.collectionInvoice;
    if(!d?.invoiceDue)continue;
    const days=(Date.parse(today)-Date.parse(d.at))/86400000;
    if(days>payDays)alerts.push({kind:'finance',level:'high',code:'collection_due',target:d.title,
      customerId:d.customerId,paymentId:e.id,invNo:d.invNo,since:d.at,days,amount:d.invoiceDue,
      title:'云准已开票，代收方未转回',detail:[d.title,d.invNo,d.customerName].join(' · ')});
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
    if(!active(c) || c.purpose==='collection' || !c.id || duplicates.has(c.id) || !c.customerId || !str(c.title))return [];
    const issued=used.get(c.id) ?? 0;
    let total;
    try {total=fen(c.total || 0);} catch {return [];}
    if(!Number.isSafeInteger(issued))return [];
    return [{...pick(c,['id','customerId','no','title','taxNo','issuerType','issuer','partnerId']),
      invoiced:issued/100,total:total/100,remaining:total?Math.max(0,total-issued)/100:null}];
  });
}

// Add only a unit, never a second customer or a new settlement account. This is part of the invoice transaction.
function addInvoiceBuyer(store,title,tax,at){
  const name=nameKey(title);
  if(!name || title.length>200 || /\p{Cc}/u.test(title))throw Error('请核对购方单位名称，最多 200 字');
  if(!tax)throw Error('新增购方请填写购方税号');
  const matches=a=>nameKey(a)===name,used=n=>nameKey(n)===nameKey(tax);
  const {byCompany,legacy}=companyTaxIndex(store);
  if(store.companies?.some(c=>matches(c.name) || matches(c.bill)) ||
     [...byCompany.values()].some(used) || [...legacy.values()].some(options=>options.has(tax)) ||
     store.customers?.some(c=>!c.pending && !c.disabled && !c.deletedAt && matches(c.company)) ||
     store.financePartners?.some(p=>matches(p.name) || used(p.taxNo)))throw Error('购方名称或税号已建档，请从往来档案选择');
  const company={id:randomUUID(),kind:'company',name:title,bill:title,tax,createdAt:at,updatedAt:at};
  store.companies=[...(store.companies || []),company];
  store.directoryRevision=(store.directoryRevision || 0)+1;
}

function registerInvoice(store,command,base,viewer,issuer,createInvoiceContract){
  const {customerId,contractId,invoiceContractId,autoInvoiceContract,invNo,amount,issuerType,title,invoiceItem,evidence}=command;
  // 新版直接按项目客户登记票面，购方可以是别的单位。旧版显式关联合同仍校验原合同。
  if(!contractId && !invoiceContractId && !autoInvoiceContract){
    if(command.createBuyer)addInvoiceBuyer(store,title,base.titleTaxId,base.createdAt);
    const doc={...base,invNo,issuerType,issuer,title,taxNo:base.titleTaxId || '',company:issuer,readOnly:true};
    if(invoiceItem)doc.invoiceItem=invoiceItem;
    if(evidence)doc.evidence=evidence;
    store.invoiceDocs=[...(store.invoiceDocs || []),doc];
    return;
  }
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
        ...(base.titleTaxId?{taxNo:base.titleTaxId}:{}),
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
  if(ic.taxNo && base.titleTaxId && nameKey(ic.taxNo)!==nameKey(base.titleTaxId))throw Error('购方税号与开票合同不一致');
  if(!contractId && ((ic.issuerType && ic.issuerType!==issuerType) ||
     (ic.partnerId?ic.partnerId!==base.partnerId:ic.issuer && nameKey(ic.issuer)!==nameKey(issuer))))throw Error('开票主体与合同不一致');
  if(option.remaining!=null && fen(amount)>fen(option.remaining))throw Error('开票金额超出合同可开余额');
  const doc={...base,...(contractId?{contractId}:{issuerType,issuer,invoiceItem,evidence}),
    invoiceContractId:ic.id,invContractNo:ic.no || '',invNo,title:ic.title,taxNo:ic.taxNo || base.titleTaxId || '',company:ic.company || '',
    invoiceContractSnapshot:structuredClone(ic),readOnly:true};
  store.invoiceDocs=[...(store.invoiceDocs || []),doc];
}

function registerCollectionInvoice(store,command,base,projectRows){
  const {customerId,paymentId,amount,invNo,invoiceItem}=command;
  const e=book(store,projectRows(store)).entries.find(r=>r.id===paymentId && r.kind!=='invoice' && r.agent && !r.opening);
  if(!e || e.customerId!==customerId)throw Error('请选择该客户的第三方代收流水');
  const partner=store.financePartners?.find(p=>p.id===e.partnerId);
  if(partner?.taxNo && base.titleTaxId && nameKey(partner.taxNo)!==nameKey(base.titleTaxId))throw Error('购方税号与原代收方不一致');
  if(e.collectionInvoice)throw Error('该笔代收已登记结算票');
  if(fen(amount)>fen(e.amount)-fen(e.agencyFee))throw Error('结算票不能超过扣除已确认损耗后的代收金额');
  if(fen(amount)<fen(e.netReceived))throw Error('结算票金额不能低于已转回金额');
  const parties={issuerType:'self',issuer:'云准',title:e.agent,...(e.partnerId?{partnerId:e.partnerId}:{})};
  store.collectionInvoices=[...(store.collectionInvoices || []),{...base,...parties,paymentId,invNo,...(invoiceItem?{invoiceItem}:{}),readOnly:true}];
}

// Invoke inside the application's write queue, AFTER authentication. Always
// re-read the store under that lock. The caller persists only on success.
export function record(store, projectRows, action, body, viewer, now=new Date(), createInvoiceContract, photo) {
  if (!viewer?.id || !viewer.canWriteFinance) throw new Error('无财务写入权限');
  if(action==='deduction')throw Error('余额抵扣须在提成结算中统一审核');
  if (!['invoice','collection-invoice','payment','advance','review','adjustment','reassign','transfer','opening','partner'].includes(action)) throw new Error('未知操作');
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
      if((!linked && !command.agent) || command.agent.length>160)throw Error('请填写代收公司，最多 160 字');
    }
  }
  if(action==='transfer'){
    command.paymentId=str(body.paymentId);
    if(!command.transferMode)command.fee=fen(body.fee??0)/100;
    if(command.fee && !command.reason)throw Error('请填写确认费用的原因或凭据');
  }
  if(action==='collection-invoice'){
    if([body.paymentId,body.invNo].some(v=>typeof v!=='string' || !str(v)) ||
       body.contractId || body.invoiceContractId || body.projectId || body.issuer || body.issuerType || body.title)
      throw Error('请从代收流水登记结算票，销方和购方由原流水确定');
    Object.assign(command,{paymentId:str(body.paymentId),invNo:str(body.invNo),invoiceItem:str(body.invoiceItem),invoiceContractNo:str(body.invoiceContractNo)});
    if(command.invNo.length>120 || command.invoiceContractNo.length>120)throw Error('请核对发票号码和开票合同号');
  }
  if(action==='invoice' && (body.paymentId || body.purpose==='collection'))throw Error('代收结算票须从代收流水登记');
  if(body.createBuyer!==undefined){
    if(body.createBuyer!==true || action!=='invoice' || viewer.role!=='staff' || typeof body.title!=='string' ||
       body.contractId || body.invoiceContractId || body.autoInvoiceContract)throw Error('仅内勤登记项目票时可新增购方');
    command.createBuyer=true;
  }
  if(body.importId!==undefined){
    if(!['invoice','collection-invoice'].includes(action) || photo || body.invoiceImage!==undefined || body.contractId ||
      typeof body.importId!=='string' || !/^[\w-]{1,100}$/.test(body.importId))throw Error('请选择一份待匹配的发票原件');
    command.importId=body.importId;
  }
  if(action==='invoice' || action==='collection-invoice'){
    if(body.invoiceItem!=null && typeof body.invoiceItem!=='string')throw Error('请核对发票资料');
    if(photo)command.photoDigest=photo.digest;
    if(body.taxCategory!==undefined){
      const category=body.taxCategory;
      if(typeof category!=='string' || !category.trim() || category.trim().length>80 || /[\p{Cc}*＊]/u.test(category))
        throw Error('请核对税则号类别，最多 80 字，不含星号');
      command.taxCategory=category.trim();
    }
    for(const field of ['issuerTaxId','titleTaxId']){
      if(!str(body[field]))continue;
      const value=str(body[field]).normalize('NFKC').toUpperCase();
      if(typeof body[field]!=='string' || !/^[0-9A-Z]{15,20}$/.test(value))throw Error('请核对购销双方税号');
      command[field]=value;
    }
  }
  if(action==='invoice' && [body.invoiceContractId,body.contractId,body.invoiceContractNo].some(v=>v!=null && typeof v!=='string'))
    throw Error('请核对合同编号');
  if(action==='invoice' && !body.contractId){
    const {issuerType}=body;
    Object.assign(command,{invNo:str(body.invNo),issuerType,issuer:str(body.issuer),title:str(body.title),
      invoiceItem:str(body.invoiceItem),evidence:str(body.evidence)});
    if(!['self','partner'].includes(issuerType) ||
       (!linked && !command.issuer) || !command.title || !command.invNo || command.invNo.length>120)
      throw Error('请核对开票主体、抬头和发票号码');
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
  // 历史请求可原样重放，旧约价合同接口没有票面字段。
  if((action==='collection-invoice' || (action==='invoice' && !command.contractId)) && !command.taxCategory)
    throw Error('请选择税则号类别');
  if(action==='collection-invoice' && (command.invoiceContractNo || body.autoInvoiceContract || body.invoiceContractTotal))
    throw Error('结算票只关联代收流水，请刷新页面后重试');
  if (body.revision!==(store.financeRevision || 0)) throw new Error('账目已更新，请刷新后复核');
  const {customerId,amount,projectId,note,reason,method}=command;
  const id=(action==='partner' && command.partnerId) || randomUUID(), base={id,customerId,by,createdAt:timestamp,at,amount,note};
  const clone={...store};
  if(command.importId)postImport(clone,command,base);
  if(command.photoDigest){
    base.hasInvoiceImage=true;
    clone.invoiceImages={...store.invoiceImages,[id]:{type:photo.type,data:photo.bytes.toString('base64')}};
  }
  if(command.titleTaxId)base.titleTaxId=command.titleTaxId;
  if(command.issuerTaxId)base.issuerTaxId=command.issuerTaxId;
  if(command.taxCategory)base.taxCategory=command.taxCategory;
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
    if(partner.taxNo && base.issuerTaxId && nameKey(partner.taxNo)!==nameKey(base.issuerTaxId))throw Error('销方税号与代开公司档案不一致');
    base.partnerId=partner.id;
  }
  const issuer=action==='collection-invoice'?'云准':partner?.name || command.issuer;
  if(action==='invoice' && !command.contractId && !command.invoiceContractId && !command.autoInvoiceContract &&
     (command.issuerType==='self')!==ownIssuer(issuer))throw Error('销方与开票主体不符，请核对云准或代开公司');
  if((action==='collection-invoice' || (action==='invoice' && command.issuerType==='self')) && base.issuerTaxId &&
     store.financePartners?.some(p=>active(p) && !ownIssuer(p.name) && nameKey(p.taxNo)===nameKey(base.issuerTaxId)))
    throw Error('销方税号属于其他合作方，请核对云准销方信息');
  if(command.invNo && [...(store.invoiceDocs || []),...(store.collectionInvoices || [])].some(i=>active(i) &&
    nameKey(i.invNo)===nameKey(command.invNo) && (!issuer || !i.issuer || nameKey(i.issuer)===nameKey(issuer) ||
      (i.issuerType==='self' && command.issuerType!=='partner') || (partner && i.issuerType==='partner' &&
      (i.partnerId===partner.id || partner.historyRefs?.includes(partyRef({...i,kind:'invoice'})))))))throw Error('该发票号码已登记');
  if(action==='invoice')registerInvoice(clone,command,base,viewer,issuer,createInvoiceContract);
  if(action==='collection-invoice')registerCollectionInvoice(clone,command,base,projectRows);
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
    if(e.collectionInvoice){
      const remaining=fen(e.agencyDue)-fen(amount);
      if(remaining<0)throw Error('实际到账不能超过结算票待回金额');
      if(remaining>fen(e.agencyPending)-fen(amount)-fen(costs.fee))throw Error('结算票尚未收齐，请选择分次到账');
    }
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

// 只投影输出；审核、发放与凭据校验始终使用 book 的原值。
function reportView(result){
  const names=new Map(result.rows.map(p=>[p.id,serviceName(p.serviceType,p.serviceItems)]));
  const line=r=>({...r,serviceType:names.get(r.projectId) || serviceName(r.serviceType)});
  const rows=result.rows.map(p=>({...p,serviceType:names.get(p.id),
    serviceItems:p.serviceItems?.map(i=>({...i,serviceType:serviceName(i.serviceType)})),allocations:p.allocations.map(line)}));
  const {commissions}=result;
  return {...result,rows,allocations:result.allocations?.map(line),
    entries:result.entries?.map(e=>({...e,allocations:e.allocations.map(line)})),
    commissions:commissions && {...commissions,items:commissions.items.map(line),changes:commissions.changes.map(line)}};
}

export async function workbook(result,ExcelJS,projectsOnly=false) {
  const book=reportView(result);
  const wb=new ExcelJS.Workbook();
  const projectCells=r=>r.opening?{...r,no:null,signNo:null}:r;
  const amounts={contract:'签认金额',discount:'减款',actualIncome:'应收',invoiced:'已分配开票',uninvoiced:'未开票',
    paid:'已结算',bookUnpaid:'账面未结',reserved:'待抵扣',tailUnpaid:'还需支付',invoicedUnpaid:'已开未回',advanceUsed:'余额抵扣',commission:'已核提成',pending:'提成待核笔数'};
  function sheet(name,fields,items) {
    const ws=wb.addWorksheet(name,{views:[{state:'frozen',xSplit:1,ySplit:1}]});
    ws.columns=Object.entries(fields).map(([key,header])=>({key,header,width:Math.max(16,Math.min(44,...items.slice(0,100).map(i=>str(i[key]).length+4)))}));
    for (const item of items) ws.addRow(Object.keys(fields).map(k=>item[k] ?? null));
    ws.getRow(1).font={bold:true,color:{argb:'FF155541'}};
    ws.autoFilter={from:'A1',to:{row:1,column:ws.columns.length}};
    for (const col of ws.columns) if (col.key!=='pending' && (col.key in amounts || col.key in balances ||
      ['amount','remaining','fee','openingPaid','openingIssued','openingAdvance','serviceUnitPrice','lossRate','invoiceDue'].includes(col.key))) col.numFmt='#,##0.00';
  }
  const cust={customerId:'客户编号',companyId:'单位编号',company:'单位',name:'客户',group:'组别'};
  const balances={received:'客户付款',netReceived:'云准实收',agencyGross:'其中代收',agencyDue:'待转回',agencyPending:'未结毛额（含待确认损耗）',agencyFee:'税费/损耗',issued:'开票总额',
    advanceReceived:'历史单列收款',converted:'超额留存',advanceBalance:'客户余额',availableAdvance:'可用余额',unassigned:'待核款',preissued:'预开'};
  if(!projectsOnly){
    sheet('客户总表',{...cust,count:'订单数',...amounts,...balances,openingPaid:'期初已结算',openingIssued:'期初已开票',openingAdvance:'期初余额'},book.clients);
    sheet('服务汇总',{...cust,serviceType:'服务类型',...amounts},book.groups);
  }
  sheet('项目表',{no:'订单号',date:'日期',signedAt:'签名日期',signNo:'确认单号',openingCount:'历史订单数',sales:'销售',company:'单位',custName:'结算客户',customerId:'结算客户编号',originalCustomerId:'原客户编号',serviceType:'服务类型',execQty:'数量',serviceUnitPrice:'单价',...amounts,discountReason:'减款原因',remark:'备注',
    actualStartedAt:'收样入库日',archiveReason:'归档原因',deliveryNote:'交付说明',originalCustomerName:'原下单人',billingGroupId:'报销组编号',billingGroupName:'报销课题组',
    itemText:'签认分项（类别 / 服务 / 数量 × 单价 / 净额）',openingLabel:'期初摘要'},book.rows.map(p=>({...projectCells(p),
      itemText:p.serviceItems?.map(i=>[i.category,i.serviceType,(i.quantity ?? '待核')+' × '+(i.unitPrice ?? '待核'),i.actualIncome].join(' / ')).join('；')})));
  if(projectsOnly)return wb.xlsx.writeBuffer();
  const kinds={advance:'回款',invoice:'开票',payment:'回款'};
  sheet('票款流水',{id:'流水号',at:'日期',kind:'类型',customerId:'客户编号',customerName:'客户',amount:'金额',remaining:'未分配或余额',converted:'超额留存',reserved:'待抵扣',
    agent:'代收公司',netReceived:'云准实收',agencyDue:'待转回',agencyPending:'未结毛额（含待确认损耗）',agencyFee:'税费/损耗',lossRate:'确认损耗率（%）',invNo:'发票号',issuer:'销方',issuerType:'主体类别',title:'购方',taxCategory:'税则号类别',evidence:'凭据',note:'备注',by:'经手人',partnerId:'合作方编号',invoiceContractId:'开票合同编号',invContractNo:'开票合同号',collectionNo:'代收结算票号'},
    book.entries.map(e=>({...e,kind:e.opening?(e.kind==='invoice'?'期初预开':'期初余额'):kinds[e.kind],issuerType:({partner:'合作方',self:'云准'})[e.issuerType],lossRate:e.agent?Number((100*e.agencyFee/e.amount).toFixed(2)):null,collectionNo:e.collectionInvoice?.invNo})));
  sheet('分配与提成',{no:'订单号',serviceType:'服务',customerId:'客户编号',salesId:'销售编号',sales:'销售',kind:'类型',entryId:'原流水',deductionId:'抵扣编号',actualStartedAt:'收样入库日',receivedAt:'原流水日期',at:'分配或抵扣日期',month:'提成所属月',amount:'金额',rate:'点数（%）',commission:'已核提成',status:'审核状态',reason:'待核原因',by:'经手人',paidAt:'提成发放日',paidBy:'发放登记人',
    signNo:'确认单号',openingLabel:'期初摘要'},book.allocations.map(e=>({...projectCells(e),status:stateNames[e.status],kind:e.deductionId?'余额抵扣':kinds[e.kind]})));
  sheet('待核',{ref:'凭据',customerId:'客户编号',reason:'待核事项'},book.review);
  sheet('单位总表',{companyId:'单位编号',company:'单位',count:'订单数',...amounts,...balances},book.companies);
  sheet('销售汇总',{salesId:'销售编号',sales:'销售',count:'服务项',...amounts},book.sellers);
  sheet('改挂与减款历史',{no:'订单号',id:'项目编号',kind:'变更类型',at:'时间',by:'经手人',from:'原值',to:'新值',reason:'原因',fromName:'原结算对象',toName:'新结算对象',fromGroupId:'原报销组编号',toGroupId:'新报销组编号'},
    book.rows.flatMap(p=>[['改挂',p.billingHistory],['减款',p.discountLog]].flatMap(([kind,log])=>(log || []).map(i=>({...i,no:p.no,id:p.id,kind})))));
  sheet('代收转回',{paymentId:'代收原流水',agent:'代收公司',customerId:'客户编号',paidAt:'客户付款日期',at:'转回或费用日期',amount:'实收',fee:'税费/损耗',reason:'费用依据',note:'备注',by:'经手人',partnerId:'合作方编号'},
    book.entries.flatMap(e=>e.transfers.map(t=>({...t,paymentId:e.id,agent:e.agent,partnerId:e.partnerId,customerId:e.customerId,paidAt:e.at}))));
  const bills=book.entries.map(e=>e.collectionInvoice).filter(Boolean);
  const fields={at:'开票日期',invNo:'发票号',issuer:'销方',title:'购方',taxCategory:'税则号类别',customerName:'归属客户',customerId:'客户编号',
    amount:'开票金额',invoiceDue:'未回金额',paymentId:'代收原流水',invContractNo:'开票合同号',by:'经手人',note:'备注'};
  sheet('代收结算票',{...fields,partnerId:'合作方编号',paidAt:'客户付款日期',netReceived:'已转回',agencyFee:'税费/损耗'},bills);
  sheet('已开票未回款',{type:'追款对象',...fields},[...book.entries,...bills].filter(e=>!e.opening && e.invoiceDue>0)
    .sort((a,b)=>a.at.localeCompare(b.at)).map(e=>({...e,type:e.kind==='collection'?'代收方':'客户'})));
  return wb.xlsx.writeBuffer();
}

function postedFile(store,id){
  const file=store.invoiceImages?.[id];
  if(file?.data && [store.invoiceDocs,store.collectionInvoices].some(rows=>rows?.some(r=>r.id===id && active(r) && r.hasInvoiceImage)))return file;
}

export function financeRoutes(host) {
  const {readStore,writeStore,projectRows,readBody,json,ExcelJS,createInvoiceContract,financeRules,financeNow=()=>new Date(),readInvoice=createInvoiceReader()}=host;
  const importFile=invoiceImportRoute({...host,readInvoice,postedFile});
  return async function route(req,res,rel,viewer) {
    res.setHeader('Cache-Control','private, no-store');
    const mine=rel==='/api/settlement/mine' && req.method==='GET';
    if (!viewer?.id || (mine?viewer.role!=='sales':!viewer.canReadFinance || viewer.role!=='staff')) return json(res,403,{ok:false,error:'无财务查看权限'});
    if(/^\/api\/settlement\/invoice-import(?:\/|$)/.test(rel))return importFile(req,res,rel,viewer);
    if(rel==='/api/settlement/invoice-read'){
      if(req.method!=='POST')return json(res,405,{ok:false,error:'请提交发票照片'});
      if(!viewer.canWriteFinance)return json(res,403,{ok:false,error:'无财务写入权限'});
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return json(res,415,{ok:false,error:'请提交 JSON'});
      let photo;
      try{photo=await invoicePhoto(JSON.parse(await readBody(req,invoiceBodyLimit))?.image);}
      catch{return json(res,400,{ok:false,error:'请选择 3 MB 以内的 JPEG、PNG 或 WebP 发票照片'});}
      try{
        const fields=await readInvoice(photo.bytes);
        return json(res,200,{ok:true,fields});
      }catch{return json(res,503,{ok:false,error:'暂时无法识别，请重试或手动填写'});}
    }
    const imageKey=/^\/api\/settlement\/invoice-image\/([a-zA-Z0-9_-]+)(?:\/page\/([1-5]))?$/.exec(rel);
    if(req.method==='GET' && imageKey){
      const photo=postedFile(await readStore(),imageKey[1]);
      if(!photo)return json(res,404,{ok:false,error:'未找到该发票原件'});
      return serveInvoiceFile(res,photo,json,imageKey[2]);
    }
    const commissionExport=rel==='/api/settlement/commissions.xlsx';
    if(req.method==='POST' && (commissionExport || rel==='/api/settlement/projects.xlsx')){
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return json(res,415,{ok:false,error:'请提交 JSON'});
      let query;
      try{query=JSON.parse(await readBody(req,1000000));}catch{return json(res,400,{ok:false,error:'导出请求无效'});}
      if(!Array.isArray(query?.ids) || !query.ids.length || !query.ids.every(id=>typeof id==='string'))return json(res,400,{ok:false,error:'请选择要导出的记录'});
      const store=await readStore(),result=book(store,projectRows(store)),ids=new Set(query.ids);
      const rows=commissionExport?reportView(result).commissions.items.filter(r=>ids.has(r.id)):result.rows.filter(r=>ids.has(r.rowKey));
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
      if(rel==='/api/settlement/alerts')return json(res,200,{ok:true,today,alerts:financeAlerts(result,today,financeRules)});
      if(rel!=='/api/settlement/export.xlsx')result=reportView(result);
      if(mine)return json(res,200,{ok:true,today,items:myCommissions(result.commissions,viewer.id)});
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
      // 仅作票面默认值，不写入联系人或覆盖历史发票。课题组报销使用所属单位。
      const {byCompany,byCustomer}=companyTaxIndex(store),companies=toMap(store.companies);
      for(const c of result.customers){
        const company=companies.get(c.companyId);
        if(company?.kind==='personal' || company?.type==='个人' || (!c.companyId && !str(c.company))){
          c.personal=true;continue;
        }
        if(c.billingGroupId && active(company) && str(company.name))c.company=company.name;
        const tax=c.billingGroupId?byCompany.get(c.companyId):byCustomer.get(c.id);
        if(tax)c.taxNo=tax;
      }
      return json(res,200,{ok:true,today,...result,partners,taxCategories,supportsDirectInvoice:true,supportsBuyerCreation:true,supportsAgencySettlement:true,supportsCollectionInvoices:true,
        supportsInvoiceContracts:true,invoiceContracts:invoiceOptions(store),
        canWrite:!!viewer.canWriteFinance,canAutoInvoice:typeof createInvoiceContract==='function',
        canReassign:viewer.canWriteFinance===true && viewer.canReassignFinance===true});
    }
    const action=/^\/api\/settlement\/(invoice|collection-invoice|advance|review|deduction|payment|adjustment|reassign|transfer|opening|opening-preview|partner)$/.exec(rel);
    if (!action || req.method!=='POST') return json(res,405,{ok:false,error:'不支持该请求'});
    if (!viewer.canWriteFinance || (action[1]==='reassign' && viewer.canReassignFinance!==true)) return json(res,403,{ok:false,error:'无财务写入权限'});
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return json(res,415,{ok:false,error:'请提交 JSON'});
    let result,store;
    try {
      const invoice=action[1]==='invoice' || action[1]==='collection-invoice';
      const body=JSON.parse(await readBody(req,invoice?invoiceBodyLimit:action[1].startsWith('opening')?4000000:action[1]==='review'?360000:16000));
      let photo;
      if(invoice){
        if(body.invoiceImage!==undefined)photo=await invoicePhoto(body.invoiceImage);
        delete body.invoiceImage;
        if(JSON.stringify(body).length>16000)throw Error('开票资料过长');
      }
      store=await readStore();
      if(action[1]==='opening-preview'){
        const rows=await readOpening(body,ExcelJS),current=book(store,projectRows(store));
        const groups=openingGroups(rows,businessDate(body.at),businessDate(financeNow().toISOString()),current);
        return json(res,200,{ok:true,groups,rows,revision:current.revision});
      }
      // Historical entries keep their allocations. Even an old open form now posts a regular receipt.
      const legacy=action[1]==='advance' && store.financeJournal?.some(j=>j.requestId===str(body.requestId) && j.command.action==='advance');
      const operation=action[1]==='advance' && !legacy?'payment':action[1];
      result=record(store,projectRows,operation,body,viewer,financeNow(),createInvoiceContract,photo);
    }
    catch (e) { return json(res,409,{ok:false,error:e instanceof SyntaxError?'请求格式错误':e.message}); }
    if (!result.replayed) await writeStore(store);
    return json(res,200,{ok:true,...result});
  };
}
