import assert from 'node:assert/strict';

export function client(origin){
  return async(path,body,headers={},expected=200)=>{
    const response=await fetch(origin+path,{method:body?'POST':'GET',body:body && JSON.stringify(body),
      headers:{'content-type':'application/json',...headers}});
    const json=await response.json();
    assert.equal(response.status,expected,path+': '+response.status+' '+(json.error || ''));
    return json;
  };
}

// Submit an auto-cleared fixture through the same validation as a regular order.
export async function preparePlan(api,id,counts){
  const {state}=await api('/lab/api/state'),next=structuredClone(state);
  const order=next.ORDERS.find(o=>o.sourceOrderId===id);
  const sample=state.SAMPLES.find(s=>s.st?.dissoc?.review?.state==='passed');
  const rows=next.SAMPLES.filter(s=>s.oid===order.id);
  next.OID=order.id;
  for(const row of rows){
    next.D[row.id].dissoc={fvol:'1',fconc:'300000',fviab:'95',fclump:'1',fdebris:'1'};
    row.st.recv=structuredClone(sample.st.recv);
    row.st.dissoc={state:'已提交',at:sample.st.dissoc.at,review:{state:'passed',grade:'A',auto:true}};
  }
  await api('/lab/api/state',{state:next,baseState:state});
  const {reportCode:code}= (await api('/sales/api/orders')).orders.find(o=>o.id===id);
  assert.ok(code);
  const path='/sales/api/orders/'+order.id;
  await api(path+'/report-sent',{code});
  const plan=(values,revision,status)=>api(path+'/load-plan',{code,revision,
    samples:rows.map((s,i)=>({name:s.name,execCount:values[i]}))},{},status);
  const {planDelivery}=await plan(counts);
  assert.equal(planDelivery.revision,1);
  return {plan,code,lab:order.id};
}
