import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {book,record} from '../yunzhun-staff-desk/finance.mjs';
import {monthSummary,myCommissions} from '../yunzhun-staff-desk/commissions.mjs';
import {demo,monthlyFixtures} from './preview.mjs';
import {recordOperationStarts} from '../yunzhun-light-oa/order-record.mjs';
import {syncOrderRecords} from '../yunzhun-staff-desk/handoff.mjs';

const staff={id:'staff',name:'月结内勤',role:'staff',canWriteFinance:true};
const source=s=>s.orders.map(o=>({orderId:o.id,sales:o.data.salesname})).concat(s.extra || []);
const ledger=s=>book(s,source(s));
const december=s=>ledger(s).commissions.items.filter(r=>r.month==='2026-12');
const date=new Date('2027-01-04T17:10:00Z');
const review=(s,op,rows,other={})=>record(s,source,'review',{month:'2026-12',operation:op,ids:rows.map(r=>r.id),
  revision:s.financeRevision,requestId:`review-${s.financeRevision}`,...other},staff,date);

test('普通回款直接销账，预付款签名后仅预计；跨年复核一次完成，所属月不变',()=>{
  const s=monthlyFixtures(),before=ledger(s),items=december(s);
  assert.deepEqual([before.totals.received,before.totals.paid,before.totals.advanceBalance,before.totals.commission],[152000,122000,30000,300]);
  assert.deepEqual(items.map(r=>[r.amount,r.rate,r.estimate]),[[60000,3.5,2100],[56000,2.5,1400],[12000,3.5,420],[8000,5,400]]);
  assert.ok(items.every(r=>r.status==='pending'));
  assert.ok(before.allocations.filter(a=>a.month==='2026-12').every(a=>a.commission===null));
  assert.deepEqual([monthSummary(items)[0].base,monthSummary(items)[0].estimated],[136000,4320]);
  review(s,'approve',items);
  const b=ledger(s),all=december(s),r=monthSummary(all)[0];
  assert.deepEqual([r.confirmed,r.ordinary,r.advance,r.pending],[4320,3500,820,0]);
  assert.deepEqual([b.totals.received,b.totals.paid,b.totals.advanceBalance,b.totals.commission],[152000,142000,10000,4620]);
  assert.equal(s.advanceDeductions.length,2);assert.ok(s.advanceDeductions.every(d=>d.at==='2027-01-05'));
  assert.ok(all.every(r=>r.status==='confirmed' && r.by===staff.name));
  assert.throws(()=>review(s,'approve',items));assert.throws(()=>review(s,'approve',all));
  assert.equal(s.advanceDeductions.length,2);
});

test('收样草稿不计提，首次提交入库日后重算，后续样本不覆盖已确认凭据',()=>{
  const store=monthlyFixtures(),o=store.orders[0],id='linked-order';
  delete o.actualStartedAt;
  let lab={rev:0,ORDERS:[{id,no:o.no,customerId:o.customerId,salesId:o.salesId,sourceOrderId:o.id}],
    SAMPLES:['a','b','c'].map(sid=>({id:sid,oid:id,st:{}})),D:{}};
  const submit=(days,submitted=true)=>{
    const next=structuredClone(lab);next.rev++;
    for(const [sid,indate] of Object.entries(days)){
      next.D[sid]={recv:{indate}};
      if(submitted)next.SAMPLES.find(s=>s.id===sid).st.recv={state:'已提交'};
    }
    lab=recordOperationStarts(lab,next,{ok:true,id:'operator'},date);
    return syncOrderRecords(store,lab);
  };
  const others=()=>december(store).filter(r=>r.orderId!==o.id),prior=others();
  assert.equal(submit({a:'2026-12-05'},false),false);
  assert.equal(december(store).some(r=>r.orderId===o.id),false);
  assert.equal(ledger(store).entries.find(e=>e.id==='HK-1218').amount,60000);
  assert.equal(submit({a:'2026-12-05',b:'2026-11-15'}),true);
  const earlier=december(store).find(r=>r.orderId===o.id);
  assert.deepEqual([earlier.actualStartedAt,earlier.rate,earlier.estimate],['2026-11-15',2.5,1500]);
  review(store,'approve',[earlier]);
  const confirmed=december(store).find(r=>r.orderId===o.id);
  assert.equal(confirmed.status,'confirmed');assert.equal(submit({c:'2026-09-01'}),false);
  assert.deepEqual(december(store).find(r=>r.orderId===o.id),confirmed);
  assert.equal(store.orders[0].startEvidence.source,'receipt');
  assert.deepEqual(others(),prior);
});

test('预付和普通款按正式签认与入库准入，单独的纯生信服务无需收样',()=>{
  const s=monthlyFixtures();delete s.orders[2].actualStartedAt;delete s.orders[3].actualStartedAt;
  const list=()=>december(s).map(r=>r.orderId);
  assert.ok(!list().includes(s.orders[2].id));assert.ok(list().includes(s.orders[3].id));
  s.orders[2].actualStartedAt='2026-12-16';assert.ok(list().includes(s.orders[2].id));
  s.orders[2].sign=null;assert.ok(!list().includes(s.orders[2].id));
  s.orders[3].sign.revokedAt='2026-12-31';assert.ok(!list().includes(s.orders[3].id));
});

test('同一单满月当天与次日分笔到账，分别进月审并按各自费率确认',()=>{
  const s=monthlyFixtures();
  s.orders[0].actualStartedAt='2026-11-18';
  s.payments[1].amount=20000;
  s.payments.push({...s.payments[1],id:'HK-1219',at:'2026-12-19',amount:40000});
  const receipts=()=>december(s).filter(r=>r.projectId===s.orders[0].id);
  const items=receipts();
  assert.deepEqual(items.map(r=>[r.status,r.rate,r.estimate]),[['pending',3.5,700],['pending',2.5,1000]]);
  assert.equal(monthSummary(items)[0].confirmed,0);
  review(s,'approve',items);
  assert.equal(monthSummary(receipts())[0].confirmed,1700);
  assert.equal(ledger(s).rows.find(r=>r.id===s.orders[0].id).commission,1700);
});

test('余额按各自签名日预留，暂缓不释放；追加项不能借主单签名，晚到预付款不抵老欠款',()=>{
  const s=monthlyFixtures();s.advances[0].amount=15000;
  s.advances.push({...s.advances[0],at:'2026-12-31',id:'late',amount:30000});
  const extra={orderId:'PO-1228-01',rowKey:'extra-fee',isExtra:true,includedInParent:false,separatelySigned:true,signedAmount:4000,serviceType:'追加'};
  s.extra=[extra];
  assert.equal(ledger(s).rows.some(r=>r.id===extra.rowKey),false);
  const rows=december(s).filter(r=>r.kind==='advance');
  assert.deepEqual(rows.map(r=>r.amount),[12000,3000]);
  assert.throws(()=>review(s,'hold',[rows[0]]),/原因/);
  review(s,'hold',[rows[0]],{reason:'复核纸质单'});
  assert.throws(()=>review(s,'approve',rows),/状态/);assert.equal(s.advanceDeductions.length,0);
  review(s,'approve',[rows[1]]);assert.equal(ledger(s).totals.advanceBalance,42000);
  assert.equal(december(s).find(r=>r.status==='held').amount,12000);
  review(s,'release',[rows[0]]);review(s,'approve',[rows[0]]);
  const b=ledger(s);assert.equal(b.totals.advanceBalance,30000);assert.equal(b.totals.tailUnpaid,5000);
  assert.equal(b.commissions.history.find(h=>h.action==='暂缓').reason,'复核纸质单');
  extra.signedSnapshot={signedAt:'2027-01-02',signNo:'EX-1',total:4000};
  const own=ledger(s).commissions.items.find(r=>r.projectId==='extra-fee');
  assert.deepEqual([own.signNo,own.month,own.amount,own.entryId],['EX-1','2027-01',4000,'late']);
  extra.revokedAt='2027-01-03';assert.equal(ledger(s).commissions.items.some(r=>r.projectId==='extra-fee'),false);
});

test('缺日期和销售归属不能确认；审核只认服务器重算的凭据版本',()=>{
  const s=monthlyFixtures(),rows=december(s);
  s.orders[0].actualStartedAt='';s.orders[1].salesId='';
  const now=december(s);assert.equal(now.some(r=>r.orderId===s.orders[0].id),false);
  assert.equal(now[0].status,'blocked');assert.throws(()=>review(s,'approve',now),/状态/);
  assert.throws(()=>review(s,'approve',rows),/变化/);
  assert.equal(ledger(s).totals.advanceBalance,30000);
  assert.equal(myCommissions(ledger(s).commissions,'').length,0);
});

test('整月全部审核后才可锁账，变更历史分摊不能暗改已确认提成',()=>{
  const s=monthlyFixtures();
  assert.throws(()=>review(s,'lock',december(s)),/未确认/);
  review(s,'approve',december(s));review(s,'lock',december(s));
  assert.equal(ledger(s).commissions.locks['2026-12'].by,staff.name);
  assert.throws(()=>review(s,'approve',december(s)),/锁账/);
  const before=structuredClone(s);
  assert.throws(()=>record(s,source,'payment',{at:'2026-12-11',amount:100,customerId:'C01',revision:s.financeRevision,
    requestId:'backdated-payment'},staff,date),/已确认提成/);
  assert.deepEqual(before,s);
  s.payments[1].amount=50000;
  assert.ok(ledger(s).commissions.changes.length);
  assert.equal(monthSummary(december(s))[0].confirmed,4320);
});

test('同名销售按账户隔离；客户、其他销售、无权限方不能读全账或导出月结',async t=>{
  const s=monthlyFixtures();s.orders[1].salesId='sales-demo-b';
  const mine=myCommissions(ledger(s).commissions,'sales-demo-b');
  assert.equal(mine.length,1);assert.equal(mine[0].customer,'林老师');
  assert.doesNotMatch(JSON.stringify(mine),/entryId|reviewedAt|staff|customerId|salesId|comment/);
  const server=demo({monthly:true}).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const api=(actor,path,options)=>fetch(`${base}/${actor}/api/settlement/${path}`,options);
  for(const actor of ['customer','sales'])for(const path of ['commissions','commissions/2026-12.xlsx','review'])
    assert.equal((await api(actor,path,path==='review'?{method:'POST'}:{})).status,403);
  assert.equal((await api('customer','mine')).status,403);
  assert.deepEqual((await (await api('sales','mine',{headers:{'x-demo-seller':'2'}})).json()).items,[]);
  const data=await (await api('staff','commissions')).json();
  const body={month:'2026-12',operation:'approve',ids:data.items.filter(r=>r.month==='2026-12').map(r=>r.id),revision:data.revision,requestId:'monthly-test'};
  assert.equal((await api('staff','review',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).status,200);
  const report=await api('staff','commissions/2026-12.xlsx');assert.equal(report.status,200);
  const ExcelJS=createRequire(import.meta.url)('exceljs'),wb=new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await report.arrayBuffer()));
  const get=(sheet,index,header)=>sheet.getRow(index).getCell(sheet.getRow(1).values.indexOf(header)).value;
  const [summary,detail,history]=wb.worksheets;
  assert.equal(get(summary,2,'已确认提成'),4320);assert.equal(detail.rowCount,5);
  assert.equal(get(detail,4,'实际抵扣日'),'2027-01-05');assert.equal(get(detail,4,'所属月'),'2026-12');
  assert.equal(get(history,2,'操作'),'确认');assert.equal(get(history,2,'笔数'),4);
});
