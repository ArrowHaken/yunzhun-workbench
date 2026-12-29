// One opt-in import for the local preview. Nothing here runs on normal startup.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {demoCustomers,sellers,labStaff,partners} from './roles.mjs';
import {syncLabOrders} from './order-sync.mjs';
import {syncOrderRecords} from '../yunzhun-staff-desk/handoff.mjs';
import {firstSubmittedReceipt} from '../yunzhun-light-oa/order-record.mjs';
import {intakeOnce,saveInvite} from '../yunzhun-staff-desk/operations.mjs';
import {addHistoryFinance} from './history-finance.mjs';
import {addHistoryBooks} from './history-books.mjs';

export const previewTeam=sellers.map((s,i)=>({...s,id:i?'sales-demo-b':'sales-demo'}));
const roster=[
  ['南川大学医学院','心血管研究组','邵唯','任嘉'],['南川大学医学院','心血管研究组','陆思源','温逸'],
  ['海棠医学中心','转化医学课题组','江澄','冯清'],['岭江大学生命学院','细胞成像组','夏明珠','秦舟'],
  ['青岑大学附属医院','临床研究中心','胡霖','白韵'],['青岑大学附属医院','临床研究中心','蔡知秋','杜彦'],
  ['青岑大学附属医院','心内科课题组','邵逸帆','何欣'],['北沅大学医学院','基础研究组','何卓','蒋萍'],
  ['北沅大学医学院','病理研究室','万雪','王舟'],['北沅大学医学院','病理研究室','钱舒','郑禾'],
  ['松浦生命科学研究院','计算生物学组','蒋云清','徐舒然'],['松浦生命科学研究院','公共平台','陆嘉禾','康瑜'],
  ['松浦生命科学研究院','公共平台','岳源','李潇'],['临泽医科大学','联合课题组','许昕','林柯'],
  ['临泽医科大学','运动医学组','沈嘉怡','邱岚'],['临泽医科大学','联合课题组','叶景春','吴雨'],
  ['夏闻达','','夏闻达','夏闻达'],['周妍宁','','周妍宁','周妍宁']
];
const plus=(at,days)=>new Date(Date.parse(at)+days*86400000).toISOString().slice(0,10);
const two=n=>String(n).padStart(2,'0');
const profile=i=>({id:'HC'+two(i+1),owner:(i+Math.floor(i/4))%2});
export function previewClients(store){
  const clients=demoCustomers(true);
  if(store?.previewHistory?.version!==1)return clients;
  for(const i of roster.keys()){
    const p=profile(i),customer=store.customers.find(c=>c.id===p.id);
    if(customer && store.previewHistory.customerIds.includes(p.id))clients.push({...customer,...p,key:'history-'+p.id});
  }
  return clients;
}

function directory(store){
  const clients=[];
  for(const [i,[company,groupName,name,agent]] of roster.entries()){
    const {id,owner}=profile(i);
    let co=store.companies.find(c=>c.name===company);
    if(!co){
      co={id:'HO'+two(i+1),name:company,kind:groupName?'company':'personal'};
      store.companies.push(co);
    }else assert.ok(['C01','C02','C03'].includes(co.id) || clients.some(c=>c.companyId===co.id),'已有同名单位：'+company);
    let group=groupName && store.groups.find(g=>g.companyId===co.id && g.name===groupName);
    if(groupName && !group){
      group={id:'HG'+two(i+1),name:groupName,companyId:co.id,company,lead:name};
      store.groups.push(group);
    }
    const c={id,name,company,companyId:co.id,groupId:group?.id || '',groupName,groupLead:group?.lead || '',
      code:'YZ'+randomUUID().replaceAll('-','').slice(0,12).toUpperCase()};
    store.customers.push(c);clients.push({...c,agent,owner});
  }
  for(const key of ['customers','companies','groups'])assert.equal(new Set(store[key].map(r=>r.id)).size,store[key].length,'档案编号重复');
  store.directoryRevision=(store.directoryRevision || 0)+1;
  return clients;
}

function dates(){
  const days=[];
  for(const [i,n] of [5,6,6,4,4,7,6,7,5,7,7,6,6].entries()){
    const start=new Date(Date.UTC(2025,9+i,1)).toISOString().slice(0,10);
    for(let j=0;j<n;j++)days.push(plus(start,Math.floor(23*j/n)+(i+j*2)%3));
  }
  return days.concat(['2026-11-27','2026-11-28','2026-11-30',...['01','04','07','10','14','17'].map(d=>'2026-12-'+d)]);
}

function projects(store,lab,clients){
  const occupied=new Set([...lab.ORDERS,...store.orders].map(o=>o.no));
  const visits=new Map(),list=dates();
  return list.map((at,i)=>{
    const c=clients[(i*7+Math.floor(i/18)*5)%clients.length],seller=previewTeam[c.owner];
    const visit=(visits.get(c.id) || 0)+1;visits.set(c.id,visit);
    const date=at.replaceAll('-','');let seq=1,no;
    do no='PO-'+date+'-'+two(seq++);while(occupied.has(no));
    occupied.add(no);
    const id='HY'+String(i+1).padStart(3,'0'),key=two(visit),intakeId='IK-'+id;
    const pure=i%6===3,extra=!pure && i%7===2,serviceType=pure?'纯生信':extra?'追加测序':'普通测序';
    const signedAt=plus(at,at.startsWith('2026-11')?5:3+i%3),actualStartedAt=plus(at,i%2);
    const quantity=[2,1,3,2,4,1,2,3,1,2,2][i%11],unitPrice=(pure?1400:extra?950:3100)+[0,300,500,100,200][i%5];
    const kit=pure?serviceType:['10X 3端 v4（GEMX）','10X 5端 v3（GEMX）','10X 3端 v3.1'][i%3];
    const names=Array.from({length:quantity},(_,j)=>[c.id.slice(1),key,String.fromCharCode(65+j)].join('-'));
    const info=pure?{}:{type:'细胞悬液',species:'人',site:'培养细胞',lab:i%3?'滨江实验室':'科创园实验室',
      platform:'Illumina X plus',readlen:'150',ship:'冰袋/碎冰',parts:[{name:'主库',amount:String([50,80,100][i%3]),unit:'G'}]};
    const intake={...info,id:intakeId,no:'IK-'+date+'-'+two(seq-1),at,send:at,customerId:c.id,customer:c.name,company:c.company,
      salesId:seller.id,sales:seller.name,agent:c.agent,kit,seq:!pure,names,count:quantity,orderId:id,status:'converted',
      authorRole:'customer',authorId:'visitor-'+c.id,confirmedAt:at+'T01:00:00Z'};
    store.intakes.push(intake);
    const steps=pure?[['analysis','数据分析',3]]:[['recv','收样',0],['dissoc','解离',1],['load','上机',2],['lib','建库',3],['seq','测序',5]];
    if(extra)steps.push(['add','加测',6]);
    const progress=steps.map(([k,name,d],j)=>({step:j+1,k,name,status:'passed',updatedAt:plus(actualStartedAt,d)}));
    const o={id,no,at,actualStartedAt,createdAt:at+'T01:30:00Z',customerId:c.id,customerName:c.name,companyId:c.companyId,
      companyName:c.company,salesId:seller.id,serviceType,samples:names.map(name=>({name,execCount:1})),sampleCount:quantity,
      data:{...info,intakeId,kit,serviceType,stype:info.type || '数据分析',custname:c.name,custorg:c.company,salesname:seller.name,
        senddate:at,agent:c.agent,expPrice:pure?0:unitPrice,anaPrice:pure?unitPrice:0,remark:(c.groupName || c.name)+' · 第'+visit+'批'},
      progress,signed:true,lifecycle:'done',stage:'completed',lifecycleLabel:'已交付',lifecycleGroup:'done',
      sign:{signedAt,signer:c.name,snapshot:{orderId:id,orderNo:no,signNo:'QR-'+no.slice(3),customerId:c.id,total:quantity*unitPrice,
        quantity,unitPrice,serviceType,signedAt,signer:c.name}}};
    store.orders.push(o);return o;
  });
}

function openInvites(store,clients){
  for(const [index,seller] of previewTeam.entries()){
    const mine=clients.filter(c=>c.owner===index),viewer={...seller,role:'sales',customerIds:mine.map(c=>c.id)};
    for(const [j,c] of mine.slice(0,2).entries()){
      const at='2026-12-'+(22+j),kit='10X 3端 v4（GEMX）';
      const invite=saveInvite(store,viewer,{customerId:c.id,requestId:'invite-'+c.id,serviceName:kit,unitPrice:'3200'});
      invite.at=at+'T01:00:00Z';
      if(!j)continue;
      intakeOnce(store,{role:'customer',scope:'customer',id:'visitor-'+c.id,customerId:c.id},
        {inviteId:invite.id,requestId:'intake-'+c.id,at,send:'2026-12-24',agent:c.agent,kit,type:'细胞悬液',seq:true,
          platform:'Illumina X plus',readlen:'150',species:'人',names:['J-01','J-02'],count:2},
        body=>({...body,id:'IK-open-'+c.id,no:'IK-20261223-'+(10+index),customer:c.name,company:c.company}));
    }
  }
}

function addLab(lab,store,orders){
  const state=syncLabOrders(lab,{orders,intakes:store.intakes});
  const records=store.previewRecords ??= {revision:0,data:{demo:[]}};
  const out=[];
  const links=new Map(state.ORDERS.map(r=>[r.sourceOrderId,r]));
  for(const [i,o] of orders.entries()){
    const row=links.get(o.id);
    if(o.serviceType==='纯生信'){assert.ok(!row);continue;}
    assert.equal(row.no,o.no);
    const op=labStaff[i%2],chk=labStaff[1-i%2],day=n=>plus(o.actualStartedAt,n),extra=o.serviceType==='追加测序';
    const submission=n=>({state:'已提交',by:op,at:day(n)+' 10:00'}),seqco=partners[i%partners.length];
    const batch=state.ORD[row.id];
    Object.assign(batch,{recv:{op,chk,arrive:day(0),arrtime:'09:30',ship:o.data.ship,ok:'合格'},
      dissoc:{op,chk,opdate:day(1)},load:{lop:op,lochk:chk,lopdate:day(2),ldate:day(2)}});
    const refs=[];
    for(const [j,s] of state.SAMPLES.filter(s=>s.oid===row.id).entries()){
      const lib=state.LIBRARIES.find(l=>l.sid===s.id);refs.push(lib.no);
      // Synthetic display values from the existing report fixtures, no reused photos.
      const [grade,fconc,fviab,fclump,fdebris]=[['A','652000','94','3','5'],['B','436000','86','8','11'],
        ['A','614000','93','6','4'],['C','284000','72','14','19'],['B','482000','89','12','9']][(i+j)%5];
      Object.assign(state.D[s.id],{dissoc:{fvol:'0.5',fconc,fviab,fclump,fdebris,grade},load:{onmachine:'是',emul:'1'}});
      s.st={recv:submission(0),dissoc:{...submission(1),review:{state:'passed',grade,by:chk,at:day(1)+' 11:00'}},load:submission(2)};
      lib.st={amplification:submission(2),library_prep:submission(3),seq:submission(5),...(extra?{add:submission(6)}:{})};
      const amount=batch.order.parts[0].amount;
      state.LD[lib.id]={lib:{ampdate:day(2),ampop:op,ampChk:chk,libdate:day(3),libop:op,libChk:chk},
        seq:{seqdate:day(3),seqop:op,seqChk:chk,offdate:day(5),plat:o.data.platform,readlen:o.data.readlen,seqco,
          seqlot:'SQ-'+o.no.slice(3),orderG:amount,outG:amount},...(extra?{add:{addG:'10',addOffdate:day(6),addOutG:'10'}}:{})};
    }
    out.push({id:'OS-'+o.id,no:o.no,partner:seqco,sent:day(3),received:day(5),refs:refs.join('、'),status:'已回传',note:extra?'含追加批次':''});
    const stamp={userId:'lab-demo',by:op,at:day(0)+'T02:00:00Z'};
    const startEvidence={...stamp,source:'receipt',...firstSubmittedReceipt(state,row.id,new Date('2026-12-24T02:00:00Z'))};
    assert.equal(startEvidence.day,o.actualStartedAt);
    row.actualStartedAt=startEvidence.day;row.startEvidence=startEvidence;
    row.recordHistory=[{...stamp,revision:state.rev,action:'start',startEvidence,actualStartedAt:startEvidence.day,previousDay:''}];
    if(o.at<'2026-12-07'){
      row.arch={...stamp,at:day(8)+'T03:00:00Z',reason:'客户已验收',delivered:'数据已交付',stageAtArch:'已完成',followedUpAt:day(9)+'T02:00:00Z'};
      row.recordHistory.push({...stamp,at:row.arch.at,revision:state.rev,action:'archive',archive:row.arch,previous:null,actualStartedAt:startEvidence.day});
    }
  }
  syncOrderRecords({orders},state);
  for(const o of orders)if(o.archive)o.archive.followedUpAt=links.get(o.id).arch.followedUpAt;
  records.data.demo.push(...out.reverse());records.revision++;
  return state;
}

export const historyFields=[['no','订单号',165],['partner','外送方',110],['sent','送出日期',120],['received','回传日期',120],
  ['status','状态',90],['refs','文库编号',340],['note','备注',230]].map(([k,n,w])=>({k,n,w,g:'records'}));

export function withHistory(store,lab,books){
  if(store.previewHistory)throw Error('本机历史已导入，不重复添加');
  const copy=structuredClone(store),sheets=structuredClone(books),clients=directory(copy);
  const orders=projects(copy,lab,clients);
  openInvites(copy,clients);
  for(const field of ['orders','intakes','invites']){
    assert.equal(new Set(copy[field].map(r=>r.id)).size,copy[field].length,'编号冲突：'+field);
  }
  const state=addLab(lab,copy,orders);
  const receipts=addHistoryFinance(copy,orders);
  const counts=addHistoryBooks(sheets,state,orders,receipts);
  assert.equal(counts.libraries,state.LIBRARIES.length-lab.LIBRARIES.length);
  assert.equal(counts.projects,orders.length);assert.equal(counts.payments,orders.length);
  copy.previewHistory={version:1,customerIds:clients.map(c=>c.id),orderIds:orders.map(o=>o.id)};
  return {store:copy,lab:state,books:sheets,orders,receipts,counts};
}
