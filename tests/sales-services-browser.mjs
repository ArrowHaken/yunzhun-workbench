// All writes use disposable in-memory fixtures. Never consume a caller-provided origin or clipboard.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {planRuns} from '../demo/run-plan.mjs';

const require=createRequire(import.meta.url),{chromium}=require('playwright'),sharp=require('sharp');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function run(width){
  const servers=[],errors=[],posts=[];
  let store,origin;
  const context=await browser.newContext({viewport:{width,height:width<600?750:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',
    hasTouch:width<600,isMobile:width<600,serviceWorkers:'block'});
  context.setDefaultTimeout(5000);
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await context.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.clip=t;}}}));
  context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  context.on('request',r=>{if(r.method()==='POST' && r.url().startsWith(origin+'/sales/'))posts.push(r);});
  const page=await context.newPage(),$=selector=>page.locator(selector),copied=()=>page.evaluate(()=>window.clip);
  const last=path=>posts.findLast(r=>r.url().endsWith('/'+path))?.postDataJSON();
  const api=async (path,data)=>{
    const response=await fetch(origin+path,data?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}:{});
    const json=await response.json();assert.equal(json.ok,true,path+': '+json.error);return json;
  };
  const refresh=async()=>{await $('#refreshOrders').click();await $('#refreshOrders:enabled').waitFor();};
  const change=async name=>{
    if(await $('#whoName').innerText()!==name){
      await $('#who').click();await $(`[data-n="${name}"]`).click();await refresh();
    }
  };
  const launch=async options=>{
    const server=demo({original:true,liveUI:true,financeExamples:false,checkpoint:s=>{store=s;},...options}).listen(0,'127.0.0.1');
    servers.push(server);await once(server,'listening');origin='http://127.0.0.1:'+server.address().port;
    await page.goto(origin+'/sales/');await $('.ord').first().waitFor();await change('许嘉宁');
  };
  const fits=async where=>{
    const bad=await page.evaluate(()=>Array.from(document.querySelectorAll('html,.ord,.ord-family,.ord-origin,.ord-act,.invite-row,.pb-b,.pb-f,.plrow,.part-row,#platRow,.quick-date,button,dialog[open],.entry-line'))
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.id || e.className,e.clientWidth,e.scrollWidth]));
    assert.deepEqual(bad,[],`${width} ${where} ${JSON.stringify(bad)}`);
  };
  const submit=async path=>{
    const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/'+path)),$('#pbOk').click()]);
    const result=await response.json();assert.equal(result.ok,true,JSON.stringify(result));
    await $('#pbOk').waitFor({state:'detached'});await refresh();return result;
  };
  const platforms=['Illumina X plus','Illumina NovaSeq 6000','华大','真迈'];
  const platform=$('#plat2'),detailPlatform=$('#detailBody dt').filter({hasText:'测序平台'}).locator('+ dd');
  async function checkPlatforms(){
    const legacy=[['illumina','','illumina'],['novaseq','NovaSeq X Plus','NovaSeq X Plus'],
      ['illumina','旧型号','illumina · 旧型号'],['Illumina X plus','NovaSeq X Plus','Illumina X plus'],
      ['Illumina NovaSeq 6000','NovaSeq 6000','Illumina NovaSeq 6000']];
    for(const [i,[platform,model]] of legacy.entries()){
      store.orders.push({id:'platform-'+i,no:'HISTORY-'+i,customerId:'C01',salesId:'sales-demo',signed:true,data:{platform,model}});
    }
    await refresh();
    for(const [i,[,,label]] of legacy.entries()){
      await $('#ord-platform-'+i+' .ord-no').click();assert.equal(await detailPlatform.innerText(),label);
      await page.keyboard.press('Escape');
    }
    await $('[data-sect=new]').click();await $('#list .item').first().click();await $('[data-mode=fill]').click();
    assert.equal(await $('#model2,#platformModels').count(),0);
    assert.deepEqual(await platform.evaluate(el=>Array.from(el.options).filter(o=>!o.disabled).map(o=>[o.text,o.value])),
      platforms.map(name=>[name,name]));
    await $('#kit2').selectOption('华大3端');assert.equal(await platform.inputValue(),'华大');
    for(const name of [...platforms,'']){
      await $('#kit2').selectOption('10X 5端 v2');assert.equal(await platform.inputValue(),'');
      await $('#typePick button').first().click();await $('#speciesPick button').first().click();await $('#names input').fill('平台核对');
      if(name===platforms[0]){
        const before=posts.length;await $('#btnSubmit').click();await $('#plat2:focus').waitFor();
        assert.match(await $('#toast').innerText(),/请选择测序平台/);assert.equal(posts.length,before);
      }
      await platform.selectOption(name || platforms[0]);await fits('平台 '+name);
      if(!name){await $('#seqPick [data-v="不测序"]').click();assert.equal(await platform.isVisible(),false);}
      await $('#btnSubmit').click();await $('#done.on').waitFor();
      for(const row of [last('intake'),store.intakes.at(-1)])assert.deepEqual([row.seq,row.platform,row.model],[!!name,name,'']);
      await $('#btnAgain').click();assert.equal(await platform.inputValue(),'');
    }
    console.log('PASS',width,'四项平台显示与提交一致、未选拦截、重填清空、不测序、历史平台与型号');
  }
  try{
    await launch();await checkPlatforms();
    await launch();
    const plan=$('.ord').filter({hasText:'PO-20261222-03'});
    await plan.locator('[data-act=report]').click();await $('#rpSent').click();
    await plan.locator('[data-act=plan]').click();
    await $('[data-plan="1"]').uncheck();await $('[data-cnt]').first().fill('2');await fits('首发计划');
    assert.equal(await $('[data-cnt]').nth(1).isDisabled(),true);
    const notice=(await submit('load-plan')).planDelivery;
    assert.deepEqual(last('load-plan').samples.map(s=>s.execCount),[2,0,1,1]);assert.equal(notice.revision,1);
    await plan.getByText('更正上机计划').click();assert.equal(await $('[data-plan="1"]').isChecked(),false);
    assert.equal(await $('[data-cnt]').first().inputValue(),'2');await $('[data-plan="1"]').check();
    await $('[data-cnt]').nth(1).fill('3');await fits('更正计划');
    const revision=(await submit('load-plan')).planDelivery.revision;
    assert.equal(last('load-plan').revision,notice.revision);assert.equal(revision,2);
    assert.deepEqual(last('load-plan').samples.map(s=>s.execCount),[2,3,1,1]);
    console.log('PASS',width,'逐份计划、未选传零、原值回显和版本更正');

    await $('[data-sect=new]').click();await $('#btnNewCu').click();await $('#ncName').fill('陈老师');
    await $('#ncCo').fill('隔离测试中心');await $('#ncSave').click();await $('#pkName').getByText('陈老师').waitFor();
    const customer=store.customers.find(c=>c.name==='陈老师' && c.company==='隔离测试中心');
    assert.ok(customer.pending && customer.code);
    const kit='10X 5端 v2+TCR+BCR',suffix='单细胞测序服务',serviceType=kit+suffix;
    const kitOptions=selector=>$(selector).evaluate(el=>Array.from(el.options).filter(o=>o.value).map(o=>[o.value,o.label]));
    const options=await kitOptions('#kit');assert.deepEqual(await kitOptions('#kit2'),options);
    for(const raw of ['分析服务','10X 3端 v4（GEMX）','华大3端',kit])assert.ok(options.some(([value])=>value===raw),raw);
    for(const [value,label] of options){
      assert.ok(!value.includes(suffix),value);assert.equal(label,value==='分析服务'?value:value+suffix);
    }
    await $('#kit').selectOption({label:serviceType});assert.equal(await $('#kit').inputValue(),kit);
    await $('#btnCopy:enabled').click();await $('#btnNextInvite').waitFor();
    const invite=new URL((await copied()).split('\n').at(-1)).searchParams;
    assert.equal(invite.get('code'),customer.code);assert.equal(invite.get('kit'),kit);
    assert.equal(last('invites').serviceName,kit);assert.equal(store.invites.find(i=>i.id===invite.get('invite')).serviceName,kit);
    await $('[data-mode=fill]').click();
    const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
    const yesterday=new Date(Date.now()-86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
    assert.equal(await $('#collect').inputValue(),today);assert.equal(await $('#send').inputValue(),today);
    await $('#collectRow').getByText('昨天').click();await $('#visitPick [data-v="上门"]').click();
    assert.equal(await $('#collect').inputValue(),yesterday);assert.equal(await $('#collect').isVisible(),true);
    assert.equal(await $('#send').inputValue(),'');assert.equal(await $('#visitDate').inputValue(),today);
    await $('#visitUp').getByText('昨天').click();await $('#visitPick [data-v="不上门"]').click();
    assert.equal(await $('#send').inputValue(),today);assert.equal(await $('#visitDate').inputValue(),'');
    await $('#visitDown').getByText('昨天').click();await $('#visitPick [data-v="上门"]').click();
    assert.equal(await $('#collect').inputValue(),yesterday);assert.equal(await $('#send').inputValue(),'');
    await $('#addr').fill('测试楼 101');
    await $('#visitUp').getByText('今天').click();await $('#typePick button').first().click();await $('#speciesPick button').first().click();
    await platform.selectOption('Illumina X plus');await $('#kit2').selectOption({label:serviceType});
    assert.deepEqual(await $('[data-part]').evaluateAll(list=>list.map(e=>e.value)),['100','10','10']);
    await $('#amt1').fill('25');await $('#unit1').selectOption('M');
    await $('#seqPick [data-v="不测序"]').click();await $('#seqPick [data-v="测序"]').click();
    assert.equal(await platform.inputValue(),'Illumina X plus');
    await $('#cnt').fill('3');const names=['甲-样本','乙-样本','丙-样本'];
    for(const [i,name] of names.entries())await $('#names input').nth(i).fill(name);
    await fits('文库与日期');await $('#btnSubmit').click();await $('#copyIntake').waitFor();
    const intake=store.intakes.at(-1);
    assert.equal(last('intake').kit,kit);assert.equal(intake.kit,kit);
    assert.equal(await $('#doneNo').innerText(),intake.no);assert.equal(intake.orderId,undefined);
    assert.deepEqual([intake.send,intake.collect,intake.visitDate,intake.platform,intake.model,intake.readlen],['',yesterday,today,'Illumina X plus','','150']);
    assert.deepEqual(intake.parts.map(p=>[p.name,p.amount,p.unit]),[['主库','100','G'],['TCR','25','M'],['BCR','10','G']]);
    await $('#copyIntake').click();const link=new URL(await copied());
    assert.equal(link.origin,origin);assert.deepEqual(Object.fromEntries(link.searchParams),{code:customer.code,intakeId:intake.id});
    assert.ok(!posts.some(r=>r.url().endsWith('/convert')));
    await $('#btnAgain').click();await $('#kit2').selectOption('分析服务');
    assert.equal(await platform.isVisible(),false);
    assert.equal(await $('#seqPick').isVisible(),false);assert.equal(await $('#amtRow').isVisible(),false);
    await $('#kit2').selectOption('10X 5端 v2');assert.equal(await $('#amtRow').isVisible(),true);
    await $('#kit2').selectOption('分析服务');await $('#typePick button').first().click();
    await $('#speciesPick button').first().click();await $('#names input').fill('纯分析');await $('#price2').fill('3400.67');
    await $('#btnSubmit').click();await $('#copyIntake').waitFor();const pure=store.intakes.at(-1);
    assert.equal(last('intake').kit,'分析服务');assert.equal(pure.kit,'分析服务');
    assert.deepEqual([pure.seq,pure.model,pure.platform,pure.addr,pure.visitDate,pure.parts],[false,'','','','',[]]);
    await $('[data-sect=orders]').click();await $('[data-scope=invites]').click();await refresh();
    const pending=$('.invite-row').filter({hasText:customer.name});assert.equal(await pending.count(),3);await fits('待转单');
    await change('周明远');await $('[data-scope=invites]').click();assert.equal(await pending.count(),0);
    await change('许嘉宁');await $('[data-scope=invites]').click();
    await pending.filter({hasText:intake.no}).locator('[data-copy-intake]').click();assert.equal(await copied(),link.href);
    const customerPage=await context.newPage();
    async function confirm(it){
      await pending.filter({hasText:it.no}).locator('[data-copy-intake]').click();await customerPage.goto(await copied());
      await customerPage.locator('#cfOk').waitFor();const text=await customerPage.locator('#pager').innerText();
      assert.ok(text.includes(it.names[0]));assert.doesNotMatch(text,/3400\.67|3,400\.67/);
      const [res]=await Promise.all([customerPage.waitForResponse(origin+'/customer/api/intake/confirm'),customerPage.locator('#cfOk').click()]);
      const result=await res.json();assert.ok(result.orderId);await refresh();assert.equal(await pending.filter({hasText:it.no}).count(),0);
      return result;
    }
    const main=await confirm(intake),analysis=await confirm(pure);await customerPage.close();
    assert.equal(await pending.count(),1);await $('[data-scope=all]').click();
    const pureRow=$('#ord-'+analysis.orderId),parent=$('#ord-'+main.orderId);
    assert.equal(await pureRow.locator('[data-act=plan],[data-act=add],[data-act=quote]').count(),0);
    assert.match(await pureRow.innerText(),/无上机环节/);
    const missing=async labels=>{
      const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/sign-link')),pureRow.locator('[data-act=sign]').click()]);
      assert.equal(response.status(),409);
      const hint=$('#toast.on.bad').filter({hasText:'签署前请补齐：'+labels+'。'});await hint.waitFor();
      const text=await hint.innerText();
      assert.equal(text.includes('我的签名'),labels.includes('销售'));
      assert.equal(text.includes('请联系内勤'),labels.includes('公司电子章'));
      assert.ok(!store.orders.find(o=>o.id===analysis.orderId).sign?.draft);
    };
    await missing('销售签名、销售电话、公司电子章');
    assert.equal(await parent.locator('[data-act=sign],[data-act=items]').count(),0);
    const unplanned=(await api('/sales/api/orders')).orders.find(o=>o.id===main.orderId);
    assert.equal(unplanned.loadJudge.total,0);assert.deepEqual(unplanned.loadJudge.missing,[]);assert.equal(unplanned.canIssueProject,false);
    const premature=/缺少结果|0\/0|上机结果|计费数量|上机核对/;
    assert.doesNotMatch(await parent.innerText(),premature);await parent.locator('.ord-no').click();
    assert.equal(await detailPlatform.innerText(),'Illumina X plus · PE150');
    assert.doesNotMatch(await $('#detailBody').innerText(),premature);await page.keyboard.press('Escape');
    await parent.getByText('补单价').click();
    const quote=$('.planbox'),quoteText=await quote.innerText();assert.doesNotMatch(quoteText,premature);
    assert.ok(quoteText.includes(serviceType) || await quote.locator('input[readonly]:visible,textarea[readonly]:visible')
      .evaluateAll((fields,name)=>fields.some(f=>f.value===name),serviceType),quoteText);
    assert.deepEqual(await quote.locator('input:read-write,textarea:read-write,select:enabled,[contenteditable=true]')
      .evaluateAll(fields=>fields.map(f=>f.id)),['quotePrice']);
    await fits('只读服务名称与补单价');
    assert.equal(await $('#quoteReason').count(),0);await $('#quotePrice').fill('0');await $('#quoteSave').click();
    assert.match(await $('#quoteError').innerText(),/请核对单价/);await $('#quotePrice').fill('150.25');await $('#quoteSave').click();
    await $('#quoteSave').waitFor({state:'detached'});await refresh();assert.equal(await parent.locator('[data-act=quote]').count(),0);
    assert.deepEqual(last('confirm-quote'),{orderNo:main.orderNo,unitPrice:'150.25'});
    console.log('PASS',width,'临时档、发单与代填保留试剂盒原值、核对直链、隔离与转单、上门和分库、只补单价、纯分析与缺签章拦截');

    // Prepare a separate fixture with four runs across three source samples, one failed.
    const {state}=await api('/lab/api/state'),lab=state.ORDERS.find(o=>o.sourceOrderId===main.orderId);
    const {next}=planRuns(state,lab,names.map((name,i)=>({name,execCount:i===0?2:1})),null,{name:'许嘉宁'});
    const withPlan=(initialStore=store)=>launch({initialStore,initialLab:next,initialRegister:{dataset:'local-catalogue',revision:0,data:{status:{},g:{},total:{},extra:[]}}});
    await withPlan();
    assert.match(await parent.innerText(),/上机结果 0\/4 份.*缺少结果：甲-样本-1/s);
    assert.equal(await parent.locator('[data-act=sign],[data-act=items]').count(),0);
    next.SAMPLES.filter(s=>s.oid===lab.id).forEach((s,i)=>{
      s.st.load={state:'已提交'};next.D[s.id].load={qc2:i===3?'不合格':'合格'};
    });
    await withPlan();
    await parent.locator('[data-act=sign]').waitFor();assert.match(await parent.innerText(),/上机结果 4\/4 份.*计费数量 3 份/s);
    assert.doesNotMatch(await parent.innerText(),/缺少结果|拆分价款/);
    assert.equal(await parent.locator('[data-act=items]').count(),0);
    await parent.locator('.ord-no').click();assert.doesNotMatch(await $('#orderDetail').innerText(),/拆分价款/);
    assert.equal(await $('#detailActions [data-act=items]').count(),0);await page.keyboard.press('Escape');
    const mark='data:image/png;base64,'+(await sharp({create:{width:32,height:16,channels:3,background:'#434343'}}).png().toBuffer()).toString('base64');
    const profile=async (signature,phone)=>{
      const {sellerId,revision}=await api('/sales/api/my-signature');
      await api('/sales/api/my-signature',{sellerId,revision,signature,phone});
    };
    const phone='020-00000000';
    await profile(mark,phone);await missing('公司电子章');
    await api('/staff/api/templates',{key:'companySeal',value:mark,revision:0});
    await profile('',phone);await missing('销售签名');
    await profile(mark,'');await missing('销售电话');await profile(mark,phone);
    const original=()=>store.orders.find(o=>o.id===main.orderId);
    const issue=async id=>{
      await $('#ord-'+id+' [data-act=sign]').click();await $('#sfCopy:enabled').waitFor();await $('#sfCopy').click();await refresh();
      assert.match(await copied(),/\/customer\/\?sign=[a-f0-9]{64}$/);
      return store.orders.find(o=>o.id===id).sign.draft;
    };
    const pureDraft=await issue(analysis.orderId);
    assert.deepEqual([pureDraft.serviceType,pureDraft.kit,pureDraft.total],['分析服务','分析服务',3400.67]);
    const legacyStore=structuredClone(store);
    const snapshot=structuredClone(await issue(main.orderId));
    const mainLink=(await copied()).split('\n').at(-1);
    assert.deepEqual([snapshot.serviceType,snapshot.kit],[serviceType,kit]);assert.equal(original().data.kit,kit);
    assert.deepEqual([snapshot.unitPrice,snapshot.quantity,snapshot.total],[150.25,3,450.75]);
    assert.ok(!posts.some(r=>r.url().endsWith('/service-items')));
    assert.equal(await parent.locator('[data-act=quote],[data-act=items]').count(),0);
    console.log('PASS',width,'无计划不报缺项、已有计划待结果、主单无拆价入口、按合格数量直接签发');
    const add=async kind=>{
      if(await $('#resetOrders').isVisible())await $('#resetOrders').click();
      await parent.locator('.ord-no').click();await $('#detailActions [data-act=add]').click();
      await $(`[data-kind=${kind}]`).click();
    };
    const counts=async()=>[Number(await $('#allCount').innerText()),Number(await $('#pendingCount').innerText())];
    const beforeAnalysis=await counts();
    await add('analysis');assert.equal(await $('[data-pick-sample]').count(),3);
    await $('[data-pick-sample]').first().check();await $('[data-pick-sample]').nth(1).check();await $('#addPrice').fill('35.50');
    assert.equal(await $('#addQuantity').inputValue(),'2 份');await fits('分析');
    const fx=await submit('add-service');assert.equal(last('add-service').sampleIds.length,2);
    const family=$(`.ord-family[data-parent="${main.orderId}"]`),child=family.locator('#ord-'+fx.orderId);
    assert.equal(await $('#orderQuery').inputValue(),fx.orderNo);assert.deepEqual(await counts(),beforeAnalysis);
    assert.equal(await family.locator('.ord-origin .ord-no').innerText(),main.orderNo);
    assert.equal(await child.locator('[data-act=add]').count(),0);assert.match(await child.innerText(),/追加分析/);
    await $('#orderQuery').fill('陈老师 追加分析');assert.deepEqual(await $('.ord .ord-no').allTextContents(),[fx.orderNo]);
    await family.locator('.ord-origin .ord-no').click();assert.ok((await $('#detailBody').innerText()).includes(main.orderNo));
    await page.keyboard.press('Escape');await $('#resetOrders').click();
    assert.deepEqual(await family.locator('.ord .ord-no').allTextContents(),[main.orderNo,fx.orderNo]);
    assert.equal(await $('#ordList > .ord-analysis').count(),0);await fits('分析子行');
    await $('[data-scope=todo]').click();await $('#orderQuery').fill(main.orderNo);
    assert.equal(await $('#orderMatches').innerText(),'找到 1 笔订单');assert.equal(await family.locator('.ord').count(),2);
    await $('#orderStage').selectOption('待发起签认');assert.equal(await parent.count(),0);
    assert.equal(await child.locator('[data-act=sign]').count(),1);await fits('仅命中分析子行');
    assert.equal((await issue(fx.orderId)).total,71);await $('[data-scope=all]').click();await $('#resetOrders').click();
    const childLink=(await copied()).split('\n').at(-1),writesBeforeResend=posts.length;
    assert.notEqual(childLink,mainLink);
    for(const [row,link] of [[parent,mainLink],[child,childLink]]){
      const resend=row.locator('[data-act=sign]');
      assert.equal(await resend.innerText(),'重发确认单');
      await resend.click();await $('#sfCopy:enabled').waitFor();
      assert.equal((await $('#sfTxt').inputValue()).split('\n').at(-1),link);
      await $('#sfClose').click();
    }
    assert.equal(posts.length,writesBeforeResend);
    assert.deepEqual(await counts(),beforeAnalysis);
    console.log('PASS',width,'分析挂原单、主子行独立筛选与签发、订单及待办按原单计数');
    await add('extra');
    const {serviceSamples}=(await api('/sales/api/orders')).orders.find(o=>o.id===main.orderId);
    const refs=await $('#addSamples .check-sample small').allTextContents();
    const idByRef=new Map(serviceSamples.map(s=>[s.ref,s.id]));
    assert.equal(idByRef.size,serviceSamples.length);
    assert.equal(await $('[data-pick-sample]').count(),serviceSamples.length);
    assert.deepEqual([...refs].sort(),[...idByRef.keys()].sort());
    await $('[data-pick-sample]').first().check();await $('[data-pick-sample]').nth(1).check();await $('#addUnit').selectOption('M');
    await $('[data-amount]').first().fill('10.25');await $('#addPrice').fill('4');await $('#pbOk').click();
    assert.match(await $('.entry-error').innerText(),/各编号/);await $('[data-amount]').nth(1).fill('12.75');await fits('加测');
    const jc=await submit('add-service');assert.deepEqual(last('add-service').amounts.map(i=>i.quantity),[10.25,12.75]);
    assert.deepEqual(last('add-service').amounts.map(i=>i.id),refs.slice(0,2).map(ref=>idByRef.get(ref)));
    assert.equal(await $('#ordList > #ord-'+jc.orderId).count(),1);assert.equal((await counts())[0],beforeAnalysis[0]+1);
    assert.equal(last('add-service').unit,'M');assert.equal((await issue(jc.orderId)).total,92);
    const count=store.orders.length;await add('makeup');await $('[data-pick-sample]').first().check();
    await $('[data-amount]').first().fill('10');assert.equal(await $('#addPrice').isVisible(),false);
    await $('#addRemark').fill('<b id="raw">补足</b>');assert.ok((await submit('add-service')).recorded);
    assert.equal(last('add-service').unitPrice,0);assert.equal(store.orders.length,count);
    assert.equal(original().additions.length,3);assert.deepEqual(original().sign.draft,snapshot);
    await parent.locator('.ord-no').click();assert.equal(await $('.addition').count(),3);assert.equal(await $('#raw').count(),0);
    assert.match(await $('#detailBody').innerText(),/分析服务.*收费加测.*10\.25M.*12\.75M.*免费补测/s);await fits('追加记录');
    console.log('PASS',width,'已发冻结、同源去重、加测逐编号、独立签发、补测零收费');

    // Restore an unissued order with pre-existing lines, independent of the standard quote flow.
    const legacyItems=[{category:'实验',serviceType:'原建库服务',quantity:3,unitPrice:100,total:300},
      {category:'测序',serviceType:'原测序服务',quantity:8.5,unit:'G',unitPrice:30,total:255}];
    legacyStore.orders.find(o=>o.id===main.orderId).serviceItems=legacyItems;
    await withPlan(legacyStore);
    const legacyDraft=await issue(main.orderId);
    assert.deepEqual(legacyDraft.items,legacyItems);assert.equal(legacyDraft.total,555);
    assert.deepEqual(original().serviceItems,legacyItems);
    assert.deepEqual(errors,[]);console.log('PASS',width,'历史分项名称、数量、单价与金额原样签发');
  }finally{
    await context.close();
    for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  }
}
try{for(const width of [1366,375,320])await run(width);}finally{await browser.close();}
