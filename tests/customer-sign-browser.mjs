// All actions, including the sales handoff, use a fresh loopback store per viewport.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const require=createRequire(import.meta.url);
const {chromium}=require('playwright'),sharp=require('sharp');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const endpoint='/customer/api/project-sign';

async function issue(origin,readOnly){
  async function api(path,body,token){
    const response=await fetch(origin+path,{method:body?'POST':'GET',body:body && JSON.stringify(body),
      headers:{'content-type':'application/json',...(token?{'x-view-token':token}:{})}});
    const data=await response.json();
    assert.ok(response.ok && data.ok!==false,`${path}: ${response.status} ${data.error || ''}`);
    return data;
  }
  const customer=(await api('/sales/api/ct/list')).customers[0];
  const {token}=await api('/customer/api/lookup',{code:customer.code});
  const {inviteId}=await api('/sales/api/invites',{customerId:customer.id,requestId:crypto.randomUUID(),serviceName:'分析服务',unitPrice:'6000.05'});
  const {id}=await api('/customer/api/intake',{requestId:crypto.randomUUID(),inviteId,kit:'分析服务',seq:false,send:'2026-12-24',
    agent:'送样联系人',phone:'00000000000',names:['A-1','B-2'],count:2,remark:'示例 <核对>'},token);
  const {orderId,orderNo}=await api('/customer/api/intake/confirm',{id},token);
  const seller=await api('/sales/api/my-signature');
  const configure=(key,value,revision)=>api('/staff/api/templates',{key,value,revision});
  if(readOnly)await assert.rejects(api('/sales/api/orders/'+orderId+'/sign-link',{orderNo}),/409.*销售签名.*销售电话.*公司电子章/);
  else await api('/sales/api/orders/'+orderId+'/service-items',{orderNo,items:[
    {category:'分析',serviceType:'分析服务',quantity:1,unitPrice:'6000.05'},
    {category:'测序',serviceType:'加测',quantity:1,unit:'G',unitPrice:'6000.05'}
  ]});
  // Geometric fixtures only: no real signature or seal in the test.
  const image=async(width,color)=>'data:image/png;base64,'+(await sharp(Buffer.from(
    `<svg width="${width}" height="80"><rect x="6" y="6" width="${width-12}" height="68" fill="none" stroke="${color}" stroke-width="4"/><path d="M6 6 L${width-6} 74 M6 74 L${width-6} 6" stroke="${color}" stroke-width="2"/></svg>`
  )).png().toBuffer()).toString('base64');
  await api('/sales/api/my-signature',{sellerId:seller.sellerId,revision:seller.revision,phone:'020-00000123',signature:await image(166,'#233428')});
  await configure('companySeal',await image(80,'#b43434'),0);
  await configure('confirmation',{title:'检测/分析服务项目确认单',note:'核对项目和金额。\n附注：<b>仅本单</b>'},1);
  const issued=await api('/sales/api/orders/'+orderId+'/sign-link',{orderNo});
  const url=new URL(issued.url,origin),key=url.searchParams.get('sign');
  assert.ok(key && url.origin===origin && url.pathname==='/customer/');
  const view=await api(endpoint,undefined,key);
  assert.equal(view.canSign,!readOnly);
  if(!readOnly){
    await configure('companySeal','',2);
    await configure('confirmation',{title:'更换后的模板',note:'不应出现'},3);
  }
  return {url,key,token,orderId,view};
}

async function write(page,touch){
  const canvas=page.locator('#signCanvas');
  await canvas.scrollIntoViewIfNeeded();
  const rect=await canvas.boundingBox();
  const points=[[.15,.6],[.3,.21],[.26,.76],[.49,.34],[.54,.69],[.7,.52],[.84,.57]]
    .map(([x,y])=>({x:rect.x+x*rect.width,y:rect.y+y*rect.height}));
  if(touch){
    const input=await page.context().newCDPSession(page);
    for(const [i,p] of points.entries())await input.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[p]});
    await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await input.detach();
  }else{
    await page.mouse.move(points[0].x,points[0].y);await page.mouse.down();
    for(const p of points.slice(1))await page.mouse.move(p.x,p.y,{steps:3});
    await page.mouse.up();
  }
}

async function check(width,readOnly=false){
  let store;
  const server=demo({original:true,monthly:true,liveUI:!readOnly,financeExamples:false,checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,touch=width<700;
  const context=await browser.newContext({viewport:{width,height:810},locale:'zh-CN',timezoneId:'America/Los_Angeles',
    isMobile:touch,hasTouch:touch,deviceScaleFactor:touch?2:1,serviceWorkers:'block'});
  context.setDefaultTimeout(5500);
  const errors=[],posts=[],unexpected=[];
  context.on('page',page=>page.on('pageerror',err=>errors.push(err.message)));
  const page=await context.newPage(),$=selector=>page.locator(selector);
  async function layout(name){
    assert.ok(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await $('#projectSign').evaluate(el=>[...el.querySelectorAll('dd,td,button,input,canvas,img')].every(x=>{
      const r=x.getBoundingClientRect();return r.left>=-1 && r.right<=innerWidth+1;
    })));
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/sign-${name}-${width}.png`,fullPage:name!=='landscape',scale:'css'});
  }
  try{
    const {url,key,token,orderId,view}=await issue(origin,readOnly);
    const document=view.document;
    const expected=width===375?'demo-report':token;
    const order=()=>store.orders.find(o=>o.id===orderId);
    let dropReply=width===375,reads=0,invalid=false;
    await context.addCookies([{name:'ordinary',value:'ordinary-session',url:origin}]);
    await context.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin || !['/customer/','/customer/confirmation-forms.js',endpoint].includes(u.pathname)){
        unexpected.push(u.pathname);return route.abort();
      }
      const headers=await req.allHeaders();
      if(headers.referer || u.pathname!==endpoint && headers['x-view-token'])unexpected.push('extra credentials');
      if(u.pathname===endpoint){
        if(u.search || headers.cookie || headers['x-view-token']!==(invalid?'invalid':key))unexpected.push('wrong signing scope');
        if(req.method()==='GET')reads++;
        if(req.method()==='POST'){
          posts.push(req.postDataJSON());
          if(dropReply){dropReply=false;await route.fetch();return route.abort();}
        }
      }
      return route.continue();
    });
    await page.goto(origin+'/customer/');await $('#gatePhone').waitFor();
    await page.evaluate(value=>sessionStorage.setItem('yz.view.token',value),expected);
    const isolated=async()=>{
      assert.equal(page.url(),origin+'/customer/#project-sign');
      assert.equal(await $('#gate,#pager,#switchAccount,#gatePhone,#lstSort').count(),0);
      assert.ok(await page.evaluate(([key,expected,version])=>{
        const all=JSON.stringify([sessionStorage,localStorage,history.state,window.name,document.cookie,document.documentElement.outerHTML]);
        return sessionStorage.getItem('yz.view.token')===expected && !all.includes(key) && !all.includes(version);
      },[key,expected,view.version]));
      assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
    };
    for(const suffix of ['?sign=','?sign=x&sign=y','?sign=invalid&code=DEMO01']){
      invalid=true;
      await page.goto(origin+'/customer/'+suffix);
      await $('.ps-notice').filter({hasText:/完整签署链接|已失效/}).waitFor();
      assert.equal(await $('#projectSignForm,#signSamples').count(),0);await isolated();
    }
    assert.equal(reads,1);invalid=false;
    // Verify both document formats even when the local issuer only creates one of them.
    const preview=async doc=>{
      await page.route(origin+endpoint,r=>r.fulfill({json:{...view,document:doc,canSign:false}}),{times:1});
      await page.goto(url.href);await $('#signStatus[data-state=readonly]').waitFor();await isolated();
    };
    const legacy={...document,serviceType:'旧项目',libraryType:'原建库类型',quantity:2,unitPrice:'6000.05',sellerSignature:null,companySeal:''};
    for(const k of ['customerContact','companyType','planNote','items','paper'])delete legacy[k];
    await preview(legacy);
    assert.match(await $('.ps-parties').innerText(),/销售签名未上传.*公司电子章未上传/s);
    assert.deepEqual(await $('.ps-lines tbody td').allTextContents(),['1','旧项目','原建库类型','2','6,000.05','12,000.10','示例 <核对>']);
    assert.equal(await $('#signPlanNote,#signContact,#signCompanyType').count(),0);
    const planNote='原计划 3 份，合格 2 份，本次收费 12,000.10 元，另 1 份未合格不收费。';
    const items=[{category:'分析',serviceType:'分析服务 <甲>',quantity:2,unitPrice:'6000.05',total:12000.1},
      {category:'追加',serviceType:'补充项目',quantity:1,unitPrice:0,total:0}];
    await preview({...legacy,customerContact:'陈<老师>',companyType:'科研单位',planNote,items});
    assert.equal(await $('#signContact').textContent(),'陈<老师>');
    assert.equal(await $('#signCompanyType').textContent(),'科研单位');
    assert.equal(await $('.ps-total + #signPlanNote').textContent(),planNote);
    assert.deepEqual(await $('.ps-items tbody td').allTextContents(),
      ['1','分析','分析服务 <甲>','2','6,000.05','12,000.10','2','追加','补充项目','1','0.00','0.00']);
    assert.equal(await $('#signCustomerNote').textContent(),'送样备注：示例 <核对>');
    assert.match(await $('#projectSign').innerText(),/原建库类型/);
    assert.doesNotMatch(await $('#projectSign').innerText(),/旧项目/);
    if(!touch)assert.ok(await $('#signPlanNote').evaluate(el=>el.clientHeight<=parseFloat(getComputedStyle(el).lineHeight)+1));
    await layout('items');
    await preview({...legacy,items:[{category:'其他',quantity:0}]});
    assert.deepEqual(await $('.ps-items tbody td').allTextContents(),['1','其他','未登记','0','未登记','未登记']);
    await page.route(origin+endpoint,r=>r.abort(),{times:1});
    await page.goto(url.href);await $('#signRetry').click();
    await $('#signStatus').waitFor();await isolated();
    await $('.ps-extra summary').click();
    const text=await $('#projectSign').textContent();
    assert.equal(await $('.yz-confirmation .yz-lines th').count(),7);
    assert.equal(await $('.yz-parties tr').count(),5);
    assert.equal(await $('.yz-list [data-paragraph]').count(),6);
    for(const n of [28,39,40,41,42,43,44,45])assert.equal(await $(`[data-paragraph="${n}"]`).textContent(),document.paper.lines[n]);
    for(const part of [document.displayNo,document.customerName,document.companyName,document.provider,document.sendDate,document.phone,
      document.providerDate,'分析服务','6,000.05','￥12,000.10','人民币（大写）壹万贰仟元壹角','示例 <核对>','本机流程验证，不具有合同效力。'])assert.ok(text.includes(part),part);
    assert.doesNotMatch(text,/签名码|专属码|更换后的模板|不应出现/);
    assert.deepEqual(await $('#signSamples span').allTextContents(),['A-1','B-2']);
    const details=()=>$('.ps-info,.yz-info,.yz-lines,.yz-list,#signPlanNote').allTextContents();
    const originalDetails=await details();
    assert.equal(await $('#signContact').textContent(),'送样联系人');
    assert.ok(document.companyType);assert.equal(await $('#signCompanyType').textContent(),document.companyType);
    if(document.planNote)assert.equal(await $('#signPlanNote').textContent(),document.planNote);
    if(readOnly){
      assert.equal(await $('#signStatus').getAttribute('data-state'),'readonly');
      assert.equal(await $('#sellerSignature,#companySeal').count(),2);
      assert.equal(await $('form,canvas,button:not([data-print],[data-size])').count(),0);assert.equal(posts.length,0);
      await layout('readonly');return;
    }
    assert.deepEqual(await $('.yz-lines tbody:first-of-type td').allTextContents(),
      ['1','分析服务','','1','6,000.05','6,000.05','示例 <核对>','2','加测','','1 G','6,000.05','6,000.05','']);
    assert.ok(text.includes(document.providerPhone) && text.includes(document.sellerSignature.name));
    assert.equal(await $('#signNote').textContent(),document.confirmationTemplate.note);
    assert.equal(await $('#signNote b').count(),0);
    for(const [id,src] of [['sellerSignature',document.sellerSignature.signature],['companySeal',document.companySeal]]){
      assert.ok((await $('#'+id).getAttribute('src'))===src);
      assert.ok(await $('#'+id).evaluate(async img=>{await img.decode();return img.naturalWidth>0;}));
    }
    const submit=$('#signSubmit'),agreed=$('#signAgreed'),canvas=$('#signCanvas');
    assert.equal(await $('#signer').inputValue(),document.customerName);
    assert.ok(await submit.isDisabled());await agreed.check();await canvas.click();assert.ok(await submit.isDisabled());
    await write(page,touch);assert.ok(await submit.isEnabled());await $('#signClear').click();
    assert.ok(await submit.isDisabled());
    assert.ok(await canvas.evaluate(el=>!el.getContext('2d').getImageData(0,0,el.width,el.height).data.some(Boolean)));
    await agreed.uncheck();await write(page,touch);assert.ok(await submit.isDisabled());
    await $('#signer').fill('   ');await agreed.check();assert.ok(await submit.isDisabled());
    await $('#signer').fill('  甲方经办人  ');assert.ok(await submit.isEnabled());
    const png=await canvas.evaluate(c=>c.toDataURL());
    assert.ok(await canvas.evaluate(c=>{
      const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      let clear=0,dark=0;
      for(let i=0;i<data.length;i+=4){if(!data[i+3])clear++;if(data[i+3]===255 && data[i]<80 && data[i+1]<80 && data[i+2]<80)dark++;}
      return clear>c.width*c.height*.8 && dark>100;
    }));
    if(touch){
      await $('#signer').blur();
      await page.setViewportSize({width:810,height:width});
      await canvas.evaluate(c=>c.scrollIntoView({block:'center'}));
      assert.ok(await canvas.evaluate(c=>{
        const r=c.getBoundingClientRect();
        return r.top>=0 && r.bottom<=innerHeight && document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===c;
      }));
      await layout('landscape');
      await page.setViewportSize({width,height:810});assert.ok(await canvas.evaluate(c=>c.toDataURL())===png);
    }
    await layout('pending');assert.equal(posts.length,0);
    const stale=touch?null:await context.newPage();
    if(stale){await stale.goto(url.href);await stale.locator('#signAgreed').check();await write(stale,false);}
    const before=reads;
    assert.ok(await submit.evaluate(b=>{b.click();b.click();return b.disabled && b.form.querySelector('#signClear').disabled;}));
    await $('#signStatus[data-state=signed]').waitFor();await isolated();
    assert.equal(posts.length,1);assert.equal(reads,before+(width===375?1:0));
    const {signature,...payload}=posts[0];
    assert.deepEqual(payload,{signer:'甲方经办人',agreed:true,version:view.version});
    assert.ok(signature===png && signature.startsWith('data:image/png;base64,'));
    assert.equal(order().signedVersions.length,1);assert.ok(order().sign.snapshot.signature===png);
    if(stale){
      await stale.locator('#signSubmit').click();await stale.locator('#signStatus[data-state=signed]').waitFor();
      assert.match(await stale.locator('.yz-party-ink').first().textContent(),/甲方经办人/);
      assert.equal(order().signedVersions.length,1);await stale.close();
    }
    await page.reload();await $('.ps-notice').filter({hasText:'完整签署链接'}).waitFor();await isolated();
    await page.goto(url.href+'&code=DEMO01&to=new&invite=ignored');await $('#customerSignature').waitFor();
    await isolated();assert.ok(await $('#customerSignature').getAttribute('src')===png);
    assert.deepEqual(await details(),originalDetails);
    assert.equal(await $('form,canvas,button:not([data-print],[data-size])').count(),0);assert.match(await $('.yz-party-ink').first().textContent(),/甲方经办人/);
    assert.equal(await $('#signNote').textContent(),document.confirmationTemplate.note);
    assert.ok(await $('#companySeal').getAttribute('src')===document.companySeal);
    await layout('signed');
    if(process.env.SHOTS && !touch)await page.pdf({path:process.env.SHOTS+'/signed.pdf',preferCSSPageSize:true,printBackground:true});
  }finally{await context.close();server.closeAllConnections();server.close();}
}

try{
  await check(1366);console.log('PASS 1366 鼠标签署、重复提交保护、并发签署冲突、签后原件');
  await check(375);console.log('PASS 375 触摸与旋转、回执中断重读、报告会话隔离');
  await check(320);console.log('PASS 320 窄屏手写、重写及签后原件');
  await check(320,true);console.log('PASS 320 未开放签署时只读、缺失签章、失效链接');
}finally{await browser.close();}
