import {existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Read only the trusted UI assets used by this build, never client-supplied rules.
let cached;
export function labRules(){
  if(cached)return cached;
  const bundled=new URL('./public/lab/',import.meta.url);
  const dir=existsSync(new URL('fields.js',bundled)) ? fileURLToPath(bundled) :
    resolve(process.env.YZ_UI_ROOT || fileURLToPath(new URL('../reference-ui/',import.meta.url)),'yunzhun-light-oa');
  const ui={};
  for(const file of ['fields.js','grade.js'])new Function('window',readFileSync(resolve(dir,file),'utf8'))(ui);
  const rules=new Map(ui.FIELDS.seqRules.map(rule=>[rule.k,rule]));
  const prefixes=new Set([...rules.values()].flatMap(rule=>rule.pre));
  return cached={rules,prefixes,grade:ui.GRADE,demulDefault:ui.FIELDS.demulDefault};
}

// One sequence across kit types. A removed sample can still be restored with its old numbers.
export function libraryAllocator(state){
  const {rules,prefixes}=labRules();
  const reserved=new Set();
  let last=Math.max(state.executionHighWater || 0,state.seq?.seqno || 0);
  function reserve({no}){
    reserved.add(no);
    const match=/^([a-zA-Z]+)(\d+)(?:A|G)?$/.exec(no);
    if(match && prefixes.has(match[1]))last=Math.max(last,Number(match[2]));
  }
  for(const lib of state.LIBRARIES)reserve(lib);
  for(const list of Object.values(state.sampleLists || {})){
    for(const row of Object.values(list.removed || {}))for(const {lib} of row.libraries || [])reserve(lib);
  }
  return function allocate(info,sid,lid){
    const kit=String(info?.kittype || '').trim(),rule=rules.get(kit);
    function add(id,no,meta){
      if(reserved.has(no) || Object.hasOwn(state.LD,id))throw Error('文库编号重复，请核对原记录');
      reserved.add(no);
      state.LIBRARIES.push({id,sid,no,...meta,st:{}});
      state.LD[id]={};
    }
    // An unknown service has no number, not a synthetic order-number alias.
    if(!rule)return;
    if(!Number.isSafeInteger(++last))throw Error('文库流水号异常，请核对');
    state.executionHighWater=last;
    (state.seq??={}).seqno=last;
    const names=['主库',...kit.split('+').slice(1)];
    rule.pre.forEach((prefix,i)=>{
      const partName=names[i] || prefix;
      add(i?lid+'-part-'+i:lid,prefix+last+(rule.suf?.[i] || ''),{partName});
    });
  };
}
