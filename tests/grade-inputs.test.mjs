import test from 'node:test';
import assert from 'node:assert/strict';
import gradeInputs from '../yunzhun-light-oa/grade-inputs.cjs';
import {reviewScenario} from '../demo/lab-scenarios.mjs';
import {previewDraft} from '../demo/host.mjs';

const values={grade:'B',fvol:'0.5',fconc:'8.46 × 10⁵',fviab:'96.6',fclump:'0',fdebris:'3'};
test('四项必须齐全，旧等级、缓存总量、图片预览和无效数字不能补缺',()=>{
  assert.ok(gradeInputs.complete(values));
  assert.equal(gradeInputs(values).fconc,846000);
  for(const key of ['fvol','fconc','fviab','fclump','fdebris']){
    for(const raw of ['',null,undefined,'  ','-1','12abc',[],Infinity])
      assert.equal(gradeInputs.complete({...values,__ftotal:'28万',countRead:{values},[key]:raw}),false,key);
  }
  for(const k of ['fviab','fclump','fdebris']){
    assert.ok(gradeInputs.complete({...values,[k]:0}));
    assert.ok(!gradeInputs.complete({...values,[k]:'100.1%'}));
  }
});

test('手动审核与整单确认都不能跳过四项检查；无等级时仍可保存草稿',()=>{
  const state={rev:1,previewScenarios:1,ORDERS:[{id:'o'}],ORD:{o:{}},OID:'o',LIBRARIES:[],LD:{},
    SAMPLES:[{id:'s',oid:'o',st:{dissoc:{state:'待审核'}}}],D:{s:{dissoc:{...values,fdebris:''}}}};
  const review={rev:1,sampleId:'s',grade:'B'};
  const viewer={ok:true,id:'reviewer',name:'复核员',canReviewGrades:true};
  assert.equal(reviewScenario(state,review,viewer),null);
  const sent=structuredClone(state);
  sent.SAMPLES[0].st.dissoc={state:'已提交',review:{state:'passed',grade:'A'}};
  assert.equal(previewDraft(state,{state:sent,baseState:state}),null);
  sent.SAMPLES[0].st.dissoc={};assert.ok(previewDraft(state,{state:sent,baseState:state}));
  state.D.s.dissoc.fdebris='0';
  assert.equal(reviewScenario(state,review,viewer),null,'实际初评为 A，不能凭旧的 B 级标记进入审核');
  state.D.s.dissoc.fviab='86';
  assert.equal(reviewScenario(state,review),null);
  assert.equal(reviewScenario(state,review,{...viewer,canReviewGrades:false}),null);
  state.SAMPLES[0].st.dissoc.submittedById=viewer.id;
  assert.equal(reviewScenario(state,review,viewer),null);
  state.SAMPLES[0].st.dissoc.submittedById='submitter';
  const approved=reviewScenario(state,{...review,by:'伪造'},viewer).SAMPLES[0].st.dissoc.review;
  assert.deepEqual([approved.grade,approved.by,approved.byId],['B',viewer.name,viewer.id]);
  state.SAMPLES[0].st.dissoc.review=approved;
  assert.equal(reviewScenario(state,review,viewer),null,'已审记录不能重复确认');
});
