import test from 'node:test';
import assert from 'node:assert/strict';
import {memberOptionsRoute,readMemberOptions,withMemberOptions} from '../yunzhun-staff-desk/member-options.mjs';

test('页面只注入姓名，特殊字符不改变脚本结构',()=>{
  const names={operator:['$& </script>'],checker:[]};
  const page=withMemberOptions('<head></head>',names);
  assert.equal(page.match(/<\/script>/g).length,1);
  assert.deepEqual(JSON.parse(page.match(/window\.YZ_MEMBER_OPTIONS=(.*);/)[1]),names);
});

function fixture(){
  const members=[{id:'a',name:'实验甲',active:true},{id:'b',name:'实验乙',active:true},
    {id:'c',name:'停用丙',active:false},{id:'d',name:'其他',active:true}];
  const manager={id:'manager'},history={op:'旧操作人',chk:'其他',chk__oth:'旧复核人'};
  let store={history,roles:['existing']},queue=Promise.resolve();
  const host={readStore:()=>structuredClone(store),writeStore:value=>{store=structuredClone(value);},
    canManageMembers:async viewer=>viewer===manager,listMembers:()=>members,
    serial:job=>queue=queue.then(job,job),readBody:req=>JSON.stringify(req.body),json:(res,status,data)=>{res.data={status,...data};}};
  async function call(body,viewer=manager){
    const req={method:body?'POST':'GET',headers:{'content-type':'application/json'},body},res={setHeader(){}};
    assert.equal(await memberOptionsRoute(host,req,res,viewer),true);
    return res.data;
  }
  return {host,call,members,history};
}

test('两栏独立保存，重读按成员 ID 解析，停用不回退，恢复默认不影响另一栏和历史记录',async()=>{
  const {host,call,members,history}=fixture();
  assert.deepEqual(await readMemberOptions(host),{});
  assert.deepEqual((await call()).members,[{id:'a',name:'实验甲'},{id:'b',name:'实验乙'}]);
  assert.equal((await call({revision:0,operator:['a','a']})).status,200);
  assert.deepEqual(await readMemberOptions(host),{operator:['实验甲']});
  assert.equal((await call({revision:1,checker:['b']})).status,200);
  const saved=await call();
  assert.deepEqual([saved.operator,saved.checker],[['a'],['b']]);
  assert.deepEqual(await readMemberOptions(host),{operator:['实验甲'],checker:['实验乙']});
  members[0].active=false;members[1].name='改名乙';
  assert.deepEqual(await readMemberOptions(host),{operator:[],checker:['改名乙']});
  assert.deepEqual((await call()).operator,[]);
  await call({revision:2,operator:null});
  assert.deepEqual(await readMemberOptions(host),{checker:['改名乙']});
  await call({revision:3,checker:[]});
  assert.deepEqual(await readMemberOptions(host),{checker:[]});
  assert.deepEqual(host.readStore(),{history,roles:['existing'],memberOptions:{revision:4,checker:[]}});
});

test('共享账号：姓名与启用成员合并去重，旧客户端不抹掉手工名单，清空和恢复默认不同',async()=>{
  const {host,call,members,history}=fixture();
  assert.deepEqual((await call()).operatorNames,[]);
  const saved=await call({revision:0,operator:['a'],operatorNames:[' 甲 ','甲','','实验甲'],checker:[],checkerNames:['乙']});
  assert.equal(saved.status,200);
  assert.deepEqual(saved.operatorNames,['甲','实验甲']);
  assert.deepEqual(await readMemberOptions(host),{operator:['实验甲','甲'],checker:['乙']});
  members[0].active=false;
  assert.deepEqual(await readMemberOptions(host),{operator:['甲','实验甲'],checker:['乙']});
  assert.equal((await call({revision:1,operator:['b']})).status,200);
  assert.deepEqual(await readMemberOptions(host),{operator:['实验乙','甲','实验甲'],checker:['乙']});
  await call({revision:2,operator:null});
  assert.deepEqual(await readMemberOptions(host),{checker:['乙']});
  assert.deepEqual((await call()).operatorNames,[]);
  await call({revision:3,checker:[],checkerNames:[]});
  assert.deepEqual(await readMemberOptions(host),{checker:[]});
  assert.deepEqual(host.readStore(),{history,roles:['existing'],memberOptions:{revision:4,checker:[]}});
});

test('姓名校验在写入前完成，格式错误、越界和并发不会损坏另一栏',async()=>{
  const {host,call}=fixture();
  const names=Array.from({length:200},(_,i)=>'姓名'+i);
  for(const invalid of [null,'甲',[1],['其他'],['<甲>'],['甲\u0000'],['甲，乙'],['=1'],[' +1'],['@1'],['-1'],['甲'.repeat(41)],[...names,'乙']]){
    assert.equal((await call({revision:0,operator:[],operatorNames:['甲'],checker:[],checkerNames:invalid})).status,400);
  }
  assert.equal((await call({revision:0,operator:null,operatorNames:['甲']})).status,400);
  assert.equal((await call({revision:0,operator:[],checkerNames:['甲']})).status,400);
  assert.equal(host.readStore().memberOptions,undefined);
  const results=await Promise.all([call({revision:0,operator:[],operatorNames:names}),call({revision:0,operator:[],operatorNames:['乙']})]);
  assert.deepEqual(results.map(r=>r.status),[200,409]);
  assert.deepEqual(await readMemberOptions(host),{operator:names});
});

test('没有原管理权限、宿主未接鉴权或写入前被撤权时均拒绝读写',async()=>{
  const {host,call}=fixture(),before=host.readStore(),body={revision:0,operator:['a']};
  const viewer={id:'a',role:'staff',canManageMembers:true,canReviewGrades:true};
  assert.equal((await call(undefined,viewer)).status,403);
  assert.equal((await call(body,viewer)).status,403);
  delete host.canManageMembers;
  assert.equal((await call(body)).status,403);
  let checks=0;host.canManageMembers=async()=>++checks===1;
  assert.equal((await call(body)).status,403);
  assert.deepEqual(host.readStore(),before);
});

test('拒绝越界字段、停用或不存在的 ID；并发写入不覆盖已保存版本',async()=>{
  const {host,call}=fixture();
  for(const invalid of [{roles:[]},{checker:['c']},{checker:['d']},{checker:['unknown']},{checker:'b'},{checker:[{id:'a'}]}]){
    assert.equal((await call({revision:0,operator:['a'],...invalid})).status,400);
  }
  assert.equal(host.readStore().memberOptions,undefined);
  const results=await Promise.all([call({revision:0,operator:['a']}),call({revision:0,checker:['b']})]);
  assert.deepEqual(results.map(r=>r.status),[200,409]);
  assert.deepEqual(await readMemberOptions(host),{operator:['实验甲']});
});
