import {createHash,randomUUID} from 'node:crypto';
import {invoicePhoto,invoiceFields} from './invoice-photo.mjs';
import {readInvoicePdf,renderInvoicePage} from './invoice-pdf.mjs';

const pdfLimit=8*1024*1024;
const bodyLimit=4*Math.ceil(pdfLimit/3)+2048;
const fields=Object.keys(invoiceFields([]));
const publicItem=({data,digest,...item})=>item;
const importRows=store=>store.invoiceImports || [];

async function decode(file){
  if(typeof file!=='string')throw Error('请选择发票 PDF 或图片');
  if(!file.startsWith('data:application/pdf;'))return invoicePhoto(file);
  const encoded=file.slice('data:application/pdf;base64,'.length);
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.length>pdfLimit)throw Error('每份 PDF 不能超过 8 MB');
  if(!file.startsWith('data:application/pdf;base64,') || bytes.subarray(0,5).toString()!=='%PDF-' || bytes.toString('base64')!==encoded)
    throw Error('无法读取 PDF，请检查文件');
  return {bytes,type:'application/pdf',digest:createHash('sha256').update(bytes).digest('hex')};
}

let rendering=0;
export async function serveInvoiceFile(res,attachment,json,page){
  if(page!==undefined){
    if(attachment.type!=='application/pdf' || !Number.isInteger(attachment.pages) || Number(page)>attachment.pages)
      return json(res,404,{ok:false,error:'未找到发票页'});
    if(rendering>=6)return json(res,429,{ok:false,error:'预览繁忙，请稍后重试'});
    rendering++;
    try{
      const png=await renderInvoicePage(Buffer.from(attachment.data,'base64'),Number(page));
      res.writeHead(200,{'content-type':'image/png','x-content-type-options':'nosniff'});
      return res.end(png);
    }catch{return json(res,422,{ok:false,error:'无法预览，请下载原件查看'});}
    finally{rendering--;}
  }
  const headers={'content-type':attachment.type,'x-content-type-options':'nosniff'};
  if(attachment.name)headers['content-disposition']="inline; filename*=UTF-8''"+encodeURIComponent(attachment.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
  res.writeHead(200,headers);
  res.end(Buffer.from(attachment.data,'base64'));
}

// Only the ledger transaction can move the original from the inbox to the invoice.
export function postImport(store,command,base){
  const row=importRows(store).find(i=>i.id===command.importId);
  if(!row || !row.data || row.status!=='pending')throw Error('文件已入账或已移除，请刷新待匹配清单');
  const {id,customerId}=base;
  Object.assign(base,{hasInvoiceImage:true,invoiceFileName:row.name,invoiceFileType:row.type,invoiceFilePages:row.pages});
  store.invoiceImages={...store.invoiceImages,[id]:{name:row.name,type:row.type,pages:row.pages,data:row.data}};
  const {data,...metadata}=row;
  const posted={...metadata,status:'posted',action:command.action,linkedId:id,customerId,postedAt:base.createdAt,postedBy:base.by};
  store.invoiceImports=store.invoiceImports.map(i=>i===row?posted:i);
}

function itemView(store,item){
  const view=publicItem(item);
  if(item.status==='posted'){
    const rows=item.action==='invoice'?store.invoiceDocs:store.collectionInvoices;
    const doc=rows?.find(r=>r.id===item.linkedId);
    if(doc){
      view.fields=Object.fromEntries(fields.map(k=>[k,String(doc[k] ?? '')]));
      view.fields.amount=Number(doc.amount).toFixed(2);
      view.warning='';
    }
  }
  return view;
}

export function invoiceImportRoute({json,readBody,readStore,writeStore,serial,serialImport=serial,readInvoice,readPdf=readInvoicePdf,postedFile}){
  let busy=0;
  return async function importFile(req,res,rel,viewer){
    const fail=(code,error)=>json(res,code,{ok:false,error});
    const match=/^\/api\/settlement\/invoice-import(?:\/([\w-]+)(?:\/page\/([1-5]))?)?$/.exec(rel);
    if(!match)return fail(404,'未找到发票');
    const [,id,page]=match;
    if(req.method==='GET'){
      const store=await readStore(),rows=importRows(store);
      if(!id)return json(res,200,{ok:true,items:rows.map(i=>itemView(store,i))});
      const row=rows.find(i=>i.id===id);
      const file=row?.status==='posted'?postedFile(store,row.linkedId):row;
      if(!file?.data)return fail(404,'未找到发票原件');
      return serveInvoiceFile(res,file,json,page);
    }
    if(!viewer.canWriteFinance)return fail(403,'无财务写入权限');
    if(req.method==='DELETE' && id && !page){
      const store=await readStore(),rows=importRows(store),row=rows.find(i=>i.id===id);
      if(!row)return fail(404,'该文件已移除');
      if(row.status!=='pending')return fail(409,'已入账的发票不能移除');
      await writeStore({...store,invoiceImports:rows.filter(i=>i!==row)});
      return json(res,200,{ok:true});
    }
    if(req.method!=='POST' || id)return fail(405,'不支持该请求');
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return fail(415,'请提交 JSON');
    if(busy>=4)return fail(429,'发票识别繁忙，请稍后重试');
    busy++;
    try{
      let input,name,file;
      try{input=JSON.parse(await readBody(req,bodyLimit));}catch{return fail(400,'无法读取文件，每份 PDF 不超过 8 MB');}
      name=typeof input?.name==='string'?input.name.trim():'';
      if(!name || name.length>255 || !name.isWellFormed() || /[\x00-\x1f\x7f/\\]/.test(name))return fail(400,'请核对发票文件名');
      try{file=await decode(input.file);}catch(e){return fail(400,e.message);}
      const {type,bytes,digest}=file;
      const existing=store=>importRows(store).find(i=>i.digest===digest);
      const duplicate=(store,row)=>json(res,200,{ok:true,duplicate:true,item:itemView(store,row)});
      const before=await readStore(),prior=existing(before);
      if(prior)return duplicate(before,prior);
      let result;
      if(type==='application/pdf'){
        try{
          result=await readPdf(bytes,readInvoice);
        }catch(e){return fail(422,/^[\u4e00-\u9fff]/.test(e.message)?e.message:'无法解析 PDF，请检查文件或识别服务');}
      }else{
        try{result={fields:await readInvoice(bytes),pages:1,method:'ocr'};}
        catch{return fail(503,'图片识别暂不可用，请重试');}
      }
      const values=Object.fromEntries(fields.map(k=>[k,String(result.fields?.[k] ?? '')]));
      const warning=result.warning || (Object.values(values).some(Boolean)?'':'未识别出票面字段，请对照原件补录');
      // Recognition may span multiple writes. Recheck the digest against the latest store under the shared lock.
      return await serialImport(async()=>{
        const store=await readStore(),rows=importRows(store),old=existing(store);
        if(old)return duplicate(store,old);
        const waiting=rows.filter(i=>i.status==='pending');
        if(waiting.length>=100 || waiting.reduce((n,i)=>n+i.size,bytes.length)>64*1024*1024)
          return fail(409,'待匹配文件已满，请先匹配或移除部分发票');
        const item={id:randomUUID(),name,type,size:bytes.length,digest,data:bytes.toString('base64'),status:'pending',
          at:new Date().toISOString(),by:viewer.name || viewer.id,pages:result.pages,method:result.method,warning,fields:values};
        await writeStore({...store,invoiceImports:[item,...rows]});
        return json(res,200,{ok:true,duplicate:false,item:publicItem(item)});
      });
    }finally{busy--;}
  };
}
