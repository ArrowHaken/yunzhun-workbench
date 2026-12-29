// The UI and review endpoint must agree on missing values. The existing grade.js
// owns all thresholds, but its numeric parser also turns malformed text into 0.
function gradeInputs(data={}) {
  function value(key,percent=false){
    const raw=data[key];
    if(typeof raw!=='string' && typeof raw!=='number')return;
    let text=String(raw).trim().replace(/[×xX*]\s*10\s*([⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)/gu,(_,n)=>'e'+n.normalize('NFKC').replace('−','-'))
      .normalize('NFKC').replace(/\s*[×xX*]\s*10\s*\^\s*/,'e').replace(/\s+e/i,'e');
    if(percent)text=text.replace(/\s*%$/,'');
    else text=text.replace(/\s*[×xX*]\s*(10+)$/,(_,factor)=>'e'+(factor.length-1));
    if(!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text))return;
    const n=Number(text);
    if(Number.isFinite(n) && (percent ? n<=100 : n>0))return n;
  }
  const result={fvol:value('fvol'),fconc:value('fconc'),fviab:value('fviab',true),
    fclump:value('fclump',true),fdebris:value('fdebris',true)};
  const total=result.fvol*result.fconc;
  if(!Number.isFinite(total) || total<=0)result.fvol=undefined;
  return result;
}
gradeInputs.complete=data=>Object.values(gradeInputs(data)).every(Number.isFinite);
// A legacy pending flag or a cached grade alone is not a reviewable submission.
gradeInputs.pendingReview=(stage,data,order,rules)=>{
  if(stage?.state!=='待审核' || (stage.review?.state && stage.review.state!=='pending') || !data)return null;
  const values=gradeInputs(data);
  if(!Object.values(values).every(Number.isFinite))return null;
  const result=rules.calc(values,order || {});
  return result.g && rules.needsReview(result) ? result : null;
};
if(typeof module!=='undefined' && module.exports)module.exports=gradeInputs;
else window.gradeInputs=gradeInputs;
