import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

// 客户页是单文件闭包，只取读数渲染函数，不启动登录或访问报告接口。
const page = readFileSync(new URL('../yunzhun-customer-view/index.html', import.meta.url), 'utf8');
const esc = page.match(/^  var esc = function .*?^  };/ms)[0];
const readings = page.match(/^  function qcConcentration\(.*?^  function qcReadings\(.*?^  }/ms)[0];
const qcReadings = runInNewContext(`${esc}\n${readings}\nqcReadings`);

function cells(items) {
  const table = qcReadings({items}, 'Q03');
  return Object.fromEntries([...table.matchAll(/<th scope="row">([^<]+)<\/th><td>(.*?)<\/td>/gs)]
    .map(([, name, value]) => [name, value.replace(/<\/?span\b[^>]*>/g, '')]));
}
const concentration = (text, unit) => cells([{name:'活细胞浓度', text, unit}])['活细胞浓度'];

test('Q03 逐样本显示指数和单位，不改报告原值', () => {
  for (const [text, expected] of [['728000','7.28'], [256000,'2.56'], ['826000','8.26']]) {
    const item = Object.freeze({name:'活细胞浓度', text, unit:'个/mL'});
    assert.equal(cells(Object.freeze([item]))['活细胞浓度'], `${expected} × 10⁵ 个/mL`);
  }
});

test('零与未记录分开，旧报告缺项不借用其他字段', () => {
  for (const text of [0, '0.00', '0e5']) assert.equal(concentration(text), '0 个/mL');
  for (const text of [undefined, null, '', '  ']) assert.equal(concentration(text), '未记录');
  assert.equal(cells([{name:'活细胞总数', text:'728000'}])['活细胞浓度'], '未记录');
});

test('小数、长有效数字及既有指数写法与 OA 文本格式一致，单位只显示一次', () => {
  assert.equal(concentration(' 000728000.50 '), '7.280005 × 10⁵ 个/mL');
  assert.equal(concentration('0.00256'), '2.56 × 10⁻³ 个/mL');
  assert.equal(concentration('1.234567890123456789'), '1.234567890123456789 × 10⁰ 个/mL');
  for (const text of ['7.28E+05', '7.28x10^5', '7.28 × 10⁵', '7.28*100000', '728000 个/mL']) {
    assert.equal(concentration(text), '7.28 × 10⁵ 个/mL');
  }
  assert.equal(concentration('256000 cells/mL', 'cells/mL'), '2.56 × 10⁵ cells/mL');
});

test('不猜测含糊写法，仍转义原文，其他四项沿用原显示', () => {
  assert.equal(concentration('1.06*105'), '1.06*105 个/mL');
  assert.equal(concentration('<待核对>'), '&lt;待核对&gt;');
  assert.deepEqual(cells([
    {name:'活力', text:'89.50'}, {name:'活细胞总数', text:'728000'},
    {name:'结团率', text:0}, {name:'杂质比', text:'3%'}, {name:'活细胞浓度', text:'826000'}
  ]), {'活细胞总数':'728000 个', '活细胞浓度':'8.26 × 10⁵ 个/mL', '活率':'89.50%', '结团率':'0%', '碎片率':'3%'});
});
