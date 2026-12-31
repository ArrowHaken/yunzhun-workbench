import {financeRoutes} from './finance.mjs';
import {businessDate} from './settlement.mjs';
import {templateRoute,templateLibrary} from './templates.mjs';
import {formSnapshot} from './forms.mjs';
import {addService,setServiceItems,deleteReason,removeAddition} from './services.mjs';
import {createRequire} from 'node:module';
import {signatureDocument,customerIntake,confirmOnce,confirmQuote,intakeOnce,listInvites,ownsOrder,requestSignature,saveInvite,saveReceipt} from './operations.mjs';

function myProfile(store,viewer){
  const record=store.sellerSignatures?.find(s=>s.sellerId===viewer.id);
  return {sellerId:viewer.id,name:viewer.name,displayName:record?.displayName,revision:record?.revision ?? 0,
    signature:record?.signature ?? '',phone:String(record?.phone ?? viewer.phone ?? '').trim()};
}
async function validImage(value){
  if(value==='')return true;
  const match=typeof value==='string' && /^data:image\/(png|jpeg|webp);base64,([\w+/]+=*)$/.exec(value);
  if(!match)return false;
  const bytes=Buffer.from(match[2],'base64');
  if(bytes.length>350*1024 || bytes.toString('base64')!==match[2])return false;
  const sharp=createRequire(import.meta.url)('sharp');
  try{
    const input=sharp(bytes,{failOn:'warning',limitInputPixels:12000000});
    const meta=await input.metadata();
    if(meta.format!==match[1] || meta.pages>1)return false;
    await input.raw().toBuffer();
    return true;
  }catch{return false;}
}

// Mount after authentication and CSRF checks, before legacy routes. The
// transaction callback runs under the same lock as all existing store writers.
export function businessRoutes(host){
  const {json,readBody,readStore,writeStore,serial}=host;
  const finance=financeRoutes(host);
  return async function handle(req,res,path,viewer){
    const respond=(code,body)=>{json(res,code,body);return true;};
    if(path==='/api/templates' || path==='/api/notification-templates')return templateRoute(host,req,res,path,viewer,validImage);
    if(path==='/api/my-signature' || path==='/api/my-profile'){
      res.setHeader('Cache-Control','private, no-store');
      const fail=(code,error)=>respond(code,{ok:false,error});
      if(viewer?.role!=='sales' || !viewer.id)return fail(403,'仅销售本人可管理个人资料');
      if(req.method==='GET'){
        const profile=myProfile(await readStore(),viewer);
        // The page header only needs the name. Leave the phone and image out of the initial response.
        if(path==='/api/my-profile'){
          const {sellerId,name,displayName,revision}=profile;
          return respond(200,{ok:true,sellerId,name,displayName,revision});
        }
        return respond(200,{ok:true,...profile});
      }
      if(req.method!=='POST' || path!=='/api/my-signature')return fail(405,'不支持此操作');
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return fail(415,'请提交个人资料');
      let body;
      try{body=JSON.parse(await readBody(req,485000));}catch{return fail(400,'请确认图片格式及大小');}
      if(body?.sellerId!==viewer.id)return fail(403,'销售身份已变化，请重新打开');
      const displayName=typeof body.displayName==='string'?body.displayName.trim():body.displayName;
      if(displayName!==undefined && (typeof displayName!=='string' || !displayName || displayName.length>40 ||
        /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>]/u.test(displayName)))return fail(400,'请填写 1 至 40 个字符的有效工作姓名');
      const phone=typeof body.phone==='string'?body.phone.trim():body.phone;
      if(phone!==undefined && (typeof phone!=='string' || phone.length>32 ||
        (phone && !/^\d{6,15}$/.test(phone.replace(/[ ()+-]/g,'')))))return fail(400,'请填写有效的销售电话');
      if(body.signature===undefined && phone===undefined && displayName===undefined)return fail(400,'请提交个人资料');
      if(body.signature!==undefined && !await validImage(body.signature))
        return fail(400,'请选择 350 KB 以内的 PNG、JPEG 或 WebP 图片');
      return serial(async()=>{
        const store=structuredClone(await readStore());
        const current=myProfile(store,viewer);
        if(current.revision!==body.revision)return fail(409,'个人资料已更新，请重新读取核对');
        const rows=store.sellerSignatures ??= [];
        const next={sellerId:viewer.id,displayName:displayName ?? current.displayName,signature:body.signature ?? current.signature,
          phone:phone ?? current.phone,revision:current.revision+1};
        const index=rows.findIndex(s=>s.sellerId===viewer.id);
        if(index<0)rows.push(next);else rows[index]=next;
        await writeStore(store);
        return respond(200,{ok:true,name:viewer.name,...next});
      });
    }
    if(/^\/api\/settlement(?:\/|$)/.test(path)){
      const act=()=>finance(req,res,path,viewer);
      const recognition=req.method==='POST' && ['/api/settlement/invoice-read','/api/settlement/invoice-import'].includes(path);
      await (req.method==='GET' || recognition?act():serial(act));return true;
    }
    const invitePath=path==='/api/invites';
    if(invitePath){
      res.setHeader('Cache-Control','private, no-store');
      if(!viewer?.id || viewer.role!=='sales' || !Array.isArray(viewer.customerIds))return respond(403,{ok:false,error:'无邀约权限'});
      if(req.method==='GET')return respond(200,{ok:true,invites:listInvites(await readStore(),viewer)});
      if(req.method!=='POST')return respond(405,{ok:false});
    }
    if(['GET','HEAD','OPTIONS'].includes(req.method))return false;
    const orderPath=/^\/api\/orders(?:\/|$)/.test(path);
    const intakePath=/^\/api\/intakes?(?:\/|$)/.test(path);
    if(!orderPath && !intakePath && !invitePath)return false;
    res.setHeader('Cache-Control','private, no-store');
    const staffExtra=viewer?.role==='staff' && viewer.canWriteFinance===true && /^\/api\/orders\/[^/]+\/add-service$/.test(path);
    if(!viewer?.id || (!staffExtra && !['sales','customer'].includes(viewer.role)))return respond(403,{ok:false,error:'订单只读'});
    const conversion=/^\/api\/intakes\/([^/]+)\/convert$/.exec(path);
    if(conversion)return respond(403,{ok:false,error:'请将送样信息发给客户核对，客户确认后自动转单'});
    const orderAction=/^\/api\/orders\/([^/]+)\/(sign-link|report-sent|confirm-quote|add-service|service-items|delete)$/.exec(path);
    const register=path==='/api/intake',confirm=path==='/api/intake/confirm',discard=path==='/api/intake/discard';
    if(!orderAction && !register && !confirm && !discard && !invitePath){
      if(viewer.role!=='sales')return respond(403,{ok:false,error:'无订单修改权限'});
      // Existing sales-only routes still enforce field and lifecycle restrictions.
      return false;
    }
    if(orderAction && viewer.role!=='sales' && !staffExtra || (confirm || discard) && viewer.role!=='customer')
      return respond(403,{ok:false,error:'此身份不能执行该操作'});
    if(req.method!=='POST')return respond(405,{ok:false});
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))return respond(415,{ok:false});
    let b;
    try{b=JSON.parse(await readBody(req,250000));if(!b || typeof b!=='object' || Array.isArray(b))throw Error();}
    catch{return respond(400,{ok:false,error:'无效请求'});}
    if(staffExtra && b.kind!=='extra')return respond(403,{ok:false,error:'内勤仅可登记收费加测'});
    return serial(async()=>{
      const store=structuredClone(await readStore());
      let result;
      try{
        if(invitePath){
          const invite=saveInvite(store,viewer,b);
          result={inviteId:invite.id,customerId:invite.customerId,sales:invite.sales};
        }else if(register){
          delete b.paper;
          const item=intakeOnce(store,viewer,b,data=>{
            const created=host.createIntake(store,viewer,data);
            if(created)created.paper=formSnapshot(store,'intake');
            return created;
          });
          result={id:item.id,no:item.no,...(viewer.role==='customer'?{intake:customerIntake(viewer,item)}:{})};
        }else if(discard){
          const i=store.intakes.find(x=>x.id===b.id && x.authorId===viewer.id && x.customerId===viewer.customerId);
          if(viewer.scope!=='customer' || !i || i.orderId || i.confirmedAt || i.status==='converted')throw Error('无法撤回');
          i.discardedAt ||= new Date().toISOString();result={id:i.id};
          const invite=i.inviteId && store.invites?.find(v=>v.id===i.inviteId && v.customerId===i.customerId && v.intakeNo===i.no && !v.orderNo);
          if(invite){invite.status='saved';delete invite.intakeNo;delete invite.quotePending;}
        }else if(confirm){
          const order=confirmOnce(store,viewer,b,
            item=>host.createOrder(store,viewer,item));
          result={orderId:order.id,orderNo:order.no};
        }else{
          const id=decodeURIComponent(orderAction[1]);
          const order=store.orders.find(o=>o.id===id);
          if(!ownsOrder(viewer,order))return respond(403,{ok:false,error:'未获授权'});
          if(orderAction[2]==='delete'){
            if(b.orderNo!==order.no)return respond(409,{ok:false,error:'单号已变化，请刷新核对'});
            const reason=deleteReason(store,order,viewer,host.signatureContext?.(store,order));
            if(reason)return respond(409,{ok:false,error:reason});
            result=removeAddition(store,order,viewer);
          }
          else if(orderAction[2]==='report-sent')result={at:saveReceipt(order,viewer)};
          else if(orderAction[2]==='confirm-quote')result={at:confirmQuote(store,order,viewer,b)};
          else if(orderAction[2]==='add-service')result=addService(store,order,b,host.signatureContext?.(store,order),viewer);
          else if(orderAction[2]==='service-items'){
            if(order.signed || order.sign?.signedAt || order.sign?.snapshot || order.cancelled || order.deletedAt || order.voided ||
              order.archive?.at || order.archivedAt || store.confirmationTotals?.[order.id]!=null)throw Error('已冻结的项目');
            result=setServiceItems(order,b,host.signatureContext?.(store,order),viewer);
          }
          else{
            const number=host.displayOrderNo?.(order) ?? order.no;
            if(order.quotePending || number!==b.orderNo)throw Error('订单尚未就绪');
            const draft=order.sign?.draft;
            const context=host.signatureContext?.(store,order);
            if(!host.canSign(store,order,viewer,context))throw Error('订单尚未就绪');
            let document;
            if(draft){
              // Never add new fields or replace frozen assets on previously issued documents.
              document=signatureDocument(order);
            }else{
              const {items}=templateLibrary(store);
              const base=host.signDocument(store,order,context),{displayName,...sellerSignature}=myProfile(store,viewer);
              if(displayName)sellerSignature.name=displayName;
              if(context?.confirmed){
                const missing=[!sellerSignature.signature && '销售签名',!sellerSignature.phone && '销售电话',!items.companySeal && '公司电子章'].filter(Boolean);
                if(missing.length)return respond(409,{ok:false,error:'签署前请补齐：'+missing.join('、')});
              }
              document={...base,paper:formSnapshot(store,'confirmation'),sellerSignature,providerPhone:sellerSignature.phone,
                providerDate:base.providerDate || businessDate(new Date().toISOString()),
                confirmationTemplate:items.confirmation,companySeal:items.companySeal};
            }
            const version=requestSignature(order,viewer,document,()=>host.issueLink(order),context);
            const url=host.publicSignUrl(order);
            if(!url)throw Error('无法取得签认入口');
            result={orderId:id,version,url,signed:false};
            if(draft)return respond(200,{ok:true,...result});
          }
        }
      }catch(error){
        if(['DUPLICATE_SAMPLE_NAME','INVALID_SAMPLE_COUNT','INVALID_SAMPLE_NAMES'].includes(error?.code))
          return respond(409,{ok:false,error:error.message,code:error.code});
        return respond(409,{ok:false,error:'单据、版本或归属已变化，请刷新核对'});
      }
      await writeStore(store);
      if(confirm && host.onOrderConfirmed)await host.onOrderConfirmed(store);
      return respond(200,{ok:true,...result});
    });
  };
}
