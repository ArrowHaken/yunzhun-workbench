import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import ExcelJS from 'exceljs';
import {chromium} from 'playwright';

// 只向浏览器提供本地脚本、虚构账号及内存中的名单，不启动业务服务。
const base='http://127.0.0.1:18713/members/';
const files=new Map([
  ['',new URL('./preview-members.html',import.meta.url)],
  ['settings.js',new URL('../yunzhun-staff-desk/member-options-settings.js',import.meta.url)],
  ['exceljs.min.js',import.meta.resolve('exceljs/dist/exceljs.min.js')]
]);
const data={ok:true,revision:0,members:[{id:'a',name:'虚构甲'},{id:'b',name:'虚构乙'}],operator:null,checker:null};
const posts=[],errors=[],unexpected=[],excelGate=Promise.withResolvers();
let loads=0,conflict=false,legacy=true;
async function workbook(rows){
  const book=new ExcelJS.Workbook();
  book.addWorksheet('名单').addRows(rows);
  book.addWorksheet('忽略').addRows([['姓名'],['第二张表']]);
  return Buffer.from(await book.xlsx.writeBuffer());
}
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{
  const page=await browser.newPage({viewport:{width:1280,height:820},locale:'zh-CN',serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const req=route.request(),path=req.url().startsWith(base)?req.url().slice(base.length):null;
    if(req.method()==='GET' && files.has(path)){
      if(path==='exceljs.min.js'){loads++;await excelGate.promise;}
      return route.fulfill({path:fileURLToPath(files.get(path))});
    }
    if(path==='options' && req.method()==='GET')return route.fulfill({json:data});
    if(path==='options' && req.method()==='POST' && req.headers()['content-type']==='application/json'){
      const body=req.postDataJSON();posts.push(body);
      if(legacy && ('operatorNames' in body || 'checkerNames' in body)){
        return route.fulfill({status:400,json:{ok:false,error:'请核对名单和版本'}});
      }
      if(conflict || body.revision!==data.revision)return route.fulfill({status:409,json:{ok:false,error:'名单版本冲突'}});
      for(const key of ['operator','checker'])if(Object.hasOwn(body,key)){
        data[key]=body[key];data[key+'Names']=body[key]===null?[]:body[key+'Names'];
      }
      data.revision++;
      return route.fulfill({json:data});
    }
    unexpected.push(req.method()+' '+req.url());return route.abort();
  });

  const form=page.locator('.yz-member-options'),saveButton=form.locator('button[type=submit]');
  const dirty=async expected=>assert.equal(await form.getAttribute('data-dirty'),String(expected));
  const column=key=>{
    const field=form.locator('fieldset').filter({has:page.locator(`[name=${key}Default]`)});
    const feedback=field.getByRole('alert'),file=field.locator('input[type=file]');
    return {
      field,feedback,file,editor:field.locator(`[name=${key}Names]`),useDefault:field.locator(`[name=${key}Default]`),
      account:id=>field.locator(`[name=${key}][value=${id}]`),
      remove:name=>field.getByRole('button',{name:'删除 '+name,exact:true}).click(),
      upload:async(name,contents,result)=>{
        const chooser=page.waitForEvent('filechooser');
        await field.getByRole('button',{name:'上传名单'}).click();
        await (await chooser).setFiles({name,mimeType:'application/octet-stream',buffer:Buffer.from(contents)});
        if(result)await feedback.filter({hasText:result}).waitFor();
      }
    };
  };
  const op=column('operator'),ck=column('checker');
  const save=async expected=>{
    const revision=data.revision,n=posts.length;
    await saveButton.click();await form.getByText('名单已保存').waitFor();
    assert.deepEqual(posts.slice(n),[{revision,...expected}]);
    await dirty(false);assert.ok(await saveButton.isDisabled());
  };
  await page.goto(base);await op.editor.waitFor();
  assert.equal((await op.field.boundingBox()).y,(await ck.field.boundingBox()).y);
  for(const role of [op,ck]){
    assert.ok(await role.useDefault.isChecked());assert.ok(await role.editor.isVisible());
    assert.equal(await role.file.getAttribute('accept'),'.txt,.csv,.xlsx');
  }
  await op.upload('空.csv','姓名,部门\n,虚构组','未找到姓名');
  await op.upload('复核.csv','复核人,编号\n虚构甲,1','未找到操作人姓名列');
  await ck.upload('操作.txt','操作人\n虚构乙','未找到复核人姓名列');
  assert.ok(await ck.useDefault.isChecked());
  assert.ok(await op.useDefault.isChecked());await dirty(false);
  await op.editor.fill('未保存的姓名');await dirty(true);
  assert.ok(!await op.useDefault.isChecked());assert.ok(await ck.useDefault.isChecked());
  await page.reload();assert.equal(await op.editor.inputValue(),'');assert.equal(posts.length,0);

  await op.useDefault.uncheck();await op.account('a').check();
  await op.editor.fill(' 虚构甲，虚构丙、 虚构甲; Alice Test ；\n虚构丁,虚构戊\t虚构己');
  await op.field.getByText('去重后共 6 人').waitFor();
  await op.upload('名单.TXT','\uFEFF虚构丙、虚构庚\r\n虚构辛,虚构庚','已新增 2 人');
  await op.remove('虚构丁');assert.ok(await op.account('a').isChecked());
  const operatorNames=['虚构甲','虚构丙','Alice Test','虚构戊','虚构己','虚构庚','虚构辛'];
  assert.equal(await op.editor.inputValue(),operatorNames.join('\n'));
  assert.equal(posts.length,0);assert.equal(loads,0);await dirty(true);
  await saveButton.click();await form.getByText('请核对名单和版本').waitFor();
  assert.deepEqual(posts,[{revision:0,operator:['a'],operatorNames}]);
  assert.equal(data.revision,0);assert.equal(await op.editor.inputValue(),operatorNames.join('\n'));await dirty(true);
  legacy=false;posts.length=0;
  await save({operator:['a'],operatorNames});
  await page.reload();assert.equal(await op.editor.inputValue(),operatorNames.join('\n'));
  assert.ok(await op.account('a').isChecked());assert.ok(await ck.useDefault.isChecked());

  const sheet=await workbook([['编号','操作人','复核人姓名'],[1,'忽略甲','复核甲'],[2,'忽略乙','复核乙'],[3,'忽略丙','复核甲']]);
  const loading=page.waitForRequest(base+'exceljs.min.js');
  await ck.upload('复核.xlsx',sheet);await loading;
  await dirty(true);assert.ok(await ck.editor.isDisabled());assert.ok(await op.editor.isEnabled());
  assert.ok(await saveButton.isDisabled());assert.equal(posts.length,1);
  excelGate.resolve();await ck.feedback.filter({hasText:'已新增 2 人'}).waitFor();
  assert.ok(!await ck.useDefault.isChecked());assert.equal(await ck.editor.inputValue(),'复核甲\n复核乙');
  await save({checker:[],checkerNames:['复核甲','复核乙']});
  await op.upload('名单.csv','\uFEFF编号,"姓名",部门\r\n1,"虚构壬","示例,一组"\r\n2,虚构丙,"二""组"','已新增 1 人');
  await op.upload('名单.xlsx',await workbook([['虚构癸','忽略'],['虚构癸','忽略']]),'已新增 1 人');
  await ck.upload('无表头.csv','复核丙,第一组\n复核丁,第二组','已新增 2 人');
  await ck.remove('复核乙');await ck.editor.fill((await ck.editor.inputValue()).replace('复核甲','复核改名'));
  await ck.account('b').check();assert.equal(loads,1);assert.equal(posts.length,2);
  await save({operator:['a'],operatorNames:[...operatorNames,'虚构壬','虚构癸'],checker:['b'],checkerNames:['复核改名','复核丙','复核丁']});

  const before=await op.editor.inputValue();
  for(const [file,contents,error] of [
    ['名单.xls','格式不支持','TXT、CSV 或 XLSX'],['过大.txt',Buffer.alloc(2*1024*1024+1),'2 MB'],
    ['坏编码.txt',Buffer.from([0xff,0x80]),'UTF-8'],['名单.csv','姓名,组别\n"未闭合,组','引号未闭合'],
    ['错列.csv','姓名,组别\n虚构新人','列数不一致'],['公式.csv','姓名\n虚构新人\n=1+2','公式'],
    ['损坏.xlsx','不是工作簿','XLSX 格式错误'],
    ['公式.xlsx',await workbook([['姓名'],['虚构新人'],[{formula:'1+2',result:3}]]),'公式'],
    ['名单.txt','虚构新人、其他','保留选项'],['名单.txt','虚构新人\n坏\x01名字','控制字符'],
    ['名单.txt','虚构新人\n<坏名字>','尖括号'],['名单.txt','甲'.repeat(41),'40 个字符']
  ]){
    await op.upload(file,contents,error);
    assert.equal(await op.editor.inputValue(),before);assert.ok(await op.account('a').isChecked());
    await dirty(false);assert.ok(await saveButton.isDisabled());
  }
  await op.editor.fill('未保存\n@公式');await dirty(true);assert.ok(await saveButton.isDisabled());
  await op.editor.fill('甲'.repeat(40));assert.ok(await saveButton.isEnabled());
  await page.setViewportSize({width:375,height:812});
  const narrow=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await narrow();assert.ok((await ck.field.boundingBox()).y>(await op.field.boundingBox()).y);
  const many=Array.from({length:200},(_,i)=>'虚构姓名'+i).join('\n');
  await op.editor.fill(many);await op.field.getByText('手工姓名 200 / 200').waitFor();
  await op.upload('去重.txt','姓名\n虚构姓名1,虚构姓名2','已新增 0 人');
  await op.upload('超额.txt','虚构姓名1\n虚构新人','最多 200');
  await dirty(true);assert.equal(await op.editor.inputValue(),many);await narrow();
  await op.editor.fill(many+'\n虚构新人');assert.ok(await saveButton.isDisabled());await dirty(true);
  await op.editor.fill('');await save({operator:['a'],operatorNames:[]});
  await op.editor.fill('新姓名');conflict=true;await saveButton.click();
  await form.getByText('名单版本冲突').waitFor();await dirty(true);
  assert.equal(await op.editor.inputValue(),'新姓名');conflict=false;
  await op.useDefault.check();await op.useDefault.uncheck();assert.equal(await op.editor.inputValue(),'新姓名');
  await op.useDefault.check();await save({operator:null});
  await page.reload();assert.ok(await op.useDefault.isChecked());assert.equal(await op.editor.inputValue(),'');
  assert.equal(await ck.editor.inputValue(),'复核改名\n复核丙\n复核丁');assert.ok(await ck.account('b').isChecked());
  await narrow();assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log('PASS 双栏姓名编辑、账号保留、TXT/CSV/XLSX 本地导入、校验与草稿保护、独立保存及恢复默认、窄屏');
}finally{excelGate.resolve();await browser.close();}
