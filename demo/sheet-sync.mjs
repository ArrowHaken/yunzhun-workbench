// Only the isolated workbook has two editable ends. Match identities, never row positions.
import {editorColumns} from '../yunzhun-gridsheet/server/sheet-layout.mjs';
import {labRules} from './lab-rules.mjs';

const fixed=new Set(['cdnap','libp']);
const localOnly=new Set(['seqno','qcReport','cdnat','libtotal',...fixed]);
const text=v=>String(v ?? '').trim();
const canonical=(key,v)=>/date$/i.test(key)?text(v).replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3'):text(v);
const cell=(s,r,c)=>text(s.cells[r+':'+c]?.v);
const put=(s,r,c,v)=>{const k=r+':'+c;s.cells[k]={...s.cells[k],v};};
const demulColumn=editorColumns[0].indexOf('demul');
const quantityKeys=['orderG','orderM'];
const sequencingColumns=new Map(['plat','readlen',...quantityKeys].map(key=>[key,editorColumns[1].indexOf(key)]));
const platforms=new Map([['illumina','illumina'],['novaseq','NovaSeq'],['nova','NovaSeq'],['华大','华大'],['真迈','真迈']]);
const field=v=>typeof v==='string' && !/^[=+@-]|[\r\n\t]/.test(v.trim())?v.trim():'';
const quantity=v=>/^\d+(?:\.\d+)?$/.test(text(v)) && Number.isFinite(Number(v)) && Number(v)>0?text(v):'';

// '+' separates receipts in arrival order. Only an explicitly incremental
// receipt is added. Keep the OA numeric field usable by its existing totals.
const receiptKey={outG:'outGTrace',outM:'outMTrace'};
function confirmed(trace){
  if(trace.length>2048 || !/^\d+(?:\.\d+)?(?:\+(?:新增)?\d+(?:\.\d+)?)+$/.test(trace))return '';
  const values=trace.split('+');
  let total=values.shift();
  for(const value of values){
    if(!value.startsWith('新增')){total=value;continue;}
    const delta=value.slice(2),decimals=v=>v.split('.')[1]?.length || 0;
    const places=Math.max(decimals(total),decimals(delta));
    const scaled=v=>BigInt(v.replace('.','')+'0'.repeat(places-decimals(v)));
    const sum=String(scaled(total)+scaled(delta)).padStart(places+1,'0');
    total=places?sum.slice(0,-places)+'.'+sum.slice(-places):sum;
  }
  return total;
}
function oaCell(record,key){
  const value=canonical(key,record?.[key]);
  if(!receiptKey[key])return value;
  const trace=text(record?.[receiptKey[key]]);
  return trace && value && confirmed(trace)===value?trace:value;
}

function demulDefault(kit){
  if(!kit)return '';
  const matches=Object.entries(labRules().demulDefault || {}).filter(([key])=>kit.includes(key));
  return matches.length===1?matches[0][1]:'';
}

function sequencingDefaults(info,lib,solo,seq){
  if(!info || info.noseq===true || info.noseq==='true' || info.seqmode==='不测序')return {};
  const platform=field(info.platform),length=/^(PE|SE)?([1-9]\d{0,3})$/i.exec(text(info.readlen));
  const plat=platforms.get(platform.toLowerCase()) || platform;
  const readlen=length && (length[1] || ['50','100','150'].includes(length[2]))?(length[1]?.toUpperCase() || 'PE')+length[2]:'';
  const parts=Array.isArray(info.parts)?info.parts.filter(p=>p && typeof p==='object'):[];
  // A single order can have several parts and several samples. A row index or
  // a sample's display name is never an association to a particular part.
  const name=field(lib.partName) || field(lib.type);
  const candidates=parts.some(p=>text(p.ref))?parts.filter(p=>text(p.ref)===text(lib.no)):
    name?parts.filter(p=>field(p.name)===name):!solo?[]:parts.length===1?parts:parts.filter(p=>field(p.name)==='主库');
  const defaults={plat,readlen,model:field(seq.model) || field(info.model) || (/^(?:NovaSeq (?:X Plus|6000)|Illumina (?:X plus|NovaSeq 6000))$/i.test(plat)?plat:''),
    partsText:parts.filter(p=>quantity(p.amount)).map(p=>[field(p.name),quantity(p.amount),field(p.unit)].filter(Boolean).join(' ')).join('；')};
  if(candidates.length===1 && !quantityKeys.some(key=>text(seq[key]))){
    const unit=field(candidates[0].unit).toUpperCase(),value=quantity(candidates[0].amount);
    if(value && (unit==='G' || unit==='M'))defaults['order'+unit]=value;
  }
  return defaults;
}

function positions(sheet,i){
  if(!sheet || sheet.id!==['sheet-1','sheet-seq'][i] || sheet.colCount!==editorColumns[i].length || !sheet.cells)
    throw Error('工作表结构有变化，请核对原表');
  const ids=new Map(),occupied=new Set();
  for(const [pos,item] of Object.entries(sheet.cells)){
    if(!text(item?.v))continue;
    const [r,c]=pos.split(':').map(Number);
    if(!Number.isInteger(r) || r<0 || r>=sheet.rowCount || !Number.isInteger(c) || c<0 || c>=sheet.colCount)throw Error('单元格位置无效');
    occupied.add(r);
    if(c)continue;
    const id=text(item.v);
    if(ids.has(id))throw Error(sheet.name+'：编号重复 '+id);
    ids.set(id,r);
  }
  if(occupied.size!==ids.size)throw Error(sheet.name+'：有记录缺少编号');
  return ids;
}
function pair(payload){
  const [a,b]=editorColumns.map((_,i)=>positions(payload.sheets[i],i));
  if(a.size!==b.size || [...a.keys()].some(id=>!b.has(id)))throw Error('两张表的编号不对应，请先核对');
  return [a,b];
}
export function fixedValues(payload,previous){
  const [rows]=pair(payload),old=previous && pair(previous)[0];
  if(old && [...old.keys()].some(no=>!rows.has(no)))throw Error('原有编号不能删除或替换');
  for(const [no,r] of rows)for(const key of fixed){
    const c=editorColumns[0].indexOf(key),sheet=payload.sheets[0];
    const value=cell(sheet,r,c),was=old?.has(no)?cell(previous.sheets[0],old.get(no),c):'';
    if(previous && value && value!==(was || 'SPRI'))throw Error('固定值不可修改：'+no);
    if(!value)put(sheet,r,c,was || 'SPRI');
  }
}

function stages(i,c){
  const cols=editorColumns[i];
  if(i===0)return ['lib',c<cols.indexOf('libdate')?'amplification':'library_prep'];
  const key=c<cols.indexOf('addG')?'seq':'add';return [key,key];
}
function registry(lab){
  const samples=new Map(lab.SAMPLES.map(s=>[s.id,s])),orders=new Map(lab.ORDERS.map(o=>[o.id,o]));
  if(samples.size!==lab.SAMPLES.length || orders.size!==lab.ORDERS.length ||
    new Set(lab.LIBRARIES.map(l=>l.id)).size!==lab.LIBRARIES.length)throw Error('实验台样本、订单或文库标识重复');
  const rows=new Map(),counts=new Map();
  for(const {sid} of lab.LIBRARIES)counts.set(sid,(counts.get(sid) || 0)+1);
  for(const lib of lab.LIBRARIES){
    const no=text(lib.no),sample=samples.get(lib.sid),order=orders.get(sample?.oid);
    if(!no || !lib.id || !sample?.id || !order?.id || rows.has(no))throw Error('实验台编号为空、重复或缺少归属：'+no);
    const excluded=sample.loadExcluded===true || lib.loadExcluded===true;
    const locked=!!(excluded || order.arch || order.archivedAt || order.cancelled || order.voided || order.deletedAt ||
      sample.voided || lib.voided || lab.D?.[sample.id]?.voided);
    const batch=lab.ORD?.[order.id] || {},seq=lab.LD?.[lib.id]?.seq || {};
    const defaults=excluded?{}:sequencingDefaults(batch.order,lib,counts.get(lib.sid)===1,seq);
    const kittype=field(lab.D?.[sample.id]?.load?.kittype2) || field(batch.load?.kittype2) || field(batch.order?.kittype);
    rows.set(no,{lib,locked,excluded,order,sample,batch,seq,defaults,kittype});
  }
  return rows;
}

function viewRow(lab,{order,sample,batch,seq,defaults,excluded,kittype}){
  const load=lab.D?.[sample.id]?.load;
  const row={orderNo:text(order.no),runName:field(sample.runName),loadExcluded:excluded};
  if(excluded)return row;
  return {...row,ldate:canonical('ldate',text(load?.ldate) || batch.load?.ldate),
    kittype,
    model:defaults.model || '',partsText:defaults.partsText || '',
    plat:text(seq.plat) || defaults.plat || '',readlen:text(seq.readlen) || defaults.readlen || '',
    orderG:text(seq.orderG) || defaults.orderG || '',orderM:text(seq.orderM) || defaults.orderM || '',
    receivedG:oaCell(seq,'outG'),receivedM:oaCell(seq,'outM')};
}

// Only display fields; no customer records or editable workbook addresses.
export function sequencingView(lab){
  const view=new Map();
  for(const [ref,link] of registry(lab))view.set(ref,viewRow(lab,link));
  return view;
}

function rowDefaults(sheet,r,defaults){
  if(!quantityKeys.some(key=>cell(sheet,r,sequencingColumns.get(key))))return defaults;
  const copy={...defaults};
  for(const key of quantityKeys)if(!cell(sheet,r,sequencingColumns.get(key)))delete copy[key];
  return copy;
}
function unitConflict(sheet,r,seq){
  const local=quantityKeys.filter(key=>cell(sheet,r,sequencingColumns.get(key)));
  const checked=quantityKeys.filter(key=>text(seq[key]));
  return local.length===1 && checked.length===1 && local[0]!==checked[0]?local[0]:null;
}

// Opening a workbook is a projection only. Appending rows and recording a
// checkpoint still require the explicit, revision-checked sync below.
export function withSequencingDefaults(entry,lab){
  if(entry?.document?.id!=='demo' || lab?.previewScenarios!==1)return entry;
  let first,rows,links,base;
  try{[first,rows]=pair(entry.payload);links=registry(lab);base=new Map(entry.sync?.base || []);}
  catch{return entry;} // Keep a mismatched workbook readable for reconciliation.
  let result=entry;
  const oaRows=[];
  for(const [no,r] of rows){
    const link=links.get(no);
    if(!link)continue;
    if(text(link.order.no))oaRows.push({ref:no,...viewRow(lab,link),custname:link.excluded?'':field(link.batch.order?.custname)});
    if(link.locked)continue;
    const row=first.get(no),grid=cell(entry.payload.sheets[0],row,demulColumn);
    if(!grid || grid===base.get(no)?.autoDemul){
      const value=text(lab.LD?.[link.lib.id]?.lib?.demul) || demulDefault(link.kittype);
      if(value!==grid){
        if(result===entry)result=structuredClone(entry);
        put(result.payload.sheets[0],row,demulColumn,value);
      }
    }
    const defaults=rowDefaults(entry.payload.sheets[1],r,link.defaults);
    const conflict=unitConflict(entry.payload.sheets[1],r,link.seq);
    for(const [key,c] of sequencingColumns){
      if(conflict && quantityKeys.includes(key))continue;
      if(cell(entry.payload.sheets[1],r,c))continue;
      const value=text(link.seq[key]) || defaults[key];
      if(!value)continue;
      if(result===entry)result=structuredClone(entry);
      put(result.payload.sheets[1],r,c,value);
    }
  }
  // This GET-only projection is deliberately outside document/payload/sync.
  return oaRows.length?{...result,oaRows}:result;
}
export function initialCheckpoint(lab,payload){
  const rows=pair(payload),base=[];
  for(const [no,{lib,locked,kittype}] of registry(lab)){
    if(!rows[0].has(no))continue;
    const record={};
    // Mark an originally blank cell, never a prediction of what the user saw.
    if(!locked && !text(lab.LD[lib.id]?.lib?.demul) && !cell(payload.sheets[0],rows[0].get(no),demulColumn) && demulDefault(kittype)){
      record.autoDemul='';
    }
    editorColumns.forEach((cols,i)=>cols.forEach((key,c)=>{
      if(localOnly.has(key))return;
      const [stage]=stages(i,c),v=oaCell(lab.LD[lib.id]?.[stage],key);
      if(v && v===canonical(key,cell(payload.sheets[i],rows[i].get(no),c)))record[key]=v;
    }));
    base.push([no,record]);
  }
  return {base};
}

export function syncWorkbook(entry,source,request){
  if(!entry || entry.document.id!=='demo' || request.documentId!=='demo' || request.baseRevision!==entry.document.revision)
    throw Error('云表版本已变化，请核对本地修改后重新打开');
  if(source.previewScenarios!==1)throw Error('未连接演示实验台');
  const lab=structuredClone(source),book=structuredClone(entry),{payload,document}=book;
  delete book.oaRows;
  const rows=pair(payload),registryRows=registry(lab),base=new Map(book.sync?.base || []);
  const conflicts=[],stats={pulled:0,pushed:0,added:0,locked:0,oaRows:registryRows.size};
  for(const [no,link] of registryRows){
    const {lib,locked,excluded}=link;
    if(excluded)continue;
    if(!rows[0].has(no)){
      if(base.has(no))throw Error('已关联编号被移除：'+no);
      if(locked)continue;
      rows.forEach((map,i)=>{
        const sheet=payload.sheets[i],r=Math.max(-1,...map.values())+1;
        sheet.rowCount=Math.max(sheet.rowCount,r+1);map.set(no,r);put(sheet,r,0,no);
      });
      stats.added++;
    }
    const last=base.get(no) || {};
    const defaults=locked?{}:rowDefaults(payload.sheets[1],rows[1].get(no),link.defaults);
    const conflict=unitConflict(payload.sheets[1],rows[1].get(no),link.seq);
    editorColumns.forEach((cols,i)=>{
      const sheet=payload.sheets[i],r=rows[i].get(no);
      cols.forEach((key,c)=>{
        if(localOnly.has(key))return;
        if(conflict && quantityKeys.includes(key)){
          if(key===conflict)conflicts.push({no,key,sheet:sheet.name,row:r+1,col:c+1});
          return;
        }
        const [stage,step]=stages(i,c),prior=last[key] || '';
        const grid=canonical(key,cell(sheet,r,c)),oa=oaCell(lab.LD[lib.id]?.[stage],key);
        if(key==='demul' && locked && !oa && grid===last.autoDemul)return;
        if(key==='demul' && !locked){
          // Only a blank or our own unchanged projection can follow a corrected source.
          // Keep an unmarked historical value even if it happens to match the default.
          const value=oa || demulDefault(link.kittype);
          if(!grid || grid===last.autoDemul || (last.autoDemul!==undefined && grid===value)){
            if(grid!==value){put(sheet,r,c,value);stats.pulled++;}
            if(!oa && value)last.autoDemul=value;else delete last.autoDemul;
            if(oa)last[key]=oa;else delete last[key];
            return;
          }
          delete last.autoDemul;
          if(!oa && !prior && grid===value){last[key]=grid;return;}
        }
        // A displayed order default may also arrive in a whole-workbook save.
        // It is not an edit to the lab draft, even on a later sync.
        const fallback=stage==='seq' && defaults[key];
        if(!oa && fallback && (!grid || grid===fallback)){
          if(!grid){put(sheet,r,c,fallback);stats.pulled++;}
          last[key]=fallback;return;
        }
        if(grid===oa){if(oa)last[key]=oa;else delete last[key];return;}
        if(!oa && prior===grid && (sequencingColumns.has(key) || key==='demul'))return;
        // An empty value never erases the other side. Once both sides differ from the
        // checkpoint neither wins, even when the new values arrived on different days.
        if(!grid || (oa && grid===prior)){
          put(sheet,r,c,oa);last[key]=oa;stats.pulled++;return;
        }
        const status=lib.st?.[step]?.state;
        if(locked || lib.st?.[stage]?.state==='已提交' || (status && !['in_progress','填写中','未开始'].includes(status))){
          stats.locked++;return;
        }
        const traceKey=receiptKey[key],trace=traceKey && grid.includes('+');
        const effective=trace?confirmed(grid):grid;
        if(oa && oa!==prior || grid.startsWith('=') || grid.length>2048 || !effective){
          conflicts.push({no,key,sheet:sheet.name,row:r+1,col:c+1});return;
        }
        const record=lab.LD[lib.id]??={},target=record[stage]??={};
        target[key]=effective;
        if(trace)target[traceKey]=grid;
        else if(traceKey && oa.includes('+'))delete target[traceKey];
        last[key]=grid;stats.pushed++;
      });
    });
    base.set(no,last);
  }
  fixedValues(payload);
  const now=Date.now();
  if(stats.pushed){lab.rev++;lab.updatedAt=new Date(now).toISOString();}
  if(stats.pulled || stats.added){document.revision++;document.updatedAt=now;}
  book.sync={base:[...base],lastSyncAt:now,lastSyncStats:stats,conflicts,totalRows:rows[0].size};
  return {book,lab,summary:{stats,conflicts,pushedOk:stats.pushed,revision:document.revision}};
}
