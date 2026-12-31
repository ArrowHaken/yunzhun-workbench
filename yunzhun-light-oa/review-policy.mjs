import {isDeepStrictEqual} from 'node:util';
import gradeInputs from './grade-inputs.cjs';

export function mayReview(state,sample,viewer){
  if(!viewer?.ok || !viewer.id || !viewer.name || viewer.canReviewGrades!==true)return false;
  const stage=sample?.st?.dissoc,order=state.ORDERS.find(o=>o.id===sample?.oid);
  if(!order || order.arch?.at || order.archivedAt || order.voided || order.deletedAt || order.cancelled ||
      stage?.state!=='待审核' || sample.sourceSampleId || sample.voided || sample.deletedAt || state.D?.[sample.id]?.voided)return false;
  if(viewer.canReviewOwnGrades===true)return true;
  return stage.submittedById ? stage.submittedById!==viewer.id : (stage.review?.by || stage.by)!==viewer.name;
}

// Normal saves may submit or reopen a record, but only the review endpoint can sign it.
export function guardSubmissions(before,after,viewer,rules){
  const previous=new Map(before.SAMPLES.map(row=>[row.id,row.st?.dissoc]));
  for(const {id,oid,st} of after.SAMPLES){
    const old=previous.get(id),stage=st?.dissoc;
    const data=after.D[id]?.dissoc,was=before.D[id]?.dissoc;
    const closed=s=>['已提交','待审核','已通过'].includes(s?.state) || s?.review?.state==='passed';
    if(!closed(stage)){
      if(stage?.review && !isDeepStrictEqual(stage.review,old?.review))return false;
      if(closed(old) && old.review && stage){
        stage.reviewHistory=[...(old.reviewHistory || []),structuredClone(old.review)];
        delete stage.submittedById;
      }
      continue;
    }
    if(closed(old)){
      if(!isDeepStrictEqual(stage,old) || ['grade','fvol','fconc','fviab','fclump','fdebris'].some(k=>was?.[k]!==data?.[k]))return false;
      continue;
    }
    if(!gradeInputs.complete(data))return false;
    const result=rules().calc(gradeInputs(data),before.ORD[oid]?.order || {});
    const pending=rules().needsReview(result);
    if(!result.g || stage.state!==(pending?'待审核':'已提交') || stage.review?.state!==(pending?'pending':'passed') ||
        stage.review.grade!==result.g || Boolean(stage.review.auto)!==!pending)return false;
    stage.submittedById=viewer?.id || '';
    stage.by=viewer?.name || '实验员';
    stage.review={state:pending?'pending':'passed',by:stage.by,at:stage.at,grade:result.g,...(pending?{}:{auto:true})};
    if(old?.reviewHistory)stage.reviewHistory=structuredClone(old.reviewHistory);
    else delete stage.reviewHistory;
    if(pending)delete data.grade;else data.grade=result.g;
  }
  return true;
}
