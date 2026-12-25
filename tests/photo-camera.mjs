// Only synthetic camera streams and a disposable local OA. No hardware or remote writes.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {demo} from './preview.mjs';
import {photoApp} from '../demo/photo-app.mjs';

const {chromium,webkit}=createRequire(import.meta.url)('playwright');
const useWebkit=process.argv.includes('--webkit'),engine=useWebkit?'webkit':'chrome';
const dir=resolve(process.argv[2],'public');
const browser=useWebkit?await webkit.launch():await chromium.launch({channel:'chrome',
  args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return 'http://127.0.0.1:'+s.address().port;};
const app=demo({original:true,monthly:true,readCount:async()=>({fconc:'165000',fviab:'77.8'})}),root=await listen(app);
const photo=photoApp(dir,{port:app.address().port,mount:'/lab'}),url=await listen(photo);
const page=await browser.newPage({viewport:{width:375,height:812},isMobile:true,hasTouch:true,locale:'zh-CN'});
const errors=[],writes=[];
page.setDefaultTimeout(8500);
page.on('pageerror',e=>errors.push(e.message));
page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
await page.addInitScript(chrome=>{
  const devices={};
  const fake=chrome && navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
  window.testCamera={mode:'ok',streams:[],calls:[]};
  const test=window.testCamera;
  Object.defineProperty(devices,'getUserMedia',{value:async options=>{
    test.calls.push(options);
    if(test.mode==='deny')throw new DOMException('blocked','NotAllowedError');
    if(test.mode==='busy')throw new DOMException('busy','NotReadableError');
    if(test.mode==='pending')await new Promise(r=>{test.resolve=r;});
    if(test.mode==='browser'){
      const stream=await fake(options);test.streams.push(stream);return stream;
    }
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    canvas.width=480;canvas.height=640;
    const paint=()=>{
      ctx.fillStyle=test.mode==='black'?'black':'#168565';ctx.fillRect(0,0,480,640);
      if(test.mode!=='black'){
        ctx.fillStyle='white';ctx.fillRect(90,250,300,140);ctx.fillStyle='#193e38';ctx.font='bold 40px sans-serif';
        ctx.fillText('TEST / 02',136,335);ctx.fillRect(Date.now()%480,600,10,16);
      }
    };
    paint();const stream=canvas.captureStream(15);test.streams.push(stream);
    const timer=setInterval(()=>{if(stream.active)paint();else clearInterval(timer);},65);
    return stream;
  }});
  Object.defineProperty(navigator,'mediaDevices',{value:devices,configurable:true});
},!useWebkit);
const $=s=>page.locator(s),tap=s=>$(s).tap();
const setMode=m=>page.evaluate(m=>{testCamera.mode=m;},m);
const live=()=>$('#camera[data-mode=live] #shutter:enabled').waitFor();
const stopped=()=>page.waitForFunction(()=>testCamera.streams.every(s=>s.getTracks().every(t=>t.readyState==='ended')));
const start=async mode=>{await setMode(mode);await $('.sblk').nth(1).locator('[data-camera]').first().tap();};
const state=async()=> (await (await fetch(root+'/lab/api/state')).json()).state;
async function shot(name){
  assert.ok(await $('#camera').evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.scrollHeight<=d.clientHeight+1 &&
    [...d.querySelectorAll('button:not([hidden])')].every(b=>{
      const r=b.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1;
    })));
  if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/${engine}-${name}.png`});
}
try{
  await page.goto(url+'/');await tap('[data-open="lab-PO-1220-01"]');await tap('[data-st=dissoc]');
  const before=await state(),second=$('.sblk').nth(1),sample=await second.locator('.smname').innerText();
  assert.equal(await page.evaluate(()=>testCamera.calls.length),0);
  await start('ok');await live();await shot('live');
  assert.equal(await $('#cameraTitle small').innerText(),sample);
  assert.equal(await $('#camera video').evaluate(v=>v.muted && v.playsInline && !v.paused),true);
  await tap('#flipCamera');await live();
  assert.deepEqual(await page.evaluate(()=>testCamera.calls.map(c=>[c.audio,c.video.facingMode.ideal])),[[false,'environment'],[false,'user']]);
  assert.equal(await page.evaluate(()=>testCamera.streams[0].active),false);
  await tap('#shutter');await $('#usePhoto').waitFor();await stopped();await shot('review');
  assert.equal(await $('#camera canvas').evaluate(c=>c.width===480 && c.height===640 && c.getContext('2d').getImageData(12,12,1,1).data[1]>90),true);
  await tap('#retake');await live();await tap('#shutter');await stopped();assert.deepEqual(writes,[]);
  await tap('#usePhoto');await second.locator('.read-values').filter({hasText:'77.8%'}).waitFor();
  const saved=await state(),values=saved.D['entry-TEST-10'].dissoc;
  assert.equal(values.fconc,'165000');assert.ok(values.countimg__t);
  assert.deepEqual(saved.D['entry-TEST-09'],before.D['entry-TEST-09']);
  assert.deepEqual(writes,['/api/photo','/api/photo-link']);
  console.log('PASS',engine,'后置优先、换镜、取景与重拍、确认后单次上传、第二份样本读数回填');

  await start('black');await $('#camera[data-mode=error]').waitFor();await stopped();
  assert.match(await $('.cam-notice').innerText(),/有效画面/);assert.ok(await $('#shutter').isHidden());await shot('black');
  await setMode('ok');await tap('#retryCamera');await live();await tap('#closeCamera');await stopped();
  await start('pending');await tap('#closeCamera');
  await page.evaluate(()=>{testCamera.resolve();});await stopped();assert.equal(await $('#camera').count(),0);
  await start('ok');await live();
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'));});
  await stopped();await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await $('#camera[data-mode=error]').waitFor();await tap('#retryCamera');await live();await tap('#shutter');await tap('#closeCamera');
  assert.deepEqual(await state(),saved);assert.deepEqual(writes,['/api/photo','/api/photo-link']);
  console.log('PASS',engine,'纯黑帧、延迟授权、后台中断、重试、取消不覆盖已有照片');

  await page.setViewportSize({width:320,height:568});
  for(const [mode,reason,button,capture] of [['deny',/权限/,'#pickAlbum',null],['busy',/占用/,'#nativeCamera','environment']]){
    await start(mode);await $('#camera[data-mode=error]').waitFor();assert.match(await $('.cam-notice').innerText(),reason);await shot(mode);
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),tap(button)]);
    assert.equal(await picker.element().getAttribute('capture'),capture);await picker.setFiles([]);
    assert.equal(await $('#camera').count(),0);
  }
  await page.setViewportSize({width:812,height:375});await start(useWebkit?'ok':'browser');await live();await shot('landscape');
  await page.goBack();await $('#q').waitFor();await stopped();assert.equal(await $('#camera').count(),0);
  assert.deepEqual(await state(),saved);assert.deepEqual(errors,[]);
  console.log('PASS',engine,'权限被拒、设备占用、相册与系统相机、横屏及浏览器返回释放镜头');

  await page.setViewportSize({width:375,height:812});
  await page.goto(root+'/lab/photos.html');await tap('[data-open="lab-PO-1222-01"]');
  await page.evaluate(()=>Object.defineProperty(navigator,'mediaDevices',{value:undefined}));
  await start('ok');await $('#camera[data-mode=error]').waitFor();assert.ok(await $('#retryCamera').isHidden());
  assert.ok(await $('#nativeCamera').isVisible());assert.ok(await $('#pickAlbum').isVisible());await tap('#closeCamera');
  await page.goto(root+'/console/#/lab-oa');
  const lab=page.frameLocator('#stage iframe:not([hidden])');
  await lab.locator('#railPhotos').click();await lab.locator('[data-open="lab-PO-1222-01"]').click();
  await lab.locator('[data-camera]').first().tap();await lab.locator('#camera[data-mode=live]').waitFor();
  const cameraPage=page.frames().find(f=>f.url().endsWith('/lab/photos.html'));
  assert.ok(cameraPage);await cameraPage.waitForFunction(()=>[...document.querySelectorAll('#camera button:not([hidden]) use')]
    .filter(u=>u.parentElement.getClientRects().length).every(u=>u.getBBox().width));
  await tap('#tab-sales');await cameraPage.waitForFunction(()=>!document.querySelector('#camera') && testCamera.streams.every(s=>!s.active));
  assert.deepEqual(await state(),saved);assert.deepEqual(errors,[]);
  console.log('PASS',engine,'无网页相机时可手动选择，工作台切换角色自动关闭取景');
}catch(e){
  console.error(engine,errors,await page.evaluate(()=>({mode:document.querySelector('#camera')?.dataset.mode,
    message:document.querySelector('.cam-notice')?.innerText,requests:testCamera.calls.length})));
  throw e;
}finally{
  await browser.close();for(const s of [photo,app]){s.closeAllConnections();s.close();}
}
