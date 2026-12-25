"""Extract a LibInfo report and its labelled Caliper figures from supplied bytes only."""
import base64
import re
from collections import Counter, defaultdict
from datetime import date
from html.parser import HTMLParser
from urllib.parse import unquote
from xml.etree.ElementTree import TreeBuilder


_META = {'项目名称', '项目编号', '合同编号', '报告编号', '报告号', '收样日期', '库检日期', '审核日期'}


class _Page(HTMLParser):
    """Build an inert tree. Text between list items is significant in this report."""
    ignored = {'script', 'style', 'noscript', 'template', 'iframe', 'object', 'svg'}
    void = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
            'param', 'source', 'track', 'wbr'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tree = TreeBuilder()
        self.tree.start('root', {})
        self.stack = []
        self.count = 0

    def handle_starttag(self, tag, attrs):
        self.count += 1
        if self.count > 40000 or len(self.stack) >= 128:
            raise ValueError
        attrs = dict(attrs)
        hidden = (self.stack and self.stack[-1][1]) or tag in self.ignored or 'hidden' in attrs
        if not hidden:
            if tag == 'br':
                self.tree.data('\n')
            self.tree.start(tag, attrs)
        self.stack.append((tag, hidden))
        if tag in self.void:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if not any(name == tag for name, _ in reversed(self.stack)):
            return
        while self.stack:
            name, hidden = self.stack.pop()
            if not hidden:
                self.tree.end(name)
            if name == tag:
                break

    def handle_data(self, data):
        if not self.stack or not self.stack[-1][1]:
            self.tree.data(data)

    def document(self, raw):
        if len(raw) > 4 * 1024 * 1024:
            raise ValueError
        self.feed(raw.decode('utf-8-sig'))
        self.close()
        while self.stack:
            self.handle_endtag(self.stack[-1][0])
        self.tree.end('root')
        return self.tree.close()


def _text(node):
    return ''.join(node.itertext()).strip()


def _fits(value, limit):
    return (len(value.encode('utf-16-le')) <= limit * 2 and
            not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', value))


def _metadata(root, result, warn):
    companies = {_text(a) for a in root.iter('a') if a.get('name') in
                 ('项目信息汇总', '文库库检信息', '文库库检峰图') and _text(a)}
    for tag in ('h1', 'title'):
        for node in root.iter(tag):
            match = re.fullmatch(r'(.+?)(?:文库)?库检报告', _text(node))
            if match:
                short = match[1].strip()
                if not companies or all(short in company for company in companies):
                    companies = {short}
    metadata = defaultdict(set)
    for table in root.iter('table'):
        if table.get('id') == 'LibInfo':
            continue
        for tr in table.iter('tr'):
            cells = [_text(c) for c in tr if c.tag in ('td', 'th')]
            for key, value in zip(cells[::2], cells[1::2]):
                key = key.rstrip('：:')
                if key in _META and value:
                    metadata[key].add(value)
    for name, values in metadata.items():
        if len(values) == 1 and _fits(next(iter(values)), 2048):
            result['fields'].append(dict(ref='', name=name, value=next(iter(values)), unit=''))
        else:
            warn('项目信息不唯一或字段过长')
    # The project contract can be shared by several reports. It is not a unique key.
    numbers = metadata['报告编号'] | metadata['报告号'] or metadata['合同编号'] or metadata['项目编号']
    for key, values in [('vendor', companies), ('externalNo', numbers)]:
        if len(values) == 1 and _fits(next(iter(values)), 160):
            result[key] = next(iter(values))
        elif values:
            warn('报告公司或外部编号不明确')
    dates = set()
    for node in root.iter('p'):
        match = re.search(r'报告(?:时间|日期)\s*[:：]\s*(\d{4}-\d\d-\d\d)(?!\d)', _text(node))
        if match:
            try:
                dates.add(date.fromisoformat(match[1]).isoformat())
            except ValueError:
                warn('报告日期无效')
    if len(dates) == 1:
        result['reportDate'] = dates.pop()
    elif dates:
        warn('报告日期不唯一')


def _column(label):
    match = re.fullmatch(r'(.+?)[(（]([^()（）]+)[)）]', label)
    return (match[1].strip(), match[2].strip()) if match else (label, '')


def _table(root, result, warn):
    tables = [t for t in root.iter('table') if t.get('id') == 'LibInfo']
    if len(tables) != 1:
        warn('未找到唯一的库检明细表')
        return {}
    rows = []
    for tr in tables[0].iter('tr'):
        cells = [c for c in tr if c.tag in ('th', 'td')]
        if any(c.get('colspan', '1') != '1' or c.get('rowspan', '1') != '1' for c in cells):
            warn('库检明细有合并单元格，请核对原表')
            return {}
        if cells:
            rows.append([_text(c) for c in cells])
    if len(rows) < 2:
        warn('库检明细为空')
        return {}
    columns = [_column(label) for label in rows[0]]
    names = [i for i, (name, _) in enumerate(columns) if name in ('样本名称', '文库名称', '样品名称')]
    codes = [i for i, (name, _) in enumerate(columns) if name in ('样本编号', '公司编号', '文库编号')]
    if (len(names) != 1 or len(codes) != 1 or len(set(columns)) != len(columns) or
            any(not k or not _fits(k, 160) or not _fits(u, 80) for k, u in columns)):
        warn('名称、公司编号或明细表头不明确')
        return {}
    name_col, code_col = names[0], codes[0]
    records = []
    for row in rows[1:]:
        if not any(row):
            continue
        if len(row) != len(columns):
            warn('明细行与表头列数不同，请核对原表')
            continue
        ref, code = row[name_col], row[code_col]
        if not ref or not _fits(ref, 160) or not all(_fits(v, 2048) for v in row):
            warn('名称缺失或明细格式异常，请核对原表')
            continue
        records.append((ref, code.casefold(), row))
    if not records:
        warn('没有可确认的库检明细')
        return {}
    if len(records) > 500 or len(records) * len(columns) + len(result['fields']) > 2000:
        warn('库检明细超出档案容量，请查看原表')
        return {}
    refs = Counter(ref for ref, _, _ in records)
    ids = Counter(code for _, code, _ in records)
    result['refs'] = list(refs)
    labels = {}
    for ref, code, row in records:
        if not code or ids[code] != 1 or refs[ref] != 1:
            warn('样本名称或公司编号缺失或重复，相关峰图保留在整份报告')
        else:
            labels[code] = ref
        for (name, unit), value in zip(columns, row):
            if value:
                result['fields'].append(dict(ref=ref, name=name, value=value, unit=unit))
    return labels


def _path(value):
    # Decode report links, never resolve them against the filesystem or a URL base.
    path = unquote(value or '').replace('\\', '/').removeprefix('./')
    if re.fullmatch(r'src/Caliper/[^/:?#\x00-\x1f]+\.(?i:jpe?g|pdf)', path):
        return path
    return ''


def _figures(root, assets, labels, result, warn):
    captions = {}
    for listing in root.iter('ul'):
        if 'imglist' not in (listing.get('class') or '').split():
            continue
        # This template prints the company code *before* <li>, not inside it.
        before = listing.text
        for child in listing:
            if child.tag == 'li':
                for image in child.iter('img'):
                    captions[image] = [(before or '').strip(), _text(child)]
            before = child.tail

    links = {}
    owners = defaultdict(set)
    for a in root.iter('a'):
        href = a.get('href') or ''
        if href.lower().endswith('.pdf'):
            path = _path(href)
            if path:
                owners[path].add('')  # Explanatory PDF, not an individual result.
            else:
                warn('说明附件路径不受支持')
        for image in a.iter('img'):
            links[image] = href
    for image in root.iter('img'):
        src = image.get('src') or ''
        path = _path(src)
        if not path or path.lower().endswith('.pdf'):
            if image in captions:
                warn('峰图路径不受支持')
            continue
        marks = [s.casefold() for s in captions.get(image, []) if s]
        alt = (image.get('alt') or '').strip().casefold()
        if alt in labels:
            marks.append(alt)
        # A filename can contradict a caption, but is never a substitute for one.
        tokens = re.split(r'[^a-z0-9.-]+', path.rsplit('.', 1)[0].casefold())
        evidence = set(marks) | set(tokens).intersection(labels)
        href = links.get(image)
        if not marks or len(evidence) != 1 or (href and _path(href) != path):
            owners[path].add('')
        else:
            owners[path].add(labels.get(marks[0], ''))

    size = 0
    for path, refs in owners.items():
        data = assets.get(path)
        name = path.rsplit('/', 1)[1]
        pdf = name.lower().endswith('.pdf')
        if (not data or not _fits(name, 240) or
                not (data.startswith(b'%PDF-') if pdf else
                     data.startswith(b'\xff\xd8\xff') and data.endswith(b'\xff\xd9'))):
            warn('附件缺失或文件格式不符，请核对原件')
            continue
        if len(result['files']) >= 64 or size + len(data) > 8 * 1024 * 1024:
            warn('附件数量或大小超出档案容量，请核对原件')
            continue
        size += len(data)
        ref = next(iter(refs)) if len(refs) == 1 else ''
        if not pdf and not ref:
            warn('峰图标注缺失或冲突，已保留为整份报告附件')
        mime = 'application/pdf' if pdf else 'image/jpeg'
        url = f'data:{mime};base64,' + base64.b64encode(data).decode('ascii')
        result['files'].append(dict(name=name, ref=ref, data=url))
    if set(result['refs']) - {f['ref'] for f in result['files']}:
        warn('部分样本没有可确认的峰图')


def parse_html(raw: bytes, assets: dict[str, bytes]) -> dict:
    """Read one UTF-8 index.html and assets keyed by their original relative paths."""
    result = dict(vendor='', externalNo='', reportDate='', refs=[], fields=[], files=[], warning='')
    warnings = {}
    try:
        root = _Page().document(raw)
        _metadata(root, result, warnings.setdefault)
        labels = _table(root, result, warnings.setdefault)
        _figures(root, assets, labels, result, warnings.setdefault)
    except (ValueError, AssertionError):
        warnings['网页编码或结构异常，请核对原件'] = None
    result['warning'] = '；'.join(warnings)
    return result
