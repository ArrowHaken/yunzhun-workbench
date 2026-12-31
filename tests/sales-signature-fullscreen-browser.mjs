import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {demo} from './preview.mjs';

// 仅在临时本机工作台上绘制不对称的合成曲线，坐标以横向原图为准。
const curve=[[.12,.62],[.19,.36],[.29,.21],[.38,.29],[.46,.54],[.56,.57],[.69,.38],[.83,.24]];
const arc=[[.21,.83],[.35,.76],[.52,.71],[.66,.71],[.76,.75]];
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function check(width,height){
  const server=demo().listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,api=origin+'/sales/api/my-signature';
  const context=await browser.newContext({viewport:{width,height},hasTouch:true,isMobile:true,
    deviceScaleFactor:2,locale:'zh-CN',serviceWorkers:'block'});
  try{
    context.setDefaultTimeout(5000);
    await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const page=await context.newPage(),input=await context.newCDPSession(page),posts=[],errors=[];
    page.on('request',r=>{if(r.method()==='POST')posts.push(r);});
    page.on('pageerror',e=>errors.push(e.message));
    const sales=page.frameLocator('#stage iframe:not([hidden])'),$=s=>sales.locator(s),header=page.locator('header.top');
    const dialog=$('#signatureDialog'),canvas=$('#signatureCanvas'),img=$('#signaturePreview img');
    const phone=$('#signaturePhone'),save=$('#signatureSave'),done=$('#signaturePadDone'),cancel=$('#signaturePadCancel');
    const bitmap=()=>canvas.evaluate(c=>c.toDataURL());
    const read=()=>fetch(api,{redirect:'error'}).then(r=>r.json());
    const shot=async state=>{if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/signature-fullscreen-${width}-${state}.png`,scale:'css',animations:'disabled'});};
    let original;
    async function profile(){
      await header.waitFor();await $('#signatureDialog[open]:not(.is-expanded) #signatureContact').waitFor();
      await canvas.waitFor();
      await canvas.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.ok(await canvas.evaluate((c,orig)=>c===orig && c.width===1000 && c.height===400 &&
        Math.abs(c.clientWidth-2.5*c.clientHeight)<6,original),'个人资料应复用横向签名画布');
      if(await save.isVisible()){
        const box=await save.boundingBox(),screen=page.viewportSize();
        assert.ok(box.y>=0 && box.y+box.height<=screen.height+1 && box.x>=0 && box.x+box.width<=screen.width+1);
        assert.ok(await save.evaluate(b=>{
          const r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }),'保存按钮不能被遮挡');
      }
    }
    async function open(){
      await $('#who:enabled').waitFor();
      if(await $('#whopop').isHidden())await $('#who').tap();
      await $('#salesPick button').first().tap();await $('#mySignature').tap();
      await canvas.waitFor();original=await canvas.elementHandle();await profile();
    }
    async function pad(trigger){
      if(trigger)await trigger.tap();
      await $('#signatureDialog.is-expanded').waitFor();await header.waitFor({state:'hidden'});
      const {width:w,height:h}=page.viewportSize();
      const box=await dialog.boundingBox();
      assert.ok(Math.abs(box.x)+Math.abs(box.y)+Math.abs(box.width-w)+Math.abs(box.height-h)<3,
        `${w}x${h} 全屏未覆盖工作台: ${JSON.stringify(box)}`);
      assert.ok(await save.isHidden());
      const issues=await original.evaluate((c,portrait)=>{
        const rect=id=>document.getElementById(id).getBoundingClientRect();
        const r=c.getBoundingClientRect(),head=rect('signatureHead'),bad=[];
        if(c!==document.getElementById('signatureCanvas') || c.width!==1000 || c.height!==400)bad.push('画布变更');
        const [long,short]=portrait?[r.height,r.width]:[r.width,r.height];
        if(long<.75*Math.max(innerWidth,innerHeight) || Math.abs(long-short*2.5)>6)bad.push('画布方向或比例');
        if(portrait?head.left<r.right-1 || head.height<head.width:head.bottom>r.top+1 || head.width<head.height)bad.push('工具栏方向');
        for(const id of ['signatureCanvas','signaturePadCancel','signatureUndo','signatureRewrite','signaturePadDone']){
          const el=document.getElementById(id),b=rect(id);
          if(!b.width || !b.height || b.left<0 || b.top<0 || b.right>innerWidth+1 || b.bottom>innerHeight+1 ||
            !el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))bad.push(id);
        }
        return bad;
      },h>w);
      assert.deepEqual(issues,[],`${w}x${h}: ${issues.join(', ')}`);
    }
    async function stroke(path){
      const b=await canvas.boundingBox(),portrait=page.viewportSize().height>page.viewportSize().width;
      for(const [i,[x,y]] of path.entries()){
        const point={x:b.x+b.width*(portrait?1-y:x),y:b.y+b.height*(portrait?x:y)};
        await input.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[point]});
      }
      await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      // 在原图两端取样，防止仅有墨迹却出现旋转、镜像或触点偏移。
      assert.ok(await canvas.evaluate((c,points)=>points.every(([x,y])=>c.getContext('2d')
        .getImageData(x*c.width-8,y*c.height-8,16,16).data.some((v,i)=>i%4===3 && v)),[path[0],path.at(-1)]),
        '触屏落笔与原图坐标不符');
    }

    await page.goto(origin+'/console/#/sales');await open();
    const blank=await bitmap(),initial=await read();assert.equal(initial.signature,'');
    await pad(canvas);await stroke(curve);await cancel.tap();await profile();
    assert.ok(await bitmap()===blank && await save.isHidden());

    await phone.fill('020-00000022');await pad($('#signatureExpand'));await stroke(curve);
    const first=await bitmap();assert.ok(first!==blank);await shot('portrait');
    await page.setViewportSize({width:height,height:width});await pad();assert.ok(await bitmap()===first);
    await stroke(arc);assert.ok(await bitmap()!==first);await $('#signatureUndo').tap();assert.ok(await bitmap()===first);
    await stroke(arc);const draft=await bitmap();await shot('landscape');
    await page.setViewportSize({width,height});await pad();assert.ok(await bitmap()===draft);
    await page.setViewportSize({width:height,height:width});await pad();
    await done.tap();await profile();await shot('landscape-preview');
    assert.ok(await canvas.evaluate(c=>{
      const box=c.getBoundingClientRect(),body=c.closest('.pb-b').getBoundingClientRect();
      return box.top>=body.top-1 && box.bottom<=body.bottom+1;
    }),'横屏退出后应看到完整签名预览');
    await page.setViewportSize({width,height});await profile();await shot('draft');
    assert.ok(await bitmap()===draft && await save.isVisible() && await save.isEnabled());
    assert.equal(posts.length,0);assert.deepEqual(await read(),initial);

    await pad(canvas);assert.ok(await bitmap()===draft);
    await $('#signatureRewrite').tap();assert.ok(await bitmap()===blank && await done.isDisabled());
    await stroke(arc);await page.keyboard.press('Escape');await profile();
    assert.ok(await bitmap()===draft);assert.equal(await phone.inputValue(),'020-00000022');
    assert.equal(posts.length,0);assert.deepEqual(await read(),initial);
    await save.tap();await dialog.waitFor({state:'hidden'});
    assert.equal(posts.length,1);assert.equal(posts[0].url(),api);assert.ok(posts[0].postDataJSON().signature===draft);
    const saved=await read();assert.ok(saved.signature===draft && saved.revision===initial.revision+1);

    await page.reload();await open();await img.waitFor();
    assert.ok(await img.getAttribute('src')===draft && await bitmap()===blank);
    assert.deepEqual(await img.evaluate(async i=>{await i.decode();return [i.naturalWidth,i.naturalHeight];}),[1000,400]);
    await pad(canvas);await stroke(arc);await cancel.tap();await profile();
    assert.ok(await img.isVisible() && await img.getAttribute('src')===draft && await bitmap()===blank && await save.isHidden());
    assert.equal(await phone.inputValue(),'020-00000022');assert.deepEqual(await read(),saved);
    await $('#signatureClose').tap();await page.locator('#tab-lab-oa').tap();
    await page.locator('#tab-lab-oa[aria-selected="true"]').waitFor();await page.locator('#tab-sales').tap();
    await $('#mySignature').waitFor();assert.equal(posts.length,1);assert.deepEqual(errors,[]);
    console.log('PASS',width,'工作台全屏签名、触屏旋转、撤销重写、取消恢复、草稿保存回读与导航');
  }finally{await context.close();server.closeAllConnections();server.close();}
}

try{for(const [w,h] of [[390,844],[320,568]])await check(w,h);}
finally{await browser.close();}
