import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewSessions} from '../demo/review-session.mjs';
import {mayReview} from '../yunzhun-light-oa/review-policy.mjs';
import {reviewAccount} from './review-login.mjs';

const operator={ok:true,id:'operator',name:'录入员'};
function session(account){
  const api=reviewSessions(operator,account,true);
  const request={method:'POST',headers:{'content-type':'application/json'}};
  const viewer=()=>api.profile(request).viewer;
  async function post(body){
    let code,receipt;
    const response={setHeader(key,value){if(key==='set-cookie')receipt=value;}};
    await api.handle(request,response,async()=>JSON.stringify(body),(_,status)=>{code=status;});
    if(receipt){
      assert.match(receipt,/SameSite=Strict; HttpOnly; Secure/);
      request.headers.cookie=receipt.split(';')[0];
    }
    return code;
  }
  return {viewer,post};
}

test('开放审核登录不等于有审核权限，退出后回到填表人',async()=>{
  const {viewer,post}=session(reviewAccount);
  assert.equal(viewer().reviewLogin,true);
  assert.equal(viewer().canReviewGrades,false);
  assert.equal(await post({username:reviewAccount.name,password:reviewAccount.password}),200);
  assert.equal(viewer().id,reviewAccount.id);
  assert.ok(viewer().canReviewGrades && viewer().expiresAt>Date.now());
  assert.equal(await post({action:'logout'}),200);
  assert.equal(viewer().id,operator.id);
  assert.equal(viewer().canReviewGrades,false);
});

test('审核账号未配置或与填表人同账号时不开放审核',async()=>{
  for(const account of [null,{...reviewAccount,id:operator.id}]){
    const {viewer,post}=session(account);
    assert.equal(viewer().reviewLogin,false);
    assert.equal(await post({username:reviewAccount.name,password:reviewAccount.password}),403);
    assert.equal(viewer().canReviewGrades,false);
  }
});

test('仅有跨账号审核权时不能审本账号提交的行；旧记录按提交人姓名核对',()=>{
  const state={ORDERS:[{id:'o'}]},viewer={ok:true,id:reviewAccount.id,name:reviewAccount.name,canReviewGrades:true};
  const check=by=>mayReview(state,{oid:'o',st:{dissoc:{state:'待审核',...by}}},viewer);
  assert.equal(check({submittedById:viewer.id,by:'改名前'}),false);
  assert.equal(check({by:viewer.name}),false);
  assert.equal(check({review:{by:viewer.name}}),false);
  assert.equal(check({submittedById:operator.id,by:operator.name}),true);
});

test('实验主管可审核本账号的新旧待审记录，仍需有效身份、审核权限和待审状态',()=>{
  const viewer={...operator,canReviewGrades:true,canReviewOwnGrades:true};
  const state={ORDERS:[{id:'o'}]};
  const sample={id:'s',oid:'o',st:{dissoc:{state:'待审核',submittedById:viewer.id}}};
  assert.equal(mayReview(state,sample,viewer),true);
  for(const legacy of [{by:viewer.name},{review:{by:viewer.name}}]){
    assert.equal(mayReview(state,{...sample,st:{dissoc:{state:'待审核',...legacy}}},viewer),true);
  }
  for(const invalid of [{ok:false},{id:''},{name:''},{canReviewGrades:false}]){
    assert.equal(mayReview(state,sample,{...viewer,...invalid}),false);
  }
  for(const invalid of [{voided:true},{sourceSampleId:'s0'},{st:{dissoc:{state:'已提交'}}}]){
    assert.equal(mayReview(state,{...sample,...invalid},viewer),false);
  }
  assert.equal(mayReview({ORDERS:[{id:'o',archivedAt:'test'}]},sample,viewer),false);
});
