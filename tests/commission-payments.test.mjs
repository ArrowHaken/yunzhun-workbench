import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {book,record} from '../yunzhun-staff-desk/finance.mjs';
import {myCommissions,monthSummary} from '../yunzhun-staff-desk/commissions.mjs';
import {demo,monthlyFixtures} from './preview.mjs';

const staff={role:'staff',id:'finance-a',name:'经办甲',canWriteFinance:true};
const now=new Date('2027-01-04T16:15:00Z'),today='2027-01-05';
const source=s=>s.orders.map(o=>({orderId:o.id,sales:o.data.salesname}));
const read=s=>book(s,source(s));
const items=s=>read(s).commissions.items;
const current=s=>items(s).filter(r=>r.month!=='2026-11');
function fixture(){
  const s=monthlyFixtures();
  s.payments[2].at='2027-01-02';s.orders[1].salesId='sales-demo-b';
  return s;
}
function write(s,operation,rows,extra={},viewer=staff){
  return record(s,source,'review',{operation,ids:rows.map(r=>r.id),requestId:`review-payment-${s.financeRevision}`,
    revision:s.financeRevision,...extra},viewer,now);
}

test('跨月暂缓、恢复、确认是同一事务，预付只在确认时实际抵扣；旧锁不可绕过',()=>{
  const s=fixture(),rows=current(s),prior=items(s).find(r=>r.month==='2026-11');
  assert.deepEqual(new Set(rows.map(r=>r.month)),new Set(['2026-12','2027-01']));
  const initial=structuredClone(s);
  assert.throws(()=>write(s,'approve',rows.concat(prior)),/锁账/);
  assert.throws(()=>write(s,'approve',rows,{month:'2026-12'}),/变化/);
  assert.throws(()=>write(s,'lock',rows),/所属月/);
  assert.throws(()=>write(s,'approve',rows,{paidAt:today}),/分开/);
  assert.throws(()=>write(s,'approve',rows,{revision:0}),/更新/);
  assert.deepEqual(s,initial);
  write(s,'hold',rows,{reason:'核对两期凭据'});
  assert.ok(current(s).every(r=>r.status==='held'));assert.equal(read(s).totals.reserved,20000);
  assert.throws(()=>write(s,'approve',rows),/状态/);assert.equal(s.advanceDeductions.length,0);
  write(s,'release',rows);write(s,'approve',rows);
  assert.equal(s.advanceDeductions.length,2);assert.equal(read(s).totals.advanceBalance,10000);
  assert.ok(current(s).every(r=>r.status==='confirmed' && r.paidAt===''));
  assert.equal(s.financeJournal.at(-1).reviewLines.filter(l=>l.priorId).length,2);
  assert.throws(()=>write(s,'lock',current(s).filter(r=>r.month==='2027-01'),{month:'2027-01'}),/结束/);
  assert.deepEqual(s.commissionLocks,initial.commissionLocks);
});

test('已确认后跨月批量登记，只追加发放凭据；重试幂等，不能重复发放或更改已核金额',()=>{
  const s=fixture();write(s,'approve',current(s));
  const rows=current(s),before=structuredClone(s),totals=read(s).totals;
  const input={paidAt:today,reason:'银行批次 017',requestId:'bulk-paid-001',revision:s.financeRevision,by:'伪造',amount:100};
  const first=write(s,'pay',rows,input),paid=current(s);
  assert.ok(paid.every(r=>r.status==='confirmed' && r.paidAt===today && r.paidBy===staff.name && r.payBatchId===first.id));
  assert.equal(monthSummary(paid).reduce((n,r)=>n+r.paid,0),4320);
  assert.equal(read(s).commissions.history.at(-1).count,4);
  for(const k of ['commissionReviews','commissionLocks','advanceDeductions','payments','advances','orders'])assert.deepEqual(s[k],before[k]);
  assert.deepEqual(read(s).totals,totals);
  assert.deepEqual(write(s,'pay',[...rows].reverse(),input),{id:first.id,replayed:true});
  assert.throws(()=>write(s,'pay',rows,{...input,reason:'不同凭据'}),/请求编号/);
  assert.throws(()=>write(s,'pay',rows,{...input},{...staff,id:'finance-b'}),/请求编号/);
  assert.throws(()=>write(s,'pay',items(s),{paidAt:today}),/重复/);
  assert.equal(s.financeJournal.length,before.financeJournal.length+1);
  const restored=JSON.parse(JSON.stringify(s));
  assert.throws(()=>write(restored,'pay',rows,{paidAt:today}),/重复/);
  const mine=myCommissions(read(restored).commissions,'sales-demo-b');
  assert.equal(mine.length,1);assert.equal(mine[0].paidAt,today);assert.equal(mine[0].status,'confirmed');
  assert.doesNotMatch(JSON.stringify(mine),/finance-a|银行批次|payNote|paidBy|payBatchId|customerId|salesId|userId/);
});

test('发放与锁账独立，已锁的历史确认可追加登记，旧审核与锁账仍不可变',()=>{
  const s=monthlyFixtures(),prior=items(s).filter(r=>r.month==='2026-11');
  for(const j of s.financeJournal)delete j.reviewLines;
  const before=structuredClone(s);
  write(s,'pay',prior,{paidAt:'2026-12-06'});
  assert.deepEqual(s.commissionReviews,before.commissionReviews);assert.deepEqual(s.commissionLocks,before.commissionLocks);
  assert.throws(()=>write(s,'hold',prior,{reason:'改历史'}),/锁账/);
  write(s,'approve',current(s));write(s,'pay',current(s).slice(0,1),{paidAt:today});
  write(s,'lock',current(s),{month:'2026-12'});
  assert.equal(items(s).filter(r=>r.paidAt).length,2);assert.equal(read(s).commissions.changes.length,0);
});

test('拒绝无权限、重复编号、未审核、过期、日期异常、未来业务和已核记录差异；整批不落账',()=>{
  const s=fixture();s.orders[0].salesId='';
  const blocked=items(s).find(r=>r.status==='blocked');
  assert.equal(blocked.reason,'待核对销售归属');
  const ready=current(s).filter(r=>r.status==='pending');
  assert.throws(()=>write(s,'approve',ready.concat(blocked)),/状态/);
  write(s,'approve',ready);const paidRows=current(s).filter(r=>r.status==='confirmed');
  const before=structuredClone(s);
  for(const paidAt of ['',null,'2026-02-30','2027-01-05T00:00:00Z','2027-01-04','2027-01-06'])
    assert.throws(()=>write(s,'pay',paidRows,{paidAt}),/发放日期/);
  assert.throws(()=>write(s,'pay',paidRows.concat(blocked),{paidAt:today}),/已确认/);
  assert.throws(()=>write(s,'pay',paidRows.concat(paidRows),{paidAt:today}),/明细/);
  assert.throws(()=>write(s,'pay',paidRows,{paidAt:today,revision:0}),/更新/);
  assert.throws(()=>write(s,'pay',paidRows,{paidAt:today},{...staff,canWriteFinance:false}),/权限/);
  assert.deepEqual(s,before);
  s.payments[2].amount=50000;assert.throws(()=>write(s,'pay',paidRows,{paidAt:today}),/凭据/);
  const future=fixture();future.payments[2].at='2027-01-06';
  assert.throws(()=>write(future,'approve',current(future)),/日期/);assert.equal(future.advanceDeductions.length,0);
});

test('确认后新增疑点暂不能发放，同一批不部分登记，核对完成后仍用原快照',()=>{
  const s=fixture();write(s,'approve',current(s));
  const before=structuredClone(s.commissionReviews),rows=current(s);
  s.customers[1].pending=true;
  assert.equal(current(s).find(r=>r.salesId==='sales-demo-b').paymentIssue,'客户档案待核对');
  assert.throws(()=>write(s,'pay',rows,{paidAt:today}),/待核对/);
  assert.ok(items(s).every(r=>!r.paidAt));delete s.customers[1].pending;
  s.orders[0].labDateReview={reason:'入库日冲突'};
  assert.throws(()=>write(s,'pay',rows,{paidAt:today}),/待核对/);
  delete s.orders[0].labDateReview;write(s,'pay',rows,{paidAt:today});
  assert.ok(current(s).every(r=>r.paidAt===today));assert.deepEqual(s.commissionReviews,before);
});

test('隔离 HTTP：销售仅见本人发放日，导出按筛选明细及月份切分批次记录，保留旧月结路由',async t=>{
  let s=fixture();
  const server=demo({monthly:true,persistence:{readStore:()=>s,writeStore:v=>{s=v;},serial:fn=>fn()}}).listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
  const api=(role,path,data)=>fetch(`http://127.0.0.1:${server.address().port}/${role}/api/settlement/${path}`,
    data?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}:{});
  const ledger=async()=>await (await api('staff','commissions')).json();
  for(const role of ['sales','customer'])for(const path of ['commissions.xlsx','review'])assert.equal((await api(role,path,{operation:'pay'})).status,403);
  for(const operation of ['approve','pay']){
    const {items,revision}=await ledger();
    const r=await api('staff','review',{operation,revision,requestId:'paid-http-'+operation,ids:items.filter(r=>r.month!=='2026-11').map(r=>r.id),
      ...(operation==='pay'?{paidAt:today,reason:'回单编号 A'}:{})});
    assert.equal(r.status,200,await r.text());
  }
  const mine=await (await api('sales','mine')).json();
  assert.equal(mine.items.filter(r=>r.paidAt===today).length,3);assert.ok(mine.items.some(r=>r.locked && r.paidAt===''));
  const {items:rows,revision,operator}=await ledger();
  const ids=rows.filter(r=>r.kind==='advance').map(r=>r.id);
  const ExcelJS=createRequire(import.meta.url)('exceljs');
  const load=async response=>{
    assert.equal(response.status,200);const wb=new ExcelJS.Workbook();await wb.xlsx.load(Buffer.from(await response.arrayBuffer()));return wb.worksheets;
  };
  const cell=(ws,n,key)=>ws.getRow(n).getCell(ws.getRow(1).values.indexOf(key)).value;
  const [totals,detail,history]=await load(await api('staff','commissions.xlsx',{ids,revision}));
  assert.equal(cell(totals,2,'已发放'),820);assert.equal(detail.rowCount,3);assert.equal(cell(detail,2,'发放登记人'),operator);
  assert.equal(cell(detail,2,'发放日期'),today);assert.equal(cell(detail,2,'发放凭据或备注'),'回单编号 A');
  assert.equal(cell(history,3,'笔数'),2);assert.equal(cell(history,3,'提成金额'),820);
  const [,,monthly]=await load(await api('staff','commissions/2026-12.xlsx'));
  assert.equal(cell(monthly,3,'笔数'),3);assert.equal(cell(monthly,3,'提成金额'),2920);
  for(const bad of [{ids,revision:0},{ids:[...ids,...ids],revision}])assert.equal((await api('staff','commissions.xlsx',bad)).status,409);
});
