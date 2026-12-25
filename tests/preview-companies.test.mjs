import test from 'node:test';
import assert from 'node:assert/strict';
import {previewFinanceStore} from './preview.mjs';
import {demoCustomers} from '../demo/roles.mjs';

test('本机旧样例按固定档案归属，克隆视图不改客户、原单和票款',()=>{
  const customers=demoCustomers(true).reverse();
  const store={customers,orders:[{customerId:'C02',sign:{snapshot:{total:100}}}],payments:[{customerId:'C02',amount:20}]};
  const before=structuredClone(store),view=previewFinanceStore(store);
  assert.deepEqual(store,before);assert.deepEqual(view.orders,before.orders);assert.deepEqual(view.payments,before.payments);
  const owner=new Map(view.customers.map(c=>[c.id,c.companyId]));
  assert.equal(new Set(owner.values()).size,9);
  for(const [a,b] of [['C05','C03'],['C09','C02'],['C10','C04']])assert.equal(owner.get(a),b);
});

test('档案有组别时只认对应的单位编号，保留手工改动和未关联项',()=>{
  const profiles=demoCustomers(true),p=profiles.find(c=>c.id==='C09');
  const customers=[p,{...p,id:'new'},{...p,id:'C02',companyId:'manual'},
    {...p,id:'C05',groupId:'wrong'},{...p,id:'C06',companyId:''}];
  const companies=['co1','co2'].map(id=>({id,name:p.company}));
  const groups=[{id:'demo-group-C09',name:p.groupName,companyId:'co2'},
    {id:'wrong',name:'另一组',companyId:'co1'},{id:'demo-group-C06',name:p.groupName,companyId:'co1'}];
  assert.deepEqual(previewFinanceStore({customers,groups,companies}).customers.map(c=>c.companyId),['co2',undefined,'manual',undefined,'']);
  assert.equal(previewFinanceStore({customers:[p,{...p,id:'C02',company:'新单位'}]}).customers[0].companyId,undefined);
});
