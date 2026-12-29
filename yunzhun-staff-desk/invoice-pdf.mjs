import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {invoiceFields,invoicePage} from './invoice-photo.mjs';

const worker=fileURLToPath(new URL('../demo/invoice_pdf.py',import.meta.url));
const keys=Object.keys(invoiceFields([]));
const invalid='发票 PDF 格式不正确或文件已损坏，请重新选择原件';
const split='检测到多张发票或无法确认各页为同一张发票，请按票拆分后分别上传';
const timeout='发票 PDF 识别超时，请拆分文件或手动填写';
const unavailable='本机 PDF 解析服务不可用，请检查识别环境';
const errors={2:invalid,3:'不能读取加密的发票 PDF，请选择未加密的原件',
  4:'发票 PDF 最多支持 5 页，请拆分后上传',5:'发票 PDF 页面过于复杂，请核对原件',6:unavailable};
const score=row=>keys.filter(k=>k!=='invoiceItem' && row[k]).length;

// Keep the original and rendered images in separate, bounded pipes. Never expose worker output on failure.
function parse(bytes,deadline,index){
  const remaining=Math.ceil(deadline-performance.now());
  if(remaining<=0)throw Error(timeout);
  const python=process.env.YZ_INVOICE_PYTHON || process.env.YZ_MAIL_PYTHON || 'python3';
  const png=index!==undefined;
  return new Promise((resolve,reject)=>{
    const child=execFile(python,['-I','-B',worker,...(png?[String(index)]:[])],{
      env:{PATH:process.env.PATH},encoding:'buffer',timeout:Math.min(10000,remaining),killSignal:'SIGKILL',
      maxBuffer:(png?18:2)*1024*1024
    },(err,out)=>{
      if(err)return reject(Error(err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?errors[5]:err.killed?timeout:errors[err.code] || unavailable));
      if(png)return resolve(out);
      try{
        const pages=JSON.parse(out);
        if(!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray))throw Error();
        resolve(pages);
      }catch{reject(Error(invalid));}
    });
    // An early exit (including a missing interpreter) is reported by execFile above.
    child.stdin.on('error',()=>{});
    child.stdin.end(bytes);
  });
}

async function scan(bytes,deadline,index,readInvoice){
  if(typeof readInvoice!=='function')throw Error('本机未启用扫描发票识别，请手动填写');
  const image=await parse(bytes,deadline,index);
  const remaining=deadline-performance.now();
  if(remaining<=0)throw Error(timeout);
  let timer;
  try{
    const result=await Promise.race([
      Promise.resolve().then(()=>readInvoice(image)).catch(()=>{throw Error('扫描发票识别失败，请重试或手动填写');}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(timeout)),remaining);})
    ]);
    return Object.fromEntries(keys.map(k=>[k,typeof result?.[k]==='string'?result[k].trim():'']));
  }finally{clearTimeout(timer);}
}

function validatePdf(bytes){
  if(!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>8*1024*1024)throw Error('请选择 8 MB 以内的发票 PDF');
  if(!bytes.subarray(0,5).equals(Buffer.from('%PDF-')))throw Error(invalid);
}

export async function renderInvoicePage(bytes,page=1){
  validatePdf(bytes);
  if(!Number.isInteger(page) || page<1 || page>5)throw Error('发票 PDF 页码须为 1 至 5 的整数');
  return parse(bytes,performance.now()+10000,page-1);
}

export async function readInvoicePdf(bytes,readInvoice){
  validatePdf(bytes);
  const deadline=performance.now()+25000;
  const pages=await parse(bytes,deadline);
  const records=[];
  let scans=0;
  for(const [index,tokens] of pages.entries()){
    const text=tokens.map(t=>t[0]).join('').normalize('NFKC').replace(/\s+/g,'');
    if((text.match(/发票(?:号码|编号|号)/g) || []).length>1)throw Error(split);
    let {fields,categoryConflict}=invoicePage(tokens);
    if(!score(fields)){
      fields=await scan(bytes,deadline,index,readInvoice);
      if(categoryConflict)fields.taxCategory='';
      scans++;
    }else{
      // A repeated 名称 in a single cell is not evidence of a second party.
      if(!fields.issuer && !/购(?:买)?方/.test(text))fields.title='';
      if(!fields.title && !/销(?:售)?方/.test(text))fields.issuer='';
    }
    if(pages.length>1 && (!fields.invNo || records.some(r=>r.invNo!==fields.invNo)))throw Error(split);
    records.push(fields);
  }

  // Never assemble one invoice from pieces of different pages, even for repeated short numbers.
  const fields=records.reduce((best,row)=>score(row)>score(best)?row:best);
  if(!score(fields))return {fields,pages:1,method:'ocr',warning:'未识别出票面字段，请对照原件补录'};
  const warnings=[];
  if(records.length>1){
    for(const key of keys){
      const values=new Set(records.map(r=>r[key]).filter(Boolean));
      if(values.size<=1)continue;
      if(key!=='invoiceItem' && key!=='taxCategory')throw Error(split);
      fields[key]='';
    }
    // An empty category can also mean several different categories on that page.
    if(records.some(r=>!r.taxCategory))fields.taxCategory='';
    warnings.push(`同号多页，仅提取第 ${records.indexOf(fields)+1} 页，请核对整份原件`);
  }
  if(!fields.taxCategory)warnings.push('税则号类别未识别或不唯一，请核对原件');
  if(keys.some(k=>k!=='taxCategory' && k!=='invoiceItem' && !fields[k]))warnings.push('部分字段未识别或不唯一，请核对补全');
  return {fields,pages:pages.length,method:scans===0?'text':scans===pages.length?'ocr':'mixed',warning:warnings.join('；')};
}
