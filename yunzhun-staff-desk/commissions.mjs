import {createHash,randomUUID} from 'node:crypto';
import {analysisOnly,businessDate,commission,fen} from './settlement.mjs';

const text=value=>String(value ?? '').trim();
const compare=(a,b)=>a<b ? -1 : a>b ? 1 : 0;
const validMonth=/^\d{4}-(0[1-9]|1[0-2])$/;
export const stateNames={pending:'待审核',held:'暂缓',confirmed:'已确认',blocked:'待核对'};
const operations={approve:'确认',hold:'暂缓',release:'恢复审核',lock:'锁账',pay:'登记已发放'};
const sum=(rows,key)=>rows.reduce((n,r)=>n+fen(r[key] ?? 0),0)/100;

export function commissionReason(value){
  return text(value).replace(/^缺(?:实际开工|收样入库|入库)日(?:期)?$/,'待入库')
    .replace(/^早于开工日.*$/,'回款早于入库日').replace(/(?:实际)?开工日/g,'收样入库日');
}

// A review is valid only for the exact allocation and evidence the operator saw.
function lineId(r){
  const fields=[r.kind,r.entryId,r.projectId,r.orderId,r.no,r.customerId,r.salesId,r.serviceType,r.signNo,
    r.signedAt,r.receivedAt,r.actualStartedAt,r.amount,r.rate,r.estimate,r.month,r.deductionId,r.deductedAt];
  if(r.agent)fields.push(r.agent);
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

export function commissionLedger(store,customers){
  const clients=new Map(customers.map(c=>[c.id,c]));
  const decisions=new Map((store.commissionReviews || []).map(r=>[r.id,r]));
  const locks=store.commissionLocks || {},items=[],changes=[];
  // 发放是独立的登记凭据。只关联已确认的明细编号，绝不改写审核快照或锁账记录。
  const journal=(store.financeJournal || []).filter(j=>j.command.action==='review');
  const paid=new Map();
  for(const j of journal)if(j.command.operation==='pay'){
    for(const id of j.command.ids){
      if(paid.has(id) || !businessDate(j.command.paidAt))throw Error('发放记录冲突，请核对原凭据');
      paid.set(id,{paidAt:j.command.paidAt,paidBy:j.by,paidRecordedAt:j.at,payBatchId:j.id,payNote:j.command.reason});
    }
  }
  function confirmed(r){return {...r,paidAt:r.paidAt || '',...paid.get(r.id)};}
  const dateIssues=new Map((store.orders || []).filter(o=>o.labDateReview).map(o=>[o.id,o.labDateReview.reason]));
  const approved=new Map([...decisions].filter(([,r])=>r.status==='confirmed'));
  function assess(a,p){
    const advance=a.kind==='advance',client=clients.get(a.customerId);
    const signedAt=businessDate(p.signedAt),month=(advance?signedAt:a.receivedAt).slice(0,7);
    const reason=(!p.isAddTest && !p.isExtra && dateIssues.get(a.orderId)) || a.reason || (!signedAt?'缺服务确认单签名日期':!a.salesId?'待核对销售归属':
      !client || client.pending?'客户档案待核对':p.signedAmount==null?'缺签认金额':
      advance && a.deductionId && a.at<signedAt?'历史抵扣早于签名':'');
    const row={month,kind:a.kind,customerId:a.customerId,customer:client?.name || a.customerId,company:client?.company || '',
      salesId:a.salesId,sales:a.sales || a.salesId || '销售归属待核',projectId:a.projectId,orderId:a.orderId,no:a.no,
      serviceType:a.serviceType,signNo:p.signNo,signedAt,actualStartedAt:a.actualStartedAt,receivedAt:a.receivedAt,
      entryId:a.entryId,agent:a.agent || '',deductionId:a.deductionId,deductedAt:a.deductionId?a.at:'',amount:a.amount,rate:a.rate,
      estimate:a.commission,reason:commissionReason(reason)};
    row.id=lineId(row);
    const decision=decisions.get(row.id);
    if(decision?.status==='confirmed'){
      approved.delete(row.id);
      const saved=confirmed(decision);
      if(!saved.paidAt && row.reason)saved.paymentIssue=row.reason;
      items.push(saved);
      return saved;
    }
    // 历史回款可以先记账。主单签署并完成收样后，才进入提成队列；独立追加项按各自的签认处理。
    if(!signedAt || (!p.isAddTest && !p.isExtra && !analysisOnly(p) && !businessDate(p.actualStartedAt)))
      return {...row,status:'blocked'};
    if(locks[month]){
      changes.push({...row,reason:'锁账后出现未结算的分配，请核对原凭据'});
      return {...row,status:'blocked',reason:'锁账后变动'};
    }
    if(decision?.status==='held')Object.assign(row,{comment:decision.comment,by:decision.by,reviewedAt:decision.reviewedAt});
    row.status=reason?'blocked':decision?.status==='held'?'held':'pending';
    items.push({...row,paidAt:''});
    return row;
  }
  function reviewPart(a,p){
    const r=assess(a,p);
    Object.assign(a,{month:r.month,signedAt:r.signedAt,signNo:r.signNo,status:r.status,reason:r.reason,
      estimate:r.estimate,commission:r.status==='confirmed'?r.estimate:null,paidAt:r.paidAt || '',paidBy:r.paidBy || ''});
  }
  function finish(result){
    const projects=new Map(result.rows.map(p=>[p.id,p]));
    for(const reservation of result.reservations){
      const p=projects.get(reservation.projectId);
      const calc=commission(p,fen(reservation.amount),p.signedAt,reservation.receivedAt);
      assess({...reservation,kind:'advance',orderId:p.orderId,no:p.no,salesId:text(p.salesId),sales:text(p.sales),
        serviceType:p.serviceType,deductionId:'',actualStartedAt:businessDate(p.actualStartedAt),rate:calc.rate,
        commission:calc.commission==null?null:calc.commission/100,reason:calc.reason},p);
    }
    // Retain immutable reviewed evidence even if a legacy writer changed the source outside this module.
    for(const saved of approved.values()){
      items.push(confirmed(saved));
      changes.push({...saved,reason:'已确认凭据发生变化，原提成保留，须人工核对'});
    }
    for(const c of changes)result.review.push({ref:c.no,customerId:c.customerId,reason:c.reason});
    const history=journal.map(j=>({
      batchId:j.id,at:j.at,by:j.by,month:j.command.month || '',action:operations[j.command.operation],reason:j.command.reason,
      paidAt:j.command.paidAt || '',count:j.command.ids.length,refs:j.refs || [],lines:j.reviewLines,ids:j.command.ids}));
    items.sort((a,b)=>compare(b.month,a.month)||compare(b.kind,a.kind)||
      compare(a.kind==='advance'?a.signedAt:a.receivedAt,b.kind==='advance'?b.signedAt:b.receivedAt)||compare(a.no,b.no));
    return {items,locks,changes,history};
  }
  return {reviewPart,finish};
}

export function reviewCommand(body){
  const {operation,month='',ids}=body,reason=text(body.reason);
  if(typeof operation!=='string' || !Object.hasOwn(operations,operation) || typeof month!=='string' ||
     ((operation==='lock' || month) && !validMonth.test(month)) || !Array.isArray(ids) || !ids.length ||
     ids.length>5000 || ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)) || new Set(ids).size!==ids.length)
    throw Error('请核对操作、所属月和所选明细');
  if(reason.length>500)throw Error('备注最多 500 字');
  if(operation==='hold' && !reason)throw Error('请填写暂缓原因');
  const command={action:'review',operation,month,ids:[...ids].sort(),reason};
  if(operation==='pay'){
    if(!body.paidAt || businessDate(body.paidAt)!==body.paidAt)throw Error('请填写有效的发放日期');
    command.paidAt=body.paidAt;
  }else if(body.paidAt)throw Error('确认和发放须分开登记');
  return command;
}

export function applyReview(clone,ledger,command,actor){
  const {operation,month,ids,reason}=command;
  if(ledger.changes.length)throw Error('已结凭据发生变化，请先核对差异');
  const list=month?ledger.items.filter(r=>r.month===month):ledger.items;
  const selected=new Set(ids),rows=list.filter(r=>selected.has(r.id));
  if(rows.length!==ids.length || new Set(rows.map(r=>r.id)).size!==ids.length)throw Error('分配、费率或签认已变化，请刷新后复核');
  if(operation!=='pay' && rows.some(r=>ledger.locks[r.month]))throw Error('该月已经锁账');
  const day=businessDate(actor.reviewedAt);
  let savedRows=rows;
  if(operation==='pay'){
    if(rows.some(r=>r.paidAt))throw Error('所选明细已登记发放，请勿重复登记');
    if(rows.some(r=>r.paymentIssue))throw Error('所选凭据待核对，暂不能登记发放');
    if(rows.some(r=>r.status!=='confirmed' || r.estimate==null || !r.salesId || !businessDate(r.reviewedAt) || lineId(r)!==r.id))
      throw Error('仅能登记凭据完整的已确认提成');
    if(command.paidAt>day || rows.some(r=>[businessDate(r.reviewedAt),r.signedAt,r.receivedAt,r.deductedAt].some(d=>d>command.paidAt)))
      throw Error('发放日期不能早于确认或业务日期，也不能晚于今天');
  }else if(operation==='lock'){
    if(month>=day.slice(0,7))throw Error('只能锁定已经结束的月份');
    if(list.length!==rows.length || list.some(r=>r.status!=='confirmed'))throw Error('该月仍有未确认明细，不能锁账');
    clone.commissionLocks={...clone.commissionLocks,[month]:actor};
  }else{
    const required=operation==='release'?'held':'pending';
    if(rows.some(r=>r.status!==required || r.signedAt>day || r.receivedAt>day || r.deductedAt>day))throw Error('明细状态或日期不允许本次操作');
    const reviews=[...(clone.commissionReviews || [])],deductions=[...(clone.advanceDeductions || [])];
    savedRows=[];
    for(const r of rows){
      const status={approve:'confirmed',hold:'held',release:'pending'}[operation];
      const save={...r,...actor,status,comment:reason};
      delete save.paidAt;
      if(status==='confirmed' && r.kind==='advance' && !r.deductionId){
        save.deductionId=randomUUID();save.deductedAt=day;save.id=lineId(save);
        deductions.push({id:save.deductionId,at:day,createdAt:actor.reviewedAt,by:actor.by,userId:actor.userId,
          customerId:r.customerId,paymentId:r.entryId,projectId:r.projectId,amount:r.amount});
      }
      reviews.push(save);savedRows.push(save);
    }
    clone.commissionReviews=reviews;clone.advanceDeductions=deductions;
  }
  // 预付确认后明细编号随实际抵扣凭据变化；留存前后编号，便于逐笔追溯跨月批次。
  const lines=savedRows.map((r,i)=>({id:r.id,month:r.month,ref:r.signNo || r.no,estimate:r.estimate,
    ...(r.id!==rows[i].id?{priorId:rows[i].id}:{})}));
  return {refs:lines.map(l=>l.ref),reviewLines:lines};
}

export function myCommissions(ledger,salesId){
  const rows=ledger.items.filter(r=>r.salesId && r.salesId===salesId);
  return rows.map(({month,customer,company,no,serviceType,kind,signNo,signedAt,receivedAt,actualStartedAt,
    deductedAt,rate,amount,estimate,status,reason,reviewedAt,paidAt})=>({month,customer,company,no,serviceType,kind,
    signNo,signedAt,receivedAt,actualStartedAt,deductedAt,rate,amount,estimate,status,reason,
    confirmedAt:status==='confirmed'?businessDate(reviewedAt):'',paidAt:paidAt || '',locked:!!ledger.locks[month]}));
}

export function monthSummary(items){
  const sellers=new Map();
  for(const r of items){
    if(!sellers.has(r.salesId))sellers.set(r.salesId,[]);
    sellers.get(r.salesId).push(r);
  }
  return Array.from(sellers,([salesId,rows])=>{
    const confirmed=rows.filter(r=>r.status==='confirmed');
    return {salesId,sales:rows[0].sales,count:rows.length,base:sum(rows,'amount'),
      ordinary:sum(rows.filter(r=>r.kind==='payment'),'estimate'),advance:sum(rows.filter(r=>r.kind==='advance'),'estimate'),
      estimated:sum(rows,'estimate'),confirmed:sum(confirmed,'estimate'),pending:rows.length-confirmed.length,
      paid:sum(confirmed.filter(r=>r.paidAt),'estimate'),unpaid:sum(confirmed.filter(r=>!r.paidAt),'estimate'),
      held:rows.filter(r=>r.status==='held').length,blocked:rows.filter(r=>r.status==='blocked').length};
  });
}

export function monthWorkbook(ledger,month,ExcelJS){
  return commissionWorkbook(ledger,ledger.items.filter(r=>r.month===month),ExcelJS,month);
}

export async function commissionWorkbook(ledger,rows,ExcelJS,month=''){
  const wb=new ExcelJS.Workbook(),selected=new Map(rows.map(r=>[r.id,r]));
  const periods=new Map();
  for(const r of rows){
    if(!periods.has(r.month))periods.set(r.month,[]);
    periods.get(r.month).push(r);
  }
  const summary=Array.from(periods,([m,parts])=>monthSummary(parts).map(r=>({...r,month:m,locked:ledger.locks[m]?'已锁账':'未锁账'}))).flat();
  // 同一批可覆盖多个所属月。按实际选中的行投影记录，不把其他月份或销售的金额带进来。
  for(const r of rows)if(r.kind==='advance' && r.deductionId){
    selected.set(lineId({...r,deductionId:'',deductedAt:''}),r);
  }
  for(const h of ledger.history)for(const line of h.lines || []){
    if(line.priorId && selected.has(line.id))selected.set(line.priorId,selected.get(line.id));
  }
  const history=[];
  for(const h of ledger.history){
    if(!h.lines && month && h.month===month){history.push(h);continue;}
    const lines=h.lines?h.lines.filter(l=>month?l.month===month:selected.has(l.id)):
      (h.ids || []).filter(id=>selected.has(id)).map(id=>{
        const r=selected.get(id);return {month:r.month,ref:r.signNo || r.no,estimate:r.estimate};
      });
    if(lines.length)history.push({...h,month:[...new Set(lines.map(l=>l.month))].join('、'),refs:lines.map(l=>l.ref),
      count:lines.length,estimate:sum(lines,'estimate')});
  }
  function sheet(title,columns,data){
    const ws=wb.addWorksheet(title,{views:[{state:'frozen',xSplit:2,ySplit:1}]});
    ws.columns=Object.entries(columns).map(([key,header])=>({key,header,width:['reason','comment','refs','entryId','deductionId','payBatchId','payNote','batchId'].includes(key)?40:20}));
    for(const r of data)ws.addRow(Object.keys(columns).map(k=>r[k] ?? null));
    for(const c of ws.columns)if(['amount','estimated','estimate','confirmed','base','ordinary','advance','paid','unpaid'].includes(c.key))c.numFmt='#,##0.00';
    ws.getRow(1).font={bold:true,color:{argb:'FF155541'}};
    ws.autoFilter={from:'A1',to:{row:1,column:ws.columns.length}};
  }
  sheet(month?'销售月结':'销售汇总',{month:'所属月',sales:'销售',salesId:'销售编号',count:'笔数',base:'计提基数',ordinary:'回款提成（含代收）',advance:'余额抵扣提成',
    estimated:'预计合计（含已确认）',confirmed:'已确认提成',pending:'未确认笔数',held:'其中暂缓',blocked:'其中待核对',locked:'月结状态',
    unpaid:'已确认未发放',paid:'已发放'},summary);
  sheet('逐笔明细',{month:'所属月',sales:'销售',salesId:'销售编号',customer:'客户',company:'单位',no:'订单号',serviceType:'服务',signNo:'确认单号',
    signedAt:'签名日',actualStartedAt:'收样入库日',receivedAt:'到账日',deductedAt:'实际抵扣日',kind:'类别',amount:'计提基数',rate:'比例（%）',
    estimate:'预计提成',confirmed:'已确认提成',status:'审核状态',by:'复核人',reviewedAt:'操作日',reason:'待核原因',comment:'暂缓原因',entryId:'原流水',deductionId:'抵扣编号',agent:'代收公司',
    payout:'发放状态',paidAt:'发放日期',paidBy:'发放登记人',paidRecordedAt:'登记时间',payBatchId:'发放批次',payNote:'发放凭据或备注'},
    rows.map(r=>({...r,kind:r.kind==='advance'?'余额抵扣':r.agent?'代收回款':'直收回款',confirmed:r.status==='confirmed'?r.estimate:null,
      payout:r.paidAt?'已发放/归档':r.status==='confirmed'?'已确认未发放':'未发放',
      reviewedAt:businessDate(r.reviewedAt),status:stateNames[r.status],reason:r.paymentIssue || r.reason})));
  sheet('操作记录',{month:'所属月',at:'操作日',by:'操作人',action:'操作',count:'笔数',refs:'确认单或订单号',reason:'原因或凭据',estimate:'提成金额',paidAt:'发放日期',batchId:'操作批次'},
    history.map(r=>({...r,at:businessDate(r.at),refs:r.refs.join('、')})));
  return wb.xlsx.writeBuffer();
}
