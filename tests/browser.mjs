import {createRequire} from 'node:module';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {demo} from './preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const problems=[];
const views=[
  ['lab-oa','实验工作台'],['gridsheet','云端共享表格'],['index-ledger','Index 台账'],
  ['outsource','外送表'],['staff-desk','内勤工作台'],['sales','销售端'],['customer-portal','客户页']
];
async function checkProjectAlignment(table){
  const misaligned=await table.evaluate(t=>Array.from(t.querySelectorAll('th,td,button,small'))
    .filter(e=>getComputedStyle(e).textAlign!=='center')
    .map(e=>[e.tagName,e.className,e.textContent]));
  assert.deepEqual(misaligned,[],'表头、数据、说明和按钮应统一居中');
}
async function check(name,page,fn){
  try { await fn(); console.log('PASS',name); }
  catch(e) {problems.push([name,String(e).slice(0,460),await page.locator('body').innerText().then(s=>s.slice(0,300))]);}
}
try {
  for (const width of [1366,375]) {
    const server=demo().listen(0,'127.0.0.1'); await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port;
    const ctx=await browser.newContext({viewport:{width,height:width>400?850:812},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
    const page=await ctx.newPage(); page.setDefaultTimeout(2800);
    const requests=[];
    page.on('pageerror',e=>problems.push([width,e.message,e.stack?.slice(0,200)]));
    page.on('request',r=>{if(r.method()!=='GET')requests.push([new URL(r.url()).pathname,r.postDataJSON()]);});
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{window.lastCopy=s;}}}));
    async function shot(name){
      if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/${name}-${width}.png`,animations:'disabled'});
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.ok(overflow<=1,'页面横向溢出 '+overflow);
    }
    const el=s=>page.locator(s), go=path=>page.goto(base+path);
    const current=()=>page.frameLocator('#stage iframe:not([hidden])');
    const selected=async id=>{
      assert.equal(new URL(page.url()).hash,'#/'+id);
      assert.equal(await el('#tabs [aria-selected=true]').getAttribute('id'),'tab-'+id);
      assert.equal(await el('#stage').getAttribute('aria-labelledby'),'tab-'+id);
      assert.equal(await el('#stage iframe:not([hidden])').count(),1);
    };
    const tab=async name=>{
      await el('#tabs').getByRole('tab',{name,exact:true}).click();
      await selected(views.find(([,label])=>label===name)[0]);
    };
    await check(`${width} 一级入口、直达刷新和跨页保留筛选`,page,async()=>{
      await go('/console/#/staff-desk');
      await selected('staff-desk');
      assert.equal(await el('[role=tablist]').count(),1);
      assert.equal(await el('#labTabs,#tab-lab').count(),0);
      const buttons=el('#tabs [role=tab]');
      assert.deepEqual(await buttons.evaluateAll(bs=>bs.map(b=>[b.id,b.innerText])),views.map(([id,name])=>['tab-'+id,name]));
      assert.ok(await el('#tabs').evaluate(t=>t.scrollWidth<=t.clientWidth+1 && t.scrollHeight<=t.clientHeight+1));
      assert.ok(await buttons.evaluateAll(bs=>bs.every(b=>b.clientWidth && b.clientHeight &&
        b.scrollWidth<=b.clientWidth+1 && b.scrollHeight<=b.clientHeight+1)),'一级入口文字须完整可见');
      if(width===375)assert.ok(await buttons.evaluateAll(bs=>bs[0].offsetTop<bs.at(-1).offsetTop),'窄屏入口须分行');
      await tab('实验工作台');
      await current().locator('tbody tr').first().waitFor();
      assert.equal(await el('#labTabs,#tab-lab').count(),0);
      await shot('lab');
      await current().getByRole('button',{name:'待核对'}).click();
      await current().getByRole('searchbox').fill('test-01');
      assert.equal(await current().locator('tbody tr').count(),1);
      await tab('云端共享表格');
      await current().locator('tbody tr').first().waitFor();
      await current().getByRole('searchbox').fill('TEST-01');
      const row=current().locator('tbody tr');
      assert.match(await row.innerText(),/待核对/);
      await current().getByRole('button',{name:'测序与加测'}).click();
      assert.match(await row.innerText(),/已登记/);
      await shot('sheet');
      await tab('Index 台账');
      await current().locator('#syncStatus').filter({hasText:'共享版本'}).waitFor();
      await current().locator('#q').fill('TEST-01');
      await current().getByRole('checkbox',{name:'选择 TEST-01'}).waitFor();
      await shot('index');
      await el('#tab-index-ledger').press('ArrowRight');
      await selected('outsource');
      assert.equal(await el('#tab-mail-archive').count(),0);
      await tab('Index 台账');
      assert.equal(await current().locator('#q').inputValue(),'TEST-01');
      await tab('实验工作台');
      assert.equal(await current().getByRole('searchbox').inputValue(),'test-01');
      assert.equal(await current().locator('[aria-pressed=true]').innerText(),'待核对');
      await page.keyboard.press('ArrowRight');
      await selected('gridsheet');
      assert.equal(await current().getByRole('searchbox').inputValue(),'TEST-01');
      assert.equal(await current().locator('[aria-pressed=true]').innerText(),'测序与加测');
      await current().getByRole('searchbox').fill('no-match');
      await current().getByRole('button',{name:'清除筛选'}).click();
      assert.equal(await row.count(),4);
      for(const [id,name] of views.slice(0,3)){
        await go('/console/#/'+id);
        await page.reload();
        await selected(id);
        await el(`#stage iframe.ready:not([hidden])[title="${name}"]`).waitFor();
        await current().getByRole('heading',{name,exact:true}).waitFor();
        assert.equal(await current().locator('html').evaluate(root=>root.scrollWidth<=root.clientWidth+1),true);
      }
      await tab('内勤工作台');
      assert.deepEqual(await buttons.allInnerTexts(),views.map(([,name])=>name));
      for(const area of ['lab','gridsheet']){
        const data=await (await fetch(base+'/'+area+'/api/records')).json();
        assert.deepEqual(Object.keys(data.rows[0]).sort(),['date','first','no','owner','ref','second']);
        assert.equal((await fetch(base+'/'+area+'/api/records',{method:'POST'})).status,405);
      }
    });
    await check(`${width} 工作台内跨页签往返不丢草稿`,page,async()=>{
      await go('/console/#/staff-desk');
      await current().locator('[data-projects]').first().waitFor();await shot('console');
      await tab('外送表');await current().locator('input[data-f="note"]').fill('切换页签保留内容');
      assert.ok(await current().locator('table').evaluate(t=>Array.from(t.querySelectorAll('th,td,input')).every(e=>getComputedStyle(e).textAlign==='center')));
      await tab('云端共享表格');await tab('Index 台账');await current().locator('#syncStatus').filter({hasText:'共享版本'}).waitFor();
      await tab('外送表');assert.equal(await current().locator('input[data-f="note"]').inputValue(),'切换页签保留内容');
      await current().locator('#btnSave').click();await current().locator('#saveText').filter({hasText:'已保存'}).waitFor();
      await tab('Index 台账');await current().locator('#syncStatus').waitFor();
      await tab('客户页');await current().locator('body[data-page="list"]').waitFor();
      assert.equal(await current().locator('#cfOk').count(),0);
      await tab('销售端');await current().locator('[data-n="销售甲"]').waitFor();
      await tab('内勤工作台');await current().locator('[data-projects]').first().waitFor();
      await page.goBack();await current().locator('[data-n="销售甲"]').waitFor();
      await selected('sales');
    });
    await check(`${width} 客户实欠优先，余额、代收与对账明细分开`,page,async()=>{
      const accounts=demo({accounts:true}).listen(0,'127.0.0.1');await once(accounts,'listening');
      try{
        await page.goto('http://127.0.0.1:'+accounts.address().port+'/staff/#summary');
        const balance=el('.account-balance'),title=balance.locator('h3');
        assert.equal(await title.textContent(),'3 位客户合计待付 12,600元');
        assert.equal(await el('.account-list th').count(),6);
        await checkProjectAlignment(el('.account-list table'));
        await el('#bookQ').fill('示例一');await el('#bookQ').press('ArrowLeft');await el('#bookQ').press('Backspace');
        assert.equal(await el('#bookQ').evaluate(input=>input.selectionStart),1);
        await el('#bookQ').clear();
        await el('#bookStatus').selectOption('due');assert.equal(await el('.account-list tbody tr').count(),3);
        const chen=el('.account-list tr').filter({has:el('[data-client="C01"]')});
        assert.equal(await chen.locator('td').nth(2).textContent(),'2,000.00');
        assert.equal(await chen.locator('.advance-state').textContent(),'待抵扣 3,000');
        await el('[data-client="C01"]').click();
        assert.equal(await el('#backAccounts').innerText(),'返回');
        assert.equal(await title.textContent(),'客户还需支付 2,000元');
        assert.equal(new URL(page.url()).hash,'#summary/client/C01');
        assert.equal(await balance.locator('p').textContent(),'订单金额 5,000 元，余额待抵扣 3,000 元');
        assert.doesNotMatch(await balance.innerText(),/应收|0\.00|可用余额/);
        assert.equal(await el('.account-orders th').count(),5);await shot('due');
        await el('#accountAudit').click();assert.equal(await el('#accountAudit').getAttribute('aria-expanded'),'true');
        assert.match(await el('.balance-facts').textContent(),/客户余额（含待抵扣）3,000\.00 元可用余额0\.00 元/);
        assert.equal(await el('.account-orders th').count(),11);await shot('account-audit');
        await el('#accountProjects').click();
        assert.equal(await el('#backSummary').innerText(),'返回');
        assert.match(await el('.summary-projects').innerText(),/待抵扣 3,000\.00/);
        await el('#backSummary').click();await el('#accountProjects').waitFor();
        assert.equal(await el('#accountAudit').getAttribute('aria-expanded'),'true');
        assert.equal(await el('#accountProjects').evaluate(b=>b===document.activeElement),true);
        await el('#accountAudit').focus();
        await page.keyboard.press('Enter');assert.equal(await el('.balance-facts').count(),0);
        await el('#backAccounts').click();assert.equal(await el('#bookStatus').inputValue(),'due');
        await el('#bookClear').click();await el('[data-client="C06"]').click();
        assert.equal(await title.textContent(),'客户无需再付');
        assert.match(await balance.innerText(),/余额待抵扣 4,000 元，可用余额 2,000 元/);
        await el('#backAccounts').click();await el('[data-client="C04"]').click();
        assert.equal(await title.textContent(),'客户已结清');assert.match(await balance.innerText(),/代收方待转回 4,600 元/);
        await el('[data-transfer]').waitFor();await el('#accountAudit').click();
        assert.match(await el('.balance-facts').textContent(),/云准实收8,000\.00 元/);
        await page.reload();assert.equal(await title.textContent(),'客户已结清');
        assert.ok(await el('.account-path').getByText('许老师').isVisible());
        assert.equal(await el('#accountAudit').getAttribute('aria-expanded'),'false');
      }finally{accounts.close();}
    });
    if(width===1366)await check('项目表长名称换行，固定列不遮挡计价和相邻金额',page,async()=>{
      const original=page.viewportSize();
      try{
        await page.setViewportSize({width:738,height:683});
        await go('/staff/#project');await el('.project-cash').waitFor();
        const example={sales:'测试销售',lab:'示例实验室',serviceType:'10X 3端 v4（GEMX）单细胞测序服务'};
        await page.route('**/staff/api/settlement',async route=>{
          const response=await route.fetch(),json=await response.json();
          Object.assign(json.rows[0],example);
          await route.fulfill({response,json});
        },{times:1});
        await el('#showServiceFields').check();
        const table=el('table.pjt');await table.waitFor();
        for(const value of Object.values(example)){
          const td=table.getByRole('cell',{name:value,exact:true});
          assert.ok(await td.evaluate(c=>c.scrollWidth<=c.clientWidth+1 && c.scrollHeight<=c.clientHeight+1),value);
        }
        await el('.pj-sections').getByText('服务计价').click();
        await checkProjectAlignment(table);
        assert.ok(await table.locator('tbody tr').first().evaluate(row=>{
          const bounds=s=>row.querySelector(s).getBoundingClientRect();
          return bounds('.service').left>=bounds('.order').right-1 && bounds('.receivable').right<=bounds('.cact').left+1;
        }));
        for(const desktopWidth of [1199,1280,1440]){
          await page.setViewportSize({width:desktopWidth,height:730});
          await el('.pj-sections').getByText('服务计价').click();
          assert.ok(await table.locator('tr').evaluateAll(rows=>rows.every(row=>{
            const end=row.querySelector('.receivable').nextElementSibling.nextElementSibling;
            return Math.abs(end.getBoundingClientRect().right-row.querySelector('.cact').getBoundingClientRect().left)<=1;
          })),`切到计价后，${desktopWidth}px 的操作列不应遮挡相邻金额`);
        }
      }finally{await page.setViewportSize(original);}
    });
    await check(`${width} 总表停留原分组，客户、项目和原单逐级返回`,page,async()=>{
      await go('/staff/#summary'); await el('[data-projects]').first().waitFor();
      assert.equal(await el('.bookscroll tbody tr').count(),3);
      assert.deepEqual(await el('#top [data-post]').allTextContents(),['开票','记回款']);
      assert.ok(await el('#openInvoiceImport').isVisible());
      assert.equal(await el('[data-post="advance"]').count(),0);
      assert.match(await el('.bookscroll tbody').innerText(),/18,000\.00/);
      await shot('summary');
      await el('#accountAudit').click();assert.match(await el('.bookscroll tbody').innerText(),/5,000\.00/);
      await el('#bookQ').fill('林老师');
      assert.equal(await el('.account-list tbody tr').count(),2);
      const second=el('.account-list tr').filter({has:el('[data-client="C02"]')}).locator('[data-projects]');
      await second.click();
      assert.deepEqual(await el('.summary-projects [data-order]').evaluateAll(l=>l.map(b=>b.dataset.order)),['order-1']);
      assert.match(await el('.project-owner').innerText(),/示例单位二/);
      await page.goBack();await second.waitFor();
      assert.equal(await el('#bookQ').inputValue(),'林老师');
      assert.equal(await second.evaluate(b=>b===document.activeElement),true);
      await el('#bookQ').fill('');
      await el('#accountAudit').click();
      await el('#bookGroup').selectOption('companies');await el('[data-unit="0"]').first().click();
      assert.equal(await el('#backUnits').innerText(),'返回');
      await el('#backUnits').click();assert.equal(await el('#bookGroup').inputValue(),'companies');
      await el('[data-unit="0"]').first().click();
      await el('[data-projects]').click();await el('#backSummary').click();await el('.book-label').waitFor();
      assert.equal(await el('.bookscroll tbody tr').count(),1);await el('#bookClear').click();
      await el('#bookGroup').selectOption('services');await el('#bookQ').fill('C01');await el('[data-projects="0"]').click();
      assert.equal(new URL(page.url()).hash,'#summary');
      assert.equal(await el('#nav .on').getAttribute('data-view'),'summary');
      assert.equal(await el('.summary-projects tbody tr').count(),1);
      assert.match(await el('.summary-projects').innerText(),/18,000\.00/);
      await checkProjectAlignment(el('.summary-projects table'));await shot('summary-detail');
      await el('[data-order="order-0"]').click();await el('#orderInfoTitle').waitFor();
      assert.equal(await el('#bDel,#bArchive,#bEdit,#bShare,#bConfirmLab').count(),0);
      await el('#bBack').click();await el('.summary-projects [data-order="order-0"]').waitFor();
      assert.equal(await el('#nav .on').getAttribute('data-view'),'summary');
      await el('#backSummary').click();await el('#bookGroup').waitFor();
      assert.equal(await el('#bookGroup').inputValue(),'services');assert.equal(await el('#bookQ').inputValue(),'C01');
      assert.equal(await el('[data-projects="0"]').evaluate(b=>b===document.activeElement),true);
      await el('#bookClear').click();
    });
    await check(`${width} 同一客户按服务只看对应项目，刷新后仍能返回`,page,async()=>{
      const monthly=demo({monthly:true}).listen(0,'127.0.0.1');await once(monthly,'listening');
      try{
        await page.goto('http://127.0.0.1:'+monthly.address().port+'/staff/#summary');
        await el('#bookGroup').selectOption('services');await el('#bookQ').fill('C03');
        assert.equal(await el('[data-projects]').count(),2);
        await el('.account-list tbody tr').filter({hasText:'分析服务'}).locator('[data-projects]').click();
        await page.reload();await el('.summary-projects tbody tr').waitFor();
        assert.match(await el('.summary-projects tbody').innerText(),/分析服务/);
        assert.doesNotMatch(await el('.summary-projects tbody').innerText(),/纯生信|普通测序|测序服务/);
        await el('#backSummary').click();await el('#bookQ').waitFor();
        assert.equal(await el('#bookQ').inputValue(),'C03');assert.equal(await el('[data-projects]').count(),2);
      }finally{monthly.close();}
    });
    await check(`${width} 独立项目表筛选、计价、结算与财务调整`,page,async()=>{
      await go('/staff/#project');await el('#pjReset').click();await el('[data-pje]').first().waitFor();
      await shot('projects');
      const owner=el('[data-account="C01"]').first(),before=page.url();
      await owner.click();assert.match(await el('.quick-look').innerText(),/示例单位一/);
      assert.doesNotMatch(await el('.quick-look').innerText(),/示例单位二/);
      await shot('project-customer');
      assert.ok(await el('.quick-look .bookscroll').evaluate(w=>w.scrollWidth<=w.clientWidth+1));
      await page.keyboard.press('Escape');
      assert.equal(page.url(),before);assert.ok(await owner.evaluate(b=>document.activeElement===b));
      if(width===375){assert.ok(await el('#pjCustomer').isHidden());await el('#pjFilter').click();}
      await el('#pjCustomer').selectOption('C01');await el('[data-order="order-0"]').first().click();
      await el('#orderInfoTitle').waitFor();assert.equal(await el('#nav .on').getAttribute('data-view'),'project');
      await el('#bBack').click();await el('#pjCustomer').waitFor();assert.equal(await el('#pjCustomer').inputValue(),'C01');
      if(width===375){assert.equal(await el('#pjFilter').innerText(),'筛选 1');await el('#pjFilter').click();}
      await el('#pjReset').click();await el('[data-account="C02"]').first().waitFor();
      await el('#showServiceFields').check();await el('.pjt').waitFor();
      const headers=await el('.pjt thead th').allTextContents();
      const start=headers.indexOf('服务类型');
      assert.deepEqual(headers.slice(start,start+4),['服务类型','服务数量','服务单价','应收（元）']);
      assert.ok(headers.includes('测序量') && headers.includes('已核提成'));
      assert.ok(!headers.some(h=>/约价编号|是否测序|上机次数|签认金额/.test(h)));
      assert.ok(await el('.pjt tbody tr').evaluateAll((rows,n)=>rows.every(row=>row.cells.length===n),headers.length));
      const adjusted=el('.pjt tr').filter({has:el('[data-order="order-0"]')});
      assert.equal(await adjusted.locator('.receivable').textContent(),'28,000.00签认 30,000.00 减 2,000.00');
      assert.equal(await el('.pjt .pj-adjust').count(),1);
      await el('.pj-sections').getByText('结算开票').click();
      assert.ok(await el('.project-scroll').evaluate(w=>w.scrollLeft>0));
      await checkProjectAlignment(el('table.pjt'));
      await el('.pj-sections').getByText('订单客户').click();
      assert.equal(await el('.project-scroll').evaluate(w=>w.scrollLeft),0);
      await el('#showServiceFields').uncheck();await el('.project-cash').waitFor();
      await checkProjectAlignment(el('.project-cash table'));
      await el('[data-pje]').first().click();await el('#bkAmount').fill('100');await el('#bkSave').click();
      assert.match(await el('#bkError').innerText(),/原因/);
      await el('#bkReason').fill('变更核验'); await el('#bkSave').click();await el('#moneyForm').waitFor({state:'detached'});
    });
    await check(`${width} 余额抵扣、超额留存、提成、按客户查看`,page,async()=>{
      await go('/staff/#invoices');await el('#bookKind').selectOption('advance');await el('[data-redeem]').first().click();
      assert.equal(await el('#bookKind').inputValue(),'advance');await shot('advance-preview');
      await el('#reviewDeductions').click();await el('#cmBack').click();assert.equal(await el('#bookKind').inputValue(),'advance');
      await el('[data-redeem]').first().click();await el('#reviewDeductions').click();
      await checkProjectAlignment(el('.cm-lines table'));
      await el('#cmAll').check();await el('#cmHold').click();await el('#cmReason').fill('核对签名日期');await el('#cmSubmit').click();
      await el('[data-cm-release]').first().waitFor();assert.equal(await el('[data-cm-release]').count(),3);
      for(let i=3;i>0;i--){
        await el('[data-cm-release]').first().click();await el('#cmSubmit').click();
        await page.waitForFunction(n=>document.querySelectorAll('[data-cm-pick]').length===n,4-i);
      }
      // The previous project edit reduced the outstanding balance by 100.
      await el('#cmAll').check();await el('#cmApprove').click();assert.match(await el('#moneyForm').innerText(),/4,900\.00/);
      await shot('redeem');await el('#cmSubmit').click();await el('#moneyForm').waitFor({state:'detached'});
      await el('.cm-ledger .confirmed').first().waitFor();await el('[data-view="summary"]').click();
      assert.equal(await el('[data-view="invoices"]').count(),0);
      await el('#bookGroup').selectOption('clients');await el('[data-client="C03"]').click();
      await el('[data-ledger]').first().click();assert.match(await el('#modal').innerText(),/销售甲/);await el('#mX').click();
      await el('#backAccounts').click();assert.equal(await el('[data-client]').count(),3);
      const ledger=await (await page.request.get(base+'/staff/api/settlement')).json();
      const due=ledger.clients.find(c=>c.customerId==='C01').tailUnpaid;
      await el('[data-post="payment"][data-customer="C01"]').click();assert.equal(await el('#bkCustomer').inputValue(),'C01');await el('#bkAmount').fill(String(due+200.25));
      await el('#bkAt').fill('2026-12-17');await el('#bkSave').click();await el('#moneyForm').waitFor({state:'detached'});
      await el('[data-s="flow"]').click();await el('#bookKind').selectOption('advance');await el('.account-flow').filter({hasText:'超额留存 200.25'}).waitFor();
    });
    await check(`${width} 往来档案共用入口、切换和财务权限隔离`,page,async()=>{
      const path=base+'/staff/api/settlement';
      let reads=0,denied=true;
      await page.route(path,async route=>{
        reads++;
        if(denied)return route.fulfill({status:403,json:{ok:false,error:'无财务查看权限'}});
        const data=await (await route.fetch()).json();
        const entries=Array.from({length:7},(_,i)=>({partnerId:'demo',customerName:'客户'+i,kind:'payment',at:'2026-12-10',amount:100,
          agencyPending:i?100:0,transfers:i?[]:[{at:'2026-12-12',amount:50},{at:'2026-12-13',amount:40},{at:'2027-01-01',amount:0,fee:10}]}));
        await route.fulfill({json:{...data,entries,canWrite:false,partners:[{id:'demo',name:'测试公司',contact:'财务测试',terms:'每月对账'}]}});
      });
      try{
        await go('/staff/#customers');await el('#cuQ').waitFor();
        assert.equal(reads,0);assert.equal(await el('#top h2').innerText(),'往来档案');
        assert.equal(await el('.directory-tabs [aria-current]').innerText(),'客户');
        await el('.directory-tabs a[href="#customers/partners"]').click();
        assert.match(await el('#view [role=alert]').innerText(),/无财务查看权限/);
        await el('.directory-tabs a[href="#customers"]').click();await el('#cuQ').waitFor();
        assert.equal(reads,1);assert.doesNotMatch(await el('#view').innerText(),/财务测试/);
        denied=false;await el('.directory-tabs a[href="#customers/partners"]').click();
        await el('#partnerSearch').waitFor();await page.reload();
        assert.match(await el('.partner-row').innerText(),/每月对账/);
        assert.equal(await el('#addPartner,[data-edit-partner]').count(),0);
        const before=reads;
        await el('[data-flow-partner]').click();
        assert.equal(await el('.partner-detail td').getAttribute('colspan'),'4');
        assert.equal(await el('.partner-detail li:visible').count(),6);
        const transfer=await el('.partner-detail li').first().innerText();
        assert.match(transfer,/12月12日 云准到账 50 元[\s\S]*12月13日 云准到账 40 元[\s\S]*2027-01-01 税费\/损耗 10 元/);
        assert.doesNotMatch(transfer,/到账 0|待转回/);
        await el('.partner-detail button').click();assert.equal(await el('.partner-detail li:visible').count(),7);
        assert.equal(reads,before);
        await el('#partnerSearch').fill('无匹配');assert.match(await el('#partnerList').innerText(),/没有匹配/);
        await el('.directory-tabs a[href="#customers"]').click();await el('#cuQ').waitFor();
        assert.doesNotMatch(await el('#view').innerText(),/财务测试/);
      }finally{await page.unroute(path);}
    });
    await check(`${width} 合作方补档、跨客户复用、对账和直收切换`,page,async()=>{
      const accounts=demo({accounts:true}).listen(0,'127.0.0.1');await once(accounts,'listening');
      const staff='http://127.0.0.1:'+accounts.address().port+'/staff/';
      const get=async()=>await (await page.request.get(staff+'api/settlement')).json();
      const customers=el('.directory-tabs a[href="#customers"]'),partners=el('.directory-tabs a[href="#customers/partners"]');
      async function archive(){
        await el('[data-view="customers"]').click();
        await partners.click();await el('#partnerSearch').waitFor();
        assert.equal(await el('#nav .on').innerText(),'往来档案');
        assert.equal(await el('.directory-tabs [aria-current]').innerText(),'合作方');
      }
      async function save(){await el('#bkSave').click();await el('#moneyForm').waitFor({state:'detached'});}
      async function snapshot(name){
        assert.ok(await el('#modal .modal-b').evaluate(m=>m.scrollWidth<=m.clientWidth+1),'弹窗内容横向溢出');
        await shot(name);
      }
      try{
        await page.goto(staff+'#summary/client/C01');await el('.book-menu summary').waitFor();
        assert.equal(await el('#partnerArchive').count(),0);
        await el('[data-view="customers"]').click();await el('#cuQ').waitFor();
        assert.equal(await el('[data-unit]').count(),7);
        assert.doesNotMatch(await el('.dir-layout').innerText(),/\d+ 单|往来订单/);
        assert.ok(await el('.dir-layout').evaluate(w=>w.scrollWidth<=w.clientWidth+1));
        await shot('directory-clients');
        await el('#cuQ').fill('陈老师');await el('[data-person]:visible').filter({hasText:'陈老师'}).waitFor();
        await el('.dir-rail [data-unit]').first().click();
        await el('.dir-main [data-person]').filter({hasText:'陈老师'}).waitFor();
        await shot('directory-expanded');
        await el('.dir-team [data-addcu2]').first().click();
        assert.equal(await el('#modal.on').count(),0);
        assert.equal(await el('#cuCo').inputValue(),'示例大学 · 医学院');
        assert.match(await el('#cuGroup option:checked').innerText(),/课题组 1/);
        await el('#mCancel').click();
        await partners.click();await el('#partnerSearch').waitFor();
        assert.equal(new URL(page.url()).hash,'#customers/partners');
        const pending=el('.partner-row').filter({hasText:'示例合作方甲'});
        assert.match(await pending.innerText(),/2 笔流水/);assert.match(await el('.partner-row .pending').innerText(),/4,600 元/);
        assert.ok(await el('.partner-table').evaluate(w=>w.scrollWidth<=w.clientWidth+1));await shot('partner-archive');
        const toggle=pending.locator('[data-flow-partner]'),detail=el('.partner-detail:visible'),items=detail.locator('li');
        const url=page.url();
        await toggle.click();
        assert.equal(page.url(),url);assert.equal(await el('.directory-tabs [aria-current]').innerText(),'合作方');
        assert.equal(await toggle.getAttribute('aria-expanded'),'true');
        assert.equal(await toggle.getAttribute('aria-controls'),await detail.getAttribute('id'));
        assert.equal(await detail.locator('td').getAttribute('colspan'),'5');
        assert.equal(await items.count(),2);assert.equal(await el('#bookKind,#sumExport,[data-ledger]').count(),0);
        assert.match(await items.first().textContent(),/2026-12-18.*林老师.*开票.*20,000 元.*DEMO-20261202/);
        assert.match(await items.last().textContent(),/2026-12-08.*林老师.*代收.*20,000 元.*12月15日 云准到账 19,000 元.*税费\/损耗 1,000 元/);
        assert.doesNotMatch(await detail.innerText(),/待转回|许老师/);
        assert.ok(await el('.partner-table').evaluate(w=>w.scrollWidth<=w.clientWidth+1));await shot('partner-inline');
        await toggle.press('Enter');assert.equal(await detail.count(),0);
        assert.ok(await toggle.evaluate(b=>b===document.activeElement));
        await toggle.press('Space');assert.equal(await items.count(),2);
        await el('.partner-row').filter({hasText:'示例合作方乙'}).locator('td').first().click();
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');assert.equal(await items.count(),1);
        assert.match(await items.innerText(),/许老师[\s\S]*12月19日 云准到账 8,000 元/);
        assert.doesNotMatch(await items.innerText(),/税费\/损耗|林老师|4,600 元/);await shot('partner-partial');
        await el('#partnerSearch').fill('甲');await customers.click();
        assert.equal(await el('#cuQ').inputValue(),'陈老师');assert.equal(await el('[data-person]:visible').count(),1);
        await partners.click();assert.equal(await el('#partnerSearch').inputValue(),'甲');
        await el('#partnerSearch').fill('');await el('#addPartner').click();await el('#mCancel').click();
        assert.equal(await el('.partner-row').count(),2);
        await pending.locator('[data-edit-partner]').click();
        assert.equal(await detail.count(),0);
        await el('#partnerName').fill('示例合作方甲有限公司');await el('#partnerContact').fill('财务甲');
        await el('#partnerInfo').fill('测试联系方式');await el('#partnerTerms').fill('每月对账');
        assert.ok(await el('#partnerTax').evaluate(e=>e.required && e.validity.valueMissing));
        await el('#partnerTax').fill('A12345678901234');
        await el('#bkSave').click();assert.ok(await el('#partnerConfirm').evaluate(c=>!c.validity.valid));
        await el('#partnerConfirm').check();await save();
        const b=await get(),id=b.partners[0].id;
        assert.equal(b.entries.filter(e=>e.partnerId===id).length,2);
        assert.equal(b.entries.find(e=>e.id==='HK-1208').agent,'示例合作方甲');
        await pending.filter({hasText:'财务甲'}).waitFor();await shot('partner-saved');
        assert.equal(new URL(page.url()).hash,'#customers/partners');
        await page.goto(staff+'#summary/client/C01');
        await el('[data-post="payment"]').click();await el('#bkChannel').selectOption('agency');
        await el('#bkPartner').selectOption('id:'+id);assert.equal(await el('#partnerName').count(),0);
        await el('#bkEvidence').fill('DS-03');await el('#bkAmount').fill('200');await snapshot('partner-select');await save();
        await page.reload();await el('[data-post="invoice"]').click();await el('#issuerType').selectOption('partner');
        await el('#bkPartner').selectOption('id:'+id);assert.equal(await el('#issuer').isDisabled(),true);
        await el('#issuerType').selectOption('self');assert.equal(await el('#bkPartner').isDisabled(),true);
        await el('#issuerType').selectOption('partner');assert.equal(await el('#bkPartner').inputValue(),'id:'+id);
        await el('#taxCategory').selectOption('研发和技术服务');
        assert.equal(await el('#invoiceItem,#invoiceEvidence').count(),0);await el('#lgAmt').fill('200');await el('#lgInvNo').fill('FP-03');await save();
        await el('[data-post="payment"]').click();await el('#bkChannel').selectOption('agency');await el('#partnerNew').click();
        await el('#partnerName').fill('示例科技有限公司');await el('#partnerDetails summary').click();await snapshot('partner-new');await el('#mCancel').click();
        await el('[data-post="payment"]').click();await el('#bkChannel').selectOption('agency');await el('#partnerNew').click();
        await el('#bkChannel').selectOption('direct');await el('#bkAmount').fill('10');await save();
        assert.equal((await get()).partners.length,1);
        await archive();await el('#partnerSearch').fill('财务甲');assert.equal(await el('.partner-row').count(),1);
        await el('[data-edit-partner]').click();assert.equal(await el('#partnerInfo').inputValue(),'测试联系方式');
        assert.equal(await el('#partnerTax').inputValue(),'A12345678901234');await el('#partnerTax').fill('');
        await el('#bkSave').click();assert.ok(await el('#partnerTax').evaluate(e=>e.validity.valueMissing));
        await el('#partnerTax').fill('A1234567890123456789');
        await el('#partnerName').fill('示例合作方甲（更名）');await save();
        await pending.filter({hasText:'更名'}).waitFor();assert.equal(await el('#partnerSearch').inputValue(),'财务甲');
        await toggle.click();assert.equal(await items.count(),4);
        assert.match(await items.filter({hasText:'陈老师'}).filter({hasText:'尚未转回'}).textContent(),/陈老师.*200 元.*尚未转回/);
        assert.match(await detail.innerText(),/FP-03/);await shot('partner-renamed');
        await toggle.click();assert.equal(await detail.count(),0);
        assert.equal(await el('#partnerSearch').inputValue(),'财务甲');assert.equal(page.url(),url);
        await el('[data-view="summary"]').click();await el('[data-s="flow"]').click();
        await el('#bookKind').selectOption('transfer');await el('#bookPartner').selectOption('id:'+id);
        assert.match(await el('.bookscroll').innerText(),/19,000\.00/);
        assert.doesNotMatch(await el('.bookscroll').innerText(),/示例合作方乙/);
        await el('[data-s="business"]').click();await el('[data-agent]').filter({hasText:'更名'}).click();
        assert.equal(await el('.agency-lines:visible [data-ledger]').count(),2);
        assert.equal(new URL(page.url()).hash,'#summary/business');assert.equal(await el('#bookKind').count(),0);
        await el('[data-agent]').filter({hasText:'更名'}).click();assert.equal(await el('.agency-lines:visible').count(),0);
        await el('[data-s="flow"]').click();await el('#bookKind').selectOption('agency');await el('#bookPartner').selectOption('id:'+id);
        assert.equal(await el('[data-ledger]').count(),2);
        await archive();await el('#addPartner').click();
        await el('#partnerName').fill('   ');assert.ok(await el('#partnerName').evaluate(e=>!e.checkValidity()));
        await el('#partnerName').fill('示例合作方乙有限公司');await el('#bkSave').click();
        assert.ok(await el('#partnerTax').evaluate(e=>e.validity.valueMissing));
        for(const value of ['12345678901234','12345678901234!']){
          await el('#partnerTax').fill(value);assert.ok(await el('#partnerTax').evaluate(e=>e.validity.patternMismatch));
        }
        await el('#partnerTax').fill('B12345678901234567');await save();
        assert.equal(await el('#partnerSearch').inputValue(),'');
        assert.equal(await el('.partner-row').filter({hasText:'示例合作方乙有限公司'}).locator('[data-flow-partner]').count(),0);
        await el('.partner-row').filter({hasText:'待补档'}).locator('[data-edit-partner]').click();
        await el('#partnerConfirm').check();await el('#partnerTarget').selectOption({label:'示例合作方乙有限公司'});
        assert.equal(await el('#partnerConfirm').isChecked(),false);assert.equal(await el('#partnerName').isDisabled(),true);
        await el('#partnerConfirm').check();await snapshot('partner-link');await save();
        const linked=await get();assert.equal(linked.partners.length,2);
        assert.equal(linked.entries.find(e=>e.id==='HK-1212').partnerId,linked.partners.find(p=>p.name==='示例合作方乙有限公司').id);
        await el('.partner-row').filter({hasText:'示例合作方乙有限公司'}).locator('[data-flow-partner]').click();
        assert.equal(await items.count(),1);assert.match(await items.innerText(),/许老师/);assert.equal(page.url(),url);
      }finally{accounts.close();}
    });
    await check(`${width} 同名客户无合同开票、换人更新抬头与快速建档`,page,async()=>{
      await go('/staff/#invoices');await el('#bookKind').selectOption('');await el('[data-post="invoice"]').click();
      assert.equal(await el('#lgCtr,#invoiceContract,#newInvoiceContract').count(),0);
      await el('#bkCustomer').selectOption('C01');assert.match(await el('#invoiceTitle').inputValue(),/示例单位一/);
      await el('#bkCustomer').selectOption('C02');assert.match(await el('#invoiceTitle').inputValue(),/示例单位二/);
      await el('#issuerType').selectOption('partner');await el('#partnerName').fill('示例合作方');
      await el('#taxCategory').selectOption('咨询服务费');
      assert.equal(await el('#invoiceEvidence,#invoiceItem').count(),0);
      await el('#lgAmt').fill('1500.33');await el('#lgAt').fill('2026-12-18');await el('#lgInvNo').fill('TEST-NEW');
      await el('#bkSave').click();assert.ok(await el('#partnerTax').evaluate(e=>e.validity.valueMissing));
      await el('#partnerTax').fill('C12345678901234567');
      await shot('invoice');await el('#bkSave').click();await el('.bookscroll').getByText(/TEST-NEW/).first().waitFor();
      const result=await (await page.request.get(base+'/staff/api/settlement')).json();
      assert.equal(result.clients.find(c=>c.customerId==='C02').issued,1500.33);
      assert.equal(result.entries.find(e=>e.invNo==='TEST-NEW').taxCategory,'咨询服务费');
      assert.equal(result.clients.find(c=>c.customerId==='C01').issued,20000);
      await el('[data-post="invoice"]').click();await el('#bkCustomer').selectOption('C02');
      assert.equal(await el('#invoiceItem').count(),0);
      assert.equal(await el('#taxCategory').inputValue(),'');
      await el('#bkCustomer').selectOption('C01');assert.match(await el('#invoiceTitle').inputValue(),/示例单位一/);
      await el('#buyerPick').click();await el('#combop .ci').filter({hasText:'示例合作方'}).click();
      assert.equal(await el('#titleTaxId').inputValue(),'C12345678901234567');await el('#mCancel').click();
    });
    await check(`${width} 约价档案不以约定额计算欠款`,page,async()=>{
      await go('/staff/#summary');await el('.book-menu summary').click();await el('#agreements').click();
      const frame=page.frameLocator('#contractFrame');await frame.locator('#tBody tr').first().waitFor();
      await checkProjectAlignment(frame.locator('#tListCard table'));
      await frame.locator('#tBody .act button').first().click();await frame.locator('#tFormWrap').waitFor();await shot('contract');
      await frame.locator('#tBack').click();await frame.locator('#tListCard').waitFor();
      assert.doesNotMatch(await frame.locator('#tListCard').innerText(),/未回款|未开票/);
      await el('#toSummary').click();await el('[data-projects]').first().waitFor();
    });
    await check(`${width} 代收默认结清、显式分次到账、尾款自动计损耗和日期筛选`,page,async()=>{
      await go('/staff/#summary');await el('[data-post="payment"][data-customer="C02"]').click();
      await el('#bkChannel').selectOption('agency');await el('#partnerNew').click();await el('#partnerName').fill('演示代收方');await el('#bkEvidence').fill('TEST-DS');
      await el('#partnerTax').fill('D12345678901234567');
      await el('#bkAt').fill('2026-12-19');await el('#bkAmount').fill('2200');await el('#bkReceived').check();
      await el('#bkReturnAt').fill('2026-12-19');await el('#bkReturnAmount').fill('100');
      assert.equal(await el('#bkSettle').isChecked(),true);
      assert.match(await el('#bkLeft').innerText(),/税费\/损耗 2,100\.00 元 · 待转回 0\.00/);await el('#bkPartial').check();
      assert.match(await el('#bkLeft').innerText(),/待转回 2,100\.00/);await shot('agency');await el('#bkSave').click();
      await el('#moneyForm').waitFor({state:'detached'});await el('[data-client="C02"]').click();
      await el('.account-flow').filter({hasText:'待转回 2,100.00'}).waitFor();
      await el('[data-transfer]').click();await el('#trAt').fill('2026-12-20');await el('#trAmount').fill('2000');
      assert.equal(await el('#trSettle').isChecked(),true);assert.match(await el('#trPending').innerText(),/税费\/损耗 100\.00 元 · 待转回 0\.00/);
      await el('#bkSave').click();await el('#moneyForm').waitFor({state:'detached'});await el('.account-flow').filter({hasText:'税费/损耗 100.00'}).waitFor();
      assert.equal(await el('[data-transfer]').count(),0);
      await el('#backAccounts').click();await el('[data-s="business"]').click();await el('[data-agent]').waitFor();await shot('business');
      assert.match(await el('#view').innerText(),/4\.55%/);await el('[data-agent]').click();await shot('agency-inline');
      if(width===375)assert.ok(await el('.bookscroll').evaluateAll(els=>els.every(w=>w.scrollWidth<=w.clientWidth+1)));
      await el('[data-ledger]').click();
      assert.match(await el('#modal').innerText(),/税费\/损耗/);await el('#mX').click();assert.equal(new URL(page.url()).hash,'#summary/business');
      await el('[data-s="flow"]').click();await el('#bookClear').click();
      await el('#bookKind').selectOption('transfer');await el('#bookFrom').fill('2026-12-20');assert.match(await el('#view').innerText(),/2,000\.00/);
      await el('#bookFrom').fill('2026-12-21');assert.equal(await el('.bookscroll').count(),0);
    });
    await check(`${width} 历史数据先合并预览再导入`,page,async()=>{
      await el('[data-view="summary"]').click();await el('.book-menu summary').click();await el('#openingImport').click();
      await el('#opAt').fill('2026-11-30');await el('#opText').fill('C02\t1\t600\t600\t600\t0\told-1\nC02\t2\t400\t400\t400\t0\told-2');
      await el('#bkSave').click();await el('#opResult').filter({hasText:'合并为 1 个客户'}).waitFor();await shot('opening');
      await el('#opBack').click();await el('#bkSave').click();await el('#bkSave').filter({hasText:'确认导入'}).click();
      await el('#moneyForm').waitFor({state:'detached'});await el('[data-client="C02"]').click();assert.match(await el('#view').innerText(),/期初汇总 · 3 单/);
    });
    await check(`${width} 概览分期、代收损耗、明细和订单定位`,page,async()=>{
      const accounts=demo({accounts:true}).listen(0,'127.0.0.1');await once(accounts,'listening');
      try{
        await page.goto('http://127.0.0.1:'+accounts.address().port+'/staff/#overview');
        const more=el('#overviewMore'),rows=el('.otb tbody tr');await more.waitFor();
        const amounts=()=>el('.ov-money dd').allTextContents();
        assert.deepEqual(await amounts(),['60,600.00','55,000.00','28,000.00','27,000.00','32,600.00','27,000.00','4,600.00','1,000.00']);
        assert.match(await el('.ov-money').innerText(),/3\.07%/);
        assert.equal(await el('.ov-bar.business strong').innerText(),'69,400.00');
        assert.equal(await el('.ov-service strong').evaluateAll(list=>list.reduce((n,v)=>n+Number(v.textContent.replaceAll(',','')),0)),69400);
        assert.ok(Math.abs(await el('.ov-service span:last-child').evaluateAll(list=>list.reduce((n,v)=>n+parseFloat(v.textContent),0))-100)<0.05);
        assert.equal(await el('.ov-bar.invoice strong').innerText(),'24,600.00');
        await el('.ov-invoices [data-s="invoice"]').click();
        assert.equal(await el('.ov-item strong').evaluateAll(list=>list.reduce((sum,v)=>sum+Number(v.textContent.replaceAll(',','')),0)),44600);
        assert.ok(Math.abs(await el('.ov-item span:last-child').evaluateAll(list=>list.reduce((sum,v)=>sum+parseFloat(v.textContent),0))-100)<0.05);
        assert.match(await el('.ov-bills .ov-caption').innerText(),/按税则号类别/);
        const billGroup=el('.ov-bills details').filter({has:el('.ov-item').filter({hasText:'咨询服务费'})});
        assert.equal(await billGroup.locator('.ov-item strong').innerText(),'3,200.00');
        await billGroup.locator('.ov-item').click();
        assert.match(await billGroup.innerText(),/DEMO-20261205/);assert.doesNotMatch(await billGroup.innerText(),/票面项目/);
        await el('.ov-service').filter({hasText:'分析'}).click();
        assert.match(await el('.ov-services details[open]').innerText(),/分析服务/);
        assert.equal(await el('.ov-services details[open] .ov-line').count(),2);
        await shot('overview-finance');
        await el('#ovFrom').fill('2026-12-15');await el('#ovTo').fill('2026-12-15');
        assert.deepEqual(await amounts(),['0.00','19,000.00','0.00','19,000.00','0.00','0.00','0.00','0.00']);
        await el('[data-ov-detail="invoice"]').click();assert.equal(await el('#bookKind').inputValue(),'invoice');
        assert.equal(await el('#bookFrom').inputValue(),'2026-12-15');assert.equal(await el('#bookTo').inputValue(),'2026-12-15');
        await el('[data-view="overview"]').click();await el('.ov-range [data-s="all"]').click();
        assert.equal(await rows.count(),8);await more.click();assert.equal(await rows.count(),10);
        await el('[data-s="recent"]').click();await more.click();await shot('overview');
        await rows.last().locator('button').click();await el('#bBack').click();await more.waitFor();
        assert.equal(await rows.count(),10);assert.equal(await el('.overview-tools .on').getAttribute('data-s'),'recent');
        assert.equal(new URL(page.url()).hash,'#overview');
        await el('[data-view="alerts"]').click();await el('.empty').filter({hasText:'没有需要处理的预警'}).waitFor();
        assert.equal(await el('.kpis').count(),0);
      }finally{accounts.close();}
    });
    await check(`${width} 订单和登记列表只读，上机变更不跳到第一单`,page,async()=>{
      const endpoint='**/staff/api/orders';
      await page.route(endpoint,async route=>{
        const response=await route.fetch(),json=await response.json();
        for(const row of json.orders.slice(0,2))row.labChanges=[{at:'2026-12-20'}];
        await route.fulfill({response,json});
      });
      try{
        await go('/staff/#orders');await el('[data-s="changes"]').click();await el('[data-s="changes"].on').waitFor();
        assert.equal(await el('.otb [data-order]').count(),2);assert.equal(new URL(page.url()).hash,'#orders');
        await checkProjectAlignment(el('table.otb'));await shot('orders');
        assert.ok(await el('.tblwrap').evaluate(w=>w.scrollWidth<=w.clientWidth+1));
        await el('[data-s="intake"]').click();await el('[data-ik]').first().waitFor();await shot('intakes');
        assert.equal(await el('[data-ikd],[data-ike],[data-od],[data-oe]').count(),0);
        assert.ok(await el('.tblwrap').evaluate(w=>w.scrollWidth<=w.clientWidth+1));
      }finally{await page.unroute(endpoint);}
    });
    await check(`${width} 旧签章入口已撤下，个人签名由销售本人管理`,page,async()=>{
      await go('/staff/#seals');await el('#nav .on').waitFor();
      assert.equal(await el('[data-view="seals"],#bSealUp,.sealtb').count(),0);
      assert.equal((await page.request.get(base+'/staff/api/my-signature')).status(),403);
      await go('/sales/');await el('[data-n="销售甲"]').click();await el('#mySignature').click();
      await el('#signatureChoose').waitFor();await shot('my-signature');await el('#signatureClose').click();
    });
    await check(`${width} 销售、报价隔离、独立标记与切换身份`,page,async()=>{
      await go('/sales/');await el('[data-n="销售甲"]').click();await el('#list [data-id="C01"]').click();
      assert.ok(await el('#q').isHidden());await shot('sales-new');
      await el('#price1').fill('8736.25');await el('#btnCopy').click();await page.waitForFunction(()=>window.lastCopy);
      assert.doesNotMatch(await page.evaluate(()=>window.lastCopy),/8736|price/i);
      assert.equal(requests.find(([k])=>k==='/sales/api/invites')[1].unitPrice,'8736.25');
      const original=await page.evaluate(()=>window.lastCopy);
      assert.match(original,/invite=[a-f0-9-]{36}/);
      await el('#btnCopy').click();await el('#btnCopy:not(:disabled)').waitFor();
      assert.equal(await page.evaluate(()=>window.lastCopy),original);
      assert.equal((await (await page.request.get(base+'/sales/api/invites')).json()).invites.length,1);
      await el('[data-sect="orders"]').click();await el('[data-jump]').first().waitFor();await shot('sales');
      await el('[data-act="report"]').click();await el('#rpCopy').click();
      assert.ok(!requests.some(([k])=>k.endsWith('report-sent')));
      await el('#rpSent').click();await el('#rpSent').waitFor({state:'detached'});
      assert.equal(requests.filter(([k])=>k.endsWith('report-sent')).length,1);
      await el('#salesTasks').filter({hasText:'待发起签认'}).waitFor();
      await el('[data-act="sign"]').click();await el('#sfTxt').waitFor();
      assert.match(await el('#sfTxt').inputValue(),/customer\/\?sign=[a-f0-9]{64}/);
      assert.doesNotMatch(await el('#sfTxt').inputValue(),/签名码/);
      await el('#sfClose').click();await el('[data-act="sign"]').click();await el('#sfClose').click();
      assert.equal(requests.filter(([k])=>k.endsWith('sign-link')).length,1);
      await el('[data-sect="commission"]').click();await el('#mineFrom').waitFor();await el('#mineTo').waitFor();
      assert.match(await el('.mine-totals').innerText(),/346\.50/);await el('#sectCommission summary').first().click();await shot('my-commission');
      await el('[data-sect="new"]').click(); await el('[data-mode="fill"]').click();await el('#remarkF').fill('旧客户备注');
      await el('#who').click();await el('[data-n="销售乙"]').click();assert.equal(await el('#price2').inputValue(),'');
      assert.equal(await el('#remarkF').inputValue(),'');
      await el('[data-sect="commission"]').click();await el('#sectCommission').filter({hasText:'暂无提成记录'}).waitFor();
      assert.doesNotMatch(await el('#sectCommission').innerText(),/周老师|林老师/);
    });
    await check(`${width} 改选服务后核价、留痕和待办刷新`,page,async()=>{
      const post=async(path,data)=>{
        const r=await page.request.post(base+path,{data});assert.ok(r.ok(),path);return r.json();
      };
      const {inviteId}=await post('/sales/api/invites',{customerId:'C01',unitPrice:'121.01',serviceName:'测试甲',requestId:'invite-001'});
      const {id}=await post('/customer/api/intake',{requestId:'draft-001',inviteId,kit:'测试乙'});
      const {orderId}=await post('/customer/api/intake/confirm',{id});
      await go('/sales/');await el('[data-n="销售甲"]').click();await el('[data-sect="orders"]').click();
      await el('[data-act="quote"]').click();await el('#quotePrice').fill('152.233');await el('#quoteReason').fill('已协商');
      await el('#quoteSave').click();assert.match(await el('#quoteError').innerText(),/核对单价/);
      await el('#quotePrice').fill('152.23');await shot('quote');await el('#quoteSave').click();
      await el('#quoteSave').waitFor({state:'detached'});await el('[data-act="quote"]').waitFor({state:'detached'});
      const {order}=await (await page.request.get(base+'/sales/api/orders/'+orderId)).json();
      assert.equal(order.unitPrice,'152.23');assert.equal(order.quoteHistory.length,1);
      const result=await (await page.request.get(base+'/customer/api/orders/'+orderId)).text();
      assert.doesNotMatch(result,/152\.23|121\.01|已协商/);
    });
    await check(`${width} 客户直达、双击只确认指定单据`,page,async()=>{
      await go('/customer/?code=DEMO01');await el('#advanceBalance').filter({hasText:'200.25'}).waitFor();
      assert.equal(await el('[data-open]').count(),3);await shot('customer-list');
      assert.equal(Number(await el('[data-f="all"] b').innerText()),await el('[data-open],[data-ik]').count());
      assert.equal(await el('.ord-sam').filter({hasText:/^0 管/}).count(),0);
      await el('[data-ik="draft1"]').click();await el('#cfOk').waitFor();
      await go('/customer/?code=DEMO01&to=confirm&no=IK-02');await el('#cfOk').waitFor();await shot('customer');
      assert.equal(await el('button.pri:visible').count(),1);assert.ok(await el('.bar').isHidden());
      await page.evaluate(()=>{const button=document.querySelector('#cfOk');button.click();button.click();});
      await el('.done-no').waitFor();const confirmations=requests.filter(([k])=>k.endsWith('/intake/confirm'));
      assert.deepEqual(confirmations.map(([,b])=>b.id),['draft2']);assert.equal(await el('#cfOk').count(),0);
      assert.ok(!page.url().includes('code='));
      await go('/customer/?code=DEMO01&to=qc&no=missing');await el('#linkExit').waitFor();
      await go('/customer/?code=DEMO-REPORT&to=qc&no=PO-20261201-02');await el('#qcBack').waitFor();
      await el('[data-go="list"]').click();assert.equal(await el('[data-open]').count(),1);
      assert.equal(await el('#advanceBalance,#cuNew,[data-go="profile"],[data-ik]').count(),0);
      await go('/customer/?code=DEMO01&to=new');await el('#lstSort').waitFor();
      assert.equal(await el('#cuNew,#fCount').count(),0);
      const {inviteId}=await (await page.request.post(base+'/sales/api/invites',{data:{customerId:'C01',requestId:'new-entry'}})).json();
      await go('/customer/?code=DEMO01&to=new&invite='+inviteId);await el('body[data-page="new"]').waitFor();await shot('customer-new');
      const kit=el('[data-k="kit"]');await kit.evaluate(e=>e.scrollIntoView({block:'center'}));
      const before=(await kit.boundingBox()).y;
      await kit.click();await el('#pickPanel .pk-c').first().click();
      assert.ok(await kit.inputValue());assert.ok(Math.abs((await kit.boundingBox()).y-before)<4,'切换试剂盒后保持原位置');
    });
    await ctx.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  }
} finally {await browser.close();}
if(problems.length){console.error(problems);process.exitCode=1;}
