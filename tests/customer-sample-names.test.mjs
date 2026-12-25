import assert from 'node:assert/strict';
import test from 'node:test';
import {confirmOnce, intakeOnce, saveInvite} from '../yunzhun-staff-desk/operations.mjs';

const sales={id:'s1',role:'sales',name:'测试销售',customerIds:['c1']};
const customer={id:'v1',role:'customer',scope:'customer',customerId:'c1'};
const emptyStore=()=>({customers:[{id:'c1'}],intakes:[],orders:[]});
const never=()=>assert.fail('校验未通过时不得创建登记或订单');
const duplicate={code:'DUPLICATE_SAMPLE_NAME',message:/第 1 行.*第 2 行.*重复/};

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
