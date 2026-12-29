import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readInvoicePdf,renderInvoicePage} from '../yunzhun-staff-desk/invoice-pdf.mjs';
import {createInvoiceReader} from '../yunzhun-staff-desk/invoice-photo.mjs';

const real=process.env.YZ_INVOICE_PDF_TEST==='1';
const python=process.env.YZ_INVOICE_PYTHON || process.env.YZ_MAIL_PYTHON || 'python3';
const expected={invNo:'00003456',at:'2026-12-08',title:'远山技术有限公司',issuer:'云准技术有限公司',
  titleTaxId:'910000000012345678',issuerTaxId:'910000000087654321',invoiceItem:'技术服务费',taxCategory:'技术服务',amount:'39000.00'};

// Only generated, fictional documents. The tests never read real invoices or write PDFs to disk.
function sample(...pages){
  return execFileSync(python,['-I','-B','-c',`
import os, sys
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.pdfencrypt import StandardEncryption
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen.canvas import Canvas

pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
mode = sys.argv[1]
lock = StandardEncryption('test' if mode == 'locked' else '', ownerPassword='owner', canPrint=0, strength=128) if mode in ('locked', 'protected') else None
c = Canvas(sys.stdout.buffer, pagesize=(900, 450), encrypt=lock)
for kind in sys.argv[1:]:
    if kind == 'scan':
        img = Image.new('RGB', (1800, 900), 'white')
        draw = ImageDraw.Draw(img)
        font = os.environ.get('YZ_INVOICE_TEST_FONT')
        if font:
            f = ImageFont.truetype(font, 42)
            for i, s in enumerate(['发票识别测试（无效样张）', '发票号码：26000000001234567890', '开票日期：2026年12月08日',
                                  '购买方名称：远山技术有限公司', '销售方名称：云准技术有限公司',
                                  '项目名称：＊研发和技术服务＊测试服', '务费', '价税合计（小写）￥39000.00']):
                draw.text((120, 60 + i * 95), s, 'black', font=f)
        else:
            draw.text((120, 80), 'TEST ONLY 00003456', 'black')
        c.drawImage(ImageReader(img), 0, 0, 900, 450)
    else:
        c.setFont('STSong-Light', 16)
        c.drawString(50, 410, '无效样张')
        if kind not in ('unknown', 'details'):
            c.drawString(510, 410, '发票号码：')
            c.drawString(620, 410, '00003457' if kind == 'other' else '00003456')
        if kind == 'two':
            c.drawString(50, 180, '发票号码：00003457')
        if kind == 'details':
            c.drawString(50, 245, '*技术服务*技术服务费')
            c.drawString(50, 220, '*生物化学制品*LibraryB')
        elif kind == 'ambiguous':
            c.drawString(50, 360, '开票日期：2026年02月29日')
            c.drawString(50, 300, '名称：只有一个无归属名称')
            c.drawString(50, 260, '小写：￥10.00 ￥20.00')
        elif kind == 'extra':
            c.drawString(50, 260, '*服务*其他服务费')
        else:
            c.drawString(510, 365, '开票日期：2026年12月08日')
            c.drawString(495, 300, '名称：云准技术有限公司')
            c.drawString(50, 300, '名称：远山技术有限公司')
            c.drawString(495, 250, '纳税人识别号：910000000087654321')
            c.drawString(50, 250, '纳税人识别号：910000000012345678')
            if kind == 'wrapped':
                c.drawString(50, 195, '＊ 研发和 技术服务 ＊ 测试服')
                c.drawString(50, 172, '务费')
                c.drawString(510, 195, '次')
            elif kind == 'repeated':
                c.drawString(50, 226, '项目名称')
                c.drawString(50, 206, '*生物化学制品*')
                c.drawString(50, 186, 'Example Library Product A')
                c.drawString(50, 166, '*生物化学制品*LibraryB')
            else:
                c.drawString(50, 195, '*技术服务*技术服务费')
                if kind == 'multi':
                    c.drawString(50, 172, '*研发和技术服务*技术服务费')
            c.drawString(50, 140, '合计 ￥36792.45 ￥2207.55')
            c.drawString(50, 80, '价税合计（大写）')
            c.drawString(490, 80, '（小写）')
            c.drawString(610, 80, '￥39,001.00' if kind == 'conflict' else '￥39,000.00')
    c.showPage()
c.save()
`,...pages],{maxBuffer:8*1024*1024});
}

test('非 PDF、空文件和超过 8 MB 的文件不进入解析或 OCR',async()=>{
  for(const data of [null,'text',Buffer.alloc(0),Buffer.from('not a PDF'),Buffer.alloc(8*1024*1024+1)]){
    await assert.rejects(readInvoicePdf(data,assert.fail),/8 MB|格式/);
  }
});

test('识别环境异常不向调用方暴露路径或票面内容',async t=>{
  const old=process.env.YZ_INVOICE_PYTHON;
  t.after(()=>{if(old===undefined)delete process.env.YZ_INVOICE_PYTHON;else process.env.YZ_INVOICE_PYTHON=old;});
  process.env.YZ_INVOICE_PYTHON='/missing/private/python';
  await assert.rejects(readInvoicePdf(Buffer.from('%PDF-1.7\nprivate\n%%EOF')),{
    message:'本机 PDF 解析服务不可用，请检查识别环境'
  });
});

test('发票预览默认第一页，逐页返回 PNG，拒绝无效文件、错误页码和不存在的页面',{skip:!real},async()=>{
  const pdf=sample('text','extra');
  const first=await renderInvoicePage(pdf),second=await renderInvoicePage(pdf,2);
  for(const png of [first,second]){
    assert.ok(Buffer.isBuffer(png));assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  }
  assert.deepEqual(first,await renderInvoicePage(pdf,1));assert.notDeepEqual(first,second);
  for(const page of [0,-1,1.5,'2',6])await assert.rejects(renderInvoicePage(pdf,page),/页码/);
  await assert.rejects(renderInvoicePage(pdf,3));
  await assert.rejects(renderInvoicePage(Buffer.from('not a PDF')),/格式/);
});

test('文字票使用坐标解析九字段，保留前导零和双栏归属，歧义留空，不调 OCR',{skip:!real},async()=>{
  const result=await readInvoicePdf(sample('text'),assert.fail);
  assert.deepEqual(result,{fields:expected,pages:1,warning:'',method:'text'});
  const partial=await readInvoicePdf(sample('ambiguous'),assert.fail);
  assert.deepEqual(Object.entries(partial.fields).filter(([,v])=>v),[['invNo',expected.invNo]]);
  assert.match(partial.warning,/核对/);
});

test('文字票类别保留原文，项目名可换行，同类只取一次，异类留空提醒核对',{skip:!real},async()=>{
  const wrapped=await readInvoicePdf(sample('wrapped'),assert.fail);
  assert.deepEqual(wrapped.fields,{...expected,taxCategory:'研发和技术服务',invoiceItem:'测试服务费'});
  const repeated=await readInvoicePdf(sample('repeated'),assert.fail);
  assert.deepEqual(repeated.fields,{...expected,taxCategory:'生物化学制品',invoiceItem:''});
  assert.equal(repeated.warning,'');
  for(const pages of [['multi'],['text','multi'],['multi','text']]){
    const result=await readInvoicePdf(sample(...pages),assert.fail);
    assert.deepEqual(result.fields,{...expected,taxCategory:''});
    assert.match(result.warning,/税则号类别.*核对/);
  }
});

test('扫描票仅将本页 PNG 交给本机图片 OCR，结果只保留发票字段，识别失败不伪造结果',{skip:!real},async()=>{
  const scan=sample('scan');
  let calls=0;
  const result=await readInvoicePdf(scan,async png=>{
    calls++;
    assert.ok(Buffer.isBuffer(png));assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16),2400);assert.equal(png.readUInt32BE(20),1200);
    return {...expected,private:'内部信息'};
  });
  assert.equal(calls,1);assert.deepEqual(result,{fields:expected,pages:1,method:'ocr',warning:''});
  const empty=await readInvoicePdf(scan,async()=>({}));
  assert.equal(empty.pages,1);assert.match(empty.warning,/补录/);
  assert.deepEqual(Object.values(empty.fields),Object.keys(expected).map(()=>''));
  await assert.rejects(readInvoicePdf(sample('scan','scan'),async()=>({})),/拆分/);
  await assert.rejects(readInvoicePdf(scan,async()=>{throw Error('/private/file 测试票号');}),{
    message:'扫描发票识别失败，请重试或手动填写'
  });
});

test('文字层仅有冲突明细，回退 OCR 只读到一类也不能据此选定类别',{skip:!real},async()=>{
  const result=await readInvoicePdf(sample('details'),async()=>({invNo:expected.invNo,taxCategory:'技术服务'}));
  assert.equal(result.method,'ocr');assert.equal(result.fields.invNo,expected.invNo);
  assert.equal(result.fields.taxCategory,'');assert.match(result.warning,/税则号类别.*核对/);
});

test('同号多页只取一页，项目和类别冲突留空；异号、无号、同号金额冲突及同页多票要求拆分',{skip:!real},async()=>{
  const result=await readInvoicePdf(sample('extra','text'),assert.fail);
  assert.deepEqual(result.fields,{...expected,invoiceItem:'',taxCategory:''});assert.equal(result.pages,2);
  assert.match(result.warning,/第 2 页.*税则号类别.*核对/);
  for(const pages of [['text','other'],['text','unknown'],['text','conflict'],['two']]){
    await assert.rejects(readInvoicePdf(sample(...pages),assert.fail),/拆分/);
  }
  const mixed=sample('text','scan');
  const same=await readInvoicePdf(mixed,async()=>expected);
  assert.equal(same.method,'mixed');assert.deepEqual(same.fields,expected);
  const different=await readInvoicePdf(mixed,async()=>({...expected,taxCategory:'研发和技术服务'}));
  assert.deepEqual(different.fields,{...expected,taxCategory:''});assert.match(different.warning,/税则号类别.*核对/);
  await assert.rejects(readInvoicePdf(mixed,async()=>({...expected,invNo:'00003457'})),/拆分/);
  let n=0;
  await assert.rejects(readInvoicePdf(sample('scan','scan'),async()=>({invNo:'0000000'+(++n)})),/拆分/);
  assert.equal(n,2);
});

test('拒绝损坏、加密（包括无需密码即可打开）和超过 5 页的 PDF',{skip:!real},async()=>{
  const valid=sample('text');
  for(const doc of [valid.subarray(0,-30),Buffer.from('%PDF-1.7\nprivate\n%%EOF')]){
    await assert.rejects(readInvoicePdf(doc,assert.fail),/损坏/);
  }
  for(const mode of ['locked','protected'])await assert.rejects(readInvoicePdf(sample(mode),assert.fail),/加密/);
  await assert.rejects(readInvoicePdf(sample(...Array(6).fill('text')),assert.fail),/5 页/);
});

test('虚构扫描样张通过真实离线 OCR 识别票号、日期、价税合计、类别与跨行项目',{
  skip:!real || !process.env.YZ_COUNT_PYTHON || !process.env.YZ_INVOICE_TEST_FONT
},async()=>{
  const {fields,method}=await readInvoicePdf(sample('scan'),createInvoiceReader());
  assert.equal(method,'ocr');assert.equal(fields.invNo,'26000000001234567890');
  assert.equal(fields.at,expected.at);assert.equal(fields.amount,expected.amount);
  assert.equal(fields.taxCategory,'研发和技术服务');assert.equal(fields.invoiceItem,'测试服务费');
});
