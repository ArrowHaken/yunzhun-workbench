// Synthetic UI records for isolated demos. Never replay these over a saved run.
import {demoCustomers,labStaff,partners,sellers} from './roles.mjs';
import gradeInputs from '../yunzhun-light-oa/grade-inputs.cjs';
import {mayReview} from '../yunzhun-light-oa/review-policy.mjs';
import {labRules} from './lab-rules.mjs';

const clients=Object.fromEntries(demoCustomers().map(c=>[c.key,c]));
const fresh=['新鲜组织','冰袋/碎冰'], frozen=['冻存组织','干冰'], blood=['血液','冰袋/碎冰'];
const cells=['冻存细胞','干冰'], suspension=['细胞悬液','冰袋/碎冰'];
const kits={HX:'10X 3端 v4（GEMX）',CFX:'10X 5端 v3（GEMX）',H:'10X 3端 v3.1',CF:'10X 5端 v2'};
const scenarios = [
  // Order, stable sample keys, stage, date, customer, intake, species, source, label, product, quantity, handoff.
  ['PO-1209-01',[1],'recv','12-09','chen',blood,'人','外周血','WB-09','CFX',50,'签收后通知余敏'],
  ['PO-1115-02',[2],'done','10-08','lin',frozen,'人','肾组织','KD-08','H',80,'数据按项目归档'],
  ['PO-1228-01',[3,4],'lib','12-16','zhou',fresh,'小鼠','肝组织','LV-16','HX',100,'两组分开出具报告'],
  ['PO-1215-04',[5,6],'archived','12-15','lin2',suspension,'人','培养细胞','CL-15','CF',50,'已按批次交付'],
  ['PO-1216-02',[7,8],'seq','12-16','wang',cells,'人','细胞库','CB-16','CFX',80,'本批两份分开交接'],
  ['PO-1220-01',[9,10],'dissoc','12-20','chen',fresh,'人','肺组织','LU-20','HX',100,'同一课题第二批',{sort:'流式分选'}],
  ['PO-1213-01',[11],'done','12-13','wu',frozen,'大鼠','心脏','HT-13','HX',80,'交付给项目负责人'],
  ['PO-1214-02',[12,13],'add','12-14','ye',blood,'人','外周血','WB-14','CFX',50,'追加部分单独列单'],
  ['PO-1217-01',[14],'add','12-17','fang',suspension,'人','培养细胞','CL-17','CF',30,'沿用原订单编号'],
  ['PO-1218-01',[15],'seq','12-18','wu',fresh,'小鼠','肝组织','LV-18','H',80,'月底统一结算'],
  ['PO-1219-01',[16],'lib','12-19','yang',cells,'人','细胞库','CB-19','CF',50,'请注明批次号'],
  ['PO-1219-02',[17,18],'load','12-19','luo',blood,'人','外周血','WB-19','CFX',50,'两份报告一并发送',{sort:'磁珠分选'}],
  ['PO-1220-02',[19],'load','12-20','xu',fresh,'小鼠','脾组织','SP-20','HX',80,'先发报告给章禾'],
  ['PO-1221-01',[20],'review','12-21','fang',suspension,'人','培养细胞','CL-21','CF',30,'复核后发给'+clients.fang.name],
  ['PO-1221-02',[21],'dissoc','12-21','xu',frozen,'小鼠','脾组织','SP-21','H',80,'与上一批合并开票'],
  ['PO-1222-01',[22,23],'recv','12-22','yang',frozen,'人','肾组织','KD-22','HX',100,'两管分别登记，合并出报告'],
  ['PO-1222-02',[24],'recv','12-22','lu',fresh,'人','肺组织','LU-22','HX',100,'签收后联系程雨欣'],
  ['PO-1223-01',[25,29,30,31],'recv','12-23','lin',cells,'人','细胞库',['CB-23','CB-24','CB-25','CB-26'],'CF',50,'请核对交接单号'],
  ['PO-1223-02',[26,32,33],'recv','12-23','zhou',suspension,'小鼠','培养细胞',['CL-23','CL-24','CL-25'],'HX',80,'到楼下联系黄茜',{addr:'岭江大学东区科研楼一楼前台'}],
  ['PO-1223-03',[27,34,35,36,37,38],'recv','12-23','wu',['其他','常温'],'人','切片',['SL-23','SL-24','SL-25','SL-26','SL-27','SL-28'],'H',30,'随货附编号清单'],
  ['PO-1223-04',[28,39,40],'recv','12-23','wang',['冻存细胞','液氮'],'人','细胞库',['CB-23B','CB-24B','CB-25B'],'CFX',80,'交接后归还运输箱'],
  ['PO-1222-03',[41,42,43,44],'load','12-22','lin',frozen,'人','肾组织',['HT-061-A','HT-061-B','HT-062-A','HT-062-B'],'H',80,'两组编号合在同一份报告，程星收件'],
  ['PO-1222-04',[45,46,47],'load','12-22','lin2',suspension,'人','培养细胞',['NL-07-1','NL-07-2','NL-07-3'],'CF',50,'本月第二批，报告发给'+clients.lin2.name]
];
export const customerKeys = new Map(scenarios.map(([no,,,,key])=>[no,key]));
const steps = ['recv', 'dissoc', 'load', 'lib', 'seq', 'add'];
// Internal keys are also used by existing attachments, drafts and report links.
const keyOf = n => 'TEST-' + String(n).padStart(2, '0');
function refOf(n,prefix){
  const rule=labRules().rules.get(kits[prefix]);
  if(!rule || rule.pre.length!==1 || rule.pre[0]!==prefix || rule.suf)throw Error('样例文库规则不匹配');
  return prefix+'26'+String(n).padStart(4,'0');
}

function fill(record, key, defaults) {
  record[key] = {...defaults, ...record[key]};
}

export function seedLabScenarios(previous, catalogue, {deferNumbers=false}={}) {
  if (previous.previewScenarios === 1) return previous;
  const state = structuredClone(previous);
  state.D ??= {};
  state.LD ??= {};
  state.editor=labStaff[0];
  for (const [no,numbers,next,start,client,[stype,ship],species,site,label,prefix,amount,remark,extra={}] of scenarios) {
    const first=numbers[0],trial=first===24,id='lab-'+(trial?'PO-TEST-01':no);
    const {name:custname,company:custorg,agent,owner:seller}=clients[client];
    const day = offset => new Date(Math.min(Date.parse('2026-' + start) + offset * 86400000,
      Date.parse(next === 'archived' ? '2026-12-18' : '2026-12-23'))).toISOString().slice(0, 10);
    const order = state.ORDERS.find(o => o.no === no);
    if (order ? order.id !== id || first>10 : first<=10) throw Error('模拟订单编号冲突：' + no);
    if (!order) state.ORDERS.push({id, no, actualStartedAt:next === 'recv' ? '' : day(0)});
    const owner=labStaff[(first+1)%2],peer=labStaff[first%2];
    const batch = state.ORD[id] ??= {};
    const hasDraft = Object.entries(batch).some(([k,v]) => k !== 'order' && Object.keys(v).length);
    batch.order={custname,custorg,salesname:sellers[seller].name,agent,
      phone:'138****'+String(2813+Object.keys(clients).indexOf(client)*213),visit:!!extra.addr,
      ...(extra.addr?{addr:extra.addr,visitDate:day(0)}:{senddate:day(0),collect:day(0)}),
      stype,species,site,ship,lab:first%3?'滨江实验室':'科创园实验室',kittype:kits[prefix],
      parts:[{name:'主库',amount:String(amount),unit:'G'}],sort:extra.sort || '无',remark};
    const completed = next === 'review' ? 1 : next === 'archived' ? 6 : next === 'done' ? 5 : steps.indexOf(next);
    const awaitingPlan=deferNumbers && completed<2;
    if(awaitingPlan)state.ORDERS.find(o=>o.id===id).planRequired=true;
    const through = (trial && !awaitingPlan) || next === 'archived' ? 5 : next === 'done' ? 4 : completed;
    fill(batch, 'recv', {arrive:day(0),arrtime:['09:30','09:05','09:18','08:45'][first%4],
      op:owner,chk:peer,ok:'合格',...(completed?{ship}:{})});
    if (through >= 1) fill(batch, 'dissoc', {op:owner, chk:peer, opdate:day(1)});
    if (through >= 2) fill(batch, 'load', {lop:peer, lochk:owner, lopdate:day(2), ldate:day(2),
      chiplot:'CP2612-' + first, beadlot:'BD2612-' + first, venue:extra.addr?'上门':'非上门'});

    if (Array.isArray(label) && (label.length!==numbers.length || new Set(label).size!==numbers.length)) throw Error('样本清单有误：'+no);
    for (const [index,n] of numbers.entries()) {
      const key=keyOf(n),ref=refOf(n,prefix),sid='entry-'+key,lid='ref-'+key;
      const name=Array.isArray(label) ? label[index] : label+(numbers.length>1?'-'+String.fromCharCode(65+index):'');
      let sample = state.SAMPLES.find(s => s.id === sid), lib = state.LIBRARIES.find(l => l.id === lid);
      if (sample && sample.oid !== id || lib && (lib.sid !== sid || lib.no !== key)) throw Error('模拟关联冲突：' + ref);
      if (!sample) state.SAMPLES.push(sample = {id:sid, oid:id, st:{}});
      Object.assign(sample,{name,type:stype,species});
      if (!lib && !awaitingPlan) state.LIBRARIES.push(lib = {id:lid, sid, no:ref, st:{}});
      else if(lib) lib.no=ref;
      const data = state.D[sid] ??= {}, sheet = lib ? (state.LD[lid] ??= {}) : {};
      const edited = hasDraft || Object.keys(sample.st).length || Object.keys(lib?.st || {}).length ||
        [...Object.values(data), ...Object.values(sheet)].some(v => Object.keys(v).length);
      fill(data, 'recv', {sname:sample.name,store:'',store__b:'',store__c:''});
      if (through >= 1) fill(data, 'dissoc', {dnote:next==='review'?'待复核后通知销售':'交接单 '+no.slice(3),
        ...(!edited && next==='review'?{fvol:'0.5',fconc:'436000',fviab:'86',fclump:'8',fdebris:'11'}:{}),
        ...(completed >= 2 ? {grade:'B'} : {})});
      if (through >= 2) fill(data, 'load', {onmachine:'是'});
      if (through >= 3) {
        const kinds=Object.keys(catalogue.tables),group=kinds[(first-1)%kinds.length];
        const idxkind=Object.keys(catalogue.alias).find(k=>catalogue.alias[k]===group) || group;
        const idx=catalogue.tables[group][n-1];
        if(!idx)throw Error('缺少原版编号候选');
        fill(sheet, 'lib', {ampdate:day(2), ampop:owner, ampChk:peer,cdnap:'SPRI',purlot:'PC-'+day(2).replaceAll('-','').slice(2)+'-'+first,
          libdate:day(3), libop:peer, libChk:owner,libp:'SPRI',idxkind,idx,idxp:'IP-'+start.replace('-','')+'-'+first});
      }
      if (through >= 4) fill(sheet, 'seq', {seqdate:day(3),seqop:owner,seqChk:peer,seqco:partners[first%partners.length],
        seqlot:'SQ-'+start.replace('-','')+'-'+String(n).padStart(2,'0'),orderG:String(amount),
        ...(completed >= 5 || trial || n===7 ? {offdate:day(4),outG:String(amount)} : {})});
      if (through >= 5) fill(sheet, 'add', {addG:String(5 + n % 3),
        ...(completed === 6 || trial ? {addOffdate:day(5),addOutG:String(5 + n % 3)} : {})});
      // Data entered before the upgrade must not acquire a simulated approval.
      if (edited) continue;
      const submitted = step => ({state:'已提交', by:owner, at:day(step) + ' 10:00'});
      if (completed >= 1) sample.st.recv = submitted(0);
      if (next === 'review') sample.st.dissoc = {state:'待审核', by:owner, at:day(1) + ' 10:00',
        review:{state:'pending', by:owner, at:day(1) + ' 10:00'}};
      if (completed >= 2) sample.st.dissoc = {...submitted(1),review:{state:'passed', grade:'B', by:peer, at:day(1) + ' 11:00'}};
      if (completed >= 3) sample.st.load = submitted(2);
      if (completed >= 4 || n === 3) lib.st.amplification = submitted(2);
      if (completed >= 4) lib.st.library_prep = submitted(3);
      if (completed >= 5 || n === 7) lib.st.seq = submitted(4);
      if (completed >= 6) lib.st.add = submitted(5);
    }
  }
  // Keep the first 28 reference rows fixed even when adding samples to earlier orders.
  for(const rows of [state.SAMPLES,state.LIBRARIES])rows.sort((a,b)=>a.id.localeCompare(b.id));
  state.previewScenarios = 1;
  state.caseVersion = 3;
  state.rev++;
  return state;
}

export function scenarioRows(state) {
  return state.LIBRARIES.map(lib => {
    const sample = state.SAMPLES.find(s => s.id === lib.sid);
    const order = state.ORDERS.find(o => o.id === sample.oid);
    const {op:owner,arrive:date} = state.ORD[order.id].recv;
    return {no:order.no,ref:lib.no,owner,date,info:state.ORD[order.id].order,sheet:state.LD[lib.id],
      first:lib.st.library_prep?.state || '待核对', second:lib.st.seq?.state || '待核对'};
  });
}

export function reviewScenario(state, input, viewer) {
  const sample = state.SAMPLES.find(s => s.id === input.sampleId);
  if (input.rev !== state.rev || !mayReview(state,sample,viewer) || !['A','B','C','D'].includes(input.grade)) return null;
  const result=gradeInputs.pendingReview(sample.st.dissoc,state.D[sample.id]?.dissoc,state.ORD[sample.oid]?.order,labRules().grade);
  if(!result)return null;
  const next = structuredClone(state), at = new Date().toISOString();
  const record = next.SAMPLES.find(s => s.id === sample.id).st.dissoc;
  next.OID = sample.oid;
  record.state = '已提交';
  record.review = {state:'passed', by:viewer.name, byId:viewer.id, at, grade:input.grade, aiGrade:result.g};
  next.editor=viewer.name;
  next.D[sample.id].dissoc.grade = input.grade;
  next.rev++;
  next.updatedAt = at;
  return next;
}
