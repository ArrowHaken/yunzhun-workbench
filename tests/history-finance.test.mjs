import test from 'node:test';
import assert from 'node:assert/strict';
import {addHistoryFinance} from '../demo/history-finance.mjs';
import {book,record} from '../yunzhun-staff-desk/finance.mjs';
import {businessDate} from '../yunzhun-staff-desk/settlement.mjs';

const source=s=>s.orders.map(o=>({orderId:o.id,sales:o.data.salesname}));
const read=s=>book(s,source(s));
const plus=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
const sum=(rows,k)=>rows.reduce((n,r)=>n+r[k],0);
const staff={id:'clerk',name:'人工经办',role:'staff',canWriteFinance:true};
function post(s,action,at,body){
  const revision=s.financeRevision || 0;
  return record(s,source,action,{at,revision,requestId:'manual-entry-'+revision,...body},staff,new Date(at+'T04:00:00Z'));
}
function client(id){return {id,name:'客户'+id,company:'单位'+id,companyId:'unit-'+id};}
function order(c,i,at,signedAt,unitPrice=1600+i*10,quantity=1+i%8){
  const id='id-'+i,no='PO-'+i,serviceType=['普通测序','纯生信','追加测序'][i%3];
  return {id,no,at,customerId:c.id,customerName:c.name,companyId:c.companyId,companyName:c.company,
    salesId:'sales-'+i%4,data:{salesname:'销售'+i%4},actualStartedAt:at,serviceType,
    sign:{signedAt,snapshot:{orderId:id,orderNo:no,signNo:'QR-'+i,customerId:c.id,total:unitPrice*quantity,
      quantity,unitPrice,serviceType,signedAt,signer:c.name}}};
}

function priorLedger(){
  const c=client('manual'),customerId=c.id;
  const s={customers:[c],orders:[order(c,100,'2026-11-01','2026-11-03',6000,1),order(c,101,'2026-12-01','2026-12-02',8000,1)],
    projects:{'id-100':{remark:'原始备注'}},payments:[],invoiceDocs:[],advances:[],collectionTransfers:[]};
  post(s,'payment','2026-11-07',{customerId,amount:6000,note:'人工回款'});
  const ids=read(s).commissions.items.map(r=>r.id);
  for(const operation of ['approve','lock'])post(s,'review','2026-12-02',{operation,month:'2026-11',ids});
  post(s,'invoice','2026-12-03',{customerId,autoInvoiceContract:true,issuerType:'self',issuer:'云准',title:c.company,taxCategory:'研发和技术服务',invoiceItem:'技术服务',invNo:'MAN-01',amount:14000});
  post(s,'advance','2026-12-01',{customerId,amount:1000});
  for(let i=0;i<7;i++)post(s,'payment',plus('2026-12-03',i),{customerId,amount:1000});
  const current=()=>read(s).commissions.items.filter(r=>r.month==='2026-12');
  post(s,'review','2026-12-15',{operation:'approve',ids:current().map(r=>r.id)});
  post(s,'review','2026-12-18',{operation:'pay',ids:[current()[0].id],paidAt:'2026-12-18',reason:'原发放回单'});
  assert.equal(current().filter(r=>r.status==='confirmed').length,8);
  return s;
}

function insert(s,n=85){
  const clients=Array.from({length:Math.min(n,18)},(_,i)=>client('new-'+i));
  const orders=Array.from({length:n},(_,i)=>{
    const at=i<78?plus('2025-10-01',i*5):plus('2026-12-01',(i-78)*3);
    return order(clients[i%clients.length],i,at,plus(at,1+i%4)+'T10:00:00+08:00');
  });
  s.customers.push(...clients);s.orders.push(...orders);
  return orders;
}

test('跨年历史单逐单对账，完整保留人工流水、11 月锁账、12 月确认与原发放',t=>{
  const s=priorLedger(),old=read(s),orders=insert(s),before=structuredClone(s);
  const start=performance.now(),map=addHistoryFinance(s,orders),elapsed=performance.now()-start;
  assert.ok(map instanceof Map);assert.equal(map.size,85);
  const ledger=read(s),fresh=r=>r.customerId!=='manual',rows=ledger.rows.filter(fresh);
  const items=ledger.commissions.items.filter(fresh),entries=ledger.entries.filter(fresh);
  const journal=s.financeJournal.slice(before.financeJournal.length),deductions=s.advanceDeductions.slice(before.advanceDeductions.length);
  for(const [k,v] of Object.entries(before)){
    if(k==='financeRevision')assert.equal(s[k],v+journal.length);
    else assert.deepEqual(Array.isArray(v)?s[k].slice(0,v.length):s[k],v,k);
  }
  assert.deepEqual(s.orders,before.orders);assert.deepEqual(s.customers,before.customers);
  assert.deepEqual(ledger.rows.filter(r=>!fresh(r)),old.rows);
  assert.deepEqual(ledger.commissions.items.filter(r=>!fresh(r)),old.commissions.items);
  assert.deepEqual(ledger.review,[]);assert.deepEqual(ledger.commissions.changes,[]);
  assert.deepEqual(read(JSON.parse(JSON.stringify(s))).commissions.changes,[]);
  assert.equal(new Set(s.financeJournal.map(j=>j.requestId)).size,s.financeJournal.length);
  assert.equal(new Set(s.invoiceDocs.map(i=>i.invNo)).size,s.invoiceDocs.length);
  for(const r of [...entries,...deductions,...journal,...s.collectionTransfers,...ledger.allocations.filter(fresh)]){
    const day=businessDate(r.at);
    assert.ok(day>='2025-10-01' && day<='2026-12-24' && !day.startsWith('2026-11'),day);
  }
  assert.ok(new Set(items.map(r=>r.month)).size>=12);
  assert.ok(items.every(r=>r.month!=='2026-11' && (!r.paidAt || (r.paidAt>=businessDate(r.reviewedAt) && r.paidAt<='2026-12-24'))));
  const paid=items.filter(r=>r.paidAt),confirmed=items.filter(r=>r.status==='confirmed' && !r.paidAt),pending=items.filter(r=>r.status==='pending');
  assert.ok(paid.length>70 && confirmed.length && pending.length);
  assert.equal(paid.length+confirmed.length+pending.length,items.length);
  assert.ok(rows.filter(r=>r.date<'2026-10-01').every(r=>!r.bookUnpaid && !r.uninvoiced));
  const dec=rows.filter(r=>r.date>='2026-12-01');
  assert.ok(dec.some(r=>!r.invoiced && !r.paid) && dec.some(r=>r.invoiced && !r.paid) && dec.some(r=>r.paid && r.bookUnpaid));
  assert.ok(rows.some(r=>r.allocations.filter(a=>a.kind==='payment').length>1));
  const agents=entries.filter(e=>e.agent);
  assert.ok(agents.some(e=>e.transfers.length>1) && agents.some(e=>e.agencyFee>0));
  for(const e of agents){
    assert.equal(e.amount,e.netReceived+e.agencyFee+e.agencyPending);
    assert.ok(e.transfers.every(tr=>tr.at>=e.at && (!tr.fee || tr.reason)));
  }
  assert.ok(deductions.length>0 && deductions.length<10);
  assert.equal(sum(rows,'advanceUsed'),sum(deductions,'amount'));
  assert.equal(sum(rows,'paid'),sum(entries.filter(e=>e.kind==='payment'),'amount')+sum(deductions,'amount'));
  assert.equal(sum(rows,'invoiced'),sum(entries.filter(e=>e.kind==='invoice'),'amount'));
  for(const r of rows){
    const byDate=(a,b)=>a.at.localeCompare(b.at);
    const invoice=r.allocations.filter(a=>a.kind==='invoice').sort(byDate).at(-1);
    const cash=r.allocations.filter(a=>a.kind!=='invoice').sort(byDate).at(-1);
    assert.deepEqual(map.get(r.no),{invoiced:r.invoiced,paid:r.paid,invoiceDate:invoice?.at || '',paymentDate:cash?.at || '',
      invoiceNo:s.invoiceDocs.find(i=>i.id===invoice?.entryId)?.invNo || ''});
  }
  t.diagnostic(`${rows.length} 单，${entries.length} 笔票款，${agents.length} 笔代收，${deductions.length} 笔抵扣，提成已发/已确认未发/待审核 ${paid.length}/${confirmed.length}/${pending.length}，生成 ${elapsed.toFixed(1)} ms`);
  assert.throws(()=>post(s,'review','2026-12-24',{operation:'pay',ids:[paid[0].id],paidAt:'2026-12-24'}),/重复/);
  post(s,'review','2026-12-24',{operation:'approve',ids:pending.map(r=>r.id)});
  post(s,'review','2026-12-24',{operation:'pay',ids:confirmed.map(r=>r.id),paidAt:'2026-12-24'});
  assert.deepEqual(read(s).commissions.changes,[]);
});

test('同客户错序签认遵循原账本 FIFO，预付以实际抵扣日计入云表',()=>{
  const s=priorLedger(),c=client('fifo');
  const orders=[order(c,0,'2026-01-01','2026-01-16',4000,1),order(c,1,'2026-01-02','2026-01-02',1200,1),
    order(c,2,'2026-03-01','2026-03-08',8000,1)];
  s.customers.push(c);s.orders.push(...orders);
  const map=addHistoryFinance(s,orders);
  assert.equal(map.get('PO-0').paid,4000);assert.equal(map.get('PO-1').paymentDate,'2026-01-26');
  const first=read(s).rows.find(r=>r.no==='PO-0');
  assert.deepEqual(first.allocations.filter(a=>a.kind==='payment').map(a=>a.amount),[1200,2800]);
  assert.equal(map.get('PO-2').paymentDate,s.advanceDeductions.at(-1).at);
  assert.equal(map.get('PO-2').paid,8000);
});

test('10 月 31 日为周六，顺延的收款不进入锁账月',()=>{
  const s=priorLedger(),c=client('boundary');
  const orders=[order(c,0,'2026-10-20','2026-10-22'),order(c,1,'2026-12-01','2026-12-03'),order(c,2,'2026-12-08','2026-12-10'),
    order(c,3,'2026-12-14','2026-12-17'),order(c,4,'2026-12-18','2026-12-22'),order(c,5,'2026-12-21','2026-12-23')];
  s.customers.push(c);s.orders.push(...orders);
  assert.match(addHistoryFinance(s,orders).get('PO-0').paymentDate,/^2026-12-/);
  assert.deepEqual(read(s).commissions.changes,[]);
});

test('客户重用、已锁月签认、票号冲突或旧凭据异常均不写入半批数据',()=>{
  const s=priorLedger();assert.deepEqual(addHistoryFinance(s,[]),new Map());
  const rows=insert(s,7),duplicate=addHistoryFinance(structuredClone(s),rows).get(rows[4].no).invoiceNo;
  for(const [change,error] of [
    [(store,orders)=>{orders[0].customerId='manual';},/编号冲突/],
    [(store,orders)=>{orders[0].sign.signedAt='2026-11-02';},/签认/],
    [store=>{store.invoiceDocs[0].invNo=duplicate;},/发票号码冲突/],
    [store=>{store.payments[0].amount=5000;},/已结凭据/],
    [store=>{store.financeJournal[0].requestId='history-approve-2025-10';},/请求编号/]
  ]){
    const [copy,batch]=structuredClone([s,rows]);change(copy,batch);
    const before=structuredClone(copy);
    assert.throws(()=>addHistoryFinance(copy,batch),error);assert.deepEqual(copy,before);
  }
});
