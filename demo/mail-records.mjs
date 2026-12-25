// Keep the vendor's original reference even when staff resolve a different OA number.
export function linkMail(record,targets,byRef,automatic=false){
  const inputs=record.refs.length?record.refs:[''];
  if(!Array.isArray(targets) || targets.length!==inputs.length || new Set(targets).size!==targets.length)return [];
  const links=[];
  for(const [i,ref] of targets.entries()){
    const row=byRef.get(ref);
    if(!row || row.locked || (automatic && record.orderNo && record.orderNo!==row.orderNo))return [];
    links.push({inputRef:inputs[i],ref,orderNo:row.orderNo,orderId:row.orderId,libraryId:row.libraryId});
  }
  return links;
}

function currentLinks(mail,byRef){
  return mail.links.every(link=>{
    const row=byRef.get(link.ref);
    return row && row.orderId===link.orderId && row.libraryId===link.libraryId && row.orderNo===link.orderNo;
  })?mail.links:[];
}

// An email can cover several orders. Share only the relevant rows with each order;
// a common attachment for multiple orders stays in the mail archive.
export function linkedReports(mail,byRef){
  const links=currentLinks(mail,byRef),orders=new Set(links.map(link=>link.orderId));
  const {id,vendor,receivedAt,reportDate,externalNo,at,source}=mail;
  return [...orders].map(orderId=>{
    const group=links.filter(link=>link.orderId===orderId);
    const mapping=new Map(group.map(link=>[link.inputRef,link.ref]));
    const select=items=>items.filter(item=>item.ref?mapping.has(item.ref):orders.size===1)
      .map(item=>({...item,ref:mapping.get(item.ref) || ''}));
    return {id,vendor,receivedAt,reportDate,externalNo,at,source,orderId,refs:group.map(link=>link.ref),
      libraryIds:group.map(link=>link.libraryId),note:'',fields:select(mail.fields),files:select(mail.files)};
  });
}

function describe(record,byRef){
  const {id,source,subject,sender,receivedAt,reportDate,externalNo,vendor,refs,orderNo,at}=record;
  const mapped=record.links?currentLinks(record,byRef):refs.map(ref=>({ref,inputRef:ref,orderNo:byRef.get(ref).orderNo}));
  const links=mapped.map(({ref,orderNo,inputRef})=>({ref,orderNo,inputRef,runName:byRef.get(ref).runName}));
  return {id,source,subject,sender,receivedAt,reportDate,externalNo,vendor,refs,orderNo,at,links,
    fieldCount:record.fields.length,fileCount:record.files.length,pending:!links.length};
}

const recordDate=r=>r.receivedAt || r.reportDate || '';
export function mailView(params,mail,reports,byRef){
  const records=[...mail,...reports.filter(r=>!r.source || r.source==='manual')];
  if(params.has('id')){
    const record=records.find(r=>r.id===params.get('id'));
    if(!record)return null;
    const {fields,files,note,raw,warning}=record;
    const summary=describe(record,byRef);
    const expired=summary.pending && !!record.links?.length;
    return {record:{...summary,fields,files,note,raw,expired,
      warning:expired?'原订单或文库已变更，保留原件，暂不关联同号文库。':warning}};
  }
  const status=params.get('status'),vendor=params.get('vendor'),source=params.get('source');
  const from=params.get('from'),to=params.get('to'),size=30;
  const words=(params.get('q') || '').trim().slice(0,250).toLowerCase().split(/\s+/).filter(Boolean);
  const vendors=new Set(),items=[];
  const counts={all:0,pending:0,linked:0};
  for(const record of records){
    vendors.add(record.vendor);
    const date=recordDate(record);
    if(vendor && record.vendor!==vendor || source && record.source!==source || (from || to) && !date || from && date<from || to && date>to)continue;
    const row=describe(record,byRef);
    if(words.length){
      const content=[row.vendor,row.externalNo,row.subject,row.sender,row.orderNo,row.receivedAt,row.reportDate,record.note,...row.refs,
        ...row.links.flatMap(l=>[l.ref,l.orderNo,l.runName]),...record.fields.flatMap(f=>[f.name,f.value,f.unit]),
        ...record.files.map(f=>f.name)].join('\n').toLowerCase();
      if(!words.every(word=>content.includes(word)))continue;
    }
    const key=row.pending?'pending':'linked';
    counts.all++;counts[key]++;
    if(!status || status==='all' || key===status)items.push(row);
  }
  items.sort((a,b)=>recordDate(b).localeCompare(recordDate(a)) || b.at.localeCompare(a.at));
  const pages=Math.max(1,Math.ceil(items.length/size));
  const page=Math.min(pages,Math.max(1,parseInt(params.get('page'),10) || 1));
  return {items:items.slice((page-1)*size,page*size),page,pages,total:items.length,counts,vendors:[...vendors].sort()};
}
