import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {createOcrReader} from '../demo/count-reader.mjs';
import {businessDate} from './settlement.mjs';

const imageLimit=3*1024*1024;
export const invoiceBodyLimit=4*imageLimit/3+16064;

export async function invoicePhoto(input){
  const bad=()=>Error('请选择 3 MB 以内的 JPEG、PNG 或 WebP 发票照片');
  if(typeof input!=='string' || input.length>4*imageLimit/3+32)throw bad();
  const match=/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input);
  if(!match)throw bad();
  const bytes=Buffer.from(match[2],'base64');
  if(bytes.length>imageLimit || bytes.toString('base64')!==match[2])throw bad();
  const sharp=createRequire(import.meta.url)('sharp');
  try{
    const image=sharp(bytes,{limitInputPixels:12000000,failOn:'warning'});
    const meta=await image.metadata();
    if(meta.format!==match[1] || meta.pages>1 || Math.min(meta.width,meta.height)<48)throw bad();
    await image.resize(64,64,{fit:'inside'}).raw().toBuffer();
  }catch{throw bad();}
  return {bytes,type:'image/'+match[1],digest:createHash('sha256').update(bytes).digest('hex')};
}

// OCR may return the label, punctuation and value in separate boxes.
function textRows(tokens){
  const boxes=tokens.filter(([,score])=>score>=0.74).map(([s,,x,t,r,b])=>({
    s:s.normalize('NFKC').replace(/\s+/g,'').replaceAll('∗','*'),x,r,y:(b+t)/2,h:b-t
  })).sort((a,b)=>a.y-b.y || a.x-b.x);
  const rows=[];
  for(const box of boxes){
    const row=rows.at(-1);
    if(row && box.y-row.y<=0.6*Math.min(row.h,box.h))row.cells.push(box);
    else rows.push({...box,cells:[box]});
  }
  return rows.map(row=>{
    const cells=row.cells.sort((a,b)=>a.x-b.x);
    return {cells,line:cells.map(c=>c.s).join('')};
  });
}

const unique=values=>{
  const set=new Set(values.filter(Boolean));
  return set.size===1?[...set][0]:'';
};

function parties(rows,tax){
  const values=[];
  const label=tax?/(?:(购买方|销售方|购方|销方)(?:信息)?)?(?:统一社会信用代码(?:\/纳税人识别号)?|纳税人识别号|税号):?/g:
    /(?:(购买方|销售方|购方|销方)(?:信息)?(?:单位)?(?:名称|:)|(?<!项目|货物|服务|商品|劳务)名称):?/g;
  for(const {line,cells} of rows){
    const labels=[...line.matchAll(label)];
    for(const [i,m] of labels.entries()){
      const part=line.slice(m.index+m[0].length,labels[i+1]?.index);
      const text=part.split(/(?:购买方|销售方|统一社会信用代码|纳税人识别号|税号|地址、?电话|开户行|发票号码|开票日期|\|)/)[0];
      const value=tax?text.match(/^([A-Za-z0-9]{15,20})(?![A-Za-z0-9])/)?.[1].toUpperCase():
        (/^[\p{L}\d·()&.\-]{2,120}$/u.test(text) && !/^(?:规格型号|单位|数量|金额|税率)/.test(text)?text:'');
      let pos=m.index;
      const cell=cells.find(c=>(pos-=c.s.length)<0);
      values.push({side:m[1]?.[0],value:value || '',cell});
    }
  }
  // Standard two-column and stacked invoices print the buyer first. Never infer
  // a missing party from just one unlabelled name or one tax number.
  if(values.length===2){
    // On a tilted photo the right column can sit several text lines higher.
    const [a,b]=values.map(v=>v.cell),h=Math.max(a.h,b.h);
    if(a.x-b.x>5*h && Math.abs(a.y-b.y)<3*h)values.reverse();
    if(values[0].side!=='销' && values[1].side!=='购')return values.map(v=>v.value);
  }
  return ['购','销'].map(side=>unique(values.filter(v=>v.side===side).map(v=>v.value)));
}

// The two stars delimit the tax category, not the item. They may be separate
// words in a PDF. Never look for a closing star on a different detail line.
function details(rows){
  const categories=new Set(),items=[];
  const label=/^(?:开票项目|票面项目|项目名称):/;
  const fragment=s=>/^[\p{L}\d·().+\-\/]+$/u.test(s) && /\p{L}/u.test(s) &&
    !/^(?:合计|小计|价税合计|备注|开票人|收款人|复核|销售方|购买方|项目名称|规格型号|单位|数量|单价|金额|税额|税率)/.test(s);
  for(const [index,{cells,line}] of rows.entries()){
    if(/^(?:备注|说明|合计|价税合计)/.test(line))continue;
    for(let i=0;i<cells.length;i++){
      const first=cells[i];
      let item=first.s.replace(label,'');
      if(item.startsWith('*')){
        const adjacent=()=>cells[i+1] && cells[i+1].x-cells[i].r<=1.5*Math.max(first.h,cells[i+1].h);
        while(!item.includes('*',1) && item.length<=81 && adjacent())item+=cells[++i].s;
        const matches=[...item.matchAll(/\*([^*\p{Cc}]{1,80})\*([^*]*)/gu)];
        for(const [,category] of matches)if(/\p{L}/u.test(category))categories.add(category);
        if(matches.length!==1 || matches[0].index!==0)continue;
        item=matches[0][2];
        if(!item && adjacent() && fragment(cells[i+1].s) && cells[i+1].s.length>=2)item=cells[++i].s;
      }else if(item===first.s)continue;

      // A wrapped name continues at the left edge of the same column. Do not
      // append a specification, amount, subtotal, or the next starred item.
      const next=rows[index+1]?.cells[0];
      if(next && Math.abs(next.x-first.x)<=first.h && next.y-first.y<=2.5*Math.max(first.h,next.h) && fragment(next.s))item+=next.s;
      if(item.length>=2 && item.length<=60 && fragment(item))items.push(item);
    }
  }
  return {invoiceItem:unique(items),categories};
}

export function invoiceFields(tokens){
  return invoicePage(tokens).fields;
}

// Keep conflicting text-layer evidence separate from the nine editable fields.
export function invoicePage(tokens){
  const rows=textRows(tokens);
  const [title,issuer]=parties(rows,false),[titleTaxId,issuerTaxId]=parties(rows,true);
  const dates=[],numbers=[],totals=[];
  for(const {line} of rows){
    for(const m of line.matchAll(/开票(?:日期|时间):?(20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})(?:日|(?!\d))/g))
      dates.push(businessDate(`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`));
    for(const m of line.matchAll(/发票(?:号码|号|编号):?(\d{20}|\d{8})(?!\d)/g))numbers.push(m[1]);
    // Never fall back to the subtotal, a tax amount or a bare currency value.
    const total=line.match(/(?:小写\)?|价税合计|含税总金额|价税总额)(.*)$/)?.[1];
    if(total && !/[-−负]/.test(total)){
      const prices=[...total.matchAll(/(?<![\d.,])(?:\d{1,3}(?:,\d{3})+|\d{1,11})\.\d{2}(?![\d.,])/g)];
      if(prices.length===1 && (line.includes('小写') || /[¥元]/.test(total)))totals.push(prices[0][0].replaceAll(',',''));
    }
  }
  const {invoiceItem,categories}=details(rows);
  const taxCategory=categories.size===1?[...categories][0]:'';
  const fields={title,issuer,titleTaxId,issuerTaxId,at:unique(dates),invNo:unique(numbers),amount:unique(totals),invoiceItem,taxCategory};
  return {fields,categoryConflict:categories.size>1};
}

// A worker reads one line at a time. Keep this queue separate from ledger writes.
export function createInvoiceReader(read=createOcrReader({invoice:true})){
  let tail=Promise.resolve(),queued=0;
  return async bytes=>{
    if(queued>=3)throw Error('发票识别繁忙，请稍后重试');
    queued++;
    const job=tail.then(()=>read(bytes));
    tail=job.catch(()=>{});
    try{return invoiceFields(await job);}
    finally{queued--;}
  };
}
