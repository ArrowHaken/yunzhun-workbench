import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {constants, existsSync, promises as fs} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const mailParser=fileURLToPath(new URL('./mail-parser.py',import.meta.url));
const pdfParser=fileURLToPath(new URL('./mail_pdf.py',import.meta.url));
const localOcr=fileURLToPath(new URL('../.venv/bin/python',import.meta.url));
const maxBytes=24*1024*1024;

function parse(parser,bytes){
  if(!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>maxBytes)throw Error('原件大小不符合要求');
  const ocr=process.env.YZ_COUNT_PYTHON || (existsSync(localOcr)?localOcr:'');
  return new Promise((resolve,reject)=>{
    const child=execFile(process.env.YZ_MAIL_PYTHON || 'python3',['-I','-B',parser],{
      timeout:35000,maxBuffer:44*1024*1024,env:{PATH:process.env.PATH,YZ_COUNT_PYTHON:ocr}
    },(error,out)=>{
      if(error)return reject(Error('邮件读取失败'));
      try{resolve(JSON.parse(out));}catch{reject(Error('邮件格式不正确'));}
    });
    child.stdin.on('error',()=>reject(Error('邮件读取中断')));
    child.stdin.end(bytes);
  });
}

export const parseMail=bytes=>parse(mailParser,bytes);
export const parsePdf=bytes=>parse(pdfParser,bytes);
export async function pdfReport(name,bytes){
  const report=await parsePdf(bytes);
  report.source='pdf';
  report.subject=report.externalNo?'文库质检报告 · '+report.externalNo:name;
  report.files.unshift({name,ref:'',data:'data:application/pdf;base64,'+bytes.toString('base64')});
  return report;
}

// The mail client writes a private temporary file, then atomically renames it to .eml.
// Only move the original out of the queue after the archive transaction succeeds.
export function mailInbox({dir,serial,ingest,interval=5000}){
  if(!isAbsolute(dir))throw Error('收件目录必须是绝对路径');
  const done=join(dir,'已处理'),failed=join(dir,'待检查');
  let running=false,stopped=false,failures=0,unavailable=false;
  const supported=name=>!name.startsWith('.') && /\.(eml|pdf|json)$/i.test(name);
  async function scan(){
    if(running || stopped)return;
    running=true;
    try{
      for(const folder of [dir,done,failed]){
        await fs.mkdir(folder,{mode:0o700,recursive:true});
        const info=await fs.lstat(folder);
        if(!info.isDirectory() || (info.mode & 0o077) || info.uid!==process.geteuid())throw Error('请核对收件目录的归属和私有权限');
      }
      const names=(await fs.readdir(dir,{withFileTypes:true})).filter(f=>f.isFile() && supported(f.name));
      for(const {name} of names.slice(0,20)){
        if(stopped)break;
        const path=join(dir,name),ext=name.slice(name.lastIndexOf('.')).toLowerCase();
        let folder=done;
        try{
          const handle=await fs.open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
          let bytes;
          try{
            const stat=await handle.stat();
            if(!stat.isFile() || stat.size>maxBytes)throw Error('原件超过限制');
            bytes=await handle.readFile();
          }finally{await handle.close();}
          const body=ext==='.eml'?await parseMail(bytes):ext==='.pdf'?await pdfReport(name,bytes):JSON.parse(bytes.toString('utf8'));
          if(stopped)break;
          await serial(()=>ingest(body,ext==='.eml'?bytes:null));
        }catch{folder=failed;}
        await fs.rename(path,join(folder,randomUUID()+ext));
      }
      failures=(await fs.readdir(failed)).filter(supported).length;
      unavailable=false;
    }catch{unavailable=true;}
    finally{running=false;}
  }
  const timer=setInterval(scan,interval);
  timer.unref();
  scan();
  return {status:()=>({failures,unavailable}),stop(){stopped=true;clearInterval(timer);}};
}
