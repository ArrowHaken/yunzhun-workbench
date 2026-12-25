import {book,record} from '../yunzhun-staff-desk/finance.mjs';
import {businessDate} from '../yunzhun-staff-desk/settlement.mjs';
import {partners} from './roles.mjs';

const cutoff='2026-12-24';
const clerk={id:'history-finance',name:'吴倩',role:'staff',canWriteFinance:true};
const fields=['invoiceContracts','invoiceDocs','payments','advances','collectionTransfers','advanceDeductions','commissionReviews','financeJournal'];
const source=s=>s.orders.map(o=>({orderId:o.id,sales:o.data?.salesname,company:o.companyName,custName:o.customerName}));
const later=(a,b)=>a>b?a:b;
const shift=(date,days)=>new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
const workday=date=>shift(date,[1,0,0,0,0,0,2][new Date(date).getUTCDay()]);

// 锁账月不补录。原本会落在 11 月的单据分散到 12 月上旬，周末顺延。
function due(date,days){
  const day=workday(shift(date,days));
  return day.startsWith('2026-11')?workday(shift('2026-12-01',Math.floor((Number(day.slice(-2))-1)/3))):day;
}

function plan(orders){
  const events=[],lastInvoice=new Map();
  orders.forEach((o,i)=>{
    const {customerId,companyName,sign}=o,total=sign.snapshot.total;
    const signed=businessDate(sign.signedAt),ready=later(signed,businessDate(o.actualStartedAt));
    const recent=ready>='2026-10-01'?orders.length-i:0;
    function add(action,at,amount,details,receipt){
      if(at>cutoff || !amount)return;
      const event={action,at,body:{customerId,amount,...details},receipt};
      events.push(event);return event;
    }
    // 同一客户先开早单；最后几单分别保留未开、已开未回和部分到账。
    const invoiceAt=later(due(signed,[2,6,3,9,1,4,12,5][i%8]),lastInvoice.get(customerId) || '');
    if(recent!==1 && recent!==4){
      const invoice=add('invoice',invoiceAt,recent===3?Math.ceil(total*0.6):total,{
        autoInvoiceContract:true,issuerType:'self',issuer:'云准',title:companyName,invoiceItem:o.serviceType==='纯生信'?'数据分析服务':'技术服务',
        invNo:invoiceAt.replaceAll('-','')+String(6101+i)});
      if(invoice)lastInvoice.set(customerId,due(invoiceAt,1));
    }
    if(recent===1 || recent===2)return;
    const bank={method:'银行转账'};
    let balance=total;
    if(i%11===2 && !recent){
      const at=due(later(businessDate(o.at),shift(signed,-5)),0);
      const deposit=at<=signed?Math.ceil(total*(i%2?0.4:1)):0;
      add('advance',at,deposit,bank);balance-=deposit;
    }
    if(!balance)return;
    if(recent===3 || recent===4 || i%6===3){
      const first=Math.ceil(balance*(i%2?0.5:0.4));
      add('payment',due(ready,recent?1:5+i%4),first,{...bank,note:'首款'});
      if(recent!==3 && recent!==4)add('payment',due(ready,24+i%19),balance-first,{...bank,note:'尾款'});
      return;
    }
    const at=due(ready,[9,20,7,14,32,6,16,45,11,27,4,18][i%12]);
    if(i%7!==4 && recent!==5){add('payment',at,balance,bank);return;}
    const evidence='DS-'+o.no,agent=partners[i%partners.length];
    const receipt=add('payment',at,balance,{...bank,channel:'agency',agent,evidence});
    if(!receipt)return;
    const fee=Math.floor(balance*[3,5,2,0][i%4]/100);
    const first=i%2?Math.floor((balance-fee)/2):0;
    if(first)add('transfer',due(at,3),first,bank,receipt);
    add('transfer',due(at,7+i%9),balance-fee-first,{...bank,fee,reason:fee?'代收服务费 · '+evidence:''},receipt);
  });
  return events.sort((a,b)=>a.at.localeCompare(b.at));
}

// 只在专属新客户的账本上逐笔调用原记账流程，不随旧账规模反复重算全部历史。
function postEntries(store,orders,customers){
  const batches=new Map(customers.map(c=>[c.id,{customers:[c],orders:[],commissionLocks:store.commissionLocks}]));
  for(const o of orders)batches.get(o.customerId).orders.push(o);
  const invoices=new Set((store.invoiceDocs || []).map(r=>r.invNo));
  const requests=new Set((store.financeJournal || []).map(r=>r.requestId));
  const draft={...store};
  for(const event of plan(orders)){
    const {action,at,body,receipt}=event,batch=batches.get(body.customerId);
    if(body.invNo && invoices.has(body.invNo))throw Error('历史发票号码冲突：'+body.invNo);
    if(body.invNo)invoices.add(body.invNo);
    if(receipt)body.paymentId=receipt.id;
    const revision=draft.financeRevision || 0,requestId='history-entry-'+revision;
    if(requests.has(requestId))throw Error('历史记账请求编号冲突');
    batch.financeRevision=revision;
    event.id=record(batch,source,action,{...body,at,requestId,revision},clerk,new Date(at+'T03:30:00Z')).id;
    draft.financeRevision=batch.financeRevision;
  }
  for(const key of ['invoiceContracts','invoiceDocs','payments','advances','collectionTransfers','financeJournal']){
    const added=Array.from(batches.values()).flatMap(batch=>batch[key] || [])
      .sort((a,b)=>(a.at || a.createdAt || '').localeCompare(b.at || b.createdAt || ''));
    if(added.length)draft[key]=[...(store[key] || []),...added];
  }
  return draft;
}

function review(draft,items){
  const ordered=items.sort((a,b)=>later(a.receivedAt,a.signedAt).localeCompare(later(b.receivedAt,b.signedAt)));
  const recent=ordered.filter(r=>r.month>='2026-10').length;
  const pending=Math.min(recent,4,Math.ceil(items.length/30)),unpaid=Math.min(recent-pending,5,Math.ceil(items.length/20));
  const months=new Map();
  for(const r of ordered.slice(0,ordered.length-pending)){
    if(!months.has(r.month))months.set(r.month,[]);
    months.get(r.month).push(r);
  }
  const waiting=new Set(ordered.slice(Math.max(0,items.length-pending-unpaid)).map(r=>r.id));
  for(const [month,rows] of months){
    const next=shift(month+'-01',32).slice(0,7)+'-01';
    const approved=month==='2026-12'?cutoff:due(next,2+Number(month.slice(-2))%5);
    function submit(operation,at,ids){
      const result=record(draft,source,'review',{operation,month,ids,revision:draft.financeRevision,
        requestId:'history-'+operation+'-'+month,...(operation==='pay'?{paidAt:at,reason:'提成发放回单 · '+month}:{})},
        clerk,new Date(at+'T07:45:00Z'));
      if(result.replayed)throw Error('历史提成批次已存在：'+month);
      return draft.financeJournal.at(-1).reviewLines;
    }
    const lines=submit('approve',approved,rows.map(r=>r.id));
    // 预付确认后编号变为实际抵扣凭据的编号，发放只引用确认后的明细。
    const payable=lines.filter(l=>!waiting.has(l.priorId || l.id)).map(l=>l.id),paidAt=due(approved,5);
    if(payable.length && paidAt<=cutoff)submit('pay',paidAt,payable);
  }
}

function sheetRows(ledger,ids){
  const invoices=new Map(ledger.entries.filter(e=>e.kind==='invoice').map(e=>[e.id,e.invNo]));
  const result=new Map();
  for(const row of ledger.rows){
    if(!ids.has(row.orderId))continue;
    let invoiceDate='',paymentDate='',invoiceNo='';
    for(const part of row.allocations){
      if(part.kind!=='invoice')paymentDate=later(paymentDate,part.at);
      else if(part.at>=invoiceDate){invoiceDate=part.at;invoiceNo=invoices.get(part.entryId);}
    }
    result.set(row.no,{invoiced:row.invoiced,paid:row.paid,invoiceDate,paymentDate,invoiceNo});
  }
  return result;
}

export function addHistoryFinance(store,orders){
  if(!orders.length)return new Map();
  const ids=new Set(orders.map(o=>o.id)),numbers=new Set(orders.map(o=>o.no));
  const owners=new Set(orders.map(o=>o.customerId)),customers=store.customers.filter(c=>owners.has(c.id) && !c.pending);
  const projects=store.orders.filter(o=>ids.has(o.id)),current=new Map(projects.map(o=>[o.id,o]));
  if(ids.size!==orders.length || numbers.size!==orders.length || customers.length!==owners.size || projects.length!==orders.length ||
      orders.some(o=>!o.no || !o.customerId || current.get(o.id)?.no!==o.no || current.get(o.id).customerId!==o.customerId) ||
      store.orders.some(o=>!ids.has(o.id) && (owners.has(o.customerId) || numbers.has(o.no))))throw Error('历史项目或专属客户编号冲突');
  const before=book(store,source(store));
  if(before.commissions.changes.length || before.entries.some(e=>owners.has(e.customerId)) ||
      before.rows.some(r=>owners.has(r.customerId)!==ids.has(r.orderId)) ||
      before.commissions.items.some(r=>ids.has(r.orderId)))throw Error('历史客户已有账务或已结凭据变动');
  const signed=before.rows.filter(r=>ids.has(r.orderId));
  if(signed.length!==ids.size || signed.some(r=>!Number.isSafeInteger(r.signedAmount) || r.signedAmount<=0 || r.discount ||
      !r.salesId || !r.signedAt || r.signedAt>cutoff || r.signedAt.startsWith('2026-11')))throw Error('历史项目签认、日期或金额不符');

  const draft=postEntries(store,orders.map(o=>current.get(o.id)),customers);
  const pending=book(draft,source(draft)).commissions;
  const items=pending.items.filter(r=>ids.has(r.orderId));
  if(pending.changes.length || items.some(r=>r.status!=='pending'))throw Error('历史款项影响已结凭据或存在待核事项');
  review(draft,items);
  const ledger=book(draft,source(draft));
  if(ledger.commissions.changes.length || ledger.review.some(r=>owners.has(r.customerId)))throw Error('历史账务校验未通过');
  const map=sheetRows(ledger,ids);
  if(map.size!==ids.size)throw Error('历史订单与账本不匹配');
  for(const key of [...fields,'financeRevision'])if(draft[key]!==store[key])store[key]=draft[key];
  return map;
}
