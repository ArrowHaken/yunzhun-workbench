import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {registerHooks} from 'node:module';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('云表 HTTP：旧版本和并发同步拒绝，清空不回填，错文档及重复编号停止写入',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'yz-grid-check-'));
  const doc={id:'demo',title:'扩增建库送测'};
  const cells=()=>({'0:0':{v:'A'},'0:1':{v:'原备注'},'1:0':{v:'B'},'1:1':{v:'其他'}});
  const right={'0:0':{v:'B'},'0:1':{v:'其他'},'0:2':{v:'乙方备注'},
    '4:0':{v:'A'},'4:1':{v:'原备注'},'4:2':{v:'甲方备注',s:{bold:true}}};
  let wb={revision:4,payload:{sheets:[{id:'one',cells:cells()},{id:'two',cells:right}]}};
  let start,release,replace=false;
  const arrived=new Promise(r=>{start=r;}),hold=new Promise(r=>{release=r;});
  globalThis.gridFixture={doc,read:()=>structuredClone(wb),save:({baseRevision,payloadJson})=>{
    assert.equal(baseRevision,wb.revision);wb={revision:wb.revision+1,payload:JSON.parse(payloadJson)};
    return {ok:true,revision:wb.revision};
  },sync:async({sheetRows})=>{
    start();await hold;
    if(replace)sheetRows[0].note='原备注';
    assert.ok(sheetRows.every(row=>!Object.hasOwn(row,'memo')));
    return {rows:sheetRows.reverse(),baseline:{A:{}},stats:{},conflicts:[],pushes:[]};
  }};
  // Only host dependencies and column definitions are substituted, not the request handlers.
  const modules={
    './documents.mjs':`export const getDocument=()=>gridFixture.doc,listDocuments=()=>[gridFixture.doc],
      getWorkbook=gridFixture.read,saveWorkbook=gridFixture.save;`,
    './auth.mjs':'export const authorize=()=>({ok:true});',
    './yz-sync.mjs':'export const syncOnce=gridFixture.sync;',
    './yz-columns.mjs':`export const COLUMN_KEYS=['seqno','note'],SEQNO_INDEX=0;`,
    './yz-seq-columns.mjs':`export const SEQ_COLUMN_KEYS=['seqno','note','memo'],SEQ_SEQNO_INDEX=0,SEQ_SHEET_ID='two',SEQ_SHEET_NAME='two',SEQ_WRITE_KEYS=[];`
  };
  const hooks=registerHooks({resolve(spec,context,next){
    if(context.parentURL?.includes('/yunzhun-gridsheet/server/') && Object.hasOwn(modules,spec))return {
      url:'data:text/javascript,'+encodeURIComponent(modules[spec]),shortCircuit:true};
    return next(spec,context);
  }});
  process.env.YZ_SYNC_STATE=join(dir,'state.json');process.env.OA_URL='isolated';
  let server;
  try{
    const {createServer}=await import('../yunzhun-gridsheet/server/index.mjs');
    server=createServer().listen(0,'127.0.0.1');await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port+'/api';
    const send=(path,method,data)=>fetch(base+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(data)});
    const save=(payload,baseRevision)=>send('/documents/demo/workbook','PUT',{payload,baseRevision});
    const sync=(baseRevision,documentId='demo')=>send('/sync','POST',{documentId,baseRevision});
    const status=async()=> (await fetch(base+'/sync/status')).json();
    const old=structuredClone(wb.payload),edited=structuredClone(old);
    delete edited.sheets[1].cells['4:1'];
    assert.equal((await save(edited,4)).status,200);
    assert.equal((await save(old,4)).status,409);
    assert.equal((await sync(4)).status,409);assert.equal((await sync(5,'other')).status,409);
    assert.equal((await sync(undefined)).status,409);
    const running=sync(5);
    await Promise.race([arrived,running.then(async r=>{throw Error(await r.text());})]);
    assert.equal((await sync(5)).status,409);assert.equal((await save(old,5)).status,409);
    release();assert.equal((await running).status,200);assert.equal(wb.revision,6);
    const left=cells();delete left['0:1'];
    assert.deepEqual(wb.payload.sheets[0].cells,left);
    assert.deepEqual(wb.payload.sheets[1].cells,edited.sheets[1].cells);
    assert.equal((await status()).differences.sheetOnly,1);
    const second=structuredClone(wb.payload);second.sheets[0].cells['0:1']={v:'新备注'};
    assert.equal((await save(second,6)).status,200);
    replace=true;assert.equal((await sync(7)).status,409);assert.equal(wb.revision,7);
    assert.equal((await status()).review,true);
    const duplicate=structuredClone(wb.payload);duplicate.sheets[0].cells['1:0'].v='A';
    assert.equal((await save(duplicate,7)).status,409);
    doc.title='无关文档';assert.equal((await status()).hasDocument,false);assert.equal((await sync(7)).status,409);
  }finally{
    release();server?.closeAllConnections();server?.close();hooks.deregister();delete globalThis.gridFixture;
    rmSync(dir,{recursive:true,force:true});
  }
});
