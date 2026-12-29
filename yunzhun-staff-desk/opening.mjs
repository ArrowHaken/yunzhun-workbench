import {businessDate,fen} from './settlement.mjs';

const columns=['客户编号','历史订单数','历史应收','历史已结算','历史已开票','期初余额','原始单号或备注'];
const keys=['customerId','count','amount','paid','issued','advance','note'];
const amounts=keys.slice(2,6);
const trim=v=>String(v??'').trim();
const maxRows=5000;

export async function openingTemplate(ExcelJS,customers){
  const wb=new ExcelJS.Workbook();
  const sheet=wb.addWorksheet('历史订单',{views:[{state:'frozen',ySplit:1}]});
  sheet.columns=columns.map((header,i)=>({header,width:[24,16,18,18,18,20,48][i]}));
  sheet.getColumn(1).numFmt='@';
  for(let i=3;i<=6;i++)sheet.getColumn(i).numFmt='#,##0.00';
  const refs=wb.addWorksheet('客户编号对照',{views:[{state:'frozen',ySplit:1}]});
  refs.columns=['客户编号','客户','单位','组别'].map((header,i)=>({header,width:[24,20,42,24][i]}));
  for(const c of customers)if(!c.pending)refs.addRow([c.id,c.name,c.company,c.groupName]);
  for(const ws of [sheet,refs]){
    ws.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};
    ws.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF155541'}};
    ws.getRow(1).height=22;
  }
  return wb.xlsx.writeBuffer();
}

export async function readOpening(body,ExcelJS){
  let lines;
  if(body.file){
    if(typeof body.file!=='string' || body.file.length>2800000)throw Error('请上传不超过 2 MB 的 xlsx 文件');
    const wb=new ExcelJS.Workbook();
    try{await wb.xlsx.load(Buffer.from(body.file,'base64'));}catch{throw Error('不能读取工作簿，请使用历史订单模板');}
    const ws=wb.worksheets[0];
    if(!ws || ws.rowCount>maxRows+1 || ws.columnCount>columns.length)throw Error('请检查模板列数，单批最多 5000 行');
    lines=[];
    ws.eachRow({includeEmpty:true},row=>{
      const cells=keys.map((_,i)=>row.getCell(i+1).value);
      if(cells.some(v=>v!=null && !['string','number'].includes(typeof v)))throw Error('第 '+row.number+' 行须使用文本和数值，不能使用公式');
      lines.push(cells);
    });
  }else lines=String(body.text??'').split(/\r?\n/).map(line=>line.split('\t'));
  const header=columns.every((label,i)=>trim(lines[0]?.[i])===label || (i===5 && trim(lines[0]?.[i])==='期初预付余额'));
  if(body.file && !header)throw Error('表头不符，请使用历史订单模板');
  return lines.flatMap((line,i)=>{
    if((!i && header) || !line.some(trim))return [];
    if(line.length<6 || line.length>7)throw Error('第 '+(i+1)+' 行列数不符，须按模板填写');
    return [Object.fromEntries(keys.map((key,j)=>[key,trim(line[j])]))];
  });
}

// Both preview and commit derive the customer snapshot from the source rows.
export function openingGroups(rows,at,today,book){
  if(!Array.isArray(rows) || !rows.length || rows.length>maxRows)throw Error('请提供 1 至 5000 行历史订单');
  if(!at || at>today)throw Error('请核对期初日期');
  const clients=new Map(book.customers.filter(c=>!c.billingGroupId).map(c=>[c.id,c])),groups=new Map();
  const existing=new Set(book.clients.filter(c=>c.openingId).map(c=>c.customerId));
  const overlap=new Set([...book.rows,...book.entries].filter(r=>businessDate(r.date || r.at)<=at).map(r=>r.customerId));
  for(const [i,r] of rows.entries()){
    const customerId=trim(r?.customerId),client=clients.get(customerId),note=trim(r?.note);
    const fail=message=>{throw Error('数据第 '+(i+1)+' 行 · '+customerId+'：'+message);};
    if(!client)fail('未找到已复核的客户编号');
    if(existing.has(customerId))fail('已导入期初，不能重复导入');
    if(overlap.has(customerId))fail('期初日期须早于该客户已有订单及流水');
    if(!/^\d{1,7}$/.test(trim(r.count)))fail('历史订单数须为非负整数');
    if(note.length>1000)fail('备注过长');
    if(!groups.has(customerId))groups.set(customerId,{customerId,at,count:0,amount:0,paid:0,issued:0,advance:0,note:''});
    const g=groups.get(customerId);
    g.count+=Number(r.count);
    const line={};
    for(const key of amounts){
      try{line[key]=fen(r[key]);}catch(e){fail(columns[keys.indexOf(key)]+'：'+e.message);}
      g[key]+=line[key];
      if(g[key]>=1e13)fail('客户合计金额过大');
    }
    if(line.paid>line.amount)fail('已结算不能超过历史应收，超收部分须计入期初余额');
    if(!Number(r.count) && (line.amount || line.issued || !line.advance))fail('请核对历史订单数');
    if(note)g.note+=(g.note?'；':'')+note;
  }
  return Array.from(groups.values(),g=>{
    if(g.note.length>32000)throw Error(g.customerId+'：原始单号或备注合计过长，请精简后重试');
    for(const k of amounts)g[k]/=100;
    return g;
  });
}
