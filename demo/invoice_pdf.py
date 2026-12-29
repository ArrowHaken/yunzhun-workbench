"""Local invoice worker: stdin PDF, stdout positioned words or one PNG page."""
import io
import json
import logging
import math
import sys
from contextlib import closing

try:
    import pypdfium2 as pdfium
except ImportError:
    sys.exit(6)

MAX_BYTES = 8 * 1024 * 1024
MAX_PAGES = 5


def words(page):
    if len(page.chars) > 16000:
        sys.exit(5)
    tokens = []
    for word in page.dedupe_chars().extract_words(x_tolerance=2, y_tolerance=3):
        text = word['text']
        if '(cid:' in text or '\ufffd' in text:
            # Never join digits around a glyph with an unknown mapping.
            return []
        box = [round(word[k], 2) for k in ('x0', 'top', 'x1', 'bottom')]
        if not all(math.isfinite(v) for v in box) or len(text) > 1000:
            sys.exit(5)
        if box[2] > box[0] and box[3] > box[1]:
            tokens.append([text, 1, *box])
        if len(tokens) > 3000:
            sys.exit(5)
    return tokens


def render(doc, index):
    with closing(doc[index]) as page:
        w, h = page.get_size()
        if not (0 < w <= 14400 and 0 < h <= 14400):
            sys.exit(5)
        scale = min(3.5, 2400 / max(w, h))
        if min(w, h) * scale < 48:
            sys.exit(5)
        with closing(page.render(scale=scale)) as bitmap, bitmap.to_pil() as image:
            image.save(sys.stdout.buffer, 'PNG')


def main():
    logging.disable(logging.CRITICAL)
    if sys.platform.startswith('linux'):
        import resource
        limit = 512 * 1024 * 1024
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    raw = sys.stdin.buffer.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES or not raw.startswith(b'%PDF-') or not raw.rstrip().endswith(b'%%EOF'):
        sys.exit(2)
    with pdfium.PdfDocument(raw) as doc:
        # Also reject owner-protected files which open without a password.
        if pdfium.raw.FPDF_GetSecurityHandlerRevision(doc) != -1:
            sys.exit(3)
        if not pdfium.raw.FPDF_DocumentHasValidCrossReferenceTable(doc) or not len(doc):
            sys.exit(2)
        if len(doc) > MAX_PAGES:
            sys.exit(4)
        if len(sys.argv) > 1:
            render(doc, int(sys.argv[1]))
            return

        import pdfplumber
        with pdfplumber.open(io.BytesIO(raw)) as pdf:
            if pdf.doc.encryption:
                sys.exit(3)
            if len(pdf.pages) != len(doc):
                sys.exit(2)
            pages = []
            for page in pdf.pages:
                pages.append(words(page))
                page.close()
        sys.stdout.buffer.write(json.dumps(pages, ensure_ascii=False, separators=(',', ':')).encode())


if __name__ == '__main__':
    try:
        main()
    except pdfium.PdfiumError as exc:
        sys.exit(3 if exc.err_code in (pdfium.raw.FPDF_ERR_PASSWORD, pdfium.raw.FPDF_ERR_SECURITY) else 2)
    except ImportError:
        sys.exit(6)
    except MemoryError:
        sys.exit(5)
    except Exception:
        sys.exit(2)
