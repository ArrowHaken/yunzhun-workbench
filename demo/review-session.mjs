import {randomUUID,timingSafeEqual} from 'node:crypto';

// Isolated workbench only. Never trust a role, account name, or signature supplied in a draft.
export const reviewCookie=req=>/(?:^|;\s*)yz_review=([a-f0-9-]{36})(?:;|$)/.exec(req.headers.cookie || '')?.[1];

export function reviewSessions(operator,account,secure=false,{previewDesk=false}={}){
  const enabled=!!(account?.id && account.name && account.id!==operator.id && account.password?.length>=12);
  // The isolated preview has its own reviewer, never a login or a role on the lab session.
  const desk=previewDesk===true && !account?.id && !account?.name && !account?.password
    ? Object.freeze({ok:true,id:'preview-grade-desk',name:'评级审核',canReviewGrades:true}) : null;
  const sessions=new Map();
  let failures=0,resetAt=0;
  function current(req){
    const token=reviewCookie(req),expiresAt=sessions.get(token);
    if(!enabled || !expiresAt || expiresAt<=Date.now())return {...operator,canReviewGrades:false};
    return {ok:true,id:account.id,name:account.name,canReviewGrades:true,expiresAt};
  }
  function profile(req,showDesk=false){
    const {id,name,canReviewGrades,expiresAt}=current(req);
    const viewer={id,username:name,canReviewGrades,expiresAt,reviewLogin:enabled};
    if(showDesk && desk)viewer.reviewDesk={id:desk.id,username:desk.name};
    return {authenticated:true,viewer};
  }
  async function handle(req,res,readBody,json){
    const fail=(code,error)=>json(res,code,{ok:false,error});
    if(!enabled || req.method!=='POST' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return fail(403,'未开放此登录入口');
    const input=JSON.parse(await readBody(req,2048));
    const now=Date.now(),ttl=1800;
    for(const [id,end] of sessions)if(end<=now)sessions.delete(id);
    let token='';
    if(input.action!=='logout'){
      if(now>=resetAt){failures=0;resetAt=now+60000;}
      if(failures>=6)return fail(429,'请稍后再试');
      const pass=Buffer.from(typeof input.password==='string'?input.password:''),expected=Buffer.from(account.password);
      if(input.username!==account.name || pass.length!==expected.length || !timingSafeEqual(pass,expected)){
        failures++;return fail(401,'账号或密码不正确');
      }
      failures=0;
      token=randomUUID();sessions.set(token,now+ttl*1000);
    }
    sessions.delete(reviewCookie(req));
    // Browser default path scopes this cookie to the current mount's /api directory.
    res.setHeader('set-cookie','yz_review='+token+'; Max-Age='+(token?ttl:0)+'; SameSite=Strict; HttpOnly'+(secure?'; Secure':''));
    return json(res,200,{ok:true});
  }
  return {current,profile,handle,desk};
}
