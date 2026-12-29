import {record} from '../yunzhun-staff-desk/finance.mjs';

// Historical billing examples for the isolated monthly preview, never live intakes.
export function addFinanceExamples(store,customers,sellers,projectRows=s=>s.orders.map(o=>({orderId:o.id,serviceType:o.sign?.snapshot?.serviceType,sales:o.data?.salesname}))){
  const examples=[
    // customer, order date, quantity, unit price, invoiced, paid, advance, agency settlement, returned
    ['wang','01',2,2500,5000,0,3000],
    ['wu','02',3,3200,6400,2400,0],
    ['ye','03',4,5000,20000,20000,0,19000,true],
    ['fang','04',2,20000,40000,40000,0,39000,false],
    ['yang','05',3,2600,7800,0,0],
    ['xu','06',2,4200,8400,8400,0],
    ['lu','07',4,2300,0,0,11000],
    ['luo','08',3,2700,5400,0,0]
  ];
  const fields=['orders','advances','payments','invoiceDocs','collectionInvoices','collectionTransfers'];
  for(const k of fields)store[k]??=[];
  const by='吴倩',agent='禾川科技';
  for(const [key,day,quantity,unitPrice,issued,paid,advance,net,returned] of examples){
    const profile=customers.find(c=>c.key===key),client=store.customers.find(c=>c.id===profile.id);
    const {id:customerId,name,company}=profile,sales=sellers[profile.owner];
    const no='PO-202612'+day+'-01',id='hist-'+no,at='2026-12-'+day,signedAt='2026-12-'+(10+Number(day));
    if(!client || client.name!==name || client.company!==company || store.orders.some(o=>o.no===no || o.id===id) ||
        fields.some(k=>store[k].some(o=>o.customerId===customerId)) || store.openingBalances?.some(o=>o.customerId===customerId))
      throw Error('历史样例与已有往来冲突：'+no);
    const serviceType='测序服务',total=quantity*unitPrice;
    const samples=Array.from({length:quantity},(_,i)=>({name:'B'+day+'-'+String(i+1).padStart(2,'0'),execCount:1,data:{}}));
    const progress=['收样','解离','上机','建库','测序'].map((name,i)=>({
      step:i+1,k:['recv','dissoc','load','lib','seq'][i],name,status:'passed',updatedAt:signedAt
    }));
    const companyId=client.companyId || store.companies?.find(c=>c.name===company)?.id || '';
    store.orders.push({id,no,at,createdAt:at+'T01:30:00Z',actualStartedAt:at,companyId,customerId,
      companyName:company,customerName:name,salesId:sales.id,samples,sampleCount:quantity,serviceType,
      data:{custname:name,custorg:company,salesname:sales.name,expPrice:unitPrice,anaPrice:0,remark:'十二月对账单 '+day},progress,
      signed:true,lifecycle:'done',lifecycleGroup:'done',lifecycleLabel:'已交付',
      sign:{signedAt,signer:name,snapshot:{orderId:id,orderNo:no,signNo:'QR-202612'+day+'-01',customerId,total,quantity,unitPrice,serviceType,signedAt,signer:name}}});
    const common={customerId,by},entry={...common,method:'银行转账'};
    if(net){
      // 两组代收例子按真实登记路径建合同和流水，一组已到账，另一组留给内勤试收款。
      const clerk={id:'staff-demo',name:by,canWriteFinance:true};
      const post=(action,date,data)=>record(store,projectRows,action,{customerId,at:date,requestId:`example-${day}-${action}`,
        revision:store.financeRevision || 0,...data},clerk,new Date(date+'T03:00:00Z'));
      const partner=store.financePartners?.find(p=>p.name===agent);
      post('invoice','2026-12-19',{amount:issued,
        issuerType:'partner',...(partner?{partnerId:partner.id}:{partner:{name:agent,taxNo:'910000000000000018'}}),
        title:returned?company:'远山代付技术有限公司',taxCategory:'研发和技术服务',invoiceItem:'测试服务费',invNo:'261200'+day});
      const {id:paymentId}=post('payment','2026-12-20',{amount:paid,method:entry.method,channel:'agency',
        partnerId:store.invoiceDocs.at(-1).partnerId,evidence:'DS-2612-'+day});
      post('collection-invoice','2026-12-21',{paymentId,amount:net,taxCategory:'研发和技术服务',invoiceItem:'技术服务',invNo:'YZ-2612-'+day});
      if(returned)post('transfer','2026-12-22',{paymentId,amount:net,transferMode:'settle'});
      continue;
    }
    if(advance)store.advances.push({...entry,id:'YF-2612-'+day,amount:advance,at});
    if(issued)store.invoiceDocs.push({...common,id:'FP-2612-'+day,amount:issued,at:'2026-12-19',invNo:'261200'+day,
      issuer:'云准',issuerType:'self',title:company,taxCategory:day==='05'?'咨询服务费':'研发和技术服务',
      invoiceItem:day==='05'?'技术咨询费':'测试服务费',evidence:'PJ-2612-'+day});
    if(paid)store.payments.push({...entry,id:'HK-2612-'+day,amount:paid,at:'2026-12-20'});
  }
  for(const k of fields)if(new Set(store[k].map(o=>o.id)).size!==store[k].length)throw Error('样例流水重复');
  store.financeRevision=(store.financeRevision || 0)+1;
}
