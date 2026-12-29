import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const labels={
  fconc:/^(?:活细胞数\/ml|活细胞浓度(?:\(个?\/ml\))?|livecells?\/ml|liveconc(?:entration)?)$/i,
  fviab:/^%?(?:存活率|细胞活率|活率|viability)%?$/i,
  total:/^(?:总细胞数|全部细胞数|totalcells?)\/ml$/i,
  dead:/^(?:死细胞数|deadcells?)\/ml$/i
};
const clean=text=>text.normalize('NFKC').replace(/[\s:]/g,'');
function numeric(text,percent){
  const s=text.replace(/([×xX*])10([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/gu,(_,x,n)=>'e'+n.normalize('NFKC'));
  const value=s.normalize('NFKC').replace(/\s/g,'').replace(/[×xX*]10\^/,'e');
  if(percent){
    if(!/^\d{1,3}(?:\.\d{1,3})?%?$/.test(value))return;
    const n=Number(value.replace(/%$/,''));
    if(n<=100)return n;
  }else if(/^(?:\d{4,12}|[1-9](?:\.\d{1,5})?e\+?0?\d{1,2})$/i.test(value)){
    const n=Number(value);
    if(Number.isSafeInteger(n) && n>0)return n;
  }
}

// Pair explicit labels with a single reading on the same line. A bare count,
// a missing mantissa or inconsistent neighbouring rows is not a substitute.
export function countValues(tokens){
  const boxes=tokens.map(([text,score,l,t,r,b])=>({text,score,y:(t+b)/2,h:b-t,l,r}));
  function field(key){
    const rows=boxes.filter(b=>labels[key].test(clean(b.text)));
    if(rows.length!==1 || rows[0].score<0.89)return;
    const row=rows[0];
    const hits=boxes.filter(v=>(v.l>=row.r || v.r<=row.l) && Math.abs(v.y-row.y)<=0.58*Math.max(row.h,v.h))
      .map(v=>({...v,value:numeric(v.text,key==='fviab')})).filter(v=>v.value!==undefined);
    if(hits.length===1 && hits[0].score>=0.93)return hits[0].value;
  }
  let live=field('fconc'),rate=field('fviab');
  const total=field('total'),dead=field('dead');
  if(total && live){
    if(live>total || (dead && Math.abs(live+dead-total)>total*0.015))live=undefined;
    else if(rate!==undefined && Math.abs(100*live/total-rate)>1){live=undefined;rate=undefined;}
  }
  return {...(live!==undefined?{fconc:String(live)}:{}),...(rate!==undefined?{fviab:String(rate)}:{})};
}

const local=fileURLToPath(new URL('../.venv/bin/python',import.meta.url));
const script=fileURLToPath(new URL('./count-worker.py',import.meta.url));
// The workspace runs one recognition at a time. Keep the models warm for a
// batch, but release the subprocess between sessions. No files or remote API.
export function createCountReader(){
  const read=createOcrReader();
  return async bytes=>countValues(await read(bytes));
}

// Give each queue its own worker: receipts can be portrait and must not wait for lab jobs.
export function createOcrReader({invoice=false}={}){
  let child,idle;
  function stop(){
    clearTimeout(idle);
    child?.kill();child=null;
  }
  return function readTokens(bytes){
    clearTimeout(idle);
    if(!child){
      const python=process.env.YZ_COUNT_PYTHON || (existsSync(local)?local:'python3');
      child=spawn(python,['-I','-u',script,...(invoice?['--invoice']:[])],{stdio:['pipe','pipe','ignore']});
      const proc=child;
      proc.on('close',()=>{if(proc===child)child=null;});
      proc.stdin.on('error',()=>proc.kill());
    }
    const proc=child;
    return new Promise((resolve,reject)=>{
      let line='';
      const timer=setTimeout(fail,20000);
      function cleanup(){
        clearTimeout(timer);proc.off('error',fail);proc.off('close',fail);proc.stdout.off('data',data);
      }
      function fail(){cleanup();stop();reject(Error(invoice?'发票识别失败':'计数图识别失败'));}
      function data(chunk){
        line+=chunk;
        if(line.length>100000)return fail();
        if(!line.includes('\n'))return;
        try{
          const result=JSON.parse(line);
          if(!Array.isArray(result))return fail();
          cleanup();resolve(result);
          idle=setTimeout(stop,45000).unref();
          proc.unref();proc.stdin.unref();proc.stdout.unref();
        }catch{fail();}
      }
      proc.once('error',fail);proc.once('close',fail);proc.stdout.on('data',data);
      proc.stdin.write(bytes.toString('base64')+'\n');
    });
  };
}
