import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {Readable} from 'node:stream';

const require=createRequire(import.meta.url);
const JSZip=require('jszip'),{SaxesParser}=require('saxes');
const word='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const part='word/document.xml';
const formats={
  intake:{file:'信息确认单.docx',paragraphs:37,editable:[31,32,33,34,35,36]},
  confirmation:{file:'项目确认单.docx',paragraphs:46,editable:[28,39,40,41,42,43,44,45]}
};
export const formKeys=Object.keys(formats);
const check=(ok,err='请使用对应的空白 Word 模板，只修改说明或条款正文')=>{if(!ok)throw Error(err);};

// Only read text from the main part. Never retain or serve the uploaded package.
async function unpack(bytes){
  const zip=await JSZip.loadAsync(bytes),names=Object.keys(zip.files);
  check(names.length<120 && zip.file(part) && zip.file('[Content_Types].xml') &&
    !names.some(n=>/^word\/(?:media\/|embeddings\/|vba|activeX|header|footer|comments)/i.test(n)));
  const chunks=[];
  let size=0;
  for await(const chunk of new Readable().wrap(zip.file(part).nodeStream())){
    size+=chunk.length;check(size<=512*1024);chunks.push(chunk);
  }
  const xml=Buffer.concat(chunks).toString('utf8');
  const parser=new SaxesParser({xmlns:true}),lines=[],slots=[],grid=[],layout=[];
  let run=null,para=-1;
  parser.on('doctype',()=>check(false));
  parser.on('opentag',node=>{
    if(node.uri!==word)return;
    const tag=node.local;
    check(!['drawing','object','pict','sdt','instrText','fldSimple','fldChar','ins','del','hyperlink','br','altChunk','vanish'].includes(tag));
    if(tag==='p'){para=lines.length;lines.push('');slots.push([]);}
    if(['tbl','tr','tc','p'].includes(tag))layout.push(tag);
    if(tag==='gridCol')grid.push(Number(Object.values(node.attributes).find(a=>a.local==='w')?.value));
    if(tag==='t' && !node.isSelfClosing){check(para>=0);run={start:parser.position};}
  });
  parser.on('text',text=>{if(run)lines[para]+=text;});
  parser.on('closetag',node=>{
    if(node.uri!==word)return;
    if(node.local==='t' && run){run.end=xml.lastIndexOf('<',parser.position-1);slots[para].push(run);run=null;}
    if(node.local==='p')para=-1;
  });
  parser.write(xml).close();
  return {xml,slots,lines,grid,layout:layout.join('/')};
}

for(const key of formKeys){
  const format=formats[key];
  format.bytes=await readFile(new URL(`./forms/${key}.docx`,import.meta.url));
  format.source=await unpack(format.bytes);
  check(format.source.lines.length===format.paragraphs && format.editable.every(i=>format.source.slots[i].length));
}

// The exact text, not a pointer to the active template, travels with each new document.
export function formSnapshot(store,key){
  const {source,editable}=formats[key];
  const lines=source.lines.slice(),saved=store.documentTemplates?.forms?.[key];
  if(saved)editable.forEach((n,i)=>{lines[n]=saved.text[i];});
  return {key,layout:1,version:saved?.version || 1,lines};
}

export function formLibrary(store){
  return Object.fromEntries(formKeys.map(key=>{
    const {file,source,editable}=formats[key],paper=formSnapshot(store,key);
    return [key,{file,paper,editable,original:editable.every(i=>paper.lines[i]===source.lines[i]),
      updated:store.documentTemplates?.forms?.[key]?.updated}];
  }));
}

export async function readReplacement(key,value){
  const {source,editable}=formats[key];
  if(value?.restore===true)return editable.map(i=>source.lines[i]);
  let text=value?.text;
  if(typeof value?.docx==='string'){
    const bytes=Buffer.from(value.docx,'base64');
    check(bytes.length<=350*1024 && bytes.toString('base64')===value.docx);
    const {lines,grid,layout}=await unpack(bytes);
    check(layout===source.layout && grid.length===source.grid.length && grid.every((n,i)=>Math.abs(n-source.grid[i])<=10));
    const normalized=s=>s.replace(/\s+/g,'');
    check(lines.every((s,i)=>editable.includes(i) || normalized(s)===normalized(source.lines[i])));
    text=editable.map(i=>lines[i]);
  }
  check(Array.isArray(text) && text.length===editable.length && text.every(s=>typeof s==='string' && s.trim() &&
    s.length<=500 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufffe\uffff]/u.test(s)), '每条正文需为 1 至 500 字的单个段落');
  return text.map(s=>s.trim());
}

export function nextForm(store,key,text){
  const paper=formSnapshot(store,key);
  formats[key].editable.forEach((n,i)=>{paper.lines[n]=text[i];});
  paper.version++;
  return paper;
}

export async function wordFile(store,key){
  const {source,file,bytes,editable}=formats[key],{lines}=formSnapshot(store,key);
  const changed=editable.filter(n=>lines[n]!==source.lines[n]);
  if(!changed.length)return {file,bytes};
  const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  let xml=source.xml;
  // Patch trusted text slots backwards so every other paragraph, run and style is retained.
  for(const n of changed.reverse()){
    const runs=source.slots[n];
    for(let i=runs.length-1;i>=0;i--){
      const {start,end}=runs[i];
      xml=xml.slice(0,start)+(i===0?escape(lines[n]):'')+xml.slice(end);
    }
  }
  const zip=await JSZip.loadAsync(bytes);
  zip.file(part,xml);
  return {file,bytes:await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'})};
}
