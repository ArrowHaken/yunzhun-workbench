import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo,monthlyFixtures} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const directoryOnly=process.argv.includes('--directory-only');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{
  for(const width of [1366,375]){
    const mobile=width<860;
    let store=monthlyFixtures();
    store.seals={companySeal:'保留原公章'};
    store.customers.push({id:'C04',name:'陈老师',code:'OTHER001',company:'示例单位一',phones:['13511112222']},
      {id:'T1',name:'待审客户',code:'TEMP0001',company:'现场单位',pending:true,createdBy:'销售甲',pendingAt:'2026-12-05'});
    const original=structuredClone(store);
    const server=demo({monthly:true,persistence:{readStore:()=>store,writeStore:s=>{store=s;},serial:fn=>fn()}}).listen(0,'127.0.0.1');
    await once(server,'listening');
    assert.notEqual(server.address().port,8751);
    const base='http://127.0.0.1:'+server.address().port+'/staff/';
    const page=await browser.newPage({viewport:{width,height:mobile?812:900},hasTouch:mobile,locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
    const errors=[],el=selector=>page.locator(selector);
    page.setDefaultTimeout(3500);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(r.url().includes('/api/seals'))errors.push('内勤不应读写签章管理接口');});
    page.on('dialog',dialog=>{if(new URL(page.url()).hash==='#customers')errors.push(dialog.message());return dialog.accept();});
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copied=value;}}}));
    async function shot(name){
      if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/${name}-${width}.png`,animations:'disabled'});
      const bad=await page.evaluate(()=>['html','#view','.dir-main','.dir-rail','.dir-tools','.dir-inline','.dir-fields','.dir-section','.cm-bar','.modal-b'].flatMap(s=>
        [...document.querySelectorAll(s)].filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[s,e.scrollWidth,e.clientWidth])));
      assert.deepEqual(bad,[],name+' 横向溢出');assert.deepEqual(errors,[]);
    }
    const selected=async value=>el('.dir-item[aria-current] b').filter({hasText:value}).waitFor();
    const save=async selector=>{await el(selector).click();await el('#modal.on').waitFor({state:'detached'});};
    const saveInline=async selector=>{
      assert.equal(await el('#modal.on,[role="dialog"]:visible').count(),0);
      await el('#dirEditor '+selector).click();await el('#dirEditor').waitFor({state:'detached'});
      assert.equal(new URL(page.url()).hash,'#customers');assert.deepEqual(errors,[]);
    };
    const startInline=async (selector,input)=>{
      const trigger=el(selector),length=await page.evaluate(()=>history.length);
      await trigger.click();await el('#dirEditor '+input).waitFor();
      assert.equal(await page.evaluate(()=>document.activeElement.id),input.slice(1));
      assert.ok(await trigger.evaluate(b=>b.closest('.dir-heading,.dir-section,.dir-row').nextElementSibling.id==='dirEditor'));
      assert.equal(await page.evaluate(()=>history.length),length);assert.equal(await el('#modal.on,[role="dialog"]:visible').count(),0);
    };
    try{
      await page.goto(base+'#seals');await el('[data-view="project"].on').waitFor();
      assert.equal(new URL(page.url()).hash,'#project');assert.equal(await el('[data-view="seals"]').count(),0);
      await el('[data-view="customers"]').click();await el('#cuQ').waitFor();
      assert.equal(await el('.dir-rail [data-unit]').count(),4);assert.equal(await el('.dir-layout table').count(),0);
      await shot('directory');
      await el('.dir-rail [data-unit="C01"]').click();await selected('示例单位一');
      assert.equal(await el('.dir-item[aria-current] + .dir-main').count(),mobile?1:0);
      assert.equal(await el('.dir-layout').getByText('示例单位一',{exact:true}).count(),1);
      assert.equal(await el('.dir-team h4').innerText(),'第一组');
      await el('.dir-main [data-person="C04"]').waitFor();await shot('unit');
      assert.equal(await el('.dir-main [data-person]').count(),2);
      assert.equal(await el('.dir-team [data-person="C01"]').count(),1);
      assert.equal(await el('.dir-team [data-person="C04"]').count(),0);
      await el('.dir-main [data-person="C01"]').click();await el('.dir-person').waitFor();
      assert.equal(await el('.dir-main [data-person]').count(),2);
      assert.doesNotMatch(await el('.dir-person').innerText(),/示例单位一|第一组/);
      assert.equal(await el('.dir-main [data-order]').count(),0);
      assert.doesNotMatch(await el('.dir-main').innerText(),/往来订单|\d+ 单/);
      await el('[data-copy="DEMO01"]').click();assert.equal(await page.evaluate(()=>window.copied),'DEMO01');
      assert.equal(new URL(await el('.dir-main a').getAttribute('href')).searchParams.get('code'),'DEMO01');
      await el('[data-person="C01"]').click();assert.equal(await el('.dir-person').count(),0);
      await el('#dirStatus').selectOption('ungrouped');
      assert.equal(await el('[data-person="C01"]').count(),0);assert.ok(await el('[data-person="C04"]').isVisible());
      await el('#dirStatus').selectOption('');
      await el('#cuQ').fill('OTHER001');await el('[data-person="C04"]:visible').first().waitFor();
      assert.equal(await el('[data-person="C01"]:visible').count(),0);
      await el('.directory-tabs a[href="#customers/partners"]').click();await el('#partnerSearch').fill('乙');
      await el('.directory-tabs a[href="#customers"]').click();assert.equal(await el('#cuQ').inputValue(),'OTHER001');
      await el('.directory-tabs a[href="#customers/partners"]').click();assert.equal(await el('#partnerSearch').inputValue(),'乙');
      await el('.directory-tabs a[href="#customers"]').click();await el('#cuQ').fill('');
      await el('#dirStatus').selectOption('pending');await startInline('[data-reviewcu="T1"]','#rvName');
      await el('#rvCo').fill('示例单位一');await el('#rvGroup').selectOption('demo-group-C01');await saveInline('#mOk');
      await el('.dir-team [data-person="T1"]').waitFor();assert.equal(store.customers.find(c=>c.id==='T1').pending,false);
      await el('#bNewCo2').click();await el('#cName').fill('新合作单位');await el('#cTax').fill('TAX2026');
      await el('#cAddr').fill('送样地址甲');await el('#phones input').fill('13900001234');await saveInline('#mSave');await selected('新合作单位');
      await el('.dir-main summary').click();assert.match(await el('.dir-profile').innerText(),/13900001234[\s\S]*TAX2026[\s\S]*送样地址甲/);
      await startInline('[data-addg]','#gName');await el('#gName').fill('样本组');await el('#gLead').fill('负责人甲');
      assert.doesNotMatch(await el('#dirEditor').innerText(),/新合作单位|所属单位/);
      await shot('group-form');await saveInline('#gSave');await selected('新合作单位');
      const unitId=store.companies.find(c=>c.name==='新合作单位').id,group=store.groups.find(g=>g.name==='样本组');
      assert.equal(group.companyId,unitId);assert.match(await el('.dir-team h4').innerText(),/样本组.*负责人甲/);
      const groupAdd='.dir-team [data-addcu2]',directAdd='.dir-heading [data-addcu2]';
      await startInline(groupAdd,'#cuName');assert.equal(await el('#cuCo').inputValue(),'新合作单位');
      assert.equal(await el('#cuGroup').inputValue(),group.id);assert.equal(await el('#cuGroup option').count(),2);
      assert.equal(await el('#cuCompanyField:visible,#cuGroupField:visible,#cuUnit:visible').count(),0);
      assert.doesNotMatch(await el('#dirEditor').innerText(),/所属单位|组别|样本组|新合作单位/);
      await el('#cuName').fill('新增老师');await el('#cuPhone').fill('123');await el('#mSave').click();
      await el('#dirError').filter({hasText:'联系电话'}).waitFor();assert.equal(await el('#cuName').inputValue(),'新增老师');
      await el('#cuPhone').fill('13900001111');await el('#cuNote').fill('组内备注');await shot('customer-form');await saveInline('#mSave');
      const member=store.customers.find(c=>c.name==='新增老师');
      assert.equal(member.groupId,group.id);assert.equal(member.companyId,unitId);assert.equal(member.note,'组内备注');
      assert.equal(await el('.dir-team [data-person]').innerText().then(t=>t.includes('新增老师')),true);
      assert.equal(await el('.dir-person').count(),0);await selected('新合作单位');
      await startInline(directAdd,'#cuName');assert.equal(await el('#cuGroup').inputValue(),'');
      await el('#cuName').fill('取消示例');await el(groupAdd).click();
      assert.equal(await el('#cuName').inputValue(),'取消示例');assert.ok(await el('#dirError').isVisible());
      if(mobile){
        await page.setViewportSize({width:930,height:730});await el('.dir-rail + .dir-main #cuName').waitFor();
        await page.setViewportSize({width,height:812});await el('.dir-item[aria-current] + .dir-main #cuName').waitFor();
        assert.equal(await el('#cuName').inputValue(),'取消示例');
      }
      await el('#cuName').press('Escape');assert.equal(await el('#dirEditor').count(),0);
      assert.ok(await el(directAdd).evaluate(b=>document.activeElement===b));assert.ok(!store.customers.some(c=>c.name==='取消示例'));
      await startInline(directAdd,'#cuName');await el('#cuName').fill('直属客户');await shot('direct-form');await saveInline('#mSave');
      const direct=store.customers.find(c=>c.name==='直属客户');assert.equal(direct.companyId,unitId);assert.equal(direct.groupId,'');
      await el('.dir-main > .dir-row [data-person]').filter({hasText:'直属客户'}).waitFor();
      assert.equal(await el('.dir-person').count(),0);assert.equal(await el('.dir-team [data-person]').count(),1);
      await startInline('.dir-team [data-editcu]','#cuName');await el('#cuGroup').selectOption('');await el('#cuNote').fill('直达客户');
      await shot('edit-customer');await saveInline('#mSave');assert.equal(await el('.dir-team [data-person]').count(),0);
      await el('.dir-main > .dir-row [data-person]').filter({hasText:'新增老师'}).click();
      await el('.dir-person .dir-profile').filter({hasText:'直达客户'}).waitFor();
      await startInline('[data-editg]','#gName');await el('#gName').fill('新组名');await saveInline('#gSave');
      await el('.dir-team h4').filter({hasText:'新组名'}).waitFor();
      await el('#bNewCu').click();await el('#cuPersonal').click();assert.equal(await el('#cuGroup').isVisible(),false);
      await el('#cuName').fill('个人客户甲');await saveInline('#mSave');await selected('个人客户甲');
      assert.equal(store.companies.find(c=>c.name==='个人客户甲').kind,'personal');assert.equal(await el('[data-addg]').count(),0);
      await el('[data-kind="personal"]').click();assert.equal(await el('.dir-item').count(),1);await el('.dir-item').click();
      await el('.dir-person [data-copy]').first().waitFor();assert.equal(await el('.dir-team,[data-addcu2]').count(),0);
      await shot('personal');assert.deepEqual(store.seals,original.seals);assert.deepEqual(store.orders,original.orders);
      assert.deepEqual(store.commissionReviews,original.commissionReviews);assert.deepEqual(store.commissionLocks,original.commissionLocks);

      if(!directoryOnly){
        const main=store.orders[0],started=main.actualStartedAt;
        const row=el('.cm-lines tbody tr').filter({hasText:main.no});
        const ledger=async()=>{
          const res=await page.request.get(base+'api/settlement/commissions');assert.ok(res.ok());
          return (await res.json()).items;
        };
        delete main.actualStartedAt;
        await el('[data-view="commissions"]').click();await el('.cm-lines').waitFor();
        assert.ok(!(await ledger()).some(r=>r.no===main.no));assert.equal(await row.count(),0);
        assert.doesNotMatch(await el('#view').innerText(),/待入库|待核算|sales-demo|实际开工日|计算口径与月结规则|手工补录/);
        assert.equal(await el('[data-cm-pick]').count(),3);assert.match(await el('#view .summary').innerText(),/2,520\.00/);
        assert.equal(await el('#cmMonth,#cmRules,.cm-step').count(),0);
        assert.equal(await el('[data-cm-pay]').count(),1);await shot('commissions');
        await el('[data-cm-state="blocked"]').click();assert.equal(await el('.cm-lines tbody tr').count(),0);

        main.actualStartedAt=started;
        store.customers[1].pending=true;
        await el('#cmRefresh').click();await el('.cm-reason').filter({hasText:'客户档案待核对'}).waitFor();
        assert.equal(await el('[data-cm-pick]').count(),0);assert.doesNotMatch(await el('#view .summary').innerText(),/待核算/);
        assert.match(await el('.cm-lines .cm-amount').innerText(),/1,400\.00/);
        delete store.customers[1].pending;
        await el('#cmRefresh').click();await el('#cmClear').click();await el('[data-cm-pick]').first().waitFor();
        assert.equal(await el('[data-cm-pick]').count(),4);assert.match(await el('#view .summary').innerText(),/4,620\.00/);
        await row.locator('[data-cm-proof]').click();
        const proof=await el('#modal').innerText();assert.ok(proof.includes(main.no) && proof.includes(started));
        assert.match(proof,/收样入库日[\s\S]*2,100\.00/);await shot('proof');await el('#mX').click();
        await row.locator('[data-cm-pick]').check();await el('#cmHold').click();await el('#cmReason').fill('核对银行回单');await save('#cmSubmit');
        await el('[data-cm-release]').waitFor();assert.equal(await el('.cm-reason').innerText(),'核对银行回单');
        await el('[data-cm-release]').click();await save('#cmSubmit');await page.waitForFunction(()=>document.querySelectorAll('[data-cm-pick]').length===4);
        await el('#cmAll').check();assert.equal(await el('#cmAllPay').isDisabled(),true);
        await el('#cmApprove').click();assert.match(await el('#moneyForm').innerText(),/20,000\.00[\s\S]*4,320\.00/);
        await save('#cmSubmit');await el('#cmMonths summary').click();assert.equal(store.advanceDeductions.length,2);
        await el('[data-cm-lock="2026-12"]').click();await save('#cmSubmit');await el('#cmMonths summary').click();
        assert.equal(await el('.cm-month .confirmed').count(),2);assert.equal(await el('[data-cm-pay]').count(),5);
        assert.equal(await el('#cmAll,[data-cm-lock]').count(),0);assert.ok(store.commissionLocks['2026-12']);
        const report=await page.request.get(base+'api/settlement/commissions/2026-12.xlsx');assert.ok(report.ok());
        assert.equal((await report.body()).subarray(0,2).toString(),'PK');assert.deepEqual(errors,[]);
        await row.locator('[data-cm-pay]').check();await el('#cmPay').click();await el('#cmReason').fill('入库后发放');
        await save('#cmSubmit');await el('[data-cm-state="paid"]').click();await row.locator('.cm-state.paid').waitFor();
        const paid=(await ledger()).filter(r=>r.paidAt);
        assert.deepEqual(paid.map(r=>r.no),[main.no]);assert.equal(paid[0].payNote,'入库后发放');
        assert.equal(await el('[data-cm-pay]').count(),0);assert.deepEqual(errors,[]);
      }

      store.customers.push({id:'CA',name:'甲老师',company:'同名单位',companyId:'UA',groupName:'甲组'},
        {id:'CB',name:'乙老师',company:'同名单位',companyId:'UB',groupName:'乙组'},
        {id:'CO',name:'未指定老师',company:'同名单位'});
      await page.goto(base+'?duplicate#customers');await el('#dirStatus').selectOption('orphan');
      await selected('未归单位');assert.equal(await el('[data-person="CO"]').count(),1);
      assert.equal(await el('[data-addg],[data-addcu2]').count(),0);await el('#dirStatus').selectOption('');
      await el('.dir-rail [data-unit="UB"]').click();await selected('同名单位');
      assert.equal(await el('.dir-team h4').innerText(),'乙组');
      await startInline(groupAdd,'#cuName');assert.equal(await el('#cuGroup option').count(),2);
      assert.equal(await el('#cuGroup option').last().innerText(),'乙组');await el('#cuName').fill('同名归属验证');await saveInline('#mSave');
      const added=store.customers.at(-1);assert.equal(added.companyId,'UB');assert.equal(added.groupId,'demo-group-CB');
      await startInline('[data-addg]','#gName');await el('#gName').fill('乙单位新组');await saveInline('#gSave');
      assert.equal(store.groups.at(-1).companyId,'UB');
      await startInline(directAdd,'#cuName');await el('#cuName').fill('旧版本不可写入');
      const revision=store.directoryRevision;
      const concurrent=await page.request.post(base+'api/groups',{headers:{'X-Directory-Revision':String(revision)},data:{name:'另一人新组',companyId:'UB'}});
      assert.ok(concurrent.ok());await el('#mSave').click();await el('#dirError').filter({hasText:'档案已更新'}).waitFor();
      assert.equal(await el('#cuName').inputValue(),'旧版本不可写入');assert.equal(store.directoryRevision,revision+1);
      assert.ok(!store.customers.some(c=>c.name==='旧版本不可写入'));await el('#mCancel').click();
      await page.route('**/api/groups',route=>route.fulfill({status:403,json:{ok:false,error:'没有档案写入权限'}}),{times:1});
      await startInline('[data-addg]','#gName');await el('#gName').fill('无权新增');await el('#gSave').click();
      await el('#dirError').filter({hasText:'没有档案写入权限'}).waitFor();assert.equal(await el('#gName').inputValue(),'无权新增');
      assert.ok(!store.groups.some(g=>g.name==='无权新增'));await el('#mCancel').click();
      let writes=0;
      await page.route('**/api/companies',async route=>{
        if(route.request().method()!=='GET')writes++;
        await route.fulfill({json:{ok:true,companies:store.customers.map(c=>({id:c.id,name:c.company}))}});
      });
      await page.goto(base+'?legacy#customers');await el('#bNewCo2').click();await el('#cName').fill('旧预览不写入');
      await el('#mSave').click();await el('#dirError').filter({hasText:'尚未接入档案写入'}).waitFor();
      assert.equal(writes,0);assert.deepEqual(errors,[]);
      console.log(`PASS ${width} 档案行内增改、归属与冲突、临时审核、个人与合作方、权限`+(directoryOnly?'':'、未入库排除、恢复、审核、锁账、发放归档与导出'));
    }catch(e){
      console.error(width,errors,(await el('body').innerText()).slice(-720));throw e;
    }finally{await page.close();server.close();}
  }
}finally{await browser.close();}
