import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from 'playwright';
import sharp from 'sharp';
import {demo} from './preview.mjs';

// Synthetic curves in a fresh loopback store. Never use personal images or a running workbench.
const curve=[[.14,.61],[.22,.52],[.30,.39],[.34,.28],[.35,.21],[.34,.18],[.32,.19],[.29,.26],
  [.26,.39],[.24,.53],[.24,.62],[.26,.67],[.29,.66],[.34,.59],[.42,.38],[.44,.31],[.42,.45],
  [.40,.61],[.41,.64],[.44,.60],[.52,.42],[.50,.55],[.51,.60],[.54,.59],[.65,.41],[.67,.41],
  [.65,.48],[.61,.56],[.61,.59],[.64,.59],[.75,.47],[.84,.43]];
const underline=[[.23,.80],[.32,.75],[.51,.69],[.68,.67],[.80,.68]];
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function check(width,height){
  let store;
  const server=demo({checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,orders=structuredClone(store.orders);
  const touch=width<600,errors=[],posts=[];
  const context=await browser.newContext({viewport:{width,height},isMobile:touch,hasTouch:touch,
    deviceScaleFactor:touch?2:1,locale:'zh-CN',serviceWorkers:'block'});
  context.setDefaultTimeout(5000);
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage(),input=await context.newCDPSession(page),$=s=>page.locator(s);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST')posts.push(r);});
  const dialog=$('#signatureDialog'),canvas=$('#signatureCanvas'),img=$('#signaturePreview img');
  const padDone=$('#signaturePadDone'),padCancel=$('#signaturePadCancel');
  const save=$('#signatureSave'),cancel=$('#signatureCancel'),undo=$('#signatureUndo'),rewrite=$('#signatureRewrite');
  const bitmap=()=>canvas.evaluate(c=>c.toDataURL());
  const read=()=>fetch(origin+'/sales/api/my-signature').then(r=>r.json());
  const open=async()=>{await $('#mySignature').click();await canvas.waitFor();};
  const select=async n=>{if(await $('#whopop').isHidden())await $('#who').click();await $('#salesPick button').nth(n).click();};
  async function commit(){
    const before=posts.length;
    await save.click();await dialog.waitFor({state:'hidden'});
    assert.equal(posts.length,before+1);assert.equal(posts.at(-1).url(),origin+'/sales/api/my-signature');
    return posts.at(-1).postDataJSON();
  }
  async function stroke(path,kind=touch?'touch':'mouse',abort=false){
    const box=await canvas.boundingBox();
    const points=path.map(([x,y])=>({x:box.x+box.width*x,y:box.y+box.height*y}));
    if(kind==='touch'){
      for(const [i,p] of points.entries())await input.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[p]});
      await input.send('Input.dispatchTouchEvent',{type:abort?'touchCancel':'touchEnd',touchPoints:[]});
    }else{
      const dispatch=(type,p)=>input.send('Input.dispatchMouseEvent',{type,...p,button:'left',buttons:type==='mouseReleased'?0:1,pointerType:kind});
      for(const [i,p] of points.entries())await dispatch(i?'mouseMoved':'mousePressed',p);
      await dispatch('mouseReleased',points.at(-1));
    }
  }
  async function layout(state){
    if(await $('#signatureChoose').isVisible()){
      assert.equal(await $('#signatureChoose').innerText(),'上传签名图片');
      assert.equal(await $('#signatureChoose.pri').count(),0);
    }
    if(state==='draft')assert.ok(await $('#signatureSave.pri:enabled').isVisible());
    const issues=await dialog.evaluate(d=>{
      const elements=[d,...d.querySelectorAll('.pb-b,.pb-f,button,input,canvas,#signatureHead,#signaturePreview')];
      const bad=elements.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id || el.className);
      for(const el of d.querySelectorAll('canvas,.pb-f button,#signatureTools button')){
        const r=el.getBoundingClientRect();if(!r.width)continue;
        for(const x of [r.left+8,r.right-8])for(const y of [r.top+8,r.bottom-8]){
          if(!el.contains(document.elementFromPoint(x,y)))bad.push(el.id+' 被遮挡');
        }
      }
      return bad;
    });
    assert.deepEqual(issues,[],`${width} ${state}: ${issues.join(', ')}`);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/signature-${width}-${state}.png`,animations:'disabled',scale:'css'});
  }
  try{
    await page.goto(origin+'/sales/');await select(0);await open();await layout('empty');
    const blank=await bitmap(),initial=await read();assert.equal(initial.signature,'');
    await stroke([[.5,.5]]);await padCancel.waitFor();await layout('expanded');
    await stroke([[.5,.5],[.501,.501]]);
    assert.ok(await save.isHidden() && await undo.isDisabled());assert.ok(await bitmap()===blank);
    assert.ok(await padDone.isDisabled());await padCancel.click();
    await save.evaluate(b=>b.click());assert.equal(posts.length,0);

    await stroke(curve);const first=await bitmap();assert.ok(first!==blank);
    await stroke(underline,'pen');assert.ok(await bitmap()!==first);
    await undo.click();assert.ok(await bitmap()===first);
    await undo.click();assert.ok(await bitmap()===blank && await save.isDisabled());
    await stroke(curve);await rewrite.click();assert.ok(await bitmap()===blank && await save.isDisabled());
    await cancel.click();assert.ok(await save.isHidden());assert.equal(posts.length,0);

    await $('#signaturePhone').fill('020-00000020');await stroke(curve);await stroke(underline);
    assert.equal(await $('#signatureContact input:focus').count(),0);
    const draft=await bitmap();assert.ok(draft!==blank);await layout('draft');
    await $('#signatureExpand').focus();await page.keyboard.press('Enter');await padDone.waitFor();
    await layout('expanded-draft');assert.ok(await bitmap()===draft);
    await rewrite.click();assert.ok(await bitmap()===blank && await padDone.isDisabled());
    await page.keyboard.press('Escape');await padCancel.waitFor({state:'hidden'});
    assert.ok(await bitmap()===draft && await save.isEnabled() && await dialog.isVisible());
    if(touch){
      await page.setViewportSize({width:height,height:width});
      await $('#signatureHead').evaluate(el=>{
        const body=el.parentElement;
        body.scrollTop+=el.getBoundingClientRect().top-body.getBoundingClientRect().top;
      });
      await layout('landscape');assert.ok(await bitmap()===draft);
      await page.setViewportSize({width,height});await canvas.scrollIntoViewIfNeeded();
    }
    assert.deepEqual(await read(),initial);assert.equal(posts.length,0);
    const sent=await commit();assert.equal(sent.sellerId,initial.sellerId);assert.equal(sent.revision,initial.revision);
    assert.ok(sent.signature===draft && draft.startsWith('data:image/png;base64,'));
    const data=Buffer.from(draft.split(',')[1],'base64');assert.ok(data.length<=350*1024);
    const alpha=(await sharp(data).stats()).channels[3];assert.equal(alpha.min,0);assert.equal(alpha.max,255);
    await page.reload();await select(0);await open();await layout('saved');
    assert.ok(await img.getAttribute('src')===draft && await bitmap()===blank);
    assert.equal(await $('#signaturePhone').inputValue(),'020-00000020');

    await stroke([[.4,.4]]);await padCancel.waitFor();assert.ok(await img.count()===0);
    if(touch)await stroke(underline,'touch',true);
    assert.ok(await bitmap()===blank && await padDone.isDisabled());await padCancel.click();
    assert.ok(await img.isVisible() && await bitmap()===blank && await save.isHidden());
    await rewrite.click();assert.ok(await save.isDisabled());await cancel.click();
    await stroke(underline);await rewrite.click();await save.evaluate(b=>b.click());await cancel.click();
    assert.ok(await img.getAttribute('src')===draft && (await read()).signature===draft);
    await stroke(underline);await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
    await select(1);await open();assert.equal(await img.count(),0);assert.ok(await bitmap()===blank);
    assert.equal(await $('#signaturePhone').inputValue(),'');assert.equal(posts.length,1);
    await $('#signatureClose').click();await select(0);await open();

    const file={name:'curve.webp',mimeType:'image/webp',buffer:await sharp(data).flop().webp().toBuffer()};
    async function upload(){
      const [picker]=await Promise.all([page.waitForEvent('filechooser'),$('#signatureChoose').click()]);
      await picker.setFiles(file);await cancel.waitFor();assert.ok(await canvas.isHidden());
    }
    await upload();await cancel.click();assert.ok(await img.getAttribute('src')===draft);
    await upload();await layout('upload');const uploaded=await img.getAttribute('src');
    assert.ok(uploaded.startsWith('data:image/webp;') && (await read()).signature===draft);
    await commit();await open();assert.ok(await img.getAttribute('src')===uploaded);
    await $('#signatureName').fill('示例甲');await stroke(underline);await cancel.click();
    const profile=await commit();assert.equal(profile.displayName,'示例甲');assert.ok(!('signature' in profile));
    await open();assert.ok(await img.getAttribute('src')===uploaded);
    await stroke(curve);const replacement=await bitmap();assert.ok((await read()).signature===uploaded);
    await commit();await open();assert.ok(await img.getAttribute('src')===replacement);
    await $('#signatureClear').click();await cancel.click();assert.ok((await read()).signature===replacement);
    await $('#signatureClear').click();assert.equal((await commit()).signature,'');
    assert.equal((await read()).signature,'');assert.equal(posts.length,5);
    assert.deepEqual(store.orders,orders);assert.deepEqual(errors,[]);
    console.log('PASS',width,'手写、笔输入、撤销重写、保存回读、误触与取消保护、账号隔离、上传、资料编辑和清除');
  }finally{await context.close();server.closeAllConnections();server.close();}
}

try{for(const [w,h] of [[1366,850],[390,844],[320,568]])await check(w,h);}
finally{await browser.close();}
