// Local synthetic files and picker events only; this does not exercise iOS hardware.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {chromium} from 'playwright';

const html=readFileSync(new URL('../yunzhun-light-oa/photos.html',import.meta.url),'utf8');
const icons=readFileSync(new URL('../yunzhun-light-oa/order-icons.svg',import.meta.url));
const rows=['one','two'].map(id=>({id,name:id,slots:['left','right'].map(field=>({field,label:field,stage:'recv',file:''}))}));
const order={id:'demo',no:'DEMO',samples:rows,sampleCount:2,missing:0};
const uploads=[],links=[],errors=[];
let reads=0;
const app=createServer(async(req,res)=>{
  const send=(type,body)=>res.writeHead(200,{'content-type':type,'cache-control':'no-store'}).end(body);
  const json=data=>send('application/json',JSON.stringify({ok:true,...data}));
  if(req.url==='/photos.html' || req.url==='/')return send('text/html; charset=utf-8',
    req.url==='/'?html.replace('<html ','<html data-photo-home '):html);
  if(req.url.endsWith('-icons.svg'))return send('image/svg+xml',icons);
  if(req.url==='/api/photo-needs')return json({orders:[order],rev:++reads});
  if(req.url.startsWith('/api/photo/'))return send('image/jpeg',Buffer.from(uploads.at(-1).image.split(',')[1],'base64'));
  if(req.method==='POST'){
    let data='';for await(const part of req)data+=part;
    const body=JSON.parse(data);
    if(req.url==='/api/photo')return json({file:`photo-${uploads.push(body)}.jpg`});
    if(req.url==='/api/photo-link'){
      links.push(body);
      const slot=rows.find(r=>r.id===body.sid)?.slots.find(s=>s.field===body.field);
      if(slot){slot.file=body.file;slot.url='api/photo/'+body.file;}
      return json({});
    }
  }
  res.writeHead(404).end();
});
const browser=await chromium.launch({channel:'chrome'});
app.listen(0,'127.0.0.1');await once(app,'listening');
const root='http://127.0.0.1:'+app.address().port;
async function open(userAgent,platform,touches,home=false){
  const page=await browser.newPage({userAgent,isMobile:!!touches,hasTouch:!!touches,viewport:{width:390,height:844}});
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>new URL(r.request().url()).origin===root?r.continue():r.abort());
  await page.clock.install();
  await page.addInitScript(({platform,touches})=>{
    window.calls=[];
    Object.defineProperties(navigator,{
      platform:{value:platform},maxTouchPoints:{value:touches},
      mediaDevices:{value:{async getUserMedia(){
        calls.push('web');
        if(!window.allowVideo)throw new DOMException('blocked','NotAllowedError');
        const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
        ctx.fillStyle='#226633';
        const stream=window.stream=canvas.captureStream(15);
        const draw=setInterval(()=>stream.active?ctx.fillRect(0,0,300,150):clearInterval(draw),60);
        return stream;
      }}}
    });
    // The initiating button handler must still be on the stack during the native click.
    let buttonEvent;
    document.addEventListener('click',e=>{
      if(e.target.closest('[data-camera]'))buttonEvent=e;
      if(e.target.matches('[data-native]'))calls.push(buttonEvent?.currentTarget?.dataset.camera ?? 'fallback');
    },true);
  },{platform,touches});
  await page.goto(root+(home?'/':'/photos.html'));
  await page.locator('[data-open=demo]').click();
  return page;
}
async function choose(page,selector,capture){
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.locator(selector).tap()]);
  assert.equal(await picker.element().getAttribute('accept'),'image/*');
  assert.equal(await picker.element().getAttribute('capture'),capture);
  return picker;
}
const resume=page=>page.evaluate(()=>{
  for(const hidden of [true,false]){
    Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
  }
  window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  window.postMessage({type:'yunzhun-resume'},location.origin);
});
const mac='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15';
try{
  const page=await open('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)','iPhone',5,true);
  const buffer=Buffer.from(await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1]),'base64');
  const file={name:'photo.png',mimeType:'image/png',buffer};
  const camera=()=>choose(page,'[data-camera="3"]','environment');
  async function save(picker){
    const refreshed=page.waitForResponse(root+'/api/photo-needs');
    await picker.setFiles(file);await refreshed;await page.locator('#busy').waitFor({state:'hidden'});
  }
  const cancelled=await camera();
  await cancelled.element().dispatchEvent('cancel');
  await Promise.all([page.waitForResponse(root+'/api/photo-needs'),
    page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))]);
  await page.locator('#photoRefresh:enabled').waitFor();
  assert.deepEqual(uploads,[]);

  // A picker that silently closes must not keep the refresh button locked.
  const abandoned=await choose(page,'[data-camera="0"]','environment');
  await Promise.all([page.waitForResponse(root+'/api/photo-needs'),page.locator('#photoRefresh').tap()]);
  await page.locator('#photoRefresh:enabled').waitFor();
  await page.locator('[data-st=recv]').tap();
  await abandoned.element().evaluate(input=>{
    const data=new DataTransfer();data.items.add(new File(['late'],'late.png',{type:'image/png'}));
    input.files=data.files;input.dispatchEvent(new Event('change'));
    if(input.isConnected || document.getElementById('busy'))throw Error('旧图位不应再触发上传');
  });

  // Hold an earlier manual refresh until the camera has opened.
  const gate=Promise.withResolvers();
  await page.route('**/api/photo-needs',async r=>{
    await gate.promise;
    await r.fulfill({json:{ok:true,orders:[{...order,no:'STALE'}],rev:-1}});
  },{times:1});
  await Promise.all([page.waitForRequest(root+'/api/photo-needs'),page.locator('#photoRefresh').tap()]);
  // A silent dismissal, then reopening another slot. Late events must not release the new picker.
  const old=await choose(page,'[data-camera="0"]','environment');
  const current=await camera(),before=reads;
  const stale=page.waitForResponse(root+'/api/photo-needs');gate.resolve();await stale;
  await old.element().dispatchEvent('cancel');await old.setFiles(file);
  await resume(page);await page.clock.runFor(7000);
  assert.equal(reads,before);assert.deepEqual(uploads,[]);
  assert.equal(await page.locator('#title').innerText(),order.no);
  assert.ok(await current.element().evaluate(el=>el.isConnected && el.dataset.native==='3'));
  assert.equal(await page.locator('#camera').count(),0);
  await save(current);
  assert.match(await page.locator('[data-camera="3"]').innerText(),/重拍/);
  await save(await camera());
  await save(await choose(page,'[data-up="0"]',null));
  assert.deepEqual(await page.evaluate(()=>calls),['3','0','0','3','3']);
  assert.deepEqual(uploads.map(body=>body.name),['right','right','left']);
  assert.deepEqual(links,[
    {sid:'two',stage:'recv',field:'right',file:'photo-1.jpg',previous:''},
    {sid:'two',stage:'recv',field:'right',file:'photo-2.jpg',previous:'photo-1.jpg'},
    {sid:'one',stage:'recv',field:'left',file:'photo-3.jpg',previous:''}
  ]);
  await page.close();
  console.log('PASS iPhone 同步系统相机、取消与重开、回前台、重拍、相册和图位关联');

  for(const [ua,platform] of [['Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)','iPad'],[mac,'MacIntel']]){
    const tablet=await open(ua,platform,5);
    const picker=await choose(tablet,'[data-camera="1"]','environment');
    assert.deepEqual(await tablet.evaluate(()=>calls),['1']);
    assert.equal(await tablet.locator('#camera').count(),0);
    await picker.setFiles([]);await tablet.close();
  }
  console.log('PASS iPad 和 iPad 桌面模式直接进入原生文件选择');

  const android=await open('Mozilla/5.0 (Linux; Android 14)','Linux armv8l',5);
  for(const [button,capture] of [['#nativeCamera','environment'],['#pickAlbum',null]]){
    await android.locator('[data-camera="2"]').tap();
    await android.locator('#camera[data-mode=error]').waitFor();
    const picker=await choose(android,button,capture);await picker.setFiles([]);
    assert.equal(await android.locator('#camera').count(),0);
  }
  assert.deepEqual(await android.evaluate(()=>calls),['web','fallback','web']);
  await android.evaluate(()=>{window.allowVideo=true;});
  await android.locator('[data-camera="1"]').tap();
  await android.locator('#camera[data-mode=live] #shutter:enabled').waitFor();
  await android.locator('#closeCamera').tap();
  assert.equal(await android.evaluate(()=>stream.active),false);
  await android.close();
  const desktop=await open(mac,'MacIntel',0);
  assert.equal(await desktop.locator('[data-camera]').count(),0);
  assert.equal(await desktop.locator('[data-up]:not([capture])').count(),4);
  assert.equal(uploads.length,3);assert.deepEqual(errors,[]);
  console.log('PASS 非 iOS 网页取景、释放镜头及权限失败降级、普通桌面选图');
}finally{
  await browser.close();app.closeAllConnections();app.close();
}
