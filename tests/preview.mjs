// Loopback-only fixtures. No credentials, business files, gateway, or external calls.
import './local-ui.mjs';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { book,customerBalance,record,financeRoutes } from '../yunzhun-staff-desk/finance.mjs';
import { businessRoutes } from '../yunzhun-staff-desk/bridge.mjs';
import { cleanRegister, registerRoute, recordsRoute } from '../shared-register.mjs';
import { signatureStage,ownsOrder,customerOrder,customerIntake,openInvite } from '../yunzhun-staff-desk/operations.mjs';
import { annualOrders,syncLabOrders,signatureContext } from '../demo/order-sync.mjs';
import {confirmationPreview,projectLink,projectStatus,projectDocument,orderSummary,signableSnapshot} from '../demo/project-confirmation.mjs';
import { editSamples } from '../demo/sample-edits.mjs';
import { changeRecord,recordOperationStarts } from '../yunzhun-light-oa/order-record.mjs';
import { syncOrderRecords } from '../yunzhun-staff-desk/handoff.mjs';
import { originalHost, originalFixtures, originalLedger, previewDraft } from '../demo/host.mjs';
import { seedLabScenarios, scenarioRows, reviewScenario } from '../demo/lab-scenarios.mjs';
import {reviewSessions} from '../demo/review-session.mjs';
import {mayReview} from '../yunzhun-light-oa/review-policy.mjs';
import { reportDesk,staffRows,portalRows } from '../demo/reports.mjs';
import { displayOrder,exampleView } from '../demo/report-examples.mjs';
import { reportTemplateAt } from '../yunzhun-staff-desk/templates.mjs';
import { photoPreview } from '../demo/photos.mjs';
import { countQueue } from '../demo/count-queue.mjs';
import { labStaff,sellers as demoSales,demoCustomers } from '../demo/roles.mjs';
import { addFinanceExamples } from '../demo/finance-examples.mjs';
import { acceptanceOrders } from '../demo/acceptance-orders.mjs';
import {previewClients,historyFields} from '../demo/history.mjs';
import { directoryCustomer,handleDirectory } from '../demo/directory.mjs';
import { libraryArchive } from '../demo/library-archive.mjs';
import { mailInbox } from '../demo/mail-inbox.mjs';
import {captureSubmissions} from '../demo/submissions.mjs';

const ExcelJS=createRequire(import.meta.url)('exceljs');
const staff={role:'staff',id:'staff-demo',name:'内勤',canReadFinance:true,canWriteFinance:true,canReassignFinance:true,canManageTemplates:true};
const sales={role:'sales',id:'sales-demo',name:'销售甲',customerIds:['C01','C02','C03']};
const customer={role:'customer',scope:'customer',customerId:'C01',id:'visitor-demo',canReadBalance:true};
const reportViewer={role:'customer',scope:'order',orderId:'unsigned',id:'visitor-report'};
const subject={id:'C01',name:'林老师',company:'示例单位一',groupName:'第一组',code:'DEMO01'};
const day='2026-12-12';
function fixtures(){
  const customers=[{...subject},{...subject,id:'C02',company:'示例单位二',groupName:'第二组',code:'DEMO02'},
    {...subject,id:'C03',name:'周老师',company:'示例单位三',groupName:'新客户',code:'DEMO03'}];
  const orders=customers.map((c,i)=>({id:'order-'+i,no:'PO-2026120'+(i+1)+'-01',at:'2026-12-0'+(i+1),
    customerId:c.id,companyName:c.company,companyId:c.id,customerName:c.name,salesId:sales.id,
    data:{salesname:sales.name,custname:c.name},samples:[],sampleCount:0,signed:true,passedSteps:0,
    lifecycle:'running',lifecycleLabel:'已签认',lifecycleGroup:'lab',actualStartedAt:'2026-12-05',
    sign:{signedAt:i===2?'2026-12-13':'2026-12-04',snapshot:{signNo:'QR-120'+(i+1),total:[30000,12000,10000][i],quantity:1,
      serviceType:i===1?'纯生信':'标准服务',unitPrice:[30000,12000,10000][i]}}}));
  orders.push({...orders[0],id:'unsigned',no:'PO-20261201-02',signed:false,sign:null,
    lifecycle:'loadplan',lifecycleLabel:'报告可转发',lifecycleGroup:'staff',qc:{ready:true},code:'DEMO-REPORT'});
  orders.push({...orders[1],serviceType:'纯生信',id:'ready-demo',no:'PO-DEMO-03',signed:false,sign:null,
    lifecycle:'sign',lifecycleLabel:'待签认',lifecycleGroup:'staff'});
  return {customers,orders,confirmationTotals:{'ready-demo':1200},projects:{'order-0':{discount:2000,discountReason:'约定减款',discountLog:[{at:day,by:staff.name,from:0,to:2000,reason:'约定减款'}]}},
    invoices:[],invoiceContracts:[],intakes:[{id:'draft1',no:'IK-01',customerId:'C01',customer:subject.name,company:subject.company,at:day,count:1,salesId:sales.id},
      {id:'draft2',no:'IK-02',customerId:'C01',customer:subject.name,company:subject.company,at:day,count:1,salesId:sales.id}],
    contracts:customers.map((c,i)=>({id:'ctr'+i,no:'C-00'+i,customerId:c.id,customer:c.name,total:100000})),
    invoiceDocs:[{id:'invoice-01',at:day,amount:20000,customerId:'C01',invNo:'FP-01',by:staff.name}],
    payments:[{id:'receipt-01',at:day,amount:10000,customerId:'C01',by:staff.name},
      {id:'receipt-02',at:day,amount:10000,customerId:'C02',by:staff.name}],
    advances:[{id:'advance-01',customerId:'C03',amount:10000,at:day,by:staff.name}],
    advanceDeductions:[{id:'use-1',customerId:'C03',paymentId:'advance-01',projectId:'order-2',amount:3000,at:'2026-12-13',by:staff.name},
      {id:'use-2',customerId:'C03',paymentId:'advance-01',projectId:'order-2',amount:2000,at:'2026-12-15',by:staff.name}],invites:[]};
}
export function monthlyFixtures(){
  const s=fixtures();
  const [chen,lin,zhou]=s.customers;
  s.confirmationTotals={};
  chen.name='陈老师';zhou.company='示例大学';zhou.groupName='第一课题组';
  const service=(client,seq,type,total,start,signature)=>{
    const date=signature || '2026-12-31',suffix=date.slice(5).replace('-','')+'-0'+seq;
    if(!signature)s.confirmationTotals['PO-'+suffix]=total;
    return {...s.orders[0],id:'PO-'+suffix,no:'PO-'+suffix,at:start,customerId:client.id,customerName:client.name,
      companyName:client.company,companyId:client.id,data:{salesname:sales.name,custname:client.name},serviceType:type,
      actualStartedAt:start,signed:!!signature,lifecycle:signature?'running':'sign',lifecycleLabel:signature?'已签认':'待签认',
      ...(!signature?{loadJudge:{done:true,total:1,judged:1,qty:1}}:{}),
      sign:signature?{signedAt:signature,snapshot:{total,quantity:1,unitPrice:total,serviceType:type,signNo:'QR-'+suffix}}:null};
  };
  s.orders=[service(chen,1,'普通测序',60000,'2026-12-01','2026-12-09'),service(lin,2,'普通测序',56000,'2026-10-08','2026-11-15'),
    service(zhou,1,'普通测序',12000,'2026-12-16','2026-12-28'),service(zhou,2,'纯生信',8000,'2026-12-20','2026-12-30'),
    service(zhou,3,'追加测序',4000,'2026-12-31',''),service(chen,4,'纯生信',6000,'2026-11-01','2026-11-03')];
  s.projects={};s.invoiceDocs=[];s.advanceDeductions=[];s.intakes=[];
  s.payments=[{id:'HK-1118',at:'2026-11-18',amount:6000,customerId:chen.id,by:staff.name},
    {id:'HK-1218',at:'2026-12-18',amount:60000,customerId:chen.id,by:staff.name},
    {id:'HK-1221',at:'2026-12-21',amount:56000,customerId:lin.id,by:staff.name}];
  s.advances=[{id:'YF-1210-01',at:'2026-12-10',amount:30000,customerId:zhou.id,method:'银行转账',by:staff.name}];
  const prior=book(s,projectRows(s)).commissions.items.filter(r=>r.month==='2026-11');
  for(const operation of ['approve','lock'])record(s,projectRows,'review',{month:'2026-11',ids:prior.map(r=>r.id),
    operation,requestId:'example-'+operation,revision:s.financeRevision || 0},staff,new Date('2026-12-05T06:30:00Z'));
  return s;
}
export function staffFixtures(){
  const s=fixtures();
  const people=[['陈老师','示例大学 · 医学院'],['林老师','示例研究院'],['周老师','示例大学 · 生科院'],
    ['许老师','示例医院'],['黄老师','示例研究中心'],['宋老师','示例医科大学'],['赵老师','示例科技公司']];
  s.customers=people.map(([name,company],i)=>({...s.customers[i],id:'C0'+(i+1),name,company,companyId:'U0'+(i+1),groupName:'课题组 '+(i+1)}));
  s.orders=[];s.projects={};s.intakes=[];s.advanceDeductions=[];
  const sample=fixtures().orders[0];
  s.confirmationTotals={};
  function service(n,seq,start,sign,total,type='普通测序'){
    const c=s.customers[n-1],no='PO-12'+start+'-0'+seq,at='2026-12-'+start;
    if(!sign)s.confirmationTotals[no]=total;
    s.orders.push({...sample,id:no,no,at,customerId:c.id,customerName:c.name,companyId:c.companyId,companyName:c.company,
      data:{custname:c.name,salesname:n<5?'销售甲':'销售乙'},salesId:n<5?sales.id:'sales-demo-b',actualStartedAt:at,
      signed:!!sign,lifecycle:sign?'running':'sign',lifecycleLabel:sign?'已签认':'待签认',serviceType:type,
      sign:sign?{signedAt:'2026-12-'+sign,snapshot:{total,unitPrice:total,quantity:1,serviceType:type,signNo:'QR-'+no.slice(3)}}:null});
  }
  service(1,1,'01','04',5000);service(1,2,'06','',10000);
  service(2,1,'02','05',20000);service(3,1,'03','04',7600);service(3,1,'07','09',4800,'纯生信');
  service(3,1,'11','15',3400);service(4,1,'05','08',12600);service(5,1,'08','10',3200,'纯生信');
  service(6,1,'14','16',4000);service(7,1,'12','13',8800,'技术服务');
  const entry=(id,n,day,amount,extra={})=>({id,customerId:'C0'+n,at:'2026-12-'+day,by:staff.name,amount,method:'银行转账',...extra});
  s.payments=[entry('HK-1208',2,'08',20000,{channel:'agency',agent:'示例合作方甲',evidence:'DS-01'}),
    entry('HK-1218',3,'18',10000),entry('HK-1212',4,'12',12600,{channel:'agency',agent:'示例合作方乙',evidence:'DS-02'}),
    entry('HK-1213',5,'13',5000),entry('HK-1216',7,'16',4000)];
  s.collectionTransfers=[{id:'ZH-1215',paymentId:'HK-1208',customerId:'C02',at:'2026-12-15',amount:19000,fee:1000,reason:'对账单 DS-01 确认费用',by:staff.name},
    {id:'ZH-1219',paymentId:'HK-1212',customerId:'C04',at:'2026-12-19',amount:8000,fee:0,by:staff.name}];
  s.advances=[entry('YF-1202',1,'02',3000),entry('YF-1211',6,'11',6000)];
  s.invoiceDocs=[1,2,3,5,7].map((n,i)=>({id:'FP-00'+n,invNo:'DEMO-2026120'+n,at:'2026-12-18',customerId:'C0'+n,
    amount:[5000,20000,7600,3200,8800][i],issuerType:n===2?'partner':'self',issuer:n===2?'示例合作方甲':'云准',
    title:s.customers[n-1].company,taxCategory:n===5?'咨询服务费':'研发和技术服务',invoiceItem:n===5?'数据分析服务':'技术服务',by:staff.name,evidence:'PJ-00'+n}));
  s.contracts=s.contracts.map((r,i)=>({...r,customer:s.customers[i].name}));
  s.openingBalances=[{id:'opening-07',customerId:'C07',at:'2026-11-30',count:8,amount:32000,paid:32000,issued:32000,advance:0,note:'历史订单 001 至 008',by:staff.name}];
  return s;
}
function projectRows(s){return s.orders.map(o=>({orderId:o.id,no:o.no,sales:o.data.salesname,company:o.companyName,
  custName:o.customerName,serviceType:o.sign?.snapshot?.serviceType,qtySource:'signed',execQty:o.sign?.snapshot?.quantity || 1}));}

function previewCustomers(store,lab,clients){
  for(const {id,name,company,groupName} of clients){
    let c=store.customers.find(c=>c.id===id);
    if(!c)store.customers.push(c={id,code:'YZ26'+id.slice(1)});
    Object.assign(c,{name,company,groupName});
    for(const row of [...store.contracts,...store.commissionReviews]){
      if(row.customerId===id)row.customer=name;
    }
  }
  for(const o of store.orders){
    const client=clients.find(c=>c.id===o.customerId);
    const info=lab.ORD[o.labOrderId]?.order;
    const fallback={'PO-1230-02':['LJ-12-A','LJ-12-B'],'PO-1231-03':['LJ-12-C'],'PO-1103-04':['NC-11-01']};
    const names=info?lab.SAMPLES.filter(s=>s.oid===o.labOrderId).map(s=>s.name):fallback[o.no];
    o.companyName=client.company;o.customerName=client.name;
    Object.assign(o.data,{salesname:demoSales[client.owner].name,custname:client.name,custorg:client.company,stype:info?.stype,kit:info?.kittype});
    o.samples=names.map(name=>({name}));o.sampleCount=names.length;
  }
}
// Original local fixtures predate company IDs. Resolve their established group
// links only in a read-only copy for the staff ledger and its Excel export.
export function previewFinanceStore(store){
  const profiles=demoCustomers(true),result=structuredClone(store);
  const anchors={wang:'zhou',yang:'lin',xu:'lin2'};
  for(const c of result.customers){
    if(c.companyId!=null || c.pending)continue;
    const p=profiles.find(x=>x.id===c.id);
    if(!p)continue;
    const group=result.groups?.find(g=>g.id===(c.groupId || 'demo-group-'+c.id));
    if(group){
      const co=result.companies?.find(x=>x.id===group.companyId);
      if(co && co.name===c.company && group.name===c.groupName)c.companyId=co.id;
    }else if(!result.companies?.length && !c.groupId && p.name===c.name && p.company===c.company && p.groupName===c.groupName){
      const owner=profiles.find(x=>x.key===(anchors[p.key] || p.key));
      if(store.customers.some(x=>x.id===owner.id && x.company===owner.company && x.companyId==null))c.companyId=owner.id;
    }
  }
  return result;
}
function json(res,code,obj){res.writeHead(code,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj));}
async function readBody(req,limit=100000){
  // A Chinese character can straddle two network buffers in a large OA save.
  req.setEncoding('utf8');
  let s='',over=false;
  for await(const chunk of req){if(!over){s+=chunk;if(s.length>limit)over=true;}}
  if(over)throw Error('内容过长');
  return s;
}
const files={'/staff/':'yunzhun-staff-desk/index.html','/staff/index.html':'yunzhun-staff-desk/index.html',
  '/mail-archive/':'yunzhun-light-oa/mail-archive.html',
  '/lab/':'tests/lab-preview.html','/gridsheet/':'tests/lab-preview.html',
  '/staff/contracts.html':'yunzhun-staff-desk/contracts.html','/sales/':'yunzhun-staff-desk/sales.html','/customer/':'yunzhun-customer-view/index.html'};
// Only substitute loopback destinations. The console owns navigation and labels.
const previewPaths={
  'lab-oa':'/lab/', gridsheet:'/gridsheet/', 'index-ledger':'/register/',
  'mail-archive':'/mail-archive/', 'staff-desk':'/staff/', sales:'/sales/',
  'customer-portal':'/customer/?code=DEMO01', outsource:'/outsource/'
};
// Synthetic references only, shared by all three views. No source rows or financial fields.
const labRows=[
  ['TEST-01','PO-1209-01','实验员甲','2026-12-21','待核对','已登记'],
  ['TEST-02','PO-1115-02','实验员乙','2026-12-20','已登记','待核对'],
  ['TEST-03','PO-1228-01','实验员甲','2026-12-29','已登记','已登记'],
  ['TEST-04','PO-1228-01','实验员乙','2026-12-30','待核对','待核对']
].map(([ref,no,owner,date,first,second])=>({ref,no,owner,date,first,second}));
function labFixtures(store,interactive,acceptance){
  const ORDERS=[...new Set(labRows.map(row=>row.no))].map(no=>{
    const desk=store.orders.find(row=>row.no===no);
    const id='lab-'+no;
    if(interactive && desk){
      desk.labOrderId=id;
      if(no==='PO-1209-01')delete desk.actualStartedAt;
    }
    return {id,no,actualStartedAt:desk?.actualStartedAt || ''};
  });
  if(acceptance)return {ORDERS,rev:0,LOADPLAN:[]};
  const row=ORDERS[0],notice={targetId:row.id,orderNo:row.no,id:'demo-notice',revision:2,at:'2026-12-20T07:20:00Z'};
  const desk=store.orders.find(o=>o.no===row.no);
  if(interactive && desk)desk.planDelivery={...notice,delivered:true,deliveredAt:notice.at};
  return {ORDERS,rev:0,LOADPLAN:[{orderId:row.id,notice}]};
}
function labView(state){
  return {rev:state.rev,orders:state.ORDERS.map(({id,no,arch,actualStartedAt})=>({id,no,arch,actualStartedAt,
    notice:state.LOADPLAN.find(p=>p.orderId===id)?.notice}))};
}
function nextNumber(day,used){
  const stamp=day.replaceAll('-','');
  if(!/^\d{8}$/.test(stamp))throw Error('无效的日期');
  const taken=new Set(used.map(o=>o.no));
  for(let n=1;;n++){
    const no='PO-'+stamp+'-'+String(n).padStart(2,'0');
    if(!taken.has(no))return no;
  }
}
const policy="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; form-action 'self'; base-uri 'none'";
function loadSource(file){
  let source=readFileSync(new URL('../'+file,import.meta.url),'utf8');
  if(file==='yunzhun-index-ledger/index.html'){
    const rows=labRows.map(r=>({vendor:'demo',lib:r.ref,no:r.no,owner:r.owner}));
    const vendors=[{key:'demo',id:'demo',label:'送测记录',acc:'0F5F57',soft:'E8F0EE',
      cols:[{h:'订单号',f:'no'},{h:'经办人',f:'owner'}]}];
    const start=source.indexOf('const VENDORS = '),end=source.indexOf('const $ = s => document.querySelector(s);',start);
    if(start<0 || end<=start || !source.slice(start,end).includes('const DATA = '))throw Error('预览数据隔离失败');
    source=source.slice(0,start)+'const VENDORS = '+JSON.stringify(vendors)+';\nconst DATA = '+JSON.stringify(rows)+';\n'+source.slice(end);
  }
  return source;
}
// Keep test runs pinned. The local workbench can reread its UI without dropping the in-memory drafts.
const pages=new Map([...new Set([...Object.values(files),'yunzhun-index-ledger/index.html','yunzhun-outsource/index.html',
  'yunzhun-light-oa/order-panel.js','yunzhun-console/public/index.html','yunzhun-console/public/apps.js','yunzhun-console/public/shell.js'])].map(file=>[file,loadSource(file)]));
function page(res,source){
  res.writeHead(200,{'content-type':'text/html; charset=utf-8','content-security-policy':policy});
  res.end(source.replace(/<html\b/i,'<html data-isolated-demo'));
}


export function demo({monthly=false,accounts=false,lab=false,original=false,scenarios=original,persistence,initialRegister,initialLab,initialBooks,initialReports,initialPhotos,initialStore,checkpoint,liveUI=false,reportExamples=liveUI,financeExamples=true,acceptance=false,readCount,archiveDir,reviewAccount,reviewDesk=true,mailDir}={}){
  if(acceptance && (!original || !scenarios || initialLab || initialStore || initialBooks || initialRegister || initialPhotos || initialReports ||
    checkpoint || persistence || mailDir || archiveDir))throw Error('验收订单只能用于全新的本机预览');
  if(original)lab=true;
  let chain=Promise.resolve();
  const serial=fn=>chain=chain.then(fn,fn);
  let memory=persistence?null:(accounts?staffFixtures():monthly || lab?monthlyFixtures():fixtures());
  if(lab && (persistence || accounts))throw Error('实验员演示仅使用独立的内存样例');
  // Restart a local preview without replaying historical sends as new ones.
  if(initialRegister){
    const {dataset,revision,data,by,at,sentAt={}}=initialRegister;
    if(!original || dataset!=='local-catalogue' || !Number.isSafeInteger(revision) || revision<0)throw Error('预览台账版本不匹配');
    memory.registers={[dataset]:{revision,data:cleanRegister(data),by,at,sentAt:structuredClone(sentAt)}};
  }
  let labState=labFixtures(memory || {orders:[]},lab,acceptance);
  const catalogue=original && scenarios && JSON.parse(readFileSync(process.env.YZ_UI_ROOT+'/yunzhun-gridsheet/dist/yz-index-nums.js','utf8')
    .replace(/^window\.YZ_INDEX_NUMS\s*=\s*/,'').replace(/;\s*$/,''));
  const source=file=>liveUI?loadSource(file):pages.get(file);
  const consoleFile=name=>source('yunzhun-console/public/'+name);
  if(original)labState=originalFixtures(labState,memory,acceptance?[]:labRows);
  if(initialLab){
    if(scenarios && initialLab.previewScenarios===1)labState=seedLabScenarios(labState,catalogue);
    if(scenarios && initialLab.ORDERS.some(o=>o.legacyNo))labState=annualOrders(labState,memory);
    if(initialStore){
      if(!original || !scenarios || !initialRegister)throw Error('本机业务快照缺少配套的实验或台账记录');
      memory={...structuredClone(initialStore),registers:memory.registers};
      // Rebuild the original registration identities before restoring their archive logs.
      const archived=new Map(initialLab.ORDERS.filter(r=>r.arch?.at && r.sourceOrderId).map(r=>[r.sourceOrderId,r]));
      const orders=memory.orders.map(o=>{
        const r=archived.get(o.id);
        if(!r || !o.archive?.at || o.archive.at!==r.arch.at || o.archive.sourceId!==r.id || r.id!=='lab-'+o.id ||
            r.no!==o.no || o.customerId!==r.customerId || o.salesId!==r.salesId || !r.recordHistory?.length)return o;
        const {archive,...original}=o;return original;
      });
      labState=syncLabOrders(labState,{...memory,orders},initialLab.updatedAt,initialLab.ORDERS);
    }
    // Only a trusted local handoff can restore the server-owned order log.
    const priorOrders=new Map(initialLab.ORDERS.map(o=>[o.id,o]));
    labState.ORDERS=labState.ORDERS.map(order=>{
      const prior=priorOrders.get(order.id);
      if(!prior?.recordHistory?.length || prior.no!==order.no)return order;
      const restored={...order};
      for(const k of ['arch','recordHistory','actualStartedAt','startEvidence']){
        if(Object.hasOwn(prior,k))restored[k]=structuredClone(prior[k]);else delete restored[k];
      }
      return restored;
    });
    // Trusted handoffs may contain a newer sample registry than the static fixtures.
    if(scenarios && initialLab.previewScenarios===1){
      const {SAMPLES,LIBRARIES,D,sampleLists,editor,seq,executionHighWater}=structuredClone(initialLab);
      const sampleIds=new Set(SAMPLES.map(s=>s.id));
      if(new Set(LIBRARIES.map(l=>l.id)).size!==LIBRARIES.length || new Set(LIBRARIES.map(l=>l.no)).size!==LIBRARIES.length ||
         LIBRARIES.some(l=>!l.id || !l.no?.trim() || !sampleIds.has(l.sid)) ||
         SAMPLES.some(s=>!D[s.id]?.recv))throw Error('样本与文库清单不匹配');
      labState={...labState,SAMPLES,LIBRARIES,D,sampleLists,editor,seq:seq || {},executionHighWater:executionHighWater || 0};
    }
    const draft=original && previewDraft(labState,{baseState:labState,state:{D:{},LD:{},...structuredClone(initialLab)}},{restore:true});
    if(!draft || !Number.isSafeInteger(initialLab.rev) || initialLab.rev<0)throw Error('实验草稿与原版预览不匹配');
    labState={...draft,rev:initialLab.rev,updatedAt:initialLab.updatedAt};
    if(scenarios && Array.isArray(initialLab.LOADPLAN))labState.LOADPLAN=structuredClone(initialLab.LOADPLAN);
  }
  if(original && scenarios)labState=seedLabScenarios(labState,catalogue,{deferNumbers:acceptance});
  if(original && scenarios)labState=syncLabOrders(labState,memory,labState.updatedAt);
  const clients=previewClients(memory);
  if(original && scenarios && !initialStore)previewCustomers(memory,labState,clients);
  const sellers=[sales,{...sales,id:'sales-demo-b',name:'销售乙'}].map((s,i)=>
    original && scenarios ? {...s,name:demoSales[i].name,customerIds:clients.filter(c=>c.owner===i).map(c=>c.id)} : s);
  if(original && scenarios && financeExamples && !initialStore)addFinanceExamples(memory,clients,sellers,projectRows);
  if(acceptance)({lab:labState,photos:initialPhotos,reports:initialReports}=acceptanceOrders(memory,labState,clients,sellers));
  if(initialLab)syncOrderRecords(memory,labState);
  const labName=original && scenarios?labStaff[0]:'实验员甲';
  const reviewers=reviewSessions({ok:true,id:'lab-demo',name:labName},scenarios?reviewAccount:null,false,{
    previewDesk:reviewDesk && original && scenarios && !persistence && !archiveDir && !mailDir
  });
  const reports=original && scenarios ? reportDesk({sellers,customers:clients,initialReports,readBody,json,readStore:()=>memory,getReportView(input){
    const view=reportExamples?exampleView(input):input;
    return {slots:view.slots,report:{...view.report,...reportTemplateAt(memory,input.order.reportFieldsOnly?null:input.order.reportSentAt)}};
  }}) : null;
  const visitors=new Map();
  const photos=original ? photoPreview({initialPhotos,readBody,json}) : null;
  photos?.validate(labState);
  let submissions=[];
  function updateLab(next,fromSheet=false){
    photos?.validate(next);
    if(original && scenarios)submissions=captureSubmissions(submissions,labState,next,fromSheet===true);
    photos?.clean(labState,next);
    labState=next;reports?.sync(next);
  }
  reports?.sync(labState);
  const saveLab=photos?countQueue({get:()=>labState,commit:updateLab,serial,image:photos.image,readCount}):updateLab;
  const rows=()=>original && scenarios?scenarioRows(labState):labRows;
  const readLedger=()=>original?originalLedger(readFileSync(new URL('../yunzhun-index-ledger/index.html',import.meta.url),'utf8'),rows()):source('yunzhun-index-ledger/index.html');
  const ledger=liveUI?null:readLedger();
  // Membership fixtures exist only in the fresh, loopback-only acceptance instance.
  const fixtureViewer=Object.freeze({id:'preview-directory'});
  const memberHost=acceptance && {
    json,readBody,serial:fn=>fn(),canManageMembers:viewer=>viewer===fixtureViewer,
    readStore:()=>memory,writeStore:next=>{memory=next;},
    listMembers:()=>labStaff.map((name,i)=>({id:'preview-'+i,name,active:true}))
  };
  const memberApi=acceptance && import('../yunzhun-staff-desk/member-options.mjs');
  const host=original && originalHost(process.env.YZ_UI_ROOT,rows(),policy,readBody,{liveUI,initialBooks,scenarios,
    memberOptions:acceptance && (async()=>(await memberApi).readMemberOptions(memberHost)),
    connection:scenarios?{get:()=>labState,commit:updateLab}:null});
  const readStore=persistence?.readStore || (()=>memory);
  const writeStore=persistence?.writeStore || (s=>{checkpoint?.(s);memory=s;});
  if(checkpoint)checkpoint(memory);
  function transaction(fn){
    const state=readStore(),result=fn(state);
    if(result!=null)writeStore(state);
    return result;
  }
  const register=registerRoute({dataset:original?'local-catalogue':'preview-v1',read:readStore,transaction,readBody,json});
  let inbox;
  const archive=original && scenarios && libraryArchive({dir:archiveDir,allowPdf:!persistence,readBody,json,getLab:()=>labState,commitLab:updateLab,getSubmissions:()=>submissions,inboxStatus:()=>inbox?.status() ?? null});
  if(mailDir && (!archive || !archiveDir))throw Error('收件需单独的持久档案目录');
  const getRecords=s=>s.previewRecords || {revision:0,data:{demo:[{id:'row-1',note:''}]}};
  const fields=original && scenarios || memory?.previewHistory?.version===1?historyFields:[{k:'note',n:'备注',g:'note',w:300}];
  const products=[{k:'demo',n:'外送记录',cols:fields.map(f=>f.k)}];
  const recordsHandler=recordsRoute({products,read:()=>getRecords(readStore()),
    transaction:fn=>transaction(s=>fn(s.previewRecords=getRecords(s))),readBody,json});
  const displayOrderNo=o=>reports && /^PO-\d{4}-\d+$/.test(o.no)?'PO-2026'+o.no.slice(3):o.no;
  // Uploads only acquire the shared lock after OCR. Other writes are serialized at the listener.
  const businessHost={readStore:()=>structuredClone(readStore()),writeStore,serial:fn=>fn(),serialImport:persistence?.serial || serial,projectRows,readBody,json,ExcelJS,
    onOrderConfirmed(store){
      if(!reports)return;
      const next=syncLabOrders(labState,store);
      if(next!==labState)updateLab(next);
    },
    financeNow:monthly?()=>new Date('2027-01-05T02:00:00Z'):accounts?()=>new Date('2026-12-22T04:00:00Z'):undefined,
    createInvoiceContract:(s,v,b)=>({id:randomUUID(),no:'IC-DEMO-'+(s.invoiceContracts.length+1),customerId:b.customerId,
      contractIds:[b.contractId],title:s.customers.find(c=>c.id===b.customerId).company,total:b.amount,createdBy:v.id}),
    createIntake:(s,v,b)=>{
      const c=s.customers.find(c=>c.id===b.customerId);
      const owner=clients.find(x=>x.id===c.id)?.owner || 0;
      return {...b,id:randomUUID(),no:'IK-'+(100+s.intakes.length),customer:c.name,company:c.company,at:new Date().toISOString(),
        salesId:v.role==='sales'?v.id:sellers[reports?owner:0].id};
    },
    createOrder:(s,v,i)=>{
      const samples=Array.from({length:i.count},(_,index)=>({name:i.names[index]}));
      const seller=sellers.find(x=>x.id===i.salesId);
      const at=i.send || i.visitDate || new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
      return {id:randomUUID(),no:nextNumber(at,[...s.orders,...labState.ORDERS]),at,
        customerId:i.customerId,customerName:i.customer,companyName:i.company,salesId:i.salesId,companyId:s.customers.find(c=>c.id===i.customerId)?.companyId,
        data:{custname:i.customer,custorg:i.company,salesname:i.sales || seller?.name,stype:i.type,type:i.type,kit:i.kit,senddate:i.send,
          noseq:!i.seq,platform:i.seq?String(i.platform || '').trim().slice(0,40):'',readlen:i.seq?String(i.readlen || '').trim().slice(0,12):'',
          model:i.seq?String(i.model || '').trim().slice(0,80):'',parts:i.parts,collect:i.collect,
          species:i.species,site:i.site,visit:i.visit,visitDate:i.visitDate,ship:i.ship,intakeId:i.id},
        samples,sampleCount:i.count,signed:false,lifecycleLabel:'客户已确认',lifecycleGroup:'doing'};
    },
    displayOrderNo,signatureContext:(s,o)=>signatureContext(labState,s,o),
    canSign:(s,o,v,context)=>['待发起签认','待客户签认'].includes(projectStatus(s,o,context)),
    signDocument:(s,o,context)=>projectDocument(s,o,context,displayOrderNo(o)),
    issueLink:()=>({token:randomUUID()}),
    publicSignUrl:o=>'http://127.0.0.1:'+server.address().port+projectLink(o.sign)};
  const business=businessRoutes(businessHost);
  const previewFinance=reports && financeRoutes({...businessHost,readStore:()=>previewFinanceStore(readStore())});
  async function handle(req,res){
    const origin='http://127.0.0.1:'+server.address().port;
    if(req.headers.host!==new URL(origin).host || (req.headers.origin && req.headers.origin!==origin)) return json(res,403,{error:'仅限本机预览'});
    const url=new URL(req.url,origin),path=url.pathname;
    const ok=obj=>json(res,200,{ok:true,...obj});
    res.setHeader('Cache-Control','no-store');
    if(path==='/'){res.writeHead(302,{location:lab?'/console/#/lab-oa':'/console/#/staff-desk'});return res.end();}
    if(!archive && req.method==='GET' && /^\/(lab|gridsheet|register)\/api\/library-archive$/.test(path))return ok({enabled:false});
    if(archive && /^\/(lab|gridsheet|register)\/api\/library-archive(?:\.js)?$/.test(path)){
      if(!path.endsWith('.js'))return archive(req,res,staff);
      const script=readFileSync(new URL('../yunzhun-light-oa/library-archive.js',import.meta.url));
      res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});return res.end(script);
    }
    if(photos && path.startsWith('/lab/api/photo') && await photos.handle(req,res,path,labState,saveLab))return;
    if(host && await host(req,res,path,ok,json))return;
    if(original && path==='/lab/api/me')return ok(reviewers.profile(req,true));
    if(original && path==='/lab/api/review-session')return reviewers.handle(req,res,readBody,json);
    const desk=path==='/lab/api/review-desk';
    if(desk && (!reviewers.desk || req.method!=='POST' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')))
      return json(res,403,{ok:false,error:'未开放独立评审'});
    if(original && (path==='/lab/api/state' || desk)){
      if(req.method==='GET')return ok({state:labState,rev:labState.rev,editor:labState.editor,updatedAt:labState.updatedAt,me:{id:reviewers.current(req).id}});
      if(req.method==='POST'){
        const body=JSON.parse(await readBody(req,2000000));
        if(desk && body.action!=='grade_review')return json(res,403,{ok:false,error:'仅限确认评级'});
        const viewer=desk?reviewers.desk:reviewers.current(req);
        if(scenarios && body.action==='edit_samples'){
          const result=editSamples(labState,body,viewer,reports.snapshot());
          if(result.error)return json(res,409,{ok:false,error:result.error});
          saveLab(result.state);return ok({rev:labState.rev,state:labState});
        }
        if(body.baseState && body.baseState.rev!==labState.rev)return json(res,409,{ok:false,error:'version_conflict'});
        const review=body.action==='grade_review';
        if(review && !viewer.canReviewGrades)return json(res,403,{ok:false,error:'请进入评级审核'});
        if(review && body.rev!==labState.rev)return json(res,409,{ok:false,error:'记录已更新，请重新核对'});
        if(review && !mayReview(labState,labState.SAMPLES.find(s=>s.id===body.sampleId),viewer))return json(res,403,{ok:false,error:'当前账号不能审核这份样本'});
        const draft=review?reviewScenario(labState,body,viewer):previewDraft(labState,body,{viewer});
        if(draft){
          const next=recordOperationStarts(labState,draft,viewer);
          saveLab(next);
          if(next!==draft){syncOrderRecords(memory,next);checkpoint?.(memory);}
          return ok({rev:labState.rev,state:labState});
        }
      }
      return json(res,405,{ok:false,error:'本机预览不支持此操作或更改关联编号'});
    }
    if(path==='/mail-archive/api/library-archive'){
      if(!archive)return ok({enabled:false});
      if(url.searchParams.get('mail')!=='1')return json(res,403,{ok:false,error:'仅限邮件档案'});
      return archive(req,res,{...staff,canReadMail:true,canImportMail:!!archiveDir});
    }
    if(path==='/mail-archive/mail-archive.js'){
      res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});return res.end(loadSource('yunzhun-light-oa/mail-archive.js'));
    }
    if(path==='/staff/confirmation-forms.js' || path==='/customer/confirmation-forms.js'){
      res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});return res.end(loadSource('yunzhun-customer-view/confirmation-forms.js'));
    }
    if(path==='/staff/order-icons.svg' || path==='/mail-archive/order-icons.svg'){
      res.writeHead(200,{'content-type':'image/svg+xml'});return res.end(loadSource('yunzhun-light-oa/order-icons.svg'));
    }
    if(path==='/console/'){
      return page(res,consoleFile('index.html').replace('<html ','<html data-mail-archive '));
    }
    if(path==='/console/shell.js' || path==='/console/apps.js'){
      res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});
      const extra=acceptance && path==='/console/apps.js' ?
        `\nAPPS.push({id:'members',name:'成员与权限',desc:'操作人和复核人候选名单'});` : '';
      return res.end(consoleFile(path.split('/').pop())+extra);
    }
    if(acceptance && path.startsWith('/console/app/members/')){
      if(req.method==='GET' && path==='/console/app/members/choices')return ok({choices:await (await memberApi).readMemberOptions(memberHost)});
      if(path==='/console/app/members/options')return (await memberApi).memberOptionsRoute(memberHost,req,res,fixtureViewer);
      if(req.method==='GET' && path==='/console/app/members/')return page(res,loadSource('tests/preview-members.html'));
      if(req.method==='GET' && path==='/console/app/members/exceljs.min.js'){
        res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});
        return res.end(readFileSync(createRequire(import.meta.url).resolve('exceljs/dist/exceljs.min.js')));
      }
      if(req.method==='GET' && path==='/console/app/members/settings.js'){
        res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});
        return res.end(loadSource('yunzhun-staff-desk/member-options-settings.js'));
      }
      return json(res,404,{ok:false});
    }
    const tab=/^\/console\/app\/([a-z0-9-]+)\/$/.exec(path)?.[1];
    if(Object.hasOwn(previewPaths,tab)){res.writeHead(302,{location:previewPaths[tab]});return res.end();}
    if(path==='/lab/order-panel.js' || path==='/gridsheet/order-panel.js'){
      res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});return res.end(source('yunzhun-light-oa/order-panel.js'));
    }
    if(path==='/lab/api/order-record'){
      if(req.method==='GET')return ok({...labView(labState),canWrite:lab});
      if(req.method!=='POST' || !lab)return json(res,405,{ok:false,error:'当前样例只读'});
      const input=JSON.parse(await readBody(req));
      const result=changeRecord(labState,input,reviewers.current(req));
      if(!result.state)return json(res,result.status,result.body);
      const store=structuredClone(readStore());
      syncOrderRecords(store,result.state);
      writeStore(store);saveLab(result.state);
      return ok({...result.body,...labView(labState),canWrite:true,...(original?{state:labState}:{})});
    }
    if(path==='/lab/api/records' || path==='/gridsheet/api/records'){
      if(req.method!=='GET')return json(res,405,{ok:false,error:'当前记录仅供查看'});
      return ok({rows:rows()});
    }
    if(path==='/sales/sign.html')return json(res,410,{ok:false,error:'请联系销售重新发送客户签署链接'});
    if(path==='/customer/api/project-sign'){
      // Local walkthroughs only; connected hosts retain their own signing and evidence flow.
      const local=liveUI && !persistence && original && scenarios;
      const state=local?structuredClone(readStore()):readStore();
      return confirmationPreview(req,res,url,state,{page,json,readBody},local?{
        save:writeStore,ready(order){
          const context=signatureContext(labState,state,order);
          return signableSnapshot(state,order,context);
        }
      }:null);
    }
    if(path==='/customer/')res.setHeader('Referrer-Policy','no-referrer');
    if(Object.hasOwn(files,path)) return page(res,source(files[path]));
    if(path==='/register/')return page(res,ledger ?? readLedger());
    if(path==='/register/api/register-state')return register(req,res,{id:staff.id,canReadRegister:true,canWriteRegister:true});
    if(path==='/outsource/')return page(res,source('yunzhun-outsource/index.html'));
    if(path==='/outsource/api/library-archive' && req.method==='GET' && !url.search)
      return archive?archive(req,res,{...staff,canWriteArchive:false}):ok({enabled:false});
    if(path==='/outsource/api/fields')return ok({products,fields,groups:fields===historyFields?[{k:'records',n:'外送记录'}]:[]});
    if(path==='/outsource/api/records')return recordsHandler(req,res,{id:staff.id,canReadRecords:true,canWriteRecords:true});
    const [,area,...parts]=path.split('/'),rel='/'+parts.join('/');
    const data=req.method==='POST' && rel==='/api/lookup'?JSON.parse(await readBody(req)||'{}'):{};
    const reportOnly=rel==='/api/lookup'?data.code==='DEMO-REPORT':req.headers['x-view-token']==='demo-report';
    const seller=sellers[req.headers['x-demo-seller']==='2'?1:0];
    const demoSeller={...seller,customerIds:[...new Set([...seller.customerIds,...readStore().customers
      .filter(c=>c.createdById===seller.id && !c.deletedAt && !c.disabled).map(c=>c.id)])]};
    const lookup=rel==='/api/lookup';
    const token=req.headers['x-view-token'];
    let visitor=reportOnly?reportViewer:customer;
    if(reports && area==='customer' && !reportOnly){
      const id=lookup?memory.customers.find(c=>c.code && c.code===data.code)?.id:visitors.get(token);
      visitor=id?{...customer,customerId:id,id:'visitor-'+id}:null;
    }
    const viewer={staff,sales:demoSeller,customer:visitor}[area];
    if(reports && area==='customer' && await reports.handle(req,res,area,rel,viewer,data,labState,updateLab,photos))return;
    if(area==='customer' && !viewer)return json(res,lookup?400:401,{ok:false,error:lookup?'invalid_code':'no_session'});
    if(!viewer || !rel.startsWith('/api/'))return json(res,404,{ok:false,error:'未找到该页面'});
    if(reports && area==='sales' && await reports.handle(req,res,area,rel,viewer,data,labState,updateLab,photos))return;
    if(await handleDirectory(req,res,rel,viewer,{readStore,writeStore,readBody,json}))return;
    if(previewFinance && req.method==='GET' && ['/api/settlement','/api/settlement/export.xlsx'].includes(rel))
      return previewFinance(req,res,rel,viewer);
    if(await business(req,res,rel,viewer))return;
    const store=readStore();
    const isCustomer=viewer.role==='customer';
    if(viewer===reportViewer && !/^\/api\/(?:lookup|session|exit|orders(?:\/unsigned)?|qc-report\/unsigned)$/.test(rel))
      return json(res,403,{ok:false,error:'此链接仅限查看指定单据'});
    if(isCustomer && !/^\/api\/(?:lookup|session|exit|profile|orders(?:\/[^/]+)?|intake(?:\/(?:confirm|discard))?|qc-report\/[^/]+)$/.test(rel))
      return json(res,403,{ok:false,error:'该功能仅限员工'});
    // Keep financial fixtures and their receipts keyed by their historical IDs.
    const scopedOrders=(reports && area==='sales' ? reports.list(viewer,store.orders) : store.orders.filter(o=>ownsOrder(viewer,o)))
      .map(o=>{
        if(reportExamples && area==='sales' && req.headers['x-report-view']==='display')o=displayOrder(o,labState);
        o=orderSummary(o,labState,store,viewer,viewer===staff);
        const no=displayOrderNo(o);
        if(o.no===no)return o;
        return {...o,legacyNo:o.no,no,...(o.planDelivery?{planDelivery:{...o.planDelivery,orderNo:no}}:{})};
      });
    const orders=isCustomer?scopedOrders.map(o=>customerOrder(viewer,o)):scopedOrders.map(o=>o.archive?.at ?
      {...o,lifecycle:'done',lifecycleLabel:'已归档',lifecycleGroup:'done'} : o);
    if(reports && viewer===staff)orders.unshift(...staffRows(labState,reports.snapshot(),store));
    if(reports && isCustomer && viewer.scope==='customer')orders.unshift(...portalRows(reports.snapshot(),viewer.customerId,store.orders));
    const active=store.intakes.filter(i=>!i.discardedAt && !i.orderId && (viewer===staff ||
      (isCustomer?viewer.scope==='customer' && i.customerId===viewer.customerId:i.salesId===viewer.id)));
    const intakes=isCustomer?active.map(i=>customerIntake(viewer,i)):active;
    const balance=()=>isCustomer && viewer.scope==='customer'?customerBalance(book(store,projectRows(store)),viewer):{};
    const isMain=o=>!(o.analysisParentId || (o.serviceKind==='analysis' && o.parentOrderId));
    if(rel==='/api/stats'){
      const main=orders.filter(isMain);
      return ok({orders:main.length,customers:store.customers.length,alerts:0,intakes:intakes.length,
        samples:main.reduce((n,o)=>n+(o.samples?.length || 0),0),running:main.filter(o=>o.lifecycleGroup!=='done').length,
        done:main.filter(o=>o.lifecycleGroup==='done').length});
    }
    if(rel==='/api/alerts')return ok({alerts:[]});
    if(rel==='/api/ct/list'){
      const counts=new Map();
      for(const order of scopedOrders.filter(isMain))counts.set(order.customerId,(counts.get(order.customerId) || 0)+1);
      const groups=new Map((store.groups || []).map(g=>[g.id,g]));
      const customers=store.customers.filter(c=>area!=='sales' || viewer.customerIds.includes(c.id)).map(c=>{
        const groupId=c.groupId || (c.groupName?'demo-group-'+c.id:'');
        if(groupId && !groups.has(groupId))groups.set(groupId,{id:groupId,name:c.groupName,company:c.company});
        return {...directoryCustomer(c),groupId,orderCount:counts.get(c.id) || 0};
      });
      if(area==='sales')return ok({customers,demoIdentity:true,salesOptions:sellers.map(s=>s.name),portalUrl:origin+'/customer/',
        ...(reports?{reportPreview:true,demoSellerIds:sellers.map(s=>s.id),suggestedSeller:labState.ORD[labState.OID]?.order?.salesname}:{})});
      return ok({customers,contracts:store.contracts,groups:[...groups.values()],invoiceContracts:store.invoiceContracts,
        invoices:[],orders:[],payments:[],demoIdentity:true,
        salesOptions:sellers.map(s=>s.name),portalUrl:origin+'/customer/'});
    }
    if(rel==='/api/intakes')return ok({intakes});
    if(rel==='/api/orders')return ok({orders,intakes,...(reports && area==='sales'?{reportPreview:true}:{}),...balance()});
    const account=isCustomer && store.customers.find(c=>c.id===viewer.customerId);
    if(isCustomer && (lookup || rel==='/api/session')){
      if(!reports && lookup && !['DEMO01','DEMO-REPORT'].includes(data.code))return json(res,400,{ok:false,error:'invalid_code'});
      const {id,name,company}=account || {};
      const session=reportOnly?'demo-report':reports?(lookup?randomUUID():token):'demo-only';
      if(reports && lookup && account)visitors.set(session,id);
      const invitation=lookup && viewer.scope==='customer'?openInvite(store,id,data.inviteId):null;
      return ok({token:session,customer:reportOnly?{}:{id,name,company},scope:viewer.scope,intakes,orders,invitation,...balance()});
    }
    if(rel==='/api/profile' && account)return ok({profile:{org:account.company,name:account.name}});
    if(rel==='/api/qc-report/unsigned' && isCustomer)return ok({report:{no:'PO-20261201-02',samples:[]}});
    if(rel==='/api/exit'){visitors.delete(token);return ok({});}
    const ref=/^\/api\/orders\/([^/]+)(?:\/(.+))?$/.exec(rel);
    const order=ref && orders.find(o=>o.id===ref[1]);
    if(order && !ref[2] && req.method==='GET')return ok({order});
    return json(res,404,{ok:false,error:'本机预览未连接该线上服务'});
  }
  const server=createServer((req,res)=>{
    const run=()=>handle(req,res).catch(e=>{if(!res.headersSent)json(res,409,{ok:false,error:e.message});else res.end();});
    const path=req.url.split('?')[0];
    if(req.method==='GET' || (req.method==='POST' && (path==='/staff/api/settlement/invoice-read' || path==='/staff/api/settlement/invoice-import' ||
      (photos && path==='/lab/api/photo-preview'))))return run();
    if(persistence)return persistence.serial(run);
    serial(run);
  });
  if(mailDir){
    server.once('listening',()=>{inbox=mailInbox({dir:mailDir,serial,ingest:archive.ingest});});
    server.once('close',()=>inbox?.stop());
  }
  return server;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const accounts=process.argv.includes('--staff');
  const lab=process.argv.includes('--lab') || process.argv.includes('--fixture-lab');
  const original=process.argv.includes('--original') || process.argv.includes('--lab');
  const liveUI=process.argv.includes('--live-ui');
  const app=demo({monthly:!accounts,accounts,lab,original,liveUI,acceptance:process.argv.includes('--acceptance')});app.listen(Number(process.env.PORT || 8741),'127.0.0.1',()=>console.log('云准本机预览 http://127.0.0.1:'+app.address().port+(accounts?'/staff/#summary':'/console/#/lab-oa')));
}
