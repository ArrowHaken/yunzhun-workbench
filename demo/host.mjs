// Only static application files are read from the supplied UI snapshot. No proxy or live data.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {randomUUID} from 'node:crypto';
import {editorLayout,identityColumns,identityLayout} from '../yunzhun-gridsheet/server/sheet-layout.mjs';
import {COLUMN_KEYS} from '../yunzhun-gridsheet/server/yz-columns.mjs';
import {SEQ_COLUMN_KEYS} from '../yunzhun-gridsheet/server/yz-seq-columns.mjs';
import {labStaff,partners} from './roles.mjs';
import {guardSubmissions} from '../yunzhun-light-oa/review-policy.mjs';
import {withMemberOptions} from '../yunzhun-staff-desk/member-options.mjs';
import {labRules} from './lab-rules.mjs';
import {fixedValues,initialCheckpoint,syncWorkbook,withSequencingDefaults} from './sheet-sync.mjs';

// Use the host's own templates and built-in catalogue. Do not serve the source
// attachments or the customer, project and staff metadata appended by the OA.
export function originalLedger(source,examples) {
  const start=source.indexOf('const VENDORS = '),mid=source.indexOf('const DATA = ',start);
  const end=source.indexOf('const $ = s => document.querySelector(s);',mid);
  if(start<0 || mid<=start || end<=mid)throw Error('无法核对台账模板');
  const parse=(a,b)=>JSON.parse(source.slice(a,b).trim().replace(/;$/,''));
  const vendors=parse(start+'const VENDORS = '.length,mid).map(({file,...vendor})=>vendor);
  const fields=new Map(vendors.map(v=>[v.key,new Set(['vendor','lib','sub','data','unit',
    ...v.cols.map(c=>c.f).filter(k=>k && !k.startsWith('oa_') && k!=='note')])]));
  const rows=parse(mid+'const DATA = '.length,end).map(row=>{
    const keys=fields.get(row.vendor);
    return Object.fromEntries(Object.entries(row).filter(([key])=>keys.has(key)));
  });
  const js=value=>JSON.stringify(value).replaceAll('<','\\u003c');
  // The test orders have no identity mapping to the catalogue. Their temporary
  // view is only available after a jump, and never included in normal lists.
  const temporary=examples.map(r=>({vendor:vendors[0].key,orderNo:r.no,lib:r.ref,sub:r.ref}));
  return source.slice(0,start)+'const VENDORS = '+js(vendors)+';\nconst DATA = '+js(rows)+';\n'+
    'const previewOrders = '+js(temporary)+';\n'+source.slice(end);
}

export function originalFixtures(state, store, rows) {
  const orderInfo = {};
  const orders = state.ORDERS.map(order => {
    const desk = store.orders.find(o => o.no === order.no);
    orderInfo[order.id] = {order:{custname:desk.customerName,custorg:desk.companyName,salesname:desk.data.salesname}};
    return order;
  });
  // Two homonyms, a missing date, and an archived order exercise the real list UI.
  for (const [no, name, org, sales, date] of [
    ['PO-1215-04','林老师','示例研究院','销售乙','2026-12-15'],
    ['PO-1216-02','王老师','示例大学','销售乙','2026-12-16'],
    ['PO-1220-01','陈老师','示例单位一','销售甲','2026-12-20']
  ]) {
    const id = 'lab-'+no;
    orders.push({id,no});
    orderInfo[id]={order:{custname:name,custorg:org,salesname:sales,senddate:date}};
  }
  orders[3].arch={at:'2026-12-18T06:00:00Z',by:'实验员乙',reason:'客户确认结案',delivered:'已交付'};
  const SAMPLES=[], LIBRARIES=[];
  for(const row of rows){
    const oid='lab-'+row.no, sid='entry-'+row.ref;
    SAMPLES.push({id:sid,oid,name:row.ref,st:{}});
    LIBRARIES.push({id:'ref-'+row.ref,sid,no:row.ref,st:{}});
  }
  return {...state,ORDERS:orders,ORD:orderInfo,SAMPLES,LIBRARIES,OID:orders[0].id,
    editor:'实验员甲',updatedAt:'2026-12-22T02:00:00Z'};
}

// Drafts stay in the preview process. They cannot change order identities, the
// administrative log, notices, or the registry of references.
export function previewDraft(state, {state:sent,baseState,completionCheck,action}, {restore=false,viewer}={}) {
  const interactive=state.previewScenarios===1;
  if(!sent || action || (!interactive && completionCheck) || !state.ORDERS.some(o=>o.id===sent.OID) ||
    baseState?.rev!==state.rev || !isDeepStrictEqual(state.ORDERS,sent.ORDERS) ||
    !Array.isArray(sent.LIBRARIES) || !Array.isArray(sent.SAMPLES))return null;
  const {OID,D,LD,ORD,SAMPLES,LIBRARIES}=sent;
  if(![D,LD,ORD].every(x=>x && typeof x==='object' && !Array.isArray(x)))return null;
  const ids=new Set(state.ORDERS.map(o=>o.id));
  const sampleIds=new Set(SAMPLES.map(s=>s.id));
  if(SAMPLES.some(s=>!s.id || !ids.has(s.oid)) || sampleIds.size!==SAMPLES.length ||
    state.LIBRARIES.some(l=>!sampleIds.has(l.sid)) || Object.keys(ORD).some(id=>!ids.has(id)))return null;
  if(interactive){
    // Stage edits may change timestamps and statuses, never the linked identifiers.
    const identity=({st,at,...row})=>row;
    const sampleIdentity=({id,oid,name,sourceId,voided,sourceSampleId,runName,runIndex,executionCount,loadExcluded})=>
      ({id,oid,name,sourceId,voided,sourceSampleId,runName,runIndex,executionCount,loadExcluded});
    const libraryIds=new Set(state.LIBRARIES.map(l=>l.id));
    if(!isDeepStrictEqual(state.LIBRARIES.map(identity),LIBRARIES.map(identity)) ||
      !isDeepStrictEqual(state.SAMPLES.map(sampleIdentity),SAMPLES.map(sampleIdentity)) ||
      SAMPLES.some(s=>state.D[s.id]?.recv?.sname!==D[s.id]?.recv?.sname || state.D[s.id]?.voided!==D[s.id]?.voided) ||
      Object.entries(state.sampleLists || {}).some(([id,list])=>list.received && list.method!==ORD[id]?.dissoc?.sort) ||
      Object.keys(D).some(id=>!sampleIds.has(id)) || Object.keys(LD).some(id=>!libraryIds.has(id)))return null;
    if(completionCheck){
      const scope=completionCheck.scope;
      const sample=SAMPLES.find(s=>s.oid===OID && s.id===scope?.sampleId);
      const target=LIBRARIES.find(l=>l.sid===sample?.id && l.id===scope?.libraryId);
      if(!sample || scope.orderId!==OID || !target || !['amplification','library_prep','seq','add'].includes(scope.stage) ||
        target.st?.[scope.stage]?.state!=='已提交')return null;
    }
    // A draft may be incomplete. A new approval or submission may not be.
    if(!restore){
      if(!guardSubmissions(state,sent,viewer,()=>labRules().grade))return null;
      const waiting=new Set(state.ORDERS.filter(o=>o.planRequired && !state.LOADPLAN?.some(p=>p.orderId===o.id)).map(o=>o.id));
      for(const s of SAMPLES){
        if(waiting.has(s.oid) && s.st?.load?.state==='已提交')return null;
      }
    }
  }else if(!isDeepStrictEqual(state.LIBRARIES,LIBRARIES))return null;
  return {...state,OID,D,LD,ORD,SAMPLES,LIBRARIES,rev:state.rev+1,updatedAt:new Date().toISOString()};
}

function previewFields(source,scenarios) {
  // This snapshot uses a JavaScript object literal. Drop complete sections before serving it.
  function between(start,end,substitute){
    const a=source.indexOf(start),b=source.indexOf(end,a+start.length);
    if(a<0 || b<=a)throw Error('原版配置的结构不匹配，已停止预览');
    source=source.slice(0,a)+substitute+'\n'+source.slice(b);
  }
  const staff=scenarios?labStaff:['实验员甲','实验员乙'];
  between('  src:', '  sampleTypes:',`  src:'云准工作台', previewFlow:${!!scenarios}, me:${JSON.stringify(staff[0])}, staff:${JSON.stringify(staff)},
  staffPick:${JSON.stringify([...staff,'其他'])}, gradeReviewers:[], contracts:[],`);
  between('  indexNums:', '  platforms:', '  indexNums:[],');
  between('   seqCompanies:', '  dataGs:', `  seqCompanies:${JSON.stringify(scenarios?partners:[])},`);
  // The old product-to-form mapping was never confirmed. Keep only the manual picker.
  between('  /* 解离方案默认带出', '  dissocKits:', '');
  between('           ["kit", "解离方案"', '           ["enz", "酶种类"',
    '           ["kit", "解离方案", "autoedit", { o: "dissocKits", lv: "o", w: "full" }],');
  if(scenarios)source=source.replace(/(\["(?:fclump|fdebris)",[^\n]+?)rq: false, rec: true/g,'$1rq: true');
  return source;
}

function previewBooks(layout,rows,scenarios){
  const books=new Map();
  const projects=[...new Set(rows.map(r=>r.no))].map(no=>{
    const entries=rows.filter(row=>row.no===no);
    return {...entries[0],count:entries.length};
  });
  for(const [i,{title,sheets}] of layout.entries()){
    const id=['demo','projects','payments'][i];
    const tabs=sheets.map(({name,rowCount,widths,headers,positions},j)=>{
      const cells={};
      headers.forEach((cell,c)=>{cells['0:'+c]=cell;});
      positions.forEach(([r,alias],n)=>{
        if(scenarios){
          if(!i){
            const entry=rows[alias-1];
            if(!entry)return;
            const data={...entry.sheet?.lib,...entry.sheet?.seq,...entry.sheet?.add,seqno:entry.ref};
            (j?SEQ_COLUMN_KEYS:COLUMN_KEYS).forEach((key,c)=>{if(data[key])cells[r+':'+c]={v:data[key]};});
            return;
          }
          const item=projects[n];
          if(!item)return;
          const {info,date,no,count}=item;
          const values=i===1?[date,info.salesname,info.custorg,info.custname,info.lab,no,info.kittype,info.species,info.stype,count]:
            [info.salesname,info.custname,info.agent,no];
          values.forEach((v,c)=>{cells[r+':'+c]={v};});
          return;
        }
        if(!i){cells[r+':0']={v:'TEST-'+String(alias).padStart(2,'0')};return;}
        const row=rows[n%rows.length];
        const values=i===1?[row.date,'销售甲','示例单位'+(n+1),'示例客户'+(n+1)]:['销售甲','示例客户'+(n+1)];
        values.forEach((v,c)=>{cells[r+':'+c]={v};});
      });
      return {id:j?'sheet-seq':'sheet-1',name,rowCount,colCount:widths.length,
        colWidths:Object.fromEntries(widths.entries()),cells};
    });
    const now=Date.now()-i*1000;
    const original={title,activeSheetId:tabs[0].id,sheets:tabs};
    const payload=id==='demo'?editorLayout(original):original;
    if(id==='demo' && scenarios)fixedValues(payload);
    const document={id,title,revision:1,createdAt:now,updatedAt:now,preview:payload.sheets.map(s=>s.name+' · '+s.colCount+' 列').join(' / ')};
    books.set(id,{document,payload});
  }
  return books;
}

export function workbookApi(books,readBody,connection){
  return async function(req,res,path,ok,json,deleted=()=>res.writeHead(204).end()){
    const error=(status,message)=>json(res,status,{error:{code:status===409?'conflict':'preview',message}});
    if(path==='/gridsheet/api/sync/status' && req.method==='GET'){
      const {document:doc,sync}=books.get('demo') || {};
      const {base,...status}=sync || {};
      return ok({enabled:!!connection,manual:true,hasDocument:!!doc,documentId:doc?.id,revision:doc?.revision,...status});
    }
    if(path==='/gridsheet/api/sync' && req.method==='POST' && connection){
      const request=JSON.parse(await readBody(req,4096));
      let result;
      try{result=syncWorkbook(books.get('demo'),connection.get(),request);}
      catch(e){return error(409,e.message);}
      if(result.summary.stats.pushed)connection.commit(result.lab,true);
      books.set('demo',result.book);return ok(result.summary);
    }
    const match=/^\/gridsheet\/api\/(documents|import)(?:\/([\w-]+)(\/workbook)?)?$/.exec(path);
    if(!match)return error(404,'本机不连接外部服务');
    const [,resource,id,workbook]=match;
    const identity=connection && id==='demo' && workbook && new URL(req.url || '/', 'http://localhost').searchParams.get('view')==='identity';
    const entry=books.get(id);
    if(id && !entry)return error(404,'找不到这份本机表格');
    if(req.method==='GET'){
      if(!id)return ok({documents:Array.from(books.values(),b=>b.document).sort((a,b)=>b.updatedAt-a.updatedAt)});
      if(!workbook)return ok({document:entry.document});
      const view=connection && id==='demo'?withSequencingDefaults(entry,connection.get()):entry;
      if(identity){
        try{return ok({...view,payload:identityLayout(view.payload,view.oaRows || []),revision:entry.document.revision});}
        catch(e){return error(409,e.message);}
      }
      return ok({...view,revision:entry.document.revision});
    }
    if(req.method==='DELETE' && id && !workbook){books.delete(id);return deleted();}
    const body=JSON.parse(await readBody(req,8000000));
    const title=String(body.title || entry?.document.title || '未命名工作簿').trim().slice(0,48);
    const now=Date.now();
    if(req.method==='POST' && !id){
      const document={id:randomUUID(),title,preview:'',revision:1,createdAt:now,updatedAt:now};
      const payload=body.workbook || {title,activeSheetId:'sheet-1',sheets:[{id:'sheet-1',name:'工作表1',cells:{},colCount:26,rowCount:100}]};
      if(!payload.sheets?.length || (resource==='import' && !body.workbook))return error(400,'工作表为空');
      books.set(document.id,{document,payload});return ok({document,workbook:{payload,revision:1}});
    }
    if(req.method==='PATCH' && id && !workbook){
      Object.assign(entry.document,{title,updatedAt:now});entry.payload.title=title;return ok({document:entry.document});
    }
    if(req.method!=='PUT' || !workbook)return error(405,'本机不支持此操作');
    if(body.baseRevision!==entry.document.revision)return error(409,'其他窗口已更改本机表格，请重新打开');
    if(!Array.isArray(body.payload?.sheets) || !body.payload.sheets.length)return error(400,'工作表为空');
    if(identity){
      try{body.payload=identityLayout(body.payload,undefined,entry.payload);}catch(e){return error(409,e.message);}
    }
    if(id==='demo' && entry.payload.sheets.some((s,i)=>i<2 && (body.payload.sheets[i]?.id!==s.id || body.payload.sheets[i].colCount!==s.colCount)))
      return error(409,'工作表列结构已变化，请重新打开本机预览');
    if(connection && id==='demo'){
      try{fixedValues(body.payload,entry.payload);}catch(e){return error(409,e.message);}
    }
    entry.payload=body.payload;
    const revision=entry.document.revision+1;
    Object.assign(entry.document,{revision,title,updatedAt:now,preview:entry.payload.sheets.map(s=>s.name+' · '+s.colCount+' 列').join(' / ')});
    return ok({revision,updatedAt:now});
  };
}

export function originalHost(root, rows, policy,readBody,{liveUI=false,initialBooks,scenarios=false,connection,memberOptions}={}) {
  if(!root)throw Error('原版预览需要指定 YZ_UI_ROOT 静态资源目录');
  const local=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
  const source=file=>readFileSync(resolve(root,file),'utf8');
  const files=new Map();
  const bindLocal=(path,load)=>files.set(path,liveUI?load:load());
  for(const f of ['index.html','assets/catsco-standard-footer.css','fields.js','grade.js','sync.js','collaboration.js']){
    const text=source('yunzhun-light-oa/'+f);
    files.set('/lab/'+(f==='index.html'?'':f),f==='fields.js'?previewFields(text,scenarios):
      f==='grade.js'?text+'\n'+local('yunzhun-light-oa/grade-inputs.cjs'):text);
  }
  for(const f of ['app.js','photos.html','order-list.css','order-icons.svg'])bindLocal('/lab/'+f,()=>local('yunzhun-light-oa/'+f));
  files.set('/lab/data/index-seq.js','window.INDEX_SEQ={};\n'+source('yunzhun-gridsheet/dist/yz-index-nums.js'));
  const previewOnly=`<script>
    // Only operations requiring the live service are unavailable. Navigation,
    // form controls, table arrows and the original draft button all stay native.
    const remoteOnly='input[type=file]:not(.pfile):not(.bc-pfile):not([data-library-file])${scenarios?'':',[data-donestage],[data-substage],[data-grade-review]'}';
    new MutationObserver(changes=>{
      for(const change of changes)for(const node of change.addedNodes){
        if(node.nodeType!==1)continue;
        const items=node.matches(remoteOnly)?[node]:node.querySelectorAll(remoteOnly);
        for(const el of items){
          el.disabled=true;el.title='仅正式环境可用';
          if(el.hasAttribute('data-donestage'))el.textContent='确认（仅线上）';
        }
      }
    }).observe(document.documentElement,{childList:true,subtree:true});
  </script>`;
  files.set('/lab/',files.get('/lab/').replace('</head>',previewOnly+'</head>'));
  if(scenarios)files.set('/lab/review.html',files.get('/lab/'));
  const grid='yunzhun-gridsheet/dist/';
  const html=source(grid+'index.html').replaceAll('/yunzhun-gridsheet','/gridsheet')
    .replace('自动保存到服务端','仅保存在本机预览').replaceAll('="./','="/gridsheet/');
  files.set('/gridsheet/',connection?html.replace('<head>',`<head><script>window.YZ_IDENTITY_COLUMNS=${JSON.stringify(identityColumns)}</script>`):html);
  for(const [,asset] of html.matchAll(/(?:src|href)="\/gridsheet\/(assets\/[\w-]+\.(?:js|css|svg))"/g)){
    // Expose the revision of the workbook actually displayed, not a newer server revision.
    let content=source(grid+asset).replace('window.YZ.applyPayload=function',
      'window.YZ.currentRevision=()=>w.state.revision;window.YZ.anchor=()=>w.state.anchorCell;window.YZ.applyPayload=function');
    if(connection && asset.endsWith('.js')){
      // Opt in on open, save and unload. The shared minified editor is read-only.
      const endpoint='/api/documents/${encodeURIComponent(e)}/workbook';
      if(content.split(endpoint).length!==4)throw Error('云表编辑器版本不匹配，请核对工作簿读写接口');
      content=content.replaceAll(endpoint,endpoint+'${e==="demo"?"?view=identity":""}');
    }
    files.set('/gridsheet/'+asset,content);
  }
  bindLocal('/gridsheet/yz-adapter.js',()=>local(grid+'yz-adapter.js').replaceAll('/yunzhun-gridsheet','/gridsheet'));
  bindLocal('/gridsheet/yz-navigation.css',()=>local(grid+'yz-navigation.css'));
  bindLocal('/gridsheet/yz-seq-adapter.js',()=>local(grid+'yz-seq-adapter.js'));
  for(const f of ['yz-schema.js','yz-seq-schema.js','yz-index-nums.js'])files.set('/gridsheet/'+f,source(grid+f));
  const books=previewBooks(JSON.parse(source(grid+'preview-layout.json')),rows,scenarios);
  // Restore the exact revisions and widths. Replaying PUT would change the save times and list order.
  if(initialBooks){
    if(new Set(initialBooks.map(b=>b.document.id)).size!==books.size || initialBooks.length!==books.size)
      throw Error('云表清单不匹配');
    for(const {document,payload,revision,sync} of structuredClone(initialBooks)){
      const expected=books.get(document.id)?.payload.sheets;
      if(!expected || !Number.isSafeInteger(revision) || revision<1 || revision!==document.revision ||
        !isDeepStrictEqual(expected.map(s=>[s.id,s.colCount]),payload.sheets.map(s=>[s.id,s.colCount])))
        throw Error('云表版本或分表结构不匹配');
      books.set(document.id,{document,payload,...(sync?{sync}:{})});
    }
  }else if(connection){
    const entry=books.get('demo');entry.sync=initialCheckpoint(connection.get(),entry.payload);
  }
  const api=workbookApi(books,readBody,connection);
  const mime={js:'text/javascript',css:'text/css',svg:'image/svg+xml'};
  return async function serve(req,res,path,ok,json) {

    if(/^\/gridsheet\/d\/[\w-]+\/?$/.test(path))path='/gridsheet/';
    if(req.method==='GET' && files.has(path)){
      const file=files.get(path);
      let text=typeof file==='function'?file():file;
      if(memberOptions && ['/lab/','/lab/review.html','/gridsheet/'].includes(path)){
        text=withMemberOptions(text,await memberOptions(),'/console/app/members/choices');
      }
      res.writeHead(200,{'content-type':(mime[path.split('.').pop()] || 'text/html')+'; charset=utf-8','content-security-policy':policy});
      res.end(text);return true;
    }
    if(path.startsWith('/gridsheet/api/')){
      await api(req,res,path,ok,json);
      return true;
    }
    return false;
  };
}
