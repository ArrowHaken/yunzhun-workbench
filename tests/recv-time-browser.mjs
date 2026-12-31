import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {demo} from './preview.mjs';

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const oid='lab-PO-1222-01';

async function check(width){
  const server=demo({original:true,monthly:true}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const page=await browser.newPage({viewport:{width,height:844},isMobile:width<500,hasTouch:width<500,
    locale:'zh-CN',timezoneId:'UTC',serviceWorkers:'block',reducedMotion:'reduce'});
  const $=s=>page.locator(s);
  try{
    page.setDefaultTimeout(6000);
    await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await page.clock.setFixedTime(new Date('2026-12-27T18:34:00Z'));
    await page.goto(origin+'/lab/');
    await $(`[data-open="${oid}"] .oc-open`).click();
    await $('.top-prog [data-si="1"]').click();
    const now=$('.quick[data-k=arrtime] [data-v="现在"]');
    await now.waitFor();
    const [date,time,today,yesterday,button]=await Promise.all([
      $('#in_recv_arrive'),$('#in_recv_arrtime'),$('.quick[data-k=arrive] [data-v="今天"]'),
      $('.quick[data-k=arrive] [data-v="昨天"]'),now
    ].map(el=>el.boundingBox()));
    assert.ok(Math.abs(button.x-today.x)<1,`${width}: 现在与今天未对齐 (${button.x}, ${today.x})`);
    assert.equal(time.width,date.width);
    assert.deepEqual([button.width,button.height],[today.width,today.height]);
    assert.ok(button.x+button.width<=width && yesterday.x+yesterday.width<=width);
    const wrapped=today.y>=date.y+date.height;
    if(wrapped){
      assert.ok(button.y>=time.y+time.height && button.y-time.y-time.height<=8);
    }else{
      const gap=button.x-time.x-time.width;
      assert.ok(gap>0 && gap<=16 && Math.abs(gap-(today.x-date.x-date.width))<1);
      assert.ok(Math.abs(button.y+button.height/2-time.y-time.height/2)<1);
    }

    const value=key=>$(`#in_recv_${key} .pv`).innerText();
    const before=await value('arrive');
    assert.notEqual(await value('arrtime'),'02:34');
    await now.click();
    assert.equal(await value('arrtime'),'02:34');
    assert.equal(await value('arrive'),before);
    console.log('PASS',width,wrapped?'快捷键换行':'快捷键同行','送达时间对齐、北京时间回填、送达日期不变');
  }finally{await page.close();server.closeAllConnections();server.close();}
}

try{for(const width of [1440,390,365,364,320])await check(width);}
finally{await browser.close();}
