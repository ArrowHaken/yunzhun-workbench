import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import {demo,staffFixtures} from './preview.mjs';
import {businessRoutes} from '../yunzhun-staff-desk/bridge.mjs';
import {invoiceFields,createInvoiceReader} from '../yunzhun-staff-desk/invoice-photo.mjs';

const sharp=createRequire(import.meta.url)('sharp');
const boxes=(...lines)=>lines.flatMap((cells,i)=>cells.map((s,n)=>[s,0.98,n*200,i*40,n*200+190,i*40+28]));
const empty={title:'',issuer:'',issuerTaxId:'',titleTaxId:'',at:'',amount:'',invNo:'',invoiceItem:'',taxCategory:''};
const photo=async color=>'data:image/png;base64,'+(await sharp({create:{width:220,height:200,channels:3,background:color}}).png({compressionLevel:0}).toBuffer()).toString('base64');

test('识别左右双栏，保留票号前导零，合计不取未税金额与税额',()=>{
  const tokens=boxes(['发票号码：','00123456'],['开票日期：','2026年 2 月 8 日'],['购买方信息','销售方信息'],
    ['名称：','远山研究院','名称：','云准（杭州）有限公司'],['统一社会信用代码/纳税人识别号：','910000000012345678','纳税人识别号:910000000087654321'],
    ['项目名称','单价','金额','税额'],['*技术服务*信息技术服务费','36792.45','2207.55'],['合计','￥36792.45','￥2207.55'],
    ['价税合计（大写）','叁万玖仟元整','（小写）','￥39,000.00']);
  assert.deepEqual(invoiceFields(tokens.reverse()),{title:'远山研究院',issuer:'云准(杭州)有限公司',titleTaxId:'910000000012345678',issuerTaxId:'910000000087654321',
    at:'2026-02-08',amount:'39000.00',invNo:'00123456',invoiceItem:'信息技术服务费',taxCategory:'技术服务'});
});

test('竖排票面按明确标签识别；不猜抬头、不混淆日期、负数、多个候选与低置信度金额',()=>{
  const tokens=boxes(['销售方名称：云准技术有限公司'],['销方税号:910000000087654321'],['开票日期:2026/12/5'],
    ['发票代码：12345678'],['金额:￥200.00'],['税额:￥12.00'],['购买方:远山技术公司'],['价税合计：￥212.00']);
  assert.deepEqual(invoiceFields(tokens),{...empty,issuer:'云准技术有限公司',issuerTaxId:'910000000087654321',title:'远山技术公司',at:'2026-12-05',amount:'212.00'});
  for(const data of [boxes(['名称：一个名字'],['纳税人识别号：910000000087654321'],['合计：￥300.00'],['开票日期：2026年2月29日']),
    boxes(['价税合计（小写）￥-123.00']),boxes(['小写:￥200.00'],['小写:￥205.00']),boxes(['小写:￥20.00 ￥30.00']),
    boxes(['备注','*项目*技术费']),[['小写:￥88.00',0.2,0,0,120,20]],[['*项目*技术费',0.2,0,0,120,20]]])
    assert.deepEqual(invoiceFields(data),empty);
});

test('星号间类别与项目分别取唯一值，英文项目换行、同类多条不改写类别',()=>{
  const tokens=boxes(['项目名称','规格型号','数量'],['*生物化学制品*'],['Example Library Product A'],
    ['*生物化学制品*LibraryB','套','2'],['合计','100.00']);
  assert.deepEqual(invoiceFields(tokens),{...empty,taxCategory:'生物化学制品'});
  assert.deepEqual(invoiceFields(boxes(['*项目*维护费'],['*项目*技术费'])),{...empty,taxCategory:'项目'});
  assert.deepEqual(invoiceFields(boxes(['*服务*测试费'],['*技术服务*测试费'])),{...empty,invoiceItem:'测试费'});
  assert.deepEqual(invoiceFields(boxes(['*项目*维护费'],['*服务*技术费'])),empty);
  assert.deepEqual(invoiceFields(boxes(['*项目*维护费*服务*技术费'])),empty);
  assert.deepEqual(invoiceFields(boxes(['票面项目：技术服务费'])),{...empty,invoiceItem:'技术服务费'});
  const max='类别'.repeat(40);
  assert.equal(invoiceFields(boxes([`*${max}*维护费`])).taxCategory,max);
  for(const category of [max+'甲','类\u0000别'])assert.equal(invoiceFields(boxes([`*${category}*维护费`])).taxCategory,'');
});

test('全角和分词星号可定位类别，只拼同列续行，不带入单位、金额、下一明细或尾注',()=>{
  const expected={...empty,taxCategory:'研发和技术服务',invoiceItem:'测试服务费'};
  for(const row of [['*研发和技术服务*测试服','次','2','100.00'],['＊','研发和','技术服务','＊','测试服'],
    ['﹡研发和技术服务','∗测试服'],['项目名称：＊研发和技术服务＊测试服']]){
    assert.deepEqual(invoiceFields(boxes(['项目名称','单位','数量','金额'],row,['务费'],['备注：测试样张']).reverse()),expected);
  }
  assert.deepEqual(invoiceFields(boxes(['*研发和技术服务*测试服务费'],['*研发和技术服务*测试服务费'],['合计'])),expected);
  assert.deepEqual(invoiceFields(boxes(['*研发和技术服务*'],['测试服务费'])),expected);
  assert.deepEqual(invoiceFields([...boxes(['*研发和技术服务*测试服务费']),['其他列',.99,260,40,350,68]]),expected);
  assert.deepEqual(invoiceFields(boxes(['*研发和技术服务'],['*测试服务费'])),empty);
});

test('斜拍时右栏比左栏高一行，购销方和税号不串位',()=>{
  const tokens=[['名称：测试销售公司',.97,850,20,1200,48],['名称：远山研究院',.97,100,57,450,85],
    ['税号：910000000087654321',.97,850,106,1200,134],['税号：910000000012345678',.97,100,140,450,168]];
  assert.deepEqual(invoiceFields(tokens),{...empty,issuer:'测试销售公司',title:'远山研究院',issuerTaxId:'910000000087654321',titleTaxId:'910000000012345678'});
});

test('识别队列不会串票；失败可以重试',async()=>{
  let active=false;
  const read=createInvoiceReader(async value=>{
    assert.equal(active,false);active=true;
    await new Promise(resolve=>setImmediate(resolve));active=false;
    if(!value)throw Error('照片异常');
    return boxes(['小写:￥'+value+'.00']);
  });
  const [a,,b]=await Promise.all([read(11),assert.rejects(read(null),/照片异常/),read(22)]);
  assert.deepEqual([a.amount,b.amount],['11.00','22.00']);
});

test('识别无需客户，不占用写锁、不写账；拒绝无权用户和损坏的图片',async()=>{
  const image=await photo('white'),result=[];
  const host=businessRoutes({json:(res,code,body)=>result.push([code,body]),serial:()=>assert.fail('识别不应占用写锁'),
    readBody:req=>JSON.stringify(req.body),readStore:()=>assert.fail('识别不读客户账'),writeStore:()=>assert.fail('识别不写入'),
    readInvoice:async bytes=>invoiceFields(boxes(['购方名称：远山技术公司'],['价税合计:￥100.00']))});
  const user={id:'staff',role:'staff',canReadFinance:true,canWriteFinance:true};
  const post=(viewer,input=image)=>host({method:'POST',headers:{'content-type':'application/json'},body:{image:input}},{setHeader(){}},'/api/settlement/invoice-read',viewer);
  await post(user);await post({...user,role:'sales'});await post({...user,canWriteFinance:false});
  await post(user,'data:image/png;base64,aGVsbG8=');await post(user,image.replace('/png','/jpeg'));
  assert.deepEqual(result.map(([code])=>code),[200,403,403,400,400]);
  assert.deepEqual(result[0][1].fields,{...empty,title:'远山技术公司',amount:'100.00'});
});

test('确认入账才归档；防串客户和重复提交，角色隔离，流水和日志不含图片正文',async t=>{
  let store=staffFixtures(),tail=Promise.resolve();
  const server=demo({accounts:true,persistence:{readStore:()=>store,writeStore:s=>{store=s;},serial:fn=>tail=tail.then(fn,fn)}}).listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
  const api=`http://127.0.0.1:${server.address().port}/staff/api/settlement`;
  const post=async (action,body)=>{
    const response=await fetch(api+'/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    return response.json();
  };
  const image=await photo('white'),other=await photo('orange');
  const body={customerId:'C02',at:'2026-12-08',requestId:'new-photo-01',revision:store.financeRevision||0,
    amount:'39000.00',invNo:'00000008',issuerType:'self',issuer:'云准技术有限公司',title:'远山代付技术公司',invoiceItem:'技术服务',taxCategory:'研发和技术服务',
    titleTaxId:'910000000012345678',issuerTaxId:'910000000087654321',autoInvoiceContract:true,invoiceContractTotal:'78000',invoiceImage:image};
  for(const bad of [{titleTaxId:'1'},{invoiceImage:'data:image/jpeg;base64,YQ=='},{customerId:''},{invoiceImage:image.slice(0,-10)}]){
    const issue=await post('invoice',{...body,...bad});assert.equal(issue.ok,false);
    assert.equal(store.invoiceImages,undefined);
  }
  const saved=await post('invoice',body);assert.ok(saved.id,saved.error);
  assert.deepEqual(await post('invoice',body),{...saved,replayed:true});
  assert.equal((await post('invoice',{...body,invoiceImage:other})).ok,false);
  assert.equal((await post('invoice',{...body,requestId:'new-photo-02',revision:store.financeRevision})).ok,false);
  const read=async()=>await (await fetch(api)).json();
  const result=await read(),row=result.entries.find(r=>r.id===saved.id);
  assert.deepEqual([row.customerId,row.title,row.issuer,row.issuerTaxId,row.titleTaxId,row.taxCategory,row.hasInvoiceImage],
    ['C02',body.title,body.issuer,body.issuerTaxId,body.titleTaxId,body.taxCategory,true]);
  assert.equal(result.invoiceContracts.find(ic=>ic.id===row.invoiceContractId).taxNo,body.titleTaxId);
  const wrongTax=await post('invoice',{...body,requestId:'new-photo-03',invNo:'00000010',revision:result.revision,
    invoiceContractId:row.invoiceContractId,autoInvoiceContract:false,invoiceContractTotal:'',titleTaxId:body.issuerTaxId});
  assert.match(wrongTax.error,/购方税号/);assert.equal(store.financeRevision,result.revision);
  assert.ok(!JSON.stringify([result,store.financeJournal]).includes(image.slice(100,300)));
  const url=api+'/invoice-image/'+saved.id,res=await fetch(url);
  assert.equal(res.headers.get('content-type'),'image/png');assert.match(res.headers.get('cache-control'),/no-store/);
  assert.equal(Buffer.from(await res.arrayBuffer()).toString('base64'),image.split(',')[1]);
  for(const role of ['customer','sales'])assert.equal((await fetch(url.replace('/staff/','/'+role+'/'))).status,403);
  assert.equal((await fetch(url+'-missing')).status,404);
  const cash=await post('payment',{customerId:'C02',at:body.at,requestId:'cash-photo-01',revision:store.financeRevision,
    channel:'agency',agent:'收款单位',amount:'40000',evidence:'DS-01'});
  const bill=await post('collection-invoice',{customerId:'C02',paymentId:cash.id,requestId:'bill-photo-01',revision:store.financeRevision,
    amount:'39000',at:body.at,invoiceItem:'LibraryB',taxCategory:'生物化学制品',invNo:'00000009',invoiceImage:other});
  assert.ok(bill.id,bill.error);
  const collection=(await read()).entries.find(r=>r.id===cash.id).collectionInvoice;
  assert.deepEqual([collection.title,collection.issuer,collection.taxCategory,collection.hasInvoiceImage],['收款单位','云准','生物化学制品',true]);
  const original=await fetch(api+'/invoice-image/'+bill.id);
  assert.equal(Buffer.from(await original.arrayBuffer()).toString('base64'),other.split(',')[1]);
  assert.equal(Object.keys(store.invoiceImages).length,2);
});
