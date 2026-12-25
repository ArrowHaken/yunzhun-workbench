import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {mailInbox} from '../demo/mail-inbox.mjs';

async function until(ready){
  for(let i=0;i<250;i++){
    if(ready())return;
    await wait(20);
  }
  assert.fail('收件夹未完成处理');
}

test('收件夹忽略隐藏断点，坏件与写入失败保留原文，后续同名邮件不覆盖',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'yz-inbox-'));
  const drop=(name,data)=>writeFileSync(join(dir,name),data,{mode:0o600,flag:'wx'});
  const originals=folder=>readdirSync(join(dir,folder)).map(file=>readFileSync(join(dir,folder,file),'utf8')).sort();
  const good='From: sender@example.invalid\r\nSubject: Receipt\r\n\r\nRef';
  const another=good+' 2';
  drop('.mail-fetch-test.json','{}');drop('bad.json','{');drop('empty.eml','');
  drop('retry.json','{"fail":true}');drop('message.eml',good);
  const ingested=[];
  const inbox=mailInbox({dir,interval:40,serial:fn=>fn(),ingest(body,bytes){
    if(body.fail)throw Error('档案写入失败');
    ingested.push(bytes.toString());
  }});
  t.after(()=>{inbox.stop();rmSync(dir,{recursive:true,force:true});});
  await until(()=>inbox.status().failures===3);
  assert.deepEqual(originals('待检查'),['','{','{"fail":true}']);
  assert.deepEqual(originals('已处理'),[good]);
  assert.equal(readFileSync(join(dir,'.mail-fetch-test.json'),'utf8'),'{}');
  drop('message.eml',another);
  await until(()=>originals('已处理').length===2);
  assert.deepEqual(ingested,[good,another]);
  assert.deepEqual(originals('已处理'),[good,another]);
});

test('非私有收件目录不读不移，权限恢复后自动继续',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'yz-inbox-'));
  const path=join(dir,'message.json');
  writeFileSync(path,'{"subject":"QA"}',{mode:0o600});
  chmodSync(dir,0o755);
  const saved=[];
  const inbox=mailInbox({dir,interval:40,serial:fn=>fn(),ingest:body=>saved.push(body)});
  t.after(()=>{inbox.stop();rmSync(dir,{recursive:true,force:true});});
  await until(()=>inbox.status().unavailable);
  assert.equal(saved.length,0);assert.deepEqual(readdirSync(dir),['message.json']);
  chmodSync(dir,0o700);
  await until(()=>!inbox.status().unavailable);
  assert.deepEqual(saved,[{subject:'QA'}]);
  assert.equal(readdirSync(join(dir,'已处理')).length,1);
});
