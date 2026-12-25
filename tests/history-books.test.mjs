import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {text} from 'node:stream/consumers';
import {addHistoryBooks} from '../demo/history-books.mjs';
import {originalHost} from '../demo/host.mjs';
import {fixedValues,initialCheckpoint,syncWorkbook} from '../demo/sheet-sync.mjs';
import {editorColumns} from '../yunzhun-gridsheet/server/sheet-layout.mjs';

const emptyLab=()=>({previewScenarios:1,rev:7,ORDERS:[],ORD:{},SAMPLES:[],D:{},LIBRARIES:[],LD:{}});
const value=(sheet,r,c)=>sheet.cells[r+':'+c]?.v;
const row=(sheet,no,c=0)=>Number(Object.keys(sheet.cells).find(k=>k.endsWith(':'+c) && sheet.cells[k].v===no)?.split(':')[0]);
const values=(sheet,r)=>Array.from({length:sheet.colCount},(_,c)=>value(sheet,r,c));
const sync=(book,lab)=>syncWorkbook(book,lab,{documentId:'demo',baseRevision:book.document.revision});

function history(lab,count=3,experiments=2){
  const orders=[],receipts=new Map();
  for(let i=0;i<count;i++){
    const id='order-'+i,no='PO-'+i,oid='lab-'+i,customerId='c-'+i,salesId='s-'+i;
    const pure=i>=experiments,serviceType=pure?'纯生信':'常规服务',quantity=pure?1:i%4===0?3:2;
    const samples=Array.from({length:quantity},(_,j)=>({name:'样本'+j}));
    const total=10001*quantity/100,signedAt='2025-10-03T20:05:00Z';
    orders.push({id,no,customerId,salesId,at:'2025-10-01',actualStartedAt:pure?'':'2025-10-02',serviceType,
      companyId:'org-'+i,companyName:'单位'+i,customerName:'同名客户',data:{salesname:'销售'+i},sampleCount:quantity,samples,
      sign:{signedAt,snapshot:{orderId:id,orderNo:no,signNo:'QR-'+i,customerId,serviceType,signedAt,signer:'签认人',quantity,unitPrice:100.01,total}}});
    const partial=i%3===1 && !pure;
    receipts.set(no,i%3===2?{invoiced:0,paid:0}:{invoiced:partial?150.01:total,paid:partial?100.02:total,
      invoiceDate:'2025-10-08',paymentDate:'2025-10-10',invoiceNo:'000'+i});
    if(pure)continue;
    lab.ORDERS.push({id:oid,no,sourceOrderId:id,customerId,salesId,...(i===0?{arch:{at:'2025-11-01'}}:{})});
    lab.ORD[oid]={order:{agent:'经办'+i,species:'种属'+i,stype:'类型'+i,lab:'实验室'+i,kittype:'项目'+i,platform:'novaseq',readlen:'150'}};
    for(const [j,sample] of samples.entries()){
      const sid='sample-'+i+'-'+j,lid='lib-'+i+'-'+j;
      lab.SAMPLES.push({id:sid,oid,...sample});
      lab.LIBRARIES.push({id:lid,sid,no:'REF-'+i+'-'+j,st:j?{seq:{state:'已提交'}}:{}});
      lab.LD[lid]={lib:{purlot:'P-'+lid,ampdate:'20251002',libtotal:'0'},seq:{seqlot:'S-'+lid,orderM:0,
        ...(j || !i?{plat:'华大',readlen:'PE100'}:{})},add:{addM:'5',addOffdate:'2025-10-09',addOutM:'4'}};
    }
  }
  return {orders,receipts};
}

function fixture(){
  const lab=emptyLab();
  lab.ORDERS.push({id:'original',sourceOrderId:'previous'});lab.SAMPLES.push({id:'old',oid:'original'});
  lab.LIBRARIES.push({id:'old-lib',sid:'old',no:'L0'});lab.LD['old-lib']={lib:{purlot:'saved'}};
  const sheet=(width,cells,second=false)=>({id:second?'sheet-seq':'sheet-1',name:'自定义表名',cells,colCount:width,rowCount:8,
    colWidths:{0:142,1:151},rowHeights:{2:41},selection:{r:2,c:1},view:{top:31,left:18}});
  const book=(id,...sheets)=>({ok:true,document:{id,title:id,revision:4,createdAt:10,updatedAt:12},revision:4,
    payload:{title:id,activeSheetId:sheets.at(-1).id,sheets}});
  const demo=book('demo',sheet(editorColumns[0].length,{'1:0':{v:'L0'},'1:6':{v:'saved'},'3:0':{v:'手工行'}}),
    sheet(editorColumns[1].length,{'0:0':{v:'手工行'},'4:0':{v:'L0'},'7:9':{s:{bold:true}}},true));
  fixedValues(demo.payload);
  demo.sync={...initialCheckpoint(lab,demo.payload),lastSyncAt:23,lastSyncStats:{pulled:2},totalRows:2,conflicts:[]};
  const projects=book('projects',sheet(21,{'0:5':{v:'项目合同号'},'1:5':{v:'原单'},'5:20':{v:'待核对',s:{bold:true}}}));
  projects.payload.sheets[0].rowHeights[6]=32;
  const payments=book('payments',sheet(18,{'0:3':{v:'项目合同号'},'3:3':{v:'原单'},'3:17':{v:'手工备注'}}));
  return {books:[payments,demo,projects],demo,projects,payments,lab,...history(lab)};
}

test('错序、间隔和手工行保持原样；文库按标识配对，签认和累计票款按单号对应',()=>{
  const {books,demo,projects,payments,lab,orders,receipts}=fixture();
  demo.payload.sheets[0].cells['1:6'].v='人工修改';lab.LD['old-lib'].lib.purlot='实验台修改';
  demo.sync.conflicts.push({no:'L0',key:'purlot'});
  lab.SAMPLES.reverse();lab.ORDERS.reverse();lab.LIBRARIES.reverse();
  const before=structuredClone({books,lab,orders,receipts});
  assert.deepEqual(addHistoryBooks(books,lab,orders,receipts),{libraries:5,projects:3,payments:3});
  assert.deepEqual({lab,orders,receipts},{lab:before.lab,orders:before.orders,receipts:before.receipts});
  for(const [i,book] of books.entries()){
    assert.equal(book.document.revision,5);assert.equal(book.revision,5);assert.ok(book.document.updatedAt>12);
    for(const [j,sheet] of book.payload.sheets.entries()){
      const old=before.books[i].payload.sheets[j];
      for(const [pos,cell] of Object.entries(old.cells))assert.deepEqual(sheet.cells[pos],cell);
      for(const key of ['colWidths','rowHeights','selection','view','name'])assert.deepEqual(sheet[key],old[key]);
    }
  }
  assert.deepEqual(demo.sync.base.slice(0,1),before.books[1].sync.base);assert.equal(demo.sync.base.length,6);
  assert.equal(demo.sync.totalRows,7);assert.equal(demo.sync.lastSyncAt,23);
  assert.deepEqual(demo.sync.lastSyncStats,{pulled:2});assert.deepEqual(demo.sync.conflicts,before.books[1].sync.conflicts);
  const [left,right]=demo.payload.sheets,project=projects.payload.sheets[0],cash=payments.payload.sheets[0];
  for(const lib of lab.LIBRARIES.filter(l=>l.id!=='old-lib')){
    const r=row(left,lib.no);assert.ok(r>=8);assert.equal(row(right,lib.no),r);
    assert.equal(value(left,r,6),'P-'+lib.id);assert.equal(value(right,r,7),'S-'+lib.id);
    assert.deepEqual([5,14,17].map(c=>value(left,r,c)),['SPRI','SPRI','0']);
    assert.deepEqual([9,16,17,20].map(c=>value(right,r,c)),['0','5','2025-10-09','4']);
  }
  assert.equal(value(right,row(right,'REF-1-0'),5),'NovaSeq');assert.equal(value(right,row(right,'REF-1-1'),5),'华大');
  assert.equal(value(project,7,5),'PO-0');assert.equal(value(cash,4,3),'PO-0');
  assert.deepEqual(values(project,8).slice(0,20),['2025-10-01','销售1','单位1','同名客户','实验室1','PO-1','项目1','种属1','类型1',
    '2','100.01','0','0','200.02','200.02','150.01','50.01','100.02','49.99','100']);
  assert.deepEqual(values(cash,5).slice(0,17),['销售1','同名客户','经办1','PO-1','200.02',undefined,'2025-10-04',undefined,
    '单位1','云准','2025-10-08','0001','150.01','2025-10-10','100.02','100','部分回款']);
  assert.deepEqual(values(project,9).slice(10,12),['0','100.01']);assert.equal(value(cash,6,16),'未回款');
  assert.equal(cash.rowCount,8);assert.ok(left.rowCount>=13 && right.rowCount>=13 && project.rowCount>=10);
  const repeated=structuredClone(books);assert.deepEqual(addHistoryBooks(books,lab,orders,receipts),{libraries:0,projects:0,payments:0});
  assert.deepEqual(books,repeated);assert.deepEqual(sync(demo,lab).summary.conflicts.map(c=>c.no),['L0']);
});

test('首次同步无差异，后续拉取和回写只命中各自编号，归档、提交和双边冲突仍受保护',()=>{
  const {books,demo,lab,orders,receipts}=fixture();addHistoryBooks(books,lab,orders,receipts);
  const first=sync(demo,lab);
  assert.deepEqual(first.summary.stats,{added:0,pushed:0,pulled:0,locked:0,oaRows:6});
  assert.deepEqual(first.book.sync.base,demo.sync.base);assert.deepEqual(first.lab,lab);
  const [left,right]=demo.payload.sheets;
  left.cells[row(left,'REF-1-0')+':6'].v='from-grid';lab.LD['lib-1-1'].lib.purlot='from-lab';
  right.cells[row(right,'REF-0-0')+':7'].v='archived';right.cells[row(right,'REF-1-1')+':7'].v='submitted';
  right.cells[row(right,'REF-1-0')+':7'].v='grid';lab.LD['lib-1-0'].seq.seqlot='lab';
  const next=sync(demo,lab);
  assert.deepEqual(next.summary.stats,{added:0,pushed:1,pulled:1,locked:2,oaRows:6});
  assert.deepEqual(next.summary.conflicts.map(c=>[c.no,c.key]),[['REF-1-0','seqlot']]);
  assert.equal(next.lab.LD['lib-1-0'].lib.purlot,'from-grid');assert.equal(next.lab.LD['lib-1-0'].seq.seqlot,'lab');
  assert.equal(value(next.book.payload.sheets[0],row(left,'REF-1-1'),6),'from-lab');
  assert.deepEqual(next.lab.LD['lib-0-0'],lab.LD['lib-0-0']);assert.deepEqual(next.lab.LD['lib-1-1'],lab.LD['lib-1-1']);
});

test('仅纯生信且已有手填项目时只增加票款页，版本只升一次',()=>{
  const {books,demo,projects,payments,lab,orders,receipts}=fixture();
  projects.payload.sheets[0].cells['4:5']={v:orders[2].no};
  const previous=structuredClone([demo,projects]);
  assert.deepEqual(addHistoryBooks(books,lab,[orders[2]],receipts),{libraries:0,projects:0,payments:1});
  assert.deepEqual([demo,projects],previous);assert.equal(payments.revision,5);
});

test('版本、编号、归属、基线、金额和末页容量冲突整批停止，不留半次追加',()=>{
  for(const change of [x=>x.projects.revision--,x=>x.orders[1].sign.snapshot.customerId='other',
    x=>x.orders.push(x.orders[0]),x=>x.lab.ORDERS.at(-1).salesId='other',x=>x.lab.LIBRARIES.at(-1).no='L0',
    x=>x.lab.LIBRARIES.at(-1).no='手工行',x=>x.demo.sync.base.push(['L0',{}]),
    x=>x.demo.sync.base.push(['REF-1-0',{}]),x=>x.demo.payload.sheets[1].cells['4:0'].v='other',
    x=>x.receipts.delete('PO-1'),x=>x.receipts.get('PO-1').paid=300,x=>x.payments.payload.sheets[0].rowHeights[4999]=32]){
    const input=fixture();change(input);const {books,lab,orders,receipts}=input,before=structuredClone(books);
    assert.throws(()=>addHistoryBooks(books,lab,orders,receipts),Error,String(change));assert.deepEqual(books,before);
  }
});

test('隔离原版宿主：85 单、135 个文库扩容，重开后原样读取和双向同步',{skip:!process.env.YZ_UI_ROOT},async t=>{
  let lab=emptyLab();
  const start=async initialBooks=>{
    const host=originalHost(process.env.YZ_UI_ROOT,[],'',text,{scenarios:true,initialBooks,connection:{get:()=>lab,commit:s=>{lab=s;}}});
    const json=(res,code,data)=>res.writeHead(code,{'content-type':'application/json'}).end(JSON.stringify(data));
    const server=createServer((req,res)=>host(req,res,req.url,body=>json(res,200,{ok:true,...body}),json)).listen(0,'127.0.0.1');
    await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
    return async(path,body,method='POST')=>{
      const res=await fetch('http://127.0.0.1:'+server.address().port+'/gridsheet/api/'+path,
        body && {method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      assert.equal(res.status,200,path);return res.json();
    };
  };
  const path='documents/demo/workbook',read=api=>Promise.all([path,'documents/projects/workbook','documents/payments/workbook'].map(p=>api(p)));
  const books=await read(await start()),{orders,receipts}=history(lab,85,60);
  for(const sheet of books[0].payload.sheets)assert.equal(Object.keys(sheet.cells).filter(k=>/^\d+:0$/.test(k)).length,0);
  assert.deepEqual(addHistoryBooks(books,lab,orders,receipts),{libraries:135,projects:85,payments:85});
  const reopened=await start(JSON.parse(JSON.stringify(books)));
  const [{oaRows,...stored},...others]=await read(reopened);
  assert.deepEqual([stored,...others],books);
  assert.equal(oaRows.length,135);assert.equal(new Set(oaRows.map(r=>r.ref)).size,135);
  const byRef=new Map(oaRows.map(r=>[r.ref,r]));
  for(const lib of lab.LIBRARIES){
    const sample=lab.SAMPLES.find(s=>s.id===lib.sid),order=lab.ORDERS.find(o=>o.id===sample.oid);
    const view=byRef.get(lib.no);
    assert.equal(view.orderNo,order.no);assert.equal(view.kittype,lab.ORD[order.id].order.kittype);
    assert.equal(view.orderM,'0');assert.equal(view.orderG,'');assert.equal(view.ldate,'');
  }
  const [book]=books,[left,right]=book.payload.sheets;
  assert.ok(left.rowCount>=135 && right.rowCount>=135);assert.equal(row(left,'REF-59-1'),134);
  const run=baseRevision=>reopened('sync',{documentId:'demo',baseRevision});
  assert.deepEqual((await run(book.revision)).stats,{added:0,pushed:0,pulled:0,locked:0,oaRows:135});
  left.cells[row(left,'REF-59-0')+':6'].v='grid-59';lab.LD['lib-58-0'].seq.seqlot='lab-58';
  const saved=await reopened(path,{baseRevision:book.revision,payload:book.payload},'PUT');
  assert.deepEqual((await run(saved.revision)).stats,{added:0,pushed:1,pulled:1,locked:0,oaRows:135});
  const current=await reopened(path);
  assert.equal(lab.LD['lib-59-0'].lib.purlot,'grid-59');assert.equal(value(current.payload.sheets[1],row(right,'REF-58-0'),7),'lab-58');
  assert.deepEqual(await read(await start([current,...books.slice(1)])),[current,...books.slice(1)]);
});
