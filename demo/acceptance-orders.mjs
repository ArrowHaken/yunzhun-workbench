// Fresh, isolated previews only. All contacts, readings and pictures come from the fictional catalogue.
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {confirmOnce,intakeOnce,saveInvite,saveReceipt} from '../yunzhun-staff-desk/operations.mjs';
import {recordOperationStarts} from '../yunzhun-light-oa/order-record.mjs';
import {syncOrderRecords} from '../yunzhun-staff-desk/handoff.mjs';
import gradeInputs from '../yunzhun-light-oa/grade-inputs.cjs';
import {labRules} from './lab-rules.mjs';
import {labStaff} from './roles.mjs';
import {exampleInputs} from './report-examples.mjs';
import {reportDesk} from './reports.mjs';
import {syncLabOrders} from './order-sync.mjs';
import {planRuns} from './run-plan.mjs';

// Date / sequence, customer, batch, price, per-row state, note, optional later milestone.
const cases=[
  ['29-01','chen','NC-29',3100,['new','new','new'],'前台签收后联系余敏，回执只需一份'],
  ['28-02','yang','YC-28',3500,['blank','partial'],'两份一起出报告，抄送于航'],
  ['28-03','lin','HT-28',3200,['pending','pending','auto','partial'],'本月第三批，四份合并出报告'],
  ['27-01','wang','LJ-27',2900,['pending','pending'],'报告发刘畅，项目编号 LJ-2612'],
  ['27-02','xu','NL-27',3400,['draft'],'与上次送样分开结算'],
  ['26-01','zhou','DX-26',3600,['approved','approved'],'请注明东区课题组及批次号'],
  ['25-01','lin2','NL-25',2800,['approved','approved'],'第一份分两次，第二份一次','planned'],
  ['24-01','wu','YX-24',3200,['approved','approved','approved'],'按最终合格份数签认，合并开票','sign']
];

export function acceptanceOrders(store,lab,customers,sellers){
  const photos={},orders=[],planned=[];
  const asset=name=>readFileSync(new URL(`./report-assets/${name}.webp`,import.meta.url),'base64');
  // Explicitly labelled test marks, never a customer signature or an official stamp.
  store.seals={companySeal:'data:image/webp;base64,'+asset('sample-seal')};
  store.sellerSignatures=sellers.map(({id},i)=>({sellerId:id,revision:1,phone:'020-0000000'+(i+1),
    signature:'data:image/webp;base64,'+asset('sample-seller-'+(i?'b':'a'))}));
  const photo=(index,kind)=>{
    const file='local-'+randomUUID()+'.webp';
    photos[file]=asset(`${index+1}-${kind}`);
    return file;
  };
  function addPictures(data,index){
    data.microimg__t=photo(index,'micro');
    data.countimg__t=photo(index,'count');
    data.countRead={status:'ready',values:{fconc:data.fconc,fviab:data.fviab}};
  }
  const kit=lab.ORD['lab-PO-1221-01'].order.kittype;
  const info={type:'细胞悬液',species:'人',site:'培养细胞',ship:'冰袋/碎冰',kit,lab:'滨江实验室',
    seq:true,platform:'Illumina X plus',readlen:'150',parts:[{name:'主库',amount:'50',unit:'G'}]};
  for(const [key,client,batch,price,states,remark,milestone] of cases){
    const c=customers.find(x=>x.key===client),seller=sellers[c.owner];
    const at='2026-12-'+key.slice(0,2),suffix='202612'+key,id='batch-'+suffix;
    const names=states.map((_,i)=>batch+'-'+String.fromCharCode(65+i));
    const intake=intakeOnce(store,seller,{...info,requestId:'request-'+suffix,customerId:c.id,send:at,agent:c.agent,
      phone:'138****'+String(3701+orders.length*213),unitPrice:String(price),names,count:names.length,remark},
      body=>({...body,id:'intake-'+suffix,no:'IK-'+suffix,customer:c.name,company:c.company,at}));
    const order=confirmOnce(store,{role:'customer',scope:'customer',id:'visitor-'+c.id,customerId:c.id},{id:intake.id},()=>({
      id,no:'PO-'+suffix,at,customerId:c.id,customerName:c.name,companyName:c.company,salesId:seller.id,
      serviceType:'测序服务',samples:names.map(name=>({name})),sampleCount:names.length,signed:false,
      data:{...info,intakeId:intake.id,custname:c.name,custorg:c.company,salesname:seller.name,stype:info.type,senddate:at,remark},
      lifecycle:'running',lifecycleGroup:'lab',lifecycleLabel:states[0]==='new'?'待收样':'进行中'
    }));
    intake.confirmedAt=at+'T00:28:00Z';order.createdAt=intake.confirmedAt;
    orders.push({order,states,seller,milestone});
  }

  // Pending invitations never enter the order list or the review queue.
  for(const key of ['luo','fang']){
    const c=customers.find(x=>x.key===key),seller=sellers[c.owner];
    const invite=saveInvite(store,seller,{requestId:'invite-dec-'+key,customerId:c.id,serviceName:kit,unitPrice:'3200'});
    invite.at='2026-12-29T01:08:00Z';
    if(key==='fang')intakeOnce(store,{role:'customer',scope:'customer',id:'visitor-'+c.id,customerId:c.id},
      {...info,requestId:'registration-dec-'+key,inviteId:invite.id,send:'2026-12-30',agent:c.agent,names:['JC-30-A','JC-30-B'],count:2},
      body=>({...body,id:'intake-20261229-02',no:'IK-20261229-02',customer:c.name,company:c.company,at:'2026-12-29'}));
  }

  let next=syncLabOrders(lab,store);
  const rules=labRules().grade;
  // In the older fixtures the report view alone supplied readings and photos.
  // Populate the underlying records too, for this new in-memory session only.
  for(const sm of next.SAMPLES){
    const review=sm.st.dissoc?.review,d=next.D[sm.id].dissoc;
    if(review?.state!=='passed' || d?.fconc)continue;
    const index=Number(sm.id.slice(-2))%3;
    Object.assign(d,exampleInputs(index));
    const result=rules.calc(gradeInputs(d),next.ORD[sm.oid].order);
    if(!result.g)throw Error('历史样例缺少初评：'+sm.name);
    d.grade=review.grade=result.g;
    review.auto=!rules.needsReview(result);
    if(review.auto)review.by=sm.st.dissoc.by;
    addPictures(d,index);
  }
  for(const {order,states,seller,milestone} of orders){
    const row=next.ORDERS.find(o=>o.sourceOrderId===order.id);
    const samples=next.SAMPLES.filter(s=>s.oid===row.id);
    if(states[0]==='new')continue;
    const {at}=order,op=labStaff[seller===sellers[0]?0:1],chk=labStaff.find(name=>name!==op);
    const batch=next.ORD[row.id];
    batch.recv={op,chk,arrive:at,arrtime:'09:16',ship:info.ship,ok:'合格'};
    batch.dissoc={op,chk,opdate:at};
    for(const [i,sm] of samples.entries()){
      const status=states[i],data=next.D[sm.id];
      sm.st.recv={state:'已提交',by:op,at:at+' 09:22'};
      if(!i)data.recv.recvimg__t=photo(seller===sellers[0]?0:1,'receipt');
      if(status==='blank')continue;
      const index=status==='auto'?0:status==='approved'?i%3:1+i%2;
      const d=data.dissoc={...exampleInputs(index),dnote:order.data.remark};
      if(status==='partial')delete d.fdebris;
      if(status==='partial' || status==='draft')continue;
      const result=rules.calc(gradeInputs(d),batch.order),grade=result.g,auto=!rules.needsReview(result);
      const pending=status==='pending',time=at+' 11:2'+i;
      if(!grade || (pending && auto) || (status==='auto' && !auto))throw Error('初评状态不匹配：'+sm.name);
      sm.st.dissoc={state:pending?'待审核':'已提交',by:op,at:time,review:pending?
        {state:'pending',by:op,at:time,grade}:{state:'passed',by:auto?op:chk,at:auto?time:at+' 11:4'+i,grade,auto}};
      if(!pending)d.grade=grade;
      addPictures(d,index);
    }
    if(milestone)planned.push({row,seller,milestone,at,samples});
  }
  next=recordOperationStarts(lab,next,{ok:true,id:'lab-demo',name:labStaff[0]},new Date('2026-12-29T03:00:00Z'));
  syncOrderRecords(store,next);
  for(const {row,seller,milestone,at,samples} of planned){
    const items=samples.map((s,i)=>({name:s.name,execCount:milestone==='planned' && !i?2:1}));
    next=planRuns(next,row,items,null,seller).next;
    const plan=next.LOADPLAN.find(p=>p.orderId===row.id);
    plan.at=plan.notice.at=at+'T05:35:00Z';
    if(milestone!=='sign')continue;
    const by=labStaff[0];
    next.ORD[row.id].load={lop:by,lochk:labStaff[1],ldate:at,lopdate:at};
    for(const [i,sm] of next.SAMPLES.filter(s=>s.oid===row.id).entries()){
      sm.st.load={state:'已提交',by,at:at+' 16:20'};
      next.D[sm.id].load={qc2:i===2?'不合格':'合格',gem__t:photo(i,'oil')};
    }
  }
  const desk=reportDesk({sellers,customers});
  desk.sync(next);
  const reports=planned.map(({row,seller,at})=>{
    const report=desk.snapshot().find(o=>o.id===row.id);
    saveReceipt(report,seller,at+'T04:30:00Z');
    return report;
  });
  return {lab:next,photos,reports};
}
