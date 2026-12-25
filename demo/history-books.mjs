import {analysisOnly,businessDate,fen} from '../yunzhun-staff-desk/settlement.mjs';
import {editorColumns} from '../yunzhun-gridsheet/server/sheet-layout.mjs';
import {initialCheckpoint,syncWorkbook} from './sheet-sync.mjs';

const text=value=>String(value ?? '').trim();
const rowLimit=5000; // The editor discards cells beyond this limit on open.

function unique(rows,key){
  const index=new Map();
  for(const row of rows){
    const id=text(row[key]);
    if(!id || index.has(id))throw Error('历史记录标识为空或重复：'+key+' '+id);
    index.set(id,row);
  }
  return index;
}

function workbook(books,id,widths){
  const book=books.find(b=>b.document.id===id),sheets=book?.payload?.sheets;
  if(!book || !Number.isSafeInteger(book.revision) || book.revision<1 || book.revision!==book.document.revision ||
    !Number.isSafeInteger(book.revision+1) || book.ok===false ||
    sheets?.length!==widths.length || widths.some((width,i)=>sheets[i].id!==['sheet-1','sheet-seq'][i] ||
      sheets[i].colCount!==width || !Number.isSafeInteger(sheets[i].rowCount) || !sheets[i].cells))
    throw Error('历史云表版本或列结构不符：'+id);
  return book;
}

// Leave gaps, styled blank cells and individually resized rows where the user put them.
function tail(sheet,column){
  let start=column===0?0:1;
  const numbers=new Set();
  for(const [pos,cell] of Object.entries(sheet.cells)){
    const [r,c]=pos.split(':').map(Number);
    start=Math.max(start,r+1);
    if(c===column && (r || !column) && text(cell.v))numbers.add(text(cell.v));
  }
  for(const r of Object.keys(sheet.rowHeights || {}))start=Math.max(start,Number(r)+1);
  if(!Number.isSafeInteger(start))throw Error('历史云表行号无效：'+sheet.name);
  return {start,numbers};
}

function block(sheet,start,rows){
  const end=start+rows.length,cells={};
  if(end>rowLimit)throw Error('历史云表行数超出编辑器上限：'+sheet.name);
  rows.forEach((values,i)=>values.forEach((value,c)=>{
    if(text(value))cells[(start+i)+':'+c]={v:String(value)};
  }));
  const rowCount=end<=sheet.rowCount?sheet.rowCount:Math.ceil(end/50)*50;
  return {id:sheet.id,name:sheet.name,colCount:sheet.colCount,rowCount,cells};
}

function libraryRows(book,lab,links){
  if(!links.size)return;
  const [left,right]=book.payload.sheets,a=tail(left,0),b=tail(right,0);
  // Validate both existing sheets and the full registry, never replace their checkpoint.
  initialCheckpoint(lab,book.payload);
  const base=book.sync?.base || [],known=new Set(base.map(([no])=>text(no)));
  if(known.size!==base.length)throw Error('历史云表同步基线编号重复');
  const ids=new Set([...links.values()].map(row=>row.id));
  const samples=lab.SAMPLES.filter(s=>ids.has(s.oid)),owners=new Set(samples.map(s=>s.id));
  const libs=lab.LIBRARIES.filter(lib=>{
    if(!owners.has(lib.sid))return false;
    const no=text(lib.no),exists=a.numbers.has(no);
    if(exists!==known.has(no))throw Error('历史文库编号与手工行或同步基线冲突：'+no);
    return !exists;
  });
  if(!libs.length)return;

  // Seed identities on BOTH tabs before pulling, including submitted and archived
  // records. Only the new block participates: no pending user edit can be pushed.
  const start=Math.max(a.start,b.start);
  const sheets=book.payload.sheets.map((sheet,i)=>block(sheet,start,libs.map(lib=>{
    const data=lab.LD[lib.id];
    return editorColumns[i].map(key=>{
      if(key==='seqno')return text(lib.no);
      if(key==='cdnat' || key==='libtotal')return data?.lib?.[key];
      if(key==='qcReport')return data?.seq?.qcReport;
    });
  })));
  const source={previewScenarios:lab.previewScenarios,ORDERS:[...links.values()],SAMPLES:samples,LIBRARIES:libs,
    ORD:Object.fromEntries([...ids].map(id=>[id,{order:lab.ORD[id]?.order}])),
    D:Object.fromEntries(samples.map(s=>[s.id,{voided:lab.D?.[s.id]?.voided}])),
    LD:Object.fromEntries(libs.map(l=>[l.id,lab.LD[l.id]]))};
  const {book:added}=syncWorkbook({document:book.document,payload:{sheets}},source,{documentId:'demo',baseRevision:book.revision});
  return {sheets:added.payload.sheets,base:added.sync.base,total:a.numbers.size+libs.length,count:libs.length};
}

function financialRows(order,info,receipt){
  const {no,sign,data={}}=order,s=sign?.snapshot;
  if(!s || s.orderId!==order.id || s.orderNo!==no || s.customerId!==order.customerId || !receipt)
    throw Error('历史签认或票款归属不符：'+no);
  const total=fen(s.total),unit=fen(s.unitPrice)/100,invoiced=fen(receipt.invoiced),paid=fen(receipt.paid);
  if(invoiced>total || paid>total)throw Error('历史票款超出签认金额：'+no);
  const service=s.serviceType || order.serviceType,pure=analysisOnly({...order,serviceType:service});
  const sales=data.salesname || info.salesname,company=order.companyName || info.custorg,customer=order.customerName || info.custname;
  const day=businessDate(order.at),signed=businessDate(s.signedAt || sign.signedAt) || day,started=businessDate(order.actualStartedAt);
  const amount=total/100,due=(total-paid)/100,status=!due?'已结清':paid?'部分回款':invoiced?'已开票未回':'未回款';
  const projectNote=[s.signNo,started && '开工 '+started].filter(Boolean).join(' · ');
  const receiptNote=[s.signNo,paid && '结算口径含抵扣、代收'].filter(Boolean).join(' · ');
  // The legacy 实收款 column is actualIncome (signed amount less discounts);
  // 已回款 is the actual allocation. These signed history orders have no discounts.
  return {
    projects:[day,sales,company,customer,info.lab || data.lab,no,info.kittype || data.kit || service,
      info.species || data.species,info.stype || data.stype,order.sampleCount ?? order.samples?.length ?? s.quantity,
      pure?0:unit,pure?unit:0,0,amount,amount,invoiced/100,(total-invoiced)/100,paid/100,
      Math.max(0,invoiced-paid)/100,due,projectNote],
    payments:[sales,customer,info.agent || s.signer,no,amount,'',signed,'',invoiced?company:'',invoiced?'云准':'',
      receipt.invoiceDate,receipt.invoiceNo,invoiced/100,receipt.paymentDate,paid/100,due,status,receiptNote]
  };
}

// Input is the three GET workbook responses, not the server's [id,entry] pairs.
export function addHistoryBooks(books,lab,orders,receipts){
  const counts={libraries:0,projects:0,payments:0};
  if(!orders.length)return counts;
  if(books.length!==3)throw Error('历史云表清单不符');
  const demo=workbook(books,'demo',editorColumns.map(cols=>cols.length));
  const projects=workbook(books,'projects',[21]),payments=workbook(books,'payments',[18]);
  const batch=unique(orders,'id');unique(orders,'no');
  const links=unique(lab.ORDERS.filter(row=>batch.has(row.sourceOrderId)),'sourceOrderId');
  const entries=orders.map(order=>{
    const row=links.get(order.id);
    if(row && ['no','customerId','salesId'].some(key=>row[key] && row[key]!==order[key]))
      throw Error('历史实验订单归属不符：'+order.no);
    const info=row && lab.ORD[row.id]?.order;
    return financialRows(order,info || {},receipts.get(order.no));
  });
  const changes=new Map();
  const labs=libraryRows(demo,lab,links);
  if(labs){changes.set(demo,labs.sheets);counts.libraries=labs.count;}
  for(const [book,column] of [[projects,5],[payments,3]]){
    const id=book.document.id,sheet=book.payload.sheets[0],{start,numbers}=tail(sheet,column);
    const rows=entries.map(entry=>entry[id]).filter(row=>!numbers.has(text(row[column])));
    if(rows.length)changes.set(book,[block(sheet,start,rows)]);
    counts[id]=rows.length;
  }

  // Commit only after all three projections, identities and capacities checked out.
  const now=Date.now();
  for(const [book,blocks] of changes){
    blocks.forEach(({cells,rowCount},i)=>{
      const sheet=book.payload.sheets[i];
      Object.assign(sheet.cells,cells);sheet.rowCount=rowCount;
    });
    if(book===demo){
      book.sync??={};(book.sync.base??=[]).push(...labs.base);
      if(Object.hasOwn(book.sync,'totalRows'))book.sync.totalRows=labs.total;
    }
    book.revision=++book.document.revision;
    book.document.updatedAt=Math.max(now,(book.document.updatedAt || 0)+1);
  }
  return counts;
}
