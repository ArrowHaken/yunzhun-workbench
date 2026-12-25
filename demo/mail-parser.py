"""Offline worker: one RFC 822 message on stdin, one archive candidate on stdout."""
import base64
import csv
import io
import json
import re
import sys
import zipfile
from datetime import timedelta, timezone
from email import policy
from email.parser import BytesParser
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree as ET


MIB = 1024 * 1024
LIMIT = 24 * MIB
sys.path.insert(0, str(Path(__file__).resolve().parent))
CHINA = timezone(timedelta(hours=8))
TYPES = {
    'png': 'image/png', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'webp': 'image/webp',
    'pdf': 'application/pdf', 'csv': 'text/csv', 'xls': 'application/vnd.ms-excel',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}
BAD_TEXT = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]')
REF_LABELS = {'文库编号', '测序编号', '文库号', '测序号', '文库id', '测序id',
              'libraryid', 'libraryno', 'librarynumber', 'seqid', 'seqno', 'sequencingid'}
META = {
    'vendor': {'外送公司', '送测公司', '测序公司', '供应商', '公司名称', 'vendor'},
    'externalNo': {'报告编号', '报告号', '外部报告号', '外部报告编号', '库检报告号', '库检报告编号',
                   '报告单号', 'reportno', 'reportid', 'externalno'},
    'orderNo': {'订单号', '订单编号', 'oa订单号', 'oa单号', 'orderno', 'orderid'},
}
META_KEYS = {alias: key for key, names in META.items() for alias in names}
# Only issued shapes can stand on their own in prose. Labeled cells also allow
# legacy identifiers. Never infer a reference from an order, person or row index.
ISSUED = re.compile(r'(?<![\w.@+-])(?:(?:P?HX?|[CTBPR]FX?|Fix|AT|[CO]MGI|HAT)\d{3,}|MA\d{3,}[AG]?'
                    r'|PO-\d{8}-\d+-\d+(?:-R\d+)?)(?![\w@+-]|\.\w)', re.ASCII)
ORDER = re.compile(r'(?<![\w.@+-])PO-\d{8}-\d+(?![\w@+-]|\.\w)', re.ASCII)
TOKEN = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,159}')
URL = re.compile(r'(?:\b[a-z][a-z0-9+.-]{0,20}://|\bmailto:|\bwww\.)\S+', re.I)
SECTIONS = re.compile(r'[;；]|[，,\s](?=[ \t]{0,8}[^;；,，\s:：=]{1,80}[ \t]{0,8}[:：=])')


def fits(value, limit):
    # The archive validates lengths in JavaScript UTF-16 code units.
    return len(value) <= limit and not BAD_TEXT.search(value) and len(value.encode('utf-16-le')) <= limit * 2


def key(text):
    return re.sub(r'[\s._:：-]', '', text).lower()


def label(text):
    text = text.strip()
    if len(text) > 256:
        return text, ''
    m = re.fullmatch(r'(.+?)\s*[（(\[【]\s*(?:单位[:：]?\s*)?([^()（）\[\]【】]+)[）)\]】]', text)
    if m:
        return m[1].strip(), m[2].strip()
    return text, ''


def valid_ref(value):
    return (TOKEN.fullmatch(value) and re.search(r'[0-9]', value) and not ORDER.fullmatch(value)
            and value[-1].isalnum())


def decode(raw, charset):
    if raw.startswith((b'\xff\xfe', b'\xfe\xff')):
        return raw.decode('utf-16')
    if raw.startswith(b'\xef\xbb\xbf'):
        return raw.decode('utf-8-sig')
    for encoding in (charset, 'utf-8', 'gb18030'):
        if not encoding:
            continue
        try:
            return raw.decode(encoding)
        except (LookupError, UnicodeError, ValueError):
            pass
    raise ValueError('无法解码')


class BodyHTML(HTMLParser):
    """Read visible text and cell boundaries, never attributes, URLs or active content."""
    hidden = {'script', 'style', 'head', 'iframe', 'object', 'template', 'svg', 'blockquote'}
    blocks = {'p', 'br', 'div', 'li', 'section', 'h1', 'h2', 'h3', 'hr'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip = None
        self.lines = []
        self.text = []
        self.row = None
        self.complex = False

    def flush(self):
        text = ''.join(self.text).strip()
        if self.row is not None:
            self.row.append(text)
        elif text:
            self.lines.append(text)
        self.text = []

    def handle_starttag(self, tag, attrs):
        if self.skip:
            return
        if tag in self.hidden:
            self.skip = tag
        elif tag == 'tr':
            self.flush()
            self.row = []
        elif tag in ('td', 'th'):
            if any(k in ('colspan', 'rowspan') and v != '1' for k, v in attrs):
                self.complex = True
        elif tag in self.blocks and self.row is None:
            self.flush()
        elif tag == 'br':
            self.text.append(' ')

    def handle_endtag(self, tag):
        if self.skip:
            if self.skip == tag:
                self.skip = None
        elif tag in ('td', 'th'):
            self.flush()
        elif tag == 'tr' and self.row is not None:
            self.lines.append('\t'.join(self.row))
            self.row = None
            self.text = []
        elif tag == 'table':
            self.flush()
            self.lines.append('')
        elif tag in self.blocks and self.row is None:
            self.flush()

    def handle_data(self, data):
        if not self.skip:
            self.text.append(re.sub(r'\s+', ' ', data))

    def visible(self, html):
        self.feed(html)
        self.close()
        self.flush()
        return '\n'.join(self.lines)


def xlsx_tables(raw, warn):
    # Only read literal cell values in bounded, named ZIP members, never extract
    # paths or resolve relationships. Cached formula results aren't originals.
    with zipfile.ZipFile(io.BytesIO(raw)) as book:
        entries = book.infolist()
        if len(entries) > 512 or len(set(book.namelist())) != len(entries):
            raise ValueError('工作簿目录异常')
        budget = 16 * MIB

        def xml(path):
            nonlocal budget
            size = book.getinfo(path).file_size
            if size > min(8 * MIB, budget):
                raise ValueError('工作簿解压超限')
            budget -= size
            data = book.read(path)
            if b'\x00' in data or b'<!DOCTYPE' in data or b'<!ENTITY' in data:
                raise ValueError('不支持的 XML')
            return ET.fromstring(data)

        def rich(node):
            return ''.join(t.text or '' for t in node.iterfind('.//{*}t'))

        shared = []
        if 'xl/sharedStrings.xml' in book.namelist():
            shared = [rich(si) for si in xml('xl/sharedStrings.xml').findall('{*}si')]
        formats = []
        if 'xl/styles.xml' in book.namelist():
            styles = xml('xl/styles.xml')
            codes = {'0': 'General', '1': '0', '49': '@'}
            for fmt in styles.iterfind('{*}numFmts/{*}numFmt'):
                codes[fmt.get('numFmtId')] = fmt.get('formatCode', '')
            formats = [codes.get(x.get('numFmtId', '0'), '') for x in styles.iterfind('{*}cellXfs/{*}xf')]
        chars = 0
        for path in book.namelist():
            if not re.fullmatch(r'xl/worksheets/sheet\d+\.xml', path):
                continue
            sheet = xml(path)
            rows = []
            for node in sheet.iterfind('{*}sheetData/{*}row'):
                row = []
                for cell in node.iterfind('{*}c'):
                    pos = re.fullmatch(r'([A-Z]{1,3})[0-9]+', cell.get('r', ''))
                    col = 0
                    if pos:
                        for char in pos[1]:
                            col = col * 26 + ord(char) - 64
                    else:
                        col = len(row) + 1
                    if not len(row) < col <= 256:
                        raise ValueError('列位置异常')
                    row.extend([''] * (col - len(row)))
                    value = cell.findtext('{*}v', '')
                    kind = cell.get('t')
                    if cell.find('{*}f') is not None or kind == 'e':
                        warn('工作簿存在公式或错误单元格，已跳过')
                    elif kind == 's':
                        if not value.isdigit() or int(value) >= len(shared):
                            raise ValueError('共享字符串索引无效')
                        row[-1] = shared[int(value)]
                    elif kind == 'inlineStr':
                        row[-1] = rich(cell)
                    else:
                        if value and kind in (None, 'n') and 's' in cell.attrib:
                            style = int(cell.get('s'))
                            fmt = formats[style] if 0 <= style < len(formats) else ''
                            if re.fullmatch('0{1,160}', fmt) and value.isascii() and value.isdigit():
                                value = value.zfill(len(fmt))
                            elif fmt not in ('General', '@'):
                                warn('工作簿有复杂数字格式，已保留底层值，请核对')
                        row[-1] = value
                    chars += len(row[-1])
                    if chars > 8 * MIB:
                        raise ValueError('工作簿内容过长')
                if row:
                    rows.append(row)
                if len(rows) > 5000:
                    raise ValueError('行数超限')
            if rows:
                yield rows


def matches_file(ext, raw):
    if ext == 'csv':
        return bool(raw) and b'\x00' not in raw
    if ext == 'webp':
        return raw.startswith(b'RIFF') and raw[8:12] == b'WEBP'
    if ext == 'png':
        return raw.startswith(b'\x89PNG\r\n\x1a\n') and raw[12:16] == b'IHDR'
    if ext in ('xlsx', 'docx'):
        return raw.startswith(b'PK\x03\x04') and b'[Content_Types].xml' in raw and (b'xl/' if ext == 'xlsx' else b'word/') in raw
    if ext in ('jpg', 'jpeg'):
        return raw.startswith(b'\xff\xd8\xff') and raw.endswith(b'\xff\xd9')
    return raw.startswith({'pdf': b'%PDF-',
                           'xls': b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'}[ext])


class Archive:
    def __init__(self):
        self.data = dict(messageId='', subject='', sender='', receivedAt='', vendor='', externalNo='',
                         orderNo='', note='', refs=[], fields=[], files=[], warning='')
        self.warnings = []
        self.refs = {}
        self.meta = {name: set() for name in META}
        self.notes = []
        self.files = []
        self.size = 0
        self.field_bytes = 0

    def warn(self, text):
        text = BAD_TEXT.sub('?', text[:160]).encode('utf-16-le')[:320].decode('utf-16-le', 'ignore')
        if text not in self.warnings and len(self.warnings) < 12:
            self.warnings.append(text)

    def add_ref(self, ref):
        if not valid_ref(ref):
            self.warn('文库编号为空或不明确')
            return False
        if len(self.refs) >= 500 and ref not in self.refs:
            self.warn('文库编号超过 500 个，请查看原邮件')
            return False
        self.refs[ref] = None
        return True

    def field(self, ref, name, value, unit=''):
        if not value:
            return
        if not name or not fits(name, 160) or not fits(value, 2048) or not fits(unit, 80):
            self.warn('数据列名缺失、字段超长或含无效字符，已跳过')
        elif len(self.data['fields']) >= 2000:
            self.warn('报告数据超过 2000 项')
        else:
            item = dict(ref=ref, name=name, value=value, unit=unit)
            # Reserve room for base64 originals in the bounded worker response.
            self.field_bytes += len(json.dumps(item))
            if self.field_bytes > 7 * MIB:
                self.warn('字段内容超限，请查看原邮件')
            else:
                self.data['fields'].append(item)

    def table(self, rows, found):
        headers = None
        seen = False
        for i, raw in enumerate(rows):
            if i >= 5000 or len(raw) > 256:
                self.warn('表格行列数超限')
                break
            row = [c.strip() for c in raw]
            if not any(row):
                continue
            keys = [key(c) for c in row]
            refs = [j for j, k in enumerate(keys) if k in REF_LABELS]
            if refs:
                seen = True
                if len(refs) > 1:
                    self.warn('有多个编号列，请核对')
                    headers = None
                    continue
                ref_col = refs[0]
                headers = [label(c) for c in row]
                name_col = next((j for j,k in enumerate(keys) if k in ('字段名','字段','原列名','项目','指标','name')), None)
                value_col = next((j for j,k in enumerate(keys) if k in ('值','原值','数值','内容','结果','value')), None)
                unit_col = next((j for j,k in enumerate(keys) if k in ('单位','unit')), None)
                continue
            if not headers:
                if len(row) == 2 and keys[0] in META_KEYS and row[1]:
                    self.meta[META_KEYS[keys[0]]].add(row[1])
                continue
            if len(row) > len(headers) and any(row[len(headers):]):
                self.warn('表格数据超出表头范围')
                continue
            row.extend([''] * (len(headers) - len(row)))
            ref = row[ref_col]
            if not self.add_ref(ref):
                continue
            found.add(ref)
            used = {ref_col}
            if name_col is not None and value_col is not None:
                self.field(ref, row[name_col], row[value_col], row[unit_col] if unit_col is not None else '')
                used.update((name_col, value_col, unit_col))
            for j, (name, unit) in enumerate(headers):
                if j not in used and row[j]:
                    if key(name) in META_KEYS:
                        self.meta[META_KEYS[key(name)]].add(row[j])
                    self.field(ref, name, row[j], unit)
        return seen

    def text(self, text, subject=False):
        if BAD_TEXT.search(text):
            self.warn('正文含无效字符，请核对原邮件')
            text = BAD_TEXT.sub('\ufffd', text)
        current = ''
        lines = text.splitlines()
        i = 0
        while i < len(lines):
            line = lines[i].strip(' \u3000')
            i += 1
            if not line.strip() or line.lstrip().startswith('>'):
                current = ''
                continue
            if re.match(r'(?i)^-{2,}\s*(原始邮件|original message|forwarded message)', line):
                self.warn('存在转发或引用内容，请核对原邮件')
                break
            sep = next((ch for ch in ('\t', '|', ',', ';') if ch in line), None)
            if sep and not subject:
                parts = line.strip('|').split(sep)
                if any(key(c) in REF_LABELS for c in parts) and not (len(parts) == 2 and valid_ref(parts[1].strip())):
                    group = [line]
                    while i < len(lines) and sep in lines[i] and not lines[i].lstrip().startswith('>'):
                        group.append(lines[i])
                        i += 1
                    if sep == '|':
                        group = [s.strip().strip('|') for s in group if not re.fullmatch(r'[-:|\s]+', s)]
                    self.table(csv.reader(group, delimiter=sep, strict=True), set())
                    current = ''
                    continue
                if len(parts) == 2 and sep == '\t':
                    line = ':'.join(parts)
            if not subject:
                self.notes.append(line)
            line = URL.sub(' ', line)
            if subject:
                line = re.sub(r'^(?:(?:re|fw|fwd|回复|转发|回件)\s*[:：]\s*|【回件】\s*)+', '', line, flags=re.I)
            for section in SECTIONS.split(line):
                pair = re.match(r'^\s*([^:：=\n]{1,160})\s*[:：=]\s*(.*)$', section)
                if pair:
                    name, unit = label(pair[1])
                    k, value = key(name), pair[2].strip()
                    if k in META_KEYS:
                        if value:
                            self.meta[META_KEYS[k]].add(value)
                        if META_KEYS[k] == 'orderNo':
                            current = ''
                        continue
                    if k in REF_LABELS:
                        ids = re.split(r'[\s,，、]+', value.strip('。 ,，、'))
                        current = ''
                        for ref in ids:
                            if self.add_ref(ref) and len(ids) == 1:
                                current = ref
                        continue
                    if current and not subject and k not in ('备注', '说明'):
                        self.field(current, name, value, unit)
                    # An explicit field, e.g. a sample name or a vendor's ID, is
                    # not a second source of unlabelled archive references.
                    continue
                if key(section) in REF_LABELS:
                    current = ''
                    self.warn('缺少文库编号，请核对正文')
                for m in ISSUED.finditer(section):
                    if current and m[0] != current:
                        current = ''
                        self.warn('正文编号发生变化，请核对字段归属')
                    self.add_ref(m[0])
                orders = ORDER.findall(section)
                if orders:
                    current = ''
                    self.meta['orderNo'].update(orders)

    def document(self, report, found):
        if report['warning']:
            self.warn(report['warning'])
        for name in ('vendor','externalNo','orderNo'):
            value = report.get(name)
            if value:
                self.meta[name].add(value)
        if report.get('reportDate'):
            if self.data.get('reportDate') and self.data['reportDate'] != report['reportDate']:
                self.warn('多份报告日期不同，请分别核对')
            else:
                self.data['reportDate'] = report['reportDate']
        for ref in report['refs']:
            if self.add_ref(ref):
                found.add(ref)
        for item in report['fields']:
            if not item['ref'] or item['ref'] in found:
                self.field(**item)
        for item in report['files']:
            size = len(base64.b64decode(item['data'].split(',',1)[1],validate=True))
            if len(self.files) >= 64 or self.size + size > LIMIT:
                self.warn('部分图表超过限制，已保留在报告原件内')
                break
            self.size += size
            ref = item['ref'] if item['ref'] in found else ''
            item['ref'] = ref
            self.files.append((item, {ref} if ref else set()))

    def attachment(self, part, name, raw):
        if not name:
            ext = next((k for k, v in TYPES.items() if v == part.get_content_type()), '')
            name = 'inline-' + str(len(self.files) + 1) + '.' + ext
        ext = name.rpartition('.')[2].lower()
        if '.' not in name or ext not in TYPES or not fits(name, 240) or re.search(r'[/\\\t\r\n]', name):
            self.warn('不支持的附件或文件名：' + name)
            return
        if len(self.files) >= 64 or self.size + len(raw) > LIMIT:
            self.warn('附件超过 64 件或合计 24 MiB：' + name)
            return
        if not matches_file(ext, raw):
            self.warn('附件内容与扩展名不符：' + name)
            return
        self.size += len(raw)
        found = set()
        item = dict(name=name, ref='', data='data:' + TYPES[ext] + ';base64,' + base64.b64encode(raw).decode('ascii'))
        self.files.append((item, found))
        if ext == 'pdf':
            try:
                from mail_pdf import parse_pdf
                self.document(parse_pdf(raw), found)
            except Exception:
                self.warn('PDF 未能提取，已保留原件：' + name)
            return
        if ext not in ('csv', 'xlsx'):
            return
        try:
            if ext == 'csv':
                text = decode(raw, part.get_content_charset())
                sep = next((s for line in text.splitlines()[:30] for s in (',', '\t', ';', '|')
                            if s in line and any(key(c.strip('"')) in REF_LABELS for c in line.split(s))), ',')
                ok = self.table(csv.reader(io.StringIO(text, newline=''), delimiter=sep, strict=True), found)
            else:
                ok = False
                for rows in xlsx_tables(raw, self.warn):
                    if self.table(rows, found):
                        ok = True
                    elif any(any(row) for row in rows):
                        self.warn('工作簿有未识别编号列的工作表：' + name)
            if not ok or not found:
                self.warn('表格未识别到有效的文库编号或测序编号列：' + name)
        except Exception:
            self.warn('表格解析异常，已保留原件：' + name)

    def visit(self, part, depth=0, body=True):
        name = (part.get_filename() or '').strip()
        kind = part.get_content_type()
        if depth > 20:
            self.warn('邮件嵌套层级过多')
        elif part.get_content_maintype() == 'multipart' and part.is_multipart():
            children = list(part.iter_parts())
            # A multipart/alternative is one body, not two copies of the same rows.
            preferred = None
            if kind == 'multipart/alternative':
                preferred = next((p for p in reversed(children) if p.get_content_type() in ('text/html', 'multipart/related')
                                  and not p.is_attachment()), None)
            for p in children:
                try:
                    self.visit(p, depth + 1, body and (preferred is None or p is preferred))
                except Exception:
                    self.warn('邮件片段解析异常，请核对原邮件')
        elif part.is_multipart() or kind.startswith('message/'):
            self.warn('未解析嵌套邮件：' + (name or kind))
        else:
            if str(part.get('Content-Transfer-Encoding', '')).strip().lower() not in (
                    '', '7bit', '8bit', 'binary', 'quoted-printable', 'base64'):
                self.warn('未识别的邮件传输编码，请查看原邮件')
            raw = part.get_payload(decode=True) or b''
            if name or part.is_attachment() or kind not in ('text/plain', 'text/html'):
                self.attachment(part, name, raw)
            elif body:
                if len(raw) > 2 * MIB:
                    self.warn('正文过长，请核对原邮件')
                    return
                text = decode(raw, part.get_content_charset())
                if kind == 'text/html':
                    html = BodyHTML()
                    text = html.visible(text)
                    if html.complex:
                        self.warn('HTML 有合并单元格，请核对列对应关系')
                self.text(text)
        if part.defects:
            self.warn('邮件结构或传输编码异常')

    def parse(self, raw):
        if not raw or len(raw) > LIMIT:
            self.warn('邮件为空' if not raw else '邮件超过 24 MiB')
            return
        msg = BytesParser(policy=policy.default).parsebytes(raw)
        for name, header, limit in [('messageId', 'Message-ID', 998), ('subject', 'Subject', 1024), ('sender', 'From', 512)]:
            values = msg.get_all(header, [])
            if len(values) > 1:
                self.warn('邮件头重复：' + header)
            elif values:
                value = str(values[0]).strip()
                if fits(value, limit):
                    self.data[name] = value
                else:
                    self.warn('邮件头过长或含无效字符：' + header)
        dates = [str(h).rsplit(';', 1)[-1] for h in msg.get_all('Received', [])]
        if msg.get('Date'):
            dates.append(str(msg['Date']))
        for date in dates:
            try:
                dt = parsedate_to_datetime(date.strip())
                if dt.tzinfo:
                    dt = dt.astimezone(CHINA)
                self.data['receivedAt'] = dt.date().isoformat()
                break
            except (ValueError, TypeError, OverflowError):
                self.warn('邮件日期无效')
        self.text(self.data['subject'], subject=True)
        self.visit(msg)

    def finish(self):
        data = self.data
        data['refs'] = list(self.refs)
        if not data['refs']:
            self.warn('未识别文库编号')
        for name, values in self.meta.items():
            if len(values) == 1 and fits(next(iter(values)), 160):
                data[name] = next(iter(values))
            elif values:
                self.warn('信息不唯一或过长：' + name)
        for item, found in self.files:
            # A filename may confirm a known reference, but cannot introduce one.
            stem = item['name'].rsplit('.', 1)[0]
            matches = {r for r in self.refs if r in stem and re.search(r'(?<![A-Za-z0-9.@+-])' + re.escape(r) + r'(?![A-Za-z0-9.@+-])', stem)}
            issued = set(ISSUED.findall(stem.replace('_', ' ')))
            if issued - self.refs.keys() or (matches and found and matches != found):
                self.warn('文件名与表内编号不一致：' + item['name'])
            elif len(found or matches) == 1:
                item['ref'] = next(iter(found or matches))
            data['files'].append(item)
        note = '\n'.join(self.notes)
        if not fits(note, 6000):
            self.warn('正文超过 6000 字，请查看原邮件')
            note = note[:6000].encode('utf-16-le')[:12000].decode('utf-16-le', 'ignore')
        data['note'] = note
        data['warning'] = '；'.join(self.warnings)
        return data


if __name__ == '__main__':
    archive = Archive()
    try:
        archive.parse(sys.stdin.buffer.read(LIMIT + 1))
    except Exception:
        archive.warn('邮件解析异常，请核对原邮件')
    print(json.dumps(archive.finish(), ensure_ascii=True, separators=(',', ':')))
