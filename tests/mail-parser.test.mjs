import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {libraryArchive} from '../demo/library-archive.mjs';

const parser=fileURLToPath(new URL('../demo/mail-parser.py',import.meta.url));
const python=(args,input)=>{
  const p=spawnSync('python3',['-I','-B',...args],{input,maxBuffer:20*1024*1024,timeout:10000});
  assert.ifError(p.error);assert.equal(p.status,0,p.stderr.toString());assert.equal(p.stderr.length,0);
  return p.stdout;
};
const b64=s=>Buffer.from(s).toString('base64');
const word=s=>'=?UTF-8?B?'+b64(s)+'?=';
const parse=input=>{
  const output=python([parser],input).toString().trim();
  assert.equal(output.split('\n').length,1);
  const data=JSON.parse(output);
  for(const k of ['messageId','subject','sender','receivedAt','vendor','externalNo','note','warning'])assert.equal(typeof data[k],'string',k);
  for(const k of ['refs','fields','files'])assert.ok(Array.isArray(data[k]),k);
  for(const field of data.fields){
    assert.ok(!field.ref || data.refs.includes(field.ref));
    for(const k of ['ref','name','value','unit'])assert.equal(typeof field[k],'string');
  }
  for(const f of data.files)assert.ok(!f.ref || data.refs.includes(f.ref));
  return data;
};
const text=(content,type='plain')=>`Content-Type: text/${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(content)}`;
const file=(name,content,type='application/octet-stream',disposition='attachment')=>[
  `Content-Type: ${type}`,`Content-Disposition: ${disposition}`+(name?`; filename="${word(name)}"`:''),
  'Content-Transfer-Encoding: base64','',b64(content)
].join('\r\n');
const multi=(parts,type='mixed',boundary='test-boundary')=>[
  `Content-Type: multipart/${type}; boundary="${boundary}"`,'',...parts.flatMap(part=>['--'+boundary,part]),'--'+boundary+'--',''
].join('\r\n');
const mail=(parts,subject='回件测试',headers=[])=>[
  'Message-ID: <qa-001@example.invalid>',`From: ${word('测试发件人')} <qa@example.invalid>`,
  'Date: Thu, 24 Dec 2026 23:20:00 +0800',`Subject: ${word(subject)}`,'MIME-Version: 1.0',...headers,multi(parts)
].join('\r\n');
const bytes=f=>Buffer.from(f.data.split(',')[1],'base64');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const makeBook=mode=>python(['-c',String.raw`
from io import BytesIO
from zipfile import ZipFile, ZIP_DEFLATED
import sys
mode=sys.argv[1]
stream=BytesIO()
with ZipFile(stream,'w',ZIP_DEFLATED) as f:
    f.writestr('[Content_Types].xml','<Types/>')
    f.writestr('xl/sharedStrings.xml','<sst xmlns="urn:test"><si><t>文库编号</t></si><si><r><t>Fix</t></r><r><t>00023</t></r></si></sst>')
    cells='<row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>票号</t></is></c><c r="D1" t="inlineStr"><is><t>接收数(份)</t></is></c></row>'
    data='<row><c r="A2" t="s"><v>1</v></c><c r="C2" t="inlineStr"><is><t>0009</t></is></c><c r="D2"><v>0.00</v></c></row>'
    if mode=='padded':
        f.writestr('xl/styles.xml','<styleSheet xmlns="urn:test"><numFmts><numFmt numFmtId="164" formatCode="0000"/></numFmts><cellXfs><xf/><xf numFmtId="164"/></cellXfs></styleSheet>')
        data=data.replace('t="inlineStr"><is><t>0009</t></is>', 's="1"><v>9</v>')
    if mode=='formula':data=data.replace('<v>0.00</v>','<f>1+1</f><v>2</v>')
    if mode=='limit':data=' '*8388609
    prefix='<!DOCTYPE worksheet>' if mode=='doctype' else ''
    f.writestr('xl/worksheets/sheet1.xml',prefix+'<worksheet xmlns="urn:test"><sheetData>'+cells+data+'</sheetData></worksheet>')
    if mode=='two':f.writestr('xl/worksheets/sheet2.xml','<worksheet><sheetData>'+cells+data.replace('t="s"><v>1','t="str"><v>HX00024')+'</sheetData></worksheet>')
sys.stdout.buffer.write(stream.getvalue())`,mode]);

test('中文主题、收到日期、显式业务字段、0 与前导零；原件可由现有档案校验接收',async()=>{
  const input=mail([
    text('外送公司：离线甲\n外部报告号：QA-0007\n订单号：PO-20261224-01\n文库编号：HX000012\n回执编号：00001\n签收数（件）：0\n备注：仅测试'),
    file('HX000012_图片.png',png,'image/png'),file('整单.xls',Buffer.from('d0cf11e0a1b11ae1','hex'),'application/vnd.ms-excel')
  ],'【回件】HX000012', ['Received: by test.invalid; Thu, 24 Dec 2026 16:01:00 +0000']);
  const d=parse(input);
  assert.equal(d.warning,'');assert.equal(d.messageId,'<qa-001@example.invalid>');
  assert.equal(d.subject,'【回件】HX000012');assert.equal(d.sender,'测试发件人 <qa@example.invalid>');
  assert.equal(d.receivedAt,'2026-12-25');assert.equal(d.orderNo,'PO-20261224-01');
  assert.equal(d.vendor,'离线甲');assert.equal(d.externalNo,'QA-0007');assert.match(d.note,/仅测试/);
  assert.deepEqual(d.refs,['HX000012']);assert.deepEqual(d.fields,[
    {ref:'HX000012',name:'回执编号',value:'00001',unit:''},{ref:'HX000012',name:'签收数',value:'0',unit:'件'}
  ]);
  assert.deepEqual(d.files.map(f=>[f.name,f.ref]),[['HX000012_图片.png','HX000012'],['整单.xls','']]);
  assert.deepEqual(bytes(d.files[0]),png);
  const state={ORDERS:[{id:'o',no:d.orderNo}],SAMPLES:[{id:'s',oid:'o'}],LIBRARIES:[{id:'l',sid:'s',no:'HX000012'}],LD:{l:{}}};
  const handler=libraryArchive({getLab:()=>state,json:(res,status,body)=>Object.assign(res,{status,body})});
  const get=async suffix=>{
    const res={setHeader(){}};
    await handler({method:'GET',url:'/api/library-archive'+suffix},res,{role:'staff',id:'qa',canReadMail:true});
    assert.equal(res.status,200,res.body?.error);return res.body;
  };
  const receipt=handler.ingest(d,Buffer.from(input));
  assert.equal(receipt.pending,false);assert.equal(handler.ingest(d,Buffer.from(input)).duplicate,true);
  const search=await get('?mail=1&q='+encodeURIComponent('离线甲 00001 签收数'));
  assert.equal(search.total,1);assert.equal(search.items[0].id,receipt.id);
  const flagged=mail([text('文库编号：HX000012'),file('不明附件.zip','abc')]).replace('qa-001@','qa-002@');
  const pending=handler.ingest(parse(flagged),Buffer.from(flagged));assert.equal(pending.pending,true);
  const {record}=await get('?mail=1&id='+pending.id);
  assert.match(record.warning,/不明附件/);assert.equal(record.raw.size,Buffer.byteLength(flagged));
  const {reports}=await get('?orderNo='+d.orderNo);assert.equal(reports.length,1);
  assert.deepEqual(reports[0].fields,d.fields);assert.equal(reports[0].files.length,2);
});

test('邮件备选正文只解析一次；HTML 表格与内嵌图片，不采集链接、脚本或引文',()=>{
  const table='<table><tr><th>测序编号</th><th>回执号</th><th>签收量[份]</th></tr>'+
    '<tr><td>HX00001</td><td>00&amp;17</td><td>0</td></tr><tr><td>PHX00001</td><td>0002</td><td>3.00</td></tr></table>';
  const html='<html><head><style>.HX123456{}</style></head><body><p>送测公司：离线乙<br>报告号：QA-01</p>'+
    '<script>HX99999</script><a href="https://example.invalid/HX99998">查看</a><img src="cid:HX99997">'+
    table+'<blockquote>HX98888</blockquote></body></html>';
  const d=parse(mail([multi([text('签收回件'),text(html,'html')],'alternative','alternatives'),file('',png,'image/png','inline')]));
  assert.equal(d.warning,'');assert.equal(d.vendor,'离线乙');assert.equal(d.externalNo,'QA-01');
  assert.deepEqual(d.refs,['HX00001','PHX00001']);assert.equal(d.fields.length,4);
  assert.deepEqual(d.fields.map(f=>f.value),['00&17','0','0002','3.00']);assert.equal(d.fields[1].unit,'份');
  assert.ok(!/script|example\.invalid|HX9999|HX98888/.test(d.note));assert.equal(d.files[0].ref,'');
  assert.match(d.files[0].name,/\.png$/);assert.deepEqual(bytes(d.files[0]),png);
});

test('多编号 CSV 原始字节不改；保留中文字段、标点、小数、空格和不同归属',()=>{
  const csv='\ufeff测序编号,签收量（份）,回执号,原注\r\nHX00002,0,00007,"甲, 乙"\r\nPHX00002,2.300,00008,"原文\r\n第二行"\r\n';
  const d=parse(mail([text('外送公司：离线乙'),file('回件.csv',csv,'text/csv'),file('PHX00002.png',png),file('整单.png',png)]));
  assert.equal(d.receivedAt,'2026-12-24');assert.equal(d.warning,'');assert.deepEqual(d.refs,['HX00002','PHX00002']);
  assert.deepEqual(d.fields.map(x=>x.value),['0','00007','甲, 乙','2.300','00008','原文\r\n第二行']);
  assert.deepEqual(d.fields[3],{ref:'PHX00002',name:'签收量',unit:'份',value:'2.300'});
  assert.deepEqual(d.files.map(x=>x.ref),['','PHX00002','']);assert.deepEqual(bytes(d.files[0]),Buffer.from(csv));
});

test('GB18030 表格、制表符、纵向列和带后缀的完整编号',()=>{
  const raw=python(['-c',"import sys;sys.stdout.buffer.write('文库编号;字段名;原值;单位\\r\\nMA000012G;测试数;0;份'.encode('gb18030'))"]);
  const d=parse(mail([text('文库编号\t回执号\nMA000012A\t0011'),file('表格.csv',raw)]));
  assert.equal(d.warning,'');assert.deepEqual(d.refs,['MA000012A','MA000012G']);
  assert.deepEqual(d.fields,[{ref:'MA000012A',name:'回执号',value:'0011',unit:''},{ref:'MA000012G',name:'测试数',value:'0',unit:'份'}]);
  assert.deepEqual(bytes(d.files[0]),raw);assert.equal(d.files[0].ref,'MA000012G');
});

test('完整编号不截尾，不把报告号、订单、样本名、引用或 URL 当作文库',()=>{
  const id='PO-20261224-01-01-R2';
  const d=parse(mail([text('报告号：HX00003\n样本名：QA-A\n> 文库编号：HX00002\nhttps://example.invalid/HX00001\n文库编号：'+id),
    file('PO-20261224-01-01.png',png)],'回件 PO-20261224-01'));
  assert.equal(d.orderNo,'PO-20261224-01');assert.deepEqual(d.refs,[id]);assert.equal(d.files[0].ref,'');
  const other=parse(mail([text('样本名称：张三\n订单号：PO-20261224-01'),file('HX00003.png',png)]));
  assert.deepEqual(other.refs,[]);assert.equal(other.vendor,'');assert.equal(other.files[0].ref,'');assert.ok(other.warning);
});

test('同行多个标签不混列，冲突的报告号留空，多编号后不臆测字段归属',()=>{
  const d=parse(mail([text('外送公司：甲方，报告编号：0012\n文库编号：HX0001，PHX0001\n样本名称：HX0002\n明细：0001\nHX0003.xyz')],
    '【回件】订单号: PO-20261224-01 报告号: QA-03'));
  assert.equal(d.vendor,'甲方');assert.equal(d.orderNo,'PO-20261224-01');assert.equal(d.externalNo,'');
  assert.match(d.warning,/externalNo/);assert.deepEqual(d.refs,['HX0001','PHX0001']);assert.deepEqual(d.fields,[]);
  const single=parse(mail([text('文库编号：HX0001，票号：0001 签收数（份）：0，备注：测试，未拆')]));
  assert.deepEqual(single.fields.map(x=>x.value),['0001','0']);assert.match(single.note,/测试，未拆/);
});

test('相邻 HTML 表格独立处理，保留空白列位置',()=>{
  const table=(name,ref)=>'<table><tr><th>原注</th><th>文库编号</th><th>'+name+'</th></tr>'+
    '<tr><td></td><td>'+ref+'</td><td>0002</td></tr></table>';
  const d=parse(mail([text(table('票号','HX00041')+table('回执','HX00042'),'html')]));
  assert.equal(d.warning,'');assert.deepEqual(d.fields.map(x=>[x.ref,x.name,x.value]),[['HX00041','票号','0002'],['HX00042','回执','0002']]);
});

test('正文编号留空或变更，后续字段不沿用上一编号',()=>{
  for(const next of ['文库编号：','测序编号','PHX00002']){
    const d=parse(mail([text(`文库编号：HX00001\n票号：0004\n${next}\n票号：0003`)]));
    assert.ok(d.warning);assert.match(d.note,/票号：0003/);
    assert.deepEqual(d.fields,[{ref:'HX00001',name:'票号',value:'0004',unit:''}]);
  }
});

test('文件名与表内编号冲突时只保留原件和逐行字段，不用文件名新增编号或绑定附件',()=>{
  const csv='文库编号,签收数\nHX00005,0';
  const d=parse(mail([file('PHX00005.csv',csv),file('HX00005_PHX00005.png',png)]));
  assert.deepEqual(d.refs,['HX00005']);assert.deepEqual(d.files.map(f=>f.ref),['','']);
  assert.equal(d.fields[0].ref,'HX00005');assert.deepEqual(bytes(d.files[0]),Buffer.from(csv));assert.match(d.warning,/编号不一致/);
});

test('XLSX 共享字符串、内联值、稀疏列与多页；公式、异常 XML 和超限均待核',()=>{
  for(const mode of ['basic','padded','two','formula','doctype','limit']){
    const raw=makeBook(mode),d=parse(mail([file('回单.xlsx',raw)]));assert.deepEqual(bytes(d.files[0]),raw);
    if(['basic','padded','two'].includes(mode)){
      assert.equal(d.warning,'');assert.equal(d.files[0].ref,mode==='two'?'':'Fix00023');
      assert.deepEqual(d.refs,mode==='two'?['Fix00023','HX00024']:['Fix00023']);
      assert.deepEqual(d.fields.slice(0,2),[{ref:'Fix00023',name:'票号',unit:'',value:'0009'},{ref:'Fix00023',name:'接收数',unit:'份',value:'0.00'}]);
    }else{
      assert.ok(d.warning);assert.deepEqual(d.fields.map(x=>x.value),mode==='formula'?['0009']:[]);
    }
  }
});

test('不明附件、无法识别的表头和异常编号不静默丢失，不自动挂到其他编号',()=>{
  const d=parse(mail([text('文库编号：HX00007\n订单号：PO-20261224-01\n订单号：PO-20261224-02'),
    file('未知.zip','abc'),file('空编号.csv','文库编号,回执号\n,0003'),file('其他.csv','客户号,结果\nHX00123,0'),
    file('坏图.png','not PNG'),file('文件.docx',Buffer.from('PK\x03\x04[Content_Types].xml word/'))]));
  assert.deepEqual(d.refs,['HX00007']);assert.equal(d.orderNo,'');assert.deepEqual(d.fields,[]);
  assert.deepEqual(d.files.map(f=>f.name),['空编号.csv','其他.csv','文件.docx']);
  for(const name of ['未知.zip','空编号.csv','其他.csv','坏图.png','orderNo'])assert.ok(d.warning.includes(name),name);
});

test('超出入库限制时保留待核原因，字段和附件不会引用已跳过的编号',()=>{
  const csv='文库编号,票号\n'+Array.from({length:501},(_,i)=>`HX${10000+i},00${i}`).join('\n');
  const input=mail([text('说明：\x00'+'甲'.repeat(6001)),file('多条.csv',csv)]);
  const d=parse(input);
  assert.equal(d.refs.length,500);assert.equal(d.fields.length,500);assert.equal(d.files[0].ref,'');
  assert.deepEqual(bytes(d.files[0]),Buffer.from(csv));assert.match(d.warning,/500/);assert.match(d.warning,/6000/);
  assert.equal(d.note.length,6000);assert.ok(!d.note.includes('\x00'));
  const handler=libraryArchive({getLab:()=>({ORDERS:[],SAMPLES:[],LIBRARIES:[],LD:{}})});
  assert.equal(handler.ingest(d,Buffer.from(input)).pending,true);
});

test('损坏的 PDF 保留原件，并阻止按正文编号自动关联',()=>{
  const bad=Buffer.from('%PDF-1.4\n%%EOF');
  const d=parse(mail([text('文库编号：HX000012'),file('整单.pdf',bad,'application/pdf')]));
  assert.match(d.warning,/PDF.*整单.pdf/);assert.deepEqual(bytes(d.files[0]),bad);
  assert.deepEqual(d.fields,[]);
  const lab={ORDERS:[{id:'o',no:'QA'}],SAMPLES:[{id:'s',oid:'o'}],LIBRARIES:[{id:'l',sid:'s',no:'HX000012'}],LD:{l:{}}};
  assert.equal(libraryArchive({getLab:()=>lab}).ingest(d).pending,true);
});

test('邮件为空、异常日期、错误编码、超过 24 MiB 均只返回一份带待核原因的 JSON',()=>{
  for(const data of ['',Buffer.alloc(24*1024*1024+1,65),'Date: not-a-date\r\nSubject: HX00012\r\n\r\n',
    'Subject: HX00001\r\nContent-Transfer-Encoding: base64\r\n\r\n***']){
    const d=parse(data);assert.ok(d.warning);assert.equal(d.receivedAt,'');assert.deepEqual(d.files,[]);
  }
});
