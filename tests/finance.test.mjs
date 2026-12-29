import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {businessDate,fen,settle} from '../yunzhun-staff-desk/settlement.mjs';
import {book,record,workbook,financeAlerts,customerBalance} from '../yunzhun-staff-desk/finance.mjs';
import {openingTemplate,readOpening} from '../yunzhun-staff-desk/opening.mjs';

const row={orderId:'o1',no:'PO-1',date:'2025-01-01',customerId:'a',signed:true,signedAmount:30000,
  serviceType:'标准服务',actualStartedAt:'2025-01-01',discount:2000,discountReason:'协议减款'};
const payment={id:'p',kind:'payment',customerId:'a',amount:10000,at:'2025-01-20'};
const invoice={...payment,id:'i',kind:'invoice',amount:20000};
const customers=[{id:'a',company:'测试甲',name:'同名'},{id:'b',company:'测试乙',name:'同名'}];
const viewer={id:'employee-1',name:'测试财务',canWriteFinance:true};
const source=()=>[row];
const store=()=>({customers,orders:[{id:'o1',customerId:'a',salesId:'sales-1',at:row.date,no:row.no,actualStartedAt:row.actualStartedAt,
  sign:{signedAt:row.date,snapshot:{total:30000}}}],payments:[],invoiceDocs:[],projects:{}});
const post=(s,action,data,who=viewer)=>record(s,source,action,{revision:s.financeRevision || 0,customerId:'a',
  at:'2025-01-10',amount:10000,requestId:`request-${s.financeRevision || 0}`,...data},who,new Date('2026-12-22'));

test('只给已签项目分票款，先减款；不按客户姓名合并',()=>{
  const result=settle({customers,rows:[row,{...row,signed:false,orderId:'before',date:'2024-01-01'},
    {...row,customerId:'b',orderId:'other'}],entries:[payment,invoice]});
  const a=result.clients.find(c=>c.customerId==='a');
  assert.deepEqual([a.actualIncome,a.uninvoiced,a.tailUnpaid,a.invoicedUnpaid,a.commission],[28000,8000,18000,10000,350]);
  assert.equal(result.clients.find(c=>c.customerId==='b').paid,0);
  assert.equal(result.rows.length,2);
});

test('两张确认单分次使用同一预付，到账只计一次，重放不重复扣款',()=>{
  const s=store();s.orders[0].sign={signedAt:'2025-01-11',snapshot:{total:5000}};
  s.orders.push({...s.orders[0],id:'o2',no:'PO-2',sign:{signedAt:'2025-01-12',snapshot:{total:2000}}});
  const source=()=>[row,{...row,orderId:'o2',discount:0}];
  post(s,'advance',{});
  const read=()=>book(s,source());
  assert.equal(read().totals.commission,0);
  assert.equal(read().totals.paid,0);
  const approve=data=>record(s,source,'review',data,viewer,new Date('2025-04-05'));
  const [a,b2]=read().commissions.items;
  const data={operation:'approve',month:'2025-01',ids:[a.id],requestId:'deduction-1',revision:1};
  const first=approve(data);
  assert.equal(read().totals.commission,105);
  assert.equal(approve(data).id,first.id);
  assert.throws(()=>approve({...data,ids:[b2.id]}),/已被使用/);
  approve({...data,revision:2,ids:[b2.id],requestId:'deduction-2'});
  const b=read();
  assert.deepEqual(b.allocations.map(x=>x.commission),[105,70]);
  assert.deepEqual([b.totals.received,b.totals.advanceBalance,b.totals.advanceUsed,b.totals.commission],[10000,5000,5000,175]);
  assert.equal(b.entries.length,1);
  assert.equal(b.allocations[1].at,'2025-04-05');
});

test('直接抵扣、改写待扣金额、过期版本和未授权均不能绕过月审',()=>{
  const s=store();s.orders[0].sign.signedAt='2025-01-20';
  const p=post(s,'advance',{}), d={paymentId:p.id,projectId:'o1'};
  const original=structuredClone(s);
  const ids=book(s,source()).commissions.items.map(r=>r.id),body={ids,operation:'approve',month:'2025-01'};
  assert.throws(()=>post(s,'deduction',d),/统一审核/);
  for(const bad of [{month:'2025-02'},{revision:0},{ids:[...ids,...ids]},{ids:[]},{ids:['0'.repeat(64)]}])
    assert.throws(()=>post(s,'review',{...body,...bad}));
  assert.throws(()=>post(s,'review',body,{id:'other'}),/无财务写入权限/);
  assert.deepEqual(s,original);
  post(s,'payment',{amount:27000,at:'2025-01-21'});
  assert.equal(book(s,source()).totals.converted,9000);
  assert.throws(()=>post(s,'review',{...body,revision:1}),/账目已更新/);
  post(s,'review',{...body,amount:99999,customerId:'b',ids:book(s,source()).commissions.items.filter(r=>r.kind==='advance').map(r=>r.id)});
  assert.deepEqual([s.advanceDeductions[0].amount,s.advanceDeductions[0].customerId],[10000,'a']);
  assert.equal(book(s,source()).totals.availableAdvance,9000);
});

test('升级后重试旧版的到账请求只返回原凭据，金额、经办人和非空关联仍须一致',()=>{
  const s=store(),request={requestId:'before-monthly',revision:0};
  const first=post(s,'advance',request);
  s.financeJournal[0].command.paymentId='';
  const snapshot=structuredClone(s);
  assert.deepEqual(post(s,'advance',request),{id:first.id,replayed:true});
  assert.throws(()=>post(s,'advance',{...request,amount:9999}),/已被使用/);
  assert.throws(()=>post(s,'advance',request,{...viewer,id:'other'}),/已被使用/);
  assert.deepEqual(s,snapshot);
  s.financeJournal[0].command.paymentId='linked';
  assert.throws(()=>post(s,'advance',request),/已被使用/);
});

test('同日同额不合并，同一凭证去重，双入口旧账单列待核',()=>{
  const b=settle({rows:[row],entries:[payment,{...payment,id:'p2'},
    {...payment,id:'cash3',receiptId:'bank'},{...payment,id:'cash4',receiptId:'bank'},
    {...payment,id:'old',legacy:true},{...invoice,amount:38000}]});
  assert.deepEqual([b.totals.received,b.totals.unassigned,b.totals.converted,b.totals.advanceBalance,b.totals.preissued],[30000,0,2000,2000,10000]);
  assert.match(b.review[0].reason,/疑似重复/);
});

test('开票须匹配客户及两类合同，自动建约须由宿主明确开放，重复提交不重复开票',()=>{
  const s=store();s.contracts=[{id:'a1',customerId:'a'},{id:'a2',customerId:'a'},{id:'b1',customerId:'b'}];
  s.invoiceContracts=[{id:'ic',customerId:'a',contractIds:['a1'],title:'甲',no:'IC-1'}];
  const body={contractId:'a1',invoiceContractId:'ic',invNo:'demo-invoice',amount:'705.25',requestId:'inv-0001',revision:0};
  const original=structuredClone(s);
  assert.throws(()=>post(s,'invoice',{...body,contractId:'b1'}),/客户不匹配/);
  assert.throws(()=>post(s,'invoice',{...body,contractId:'a2'}),/约价不匹配/);
  assert.throws(()=>post(s,'invoice',{...body,invoiceContractId:'',autoInvoiceContract:true}),/先选择/);
  assert.throws(()=>post(s,'invoice',{...body,revision:1}),/账目已更新/);
  assert.deepEqual(s,original);
  const saved=post(s,'invoice',body);
  assert.equal(post(s,'invoice',body).id,saved.id);
  s.invoiceContracts[0].title='后续修改';
  assert.equal(s.invoiceDocs[0].invoiceContractSnapshot.title,'甲');
  assert.equal(s.invoiceDocs.length,1);assert.equal(s.financeRevision,1);
  assert.equal(book(s,source()).totals.issued,705.25);
});

test('按项目顺序分摊，逐笔取各自开工日，免费、含在主单内或无签署证据的追加不重复计费',()=>{
  const add={...row,rowKey:'o1:extra',signedAmount:6000,discount:0,isExtra:true,separatelySigned:true,
    includedInParent:false,serviceType:'加项',actualStartedAt:'2025-02-15'};
  const b=settle({rows:[add,row,{...add,rowKey:'free',free:true},{...add,rowKey:'inside',includedInParent:true},
    {...add,rowKey:'not-signed',separatelySigned:false},{...row,orderId:'plan',signedAmount:null,qtySource:'plan'}],
    entries:[{...payment,at:'2025-02-20',amount:30000}]});
  assert.equal(b.totals.actualIncome,34000);
  assert.deepEqual(b.allocations.map(a=>[a.amount,a.rate]),[[28000,2.5],[2000,3.5]]);
  assert.equal(b.totals.commission,770);
  assert.equal(b.review.length,2);
  assert.deepEqual(b.groups.map(g=>g.paid),[28000,2000]);
});

const rate=(at,r={})=>settle({rows:[{...row,...r}],entries:[{...payment,at}]}).allocations[0].rate;

test('五档比例、纯生信和混合服务，缺开工日、早于开工日和原方案不猜费率',()=>{
  assert.deepEqual(['2025-01-25','2025-02-08','2025-04-15','2025-09-01','2026-02-01'].map(at=>rate(at)),[3.5,2.5,1.5,1,0.5]);
  assert.equal(rate('2025-02-08',{serviceType:'纯生信'}),5);
  assert.equal(rate('2025-02-08',{serviceType:'生信分析',mixed:true}),2.5);
  assert.equal(rate('2025-02-08',{actualStartedAt:''}),null);
  assert.equal(rate('2024-12-31',{actualStartedAt:'2024-12-01'}),null);
  assert.equal(rate('2025-04-30',{actualStartedAt:'2025-05-01'}),null);
  assert.equal(businessDate('2024-12-31T16:00:01Z'),'2025-01-01');
});

test('普通回款满 1、3、6、12 个自然月当天仍按原档，次日降档',()=>{
  const dates=['2025-02-15','2025-02-16','2025-04-15','2025-04-16',
    '2025-07-15','2025-07-16','2026-01-15','2026-01-16'];
  assert.deepEqual(dates.map(at=>rate(at,{actualStartedAt:'2025-01-15'})),[3.5,2.5,2.5,1.5,1.5,1,1,0.5]);
  assert.equal(rate('2025-06-30',{actualStartedAt:'2025-01-01'}),1.5);
  assert.equal(rate('2025-06-01',{actualStartedAt:'2025-05-01'}),3.5);
});

test('各档独立按开工日对齐，短月取月末，到账日期按北京时间计算',()=>{
  for(const [actualStartedAt,at,expected] of [
    ['2025-01-31','2025-02-28T15:59:59Z',3.5],['2025-01-31','2025-02-28T16:00:00Z',2.5],
    ['2025-01-31','2025-04-30',2.5],['2025-01-31','2025-05-01',1.5],
    ['2025-01-31','2025-07-31',1.5],['2025-01-31','2025-08-01',1],
    ['2028-01-31','2028-02-29',3.5],['2028-01-31','2028-03-01',2.5],
    ['2028-02-29','2029-02-28',1],['2028-02-29','2029-03-01',0.5],
    ['2027-03-01','2028-03-01',1],['2027-03-01','2028-03-02',0.5]
  ]) assert.equal(rate(at,{actualStartedAt}),expected,`${actualStartedAt} 至 ${at}`);
});

test('原单拆成多个展示行不能重复收款，独立收费项不沿用主单开工日',()=>{
  const s=store();s.payments=[{...payment,amount:31000}];
  const split=book(s,[{...row,rowKey:'line-one'},{...row,rowKey:'line-two'}]);
  assert.equal(split.totals.actualIncome,0);assert.equal(split.totals.unassigned,31000);
  assert.equal(split.review.filter(item=>item.reason.includes('签认主单')).length,2);
  assert.match(split.review.at(-1).reason,/暂不计入可用余额/);
  const b=book(s,[row,{...row,rowKey:'add',isExtra:true,separatelySigned:true,includedInParent:false,
    discount:0,signedAmount:3000,signedAt:'2025-01-12',actualStartedAt:null}]);
  assert.equal(b.totals.actualIncome,31000);
  assert.deepEqual(b.allocations.map(a=>[a.projectId,a.amount,a.rate]),[['o1',28000,3.5],['add',3000,null]]);
  assert.equal(b.allocations.find(a=>a.projectId==='add').reason,'待入库');
});

test('跨年按每笔收款选方案，预付款跨方案待核',()=>{
  const r={...row,actualStartedAt:'2024-12-15',date:'2024-12-01',signedAmount:50000};
  const b=settle({rows:[r],entries:[{...payment,id:'old',at:'2024-12-31'},
    {...payment,id:'new',at:'2025-01-05'},{...payment,id:'new2',amount:20000,at:'2025-02-15'},
    {...payment,id:'adv',kind:'advance',at:'2024-12-25'}],deductions:[{id:'use',paymentId:'adv',projectId:'o1',
      by:'经手人',at:'2025-01-10',customerId:'a',amount:500}]});
  assert.equal(b.totals.commission,850);
  assert.equal(b.review.length,2);
});

test('签署版本优先于现价，减款必须有原因，保留全部历史和真实操作者',()=>{
  const s=store();
  s.projects.o1={discount:0,discountLog:Array(52).fill({reason:'历史'})};
  assert.throws(()=>post(s,'adjustment',{projectId:'o1',amount:50}),/原因/);
  post(s,'adjustment',{projectId:'o1',amount:50,reason:'变更',by:'非本人'});
  const b=book(s,[{...row,signedAmount:1,contract:100000}]);
  assert.equal(b.totals.actualIncome,29950);
  assert.equal(b.rows[0].discountLog.length,53);
  assert.equal(b.rows[0].discountLog.at(-1).by,viewer.name);
});

test('以分计算，小数逐笔舍入，非法金额不修剪为有效值',()=>{
  assert.equal(fen('0.29'),29);
  for (const value of ['1.001','-1','1e2','',null,'NaN','1,000']) assert.throws(()=>fen(value));
  const b=settle({rows:[row],entries:[{...payment,amount:1}]});
  assert.equal(b.totals.commission,0.04);
});

test('原单、凭据和财务归属不一致时挂待核，不透出无关字段',()=>{
  const s=store();s.contracts=[{id:'ct',customerId:'b'}];
  s.payments.push({...payment,contractId:'ct'});
  const result=book(s,[{...row,privateRemark:'not-for-export',contact:'example',sign:{snapshot:{}}}]);
  assert.equal(result.totals.received,0);assert.equal(result.review.length,1);
  assert.doesNotMatch(JSON.stringify(result),/not-for-export|contact|snapshot/);
  s.orders[0].sign.snapshot.orderId='other';
  assert.equal(book(s,[row]).rows.length,0);
});

test('凭据格式不同仍识别为同一笔；作废流水不影响有效历史款',()=>{
  const b=settle({rows:[row],entries:[{...payment,receiptId:'bank'},
    {...payment,id:'p2',amount:'10000.00',receiptId:' bank ',at:'2025-01-20T08:00:00+08:00'},
    {...payment,id:'old',legacy:true,amount:'10000.00'}]});
  assert.equal(b.totals.received,10000);assert.equal(b.review.length,1);
  assert.equal(settle({rows:[row],entries:[{...payment,voided:true},{...payment,id:'old',legacy:true}]}).totals.received,10000);
});

test('已抵扣部分不能被后续减款冲掉，失败不产生调整历史',()=>{
  const s=store();s.orders[0].sign.signedAt='2025-01-20';post(s,'advance',{amount:9000});
  post(s,'review',{month:'2025-01',operation:'approve',ids:book(s,source()).commissions.items.map(r=>r.id)});
  const before=structuredClone(s);
  assert.throws(()=>post(s,'adjustment',{projectId:'o1',amount:21000.01,reason:'调整'}),/冲突/);
  assert.deepEqual(s,before);
});

test('催款仅计逾期票款净额：预留不催，未到期不催，第三方已代收不再催',()=>{
  const s=store();s.orders[0].sign.signedAt='2025-01-05';s.orders[0].sign.snapshot.total=7000;
  post(s,'advance',{at:'2025-01-02',amount:3000});
  s.invoiceDocs=[{...invoice,id:'i1',at:'2025-01-10',amount:3500},{...invoice,id:'i2',at:'2025-02-12',amount:1500}];
  const reminders=day=>financeAlerts(book(s,source()),day).map(a=>a.amount);
  assert.deepEqual(reminders('2025-02-15'),[500]);assert.deepEqual(reminders('2025-04-01'),[2000]);
  post(s,'payment',{channel:'agency',agent:'代收甲',evidence:'DS-01',at:'2025-04-02',amount:2000});
  assert.deepEqual(reminders('2025-04-03'),[]);
});

test('Excel 回读：总表、项目表、分配和余额与计算结果完全一致',async()=>{
  const ExcelJS=createRequire(import.meta.url)('exceljs');
  const b=settle({rows:[row],entries:[payment,invoice]});
  const wb=new ExcelJS.Workbook();
  await wb.xlsx.load(await workbook(b,ExcelJS));
  assert.equal(wb.worksheets.length,12);
  assert.deepEqual(wb.worksheets.slice(-2).map(x=>x.name),['代收结算票','已开票未回款']);
  for (const ws of wb.worksheets.slice(0,3)) {
    const column=ws.getRow(1).values.indexOf('应收');
    assert.equal(ws.getRow(2).getCell(column).value,b.totals.actualIncome);
  }
});

test('同单位不同客户只汇总不互相抵扣，同名销售按编号隔离，缺单位编号不按名字合并',()=>{
  const cs=['a','b','c','d'].map((id,i)=>({id,name:'同名',company:'同名单位',companyId:i<2?'org1':''}));
  const rows=cs.map(c=>({...row,sales:'同名销售',salesId:'seller-'+c.id,customerId:c.id,orderId:'o-'+c.id}));
  const b=settle({rows,customers:cs,entries:[{...payment,amount:29000}]});
  assert.equal(b.companies.length,3);assert.equal(b.companies[0].actualIncome,56000);
  assert.deepEqual(b.companies[0].customerIds,['a','b']);assert.equal(b.companies[0].availableAdvance,1000);
  assert.equal(b.sellers.length,4);assert.equal(b.sellers[0].commission,980);assert.equal(b.sellers[1].paid,0);
  assert.equal(b.allocations[0].salesId,'seller-a');
});

test('授权后按单改挂，不改签认人或客户；历史票款不自动重排',()=>{
  const s=store();s.customers=s.customers.map(c=>({...c,companyId:'unit'}));
  const admin={...viewer,canReassignFinance:true};
  const b={projectId:'o1',targetId:'b',reason:'同单位经费变更'};
  const original=structuredClone(s.orders);
  assert.throws(()=>post(s,'reassign',b),/无改挂权限/);
  assert.throws(()=>post(s,'reassign',{...b,reason:''},admin),/原因/);
  s.payments.push({...payment,customerId:'b'});
  assert.throws(()=>post(s,'reassign',b,admin),/影响历史/);
  s.payments=[];post(s,'reassign',b,admin);
  let p=book(s,source()).rows[0];
  assert.deepEqual([p.originalCustomerId,p.customerId,p.billingHistory[0].reason],['a','b',b.reason]);
  assert.deepEqual(s.orders,original);
  post(s,'reassign',{...b,customerId:'b',targetId:'a'},admin);
  p=book(s,source()).rows[0];assert.equal(p.billingHistory.length,2);
  post(s,'payment',{amount:100});assert.throws(()=>post(s,'reassign',b,admin),/未分配/);
});

test('首单签字前回款全额留存，之后只预留签认金额，历史单列收款仍兼容',()=>{
  for(const action of ['payment','advance']){
    const s=store();s.orders[0].sign=null;
    const read=()=>book(s,[{orderId:'o1'}]);
    const {id}=post(s,action,{amount:5000});
    const first=read();
    assert.deepEqual([first.totals.availableAdvance,first.totals.actualIncome,first.commissions.items.length],[5000,0,0]);
    assert.equal(first.totals.received,5000);
    if(action==='payment')assert.equal(s.advances,undefined);
    s.orders[0].sign={signedAt:'2025-01-15',snapshot:{total:3200}};
    const next=read();
    assert.deepEqual([next.totals.received,next.totals.reserved,next.totals.availableAdvance,next.totals.tailUnpaid],[5000,3200,1800,0]);
    assert.equal(next.reservations[0].entryId,id);assert.equal(next.entries.length,1);
  }
});

test('签了几单算几单，按订单日从旧到新填，预留部分即使暂缓也不催收',()=>{
  const s=store();s.projects.o1={discount:0};s.orders[0].sign={signedAt:'2025-01-05',snapshot:{total:5000}};
  s.orders.push({...s.orders[0],id:'o2',no:'PO-2',at:'2025-01-02',sign:{signedAt:'2025-01-06',snapshot:{total:4000}}},
    {...s.orders[0],id:'o3',no:'PO-3',sign:null});
  const src=()=>s.orders.slice().reverse().map(o=>({orderId:o.id})),get=()=>book(s,src());
  const write=(action,body)=>record(s,src,action,{revision:s.financeRevision||0,customerId:'a',requestId:'write-test-'+(s.financeRevision||0),...body},viewer);
  write('advance',{amount:3000,at:'2025-01-03'});
  const first=get().rows.find(p=>p.id==='o1');
  assert.deepEqual([get().clients[0].count,first.actualIncome,first.paid,first.reserved,first.tailUnpaid],[2,5000,0,3000,2000]);
  const ids=[get().commissions.items[0].id];write('review',{month:'2025-01',operation:'hold',ids,reason:'核对纸单'});
  write('payment',{amount:2500,at:'2025-01-10'});
  assert.deepEqual(get().allocations.map(a=>[a.projectId,a.amount]),[['o1',2000],['o2',500]]);
  assert.equal(get().commissions.items.find(r=>r.id===ids[0]).status,'held');
  assert.deepEqual([get().totals.bookUnpaid,get().totals.tailUnpaid,get().totals.availableAdvance],[6500,3500,0]);
  write('review',{month:'2025-01',operation:'release',ids});write('review',{month:'2025-01',operation:'approve',ids});
  assert.deepEqual([get().totals.tailUnpaid,get().totals.paid,get().totals.advanceBalance],[3500,5500,0]);
});

test('代收无需凭据编号，以客户付款日及毛额计提，跨月分批转回，费用和未回款分开',()=>{
  const s=store();s.orders[0].sign.snapshot.total=22000;
  const data={amount:20000,channel:'agency',agent:'合作甲',requestId:'agency-no-evidence'};
  const {id}=post(s,'payment',data),get=()=>book(s,source());
  assert.deepEqual(post(s,'payment',{...data,evidence:''}),{id,replayed:true});
  const part=get().commissions.items[0];assert.deepEqual([part.month,part.amount,part.estimate,part.rate],['2025-01',20000,700,3.5]);
  assert.deepEqual([get().totals.paid,get().totals.tailUnpaid,get().totals.agencyPending,get().totals.agencyFee,get().totals.netReceived],[20000,0,20000,0,0]);
  post(s,'review',{month:part.month,operation:'approve',ids:[part.id]});post(s,'review',{month:part.month,operation:'lock',ids:[part.id]});
  const first={paymentId:id,amount:10000,at:'2025-03-03',requestId:'transfer-01'};
  assert.throws(()=>post(s,'transfer',{...first,at:'2025-01-09'}),/日期/);
  assert.throws(()=>post(s,'transfer',{...first,customerId:'b'}),/代收/);
  assert.throws(()=>post(s,'transfer',first,{id:'readonly'}),/权限/);
  post(s,'transfer',first);assert.equal(post(s,'transfer',first).replayed,true);
  assert.deepEqual([get().totals.agencyPending,get().totals.netReceived,get().totals.agencyFee],[10000,10000,0]);
  const last={paymentId:id,amount:9000,fee:1000,reason:'费用凭据 001',at:'2025-06-05'};
  assert.throws(()=>post(s,'transfer',{...last,fee:1000.01}),/待转回/);
  assert.throws(()=>post(s,'transfer',{...last,reason:''}),/原因/);post(s,'transfer',last);
  const b=get(),e=b.entries[0];assert.equal(b.entries.length,1);assert.equal(b.commissions.changes.length,0);
  assert.deepEqual([e.amount,e.netReceived,e.agencyFee,e.agencyPending,e.agencyFee/e.amount,e.transfers.length],[20000,19000,1000,0,0.05,2]);
  assert.deepEqual([b.totals.commission,b.totals.tailUnpaid,b.totals.received,b.totals.netReceived],[700,0,20000,19000]);
});

test('代收、跨客户预付款和合作开票共用档案；更名不改原始流水及锁账提成',async()=>{
  const s=store(),get=()=>book(s,source());
  const data={amount:20000,channel:'agency',partner:{name:'合作公司（甲）',taxNo:'91330100123456789a',contact:'内部对账人',terms:'按月转回'},
    evidence:'DS-01',requestId:'partner-cash-01'};
  const receipt=post(s,'payment',data);
  const partnerId=s.financePartners[0].id;
  assert.equal(s.payments[0].partnerId,partnerId);
  assert.equal(s.financePartners[0].taxNo,'91330100123456789A');
  const doc={autoInvoiceContract:true,issuerType:'partner',partnerId,title:'单位',taxCategory:'咨询服务费',invoiceItem:'服务',invNo:'FP-01',evidence:'PJ-01'};
  post(s,'invoice',doc);
  const part=get().commissions.items[0];
  for(const operation of ['approve','lock'])post(s,'review',{month:part.month,operation,ids:[part.id]});
  post(s,'partner',{partnerId,partner:{...data.partner,name:'甲公司新名称'}});
  post(s,'advance',{customerId:'b',channel:'agency',partnerId});
  post(s,'transfer',{paymentId:receipt.id,at:'2025-02-08',amount:19000,fee:1000,reason:'结算单'});
  assert.deepEqual(post(s,'payment',data),{...receipt,replayed:true});
  assert.equal(get().entries.find(e=>e.id===receipt.id).evidence,'DS-01');
  assert.equal(s.financePartners.length,1);
  assert.equal(s.advances[0].agent,'甲公司新名称');
  assert.equal(s.payments[0].agent,'合作公司（甲）');assert.equal(s.invoiceDocs[0].issuer,'合作公司（甲）');
  assert.throws(()=>post(s,'invoice',doc),/已登记/);
  const b=get();assert.deepEqual(b.entries.map(e=>e.partnerId),[partnerId,partnerId,partnerId]);
  assert.deepEqual([b.commissions.changes.length,b.totals.commission,b.totals.agencyFee,b.totals.agencyPending],[0,700,1000,10000]);
  assert.doesNotMatch(JSON.stringify(b),/内部对账人|按月转回|91330100/);
  const ExcelJS=createRequire(import.meta.url)('exceljs'),wb=new ExcelJS.Workbook();
  await wb.xlsx.load(await workbook(b,ExcelJS));
  for(const tab of ['票款流水','代收转回']){
    const ws=wb.getWorksheet(tab),col=ws.getRow(1).values.indexOf('合作方编号');
    assert.equal(ws.getRow(2).getCell(col).value,partnerId);
    assert.doesNotMatch(JSON.stringify(ws.getSheetValues()),/内部对账人|按月转回|91330100/);
  }
});

test('建档与记账一起成功或失败；重复、越权、缺代收公司和无效关联均不落账',()=>{
  const s=store(),partner={name:'示例公司（甲）',taxNo:'91330100123456789A'};
  const cmd={partner,requestId:'partner-create-01'};
  const {id}=post(s,'partner',cmd);
  assert.deepEqual(post(s,'partner',cmd),{id,replayed:true});
  const doc={autoInvoiceContract:true,issuerType:'partner',partnerId:id,title:'单位',taxCategory:'咨询服务费',invoiceItem:'服务',invNo:'FP-01',evidence:'PJ-01'};
  post(s,'invoice',doc);
  const before=structuredClone(s);
  assert.throws(()=>post(s,'partner',{partner:{name:'示例 公司(甲)'}}),/已建档/);
  assert.throws(()=>post(s,'partner',{partner:{...partner,name:'新名'}}),/税号已用于/);
  assert.throws(()=>post(s,'partner',{partner:{name:'新名',taxNo:'xx'}}),/税号应为/);
  assert.throws(()=>post(s,'partner',{partner:{name:'新名'}}),/合作方税号/);
  assert.throws(()=>post(s,'partner',{partnerId:id,partner:{name:'新名',taxNo:' '}}),/合作方税号/);
  assert.throws(()=>post(s,'payment',{channel:'agency',partner:{name:'新名'},evidence:'DS-02'}),/合作方税号/);
  assert.throws(()=>post(s,'invoice',{...doc,invNo:'FP-02',partnerId:'',partner:{name:'新名'}}),/合作方税号/);
  assert.throws(()=>post(s,'partner',{partner,partnerId:id,revision:0}),/账目已更新/);
  assert.throws(()=>post(s,'partner',{partner},{id:'other'}),/权限/);
  assert.throws(()=>post(s,'partner',{partner:{name:'   '}}),/全称/);
  assert.throws(()=>post(s,'payment',{channel:'direct',partnerId:id}),/不能关联/);
  assert.throws(()=>post(s,'advance',{channel:'agency',partnerId:'missing',evidence:'DS'}),/不存在/);
  assert.throws(()=>post(s,'payment',{channel:'agency',partnerId:id,agent:'另一家',evidence:'DS'}),/不符/);
  assert.throws(()=>post(s,'payment',{channel:'agency'}),/代收公司/);
  assert.throws(()=>post(s,'advance',{channel:'agency',agent:'甲'.repeat(161)}),/代收公司/);
  assert.throws(()=>post(s,'advance',{channel:'agency',partner:{name:'新公司'}}),/合作方税号/);
  assert.throws(()=>post(s,'invoice',{...doc,issuerType:'self'}),/不能关联/);
  assert.throws(()=>post(s,'invoice',{...doc,partner:{name:'新公司'}}),/已有合作方/);
  assert.throws(()=>post(s,'invoice',{...doc,partnerId:'',partner:{name:'新公司',taxNo:'910000000000000012'},issuer:'另一家'}),/不符/);
  assert.deepEqual(s,before);
});

test('补档只关联核对过的历史代收和合作开票，保留原名，不误收相似公司、云准自开或日后的同名流水',()=>{
  const s=store(),get=()=>book(s,source());
  const data={channel:'agency',agent:'公司甲',evidence:'DS-01',amount:1000};
  post(s,'payment',data);post(s,'advance',{...data,agent:'公司甲分部'});
  const doc={autoInvoiceContract:true,issuerType:'partner',issuer:data.agent,title:'单位',taxCategory:'咨询服务费',invoiceItem:'服务',invNo:'FP-01',evidence:'PJ-01'};
  post(s,'invoice',doc);post(s,'invoice',{...doc,issuerType:'self',invNo:'FP-02'});
  const original=structuredClone([s.payments,s.invoiceDocs,s.advances]),prior=get();
  const body={partner:{name:'甲公司全称',taxNo:'910000000000000010'},historyName:data.agent,historyCount:2};
  assert.throws(()=>post(s,'partner',{...body,historyCount:3}),/历史流水已变化/);
  const {id}=post(s,'partner',body);
  assert.deepEqual([s.payments,s.invoiceDocs,s.advances],original);
  assert.deepEqual(get().commissions,prior.commissions);assert.deepEqual(get().totals,prior.totals);
  assert.throws(()=>post(s,'invoice',{...doc,issuer:'',partnerId:id}),/已登记/);
  post(s,'payment',{...data,evidence:'另一次'});
  assert.deepEqual(get().entries.filter(e=>e.partnerId===id).map(e=>e.id).sort(),[s.payments[0].id,s.invoiceDocs[0].id].sort());
  const later={partnerId:id,historyName:data.agent,historyCount:1};
  post(s,'partner',later);
  assert.equal(get().entries.filter(e=>e.partnerId===id).length,3);
  assert.equal(s.financePartners.length,1);assert.equal(s.financePartners[0].name,'甲公司全称');
  assert.throws(()=>post(s,'partner',later),/历史流水已变化/);
});

test('超收沿用原凭据留存余额，后续签名月审不重复到账，不能回填已消耗的余款',()=>{
  const s=store();s.orders[0].sign.snapshot.total=7000;
  const readRows=()=>s.orders.map((o,i)=>i?{orderId:o.id}:row);
  const get=()=>book(s,readRows());
  const {id}=post(s,'payment',{amount:8000,channel:'agency',agent:'合作乙',evidence:'例2'});
  assert.deepEqual([get().totals.advanceBalance,get().commissions.items.length,get().totals.agencyPending],[3000,1,8000]);
  s.orders.push({...s.orders[0],id:'o2',no:'PO-2',at:'2025-02-01',sign:{signedAt:'2025-02-02',snapshot:{total:2300}}});
  const r=get().commissions.items.find(r=>r.kind==='advance');
  assert.deepEqual([r.entryId,r.month,r.estimate,get().totals.reserved,get().totals.availableAdvance],[id,'2025-02',80.5,2300,700]);
  const body={month:r.month,operation:'approve',ids:[r.id],requestId:'future-sign',revision:1};
  record(s,readRows,'review',body,viewer);assert.equal(record(s,readRows,'review',body,viewer).replayed,true);
  const b=get();assert.equal(b.entries.length,1);assert.equal(s.advanceDeductions.length,1);
  assert.deepEqual([b.totals.received,b.totals.paid,b.totals.advanceBalance,b.totals.reserved,b.totals.commission,b.totals.converted],[8000,7300,700,0,80.5,3000]);
  assert.throws(()=>record(s,readRows,'adjustment',{amount:0,customerId:'a',projectId:'o1',reason:'取消减款',revision:2,requestId:'invalid-change'},viewer),/抵扣与原回款/);
  assert.deepEqual(get().totals,b.totals);
});

test('一笔回款按顺序填两单，余额只给同一客户后续签单使用，客户页展示扣除预留后的可用额',()=>{
  const s=store(),customer={id:'portal',role:'customer',scope:'customer',customerId:'a',canReadBalance:true};
  s.orders[0].sign.snapshot.total=5000;
  const order=(id,day,amount,customerId='a')=>({...s.orders[0],id,no:'PO-'+id,customerId,at:day,sign:{signedAt:day,snapshot:{total:amount}}});
  s.orders.push(order('o2','2025-01-03',2000),order('o3','2025-01-05',600,'b'));
  const rows=state=>state.orders.map(o=>({orderId:o.id})),read=()=>book(s,rows(s));
  const receipt=record(s,rows,'payment',{at:'2025-01-06',amount:'10000.25',customerId:'a',requestId:'one-payment',revision:0},viewer);
  assert.deepEqual(read().allocations.map(a=>[a.entryId,a.orderId,a.amount]),[[receipt.id,'o1',5000],[receipt.id,'o2',2000]]);
  assert.deepEqual(customerBalance(read(),customer),{advanceBalance:3000.25});
  assert.deepEqual(customerBalance(read(),{...customer,customerId:'b'}),{advanceBalance:0});
  assert.deepEqual(customerBalance(read(),{...customer,scope:'order'}),{});
  s.orders.push(order('o4','2025-02-04',2000));
  const b=read();
  assert.deepEqual([b.totals.received,b.totals.paid,b.totals.reserved,b.totals.availableAdvance,b.totals.tailUnpaid],[10000.25,7000,2000,1000.25,600]);
  assert.deepEqual(customerBalance(b,customer),{advanceBalance:1000.25});
  assert.equal(b.entries.length,1);assert.equal(b.reservations[0].entryId,receipt.id);
  assert.equal(b.rows.find(p=>p.id==='o3').tailUnpaid,600);
  assert.equal(s.advances,undefined);
});

test('先收后签，保留到账来源；同日显式预付优先预留，普通款只填净额',()=>{
  const s=store();s.orders[0].sign.signedAt='2025-01-10';
  post(s,'payment',{at:'2025-01-09',amount:1000});post(s,'advance',{amount:2000});post(s,'payment',{amount:25000});
  const b=book(s,source());
  assert.deepEqual(b.reservations.map(r=>r.amount),[1000,2000]);
  assert.deepEqual([b.totals.paid,b.totals.reserved,b.totals.tailUnpaid,b.totals.availableAdvance],[25000,3000,0,0]);
});

test('旧版代收与首次转回同单提交：日期、金额、重放与失败回滚，余款另记',()=>{
  for(const action of ['payment','advance']){
    const s=store(),before=structuredClone(s),body={channel:'agency',agent:'代收方',evidence:'DS-17',requestId:'combined-'+action,
      transferAt:'2025-01-13',transferAmount:'9500.25'};
    for(const invalid of [{channel:'direct'},{transferAt:'2025-01-09'},{transferAt:'2027-01-01'},{transferAt:''},{transferAmount:''},{transferAmount:0},{transferAmount:10000.01}]){
      assert.throws(()=>post(s,action,{...body,...invalid}));assert.deepEqual(s,before);
    }
    const {id}=post(s,action,body);assert.equal(post(s,action,body).replayed,true);
    assert.throws(()=>post(s,action,{...body,transferAmount:9600}),/请求编号/);
    const entry=()=>book(s,source()).entries.find(e=>e.id===id),e=entry();
    assert.deepEqual([e.amount,e.netReceived,e.agencyPending,e.agencyFee,e.transfers[0].at],[10000,9500.25,499.75,0,'2025-01-13']);
    assert.equal(s.financeRevision,1);assert.equal(s.collectionTransfers.length,1);
    post(s,'transfer',{paymentId:id,at:'2025-01-14',amount:499.75});assert.equal(entry().agencyPending,0);
    assert.equal(book(s,source()).totals.received,10000);
  }
});

test('同笔和后补到账均按原代收款结清，客户、单位、提成及导出逐项一致',async()=>{
  for(const action of ['payment','advance'])for(const combined of [true,false]){
    const s=store(),read=()=>book(s,source());
    s.orders[0].sign.snapshot.total=9000;
    if(action==='advance')s.orders[0].sign.signedAt='2025-01-11';
    const body={channel:'agency',partner:{name:'青禾联测（虚构）',taxNo:'910000000000000007'},amount:'7000',evidence:'DS-07',requestId:'agency-payment-01',
      ...(combined?{transferMode:'settle',transferAt:'2025-02-06',transferAmount:'6860'}:{})};
    const {id}=post(s,action,body);
    assert.equal(post(s,action,body).replayed,true);
    if(!combined){
      assert.deepEqual([read().totals.netReceived,read().totals.agencyPending,read().totals.agencyFee],[0,7000,0]);
      const command={paymentId:id,transferMode:'settle',at:'2025-02-06',amount:'6860',requestId:'late-transfer-01'};
      const receipt=post(s,'transfer',command);
      assert.deepEqual(post(s,'transfer',command),{...receipt,replayed:true});
      assert.throws(()=>post(s,'transfer',{...command,transferMode:'partial'}),/请求编号/);
    }else assert.throws(()=>post(s,action,{...body,transferMode:'partial'}),/请求编号/);
    assert.equal(s.financeRevision,combined?1:2);assert.equal(s.collectionTransfers.length,1);
    assert.equal(s.financePartners.length,1);assert.equal(s.financeJournal.at(-1).command.transferMode,'settle');
    const before=read(),part=before.commissions.items[0];
    assert.deepEqual([part.month,part.amount,part.estimate,part.receivedAt],['2025-01',7000,245,'2025-01-10']);
    if(action==='advance')assert.equal(before.totals.reserved,7000);
    post(s,'review',{operation:'approve',ids:[part.id]});
    const b=read(),e=b.entries[0];
    assert.deepEqual([e.amount,e.netReceived,e.agencyFee,e.agencyPending,e.transfers[0].at],[7000,6860,140,0,'2025-02-06']);
    assert.match(e.transfers[0].reason,/税费\/损耗/);assert.equal(e.transfers[0].by,viewer.name);
    for(const r of [b.totals,b.clients[0],b.companies[0]]){
      assert.deepEqual([r.paid,r.received,r.agencyGross,r.netReceived,r.agencyFee,r.agencyPending,r.tailUnpaid,r.commission],[7000,7000,7000,6860,140,0,0,245]);
    }
    assert.deepEqual(financeAlerts(b,'2025-04-01').filter(r=>r.code==='part_paid'),[]);
    if(action==='payment' && combined){
      const ExcelJS=createRequire(import.meta.url)('exceljs'),wb=new ExcelJS.Workbook();
      await wb.xlsx.load(await workbook(b,ExcelJS));
      function values(name,keys){
        const ws=wb.getWorksheet(name);return keys.map(k=>ws.getRow(2).getCell(ws.getRow(1).values.indexOf(k)).value);
      }
      for(const sheet of ['客户总表','单位总表','票款流水'])assert.deepEqual(values(sheet,['云准实收','税费/损耗','待转回']),[6860,140,0]);
      assert.deepEqual(values('票款流水',['金额','确认损耗率（%）']),[7000,2]);
      assert.deepEqual(values('代收转回',['代收原流水','实收','税费/损耗','转回或费用日期']),[id,6860,140,'2025-02-06']);
      assert.deepEqual(values('分配与提成',['金额','已核提成']),[7000,245]);
    }
  }
});

test('历史分批保留原样，明确结清尾差只追加费用，不重复入账或改变已锁提成',()=>{
  const s=store(),read=()=>book(s,source());
  const request={channel:'agency',agent:'青禾联测（虚构）',amount:7000,evidence:'DS-08',transferAt:'2025-01-18',transferAmount:6860,requestId:'old-return'};
  const {id}=post(s,'payment',request),part=read().commissions.items[0];
  for(const operation of ['approve','lock'])post(s,'review',{operation,month:part.month,ids:[part.id]});
  const original=structuredClone(s),prior=read();assert.equal(prior.totals.agencyPending,140);assert.equal(prior.totals.agencyFee,0);
  const tail={paymentId:id,at:'2025-02-10',amount:0,transferMode:'feeOnly',note:'原回单已含税费',requestId:'clear-tail'};
  for(const invalid of [{at:'2025-01-17'},{amount:1},{transferMode:'settle'},{customerId:'b'},{fee:140},{revision:0}]){
    assert.throws(()=>post(s,'transfer',{...tail,...invalid}));assert.deepEqual(s,original);
  }
  const result=post(s,'transfer',tail),restored=JSON.parse(JSON.stringify(s));
  assert.deepEqual(post(restored,'transfer',tail),{...result,replayed:true});
  assert.equal(post(restored,'payment',request).replayed,true);
  assert.throws(()=>post(s,'transfer',{...tail,requestId:'clear-again'}),/待转回/);
  assert.deepEqual(s.collectionTransfers.slice(0,1),original.collectionTransfers);
  assert.deepEqual(s.financeJournal.slice(0,-1),original.financeJournal);
  for(const key of ['payments','commissionReviews','commissionLocks'])assert.deepEqual(s[key],original[key]);
  const b=read();assert.deepEqual(b.commissions,prior.commissions);
  assert.deepEqual([b.totals.received,b.totals.netReceived,b.totals.agencyFee,b.totals.agencyPending],[7000,6860,140,0]);
  assert.deepEqual(b.entries[0].transfers.map(t=>[t.amount,t.fee]),[[6860,0],[0,140]]);
  assert.match(b.entries[0].transfers[1].reason,/尾差/);
});

test('分次按当前余额结清到分，显式费用不重复计；金额、日期、模式或版本错误整笔回滚',()=>{
  const s=store(),read=()=>book(s,source()).entries[0];
  const body={channel:'agency',partner:{name:'代收方',taxNo:'910000000000000009'},amount:'7000.10',evidence:'DS-09',transferMode:'settle',transferAt:'2025-01-13',transferAmount:'6860.09'};
  const original=structuredClone(s);
  for(const bad of [{channel:'direct'},{transferMode:'feeOnly'},{transferMode:'unknown'},{transferMode:null},{fee:0},{transferFee:140},
    {transferAmount:0},{transferAmount:'6860.091'},{transferAmount:'7000.11'},{transferAt:'2025-01-09'},{transferAt:undefined,transferAmount:undefined}]){
    assert.throws(()=>post(s,'payment',{...body,...bad}));assert.deepEqual(s,original);
  }
  const {id}=post(s,'payment',{...body,transferMode:'partial',transferAmount:'3500.01'});
  assert.equal(read().agencyPending,3500.09);assert.equal(read().agencyFee,0);
  post(s,'transfer',{paymentId:id,at:'2025-01-15',amount:'1500.03',transferMode:'partial'});
  post(s,'transfer',{paymentId:id,at:'2025-01-18',amount:'1000.01',fee:'10.02',reason:'旧对账单'});
  assert.equal(read().agencyPending,990.03);
  const current=structuredClone(s),last={paymentId:id,at:'2025-01-19',amount:'990.02',transferMode:'settle'};
  for(const bad of [{fee:1},{transferFee:0},{reason:'自填'},{amount:'990.04'},{amount:0},{amount:'1.001'},{amount:-1},
    {at:'2025-01-17'},{at:'2027-01-01'},{customerId:'b'},{paymentId:'missing'},{revision:1}]){
    assert.throws(()=>post(s,'transfer',{...last,...bad}));assert.deepEqual(s,current);
  }
  post(s,'transfer',last);
  assert.deepEqual([read().netReceived,read().agencyFee,read().agencyPending,read().transfers.at(-1).fee],[6990.07,10.03,0,0.01]);
  const pending=post(s,'advance',{channel:'agency',agent:'合作甲',amount:20,evidence:'DS-10'});
  assert.throws(()=>post(s,'transfer',{paymentId:pending.id,transferMode:'feeOnly',amount:0}),/已到账/);
  post(s,'transfer',{paymentId:pending.id,transferMode:'settle',amount:20});
  assert.deepEqual([read().agencyFee,read().agencyPending,read().transfers[0].reason],[0,0,'']);
});

test('自开与代开免合同，不自动建合同；合作方单据号选填，号码不可重复',()=>{
  const s=store(),data={issuerType:'partner',issuer:'合作方',title:'测试单位',taxCategory:'研发和技术服务',invoiceItem:'技术服务',invNo:'T-0001',evidence:'材料01'};
  const contracts=structuredClone(s.invoiceContracts);
  post(s,'invoice',{...data,evidence:''});assert.throws(()=>post(s,'invoice',data),/已登记/);
  post(s,'invoice',{...data,invNo:'T-0002',issuerType:'self',issuer:'云准',evidence:''});
  const b=book(s,source());assert.equal(b.totals.issued,20000);assert.equal(b.rows[0].serviceType,row.serviceType);
  assert.equal(b.entries.find(e=>e.issuerType==='partner').invoiceItem,'技术服务');
  assert.deepEqual(s.invoiceContracts,contracts);assert.ok(s.invoiceDocs.every(d=>!d.invoiceContractId && !d.invoiceContractSnapshot));
  assert.equal(b.totals.received,0);assert.equal(b.totals.tailUnpaid,28000);
});

test('历史订单 Excel 聚合成期初，预开和预付余额可延续，不虚增收款或历史提成',async()=>{
  const ExcelJS=createRequire(import.meta.url)('exceljs'),wb=new ExcelJS.Workbook();
  await wb.xlsx.load(await openingTemplate(ExcelJS,customers));
  assert.equal(wb.worksheets[1].getCell('A2').value,'a');
  const sheet=wb.worksheets[0];sheet.addRows([['a',2,5000,4000,6000,200,'A01-A02'],['a',1,1000,1000,1100,100,'A03']]);
  const file=async()=>({file:(await wb.xlsx.writeBuffer()).toString('base64')});
  const rows=await readOpening(await file(),ExcelJS),s=store(),data={rows,at:'2024-12-31',requestId:'opening-001'};
  assert.equal(sheet.getCell('F1').value,'期初余额');
  sheet.getCell('F1').value='期初预付余额';
  assert.deepEqual(await readOpening(await file(),ExcelJS),rows);
  const result=post(s,'opening',data);assert.deepEqual(post(s,'opening',data),{id:result.id,replayed:true});
  const b=book(s,source()),c=b.clients[0];assert.equal(s.openingBalances.length,1);
  assert.deepEqual([c.count,c.openingPaid,c.openingIssued,c.openingAdvance,c.invoiced,c.issued,c.received,c.reserved],[4,5000,7100,300,7100,7100,0,300]);
  assert.equal(b.commissions.items.length,1);assert.equal(b.commissions.items[0].status,'blocked');
  assert.equal(b.rows.find(r=>r.opening).remark,'A01-A02；A03');
  assert.throws(()=>post(s,'opening',{...data,requestId:'opening-002'}),/重复导入/);
  assert.throws(()=>post(s,'payment',{at:'2024-12-31'}),/期初/);
  post(s,'payment',{amount:1500});const after=book(s,source());
  assert.deepEqual(after.allocations.filter(r=>r.kind==='payment').map(r=>[r.opening,r.amount]),[[true,1000],[false,500]]);
  assert.deepEqual(after.commissions.items.filter(r=>r.kind==='payment').map(r=>r.amount),[500]);
  sheet.getCell('D2').value={formula:'1+1',result:2};await assert.rejects(readOpening(await file(),ExcelJS),/公式/);
});

test('期初批次遇到日期冲突、未知编号、金额错误或越权时全部不入账',()=>{
  const s=store(),before=structuredClone(s),r={customerId:'b',count:2,amount:100,paid:90,issued:20,advance:0};
  for(const change of [{customerId:'x'},{customerId:'a'},{paid:101},{count:0},{amount:'100.001'}])
    assert.throws(()=>post(s,'opening',{rows:[r,{...r,...change}]}));
  assert.throws(()=>post(s,'opening',{rows:[r]},{id:'readonly'}),/无财务/);
  assert.deepEqual(s,before);
});
