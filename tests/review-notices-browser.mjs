import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

// Only the UI runs. Eligibility is a fixture value; no business rules or review writes.
const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const base='http://127.0.0.1:19007/lab/';
const assets={
  '':source('reference-ui/yunzhun-light-oa/index.html'),
  'sync.js':source('reference-ui/yunzhun-light-oa/sync.js'),
  'collaboration.js':source('reference-ui/yunzhun-light-oa/collaboration.js'),
  'app.js':source('yunzhun-light-oa/app.js'),
  'order-list.css':source('yunzhun-light-oa/order-list.css'),
  'order-icons.svg':source('yunzhun-light-oa/order-icons.svg'),
  'fields.js':`window.FIELDS={previewFlow:location.search!=='?standard',stages:[
    {k:'order',n:'详情',s:'详情',pg:[]},
    {k:'dissoc',n:'确认',s:'确认',pg:[{n:'记录',f:[['label','标记','text']]}]}
  ]};`,
  'grade.js':`window.gradeInputs=d=>d;
    gradeInputs.pendingReview=(_,d)=>d?.eligible ? {g:'B',why:'依据 '+d.label} : null;
    window.GRADE={desc:{},calc:d=>({g:d?.label?'X':'',lack:[],eligible:d?.eligible}),needsReview:r=>r.eligible};`
};
const pending={state:'待审核',submittedById:'other',review:{state:'pending'}};
const passed={state:'已提交',review:{state:'passed'}};
const exempt={state:'已提交',review:{state:'passed',auto:true}};
function fixture(...items){
  const state={rev:1,OID:'o',ORDERS:[{id:'o',no:'TEST'}],ORD:{o:{order:{}}},SAMPLES:[],D:{}};
  for(const [id,stage,eligible=true,extra] of items){
    state.SAMPLES.push({id,oid:'o',name:id,st:{dissoc:stage},...extra});
    state.D[id]={dissoc:eligible===null?{}:{label:id,eligible}};
  }
  return state;
}

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{
  const page=await browser.newPage({serviceWorkers:'block'}),errors=[];
  page.setDefaultTimeout(3500);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.text().startsWith('[render]'))errors.push(m.text());});
  const $=s=>page.locator(s);
  const audit=id=>$(`[data-rv-row="${id}"] + .rv-decision [data-rv-audit="${id}"]`);
  const picked=id=>audit(id).locator('[data-grade-set][aria-pressed=true]').getAttribute('data-grade-set');
  let viewer={id:'viewer',name:'虚构用户'},saveResult,rejectReview;
  let state=fixture(['one',exempt,false],['two',pending],['three',passed],['four',pending,null],
    ['five',{}],['six',pending,true,{voided:true}],['seven',pending,true,{sourceSampleId:'two'}]);
  await page.route('**/*',async route=>{
    const req=route.request();
    if(!req.url().startsWith(base))return route.abort();
    const key=req.url().slice(base.length).split('?')[0];
    if(key==='api/state' && req.method()==='POST' && req.postDataJSON().action==='grade_review' && rejectReview){
      const status=rejectReview;rejectReview=null;
      return route.fulfill({status,json:{ok:false,error:'审核被拒绝'}});
    }
    if(key==='api/state' && req.method()==='POST' && !req.postDataJSON().action){
      const submitted=req.postDataJSON().state;
      const first=submitted.SAMPLES[0];
      // The editor may autosave the draft before the confirmation arrives.
      const isDraft=first.id==='draft' && !first.st.dissoc.state;
      if(!isDraft && (!saveResult || first.id!=='draft' || first.st.dissoc.state!=='待审核')){
        errors.push('非预期的状态保存');return route.abort();
      }
      const ok=isDraft || await saveResult;
      if(!isDraft)saveResult=null;
      if(ok)state={...submitted,rev:state.rev+1};
      return route.fulfill({json:{ok,rev:state.rev,state}});
    }
    if(req.method()!=='GET'){
      errors.push('Unexpected write: '+key);return route.abort();
    }
    if(key==='api/me')return route.fulfill({json:{ok:true,authenticated:true,viewer}});
    if(key==='api/state')return route.fulfill({json:{ok:true,rev:state.rev,state,me:{id:viewer.id}}});
    if(key==='api/order-record')return route.fulfill({json:{ok:true,rev:state.rev}});
    const type=key.endsWith('.css')?'text/css':key.endsWith('.svg')?'image/svg+xml':key?'text/javascript':'text/html';
    return route.fulfill({contentType:type,body:assets[key] || ''});
  });
  const enter=async()=>{await $('.oc-open').click();await $('.rp2[data-si="1"]').click();};
  const badge=n=>$('.rnav-i[id^=railReview] .rnav-n').filter({hasText:new RegExp('^'+n+'$')}).waitFor({state:'attached'});
  const refresh=()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.goto(base);
  await badge(1);
  await enter();
  assert.match(await $('.pg-h').innerText(),/免审/);
  assert.match(await $('.pg-in').innerText(),/1 份待审核/);
  await $('[data-rv-open]').click();
  await audit('two').waitFor();
  assert.equal(await $('.rv-header .stab,[data-rv-pick]').count(),0);
  assert.equal(await $('.rv-audit').count(),1);
  assert.match(await audit('two').innerText(),/待审核 · 只读/);
  assert.equal(await $('[data-grade-review]').count(),0);
  await $('[data-rv-back]').click();
  await badge(1);
  assert.equal(await $('[data-rv-sid]').count(),1);
  await $('#railList').click();await $('.oc-open').click();
  await $('[data-rv-open]').waitFor();
  state.SAMPLES[1].st.dissoc=passed;state.rev++;
  await refresh();
  await $('[data-rv-open]').waitFor({state:'detached'});
  await $('#railBack').click();await badge(0);
  await $('#railReviewPreview').click();await $('.rv-list .al-empty').waitFor();
  state.SAMPLES[1].st.dissoc=pending;state.rev++;
  await refresh();await badge(1);await refresh();
  assert.equal(await $('[data-rv-sid="two"]').count(),1);
  await page.reload();await badge(1);
  await $('#railReviewPreview').click();
  assert.equal(await $('[data-rv-sid]').count(),1);
  await page.setViewportSize({width:390,height:844});
  await $('#railList').click();await enter();
  assert.ok(await $('.rv-notice').evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth));

  async function detail(item){
    state=fixture(item);
    await page.reload();await badge(0);await enter();
    assert.equal(await $('[data-rv-open]').count(),0);
  }
  await detail(['old',pending,null]);
  assert.match(await $('.pg-h').innerText(),/待补资料.*未进入审核/);
  await detail(['old',pending,false]);
  assert.match(await $('.pg-h').innerText(),/待重新确认/);
  await detail(['done',passed]);
  assert.match(await $('.pg-h').innerText(),/已审核/);
  for(const ok of [false,true]){
    await detail(['draft',{}]);
    assert.match(await $('.pg-h').innerText(),/草稿未提交/);
    await $('input[data-k="label"]').fill('');
    assert.match(await $('.pg-h').innerText(),/待补资料/);
    state.rev++;
    await refresh();
    assert.equal(await $('input[data-k="label"]').inputValue(),'');
    await $('input[data-k="label"]').fill('draft');
    assert.match(await $('.pg-h').innerText(),/草稿未提交/);
    const hold=Promise.withResolvers();saveResult=hold.promise;
    await $('[data-donestage]').click();await $('#shOk').click();
    assert.match(await $('.pg-h').innerText(),/提交待保存/);
    assert.equal(await $('[data-rv-open]').count(),0);
    hold.resolve(ok);
    if(ok)await $('[data-rv-open="draft"]').waitFor();
    else await $('#toast').filter({hasText:'没保存成功'}).waitFor();
    await $('#railBack').click();await badge(ok?1:0);
    await $('#railReviewPreview').click();
    assert.equal(await $('[data-rv-sid]').count(),ok?1:0);
  }
  viewer={id:'other',name:'虚构审核人',canReviewGrades:true};
  state=fixture(['own',pending],['own2',pending],['own3',pending],['done',passed],['draft',{}]);
  await page.reload();await badge(3);await enter();
  assert.match(await $('.rv-notice').innerText(),/3 份需由实验主管或其他审核账号处理/);
  await $('[data-rv-open]').click();
  await audit('own').filter({hasText:'本账号提交，需实验主管或其他审核账号复核'}).waitFor();
  assert.equal(await $('[data-grade-review],[data-grade-set]').count(),0);
  assert.equal(await $('.rv-audit .rv-readonly').count(),3);
  assert.deepEqual(await $('.rv-audit .revbar-t em').allTextContents(),['依据 own','依据 own2','依据 own3']);
  await $('[data-rv-back]').click();await badge(3);
  assert.equal(await $('[data-rv-sid]').count(),3);
  assert.equal(await $('.rv-action').filter({hasText:'查看'}).count(),3);
  assert.match(await $('[data-rv-sid="own"]').innerText(),/本账号提交 · 只读/);
  viewer={...viewer,canReviewOwnGrades:true};
  await refresh();await badge(3);
  await $('.rv-action').filter({hasText:'审核'}).nth(2).waitFor();
  assert.deepEqual(await $('.rv-action').allTextContents(),['审核','审核','审核']);
  await $('[data-rv-sid="own"] .rv-action').click();
  await audit('own').locator('[data-grade-review]').waitFor();
  assert.equal(await $('[data-grade-review]').count(),3);
  assert.equal(await $('[data-grade-set]').count(),12);
  assert.equal(await $('.rv-audit .rv-readonly').count(),0);
  await audit('own').locator('[data-grade-set=A]').click();
  await audit('own2').locator('[data-grade-set=D]').click();
  state.D.own.dissoc.label='新标记';state.rev++;
  await refresh();await audit('own').filter({hasText:'依据 新标记'}).waitFor();
  assert.equal(await picked('own'),'B','审核依据变化后不能沿用草选');
  assert.equal(await picked('own2'),'D','无关样品的草选应保留');
  state.D.own.dissoc.label='own';state.rev++;
  await refresh();await audit('own').filter({hasText:'依据 own'}).waitFor();
  assert.equal(await picked('own'),'B','已失效的草选不应恢复');
  await audit('own').locator('[data-grade-set=C]').click();
  rejectReview=409;state.D.own3.dissoc.label='他人修改';state.rev++;
  await audit('own').locator('[data-grade-review]').click();
  await $('#toast.on').filter({hasText:'记录有更新，请重新核对'}).waitFor();
  await audit('own3').filter({hasText:'依据 他人修改'}).waitFor();
  assert.equal(await picked('own'),'B');
  assert.equal(await picked('own2'),'D');
  assert.equal(await $('[data-grade-review]:enabled').count(),3);
  assert.equal(await $('.rv-confirmed').count(),0);
  rejectReview=403;
  viewer={...viewer,canReviewOwnGrades:false};
  await audit('own2').locator('[data-grade-review]').click();
  await $('#toast.on').filter({hasText:'审核被拒绝'}).waitFor();
  await badge(3);
  await $('.rv-action').filter({hasText:'查看'}).nth(2).waitFor();
  assert.equal(await $('[data-grade-review],[data-grade-set]').count(),0);
  await $('[data-rv-sid="own2"]').click();await audit('own2').waitFor();
  assert.equal(await $('.rv-audit .rv-readonly').count(),3);
  assert.equal(await $('[data-grade-review],[data-grade-set]').count(),0);
  const submitted={...pending,submittedById:'submitter'};
  state=fixture(['own',pending],['item',submitted]);
  await page.goto(base+'?standard');await badge(2);
  await $('[data-status="review"] [data-rv-open]').click();
  await $('[data-rv-row="item"][aria-current=true]').waitFor();
  await audit('item').locator('[data-grade-review]').waitFor();
  assert.equal(await audit('item').locator('[data-grade-set]').count(),4);
  assert.equal(await audit('own').locator('[data-grade-review],[data-grade-set]').count(),0);
  assert.match(await audit('own').innerText(),/本账号提交/);
  await $('[data-rv-back]').click();
  assert.deepEqual(await $('.rv-action').allTextContents(),['审核','查看']);
  await $('[data-rv-sid="own"] .rv-action').click();
  await $('[data-rv-audit="own"]:focus').waitFor();
  assert.equal(await audit('own').locator('button').count(),0);
  assert.equal(await audit('item').locator('[data-grade-review]').count(),1);
  state=fixture(['item',submitted]);
  await page.reload();await badge(1);
  await $('[data-status="review"] [data-rv-open]').waitFor();
  await enter();await $('[data-rv-open="item"]').waitFor();
  state.SAMPLES[0].st.dissoc=passed;state.rev++;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await $('.pg-h .ok-rev').waitFor();
  assert.equal(await $('[data-rv-open]').count(),0);
  await $('#railBack').click();await badge(0);
  state.SAMPLES[0].st.dissoc=submitted;state.rev++;
  await $('#railReview').click();await badge(1);
  assert.equal(await $('[data-rv-sid="item"]').count(),1);
  state.ORDERS[0].archivedAt='test';state.rev++;
  await refresh();await badge(0);await $('.rv-list .al-empty').waitFor();
  assert.deepEqual(errors,[]);
  console.log('PASS 详情与列表、回执与刷新、缺项与草稿、免审与已审、保存失败、逐行权限、依据变化、版本冲突与撤权、窄屏');
}finally{await browser.close();}
