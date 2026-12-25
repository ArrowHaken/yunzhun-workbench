"""Read report tables and labelled figure pages locally, without interpreting results."""
import base64
import io
import json
import logging
import os
import re
import subprocess
import sys
import unicodedata
from datetime import date
from pathlib import Path

import pdfplumber
from PIL import Image, ImageChops

MAX_PDF = 16 * 1024 * 1024
MAX_PICTURES = 8 * 1024 * 1024
REF = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,159}')
REF_NAMES = {'文库编号', '测序编号', '文库号', '测序号', '文库名称', '样本ID', 'LibraryID', 'LibraryName'}
META = {'合同编号', '项目名称', '项目编号', '报告编号', '报告号', '检测日期', '质检日期', '接收日期', '收样日期', '发布日期'}


def column(text):
    label = re.sub(r'\s+', '', text)
    unit = re.fullmatch(r'(.+?)[（(]([^()（）]+)[）)]', label)
    return unit.groups() if unit else (label, '')


def iso_date(value):
    try:
        return date.fromisoformat(value.replace('/', '-')).isoformat()
    except ValueError:
        return ''


def field(ref, name, value, unit=''):
    return dict(ref=ref, name=name, value=value, unit=unit)


def figure_page(page):
    # Only full-page, embedded JPEGs from a results appendix, never a logo or a legend.
    if len(page.images) != 1:
        return None
    image = page.images[0]
    data = image['stream'].get_rawdata()
    if not data or not data.startswith(b'\xff\xd8\xff') or len(data) > 4 * 1024 * 1024:
        return None
    with Image.open(io.BytesIO(data), formats=('JPEG',)) as full:
        w, h = full.size
        if min(w, h) < 600 or w*h > 16000000:
            return None
        # The image header contains the vendor's own Sample ID. Read that area only.
        title = full.crop((0, 0, int(w * .3363), int(h * .0296))).resize((1000,96))
        gray = full.convert('L')
        box = ImageChops.invert(gray).point(lambda x: 255 if x > 35 else 0).getbbox()
        if not box:
            return None
        cropped = full.crop((max(0,box[0]-24),max(0,box[1]-16),min(w,box[2]+24),min(h,box[3]+24)))
        cropped.thumbnail((1750, 1350))
        out = io.BytesIO()
        cropped.convert('RGB').save(out, 'JPEG', quality=91)
        return page.page_number, title, out.getvalue()


def identify_figures(figures, ids):
    if not figures:
        return []
    # The existing offline OCR worker returns tokens and coordinates, not inferred values.
    python = os.environ.get('YZ_COUNT_PYTHON') or sys.executable
    worker = Path(__file__).with_name('count-worker.py')
    # Batch the header strips, then isolate each by its original bounds even if OCR skips one.
    payload = []
    for start in range(0,len(figures),9):
        batch = Image.new('RGB',(1000,960),'white')
        for i, (_, strip, _) in enumerate(figures[start:start+9]):
            batch.paste(strip,(0,12+i*104))
        buf = io.BytesIO()
        batch.save(buf,'PNG')
        payload.append(base64.b64encode(buf.getvalue())+b'\n')
    try:
        result = subprocess.run([python, '-I', '-B', str(worker)], input=b''.join(payload),
                                capture_output=True, timeout=15, check=True)
        batches = [json.loads(line) or [] for line in result.stdout.splitlines()]
        if len(batches) != len(payload):
            raise ValueError
        matches = []
        for i in range(len(figures)):
            top = 12 + i%9*104
            tokens = [t for t in batches[i//9] if top <= (t[3]+t[5])/2 < top+96]
            labels = [t for t in tokens if t[1] >= .9 and re.fullmatch('sample *id[:：]?', t[0], re.I)]
            hits = [t[0] for t in tokens if t[1] >= .98 and t[0] in ids and len(labels)==1
                    and t[2] >= labels[0][4] and t[3] < labels[0][5] and t[5] > labels[0][3]]
            matches.append(ids[hits[0]] if len(hits)==1 else '')
        return matches
    except (OSError, ValueError, subprocess.SubprocessError):
        return [''] * len(figures)


class Report:
    def __init__(self):
        self.vendor = self.external = self.date = self.received = self.order = ''
        self.rows = {}
        self.meta = {}
        self.warnings = []
        self.headers = []
        self.slot = None
        self.pages = {}
        self.figures = []
        self.picture_bytes = 0
        self.expected = None

    def warn(self, message):
        if message not in self.warnings and len(self.warnings) < 8:
            self.warnings.append(message)

    def metadata(self, name, value):
        if not value:
            return
        if name in self.meta and self.meta[name] != value:
            self.warn('报告信息不唯一，请核对原件')
            return
        self.meta[name] = value

    def row(self, ref, cells, page):
        if not REF.fullmatch(ref) or not any(c.isdigit() for c in ref):
            self.warn('存在无法确认的文库名称，请核对原表')
            return
        if not cells or len(self.rows) >= 500:
            self.warn('明细缺失或行数超限')
            return
        if ref in self.rows:
            # wkhtmltopdf prints a boundary row twice, splitting a wrapped cell across pages.
            previous = self.rows[ref]
            if page != self.pages[ref] + 1 or not cells.get(('序号','')) or cells.get(('序号','')) != previous.get(('序号','')):
                self.warn('同一编号出现多次，请核对原表')
                return
            for key, value in cells.items():
                old = previous.get(key, '')
                if not old or value.startswith(old):
                    previous[key] = value
                elif not old.startswith(value):
                    self.warn('跨页重复行内容不同，请核对原表')
            return
        self.rows[ref] = cells
        self.pages[ref] = page

    def table(self, rows, page):
        if not rows or len(rows[0]) > 80:
            return
        first = [column(c)[0] for c in rows[0]]
        if first[0] in META:
            for row in rows:
                for label, value in zip(row[::2], row[1::2]):
                    if label in META:
                        self.metadata(label, value)
            return
        if '检测样本数' in first and len(rows)==2:
            for label, value in zip(first, rows[1]):
                if label.endswith('样本数') and value.isdigit():
                    self.metadata(label, value)
                    if label == '检测样本数':
                        self.expected = int(value)
            return
        candidates = [i for i, name in enumerate(first) if name in REF_NAMES]
        if candidates:
            self.headers = [column(c) for c in rows.pop(0)]
            self.slot = candidates[0] if len(candidates)==1 else None
            if self.slot is None:
                self.warn('表中有多个可能的文库编号列')
            if 'HGC编号' in first and '文库名称' in first:
                self.vendor = '海普洛斯'
            if {'样本ID','样本编号','质检结论'} <= set(first) and self.meta.get('项目名称','').startswith('RPcsn'):
                self.vendor = '星源未来'
        elif not self.headers or not any(r[0].isdigit() for r in rows):
            return
        if self.slot is None:
            return
        prefix = ''
        for row in rows:
            if len(row) != len(self.headers):
                continue
            if not row[self.slot] and not row[0] and ('文库类型','') in self.headers:
                prefix = row[self.headers.index(('文库类型',''))]
                continue
            if self.headers[0][0] == '序号' and not row[0].isdigit():
                if any(row):
                    self.warn('结果表中存在未识别的行')
                continue
            if prefix:
                idx = self.headers.index(('文库类型',''))
                if not row[idx].startswith(prefix):
                    row[idx] = prefix + row[idx]
                prefix = ''
            cells = {}
            for key, value in zip(self.headers, row):
                if not value:
                    continue
                if not key[0] or key in cells:
                    self.warn('结果表中有空白或重复列名')
                    continue
                cells[key] = value
            self.row(row[self.slot], cells, page)

    def finish(self):
        if not self.rows:
            self.warn('未识别到逐文库结果，请核对原件')
        if self.expected is not None and self.expected != len(self.rows):
            self.warn('明细行数与报告汇总不符')
        numbers = [cells.get(('序号','')) for cells in self.rows.values()]
        if any(numbers) and [str(i) for i in range(1, len(numbers)+1)] != numbers:
            self.warn('结果表序号不连续，请核对原表')
        for key in ('报告编号','报告号','合同编号','项目编号'):
            self.external = self.external or self.meta.get(key,'')
        if not self.external and self.vendor == '星源未来':
            self.external = self.meta.get('项目名称','')
        for key in ('发布日期','质检日期','检测日期'):
            self.date = self.date or iso_date(self.meta.get(key,''))
        fields = [field('', name, value) for name, value in self.meta.items()]
        ids = {}
        for ref, cells in self.rows.items():
            fields.extend(field(ref,name,value,unit) for (name,unit),value in cells.items())
            fields.append(field(ref,'原表页码',str(self.pages[ref])))
            code = cells.get(('样本编号',''))
            if code:
                ids[code] = ref if code not in ids else ''
        files = []
        matches = identify_figures(self.figures, ids)
        for (page, _, image), ref in zip(self.figures, matches):
            if not ref or matches.count(ref) != 1:
                self.warn('部分峰图编号未确认，已保留在整份报告下')
                ref = ''
            else:
                fields.append(field(ref,'峰图页码',str(page)))
            files.append(dict(name=f'{ref or "待核对"}_第{page}页.jpg',ref=ref,
                              data='data:image/jpeg;base64,'+base64.b64encode(image).decode('ascii')))
        return dict(vendor=self.vendor,externalNo=self.external,reportDate=self.date,receivedAt=self.received,
                    orderNo=self.order,refs=list(self.rows),fields=fields,files=files,warning='；'.join(self.warnings))


def receipt(report, page):
    # The existing walkthrough also uses table, key/value and stacked receipt layouts.
    lines = unicodedata.normalize('NFKC', page.extract_text()).splitlines()
    if '回件号 订单 收件日期' not in lines or '随附文件' not in lines:
        return False
    start = lines.index('回件号 订单 收件日期') + 1
    report.external, report.order, report.received = lines[start].split()
    report.vendor = lines[0].split(' QA / ')[0].strip()
    body = lines[start+1:lines.index('随附文件')]
    if body[0] == '收件记录':
        pairs = [line.replace('样本 / 文库','样本/文库').split(' ',1) for line in body[1:]]
        cells = {column(k):v for k,v in pairs}
        report.row(cells[('编号','')], cells, page.page_number)
    elif body[0].startswith('编号 '):
        keys = [column(c) for c in body[0].replace('样本 / 文库','样本/文库').split()]
        for line in body[1:]:
            ref, rest = line.split(' ',1)
            report.row(ref, dict(zip(keys, [ref, *rest.rsplit(' ',len(keys)-2)], strict=True)), page.page_number)
    else:
        for i in range(0,len(body),3):
            ref, label = body[i].split(' ',1)
            cells = {('编号',''):ref,('样本/文库',''):label}
            cells.update(zip(map(column,body[i+1].split()),body[i+2].split(),strict=True))
            report.row(ref,cells,page.page_number)
    return True


def parse_pdf(raw):
    if not raw.startswith(b'%PDF-') or len(raw) > MAX_PDF:
        raise ValueError('请核对 PDF 格式和大小')
    report = Report()
    logging.getLogger('pdfminer').setLevel(logging.ERROR)
    with pdfplumber.open(io.BytesIO(raw)) as doc:
        if len(doc.pages) > 100:
            raise ValueError('页数过多')
        for page in doc.pages:
            if len(page.chars)>30000 or len(page.edges)>8000:
                raise ValueError('页面过于复杂')
            if report.vendor == '星源未来' and report.rows and len(page.chars) < 80 and page.images:
                item = figure_page(page)
                if not item or len(report.figures)>=60 or report.picture_bytes+len(item[2]) > MAX_PICTURES:
                    report.warn('部分图片未单独提取，请查看原件')
                else:
                    report.figures.append(item)
                    report.picture_bytes += len(item[2])
            elif page.chars:
                clean = page.dedupe_chars()
                if page.page_number == 1 and receipt(report,clean):
                    continue
                for table in clean.find_tables():
                    rows = [[(cell or '').replace('\n','').strip() for cell in row] for row in table.extract()]
                    report.table(rows, page.page_number)
            page.close()
    return report.finish()


if __name__ == '__main__':
    try:
        result = parse_pdf(sys.stdin.buffer.read(MAX_PDF+1))
    except Exception:
        sys.exit(1)
    print(json.dumps(result,ensure_ascii=False,separators=(',',':')))
