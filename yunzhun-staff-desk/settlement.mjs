// All intermediate amounts are integer fen. Only API boundaries use yuan.
export function fen(value) {
  const match = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(String(value ?? '').trim());
  if (!match) throw new Error('金额须为非负数，最多两位小数');
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
}
const yuan = value => value / 100;
const text = x => String(x ?? '').trim();
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
// 旧期初键只用于保持同日项目的 FIFO 顺序，不是订单号或确认单号。
const sortNo = p => (p.source?.opening || p.opening) ? '期初-'+p.customerId : p.no;
const byDateAndNo = (a,b) => cmp(a.date,b.date) || cmp(sortNo(a),sortNo(b));
const chronological = (a,b) => byDateAndNo(a,b) || cmp(a.id,b.id);
const projectOrder = (a,b) => byDateAndNo(a,b) || cmp(a.source.orderId,b.source.orderId) ||
  Number(!!(a.source.isExtra || a.source.isAddTest)) - Number(!!(b.source.isExtra || b.source.isAddTest)) || cmp(a.id,b.id);
const newPlan = '2025-01-01';

// 只在写入时结清当前余额。重读旧账仍按每笔实际登记的实收、费用计算。
export function agencyTransfer(pending,received,{transferMode,fee=0,reason=''},previousNet=0){
  const net=fen(received),left=fen(pending)-net;
  if(left<0 || fen(fee)>left)throw Error('实收和费用不能超过待转回金额');
  if(transferMode===undefined)return {fee,reason};
  if(transferMode==='feeOnly'){
    if(!previousNet || net || !left)throw Error('仅已到账的代收款可单独结清尾差');
    return {fee:yuan(left),reason:'代收尾差结清（税费/损耗）'};
  }
  if(transferMode!=='settle' && transferMode!=='partial')throw Error('请核对代收转回方式');
  if(!net)throw Error('实际到账金额须大于零');
  if(transferMode==='partial' || !left)return {fee:0,reason:''};
  return {fee:yuan(left),reason:'代收到账差额（税费/损耗）'};
}

export function businessDate(input) {
  const s = text(input);
  if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(s)) return '';
  const day = new Date(s.slice(0,10));
  if (!Number.isFinite(+day) || day.toISOString().slice(0,10) !== s.slice(0,10)) return '';
  if (s.length === 10) return s;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms + 28800000).toISOString().slice(0,10) : '';
}

function anniversary(start, months) {
  const d = new Date(start);
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+months+1, 0));
  end.setUTCDate(Math.min(end.getUTCDate(), d.getUTCDate()));
  return end.toISOString().slice(0,10);
}

export function analysisOnly(row) {
  return !row.mixed && (row.pureAnalysis === true || (row.pureAnalysis == null &&
    ['纯生信','纯生信分析','生信分析','分析服务'].includes(text(row.serviceType))));
}

// 展示优先用签认分项。旧简称只在报表中替换，不能改动提成凭据的原始服务名。
export function serviceName(serviceType,items){
  if(items?.length)return [...new Set(items.map(i=>serviceName(i.serviceType)))].join('、');
  const name=text(serviceType);
  if(name==='纯生信' || name==='纯生信分析')return '分析服务';
  return name==='普通测序'?'测序服务':name;
}

function category(value,service,kind){
  const key=text(value).toLowerCase();
  if(['实验','experiment','lab'].includes(key))return '实验';
  if(['测序','sequencing','sequence','seq','extra'].includes(key))return '测序';
  if(['分析','analysis'].includes(key))return '分析';
  if(kind==='analysis')return '分析';
  if(kind==='extra')return '测序';
  if(/生信|分析|bioinformatics|analysis/i.test(service))return '分析';
  if(/测序|加测|sequencing/i.test(service))return '测序';
  if(service==='未分类')return '待核对';
  return '实验';
}

// 只拆经营统计，不拆 FIFO、票款分配或提成凭据。按累计签认额分摊减款，末行精确收齐到分。
function serviceItems(row,contract,net){
  const {items,serviceKind}=row,serviceType=text(row.serviceType) || '未分类';
  if(!items?.length)return [{category:category(row.category,serviceType,serviceKind || (row.pureAnalysis?'analysis':'')),serviceType,
    quantity:row.execQty ?? null,unitPrice:row.serviceUnitPrice ?? null,total:yuan(contract),actualIncome:yuan(net)}];
  let gross=0,allocated=0;
  const lines=items.map(item=>{
    const total=fen(item.total),quantity=Number(item.quantity),unitPrice=fen(item.unitPrice);
    const raw=Math.round(quantity*1000)*unitPrice;
    if(!Number.isSafeInteger(raw) || quantity<=0 || Math.round(raw/1000)!==total || !text(item.serviceType))throw Error('签认服务明细待核');
    gross+=total;
    if(gross>contract)throw Error('签认服务合计不符');
    const subtotal=contract?Number((BigInt(gross)*BigInt(net)+BigInt(Math.floor(contract/2)))/BigInt(contract)):0;
    const actualIncome=yuan(subtotal-allocated);allocated=subtotal;
    return {category:category(item.category,item.serviceType,serviceKind),serviceType:text(item.serviceType),
      quantity,unit:['G','M','份'].includes(item.unit)?item.unit:'',unitPrice:yuan(unitPrice),total:yuan(total),actualIncome};
  });
  if(gross!==contract)throw Error('签认服务合计不符');
  return lines;
}

export function commission(row, amount, at, advanceAt) {
  const pending = reason => ({rate:null, commission:null, reason});
  if (advanceAt && advanceAt < newPlan && at >= newPlan) return pending('跨方案余额抵扣，费率待核');
  if (at < newPlan) return pending('2024 年及以前，沿用原方案');
  let bp;
  if (analysisOnly(row)) bp = 500;
  else if (advanceAt) bp = 350;
  else {
    const start = businessDate(row.actualStartedAt);
    if (!start) return pending('缺实际开工日');
    if (at < start) return pending('早于开工日，请核对款项性质');
    // Each anniversary is inclusive and anchored to the original start date.
    const tier = [1,3,6,12].filter(months => at > anniversary(start,months)).length;
    bp = [350,250,150,100,50][tier];
  }
  return {rate:bp/100, commission:Math.floor((amount*bp+5000)/10000), reason:''};
}

const projectFields = ['contract','discount','actualIncome','invoiced','uninvoiced','paid',
  'tailUnpaid','invoicedUnpaid','commission','advanceUsed','reserved','bookUnpaid','openingPaid','openingIssued'];
const accountFields = ['received','issued','advanceReceived','advanceBalance','unassigned','preissued',
  'converted','availableAdvance','netReceived','agencyGross','agencyPending','agencyFee','openingAdvance'];
function totals(fields) { return Object.fromEntries(fields.map(k => [k,0])); }
function add(to,from,fields) {
  for (const field of fields) {
    to[field] += from[field];
    if (!Number.isSafeInteger(to[field])) throw new Error('合计超出精度范围');
  }
}
function output(obj,fields) {
  return {...obj,...Object.fromEntries(fields.map(k=>[k,yuan(obj[k])]))};
}
function fingerprint(e) {
  let amount;
  try {amount=fen(e.amount);} catch {return null;}
  return JSON.stringify([e.kind,text(e.customerId),businessDate(e.at),amount,text(e.contractId),text(e.agent)]);
}

export function settle({rows, entries, deductions = [], customers = [], issues = [], reviewPart, openings = [], transfers = []}) {
  if (![rows, entries, deductions, customers].every(Array.isArray)) throw new Error('结算数据不完整');
  const review = [...issues], projects = new Map(), accounts = new Map(), payments = new Map();
  const dictionary = new Map(customers.map(c=>[text(c.id),c]));
  const account = (id, name, company) => {
    const c = dictionary.get(id);
    if (!accounts.has(id)) accounts.set(id, {customerId:id, name:c?.name || name || '',
      company:c?.company || company || '',companyId:text(c?.companyId),group:c?.groupName || '', ...totals([...projectFields,...accountFields]),
      ...(c?.billingGroupId?{billingGroupId:c.billingGroupId}:{}),
      pending:0, projects:[], services:new Map()});
    return accounts.get(id);
  };
  const toCheck=new Set(issues.filter(i=>!i.reason.includes('未并入单位汇总')).map(i=>i.customerId).filter(Boolean));
  const reject = (ref, reason, customerId='') => review.push({ref:text(ref),reason,customerId});
  const valid = rows.filter(r=>r.signed === true && !r.voided && !r.cancelled && !r.free && !r.includedInParent);
  const keyOf = r => text(r.rowKey || (!r.isAddTest && !r.isExtra ? r.orderId : ''));
  const seen = new Set(), repeated = new Set(), mainOrders = new Set(), duplicateMains = new Set();
  for (const r of valid) {
    const key = keyOf(r);
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
    // A host export can split one signed document into several display rows.
    if (!r.isAddTest && !r.isExtra) {
      const order = text(r.orderId);
      if (mainOrders.has(order)) duplicateMains.add(order);
      mainOrders.add(order);
    }
  }
  for (const r of valid) {
    const id = keyOf(r), cid = text(r.customerId), date = businessDate(r.date);
    const problem = why => {toCheck.add(cid);reject(r.no || id,why,cid);};
    if (!cid || !date || !id || !r.orderId) { problem('缺客户编号、项目编号或业务日期'); continue; }
    if (repeated.has(id)) { problem('服务编号重复，未计入'); continue; }
    if (!r.isAddTest && !r.isExtra && duplicateMains.has(text(r.orderId))) {
      problem('同一签认主单有多行，待核对后入账'); continue;
    }
    if ((r.isAddTest || r.isExtra) && !(r.separatelySigned && r.includedInParent === false)) {
      problem('追加服务缺少独立签认或计价归属'); continue;
    }
    if (r.signedAmount == null && (r.qtySource !== 'lab' || r.isAddTest || r.isExtra)) {
      problem('缺签认金额或实际数量，计划金额未计入'); continue;
    }
    let contract, discount;
    try { contract = fen(r.signedAmount ?? r.contract); discount = fen(r.discount || 0); }
    catch (e) { problem(e.message); continue; }
    if (discount > contract) { problem('减款超过签认金额'); continue; }
    if (discount && !text(r.discountReason)) problem('历史减款缺少原因');
    if (r.signedAmount == null) problem('缺签署快照，按已签实际服务暂计');
    const source={...r,signedAt:businessDate(r.signedAt)};
    try {
      source.serviceItems=serviceItems(r,contract,contract-discount);
      if(r.items?.length){
        const kinds=new Set(source.serviceItems.map(i=>i.category));
        if(kinds.size>1)source.mixed=true;
        if(source.pureAnalysis==null)source.pureAnalysis=!source.mixed && kinds.has('分析');
      }
    }
    catch {
      reject(r.no || id,'签认服务明细与总额待核，保留签认总额',cid);
      source.serviceItems=[{category:'待核对',serviceType:r.serviceType || '签认服务明细待核',total:yuan(contract),actualIncome:yuan(contract-discount)}];
    }
    delete source.items;
    const p = {...totals(projectFields), id, date, no:text(r.no), customerId:cid,
      serviceType:text(r.serviceType) || '未分类', contract, discount, actualIncome:contract-discount,
      pending:0, source, allocations:[]};
    projects.set(id,p);
    account(cid, r.custName, r.company).projects.push(p);
  }
  // Opening balances are snapshots, not newly signed orders or new cash receipts.
  const openingFunds=[];
  for(const o of openings){
    const cid=o.customerId,date=businessDate(o.at),id=o.id,c=account(cid);
    if(!date || !id || projects.has(id) || !dictionary.has(cid) || c.openingId)throw Error('期初记录冲突，请核对：'+cid);
    const contract=fen(o.amount),paid=fen(o.paid),invoiced=fen(o.issued),advance=fen(o.advance);
    if(paid>contract)throw Error('期初已结算超过应收：'+cid);
    c.openingId=id;
    const source={opening:true,orderId:id,openingCount:o.count,openingLabel:'期初汇总 · '+o.count+' 单',
      remark:o.note,discountLog:[],by:o.by,initialAdvance:o.advance};
    const p={...totals(projectFields),id,date,no:'',customerId:cid,serviceType:'历史汇总',
      contract,actualIncome:contract,paid,invoiced:Math.min(invoiced,contract),openingPaid:paid,openingIssued:invoiced,
      pending:0,source,allocations:[]};
    c.issued+=invoiced;c.openingAdvance=advance;
    if(invoiced>contract)openingFunds.push({id:'credit:'+id,customerId:cid,at:date,kind:'invoice',amount:yuan(invoiced-contract),
      opening:true,readOnly:true,by:o.by,note:'期初预开票余额'});
    c.projects.push(p);projects.set(id,p);
    if(advance)openingFunds.push({id:'balance:'+id,customerId:cid,at:date,kind:'advance',amount:o.advance,
      opening:true,readOnly:true,by:o.by,note:'期初余额'});
  }
  for (const c of accounts.values()) c.projects.sort(projectOrder);

  const events = [], eventKeys = new Set(), seenRefs = new Map(), invoices = new Map();
  const primary = new Set(entries.filter(e=>!e.legacy && !e.voided).map(fingerprint));
  for (const e of [...openingFunds,...entries]) {
    const cid = text(e.customerId), id = text(e.id), date = businessDate(e.at);
    const kind = e.kind, key = JSON.stringify([kind,id]);
    if (e.voided) continue;
    if (!id || !cid || !date || !['payment','invoice','advance'].includes(kind)) {
      reject(id,'流水缺编号、客户、日期或款项类型',cid); continue;
    }
    let amount;
    try { amount=fen(e.amount); } catch (err) { reject(id,err.message,cid); continue; }
    if (!amount) continue;
    if (eventKeys.has(key)) throw new Error('流水编号重复：'+id);
    eventKeys.add(key);
    if (text(e.receiptId)) {
      const receipt = JSON.stringify([kind==='invoice'?'invoice':'cash',text(e.receiptId)]);
      if (seenRefs.has(receipt)) {
        if (seenRefs.get(receipt)!==fingerprint(e)) throw new Error('同一凭据对应不同流水：'+id);
        continue;
      }
      seenRefs.set(receipt,fingerprint(e));
    } else if (e.legacy && primary.has(fingerprint(e))) {
      reject(id,'历史双入口疑似重复，未计入第二笔',cid); continue;
    }
    const c = account(cid,e.customerName,e.company);
    const evt = {id,date,no:'',amount,remaining:amount,kind,source:e,customerId:cid,allocations:[],
      reserved:0,converted:0,redeemed:0,transfers:[],netReceived:0,agencyFee:0,agencyPending:0};
    events.push(evt);
    if(kind==='invoice'){
      if(!e.opening)add(c,{issued:amount},['issued']);
      invoices.set(id,evt);evt.invoiceDue=0;continue;
    }
    if(payments.has(id))throw Error('收款流水编号重复：'+id);
    payments.set(id,evt);
    if(e.opening)continue;
    add(c,{received:amount},['received']);
    if(kind==='advance')add(c,{advanceReceived:amount},['advanceReceived']);
    if(e.agent){evt.agencyPending=amount;add(c,{agencyGross:amount},['agencyGross']);}
    else evt.netReceived=amount;
  }

  const transferIds=new Set();
  for(const t of transfers){
    const e=payments.get(t.paymentId),at=businessDate(t.at),net=fen(t.amount),fee=fen(t.fee);
    if(!e?.source.agent || !t.id || transferIds.has(t.id) || t.customerId!==e.customerId || !at || at<e.date ||
      !(net+fee) || net+fee>e.agencyPending || (fee && !text(t.reason)))throw Error('代收转回记录冲突：'+text(t.id));
    transferIds.add(t.id); e.netReceived+=net;e.agencyFee+=fee;e.agencyPending-=net+fee;
    e.transfers.push({id:t.id,at,amount:yuan(net),fee:yuan(fee),reason:t.reason,note:t.note,by:t.by});
  }
  const allocations = [],reservations=[];
  function apply(p,e,amount,redemption) {
    const invoice = e.kind==='invoice', at = redemption?.at || e.date;
    const result = invoice ? {commission:0,rate:null,reason:''} : p.source.opening ?
      {commission:null,rate:null,reason:'期初欠款回收，按历史提成记录另行核对'} : commission(p.source,amount,at,redemption && e.date);
    const part = {entryId:e.id,kind:redemption?'advance':e.kind,at,receivedAt:e.date,customerId:p.customerId,opening:!!p.source.opening,agent:e.source.agent || '',
      projectId:p.id,orderId:p.source.orderId,no:p.no,serviceType:p.serviceType,amount:yuan(amount),
      ...(p.source.opening?{openingLabel:p.source.openingLabel,openingCount:p.source.openingCount}:{signNo:p.source.signNo}),
      salesId:text(p.source.salesId),sales:text(p.source.sales),actualStartedAt:businessDate(p.source.actualStartedAt),
      rate:result.rate,commission:result.commission == null ? null : yuan(result.commission),reason:result.reason,
      deductionId:redemption?.id || '',by:redemption?.by || e.source.by || ''};
    // The standalone calculator estimates rates. The posted ledger counts only reviewed amounts.
    if (!invoice && !p.source.opening && reviewPart) reviewPart(part,p.source);
    if (part.reason || (part.status && part.status!=='confirmed')) p.pending++;
    if (part.reason) reject((part.openingLabel || p.no)+' / '+(redemption?.id || e.id),part.reason,p.customerId);
    p.commission+=part.commission==null ? 0 : fen(part.commission);
    if (invoice) p.invoiced+=amount;
    else p.paid+=amount;
    if (redemption) {p.advanceUsed+=amount;e.redeemed+=amount;}
    e.remaining-=amount;
    p.allocations.push(part); e.allocations.push(part); allocations.push(part);
  }
  // Reserve explicit deductions first, including on subsequent recalculation.
  const used = new Set();
  for (const d of deductions) {
    const p = projects.get(d.projectId), e = payments.get(d.paymentId);
    const amount = fen(d.amount), at = businessDate(d.at);
    if (!d.id || used.has(d.id) || !p || p.source.opening || !e || !at || !text(d.by) || at < e.date || !amount ||
        (e.kind==='payment' && !(businessDate(p.source.signedAt)>e.date)) ||
        p.customerId !== e.customerId || d.customerId !== p.customerId || amount > e.remaining ||
        amount > p.actualIncome-p.paid) throw new Error('余额抵扣记录冲突：'+text(d.id));
    used.add(d.id);
    apply(p,e,amount,{...d,at});
  }
  // Within a business day: explicit advances, signatures, then ordinary receipts.
  // An overpayment becomes a fund on its original receipt, never a second receipt.
  const eventOrder=(a,b)=>cmp(a.date,b.date) || cmp(a.source.sequence || 0,b.source.sequence || 0) || cmp(a.id,b.id);
  events.sort(eventOrder);
  const funds=new Map();
  function fund(e){
    if(!e.remaining)return;
    if(!funds.has(e.customerId))funds.set(e.customerId,[]);
    funds.get(e.customerId).push(e);
  }
  const signatures=[...projects.values()].filter(p=>p.source.signedAmount!=null && p.source.signedAt)
    .sort((a,b)=>cmp(a.source.signedAt,b.source.signedAt)||projectOrder(a,b));
  let next=0;
  function reserveThrough(day,inclusive=true){
    while(next<signatures.length){
      const signedAt=signatures[next].source.signedAt;
      if(signedAt>day || (!inclusive && signedAt===day))break;
      const p=signatures[next++];
      for(const e of funds.get(p.customerId) || []){
        const amount=Math.min(e.remaining-e.reserved,p.actualIncome-p.paid-p.reserved);
        if(!amount)continue;
        p.reserved+=amount;e.reserved+=amount;
        p.pending++;
        reservations.push({projectId:p.id,entryId:e.id,amount:yuan(amount),receivedAt:e.date,customerId:p.customerId,agent:e.source.agent || ''});
        if(p.paid+p.reserved===p.actualIncome)break;
      }
    }
  }
  const timeline=events.slice().sort((a,b)=>cmp(a.date,b.date)||Number(b.kind==='advance')-Number(a.kind==='advance')||eventOrder(a,b));
  for(const e of timeline){
    reserveThrough(e.date,e.kind!=='advance');
    if(e.kind==='advance'){fund(e);continue;}
    const c=accounts.get(e.customerId),invoice=e.kind==='invoice';
    for(const p of c.projects){
      if(!e.remaining)break;
      if(!invoice && (p.source.opening?p.date:p.source.signedAt)>e.date)continue;
      const need=p.actualIncome-(invoice?p.invoiced:p.paid+p.reserved);
      if(need>0)apply(p,e,Math.min(need,e.remaining));
    }
    if(e.redeemed && (toCheck.has(e.customerId) || c.projects.some(p=>(p.source.opening?p.date:p.source.signedAt)<=e.date && p.actualIncome>p.paid+p.reserved)))
      throw Error('已确认抵扣与原回款可留存余额冲突：'+e.id);
    if(invoice)c.preissued+=e.remaining;
    else if(e.remaining && toCheck.has(e.customerId)){
      c.unassigned+=e.remaining;
      reject(e.id,'项目归属待核，余款暂不计入可用余额',e.customerId);
    }else{
      e.converted=e.remaining+e.redeemed;
      c.converted+=e.converted;fund(e);
    }
  }
  reserveThrough('9999-12-31');
  for (const e of events) {
    const c = accounts.get(e.customerId);
    if(e.kind==='advance' || e.converted)c.advanceBalance+=e.remaining;
    add(c,e,['netReceived','agencyPending','agencyFee']);
  }
  const groups = [], clients = [], detail = [], companies=new Map(), sellers=new Map();
  // Analysis has an independent signed amount, but shares the original order count.
  const counted=new Map();
  function countOnce(group,p){
    if(p.source.opening)return p.source.openingCount;
    if(!counted.has(group))counted.set(group,new Set());
    const seen=counted.get(group),key=p.source.analysisParentId || (p.source.isAddTest || p.source.isExtra?p.id:p.source.orderId);
    if(seen.has(key))return 0;
    seen.add(key);return 1;
  }
  const allFields = [...projectFields,...accountFields];
  const total = totals(allFields);
  // A verified client may prepay before their first confirmation exists.
  for(const c of customers)if(c.id && !c.pending)account(c.id);
  for (const c of accounts.values()) {
    for (const p of c.projects) {
      p.bookUnpaid=p.actualIncome-p.paid;
      p.tailUnpaid=p.bookUnpaid-p.reserved;
      p.uninvoiced=p.actualIncome-p.invoiced;
      p.invoicedUnpaid=Math.max(0,p.invoiced-p.paid-p.reserved);
      // 先覆盖同一项目最早的票。预付已预留的部分不再催收；期初已开额先于新增发票。
      let covered=Math.max(0,p.paid+p.reserved-p.openingIssued);
      for(const part of p.allocations){
        if(part.kind!=='invoice')continue;
        const amount=fen(part.amount),used=Math.min(covered,amount);
        invoices.get(part.entryId).invoiceDue+=amount-used;
        covered-=used;
      }
      const service = serviceName(p.serviceType,p.source.serviceItems);
      if (!c.services.has(service)) c.services.set(service,{...totals(projectFields),customerId:c.customerId,
        name:c.name,company:c.company,companyId:c.companyId,group:c.group,serviceType:service,ids:[],pending:0,
        ...(c.billingGroupId?{billingGroupId:c.billingGroupId}:{})});
      const g=c.services.get(service);
      g.ids.push(p.id); g.pending+=p.pending; c.pending+=p.pending;
      add(g,p,projectFields); add(c,p,projectFields);
      const salesId=text(p.source.salesId);
      if(!sellers.has(salesId))sellers.set(salesId,{salesId,sales:salesId?text(p.source.sales):'销售归属待核',
        ...totals(projectFields),count:0,pending:0});
      const seller=sellers.get(salesId);
      seller.count+=p.source.opening?1:countOnce(seller,p);seller.pending+=p.pending;add(seller,p,projectFields);
      const cash = p.allocations.filter(a=>a.kind!=='invoice');
      const rates = new Set(cash.map(a=>a.rate));
      const {source,...values}=p;
      detail.push({...source,...output(values,projectFields),rowKey:p.id,company:c.company,custName:c.name,
        payAllocated:yuan(p.paid),payUnallocated:yuan(p.tailUnpaid),payOver:0,invOver:0,
        payState:!p.bookUnpaid?'paid':!p.tailUnpaid?'reserved':p.paid || p.reserved?'partial':'none',invState:!p.uninvoiced?'invoiced':p.invoiced?'partial':'none',
        payNote:'已用余额抵扣 '+yuan(p.advanceUsed)+' 元，待抵扣 '+yuan(p.reserved)+' 元',commissionRate:rates.size===1?cash[0].rate:null,
        commissionBasis:cash.map(a=>a.at+' '+a.amount+' 元 · '+(a.reason || a.rate+'%')).join('\n')});
    }
    for (const g of c.services.values()) groups.push(output(g,projectFields));
    c.availableAdvance=c.advanceBalance-c.reserved;
    const {projects:items,services,...data}=c;
    const count=items.reduce((n,p)=>n+countOnce(c,p),0);
    clients.push({...output(data,allFields),count});
    // Never merge two unverified organizations by their display names.
    const orgKey=c.companyId?'org:'+c.companyId:'single:'+c.customerId;
    if(!companies.has(orgKey))companies.set(orgKey,{companyId:c.companyId,company:c.company,
      orgKey,customerIds:[],...totals(allFields),pending:0,count:0});
    const org=companies.get(orgKey);
    if(c.billingGroupId)org.billingGroupCount=(org.billingGroupCount || 0)+1;
    org.customerIds.push(c.customerId);org.pending+=c.pending;
    org.count+=items.reduce((n,p)=>n+countOnce(org,p),0);add(org,c,allFields);
    add(total,c,allFields);
  }
  return {rows:detail.sort((a,b)=>chronological(b,a)), groups,clients,allocations,reservations,review,
    companies:Array.from(companies.values(),c=>output(c,allFields)),sellers:Array.from(sellers.values(),s=>output(s,projectFields)),
    totals:output(total,allFields),entries:events.reverse().map(e=>({...e.source,at:e.date,amount:yuan(e.amount),
      remaining:yuan(e.remaining),reserved:yuan(e.reserved),converted:yuan(e.converted),netReceived:yuan(e.netReceived),
      agencyFee:yuan(e.agencyFee),agencyPending:yuan(e.agencyPending),transfers:e.transfers,
      ...(e.kind==='invoice'?{invoiceDue:yuan(e.invoiceDue)}:{}),
      allocations:e.allocations,customerName:accounts.get(e.customerId).name,
      company:accounts.get(e.customerId).company}))};
}
