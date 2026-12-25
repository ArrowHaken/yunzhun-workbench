// This artifact has no data directory. Only the demo console owns the photos.
import {createServer,request} from 'node:http';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const appId='yunzhun-photos';
const assets={
  'index.html':'text/html; charset=utf-8',
  'manifest.webmanifest':'application/manifest+json; charset=utf-8',
  'photo-icons.svg':'image/svg+xml',
  'icon-180.png':'image/png','icon-192.png':'image/png','icon-512.png':'image/png'
};
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const sites=new Set(['https://artifact.catsco.cc','https://artifact.catsco.cn']);

export function photoApp(dir,{port=4173,mount='/app/lab-oa-demo'}={}){
  const files=new Map(Object.entries(assets).map(([name,type])=>['/'+name,{type,body:readFileSync(join(dir,name))}]));
  files.set('/',files.get('/index.html'));
  return createServer((req,res)=>{
    const path=req.url.split('?')[0],method=req.method;
    const send=(code,obj)=>res.writeHead(code,{...headers,'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(obj));
    const fail=(code,error)=>send(code,{ok:false,error});
    const read=method==='GET' || method==='HEAD';
    if(read && path==='/.well-known/catsco-app.json')return send(200,{contract:'catsco.artifact-identity.v1',app_id:appId});
    if(read && path==='/health')return send(200,{ok:true,app:appId});
    if(read && files.has(path)){
      const {type,body}=files.get(path);
      return res.writeHead(200,{...headers,'Content-Type':type,'Content-Length':body.length}).end(body);
    }
    const upload=path==='/api/photo',write=upload || ['/api/photo-link','/api/photo-retry','/api/photo-preview','/api/photo-check'].includes(path);
    if(!write && path!=='/api/photo-needs' && !/^\/api\/photo\/local-[a-f0-9-]{36}\.(jpg|png|webp)$/.test(path))
      return fail(404,'没有这个页面');
    if(method!==(write?'POST':'GET'))return fail(405,'请求方式不正确');
    const forward={};
    if(write){
      const origin=req.headers.origin;
      if((!sites.has(origin) && origin!==`http://127.0.0.1:${req.socket.localPort}`) || req.headers['sec-fetch-site']==='cross-site')
        return fail(403,'请求来源不匹配');
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return fail(415,'请使用 JSON');
      if(Number(req.headers['content-length'])>(upload?16*1024*1024+2048:4096))return fail(413,'上传内容过大');
      forward['content-type']='application/json';
      if(req.headers['content-length'])forward['content-length']=req.headers['content-length'];
      if(sites.has(origin))forward.origin=origin;
    }
    // Never forward a visitor identity, cookies, arbitrary targets or redirects.
    const unavailable=()=>res.headersSent?res.destroy():fail(502,'拍照服务暂不可用，请重试');
    const upstream=request({host:'127.0.0.1',port,method,path:mount+path,headers:forward,timeout:30000},reply=>{
      const type=reply.headers['content-type'] || '';
      if(!/^(application\/json|image\/(jpeg|png|webp))(;|$)/i.test(type)){
        reply.resume();return unavailable();
      }
      res.writeHead(reply.statusCode,{...headers,'Content-Type':type});
      reply.on('error',unavailable).pipe(res);
    });
    upstream.on('timeout',()=>upstream.destroy()).on('error',unavailable);
    req.on('aborted',()=>upstream.destroy());
    req.pipe(upstream);
  });
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  photoApp(fileURLToPath(new URL('./public/',import.meta.url))).listen(18841,'127.0.0.1');
}
