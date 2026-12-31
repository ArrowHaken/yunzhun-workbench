import assert from 'node:assert/strict';
import test from 'node:test';
import {confirmOnce, customerIntake, customerOrder, intakeOnce, saveInvite} from '../yunzhun-staff-desk/operations.mjs';

const sales={id:'s1',role:'sales',name:'测试销售',customerIds:['c1']};
const customer={id:'v1',role:'customer',scope:'customer',customerId:'c1'};
const emptyStore=()=>({customers:[{id:'c1'}],intakes:[],orders:[]});
const never=()=>assert.fail('校验未通过时不得创建登记或订单');
const duplicate={code:'DUPLICATE_SAMPLE_NAME',message:/第 1 行.*第 2 行.*重复/};

test('客户自填和销售代填均按数量保留四行；全空、仅第二行有名、缺少末尾行都不移位',()=>{
  for(const viewer of [customer,sales])for(const names of [undefined,[],['','','',''],[null,'第二份','  ']]){
    const store=emptyStore();
    const source=viewer===customer?{inviteId:saveInvite(store,sales,{customerId:'c1',requestId:'invite-01'}).id}:{customerId:'c1'};
    const body={...source,requestId:'intake-01',count:4,names};
    const expected=['',names?.[1] || '','',''];
    const item=intakeOnce(store,viewer,body,data=>({...data,id:'i1',no:'IK-1'}));
    assert.equal(item.count,4);assert.deepEqual(item.names,expected);
    assert.deepEqual(customerIntake(customer,item).names,expected);
    const order=confirmOnce(store,customer,{id:item.id,count:1,names:['其他']},data=>{
      assert.equal(data.count,4);assert.deepEqual(data.names,expected);
      return {id:'o1',no:'PO-1',customerId:'c1',samples:data.names.map(name=>({name}))};
    });
    assert.equal(confirmOnce(store,customer,item,never),order);
    assert.deepEqual(order.samples.map(s=>s.name),expected);
  }
});

test('新登记不能由名称推算数量；错误不占邀约，客户最多 24 份、代填最多 200 份',()=>{
  for(const [viewer,max] of [[customer,24],[sales,200]]){
    const store=emptyStore();
    const source=viewer===customer?{inviteId:saveInvite(store,sales,{customerId:'c1',requestId:'invite-01'}).id}:{customerId:'c1'};
    const body={...source,requestId:'intake-01',names:['有名']},before=structuredClone(store);
    for(const count of [undefined,null,'','  ',0,-1,1.5,'1.5','-2','1e1',true,[1],max+1]){
      assert.throws(()=>intakeOnce(store,viewer,{...body,count},never),{code:'INVALID_SAMPLE_COUNT',message:/样本数量.*正整数/});
    }
    assert.throws(()=>intakeOnce(store,viewer,{...body,count:1,names:['','越界']},never),{code:'INVALID_SAMPLE_NAMES'});
    assert.deepEqual(store,before);
    const item=intakeOnce(store,viewer,{...body,count:String(max)},data=>({...data,id:'i1',no:'IK-1'}));
    assert.equal(item.count,max);assert.equal(item.names.length,max);
    item.count=max+1;
    assert.throws(()=>confirmOnce(store,customer,{id:item.id,count:1},never),{code:'INVALID_SAMPLE_COUNT'});
    assert.equal(store.orders.length,0);
  }
});

test('历史待确认登记缺少数量时，沿用已存名称、空位及顺序',()=>{
  const store=emptyStore(),item={id:'i1',no:'IK-1',customerId:'c1',names:['原甲','','原乙']};
  store.intakes.push(item);
  const view=customerIntake(customer,item);
  assert.equal(view.count,3);assert.deepEqual(view.names,item.names);
  const old=customerOrder(customer,{id:'o0',customerId:'c1',sampleCount:3,samples:[null,{name:'原乙'},'原丙']});
  assert.deepEqual(old.samples,['',{name:'原乙'},'原丙']);
  confirmOnce(store,customer,{id:item.id},data=>{
    assert.equal(data.count,3);assert.deepEqual(data.names,item.names);
    return {id:'o1',no:'PO-1',customerId:'c1'};
  });
});

test('自填同名拒绝在写入前，不占邀约；改名后可用原请求号提交，保留原文和顺序',()=>{
  const store=emptyStore();
  const {id:inviteId}=saveInvite(store,sales,{customerId:'c1',requestId:'invite-01'});
  const body={inviteId,requestId:'intake-01',count:2,names:['Q12-A','Q12-A']};
  const before=structuredClone(store);
  assert.throws(()=>intakeOnce(store,customer,body,never),duplicate);
  assert.deepEqual(store,before);
  body.names=['Ｑ12-A','q12-A-2'];
  const saved=intakeOnce(store,customer,body,row=>({...row,id:'i1',no:'IK-1'}));
  assert.deepEqual(saved.names,['Ｑ12-A','q12-A-2']);
  assert.equal(intakeOnce(store,customer,body,never),saved);
  assert.equal(store.intakes.length,1);
});

test('销售代填按本单原行号分组，去首尾空白、NFKC、忽略大小写，空行不当同名',()=>{
  const store=emptyStore();
  const names=['  Ｑ１２－Ａ　','乙①','', 'q12-a','乙1','\t','Q12-a'];
  const body={customerId:'c1',requestId:'intake-02',names,count:names.length};
  assert.throws(()=>intakeOnce(store,sales,body,never),error=>{
    assert.equal(error.code,'DUPLICATE_SAMPLE_NAME');
    assert.match(error.message,/第 1 行.*第 4 行.*第 7 行.*重复/);
    assert.match(error.message,/第 2 行.*第 5 行.*重复/);
    assert.doesNotMatch(error.message,/第 [36] 行/);
    return true;
  });
  assert.equal(store.intakes.length,0);
});

test('旧待确认登记按保存的 names 拦截，不能用请求中的名称替换，也不向他人返回行号',()=>{
  const store=emptyStore();
  const item={id:'i1',no:'IK-1',customerId:'c1',authorRole:'sales',status:'pending',names:['Q12-A',' ｑ１２-a ']};
  store.intakes.push(item);
  const before=structuredClone(store),body={id:item.id,names:['A','B']};
  assert.throws(()=>confirmOnce(store,{...customer,customerId:'c2'},body,never),/请由客户确认/);
  assert.throws(()=>confirmOnce(store,customer,body,never),duplicate);
  assert.throws(()=>confirmOnce(store,{...customer,scope:'intake',intakeId:item.id},body,never),duplicate);
  assert.deepEqual(store,before);
});

test('允许跨单同名、内部空格和编号差异，自动拆分行与已确认原单不重复校验',()=>{
  const store=emptyStore();
  for(const i of [1,2]){
    const names=['Q12-A','Q12-A-1','Q12-A-2','Q12- A'];
    const body={customerId:'c1',requestId:'intake-0'+i,names,count:names.length};
    const item=intakeOnce(store,sales,body,data=>({...data,id:'i'+i,no:'IK-'+i}));
    const order=confirmOnce(store,customer,item,()=>({id:'o'+i,no:'PO-'+i,customerId:'c1',
      samples:[{id:'a',name:'Q12-A'},{id:'b',sourceSampleId:'a',name:'Q12-A'}]}));
    assert.equal(order.samples.length,2);
    // 模拟修复前已经确认过的历史单，重试只能返回原订单。
    item.names=['Q12-A','Q12-A'];
    assert.equal(confirmOnce(store,customer,item,never),order);
  }
  assert.equal(store.orders.length,2);
});
