// Shared by the two hosted demo URLs. No fallback to live services for demo requests.
import {request} from 'node:http';
import {readFileSync} from 'node:fs';
import {extname} from 'node:path';
import {sellers,demoCustomers} from './roles.mjs';
import {projectKey} from './project-confirmation.mjs';
import {reviewCookie} from './review-session.mjs';

const read=name=>readFileSync(new URL(name,import.meta.url));
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.html':'text/html'};
const siteIds=['yunzhun-console','yunzhun-console-preview'];
const send=(res,status,data,type='application/json; charset=utf-8')=>{
  const body=Buffer.isBuffer(data) ? data : Buffer.from(typeof data==='string'?data:JSON.stringify(data));
  res.writeHead(status,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff','content-length':body.length});
  res.end(body);
};
const status=(res,code,error)=>send(res,code,{ok:false,error});
async function collect(input,max){
  const chunks=[];let size=0;
  for await(const c of input){size+=c.length;if(size>max)throw Error('超出限制');chunks.push(c);}
  return Buffer.concat(chunks);
}

export function demoGateway(appId,{staff=18831,customer=18832,origin='https://artifact.catsco.cc'}={}){
  if(!siteIds.includes(appId))throw Error('错误的工作台入口');
  const {files,apps,version}=JSON.parse(read('assets.json'));
  const routes=new Map(Object.entries(files));
  const customerIds=sellers.map((_,i)=>demoCustomers().filter(c=>c.owner===i).map(c=>c.id));
  const base='/'+appId,portal=origin+base+'/app/customer-portal/';
  function portalLink(value,version){
    const link=new URL(value,origin);
    const key=link.pathname==='/customer/'?link.searchParams.get('sign'):
      link.pathname==='/sign.html'?projectKey({token:link.searchParams.get('t'),version}):'';
    if(!/^[a-f0-9]{64}$/.test(key))throw Error('错误的签认地址');
    return portal+'?sign='+key;
  }
  function staticFile(path,res){
    const file=routes.get(path);
    if(!file)return false;
    const type=types[extname(file)];
    if(!type)throw Error('静态文件类型不匹配');
    let content=read(file);
    if(file.endsWith('.html') || file.endsWith('yz-adapter.js')){
      content=content.toString().replaceAll('__YZ_DEMO_MOUNT__',base);
    }
    send(res,200,content,type+'; charset=utf-8');return true;
  }
  async function serve(req,res,url){
    res.setHeader('x-yunzhun-release',version);
    const method=req.method,reading=method==='GET' || method==='HEAD';
    const p=url.pathname;
    if(reading){
      if(p.startsWith('/app/customer-portal/'))res.setHeader('referrer-policy','no-referrer');
      if(p==='/api/apps')return send(res,200,{ok:true,apps,version});
      if(p==='/health')return send(res,200,{ok:true,app:appId,version});
      if(p==='/apps.js')return send(res,200,'export const APPS='+JSON.stringify(apps)+';export const appById=id=>APPS.find(a=>a.id===id)||null;', 'text/javascript; charset=utf-8');
      const path=p.replace(/^(\/app\/gridsheet-demo\/)d\/[\w-]+\/?$/,'$1');
      if(staticFile(path,res))return;
    }else if((req.headers.origin && ![origin,'https://artifact.catsco.cn'].includes(req.headers.origin)) || req.headers['sec-fetch-site']==='cross-site'){
      return status(res,403,'请求来源不匹配');
    }
    const match=/^\/app\/([\w-]+)(\/.*)?$/.exec(p);
    if(!match)return status(res,404,'没有这个页面');
    const [,id,rel]=match;
    if(!apps.some(app=>(app.frameId || app.id)===id))return status(res,404,'没有这个应用');
    if(!rel){res.writeHead(302,{location:base+p+'/'+url.search});return res.end();}
    if(!rel.startsWith('/api/') && !['/sign.html','/intake.html'].includes(rel))return status(res,404,'没有这个页面');
    // Derive all demo roles here; never forward a browser-supplied identity or a live cookie.
    const headers={};
    const reviewLogin=id==='lab-oa-demo' && rel==='/api/review-session';
    if(reviewLogin || (id==='lab-oa-demo' && ['/api/me','/api/state','/api/order-record'].includes(rel))){
      const token=reviewCookie(req);
      if(token)headers.cookie='yz_review='+token;
    }
    for(const key of ['content-type','content-length','accept','x-view-token','range','x-directory-revision'])if(req.headers[key])headers[key]=req.headers[key];
    let port=staff,role='staff',user={id:'staff-demo',name:'内勤'},target=rel,body,allowed;
    if(id==='lab-oa-demo')target='/workspace/lab'+rel;
    if(id==='gridsheet-demo')target='/workspace/gridsheet'+rel;
    if(id==='index-ledger')target='/register'+rel;
    if(id==='outsource')target='/outsource'+rel;
    if(id==='mail-archive'){
      if(!reading || rel!=='/api/library-archive' || url.searchParams.get('mail')!=='1')return status(res,403,'仅限档案查阅');
      target='/workspace/mail-archive'+rel;
    }else if(rel==='/api/library-archive'){
      if(!['lab-oa-demo','gridsheet-demo','index-ledger'].includes(id) && !(id==='outsource' && reading && !url.search))return status(res,403,'仅限内部工作台');
      target='/workspace/lab'+rel;
    }
    if(id==='sales'){
      if(req.headers['x-report-view']==='display')headers['x-report-view']='display';
      const seller=req.headers['x-demo-seller']==='2'?1:0;
      role='sales';user=sellers[seller];allowed=customerIds[seller];
      headers['x-test-customers']=JSON.stringify(allowed);
      if(/^\/api\/orders\/lab-[\w-]+\/(?:load-plan|report-sent)$/.test(rel))target='/workspace/sales'+rel;
    }
    if(id==='customer-portal'){
      role='customer';user={id:'demo-report',name:'报告访客'};
      let report=String(headers['x-view-token'] || '').startsWith('qc:');
      if(rel==='/api/lookup' && method==='POST'){
        try {body=await collect(req,4096);report=/^YQ-/i.test(String(JSON.parse(body).code || '').trim());}
        catch{return status(res,400,'查询码格式错误');}
        headers['content-length']=body.length;
      }
      if(report || rel==='/api/project-sign')target='/workspace/customer'+rel;
      else port=customer;
    }
    if(port===staff)Object.assign(headers,{'x-test-role':role,'x-test-id':user.id,'x-test-name':encodeURIComponent(user.name)});
    const fail=()=>res.headersSent?res.destroy():status(res,502,'工作台暂不可用');
    const upstream=request({host:'127.0.0.1',port,method,path:target+url.search,headers,timeout:30000},async reply=>{
      try {
        const code=reply.statusCode || 502;
        if(code===200 && (rel==='/api/ct/list' || rel.endsWith('/sign-link') || (role==='sales' && rel==='/api/orders'))){
          const data=JSON.parse(await collect(reply,16000000));
          if(rel==='/api/ct/list'){
            const clients=(data.customers || []).map(c=>({...c,portalUrl:portal,portalLink:c.code?portal+'?code='+encodeURIComponent(c.code):''}));
            if(role==='sales')return send(res,code,{ok:data.ok,customers:clients.filter(c=>!c.deletedAt && !c.disabled &&
              (allowed.includes(c.id) || c.createdById===user.id)),
              demoIdentity:true,reportPreview:true,suggestedSeller:data.suggestedSeller,portalUrl:portal,
              salesOptions:sellers.map(s=>s.name),demoSellerIds:sellers.map(s=>s.id)});
            data.customers=clients;data.portalUrl=portal;
          }else if(rel==='/api/orders'){
            for(const order of data.orders || [])if(order.signLink)order.signLink=portalLink(order.signLink,order.sign?.version);
          }else if(data.url){
            data.url=portalLink(data.url,data.version);
            delete data.code;
          }
          return send(res,code,data);
        }
        const out={'cache-control':'no-store','x-content-type-options':'nosniff'};
        if(reviewLogin && code===200 && reply.headers['set-cookie']?.[0]?.startsWith('yz_review='))out['set-cookie']=reply.headers['set-cookie'][0];
        for(const k of ['content-type','content-length','content-disposition','content-range','accept-ranges'])if(reply.headers[k])out[k]=reply.headers[k];
        res.writeHead(code,out);reply.on('error',fail).pipe(res);
      } catch { fail(); }
    });
    upstream.on('error',fail).on('timeout',()=>upstream.destroy());
    req.on('aborted',()=>upstream.destroy());
    if(body)upstream.end(body);else req.pipe(upstream);
  }
  return (req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/.well-known/catsco-app.json')return false;
    // Old tabs can finish against the same upstream they originally opened.
    if(appId==='yunzhun-console' && /^\/app\/(lab-oa|gridsheet)(?:\/|$)/.test(url.pathname))return false;
    serve(req,res,url).catch(()=>res.headersSent?res.destroy():status(res,500,'工作台读取失败'));
    return true;
  };
}
