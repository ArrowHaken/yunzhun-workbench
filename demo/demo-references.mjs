import {labRules} from './lab-rules.mjs';

function check(condition,message){if(!condition)throw Error('文库编号核对未通过：'+message);}
const refs=sheet=>Object.entries(sheet.cells).filter(([key,cell])=>/^\d+:0$/.test(key) && cell?.v);

// Validation only: never infer an ID from a display label or a spreadsheet row.
export function checkDemoReferences(lab,book){
  const {rules}=labRules(),numbers=new Set(),owners=new Map(),bySample=new Map();
  const samples=new Map(lab.SAMPLES.map(s=>[s.id,s]));
  for(const lib of lab.LIBRARIES){
    const sample=samples.get(lib.sid),kit=lab.ORD[sample?.oid]?.order?.kittype;
    const rule=rules.get(kit),number=/\d+/.exec(lib.no)?.[0];
    check(sample && rule && number && Number.isSafeInteger(+number) && +number>0,'归属或规则缺失');
    check(!numbers.has(lib.no) && (!owners.has(+number) || owners.get(+number)===lib.sid),'文库号或流水号重复');
    numbers.add(lib.no);owners.set(+number,lib.sid);
    if(!bySample.has(lib.sid))bySample.set(lib.sid,new Set(rule.pre.map((p,i)=>p+number+(rule.suf?.[i] || ''))));
    check(bySample.get(lib.sid).delete(lib.no),'前缀、后缀或同组流水不符');
  }
  check([...bySample.values()].every(missing=>!missing.size),'同组文库不完整');
  const sheets=book.payload.sheets;
  check(sheets[0]?.id==='sheet-1' && sheets[1]?.id==='sheet-seq','工作簿结构不符');
  const [a,b]=sheets.slice(0,2).map(sheet=>{
    const rows=refs(sheet),ids=new Set(rows.map(([,cell])=>cell.v));
    check(rows.length===ids.size && [...ids].every(id=>numbers.has(id)),'云表编号重复或没有对应文库');
    return ids;
  });
  check(a.size===b.size && [...a].every(no=>b.has(no)),'两张云表编号不对应');
  return {libraries:numbers.size,sheetRows:a.size};
}

// One isolated December snapshot predates plan-based numbering. Refuse any
// partial match, edited placeholder or downstream reference, including history.
export function cleanDemoReferences(saved,books,store,archive){
  const records=structuredClone(saved),lab=records.lab,next=structuredClone(books),book=next.get('demo');
  check(saved.schema===1 && lab.previewScenarios===1 && book?.document.id==='demo','非隔离快照');
  const tokens=[],changed=new Set(),orderNo='PO-20261223-01';
  const old=lab.LIBRARIES.filter(lib=>lib.no?.startsWith(orderNo+'-'));
  if(old.length){
    const order=lab.ORDERS.find(o=>o.no===orderNo);
    const samples=lab.SAMPLES.filter(s=>s.oid===order?.id);
    check(old.length===3 && samples.length===3 && order?.sourceOrderId && !order.arch &&
      lab.ORD[order.id]?.order?.kittype==='10X 5端 v3（GEMX）+TCR' && !lab.LOADPLAN.some(p=>p.orderId===order.id),'原订单已变更');
    for(const [i,s] of samples.entries()){
      const lib=old.find(l=>l.sid===s.id),load=lab.D[s.id]?.load || {};
      check(lib?.no===orderNo+'-0'+(i+1) && lib.id===`ref-${order.sourceOrderId}-${i+1}` &&
        !s.st?.load && !s.runName && !s.voided && !s.loadExcluded && !s.sourceSampleId &&
        Object.keys(load).every(k=>k==='emul' && load[k]==='1') &&
        Object.keys(lib).every(k=>['id','sid','no','st'].includes(k)) && !Object.keys(lib.st).length &&
        Object.entries(lab.LD[lib.id]).every(([k,v])=>['lib','seq','add'].includes(k) && JSON.stringify(v)==='{}'),
        '原占位文库已有记录');
      tokens.push(lib.id,lib.no);delete lab.LD[lib.id];
    }
    lab.LIBRARIES=lab.LIBRARIES.filter(l=>!old.includes(l));order.planRequired=true;
    lab.rev++;lab.updatedAt=new Date().toISOString();
  }
  for(const [i,sheet] of book.payload.sheets.slice(0,2).entries()){
    const found=new Set();
    for(const [pos,{v:no}] of refs(sheet)){
      if(!/^YZ26\d{4}$/.test(no) || +no.slice(4)<48 || +no.slice(4)>126)continue;
      check(!found.has(no),'占位号重复');found.add(no);
      const start=pos.split(':')[0]+':';
      for(const [key,cell] of Object.entries(sheet.cells))if(key.startsWith(start)){
        const c=key.slice(start.length);
        check(Object.keys(cell).length===1 && (c==='0' || (!i && ['5','14'].includes(c) && cell.v==='SPRI')),'占位行已有内容');
        delete sheet.cells[key];
      }
    }
    if(!i)for(const no of found)changed.add(no);
    else check(found.size===changed.size && [...found].every(no=>changed.has(no)),'两表占位不对应');
  }
  check(!changed.size || changed.size===79,'占位范围变化');
  if(changed.size){
    tokens.push(...changed);book.document.revision++;book.document.updatedAt=Date.now();
    if(book.sync?.totalRows!=null)book.sync.totalRows=refs(book.payload.sheets[0]).length;
  }
  const rest=JSON.stringify([records,[...next],store,archive]);
  check(!tokens.some(t=>rest.includes(t)),'存在关联数据，请保留原件人工核对');
  const stats=checkDemoReferences(lab,book);
  return {records,books:next,stats:{...stats,removedLibraries:old.length,removedRows:changed.size}};
}
