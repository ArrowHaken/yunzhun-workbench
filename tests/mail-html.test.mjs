import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const modulePath = fileURLToPath(new URL('../demo/mail_html.py', import.meta.url));
const bridge = String.raw`
import base64, codecs, json, runpy, sys
parse_html = runpy.run_path(sys.argv[1])['parse_html']
payload = json.load(sys.stdin)
assets = {name:base64.b64decode(data) for name, data in payload['assets'].items()}
codecs.lookup('utf-8-sig')
codecs.lookup('utf-16-le')
def offline(event, args):
    if event == 'open' or event.startswith(('socket.', 'subprocess.')) or event == 'os.system':
        raise RuntimeError('only supplied bytes may be read')
sys.addaudithook(offline)
print(json.dumps(parse_html(base64.b64decode(payload['html']), assets)))
`;
const b64 = input => Buffer.from(input).toString('base64');
const jpeg = mark => Buffer.from([0xff,0xd8,0xff,mark,0xff,0xd9]);
const first = 'src/Caliper/scan  QA0001-1a result.JPEG';
const second = 'src/Caliper/scan  QA0002-1a result.JPEG';
const legend = 'src/Caliper/测试图例.pdf';
const assets = {[first]:jpeg(1), [second]:jpeg(2), [legend]:Buffer.from('%PDF-1.4\n%%EOF')};

function parse(html, files = assets) {
  const input = {html:b64(html), assets:Object.fromEntries(Object.entries(files).map(([k,v]) => [k,b64(v)]))};
  const p = spawnSync('python3', ['-I','-B','-c',bridge,modulePath], {
    env:{PATH:process.env.PATH}, input:JSON.stringify(input), encoding:'utf8', timeout:10000,
  });
  assert.ifError(p.error);
  assert.equal(p.status, 0, p.stderr);
  assert.equal(p.stderr, '');
  const output = JSON.parse(p.stdout);
  for (const item of [...output.fields, ...output.files]) assert.ok(!item.ref || output.refs.includes(item.ref));
  return output;
}

const headers = ['序号','样本名称','样本编号','文库类型','Index序列','Peak size(bp)',
  'QPCR摩尔浓度(nmol/L)','库检综合结果','库检综合描述'];
const rows = [
  ['01','AM3DEMO0001','QA0001-1A','模拟甲','X;Y','0001','0.0500','示例甲','-'],
  ['02','AM5DEMO0002','QA0002-1A','模拟乙','Z;W','0002','9.00','示例乙','有空格 &amp; 标点，原样'],
];
const line = (values, tag) => `<tr>${values.map(v=>`<${tag}>${v}</${tag}>`).join('')}</tr>`;
const table = (body = rows, head = headers) => `<table id = "LibInfo"><thead>${line(head,'th')}</thead>
  <tbody>${body.map(r=>line(r,'td')).join('')}</tbody></table>`;
const picture = (label, src, link = src) => `${label}<li><a href="${link}"><img src="${src}"/></a></li>`;
const gallery = entries => `<div id="Caliper"><div class="fullview"><img src=""></div>
  <ul class="imglist">${entries}</ul></div>`;
const figures = gallery(picture('QA0002-1a',second) + picture('QA0001-1a',first));
const metadata = `<h1>测试供应商文库库检报告</h1><p><b>报告时间：2031-02-03 00:01:02</b></p>
  <p><a name="项目信息汇总">测试供应商有限公司</a></p>
  <table><tr><td>项目名称</td><td>假项目</td><td>合同编号</td><td><p>ZZ-00009</p></td></tr>
  <tr><td>收样日期</td><td>2031-02-01</td><td>审核人</td><td>测试人员</td></tr></table>`;

test('逐列保留名称、公司编号、单位和原值，峰图按网页标注反序配对，说明 PDF 属于整份报告', () => {
  const html = `\uFEFF${metadata}${table()}${figures}<a href="src\\Caliper\\测试图例.pdf">检测结果说明</a>`;
  const result = parse(html);
  assert.equal(result.warning, '');
  assert.equal(result.vendor, '测试供应商');
  assert.equal(result.externalNo, 'ZZ-00009');
  assert.equal(result.reportDate, '2031-02-03');
  assert.deepEqual(result.refs, rows.map(r=>r[1]));
  const columns = ['序号','样本名称','样本编号','文库类型','Index序列','Peak size','QPCR摩尔浓度','库检综合结果','库检综合描述'];
  for (const row of rows) {
    assert.deepEqual(result.fields.filter(f=>f.ref===row[1]), columns.map((name,i)=>({
      ref:row[1], name, value:row[i].replace('&amp;', '&'), unit:['','','','','','bp','nmol/L','',''][i],
    })));
  }
  assert.deepEqual(result.fields.filter(f=>!f.ref).map(f=>f.name), ['项目名称','合同编号','收样日期']);
  assert.equal(result.files.length, 3);
  for (const [key, ref] of [[first,rows[0][1]], [second,rows[1][1]], [legend,'']]) {
    const name = key.split('/').at(-1);
    assert.deepEqual(result.files.find(f=>f.name===name), {
      name, ref, data:`data:${ref?'image/jpeg':'application/pdf'};base64,${b64(assets[key])}`,
    });
  }
});

test('按列名而非列号定位，显式报告号优先，图名编码与空格不改变原件', () => {
  const info = '<table><tr><td>报告编号</td><td>00023</td></tr></table>';
  const data = table([['000x-0A','000.00','DEMO0003']], ['公司编号','数值（个）','文库名称']);
  const path = 'src/Caliper/图  例.jpg';
  const html = metadata + info + data + gallery(picture('000x-0a',encodeURI(path)));
  const result = parse(html, {[path]:jpeg(3)});
  assert.equal(result.warning, '');
  assert.equal(result.externalNo, '00023');
  assert.deepEqual(result.refs, ['DEMO0003']);
  assert.deepEqual(result.fields.find(f=>f.name==='数值'), {ref:'DEMO0003',name:'数值',value:'000.00',unit:'个'});
  assert.equal(result.files[0].name, '图  例.jpg');
  assert.equal(result.files[0].ref, 'DEMO0003');
});

test('编号缺失、文件名与标注冲突、原图链接矛盾或一图多指时保留整份，不猜归属', () => {
  for (const markup of [picture('',first), picture('QA0002-1A',first), picture('QA0001-1A',first,second),
    picture('QA0001-1A',first)+picture('QA0002-1A',first), picture('QA0001',first)]) {
    const result = parse(table()+gallery(markup));
    assert.match(result.warning, /峰图/);
    assert.equal(result.files.length, 1);
    assert.equal(result.files[0].ref, '');
    assert.equal(result.files[0].data, `data:image/jpeg;base64,${b64(assets[first])}`);
  }
});

test('公司编号不唯一、名称重复、表头或表格有歧义时不绑定峰图', () => {
  const duplicate = rows.map(r=>[...r]);
  duplicate[1][2] = duplicate[0][2].toLowerCase();
  for (const html of [table(duplicate), table([rows[0],rows[0]]), table()+table(),
    table(rows,headers.map(h=>h==='样本编号'?'样本名称':h)),table().replace('<td>','<td rowspan="2">')]) {
    const result = parse(html+figures);
    assert.ok(result.warning);
    assert.deepEqual(result.files.map(f=>f.ref), ['','']);
  }
});

test('注释、脚本和无关表格不参与提取，外部地址、越界路径和未引用文件不进入档案', () => {
  const decoy = table().replace('AM3DEMO0001','DECOY0001')+figures;
  const hidden = `<!--${decoy}--><script>${decoy}</script><template>${decoy}</template><div hidden>${decoy}</div>`;
  const bad = ['https://invalid.test/demo.jpg','file:///fake.jpg','/src/Caliper/abs.jpg',
    'src/Caliper/../secret.jpg','src/Caliper/%2E%2E%2Ffake.jpg','src/Caliper/nested/x.jpg'];
  const files = Object.fromEntries(bad.map(path=>[path,jpeg(4)]));
  const html = hidden+table().replace('LibInfo','FAQ')+table([rows[0]])+
    gallery(picture('QA0001-1a',first)+bad.map(p=>picture('QA0001-1a',p)).join(''));
  const result = parse(html, {...assets,...files, 'src/Caliper/unused.jpg':jpeg(9)});
  assert.match(result.warning,/路径/);
  assert.deepEqual(result.refs,[rows[0][1]]);
  assert.deepEqual(result.files.map(f=>f.ref), [rows[0][1]]);
});

test('缺少或损坏原件、有短行或日期无效时可人工核对，不能借用另一张图', () => {
  for (const files of [{[first]:jpeg(1)}, {[first]:jpeg(1), [second]:Buffer.from('wrong type')}]) {
    const result = parse(metadata.replace('2031-02-03','2031-02-30')+table()+figures, files);
    assert.match(result.warning, /附件/);
    assert.equal(result.reportDate,'');
    assert.equal(result.files.length,1);
    assert.equal(result.files[0].ref,rows[0][1]);
  }
  const short = parse(table([rows[0],rows[1].slice(1)])+figures);
  assert.match(short.warning,/列数/);
  assert.deepEqual(short.refs,[rows[0][1]]);
  assert.equal(short.files.find(f=>f.name===second.split('/').at(-1)).ref,'');
  assert.ok(parse(Buffer.from([0xff,0xff])).warning);
});
