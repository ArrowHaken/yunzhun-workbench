import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {book,workbook} from '../yunzhun-staff-desk/finance.mjs';

const ExcelJS=createRequire(import.meta.url)('exceljs');
const customerId='00000000-0000-4000-8000-000000000010';
const label='期初汇总 · 3 单';
function fixture(){
  function order(id,no,at,total,confirmation){
    return {id,no,customerId,at,actualStartedAt:at,salesId:'seller',sign:{signedAt:at,
      snapshot:{orderId:id,orderNo:no,customerId,total,serviceType:'技术服务',...confirmation}}};
  }
  return {customers:[{id:customerId,name:'测试客户',company:'示例单位',companyId:'unit'}],
    orders:[order('old','PO-1201-03','2026-12-01',200,{confirmationNo:'历史确认-03'}),
      {...order('new','PO-20261204-09','2026-12-04',300,{signNo:'QR-009'}),legacyNo:'PO-1204-09'}],
    openingBalances:[{id:'opening-id',customerId,at:'2026-11-30',count:3,amount:150,paid:40,issued:50,advance:0,note:'旧账 A01 至 A03'}],
    payments:[{id:'receipt',customerId,at:'2026-12-05',amount:160}],
    invoiceDocs:[{id:'invoice',customerId,at:'2026-12-06',amount:370}]};
}
const ledger=s=>book(s,s.orders.map(o=>({orderId:o.id,no:'非原单编号'})));

test('期初与逐笔签单分别标识，原始编号、分配、待核、提成和单数不串用',()=>{
  const s=fixture(),before=structuredClone(s),b=ledger(s);
  const [current,history,opening]=b.rows;
  assert.deepEqual([current.no,current.signNo,current.legacyNo],['PO-20261204-09','QR-009','PO-1204-09']);
  assert.deepEqual([history.no,history.signNo],['PO-1201-03','历史确认-03']);
  assert.deepEqual([opening.rowKey,opening.openingLabel,opening.openingCount,opening.remark],['opening-id',label,3,'旧账 A01 至 A03']);
  assert.ok(!opening.no && !opening.signNo);
  assert.ok(!JSON.stringify(b).includes('期初-'+customerId));
  assert.deepEqual(b.review.map(r=>r.ref),[label+' / receipt']);
  assert.deepEqual(b.allocations.map(a=>[a.projectId,a.amount,a.openingLabel || a.no,a.signNo]),[
    ['opening-id',110,label,undefined],['old',50,'PO-1201-03','历史确认-03'],
    ['opening-id',100,label,undefined],['old',200,'PO-1201-03','历史确认-03'],['new',70,'PO-20261204-09','QR-009']]);
  assert.deepEqual(b.commissions.items.map(r=>[r.no,r.signNo,r.amount]),[['PO-1201-03','历史确认-03',50]]);
  assert.deepEqual([b.clients[0].count,b.companies[0].count,b.totals.actualIncome,b.totals.paid,b.totals.received,
    b.totals.tailUnpaid,b.totals.issued],[5,5,650,200,160,450,420]);
  assert.deepEqual(s,before);
});

test('历史自定义单号和签认记录原样保留，缺号不拿内部 ID、旧号或日期拼补',()=>{
  const s=fixture(),[old,current]=s.orders;
  old.no=old.sign.snapshot.orderNo='档案/042';
  delete old.sign.snapshot.confirmationNo;
  old.sign.no='回签-018';
  delete current.no;
  delete current.sign.snapshot.orderNo;
  delete current.sign.snapshot.signNo;
  const [missing,history]=ledger(s).rows;
  assert.deepEqual([history.no,history.signNo],['档案/042','回签-018']);
  assert.deepEqual([missing.orderId,missing.no,missing.signNo],['new','','']);
});

test('同日旧账维持原分配顺序，纯余额期初不虚增订单',()=>{
  const s=fixture(),opening=s.openingBalances[0];
  opening.at=s.orders[0].at;
  assert.deepEqual(ledger(s).allocations.map(a=>[a.projectId,a.amount]),[['old',160],['old',200],['opening-id',100],['new',70]]);
  Object.assign(opening,{count:0,amount:0,paid:0,issued:0,advance:80});
  const b=ledger({...s,orders:[],payments:[],invoiceDocs:[]});
  assert.deepEqual([b.rows[0].openingLabel,b.clients[0].count,b.totals.advanceBalance,b.totals.received],['期初汇总 · 0 单',0,80,0]);
});

test('全账和筛选项目 Excel：单号列只含原单，期初另列摘要，保留历史备注与真实确认单号',async()=>{
  const b=ledger(fixture());
  for(const filtered of [false,true]){
    const wb=new ExcelJS.Workbook();
    await wb.xlsx.load(await workbook(filtered?{rows:b.rows.slice(1)}:b,ExcelJS,filtered));
    for(const ws of wb.worksheets)ws.eachRow(row=>assert.ok(!row.values.join(' ').includes('期初-'+customerId)));
    function values(name,...fields){
      const ws=wb.getWorksheet(name),head=ws.getRow(1).values;
      return ws.getRows(2,ws.rowCount-1).map(row=>fields.map(k=>row.getCell(head.indexOf(k)).value));
    }
    const projects=values('项目表','订单号','确认单号','期初摘要','历史订单数','备注');
    assert.equal(projects.length,filtered?2:3);
    assert.deepEqual(projects.at(-1),[null,null,label,3,'旧账 A01 至 A03']);
    assert.deepEqual(projects.at(-2).slice(0,3),['PO-1201-03','历史确认-03',null]);
    if(filtered){assert.equal(wb.worksheets.length,1);continue;}
    assert.deepEqual(projects[0].slice(0,3),['PO-20261204-09','QR-009',null]);
    const parts=values('分配与提成','订单号','确认单号','期初摘要');
    assert.deepEqual(parts.filter(r=>r[2]),[[null,null,label],[null,null,label]]);
    assert.deepEqual(parts.at(-1),['PO-20261204-09','QR-009',null]);
    assert.deepEqual(values('待核','凭据'),[[label+' / receipt']]);
  }
});
