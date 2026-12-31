"""Read text PDFs without OCR; all coordinates use a top-left page origin."""
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path
import re
from statistics import median
from threading import Lock
import unicodedata
from uuid import UUID

import pdfplumber
from pdfminer.pdfdocument import PDFPasswordIncorrect
from pdfminer.pdftypes import resolve1
from pdfminer.psparser import literal_name
import pypdfium2 as pdfium
from PIL import Image

from app.imports.schemas import ExtractedDocument, Issue, SourceBlock, SourceRef, TextRun


from app.imports.images.pdf import RENDER_LOCK as _RENDER_LOCK
COMPLEX_MATH_CODE = 'pdf_complex_math_suspected'
COMPLEX_MATH_MESSAGE = 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.'
_CID_RE = re.compile(r'\(cid:\d+\)')
_MATH_OP_CHARS = frozenset('+-=±×÷·⋅*/∞∑∫∬∭∮√∏⋃⋂∂∇≤≥≠≈<>∈∉⊂⊃∪∩→←↔')
_BINARY_MERGE_OPS = frozenset('+-±×÷·⋅*/')
_BOUNDARY_PUNCT = frozenset('=,.:;?!')
_HARD_STOP_PUNCT = frozenset(':;?!')
_EXPANSION_MATH_OPS = frozenset("+-=±×÷·⋅*/<>≤≥≠≈∈∉⊂⊃∪∩→←↔∞√∂∇|^'")
_LEADING_TRIM_OPS = frozenset('=<>≤≥≠≈×÷·⋅*/→←↔∈∉⊂⊃∪∩^')
_TRAILING_TRIM_OPS = frozenset('+-±×÷·⋅*/=<>≤≥≠≈∈∉⊂⊃∪∩→←↔√∂∇^')
_MATH_FUNC_WORDS = frozenset({
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'log', 'ln', 'exp', 'lim', 'max', 'min', 'mod',
    'det', 'dim', 'ker', 'deg', 'gcd', 'lcm', 'arg', 'sgn',
    'dx', 'dy', 'dt', 'du', 'dz', 'dn', 'dr', 'ds', 'dv', 'dw', 'dp', 'dq',
    'dθ', 'dφ', 'dα', 'dβ', 'dω', 'dρ', 'dτ', 'dξ', 'dη', 'dλ', 'dμ',
})
_BIG_OP_CHARS = frozenset('∫∬∭∮∑∏⋃⋂')
_BRACKET_PAIRS = {'(': ')', '[': ']', '{': '}'}
_CLOSE_TO_OPEN = {')': '(', ']': '[', '}': '{'}
_TALL_BRACKET_CHARS = frozenset('{}[]()|')
_TALL_BRACKET_OPEN = frozenset('{[(|')
_TALL_BRACKET_CLOSE_MAP = {'{': '}', '[': ']', '(': ')', '|': '|'}
_BRACKET_PIECE_LEFT = frozenset('\u239b\u239c\u239d\u23a1\u23a2\u23a3\u23a7\u23a8\u23a9\u23aa\u23ae\u23b0')
_BRACKET_PIECE_RIGHT = frozenset('\u239e\u239f\u23a0\u23a4\u23a5\u23a6\u23ab\u23ac\u23ad\u23aa\u23ae\u23b1')
_BRACKET_PIECE_ALL = _BRACKET_PIECE_LEFT | _BRACKET_PIECE_RIGHT
_BRACKET_PIECE_LEFT_ONLY = _BRACKET_PIECE_LEFT - _BRACKET_PIECE_RIGHT
_BRACKET_PIECE_RIGHT_ONLY = _BRACKET_PIECE_RIGHT - _BRACKET_PIECE_LEFT
_BRACKET_PIECE_OPEN_KIND = {
    '\u239b': '(', '\u239c': '(', '\u239d': '(',
    '\u23a1': '[', '\u23a2': '[', '\u23a3': '[',
    '\u23a7': '{', '\u23a8': '{', '\u23a9': '{', '\u23b0': '{',
    '\u23aa': '|', '\u23ae': '|',
}
_BRACKET_PIECE_CLOSE_KIND = {
    '\u239e': ')', '\u239f': ')', '\u23a0': ')',
    '\u23a4': ']', '\u23a5': ']', '\u23a6': ']',
    '\u23ab': '}', '\u23ac': '}', '\u23ad': '}', '\u23b1': '}',
    '\u23aa': '|', '\u23ae': '|',
}
_SAFE_UNICODE_MAP = str.maketrans({
    '\u00a0': ' ',
    '\u2000': ' ',
    '\u2001': ' ',
    '\u2002': ' ',
    '\u2003': ' ',
    '\u2004': ' ',
    '\u2005': ' ',
    '\u2006': ' ',
    '\u2007': ' ',
    '\u2008': ' ',
    '\u2009': ' ',
    '\u200a': ' ',
    '\u202f': ' ',
    '\u205f': ' ',
    '\u3000': ' ',
    '\u00ad': '',
    '\u200b': '',
    '\u200c': '',
    '\u200d': '',
    '\u200e': '',
    '\u200f': '',
    '\u2060': '',
    '\u2061': '',
    '\u2062': '',
    '\u2063': '',
    '\u2064': '',
    '\ufeff': '',
    '\u2212': '-',
    '\uf0b7': '•',
    '\uf0a7': '▪',
    '\uf0d8': '➢',
    '\uf076': '❖',
    '\uf0fc': '✓',
    '\uf0a8': '▫',
    '\uf06e': '■',
    '\uf071': '❑',
})
_DATE_OR_BLANK_RE = re.compile(
    r'(?:\b\d{1,2}\s*[/-]\s*\d{1,2}(?:\s*[/-]\s*\d{2,4})?\b|\b\d{1,2}\s*[/-]\s*\d{4}\b|\b\d{4}\s*[-–]\s*\d{4}\b|_{2,})'
)
_PROTECTED_EDGE_RE = re.compile(
    r'^(?:(?i:(?:câu|bài)(?:\b|\s*\d+(?:\s*\([^()\r\n]{1,40}\))?)|(?:bộ\s+câu\s+hỏi(?:\s+(?:ôn\s+tập|trắc\s+nghiệm))?\s+)?(?:chương|phần)\b|đáp\s+án\b)|[A-D]\s*[.):]|\d+\s*[.)]\s+\S)'
)
_RUNNING_EDGE_EXEMPT_RE = re.compile(
    r'^(?:(?i:(?:câu|bài)(?:\b|\s*\d+(?:\s*\([^()\r\n]{1,40}\))?)|đáp\s+án\b|(?:lời\s+giải|giải\s+thích|hướng\s+dẫn)(?:\s+giải)?\b)|[A-D]\s*[.):]|\d+\s*[.)]\s+\S)'
)
_PROTECTED_LINE_PREFIX_RE = re.compile(
    r'^\s*(?:(?:Câu|Bài)\s*\d+(?:\s*\([^()\r\n]{1,40}\))?(?:\s*[.:)])?|(?:Chương|Phần)\s+\d+(?:\s*[.:)])?|Đáp\s+án(?:\s+đúng)?\s*[:.]?|(?:Lời\s+giải|Giải\s+thích|Hướng\s+dẫn)(?:\s+giải)?\s*[:.]?|\d+\s*[.)])',
    re.I,
)
_PROTECTED_CHOICE_LABEL_RE = re.compile(
    r'(?<!\S)(?:\(([A-D])\)|([A-D])[.)])(?=\s|$)'
)
_ADJACENT_MATH_TOKEN_CHARS = _MATH_OP_CHARS | frozenset('0123456789()[]{}.,/^_')
_PAGE_NUM_PATTERNS = (
    re.compile(r'(?i)\btrang\s+\d+(?:\s*/\s*\d+)?\b'),
    re.compile(r'(?i)\bpage\s+\d+(?:\s*(?:/|of)\s*\d+)?\b'),
    re.compile(r'\b\d+\s*/\s*\d+\b'),
    re.compile(r'[-–—]\s*\d+\s*[-–—]'),
)
_EDGE_SEP_CHARS = ' -–—|/:'


def _color(value) -> str | None:
    if value is None:
        return None
    if isinstance(value, (float, int)):
        components = [value]
    elif isinstance(value, (list, tuple)):
        components = list(value)
    else:
        return None
    if any(not isinstance(v, (int, float)) for v in components):
        return None
    if len(components) == 1:
        rgb = components * 3
    elif len(components) == 3:
        rgb = components
    elif len(components) == 4:
        c, m, y, k = components
        rgb = [1 - min(1, v + k) for v in (c, m, y)]
    else:
        return None
    return '#' + ''.join(f'{round(max(0, min(1, v)) * 255):02X}' for v in rgb)


def _inside(char, bbox):
    x, y = (char['x0'] + char['x1']) / 2, (char['top'] + char['bottom']) / 2
    return bbox[0] <= x < bbox[2] and bbox[1] <= y < bbox[3]


def _bbox(objects):
    return (min(o['x0'] for o in objects), min(o['top'] for o in objects),
            max(o['x1'] for o in objects), max(o['bottom'] for o in objects))


def _highlights(page):
    highlights = []
    for shape in [*page.rects, *page.curves]:
        color = _color(shape.get('non_stroking_color'))
        if shape.get('fill') and color not in (None, '#FFFFFF') and shape['height'] > 2:
            highlights.append((_bbox([shape]), color))
    for annotation in page.annots or []:
        data = annotation.get('data', {})
        subtype = resolve1(data.get('Subtype'))
        if subtype is None or literal_name(subtype) != 'Highlight':
            continue
        color = _color(resolve1(data.get('C'))) or '#FFFF00'
        points = resolve1(data.get('QuadPoints'))
        if points:
            # QuadPoints identify individual highlighted lines, unlike a union Rect.
            for i in range(0, len(points) - 7, 8):
                quad = points[i:i + 8]
                xs, ys = quad[::2], quad[1::2]
                highlights.append(((min(xs), page.height - max(ys), max(xs), page.height - min(ys)), color))
        else:
            highlights.append((_bbox([annotation]), color))
    return highlights


def _has_large_raster_background(page) -> bool:
    images = page.images or ()
    if not images:
        return False
    bx0, by0, bx1, by1 = (float(v) for v in page.bbox)
    page_area = max(0.0, bx1 - bx0) * max(0.0, by1 - by0)
    if page_area <= 0:
        return False
    for im in images:
        ix0 = max(bx0, float(im.get('x0', 0.0)))
        iy0 = max(by0, float(im.get('top', 0.0)))
        ix1 = min(bx1, float(im.get('x1', 0.0)))
        iy1 = min(by1, float(im.get('bottom', 0.0)))
        if ix1 > ix0 and iy1 > iy0 and ((ix1 - ix0) * (iy1 - iy0)) >= 0.5 * page_area:
            return True
    return False


def _raster_background_highlights(path: Path | None, page, chars, pdfium_doc=None) -> list[tuple[tuple[float, float, float, float], str]]:
    """Fallback highlight detector for PDFs where highlights are baked into a full-page raster background."""
    if not chars or (pdfium_doc is None and path is None) or not _has_large_raster_background(page):
        return []
    page_idx = page.page_number - 1
    if page_idx < 0:
        return []
    rgb_img = None
    try:
        with _RENDER_LOCK:
            owned_doc = pdfium.PdfDocument(path) if pdfium_doc is None else None
            doc = owned_doc if owned_doc is not None else pdfium_doc
            try:
                if page_idx >= len(doc):
                    return []
                with closing(doc[page_idx]) as pdf_page:
                    with closing(pdf_page.render(scale=1.0)) as bitmap:
                        pil_img = bitmap.to_pil()
                        try:
                            rgb_img = pil_img.convert('RGB')
                        finally:
                            pil_img.close()
            finally:
                if owned_doc is not None:
                    owned_doc.close()
        w, h = rgb_img.size
        bx0, by0, bx1, by1 = (float(v) for v in page.bbox)
        pw, ph = bx1 - bx0, by1 - by0
        if pw <= 0 or ph <= 0 or w <= 0 or h <= 0:
            return []
        sx, sy = w / pw, h / ph
        raw = rgb_img.tobytes()
        stride = w * 3
    except Exception:
        return []
    finally:
        if rgb_img is not None:
            rgb_img.close()

    hits: list[tuple[float, float, float, float, float, str]] = []
    for char in chars:
        if not _normalize_char_text(char.get('text', '')).strip():
            continue
        cx0 = float(char['x0'])
        cy0 = float(char['top'])
        cx1 = float(char['x1'])
        cy1 = float(char['bottom'])
        if cx1 <= cx0 or cy1 <= cy0:
            continue
        px0 = max(0, min(w - 1, int((cx0 - bx0) * sx)))
        px1 = max(px0 + 1, min(w, int((cx1 - bx0) * sx + 0.5)))
        py0 = max(0, min(h - 1, int((cy0 - by0) * sy)))
        py1 = max(py0 + 1, min(h, int((cy1 - by0) * sy + 0.5)))
        non_dark = 0
        white_count = 0
        rs: list[int] = []
        gs: list[int] = []
        bs: list[int] = []
        for y in range(py0, py1):
            row_base = y * stride
            for x in range(px0, px1):
                idx = row_base + x * 3
                r = raw[idx]
                g = raw[idx + 1]
                b = raw[idx + 2]
                mx = r if r >= g and r >= b else (g if g >= b else b)
                if mx < 160:
                    continue
                if (299 * r + 587 * g + 114 * b) < 140000:
                    continue
                non_dark += 1
                mn = r if r <= g and r <= b else (g if g <= b else b)
                if mn >= 225 and (mx - mn) < 30:
                    white_count += 1
                elif mx >= 180 and (mx - mn) >= 45:
                    rs.append(r)
                    gs.append(g)
                    bs.append(b)
        if non_dark > 0 and len(rs) * 4 >= non_dark and len(rs) > white_count:
            rs.sort()
            gs.sort()
            bs.sort()
            mid = len(rs) // 2
            qr = min(255, ((rs[mid] + 25) // 51) * 51)
            qg = min(255, ((gs[mid] + 25) // 51) * 51)
            qb = min(255, ((bs[mid] + 25) // 51) * 51)
            color = f'#{qr:02X}{qg:02X}{qb:02X}'
            hits.append((cx0, cy0, cx1, cy1, float(char.get('size') or 12.0), color))

    if not hits:
        return []
    hits.sort(key=lambda item: (round(item[1] / 4.0), item[0]))
    merged: list[tuple[tuple[float, float, float, float], str]] = []
    mx0, my0, mx1, my1, msz, mcol = hits[0]
    for cx0, cy0, cx1, cy1, csz, ccol in hits[1:]:
        same_line = abs(cy0 - my0) <= max(4.0, 0.4 * max(msz, csz))
        close_x = cx0 <= mx1 + max(12.0, 1.5 * max(msz, csz)) and cx0 >= mx0 - 2.0
        if ccol == mcol and same_line and close_x:
            mx0 = min(mx0, cx0)
            my0 = min(my0, cy0)
            mx1 = max(mx1, cx1)
            my1 = max(my1, cy1)
            msz = max(msz, csz)
        else:
            merged.append(((mx0, my0, mx1, my1), mcol))
            mx0, my0, mx1, my1, msz, mcol = cx0, cy0, cx1, cy1, csz, ccol
    merged.append(((mx0, my0, mx1, my1), mcol))
    return merged


def _normalize_char_text(text: str) -> str:
    return text.translate(_SAFE_UNICODE_MAP)


def _is_encoding_error(text: str) -> bool:
    if not text:
        return False
    normalized = _normalize_char_text(text)
    if '\uFFFD' in normalized or _CID_RE.search(normalized):
        return True
    return any(0xE000 <= ord(ch) <= 0xF8FF for ch in normalized)


def _char_baseline(char) -> float:
    return float(char['bottom']) - 0.21 * float(char['size'])


def _is_script_candidate(char) -> bool:
    if float(char.get('size', 0)) <= 0:
        return False
    text = _normalize_char_text(char.get('text', '')).strip()
    if not text:
        return False
    if all(unicodedata.category(ch) in ('Mn', 'Mc', 'Me') for ch in text):
        return False
    return any(ch.isalnum() or ch in _MATH_OP_CHARS for ch in text)


def _touch_xy(a, b, mx: float, my: float) -> bool:
    return a[0] <= b[2] + mx and b[0] <= a[2] + mx and a[1] <= b[3] + my and b[1] <= a[3] + my


def _union_bbox(*boxes):
    return (
        min(b[0] for b in boxes),
        min(b[1] for b in boxes),
        max(b[2] for b in boxes),
        max(b[3] for b in boxes),
    )


def _runs(chars, underlines, highlights, char_order_key=None):
    runs = []
    previous = None
    ordered = sorted(chars, key=char_order_key) if char_order_key else sorted(chars, key=lambda c: c['x0'])
    for char in ordered:
        text = _normalize_char_text(char['text'])
        if not text:
            previous = char
            continue
        underline = any(
            edge['top'] >= _char_baseline(char) - 1.0
            and edge['bottom'] <= char['bottom'] + max(3, char['size'] * .25)
            and edge['x0'] <= (char['x0'] + char['x1']) / 2 <= edge['x1']
            for edge in underlines
        )
        highlight = next((color for bbox, color in highlights if _inside(char, bbox)), None)
        font_lower = char['fontname'].lower()
        run = TextRun(
            text=text,
            bold=any(s in font_lower for s in ('bold', 'black', 'heavy', 'demi')),
            italic=any(s in font_lower for s in ('italic', 'oblique', 'slant')),
            underline=underline,
            color=_color(char.get('non_stroking_color')),
            highlight=highlight,
        )
        if previous is not None:
            gap = float(char['x0']) - float(previous['x1'])
            wrapped_band = float(char['x0']) < float(previous['x0']) - 1.0
            if gap > max(1.5, float(char['size']) * .2) or wrapped_band:
                if runs and not runs[-1].text.endswith(' '):
                    runs[-1].text += ' '
        if runs and runs[-1].model_dump(exclude={'text'}) == run.model_dump(exclude={'text'}):
            runs[-1].text += run.text
        else:
            runs.append(run)
        previous = char
    return runs


def _is_neutral_dark(color: str | None) -> bool:
    if not color or len(color) != 7 or not color.startswith('#'):
        return True
    try:
        r, g, b = int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)
    except ValueError:
        return True
    return max(r, g, b) <= 64 and (max(r, g, b) - min(r, g, b)) <= 24


def _visible_vertical_edges(page) -> list[tuple[float, float, float, float]]:
    edges: list[tuple[float, float, float, float]] = []
    for line in page.lines:
        if (line.get('stroke', True)
                and _color(line.get('stroking_color')) not in (None, '#FFFFFF')
                and float(line['x1']) - float(line['x0']) <= 3.0
                and float(line['bottom']) - float(line['top']) >= 8.0):
            edges.append((float(line['x0']), float(line['top']), float(line['x1']), float(line['bottom'])))
    for rect in page.rects:
        visible = (
            (rect.get('fill') and _color(rect.get('non_stroking_color')) not in (None, '#FFFFFF'))
            or (rect.get('stroke') and _color(rect.get('stroking_color')) not in (None, '#FFFFFF'))
        )
        if (visible
                and float(rect['x1']) - float(rect['x0']) <= 3.0
                and float(rect['bottom']) - float(rect['top']) >= 8.0):
            edges.append((float(rect['x0']), float(rect['top']), float(rect['x1']), float(rect['bottom'])))
    return edges


def _visible_table_edge(obj, vertical_edges: list[tuple[float, float, float, float]] | None = None) -> bool:
    if obj.get('object_type') == 'rect' and not obj.get('stroke'):
        if not obj.get('fill') or _color(obj.get('non_stroking_color')) in (None, '#FFFFFF'):
            return False
        if obj.get('height', 0) <= 2:
            if not vertical_edges:
                return False
            h_box = (float(obj['x0']), float(obj['top']), float(obj['x1']), float(obj['bottom']))
            return any(_touch_xy(h_box, v_box, 3.0, 3.0) for v_box in vertical_edges)
    return True


def _find_page_tables(page):
    vertical_edges = _visible_vertical_edges(page)
    return page.filter(lambda obj: _visible_table_edge(obj, vertical_edges)).find_tables()


def _page_blocks(page, document_id, order, *, pdf_path: Path | None = None, get_pdfium_doc: Callable[[], object] | None = None):
    chars = page.dedupe_chars().chars
    tables = _find_page_tables(page)
    math_layout = _detect_page_math_layout(page, chars, tables)
    math_shape_ids = math_layout.math_shape_ids
    char_host_top = math_layout.char_host_top
    char_order_map = math_layout.char_order_map

    def char_sort_key(c):
        return char_order_map.get(id(c), (float(c['x0']), 0, float(c['x0'])))

    def eff_top(c):
        return char_host_top.get(id(c), float(c['top']))

    underlines = [line for line in page.lines if id(line) not in math_shape_ids
                  and abs(line['bottom'] - line['top']) <= 2
                  and line['x1'] - line['x0'] > 2 and line.get('stroke')
                  and _color(line.get('stroking_color')) not in (None, '#FFFFFF')]
    underlines.extend(rect for rect in page.rects if id(rect) not in math_shape_ids
                      and rect['height'] <= 2 and rect['width'] > 2
                      and ((rect.get('fill') and _color(rect.get('non_stroking_color')) not in (None, '#FFFFFF'))
                           or (rect.get('stroke') and _color(rect.get('stroking_color')) not in (None, '#FFFFFF'))))
    highlights = _highlights(page)
    if not highlights and chars and (pdf_path is not None or get_pdfium_doc is not None) and _has_large_raster_background(page):
        pdfium_doc = get_pdfium_doc() if get_pdfium_doc is not None else None
        highlights = _raster_background_highlights(pdf_path, page, chars, pdfium_doc=pdfium_doc)
    items = []
    for table in tables:
        image_table = any(_inside({'x0': i['x0'], 'x1': i['x1'], 'top': i['top'], 'bottom': i['bottom']}, table.bbox) for i in page.images)
        from app.imports.images.pdf import _table_border
        image_table = image_table or any(_inside(obj, table.bbox) and not _table_border(obj, _bbox([obj]), table.bbox, table.cells)
                                        for obj in [*page.curves, *page.rects])
        for row, values in zip(table.rows, table.extract(), strict=True):
            if not any(value and value.strip() for value in values):
                continue
            runs = []
            row_char_ids: set[int] = set()
            for cell in row.cells:
                if cell is None:
                    continue
                cell_chars = [c for c in chars if _inside(c, cell)]
                lines = _group_chars_into_lines(cell_chars, char_host_top)
                for line in lines:
                    if image_table:
                        items.append((_bbox(line), 'paragraph', _runs(line, underlines, highlights, char_sort_key), None, {id(c) for c in line}))
                        continue
                    row_char_ids.update(id(c) for c in line)
                    if runs:
                        runs.append(TextRun(text='\n'))
                    runs.extend(_runs(line, underlines, highlights, char_sort_key))
            if not image_table:
                items.append((row.bbox, 'table_row', runs, [v or '' for v in values], row_char_ids))
    non_table_chars = [char for char in chars if not any(_inside(char, table.bbox) for table in tables)]
    lines = _group_chars_into_lines(non_table_chars, char_host_top)
    # Two independently numbered columns separated by a clear gutter are read column-first.
    mid = float(page.width) / 2
    gutter_clear = not any(c['x0'] < mid < c['x1'] for c in chars)
    left_numbered = right_numbered = False
    if gutter_clear:
        for line in lines:
            left = ''.join(c['text'] for c in sorted(line, key=char_sort_key) if c['x1'] <= mid)
            right = ''.join(c['text'] for c in sorted(line, key=char_sort_key) if c['x0'] >= mid)
            left_numbered = left_numbered or bool(re.match(r'^\s*(?:Câu\s*)?\d+[.)]', left, re.I))
            right_numbered = right_numbered or bool(re.match(r'^\s*(?:Câu\s*)?\d+[.)]', right, re.I))
    columns = gutter_clear and left_numbered and right_numbered
    column_bands = []
    if not columns:
        sizes = sorted(float(c.get('size') or 0) for c in non_table_chars if float(c.get('size') or 0) > 0)
        body_sz = sizes[len(sizes) // 2] if sizes else 12.0
        min_gutter = max(18.0, 1.5 * body_sz)
        col_marker = re.compile(r'^\s*(?P<prefix>Câu\s*)?(?P<num>\d+)(?P<punct>[.)])(?:\s+|$)', re.I)

        def _is_col_marker(text: str, *, after_open_paren: bool = False):
            m = col_marker.match(text)
            if not m:
                return None
            if not m['prefix'] and m['punct'] == ')':
                num_val = int(m['num'])
                if after_open_paren or (1800 <= num_val <= 2100):
                    return None
            return m

        begin = None
        for line in lines:
            sorted_line = sorted(line, key=char_sort_key)
            left_chars = [c for c in sorted_line if c['x1'] <= mid]
            right_chars = [c for c in sorted_line if c['x0'] >= mid]
            left = ''.join(c['text'] for c in left_chars)
            right = ''.join(c['text'] for c in right_chars)
            crosses = any(c['x0'] < mid < c['x1'] for c in line)
            left_vis = [c for c in left_chars if c.get('text', '').strip()]
            right_vis = [c for c in right_chars if c.get('text', '').strip()]
            gutter = (
                min(float(c['x0']) for c in right_vis) - max(float(c['x1']) for c in left_vis)
                if left_vis and right_vis else 0.0
            )
            left_m = _is_col_marker(left)
            right_m = _is_col_marker(right, after_open_paren=left.count('(') > left.count(')'))
            paired = (
                not crosses
                and gutter >= min_gutter
                and left_m is not None
                and right_m is not None
                and not (
                    not left_m['prefix'] and not right_m['prefix']
                    and left_m['punct'] == ')' and right_m['punct'] == ')'
                    and int(left_m['num']) > int(right_m['num'])
                )
            )
            if paired and begin is None:
                begin = min(eff_top(c) for c in line)
            elif begin is not None and crosses and _is_col_marker(left):
                column_bands.append((begin, min(eff_top(c) for c in line)))
                begin = None
        if begin is not None:
            column_bands.append((begin, float(page.height)))
    if columns or column_bands:
        lines = [part for line in lines for part in (
            ([c for c in line if c['x1'] <= mid], [c for c in line if c['x0'] >= mid])
            if columns or any(a <= min(eff_top(c) for c in line) < b for a, b in column_bands) else (line,)) if part]
    for line in lines:
        runs = _runs(line, underlines, highlights, char_sort_key)
        if not ''.join(r.text for r in runs).strip():
            continue
        heading = all(r.bold and not _is_neutral_dark(r.color) and r.color != '#FFFFFF' for r in runs if r.text.strip())
        items.append((_bbox(line), 'heading' if heading else 'paragraph', runs, None, {id(c) for c in line}))
    blocks = []
    block_char_ids: dict[str, set[int]] = {}
    def reading_order(item):
        bbox = item[0]
        if columns:
            return (int(bbox[0] >= mid), bbox[1], bbox[0])
        for start, end in column_bands:
            if start <= bbox[1] < end:
                return (start, int(bbox[0] >= mid), bbox[1])
        return (bbox[1], -1, bbox[0])
    for i, (bbox, kind, runs, cells, cids) in enumerate(sorted(items, key=reading_order)):
        block_id = f'p{page.page_number}-b{i}'
        block_char_ids[block_id] = cids
        blocks.append(SourceBlock(id=block_id, order=order + i, kind=kind, runs=runs, cells=cells,
                                  source=SourceRef(document_id=document_id, block_ids=[block_id], page=page.page_number, bbox=bbox)))
    warnings = _math_clusters_to_issues(math_layout, page, blocks, block_char_ids, document_id)
    return blocks, warnings


def _boxes_overlap_strict(a, b) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def _group_chars_into_lines(chars, char_host_top: dict[int, float] | None = None) -> list[list[dict]]:
    host_map = char_host_top or {}
    lines: list[list[dict]] = []
    line_tops: list[float] = []
    for char in sorted(chars, key=lambda c: (host_map.get(id(c), float(c['top'])), float(c['x0']))):
        t = host_map.get(id(char), float(char['top']))
        if not lines or abs(t - line_tops[-1]) > 3.0:
            lines.append([char])
            line_tops.append(t)
        else:
            lines[-1].append(char)
    return lines


def _line_text_with_char_spans(line_chars, char_order_key=None) -> tuple[str, list[tuple[dict, int, int]]]:
    ordered = sorted(line_chars, key=char_order_key) if char_order_key else sorted(line_chars, key=lambda c: float(c['x0']))
    parts: list[str] = []
    spans: list[tuple[dict, int, int]] = []
    pos = 0
    prev = None
    for ch in ordered:
        txt = _normalize_char_text(ch.get('text', ''))
        if not txt:
            prev = ch
            continue
        if prev is not None:
            gap = float(ch['x0']) - float(prev['x1'])
            wrapped_band = float(ch['x0']) < float(prev['x0']) - 1.0
            if gap > max(1.5, float(ch.get('size', 0)) * 0.2) or wrapped_band:
                parts.append(' ')
                pos += 1
        start = pos
        parts.append(txt)
        pos += len(txt)
        spans.append((ch, start, pos))
        prev = ch
    return ''.join(parts), spans


def _protected_labels(chars) -> tuple[list[tuple[float, float, float, float]], set[int]]:
    boxes: list[tuple[float, float, float, float]] = []
    protected_ids: set[int] = set()
    for line in _group_chars_into_lines(chars):
        ordered = sorted(line, key=lambda c: float(c['x0']))
        # Split wide horizontal gaps (e.g. two-column lines) so prefixes in the right column are protected too.
        segments: list[list[dict]] = [[ordered[0]]] if ordered else []
        for ch in ordered[1:]:
            prev = segments[-1][-1]
            gap_limit = max(24.0, 2.5 * max(float(ch.get('size', 0)), float(prev.get('size', 0))))
            if float(ch['x0']) - float(prev['x1']) > gap_limit:
                segments.append([ch])
            else:
                segments[-1].append(ch)
        for seg in segments:
            text, spans = _line_text_with_char_spans(seg)
            if not text.strip():
                continue
            matches = []
            prefix = _PROTECTED_LINE_PREFIX_RE.match(text)
            if prefix:
                matches.append((prefix.start(), prefix.end()))
            for cm in _PROTECTED_CHOICE_LABEL_RE.finditer(text):
                matches.append((cm.start(), cm.end()))
            for start, end in matches:
                hit_chars = [ch for ch, s, e in spans if e > start and s < end]
                if not hit_chars:
                    continue
                boxes.append(_bbox(hit_chars))
                for ch in hit_chars:
                    protected_ids.add(id(ch))
    return boxes, protected_ids


def protected_label_boxes(page, chars=None) -> list[tuple[float, float, float, float]]:
    """Return exact bboxes of protected question/choice/section labels on a PDF page."""
    page_chars = chars if chars is not None else page.dedupe_chars().chars
    boxes, _ = _protected_labels(page_chars)
    return boxes


def _is_math_adjacent_char(char) -> bool:
    txt = _normalize_char_text(char.get('text', '')).strip()
    if not txt:
        return False
    if _is_encoding_error(txt):
        return True
    if len(txt) == 1 and (txt in _ADJACENT_MATH_TOKEN_CHARS or (txt.isascii() and txt.isalpha())):
        return True
    return False


def _trim_padded_box(core, padded, protected_boxes):
    x0, y0, x1, y1 = core
    px0, py0, px1, py1 = padded
    for lx0, ly0, lx1, ly1 in protected_boxes:
        if not _boxes_overlap_strict((px0, py0, px1, py1), (lx0, ly0, lx1, ly1)):
            continue
        if lx1 <= x0 + 0.5:
            px0 = max(px0, lx1 + 0.5)
        elif lx0 >= x1 - 0.5:
            px1 = min(px1, lx0 - 0.5)
        elif ly1 <= y0 + 0.5:
            py0 = max(py0, ly1 + 0.5)
        elif ly0 >= y1 - 0.5:
            py1 = min(py1, ly0 - 0.5)
    return (px0, py0, px1, py1)


@dataclass
class _MathCluster:
    kind: str
    chars: list[dict]
    char_ids: set[int]
    vector_boxes: list[tuple[float, float, float, float]]
    bbox: tuple[float, float, float, float]
    host_top: float
    padded_bbox: tuple[float, float, float, float] | None = None
    host_mid_y: float | None = None


@dataclass
class _PageMathLayout:
    clusters: list[_MathCluster] = field(default_factory=list)
    char_host_top: dict[int, float] = field(default_factory=dict)
    char_order_map: dict[int, tuple[float, int, float]] = field(default_factory=dict)
    math_shape_ids: set[int] = field(default_factory=set)
    protected_boxes: list[tuple[float, float, float, float]] = field(default_factory=list)


_KIND_PRIORITY = {
    'tall_bracket': 0,
    'fraction': 1,
    'big_op': 2,
    'stacked': 3,
    'radical': 4,
    'script': 5,
    'encoding': 6,
}


def _is_math_letter(ch: str) -> bool:
    if not ch.isalpha():
        return False
    code = ord(ch)
    return (
        ch.isascii()
        or code in (0x2145, 0x2146)
        or (0x0370 <= code <= 0x03FF)
        or (0x1F00 <= code <= 0x1FFF)
        or (0x1D400 <= code <= 0x1D7FF)
    )


def _normalize_math_word(word: str) -> str:
    return unicodedata.normalize('NFKC', word).replace('\u2146', 'd').replace('\u2145', 'D').lower()


def _is_math_word(word: str) -> bool:
    if not word or _has_prose_letter(word):
        return False
    norm = _normalize_math_word(word)
    if norm in _MATH_FUNC_WORDS:
        return True
    # Differential of a Greek letter (e.g. dθ, dφ, dα).
    if len(norm) == 2 and norm[0] == 'd' and 0x0370 <= ord(norm[1]) <= 0x03FF:
        return True
    return False


def _has_prose_letter(txt: str) -> bool:
    return any(ch.isalpha() and not _is_math_letter(ch) for ch in txt)


def _is_word_letter(txt: str) -> bool:
    if not txt:
        return False
    return all(ch.isalpha() or unicodedata.category(ch) in ('Mn', 'Mc', 'Me') for ch in txt)


def _has_word_space_between(prev: dict, nxt: dict, space_chars: list[dict] | None = None) -> bool:
    gap = float(nxt['x0']) - float(prev['x1'])
    sz = max(float(prev['size']), float(nxt['size']))
    if gap > max(1.2, 0.16 * sz):
        return True
    if gap <= 0.2 or not space_chars:
        return False
    p_top, p_bot = float(prev['top']), float(prev['bottom'])
    px1, nx0 = float(prev['x1']), float(nxt['x0'])
    for sp in space_chars:
        sx0, sx1 = float(sp['x0']), float(sp['x1'])
        smid = (sx0 + sx1) / 2.0
        if px1 - 0.5 <= smid <= nx0 + 0.5 and float(sp['top']) < p_bot and float(sp['bottom']) > p_top:
            return True
    return False


def _find_word_char_ids(line_groups: list[list[dict]], space_chars: list[dict] | None = None) -> tuple[set[int], set[int]]:
    word_start_ids: set[int] = set()
    word_char_ids: set[int] = set()
    for line in line_groups:
        ordered = sorted(line, key=lambda c: float(c['x0']))
        run: list[dict] = []

        def flush_run() -> None:
            if run:
                word = ''.join(_normalize_char_text(c.get('text', '')).strip() for c in run)
                if len(run) >= 2:
                    if not _is_math_word(word):
                        word_start_ids.add(id(run[0]))
                        for ch in run:
                            word_char_ids.add(id(ch))
                elif _has_prose_letter(word):
                    word_start_ids.add(id(run[0]))
                    word_char_ids.add(id(run[0]))
            run.clear()

        for ch in ordered:
            txt = _normalize_char_text(ch.get('text', '')).strip()
            if not _is_word_letter(txt):
                flush_run()
                continue
            if not run:
                run.append(ch)
                continue
            prev = run[-1]
            if (abs(float(prev['size']) - float(ch['size'])) <= 0.5
                    and abs(_char_baseline(prev) - _char_baseline(ch)) <= 1.0
                    and not _has_word_space_between(prev, ch, space_chars)):
                run.append(ch)
            else:
                flush_run()
                run.append(ch)
        flush_run()
    return word_start_ids, word_char_ids


def _is_boundary_punct(char) -> bool:
    txt = _normalize_char_text(char.get('text', '')).strip()
    return len(txt) == 1 and txt in _BOUNDARY_PUNCT


def _collect_band_with_scripts(candidates: list[dict], *, pick_lowest: bool, x_lo: float, x_hi: float) -> list[dict]:
    """Select the single baseline band closest to a fraction bar, plus its inline scripts."""
    if not candidates:
        return []
    anchor = max(candidates, key=lambda c: _char_baseline(c)) if pick_lowest else min(candidates, key=lambda c: _char_baseline(c))
    anchor_base = _char_baseline(anchor)
    anchor_sz = float(anchor['size'])
    primary = [
        c for c in candidates
        if abs(_char_baseline(c) - anchor_base) <= max(3.5, 0.35 * max(anchor_sz, float(c['size'])))
    ]
    if not primary:
        return [anchor]
    p_top = min(float(c['top']) for c in primary)
    p_bottom = max(float(c['bottom']) for c in primary)
    p_sz = max(float(c['size']) for c in primary)
    selected = list(primary)
    selected_ids = {id(c) for c in selected}
    for c in candidates:
        if id(c) in selected_ids:
            continue
        cx = (float(c['x0']) + float(c['x1'])) / 2
        if not (x_lo <= cx <= x_hi):
            continue
        # Include superscripts/subscripts closely attached to the primary band.
        if (float(c['size']) <= p_sz * 0.92
                and float(c['top']) >= p_top - 0.65 * p_sz
                and float(c['bottom']) <= p_bottom + 0.65 * p_sz):
            selected.append(c)
            selected_ids.add(id(c))
    return selected


def _detect_page_math_layout(page, chars, tables) -> _PageMathLayout:
    from app.imports.images.pdf import _table_border

    layout = _PageMathLayout()
    page_w, page_h = float(page.width), float(page.height)
    protected_boxes, protected_ids = _protected_labels(chars)
    layout.protected_boxes = protected_boxes
    visible_chars = [
        c for c in chars
        if _normalize_char_text(c.get('text', '')).strip() and float(c.get('size', 0)) > 0
    ]
    if not visible_chars:
        return layout
    body_sz = median(float(c['size']) for c in visible_chars)
    space_chars = [
        c for c in chars
        if _normalize_char_text(c.get('text', '')) == ' '
        and float(c.get('x1', 0)) > float(c.get('x0', 0))
        and float(c.get('size', 0)) > 0
    ]
    math_visible_chars = [c for c in visible_chars if id(c) not in protected_ids]

    raw_line_groups = _group_chars_into_lines(visible_chars)
    raw_line_entries = [(_bbox(line), _line_text_with_char_spans(line)[0].strip()) for line in raw_line_groups]
    word_start_ids, word_char_ids = _find_word_char_ids(raw_line_groups, space_chars)

    def _table_owner(box: tuple[float, float, float, float]) -> int | None:
        probe = {'x0': box[0], 'x1': box[2], 'top': box[1], 'bottom': box[3]}
        for tidx, tbl in enumerate(tables):
            if _inside(probe, tbl.bbox):
                return tidx
        return None

    def _pick_host_metrics(candidates: list[dict], fallback_top: float, fallback_mid: float) -> tuple[float, float]:
        if not candidates:
            return fallback_top, fallback_mid
        body_like = [c for c in candidates if abs(float(c['size']) - body_sz) <= max(2.5, 0.25 * body_sz)]
        if body_like:
            chosen = body_like
        else:
            max_sz = max(float(c['size']) for c in candidates)
            chosen = [c for c in candidates if float(c['size']) >= max_sz - 1.5]
        return (
            median(float(c['top']) for c in chosen),
            median((float(c['top']) + float(c['bottom'])) / 2.0 for c in chosen),
        )

    fragments: list[_MathCluster] = []
    claimed_container_ids: set[int] = set()

    def _add_fragment(
        kind: str,
        f_chars: list[dict],
        vector_boxes: list[tuple[float, float, float, float]],
        host_top: float,
        *,
        host_mid_y: float | None = None,
        claim_container: bool = False,
    ) -> None:
        uniq: list[dict] = []
        seen: set[int] = set()
        for ch in f_chars:
            if id(ch) not in seen:
                seen.add(id(ch))
                uniq.append(ch)
        if not uniq and not vector_boxes:
            return
        boxes = list(vector_boxes)
        if uniq:
            boxes.append(_bbox(uniq))
        bbox = _union_bbox(*boxes)
        fragments.append(_MathCluster(
            kind=kind,
            chars=uniq,
            char_ids=seen,
            vector_boxes=list(vector_boxes),
            bbox=bbox,
            host_top=host_top,
            host_mid_y=host_mid_y,
        ))
        if claim_container:
            claimed_container_ids.update(seen)

    # Pass 1: Vector strokes embedded in text (fraction bars, radical overbars, radical hooks).
    all_shapes = [*page.lines, *page.rects, *page.curves]
    vec_groups: list[list] = []
    if len(all_shapes) <= 3000:
        max_vec_w = min(240.0, page_w * 0.45)
        for obj in all_shapes:
            kind = obj.get('object_type')
            stroked = bool(obj.get('stroke')) and _color(obj.get('stroking_color')) not in (None, '#FFFFFF')
            fill_color = _color(obj.get('non_stroking_color'))
            filled = bool(obj.get('fill')) and fill_color not in (None, '#FFFFFF')
            if not stroked:
                if not filled:
                    continue
                if kind == 'rect':
                    rh, rw = float(obj.get('height', 0)), float(obj.get('width', 0))
                    is_thin_horiz = rh <= 3.0
                    is_thin_vert = rw <= 3.0 and rh >= max(16.0, 1.5 * body_sz) and _is_neutral_dark(fill_color)
                    if not (is_thin_horiz or is_thin_vert):
                        continue
                elif kind == 'curve' and not _is_neutral_dark(fill_color):
                    continue
                elif kind == 'line':
                    continue
            bbox = (max(0.0, float(obj['x0'])), max(0.0, float(obj['top'])),
                    min(page_w, float(obj['x1'])), min(page_h, float(obj['bottom'])))
            bw, bh = bbox[2] - bbox[0], bbox[3] - bbox[1]
            if bw <= 2.0 and bh <= 2.0:
                continue
            if any(_table_border(obj, bbox, table.bbox, table.cells) for table in tables):
                continue
            merged_box, members = bbox, [obj]
            hits = [g for g in vec_groups if _touch_xy(g[0], merged_box, 4.0, 4.0)]
            for g in hits:
                vec_groups.remove(g)
                merged_box = _union_bbox(g[0], merged_box)
                members.extend(g[1])
            vec_groups.append([merged_box, members])

        for g_box, members in vec_groups:
            gw, gh = g_box[2] - g_box[0], g_box[3] - g_box[1]
            if gw > max_vec_w or gh > 45.0:
                continue
            if gh <= 3.0 and gw >= 4.0:
                # Never treat an underline directly below a protected label as a fraction bar.
                underlines_label = any(
                    lb[0] - 2.0 <= g_box[2] and g_box[0] <= lb[2] + 2.0
                    and -2.0 <= g_box[1] - lb[3] <= 4.0
                    for lb in protected_boxes
                )
                bar_mid_y = (g_box[1] + g_box[3]) / 2.0
                above_raw = [
                    c for c in math_visible_chars
                    if g_box[0] - 2.0 <= (float(c['x0']) + float(c['x1'])) / 2 <= g_box[2] + 2.0
                    and float(c['top']) < g_box[1]
                    and -2.5 <= g_box[1] - float(c['bottom']) <= max(14.0, float(c['size']) * 1.35)
                ]
                below_raw = [
                    c for c in math_visible_chars
                    if g_box[0] - 2.0 <= (float(c['x0']) + float(c['x1'])) / 2 <= g_box[2] + 2.0
                    and float(c['bottom']) > g_box[3]
                    and -2.5 <= float(c['top']) - g_box[3] <= max(12.0, float(c['size']) * 1.1)
                ]
                above = _collect_band_with_scripts(above_raw, pick_lowest=True, x_lo=g_box[0] - 2.0, x_hi=g_box[2] + 2.0)
                below = _collect_band_with_scripts(below_raw, pick_lowest=False, x_lo=g_box[0] - 2.0, x_hi=g_box[2] + 2.0)
                if above and below and not underlines_label:
                    above_ids = {id(c) for c in above}
                    below_ids = {id(c) for c in below}
                    above_gap = g_box[1] - max(float(c['bottom']) for c in above)
                    below_gap = min(float(c['top']) for c in below) - g_box[3]
                    avg_above_sz = sum(float(c['size']) for c in above) / len(above)
                    avg_below_sz = sum(float(c['size']) for c in below) / len(below)
                    if above_gap <= max(10.0, 0.9 * avg_above_sz) and below_gap <= max(10.0, 0.9 * avg_below_sz):
                        side = [
                            c for c in visible_chars
                            if id(c) not in above_ids and id(c) not in below_ids
                            and float(c['top']) - 2.0 <= bar_mid_y <= float(c['bottom']) + 2.0
                            and abs(((float(c['top']) + float(c['bottom'])) / 2.0) - bar_mid_y) <= max(5.0, 0.48 * float(c['size']))
                            and (
                                (-4.0 <= g_box[0] - float(c['x1']) <= max(32.0, 2.8 * float(c['size'])))
                                or (-4.0 <= float(c['x0']) - g_box[2] <= max(32.0, 2.8 * float(c['size'])))
                            )
                        ]
                        below_box = _bbox(below)
                        below_starts_protected = any(
                            _touch_xy(l_box, below_box, 2.0, 2.0) and _PROTECTED_EDGE_RE.match(l_text)
                            for l_box, l_text in raw_line_entries
                        )
                        above_has_prose = any(id(c) in word_char_ids for c in above)
                        below_has_prose = any(id(c) in word_char_ids for c in below)
                        side_valid = False
                        if side:
                            side_mid_y = median((float(c['top']) + float(c['bottom'])) / 2.0 for c in side)
                            above_mid_y = median((float(c['top']) + float(c['bottom'])) / 2.0 for c in above)
                            side_valid = above_mid_y < side_mid_y - max(2.0, 0.18 * avg_above_sz)
                        if not above_has_prose and not below_has_prose and (
                            side_valid or (below_gap <= max(4.5, 0.38 * avg_below_sz) and not below_starts_protected)
                        ):
                            host_top, host_mid = _pick_host_metrics(
                                side,
                                bar_mid_y - 0.5 * max(avg_above_sz, avg_below_sz, body_sz),
                                bar_mid_y,
                            )
                            for ch in above:
                                layout.char_order_map[id(ch)] = (g_box[0], 0, float(ch['x0']))
                            for ch in below:
                                layout.char_order_map[id(ch)] = (g_box[0], 1, float(ch['x0']))
                            for m in members:
                                layout.math_shape_ids.add(id(m))
                            _add_fragment('fraction', [*above, *below], [g_box], host_top, host_mid_y=host_mid, claim_container=True)
                            continue

                # Check for Unicode '√' glyph paired with a horizontal overbar.
                rad_glyphs = [
                    c for c in math_visible_chars
                    if _normalize_char_text(c.get('text', '')).strip() == '√'
                    and -4.0 <= g_box[0] - float(c['x1']) <= 6.0
                    and float(c['top']) - 4.0 <= g_box[1] <= float(c['top']) + 6.0
                ]
                if rad_glyphs:
                    rad = min(rad_glyphs, key=lambda c: abs(g_box[0] - float(c['x1'])))
                    rad_below = [
                        c for c in math_visible_chars
                        if id(c) != id(rad)
                        and id(c) not in word_char_ids
                        and not _is_boundary_punct(c)
                        and g_box[0] - 1.5 <= (float(c['x0']) + float(c['x1'])) / 2 <= g_box[2] + 1.5
                        and float(c['top']) >= g_box[1] - 2.0
                        and float(c['top']) <= g_box[3] + max(10.0, 0.9 * float(c['size']))
                        and min(float(c['bottom']), float(rad['bottom']) + 3.0) - max(float(c['top']), float(rad['top']) - 2.0) >= 2.0
                    ]
                    if rad_below:
                        host_top, host_mid = _pick_host_metrics(rad_below, float(rad['top']), (float(rad['top']) + float(rad['bottom'])) / 2.0)
                        for m in members:
                            layout.math_shape_ids.add(id(m))
                        _add_fragment('radical', [rad, *rad_below], [g_box], host_top, host_mid_y=host_mid, claim_container=True)
            elif gh >= 5.0 and gw >= 4.0:
                has_math_stroke = any(
                    m.get('object_type') == 'curve'
                    or (m.get('object_type') == 'line'
                        and abs(float(m['x1']) - float(m['x0'])) > 1.0
                        and abs(float(m['bottom']) - float(m['top'])) > 1.0)
                    for m in members
                )
                if not has_math_stroke:
                    continue
                near = [
                    c for c in math_visible_chars
                    if id(c) not in word_char_ids
                    and not _is_boundary_punct(c)
                    and g_box[0] - 1.0 <= (float(c['x0']) + float(c['x1'])) / 2 <= g_box[2] + 1.0
                    and float(c['top']) >= g_box[1] - 2.0
                    and min(float(c['bottom']), g_box[3] + 4.0) - max(float(c['top']), g_box[1]) >= 2.0
                ]
                if near:
                    host_top, host_mid = _pick_host_metrics(near, g_box[1], (g_box[1] + g_box[3]) / 2.0)
                    for m in members:
                        layout.math_shape_ids.add(id(m))
                    _add_fragment('radical', near, [g_box], host_top, host_mid_y=host_mid, claim_container=True)

    # Pass 1.5: Big operators (∫, ∬, ∭, ∮, ∑, ∏, ⋃, ⋂, and lim) with upper and/or lower limits.
    def _find_lim_sequences() -> list[list[dict]]:
        lim_ops: list[list[dict]] = []
        for line in raw_line_groups:
            ordered = sorted(line, key=lambda c: float(c['x0']))
            n = len(ordered)
            k = 0
            while k + 2 < n:
                t0 = _normalize_char_text(ordered[k].get('text', '')).strip()
                t1 = _normalize_char_text(ordered[k + 1].get('text', '')).strip()
                t2 = _normalize_char_text(ordered[k + 2].get('text', '')).strip()
                if t0 == 'l' and t1 == 'i' and t2 == 'm':
                    c0, c1, c2 = ordered[k], ordered[k + 1], ordered[k + 2]
                    if (id(c0) not in protected_ids and id(c1) not in protected_ids and id(c2) not in protected_ids
                            and id(c0) not in claimed_container_ids and id(c1) not in claimed_container_ids and id(c2) not in claimed_container_ids):
                        s0, s1, s2 = float(c0['size']), float(c1['size']), float(c2['size'])
                        b0, b1, b2 = _char_baseline(c0), _char_baseline(c1), _char_baseline(c2)
                        if (max(abs(s0 - s1), abs(s1 - s2)) <= 0.8
                                and max(abs(b0 - b1), abs(b1 - b2)) <= 1.2
                                and not _has_word_space_between(c0, c1, space_chars)
                                and not _has_word_space_between(c1, c2, space_chars)):
                            prev_ok = True
                            if k > 0:
                                prv = ordered[k - 1]
                                ptxt = _normalize_char_text(prv.get('text', '')).strip()
                                if (_is_word_letter(ptxt)
                                        and abs(_char_baseline(prv) - b0) <= 1.2
                                        and not _has_word_space_between(prv, c0, space_chars)):
                                    prev_ok = False
                            next_ok = True
                            if k + 3 < n:
                                nxt = ordered[k + 3]
                                ntxt = _normalize_char_text(nxt.get('text', '')).strip()
                                if (_is_word_letter(ntxt)
                                        and abs(_char_baseline(nxt) - b2) <= 1.2
                                        and not _has_word_space_between(c2, nxt, space_chars)):
                                    next_ok = False
                            if prev_ok and next_ok:
                                lim_ops.append([c0, c1, c2])
                                k += 3
                                continue
                k += 1
        return lim_ops

    def _is_limit_char_allowed(ch: dict) -> bool:
        if id(ch) in protected_ids or id(ch) in claimed_container_ids or id(ch) in word_char_ids:
            return False
        txt = _normalize_char_text(ch.get('text', '')).strip()
        if not txt or _has_prose_letter(txt) or txt in _HARD_STOP_PUNCT:
            return False
        return _is_script_candidate(ch) or txt in '()[]{},./'

    def _char_on_prose_baseline(ch: dict) -> bool:
        c_base = _char_baseline(ch)
        c_sz = float(ch['size'])
        c_x0, c_x1 = float(ch['x0']), float(ch['x1'])
        for other in visible_chars:
            if other is ch:
                continue
            if id(other) not in protected_ids and id(other) not in word_char_ids:
                continue
            if abs(_char_baseline(other) - c_base) <= 1.5 and abs(float(other['size']) - c_sz) <= 1.2:
                if -2.0 <= c_x0 - float(other['x1']) <= 18.0 or -2.0 <= float(other['x0']) - c_x1 <= 18.0:
                    return True
        return False

    def _chain_limit_band(seeds: list[dict], pool: list[dict], *, max_x0: float | None = None) -> list[dict]:
        if not seeds:
            return []
        selected = list(seeds)
        selected_ids = {id(c) for c in selected}
        seed_base = median(_char_baseline(c) for c in seeds)
        seed_sz = max(float(c['size']) for c in seeds)
        changed = True
        while changed:
            changed = False
            sx0 = min(float(c['x0']) for c in selected)
            sx1 = max(float(c['x1']) for c in selected)
            for cand in pool:
                if id(cand) in selected_ids:
                    continue
                if max_x0 is not None and float(cand['x0']) >= max_x0:
                    continue
                c_base = _char_baseline(cand)
                c_sz = float(cand['size'])
                same_band = abs(c_base - seed_base) <= 1.8 and abs(c_sz - seed_sz) <= 1.5
                mini_script = c_sz <= seed_sz * 0.85 and abs(c_base - seed_base) <= 3.5
                if not (same_band or mini_script):
                    continue
                gap_limit = max(6.0, 0.65 * seed_sz) if same_band else 4.0
                if (-2.0 <= float(cand['x0']) - sx1 <= gap_limit) or (-2.0 <= sx0 - float(cand['x1']) <= gap_limit):
                    selected.append(cand)
                    selected_ids.add(id(cand))
                    changed = True
        return selected

    big_op_anchors: list[tuple[list[dict], bool]] = []
    for ch in math_visible_chars:
        if id(ch) not in claimed_container_ids and _normalize_char_text(ch.get('text', '')).strip() in _BIG_OP_CHARS:
            big_op_anchors.append(([ch], False))
    for lim_chars in _find_lim_sequences():
        big_op_anchors.append((lim_chars, True))

    for op_chars, is_lim in big_op_anchors:
        op_ids = {id(c) for c in op_chars}
        if op_ids & claimed_container_ids:
            continue
        ox0, oy0, ox1, oy1 = _bbox(op_chars)
        op_w = max(1.0, ox1 - ox0)
        op_h = max(1.0, oy1 - oy0)
        op_mid_y = (oy0 + oy1) / 2.0
        op_sz = max(float(c['size']) for c in op_chars)

        if is_lim:
            host_top = median(float(c['top']) for c in op_chars)
            host_base = median(_char_baseline(c) for c in op_chars)
            host_sz = op_sz
            host_mid_y = op_mid_y
        else:
            side = [
                c for c in visible_chars
                if id(c) not in op_ids
                and _normalize_char_text(c.get('text', '')).strip() not in _BIG_OP_CHARS
                and (float(c['x1']) <= ox0 + 2.0 or float(c['x0']) >= ox1 - 2.0)
                and (
                    (-4.0 <= ox0 - float(c['x1']) <= max(80.0, 5.0 * op_sz))
                    or (-4.0 <= float(c['x0']) - ox1 <= max(80.0, 5.0 * op_sz))
                )
                and float(c['top']) <= op_mid_y + 2.0
                and float(c['bottom']) >= op_mid_y - 2.0
                and abs(((float(c['top']) + float(c['bottom'])) / 2.0) - op_mid_y) <= max(5.0, 0.42 * op_h)
            ]
            if side:
                body_side = [c for c in side if abs(float(c['size']) - body_sz) <= max(2.5, 0.25 * body_sz)]
                if body_side:
                    host_candidates = body_side
                else:
                    max_side_sz = max(float(c['size']) for c in side)
                    host_candidates = [c for c in side if float(c['size']) >= max_side_sz - 1.5]
                host_top = median(float(c['top']) for c in host_candidates)
                host_base = median(_char_baseline(c) for c in host_candidates)
                host_sz = median(float(c['size']) for c in host_candidates)
                host_mid_y = median((float(c['top']) + float(c['bottom'])) / 2.0 for c in host_candidates)
            else:
                host_top = oy0
                host_base = _char_baseline(op_chars[0])
                host_sz = op_sz
                host_mid_y = op_mid_y

        right_body_x0: float | None = None
        for c in visible_chars:
            if id(c) in op_ids:
                continue
            if float(c['x0']) >= ox1 - 1.0:
                if (abs(_char_baseline(c) - host_base) <= max(2.2, 0.22 * host_sz)
                        and float(c['size']) >= host_sz * 0.85):
                    if right_body_x0 is None or float(c['x0']) < right_body_x0:
                        right_body_x0 = float(c['x0'])

        side_max_x0 = ox1 + max(8.0, 0.85 * host_sz)
        if right_body_x0 is not None:
            side_max_x0 = min(side_max_x0, right_body_x0 - 0.5)

        limit_pool = [
            c for c in math_visible_chars
            if id(c) not in op_ids and _is_limit_char_allowed(c) and not _char_on_prose_baseline(c)
        ]

        upper_seeds: list[dict] = []
        lower_seeds: list[dict] = []
        upper_has_side = False
        lower_has_side = False
        for c in limit_pool:
            cx0, cy0, cx1, cy1 = float(c['x0']), float(c['top']), float(c['x1']), float(c['bottom'])
            c_cx = (cx0 + cx1) / 2.0
            c_mid_y = (cy0 + cy1) / 2.0
            c_base = _char_baseline(c)
            c_sz = float(c['size'])

            centered_x = ox0 - max(5.0, 0.5 * op_w) <= c_cx <= ox1 + max(5.0, 0.5 * op_w)
            side_x = (not is_lim) and (ox0 - 1.0 <= cx0 <= side_max_x0)

            # Upper limit (centered above or top-right corner of big operator).
            if (c_base <= host_base - max(2.0, 0.18 * host_sz)
                    and c_mid_y < host_mid_y
                    and cy1 >= oy0 - max(8.0, 0.9 * c_sz)
                    and cy0 >= oy0 - max(14.0, 1.4 * c_sz)):
                if centered_x and (c_sz <= host_sz * 0.92 or (cy1 <= oy0 + 2.0 and c_sz <= host_sz * 0.96)):
                    upper_seeds.append(c)
                    continue
                if side_x and c_sz <= host_sz * 0.92 and cy0 <= oy0 + max(6.0, 0.45 * op_h):
                    upper_seeds.append(c)
                    upper_has_side = True
                    continue

            # Lower limit (centered below or bottom-right corner of big operator).
            if (c_base >= host_base + max(2.0, 0.18 * host_sz)
                    and c_mid_y > host_mid_y
                    and cy0 <= oy1 + max(8.0, 0.9 * c_sz)
                    and cy1 <= oy1 + max(14.0, 1.4 * c_sz)):
                if centered_x and (c_sz <= host_sz * 0.92 or (cy0 >= oy1 - 2.0 and c_sz <= host_sz * 0.96)):
                    lower_seeds.append(c)
                    continue
                if side_x and c_sz <= host_sz * 0.92 and cy1 >= oy1 - max(6.0, 0.45 * op_h):
                    lower_seeds.append(c)
                    lower_has_side = True
                    continue

        upper_chars = _chain_limit_band(
            upper_seeds,
            limit_pool,
            max_x0=(right_body_x0 - 0.5) if (upper_has_side and right_body_x0 is not None) else None,
        )
        lower_chars = _chain_limit_band(
            lower_seeds,
            limit_pool,
            max_x0=(right_body_x0 - 0.5) if (lower_has_side and right_body_x0 is not None) else None,
        )
        if upper_chars or lower_chars:
            for ch in op_chars:
                layout.char_order_map[id(ch)] = (ox0, 0, float(ch['x0']))
            for ch in lower_chars:
                layout.char_order_map[id(ch)] = (ox0, 1, float(ch['x0']))
            for ch in upper_chars:
                layout.char_order_map[id(ch)] = (ox0, 2, float(ch['x0']))
            _add_fragment('big_op', [*op_chars, *lower_chars, *upper_chars], [], host_top, host_mid_y=host_mid_y, claim_container=True)

    # Pass 1.75: Tall brackets / bracket assemblies / vector brackets embracing multi-row systems & matrices.
    @dataclass
    class _BracketCand:
        side_role: str  # 'left' | 'right' | 'both'
        bracket_kind: str  # '{' | '[' | '(' | '|' | '}' | ']' | ')' | 'vec'
        bbox: tuple[float, float, float, float]
        chars: list[dict]
        vboxes: list[tuple[float, float, float, float]]
        shapes: list[dict]
        is_tall: bool
        is_straight_bar: bool = False

    bracket_cands: list[_BracketCand] = []
    assembly_char_ids: set[int] = set()

    # 1) Unicode extensible bracket assembly pieces (\u239b-\u23b1, \u23aa, \u23ae).
    piece_chars = [
        c for c in math_visible_chars
        if _normalize_char_text(c.get('text', '')).strip() in _BRACKET_PIECE_ALL
    ]
    piece_cols: list[list[dict]] = []
    for pc in sorted(piece_chars, key=lambda c: (float(c['x0']), float(c['top']))):
        pc_cx = (float(pc['x0']) + float(pc['x1'])) / 2.0
        placed_col = None
        for col in piece_cols:
            col_cx = median((float(x['x0']) + float(x['x1'])) / 2.0 for x in col)
            col_top = min(float(x['top']) for x in col)
            col_bot = max(float(x['bottom']) for x in col)
            if abs(pc_cx - col_cx) <= max(6.0, 0.75 * body_sz):
                if float(pc['top']) <= col_bot + max(8.0, 0.8 * body_sz) and float(pc['bottom']) >= col_top - max(8.0, 0.8 * body_sz):
                    placed_col = col
                    break
        if placed_col is not None:
            placed_col.append(pc)
        else:
            piece_cols.append([pc])
    for col in piece_cols:
        col_box = _bbox(col)
        col_h = col_box[3] - col_box[1]
        if len(col) < 2 and col_h < 1.6 * body_sz:
            continue
        col_txts = [_normalize_char_text(c.get('text', '')).strip() for c in col]
        has_left = any(t in _BRACKET_PIECE_LEFT_ONLY for t in col_txts)
        has_right = any(t in _BRACKET_PIECE_RIGHT_ONLY for t in col_txts)
        if has_left and not has_right:
            role = 'left'
            bkind = next((_BRACKET_PIECE_OPEN_KIND[t] for t in col_txts if t in _BRACKET_PIECE_LEFT_ONLY), '{')
        elif has_right and not has_left:
            role = 'right'
            bkind = next((_BRACKET_PIECE_CLOSE_KIND[t] for t in col_txts if t in _BRACKET_PIECE_RIGHT_ONLY), '}')
        else:
            role = 'both'
            bkind = '|'
        bracket_cands.append(_BracketCand(
            side_role=role,
            bracket_kind=bkind,
            bbox=col_box,
            chars=col,
            vboxes=[],
            shapes=[],
            is_tall=True,
        ))
        for ch in col:
            assembly_char_ids.add(id(ch))

    # 2) Single bracket glyphs {'{', '}', '[', ']', '(', ')', '|'}.
    for ch in math_visible_chars:
        if id(ch) in assembly_char_ids:
            continue
        txt = _normalize_char_text(ch.get('text', '')).strip()
        if txt not in _TALL_BRACKET_CHARS:
            continue
        ch_box = _bbox([ch])
        ch_h = max(float(ch['size']), ch_box[3] - ch_box[1])
        is_tall = ch_h >= 1.6 * body_sz
        if txt in '{[(':
            role = 'left'
        elif txt in '}])':
            role = 'right'
        else:
            role = 'both'
        bracket_cands.append(_BracketCand(
            side_role=role,
            bracket_kind=txt,
            bbox=ch_box,
            chars=[ch],
            vboxes=[],
            shapes=[],
            is_tall=is_tall,
        ))

    # 3) Narrow tall vector strokes forming '{' / '[' / '(' / '|' (excluding table borders and page rules).
    raw_vec_brackets: list[tuple[tuple[float, float, float, float], list[dict]]] = []
    for g_box, members in vec_groups:
        if any(id(m) in layout.math_shape_ids for m in members):
            continue
        gw, gh = g_box[2] - g_box[0], g_box[3] - g_box[1]
        if gw > max(18.0, 1.5 * body_sz) or gh > min(180.0, page_h * 0.35):
            continue
        if gh < max(8.0, 0.7 * body_sz):
            continue
        raw_vec_brackets.append((g_box, list(members)))
    # Merge vertically adjacent narrow vector pieces (e.g. upper + lower half of a curly brace).
    merged_vec_brackets: list[list] = []
    for vb_box, vb_members in sorted(raw_vec_brackets, key=lambda item: (item[0][0], item[0][1])):
        vb_cx = (vb_box[0] + vb_box[2]) / 2.0
        placed = None
        for entry in merged_vec_brackets:
            eb = entry[0]
            e_cx = (eb[0] + eb[2]) / 2.0
            if (abs(vb_cx - e_cx) <= max(6.0, 0.7 * body_sz)
                    and vb_box[1] <= eb[3] + max(6.0, 0.7 * body_sz)
                    and vb_box[3] >= eb[1] - max(6.0, 0.7 * body_sz)):
                cand_union = _union_bbox(eb, vb_box)
                if (cand_union[2] - cand_union[0] <= max(18.0, 1.5 * body_sz)
                        and cand_union[3] - cand_union[1] <= min(180.0, page_h * 0.35)):
                    placed = entry
                    break
        if placed is not None:
            placed[0] = _union_bbox(placed[0], vb_box)
            placed[1].extend(vb_members)
        else:
            merged_vec_brackets.append([vb_box, list(vb_members)])
    for vb_box, vb_members in merged_vec_brackets:
        gw, gh = vb_box[2] - vb_box[0], vb_box[3] - vb_box[1]
        if gh < max(18.0, 1.6 * body_sz) or gh < max(1.8 * gw, 18.0):
            continue
        if any(_boxes_overlap_strict(vb_box, lb) for lb in protected_boxes):
            continue
        is_straight_bar = gw <= 2.0 and not any(m.get('object_type') == 'curve' for m in vb_members)
        bracket_cands.append(_BracketCand(
            side_role='both',
            bracket_kind='vec',
            bbox=vb_box,
            chars=[],
            vboxes=[vb_box],
            shapes=vb_members,
            is_tall=True,
            is_straight_bar=is_straight_bar,
        ))

    def _brackets_compatible(left_kind: str, right_kind: str) -> bool:
        if left_kind == 'vec':
            return right_kind == 'vec'
        if right_kind == 'vec':
            return False
        return _TALL_BRACKET_CLOSE_MAP.get(left_kind) == right_kind

    def _row_is_valid_math_line(row_chars: list[dict], *, has_closing: bool) -> bool:
        if not row_chars:
            return False
        ordered = sorted(row_chars, key=lambda c: float(c['x0']))
        rbox = _bbox(ordered)
        if rbox[2] - rbox[0] > min(280.0, page_w * 0.55):
            return False
        if any(_boxes_overlap_strict(rbox, lb) for lb in protected_boxes):
            return False
        # Never adopt a tightly spaced choice/question line (e.g. 'A. (x; y) = (2; 3)') directly below a brace.
        for lb in protected_boxes:
            v_ov = min(rbox[3], lb[3]) - max(rbox[1], lb[1])
            if v_ov >= 0.4 * min(max(1.0, rbox[3] - rbox[1]), max(1.0, lb[3] - lb[1])):
                if -2.0 <= rbox[0] - lb[2] <= max(16.0, 1.5 * body_sz):
                    return False
        prose_words = 0
        math_tokens = 0
        has_math_op = False
        first_token_is_prose = False
        first_seen = False
        k = 0
        n = len(ordered)
        while k < n:
            ch = ordered[k]
            txt = _normalize_char_text(ch.get('text', '')).strip()
            if _is_word_letter(txt):
                run = [ch]
                j = k + 1
                while j < n:
                    nxt = ordered[j]
                    ntxt = _normalize_char_text(nxt.get('text', '')).strip()
                    if (not _is_word_letter(ntxt)
                            or abs(float(run[-1]['size']) - float(nxt['size'])) > 0.8
                            or abs(_char_baseline(run[-1]) - _char_baseline(nxt)) > 1.5
                            or _has_word_space_between(run[-1], nxt, space_chars)):
                        break
                    run.append(nxt)
                    j += 1
                word = ''.join(_normalize_char_text(c.get('text', '')).strip() for c in run)
                is_prose = _has_prose_letter(word) or (len(word) >= 2 and not _is_math_word(word))
                if not first_seen:
                    first_seen = True
                    first_token_is_prose = is_prose
                if is_prose:
                    prose_words += 1
                else:
                    math_tokens += 1
                k = j
                continue
            if txt.isdigit():
                first_seen = True
                math_tokens += 1
            elif txt in _EXPANSION_MATH_OPS or txt in _BIG_OP_CHARS:
                first_seen = True
                math_tokens += 1
                has_math_op = True
            elif txt in _HARD_STOP_PUNCT:
                # Clause-ending punctuation like ':' inside a candidate row signals prose, not an equation.
                if txt == ':':
                    return False
            k += 1
        if math_tokens == 0 or first_token_is_prose or prose_words > 2:
            return False
        if not has_closing and not has_math_op and prose_words > 0:
            return False
        return True

    # Map chars already claimed by Pass 1 / 1.5 fragments so interior fractions stay grouped with their row.
    existing_frag_by_char: dict[int, _MathCluster] = {}
    for frag in fragments:
        for cid in frag.char_ids:
            existing_frag_by_char[cid] = frag

    used_bracket_cands: set[int] = set()
    used_bracket_char_ids: set[int] = set()
    left_cand_indices = sorted(
        (idx for idx, bc in enumerate(bracket_cands) if bc.side_role in ('left', 'both')),
        key=lambda idx: (bracket_cands[idx].bbox[1], bracket_cands[idx].bbox[0]),
    )
    for l_idx in left_cand_indices:
        if l_idx in used_bracket_cands:
            continue
        cand = bracket_cands[l_idx]
        cand_char_ids = {id(c) for c in cand.chars}
        if cand_char_ids & used_bracket_char_ids:
            continue
        if any(id(s) in layout.math_shape_ids for s in cand.shapes):
            continue
        bx0, by0, bx1, by1 = cand.bbox
        b_h = max(1.0, by1 - by0)
        b_mid_y = (by0 + by1) / 2.0
        b_table = _table_owner(cand.bbox)

        if cand.is_tall:
            v_lo = by0 - max(4.0, 0.35 * body_sz)
            v_hi = by1 + max(4.0, 0.35 * body_sz)
        else:
            v_lo = by0 - max(10.0, 0.95 * body_sz)
            v_hi = by1 + max(10.0, 0.95 * body_sz)

        # Optional matching right closing bracket (e.g. matrix [ ... ], determinant | ... |, vector pair).
        close_idx: int | None = None
        close_cand: _BracketCand | None = None
        best_close_x0: float | None = None
        for r_idx, rc in enumerate(bracket_cands):
            if r_idx == l_idx or r_idx in used_bracket_cands or rc.side_role not in ('right', 'both'):
                continue
            if not _brackets_compatible(cand.bracket_kind, rc.bracket_kind):
                continue
            if {id(c) for c in rc.chars} & used_bracket_char_ids:
                continue
            if any(id(s) in layout.math_shape_ids for s in rc.shapes):
                continue
            if _table_owner(rc.bbox) != b_table:
                continue
            rx0, ry0, rx1, ry1 = rc.bbox
            if rx0 <= bx1 + 4.0 or rx0 - bx1 > min(300.0, page_w * 0.55):
                continue
            r_h = max(1.0, ry1 - ry0)
            r_mid_y = (ry0 + ry1) / 2.0
            v_ov = min(by1, ry1) - max(by0, ry0)
            if v_ov < 0.65 * min(b_h, r_h) or abs(r_mid_y - b_mid_y) > max(6.0, 0.5 * body_sz):
                continue
            span_box = (bx0, min(by0, ry0), rx1, max(by1, ry1))
            if any(_boxes_overlap_strict(span_box, lb) for lb in protected_boxes):
                continue
            if best_close_x0 is None or rx0 < best_close_x0:
                best_close_x0 = rx0
                close_idx = r_idx
                close_cand = rc

        if cand.is_straight_bar and close_cand is None:
            continue

        close_char_ids = {id(c) for c in close_cand.chars} if close_cand else set()
        exclude_ids = cand_char_ids | close_char_ids | protected_ids

        # Collect candidate interior chars strictly to the right of the left bracket inside [v_lo, v_hi].
        right_chars: list[dict] = []
        right_char_ids: set[int] = set()
        for ch in visible_chars:
            cid = id(ch)
            if cid in exclude_ids or cid in right_char_ids:
                continue
            if _table_owner(_bbox([ch])) != b_table:
                continue
            cx0, cy0, cx1, cy1 = float(ch['x0']), float(ch['top']), float(ch['x1']), float(ch['bottom'])
            if cx0 < bx1 - 2.0:
                continue
            if close_cand is not None and cx1 > close_cand.bbox[0] + 2.0:
                continue
            c_mid = (cy0 + cy1) / 2.0
            if not (v_lo <= c_mid <= v_hi):
                continue
            right_chars.append(ch)
            right_char_ids.add(cid)
            if cid in existing_frag_by_char:
                for fch in existing_frag_by_char[cid].chars:
                    fcid = id(fch)
                    if fcid not in exclude_ids and fcid not in right_char_ids and float(fch['x0']) >= bx1 - 2.0:
                        if close_cand is None or float(fch['x1']) <= close_cand.bbox[0] + 2.0:
                            right_chars.append(fch)
                            right_char_ids.add(fcid)
        if not right_chars:
            continue

        # Group right_chars into visual rows (primary chars first, then attach scripts/sub-chars).
        def _row_y_key(ch: dict) -> float:
            frag = existing_frag_by_char.get(id(ch))
            if frag is not None:
                return frag.host_top + 0.5 * body_sz
            return (float(ch['top']) + float(ch['bottom'])) / 2.0

        primary_right = [
            ch for ch in right_chars
            if float(ch['size']) >= body_sz * 0.78 or id(ch) in existing_frag_by_char
        ]
        if not primary_right:
            primary_right = list(right_chars)
        row_tol = max(4.5, 0.42 * body_sz)
        rows: list[list[dict]] = []
        row_mids: list[float] = []
        for ch in sorted(primary_right, key=lambda c: (_row_y_key(c), float(c['x0']))):
            yk = _row_y_key(ch)
            if not rows or abs(yk - row_mids[-1]) > row_tol:
                rows.append([ch])
                row_mids.append(yk)
            else:
                rows[-1].append(ch)
                row_mids[-1] = median(_row_y_key(x) for x in rows[-1])
        placed_ids = {id(c) for r in rows for c in r}
        for ch in right_chars:
            if id(ch) in placed_ids or not rows:
                continue
            cy = _row_y_key(ch)
            best_r = min(range(len(rows)), key=lambda ri: abs(cy - row_mids[ri]))
            if abs(cy - row_mids[best_r]) <= max(8.0, 0.85 * body_sz):
                rows[best_r].append(ch)

        start_gap_limit = max(40.0, 3.5 * body_sz) if close_cand is not None else max(28.0, 2.5 * body_sz)
        intra_gap_limit = max(50.0, 4.5 * body_sz) if close_cand is not None else max(28.0, 2.5 * body_sz)
        valid_rows: list[list[dict]] = []
        for row in rows:
            ordered = sorted(row, key=lambda c: float(c['x0']))
            if float(ordered[0]['x0']) - bx1 > start_gap_limit:
                continue
            clipped = [ordered[0]]
            for ch in ordered[1:]:
                if float(ch['x0']) - float(clipped[-1]['x1']) > intra_gap_limit:
                    break
                step_box = _bbox([*clipped, ch])
                if any(_boxes_overlap_strict(step_box, lb) for lb in protected_boxes):
                    break
                clipped.append(ch)
            if _row_is_valid_math_line(clipped, has_closing=(close_cand is not None)):
                valid_rows.append(clipped)

        if len(valid_rows) < 2:
            continue

        # Sort valid rows strictly top-to-bottom.
        valid_rows.sort(key=lambda r: median((float(c['top']) + float(c['bottom'])) / 2.0 for c in r))
        row0_mid = median((float(c['top']) + float(c['bottom'])) / 2.0 for c in valid_rows[0])
        row_last_mid = median((float(c['top']) + float(c['bottom'])) / 2.0 for c in valid_rows[-1])
        if not cand.is_tall:
            # For normal-height bracket glyphs, require the bracket to sit vertically between the stacked rows
            # and have no matching inline closing bracket on its own baseline (avoids '(5/6/1862)', '(_____)', '(lựa chọn sai)').
            if not (row0_mid < b_mid_y - 1.5 and row_last_mid > b_mid_y + 1.5):
                continue
            if cand.bracket_kind in ('(', '[', '{'):
                close_txt = _TALL_BRACKET_CLOSE_MAP[cand.bracket_kind]
                same_line_close = any(
                    _normalize_char_text(c.get('text', '')).strip() == close_txt
                    and float(c['x0']) > bx1
                    and abs(_char_baseline(c) - _char_baseline(cand.chars[0])) <= 2.0
                    for c in visible_chars
                )
                if same_line_close:
                    continue
            if cand.bracket_kind in ('(', '[', '|'):
                cand_base = _char_baseline(cand.chars[0])
                has_same_baseline_interior = any(
                    abs(_char_baseline(c) - cand_base) <= 2.0
                    and float(c['x0']) >= bx1 - 1.0
                    for r in valid_rows
                    for c in r
                )
                if has_same_baseline_interior:
                    continue
                row_texts = [
                    ''.join(_normalize_char_text(c.get('text', '')) for c in sorted(r, key=lambda ch: float(ch['x0'])))
                    for r in valid_rows
                ]
                if any(_DATE_OR_BLANK_RE.search(rt) for rt in row_texts):
                    continue

        all_chars = [*cand.chars, *(c for r in valid_rows for c in r)]
        all_vboxes = list(cand.vboxes)
        all_shapes = list(cand.shapes)
        if close_cand is not None:
            all_chars.extend(close_cand.chars)
            all_vboxes.extend(close_cand.vboxes)
            all_shapes.extend(close_cand.shapes)

        check_boxes = list(all_vboxes)
        if all_chars:
            check_boxes.append(_bbox(all_chars))
        final_box = _union_bbox(*check_boxes)
        if any(_boxes_overlap_strict(final_box, lb) for lb in protected_boxes):
            continue

        # Determine unified host_top / host_mid_y (aligned with left inline stem or f(x) = when present).
        all_ids_set = {id(c) for c in all_chars}
        left_mid_side = [
            c for c in visible_chars
            if id(c) not in all_ids_set
            and _table_owner(_bbox([c])) == b_table
            and float(c['x1']) <= bx0 + 2.0
            and bx0 - float(c['x1']) <= max(40.0, 3.5 * body_sz)
            and abs(((float(c['top']) + float(c['bottom'])) / 2.0) - b_mid_y) <= max(6.0, 0.55 * body_sz)
        ]
        if left_mid_side:
            host_top, host_mid = _pick_host_metrics(left_mid_side, b_mid_y - 0.5 * body_sz, b_mid_y)
        else:
            left_top_side = [
                c for c in visible_chars
                if id(c) not in all_ids_set
                and _table_owner(_bbox([c])) == b_table
                and float(c['x1']) <= bx0 + 2.0
                and bx0 - float(c['x1']) <= max(28.0, 2.5 * body_sz)
                and abs(((float(c['top']) + float(c['bottom'])) / 2.0) - row0_mid) <= max(4.0, 0.35 * body_sz)
            ]
            if left_top_side:
                host_top, host_mid = _pick_host_metrics(left_top_side, row0_mid - 0.5 * body_sz, row0_mid)
            else:
                host_top, host_mid = b_mid_y - 0.5 * body_sz, b_mid_y

        # Assign deterministic row-by-row reading order inside the tall bracket block.
        for ch in cand.chars:
            layout.char_order_map[id(ch)] = (bx0, 0, float(ch['x0']))
        for r_idx, row in enumerate(valid_rows):
            for ch in row:
                prev_ord = layout.char_order_map.get(id(ch))
                sub = min(prev_ord[1], 3) if prev_ord is not None else 0
                layout.char_order_map[id(ch)] = (bx0, (r_idx + 1) * 4 + sub, float(ch['x0']))
        if close_cand is not None:
            for ch in close_cand.chars:
                layout.char_order_map[id(ch)] = (bx0, (len(valid_rows) + 1) * 4, float(ch['x0']))

        used_bracket_cands.add(l_idx)
        if close_idx is not None:
            used_bracket_cands.add(close_idx)
        used_bracket_char_ids.update(all_ids_set)
        for sh in all_shapes:
            layout.math_shape_ids.add(id(sh))
        _add_fragment(
            'tall_bracket',
            all_chars,
            all_vboxes,
            host_top,
            host_mid_y=host_mid,
            claim_container=True,
        )

    # Pass 2: Stacked fraction / stacked limits without a visible bar, adjacent to an inline anchor.
    def _build_baseline_segments(source_chars):
        b_lines: list[list[dict]] = []
        for ch in sorted(source_chars, key=lambda c: (_char_baseline(c), float(c['x0']))):
            if not b_lines or abs(_char_baseline(ch) - _char_baseline(b_lines[-1][0])) > 2.0:
                b_lines.append([ch])
            else:
                b_lines[-1].append(ch)
        segs: list[tuple[tuple[float, float, float, float], float, list[dict]]] = []
        for line in b_lines:
            ordered = sorted(line, key=lambda c: float(c['x0']))
            current = [ordered[0]]
            for ch in ordered[1:]:
                gap_limit = max(14.0, 1.5 * max(float(ch['size']), float(current[-1]['size'])))
                if float(ch['x0']) - float(current[-1]['x1']) > gap_limit:
                    segs.append((_bbox(current), max(float(c['size']) for c in current), current))
                    current = [ch]
                else:
                    current.append(ch)
            segs.append((_bbox(current), max(float(c['size']) for c in current), current))
        return segs

    unclaimed_mchars = [
        c for c in math_visible_chars
        if id(c) not in claimed_container_ids
        and id(c) not in word_char_ids
        and not _is_boundary_punct(c)
        and _is_script_candidate(c)
    ]
    non_table_mchars = [c for c in unclaimed_mchars if not any(_inside(c, t.bbox) for t in tables)]
    anchor_chars = [c for c in visible_chars if not any(_inside(c, t.bbox) for t in tables)]
    segments = _build_baseline_segments(non_table_mchars)
    anchor_segments = _build_baseline_segments(anchor_chars)
    max_stack_w = min(200.0, page_w * 0.40)
    short_segments = [(box, sz, chs) for box, sz, chs in segments if box[2] - box[0] <= max_stack_w]
    for i, (u_box, u_sz, u_chars) in enumerate(short_segments):
        u_mid = (u_box[1] + u_box[3]) / 2
        for j, (l_box, l_sz, l_chars) in enumerate(short_segments):
            if i == j or l_box[1] < u_box[3] - 1.0:
                continue
            v_gap = l_box[1] - u_box[3]
            if v_gap > 0.9 * max(u_sz, l_sz):
                continue
            if min(u_box[2], l_box[2]) - max(u_box[0], l_box[0]) <= 0:
                continue
            l_mid = (l_box[1] + l_box[3]) / 2
            stack_x0, stack_x1 = min(u_box[0], l_box[0]), max(u_box[2], l_box[2])
            for s_box, s_sz, s_chars in anchor_segments:
                s_mid = (s_box[1] + s_box[3]) / 2
                if not (u_mid + 1.5 < s_mid < l_mid - 1.5):
                    continue
                if _boxes_overlap_strict(s_box, u_box) or _boxes_overlap_strict(s_box, l_box):
                    continue
                max_side_gap = max(18.0, 1.6 * s_sz)
                left_gap = stack_x0 - s_box[2]
                right_gap = s_box[0] - stack_x1
                if (-4.0 <= left_gap <= max_side_gap) or (-4.0 <= right_gap <= max_side_gap):
                    big_ops = [
                        c for c in s_chars
                        if id(c) not in protected_ids
                        and _normalize_char_text(c.get('text', '')).strip() in _BIG_OP_CHARS
                        and ((-4.0 <= stack_x0 - float(c['x1']) <= max_side_gap)
                             or (-4.0 <= float(c['x0']) - stack_x1 <= max_side_gap))
                    ]
                    host_top = median(float(c['top']) for c in s_chars)
                    for ch in u_chars:
                        layout.char_order_map[id(ch)] = (stack_x0, 0, float(ch['x0']))
                    for ch in l_chars:
                        layout.char_order_map[id(ch)] = (stack_x0, 1, float(ch['x0']))
                    _add_fragment('stacked', [*big_ops, *u_chars, *l_chars], [], host_top, claim_container=True)
                    break

    # Pass 3: Inline superscript / subscript tightly attached to a math base on the left.
    script_pool = sorted(
        (c for c in math_visible_chars
         if id(c) not in claimed_container_ids
         and id(c) not in word_char_ids
         and not _is_boundary_punct(c)
         and _is_script_candidate(c)),
        key=lambda c: (float(c['x0']), float(c['top'])),
    )
    script_used_as_script: set[int] = set()
    for i, a in enumerate(script_pool):
        if id(a) in script_used_as_script:
            continue
        a_txt = _normalize_char_text(a.get('text', '')).strip()
        if not a_txt or (not a_txt.isalnum() and a_txt not in ')]}|'):
            continue
        a_base = _char_baseline(a)
        a_x1 = float(a['x1'])
        a_top, a_bottom, a_size = float(a['top']), float(a['bottom']), float(a['size'])
        matched_scripts: list[dict] = []
        for j in range(i + 1, len(script_pool)):
            b = script_pool[j]
            x_gap = float(b['x0']) - a_x1
            if x_gap > max(12.0, 0.7 * a_size):
                break
            b_size = float(b['size'])
            if b_size > a_size + 0.25:
                continue
            if x_gap < -0.25 * a_size or x_gap > 0.65 * a_size:
                continue
            v_overlap = min(a_bottom, float(b['bottom'])) - max(a_top, float(b['top']))
            if v_overlap < 0.15 * b_size:
                continue
            baseline_diff = abs(a_base - _char_baseline(b))
            size_ratio = b_size / a_size
            if (baseline_diff >= max(2.0, 0.18 * a_size) and size_ratio <= 0.85) or baseline_diff >= max(2.8, 0.25 * a_size):
                matched_scripts.append(b)
                script_used_as_script.add(id(b))
                # Chain multi-char scripts (e.g. x^{n+1}) on the same shifted baseline.
                prev_s = b
                for k in range(j + 1, len(script_pool)):
                    nxt_s = script_pool[k]
                    sgap = float(nxt_s['x0']) - float(prev_s['x1'])
                    if sgap > max(6.0, 0.45 * a_size):
                        break
                    if (sgap >= -0.2 * a_size
                            and abs(float(nxt_s['size']) - b_size) <= 1.0
                            and abs(_char_baseline(nxt_s) - _char_baseline(b)) <= 1.5):
                        matched_scripts.append(nxt_s)
                        script_used_as_script.add(id(nxt_s))
                        prev_s = nxt_s
                break
        if not matched_scripts:
            continue
        frag_chars = [a, *matched_scripts]
        # Extend base leftward over tightly attached digits, '(', or '√' (e.g. √4x² or √(4x²)).
        left_anchor = a
        has_open_paren = False
        left_candidates = sorted(
            (c for c in math_visible_chars
             if id(c) not in claimed_container_ids
             and id(c) not in word_char_ids
             and not _is_boundary_punct(c)
             and float(c['x1']) <= float(a['x0']) + 1.5
             and min(a_bottom, float(c['bottom'])) - max(a_top, float(c['top'])) >= 0.35 * min(a_size, float(c['size']))),
            key=lambda c: float(c['x1']),
            reverse=True,
        )
        for cand in left_candidates:
            c_txt = _normalize_char_text(cand.get('text', '')).strip()
            gap = float(left_anchor['x0']) - float(cand['x1'])
            if gap > max(2.0, 0.25 * a_size):
                break
            if c_txt.isdigit() or c_txt in ('√', '('):
                if c_txt == '√' or abs(_char_baseline(cand) - a_base) <= 1.5:
                    frag_chars.append(cand)
                    left_anchor = cand
                    if c_txt == '(':
                        has_open_paren = True
                    continue
            break
        if has_open_paren:
            right_end_x = max(float(c['x1']) for c in frag_chars)
            closing = [
                c for c in math_visible_chars
                if _normalize_char_text(c.get('text', '')).strip() == ')'
                and id(c) not in claimed_container_ids
                and -1.0 <= float(c['x0']) - right_end_x <= max(4.0, 0.45 * a_size)
                and abs(_char_baseline(c) - a_base) <= 1.5
            ]
            if closing:
                frag_chars.append(min(closing, key=lambda c: float(c['x0'])))
        _add_fragment('script', frag_chars, [], a_top)

    # Pass 4: Encoding / glyph errors: (cid:...), PUA \uE000-\uF8FF, replacement \uFFFD.
    encoding_error_chars = [c for c in chars if _is_encoding_error(c.get('text', '')) and id(c) not in protected_ids]
    for char in encoding_error_chars:
        token_chars = [char]
        c_top = float(char['top'])
        for line in raw_line_groups:
            if abs(float(line[0]['top']) - c_top) > 3.0:
                continue
            ordered = sorted(line, key=lambda c: float(c['x0']))
            idx = next((k for k, c in enumerate(ordered) if c is char), None)
            if idx is None:
                continue
            prev = char
            for k in range(idx - 1, -1, -1):
                nb = ordered[k]
                if id(nb) in protected_ids or id(nb) in word_char_ids or _is_boundary_punct(nb) or not _is_math_adjacent_char(nb):
                    break
                if float(prev['x0']) - float(nb['x1']) > max(2.0, 0.25 * max(float(prev['size']), float(nb['size']))):
                    break
                token_chars.append(nb)
                prev = nb
            prev = char
            for k in range(idx + 1, len(ordered)):
                nb = ordered[k]
                if id(nb) in protected_ids or id(nb) in word_char_ids or _is_boundary_punct(nb) or not _is_math_adjacent_char(nb):
                    break
                if float(nb['x0']) - float(prev['x1']) > max(2.0, 0.25 * max(float(prev['size']), float(nb['size']))):
                    break
                token_chars.append(nb)
                prev = nb
            break
        _add_fragment('encoding', token_chars, [], c_top)

    if not fragments:
        return layout

    def _merge_two(a: _MathCluster, b: _MathCluster, extra_chars: list[dict] = ()) -> _MathCluster:
        # Prefer container kind (fraction > stacked > radical > script > encoding) for host_top.
        primary, secondary = (a, b) if _KIND_PRIORITY[a.kind] <= _KIND_PRIORITY[b.kind] else (b, a)
        seen: set[int] = set()
        merged_chars: list[dict] = []
        for ch in (*a.chars, *b.chars, *extra_chars):
            if id(ch) not in seen:
                seen.add(id(ch))
                merged_chars.append(ch)
        vboxes = [*a.vector_boxes, *b.vector_boxes]
        boxes = list(vboxes)
        if merged_chars:
            boxes.append(_bbox(merged_chars))
        return _MathCluster(
            kind=primary.kind,
            chars=merged_chars,
            char_ids=seen,
            vector_boxes=vboxes,
            bbox=_union_bbox(*boxes),
            host_top=primary.host_top,
            host_mid_y=primary.host_mid_y if primary.host_mid_y is not None else secondary.host_mid_y,
        )

    # Pass 5a: Merge fragments that share characters or strictly overlap.
    clusters: list[_MathCluster] = []
    for frag in fragments:
        merged = frag
        while True:
            hits = [
                c for c in clusters
                if (c.char_ids & merged.char_ids or _boxes_overlap_strict(c.bbox, merged.bbox))
                and not any(_boxes_overlap_strict(_union_bbox(c.bbox, merged.bbox), lb) for lb in protected_boxes)
            ]
            if not hits:
                break
            for hit in hits:
                clusters.remove(hit)
                merged = _merge_two(hit, merged)
        clusters.append(merged)

    # Pass 5b: Expand each math cluster across the continuous math expression on its host line
    # (absorbing variables, digits, operators, balanced brackets, math functions/differentials,
    # leading assignments like `I =`, `A =`, `f(x) =`, and merging reachable sibling clusters)
    # while stopping hard at Vietnamese/prose words, protected labels, clause punctuation, or wide gaps.
    all_cluster_char_ids: set[int] = set()
    for cl in clusters:
        all_cluster_char_ids.update(cl.char_ids)

    @dataclass
    class _LineItem:
        kind: str  # 'cluster' | 'math' | 'op' | 'open_paren' | 'close_paren' | 'comma' | 'stop'
        x0: float
        x1: float
        bbox: tuple[float, float, float, float]
        text: str = ''
        chars: list[dict] = field(default_factory=list)
        cluster: _MathCluster | None = None

    def _tokenize_host_line(line_chars: list[dict], band_clusters: list[_MathCluster]) -> list[_LineItem]:
        ordered = sorted(line_chars, key=lambda c: float(c['x0']))
        items: list[_LineItem] = [
            _LineItem(kind='cluster', x0=cl.bbox[0], x1=cl.bbox[2], bbox=cl.bbox, cluster=cl)
            for cl in band_clusters
        ]
        n = len(ordered)

        def _crosses_cluster(a: dict, b: dict) -> bool:
            ax1, bx0 = float(a['x1']), float(b['x0'])
            return any(ax1 - 0.5 <= (cl.bbox[0] + cl.bbox[2]) / 2.0 <= bx0 + 0.5 for cl in band_clusters)

        k = 0
        while k < n:
            ch = ordered[k]
            txt = _normalize_char_text(ch.get('text', '')).strip()
            ch_box = _bbox([ch])
            if id(ch) in protected_ids:
                items.append(_LineItem(kind='stop', x0=ch_box[0], x1=ch_box[2], bbox=ch_box, text=txt, chars=[ch]))
                k += 1
                continue
            if _is_word_letter(txt):
                run = [ch]
                j = k + 1
                while j < n:
                    nxt = ordered[j]
                    if id(nxt) in protected_ids:
                        break
                    ntxt = _normalize_char_text(nxt.get('text', '')).strip()
                    if not _is_word_letter(ntxt):
                        break
                    prev = run[-1]
                    if (abs(float(prev['size']) - float(nxt['size'])) <= 0.8
                            and abs(_char_baseline(prev) - _char_baseline(nxt)) <= 1.2
                            and not _has_word_space_between(prev, nxt, space_chars)
                            and not _crosses_cluster(prev, nxt)):
                        run.append(nxt)
                        j += 1
                    else:
                        break
                word = ''.join(_normalize_char_text(c.get('text', '')).strip() for c in run)
                rbox = _bbox(run)
                if _has_prose_letter(word):
                    kind = 'stop'
                elif len(word) == 1 or _is_math_word(word):
                    kind = 'math'
                else:
                    kind = 'stop'
                items.append(_LineItem(kind=kind, x0=rbox[0], x1=rbox[2], bbox=rbox, text=word, chars=run))
                k = j
                continue
            if txt.isdigit():
                items.append(_LineItem(kind='math', x0=ch_box[0], x1=ch_box[2], bbox=ch_box, text=txt, chars=[ch]))
                k += 1
                continue
            if txt == '.':
                prev_digit = (
                    k > 0
                    and id(ordered[k - 1]) not in protected_ids
                    and _normalize_char_text(ordered[k - 1].get('text', '')).strip().isdigit()
                    and float(ch['x0']) - float(ordered[k - 1]['x1']) <= 2.5
                )
                next_digit = (
                    k + 1 < n
                    and id(ordered[k + 1]) not in protected_ids
                    and _normalize_char_text(ordered[k + 1].get('text', '')).strip().isdigit()
                    and float(ordered[k + 1]['x0']) - float(ch['x1']) <= 2.5
                )
                kind = 'math' if (prev_digit and next_digit) else 'stop'
                items.append(_LineItem(kind=kind, x0=ch_box[0], x1=ch_box[2], bbox=ch_box, text=txt, chars=[ch]))
                k += 1
                continue
            if txt == ',':
                items.append(_LineItem(kind='comma', x0=ch_box[0], x1=ch_box[2], bbox=ch_box, text=txt, chars=[ch]))
                k += 1
                continue
            if txt in _HARD_STOP_PUNCT:
                items.append(_LineItem(kind='stop', x0=ch_box[0], x1=ch_box[2], bbox=ch_box, text=txt, chars=[ch]))
                k += 1
                continue
            if txt in _BRACKET_PAIRS:
                items.append(_LineItem(kind='open_paren', x0=ch_box[0], x1=ch_box[2], bbox=ch_box, text=txt, chars=[ch]))
                k += 1
                continue
            if txt in _CLOSE_TO_OPEN:
                items.append(_LineItem(kind='close_paren', x0=ch_box[0], x1=ch_box[2], bbox=ch_box, text=txt, chars=[ch]))
                k += 1
                continue
            if txt in _EXPANSION_MATH_OPS or txt in _BIG_OP_CHARS:
                items.append(_LineItem(kind='op', x0=ch_box[0], x1=ch_box[2], bbox=ch_box, text=txt, chars=[ch]))
                k += 1
                continue
            items.append(_LineItem(kind='stop', x0=ch_box[0], x1=ch_box[2], bbox=ch_box, text=txt, chars=[ch]))
            k += 1
        items.sort(key=lambda it: (it.x0, it.x1))
        return items

    def _span_bracket_events(span_items: list[_LineItem]) -> list[tuple[int, str]]:
        events: list[tuple[int, str]] = []
        for idx, it in enumerate(span_items):
            if it.kind == 'cluster' and it.cluster is not None:
                for ch in sorted(it.cluster.chars, key=lambda c: float(c['x0'])):
                    t = _normalize_char_text(ch.get('text', '')).strip()
                    if t in _BRACKET_PAIRS or t in _CLOSE_TO_OPEN:
                        events.append((idx, t))
            elif it.kind in ('open_paren', 'close_paren'):
                events.append((idx, it.text))
        return events

    def _has_unmatched_open_at_zero(span_items: list[_LineItem]) -> bool:
        target = span_items[0].text
        stack: list[tuple[int, str]] = []
        for idx, ch in _span_bracket_events(span_items):
            if ch in _BRACKET_PAIRS:
                stack.append((idx, ch))
            elif ch in _CLOSE_TO_OPEN:
                want = _CLOSE_TO_OPEN[ch]
                for s_i in range(len(stack) - 1, -1, -1):
                    if stack[s_i][1] == want:
                        stack.pop(s_i)
                        break
        return any(idx == 0 and ch == target for idx, ch in stack)

    def _has_unmatched_close_at_end(span_items: list[_LineItem]) -> bool:
        last_idx = len(span_items) - 1
        stack: list[str] = []
        for idx, ch in _span_bracket_events(span_items):
            if ch in _BRACKET_PAIRS:
                stack.append(ch)
            elif ch in _CLOSE_TO_OPEN:
                want = _CLOSE_TO_OPEN[ch]
                matched = False
                for s_i in range(len(stack) - 1, -1, -1):
                    if stack[s_i] == want:
                        stack.pop(s_i)
                        matched = True
                        break
                if idx == last_idx and not matched:
                    return True
        return False

    # Group clusters by (table_owner, host_top band).
    clusters.sort(key=lambda c: (c.host_top, c.bbox[0]))
    host_bands: list[tuple[int | None, float, list[_MathCluster]]] = []
    for cl in clusters:
        t_owner = _table_owner(cl.bbox)
        placed = False
        for b_idx, (bt_owner, b_top, b_list) in enumerate(host_bands):
            if bt_owner == t_owner and abs(cl.host_top - b_top) <= 4.0:
                b_list.append(cl)
                placed = True
                break
        if not placed:
            host_bands.append((t_owner, cl.host_top, [cl]))

    merged_clusters: list[_MathCluster] = []
    for t_owner, band_top, band_clusters in host_bands:
        band_clusters.sort(key=lambda c: c.bbox[0])
        seed_sizes = [float(ch['size']) for cl in band_clusters for ch in cl.chars]
        band_sz = median(seed_sizes) if seed_sizes else body_sz
        band_mids = [cl.host_mid_y for cl in band_clusters if cl.host_mid_y is not None]
        seed_mid = median(band_mids) if band_mids else (band_top + 0.5 * body_sz)
        # Estimate host line body baseline/size from non-cluster chars near band_top or seed_mid.
        near_body = [
            ch for ch in visible_chars
            if id(ch) not in all_cluster_char_ids
            and _table_owner(_bbox([ch])) == t_owner
            and abs(float(ch['top']) - band_top) <= 3.5
        ]
        if not near_body:
            near_body = [
                ch for ch in visible_chars
                if id(ch) not in all_cluster_char_ids
                and _table_owner(_bbox([ch])) == t_owner
                and abs(((float(ch['top']) + float(ch['bottom'])) / 2.0) - seed_mid) <= max(3.8, 0.32 * body_sz)
                and float(ch['size']) >= body_sz * 0.72
            ]
        if near_body:
            host_sz = median(float(c['size']) for c in near_body)
            host_base = median(_char_baseline(c) for c in near_body)
            host_mid = median((float(c['top']) + float(c['bottom'])) / 2.0 for c in near_body)
            body_band_top = median(float(c['top']) for c in near_body)
            body_band_bot = median(float(c['bottom']) for c in near_body)
        else:
            host_sz = band_sz
            host_base = band_top + 0.79 * host_sz
            host_mid = seed_mid
            body_band_top = host_mid - 0.5 * host_sz
            body_band_bot = host_mid + 0.5 * host_sz

        host_line_chars: list[dict] = []
        for ch in visible_chars:
            if id(ch) in all_cluster_char_ids or _table_owner(_bbox([ch])) != t_owner:
                continue
            ch_top, ch_bot, ch_sz = float(ch['top']), float(ch['bottom']), float(ch['size'])
            ch_mid = (ch_top + ch_bot) / 2.0
            ch_txt = _normalize_char_text(ch.get('text', '')).strip()
            same_top = abs(ch_top - band_top) <= 3.5 or (near_body and abs(ch_top - body_band_top) <= 3.5)
            same_base = abs(_char_baseline(ch) - host_base) <= max(2.4, 0.22 * host_sz) and ch_sz >= host_sz * 0.70
            v_ov = min(ch_bot, body_band_bot) - max(ch_top, body_band_top)
            same_mid = (
                abs(ch_mid - host_mid) <= max(3.8, 0.32 * host_sz)
                and v_ov >= 0.45 * min(max(1.0, ch_bot - ch_top), max(1.0, host_sz))
                and (ch_sz >= host_sz * 0.70 or ch_txt in _EXPANSION_MATH_OPS or ch_txt in _BRACKET_PAIRS or ch_txt in _CLOSE_TO_OPEN)
            )
            if same_top or same_base or same_mid:
                host_line_chars.append(ch)
        items = _tokenize_host_line(host_line_chars, band_clusters)
        max_expand_gap = max(32.0, 2.8 * host_sz)

        consumed: set[int] = set()
        for idx, it in enumerate(items):
            if it.kind != 'cluster' or idx in consumed:
                continue
            left = idx
            right = idx
            cur_box = it.bbox
            while left > 0:
                prev_it = items[left - 1]
                if prev_it.kind == 'stop':
                    break
                if items[left].x0 - prev_it.x1 > max_expand_gap:
                    break
                cand_box = _union_bbox(cur_box, prev_it.bbox)
                if any(_boxes_overlap_strict(cand_box, lb) for lb in protected_boxes):
                    break
                left -= 1
                cur_box = cand_box
            while right + 1 < len(items):
                next_it = items[right + 1]
                if next_it.kind == 'stop':
                    break
                if next_it.x0 - items[right].x1 > max_expand_gap:
                    break
                cand_box = _union_bbox(cur_box, next_it.bbox)
                if any(_boxes_overlap_strict(cand_box, lb) for lb in protected_boxes):
                    break
                right += 1
                cur_box = cand_box

            # Trim dangling edge commas, unmatched edge brackets, and dangling edge operators.
            while left < right:
                changed = False
                if items[left].kind != 'cluster':
                    li = items[left]
                    if (li.kind == 'comma'
                            or li.kind == 'close_paren'
                            or (li.kind == 'open_paren' and _has_unmatched_open_at_zero(items[left:right + 1]))
                            or (li.kind == 'op' and li.text in _LEADING_TRIM_OPS)):
                        left += 1
                        changed = True
                if left < right and items[right].kind != 'cluster':
                    ri = items[right]
                    if (ri.kind == 'comma'
                            or ri.kind == 'open_paren'
                            or (ri.kind == 'close_paren' and _has_unmatched_close_at_end(items[left:right + 1]))
                            or (ri.kind == 'op' and ri.text in _TRAILING_TRIM_OPS)):
                        right -= 1
                        changed = True
                if not changed:
                    break

            span_clusters: list[_MathCluster] = []
            extra_chars: list[dict] = []
            for s_idx in range(left, right + 1):
                s_it = items[s_idx]
                if s_it.kind == 'cluster' and s_it.cluster is not None:
                    consumed.add(s_idx)
                    span_clusters.append(s_it.cluster)
                else:
                    extra_chars.extend(s_it.chars)

            combined = span_clusters[0]
            for other in span_clusters[1:]:
                combined = _merge_two(combined, other)
            if extra_chars:
                seen = set(combined.char_ids)
                merged_chars = list(combined.chars)
                for ch in extra_chars:
                    if id(ch) not in seen:
                        seen.add(id(ch))
                        merged_chars.append(ch)
                boxes = list(combined.vector_boxes)
                if merged_chars:
                    boxes.append(_bbox(merged_chars))
                combined = _MathCluster(
                    kind=combined.kind,
                    chars=merged_chars,
                    char_ids=seen,
                    vector_boxes=list(combined.vector_boxes),
                    bbox=_union_bbox(*boxes),
                    host_top=body_band_top if (near_body and abs(combined.host_top - body_band_top) <= 8.0) else combined.host_top,
                    host_mid_y=combined.host_mid_y,
                )
            elif near_body and abs(combined.host_top - body_band_top) <= 8.0:
                combined.host_top = body_band_top
            merged_clusters.append(combined)

    # Pass 6: Compute tight padded crop bboxes (2.5pt pad, trimmed against all non-cluster chars & labels)
    # and populate char_host_top for pre-line grouping.
    pad = 2.5
    final_clusters: list[_MathCluster] = []
    for cluster in sorted(merged_clusters, key=lambda c: (c.host_top, c.bbox[0])):
        x0, y0, x1, y1 = cluster.bbox
        px0 = max(0.0, x0 - pad)
        py0 = max(0.0, y0 - pad)
        px1 = min(page_w, x1 + pad)
        py1 = min(page_h, y1 + pad)
        for ch in visible_chars:
            if id(ch) in cluster.char_ids:
                continue
            cx0, cy0, cx1, cy1 = float(ch['x0']), float(ch['top']), float(ch['x1']), float(ch['bottom'])
            if not _boxes_overlap_strict((px0, py0, px1, py1), (cx0, cy0, cx1, cy1)):
                continue
            if cx1 <= x0 + 0.5:
                px0 = max(px0, cx1 + 0.5)
            elif cx0 >= x1 - 0.5:
                px1 = min(px1, cx0 - 0.5)
            elif cy1 <= y0 + 0.5:
                py0 = max(py0, cy1 + 0.5)
            elif cy0 >= y1 - 0.5:
                py1 = min(py1, cy0 - 0.5)
        px0, py0, px1, py1 = _trim_padded_box((x0, y0, x1, y1), (px0, py0, px1, py1), protected_boxes)
        padded = (
            round(max(0.0, px0), 2),
            round(max(0.0, py0), 2),
            round(min(page_w, px1), 2),
            round(min(page_h, py1), 2),
        )
        if padded[2] <= padded[0] or padded[3] <= padded[1]:
            padded = (
                round(max(0.0, x0), 2),
                round(max(0.0, y0), 2),
                round(min(page_w, x1), 2),
                round(min(page_h, y1), 2),
            )
        if padded[2] <= padded[0] or padded[3] <= padded[1]:
            continue
        cluster.padded_bbox = padded
        final_clusters.append(cluster)
        for ch in cluster.chars:
            layout.char_host_top[id(ch)] = cluster.host_top

    layout.clusters = final_clusters
    return layout


def _math_clusters_to_issues(layout: _PageMathLayout, page, blocks, block_char_ids: dict[str, set[int]], document_id) -> list[Issue]:
    issues: list[Issue] = []
    for cluster in layout.clusters:
        if cluster.padded_bbox is None:
            continue
        block_ids = [
            b.id for b in blocks
            if block_char_ids.get(b.id, set()) & cluster.char_ids
        ]
        if not block_ids:
            block_ids = [
                b.id for b in blocks
                if b.source.bbox is not None and _boxes_overlap_strict(b.source.bbox, cluster.bbox)
            ]
        issues.append(Issue(
            code=COMPLEX_MATH_CODE,
            message=COMPLEX_MATH_MESSAGE,
            source_refs=[SourceRef(document_id=document_id, block_ids=block_ids, page=page.page_number, bbox=cluster.padded_bbox)],
        ))
    return issues


def analyze_page_math_lines(page, chars=None):
    """Return math-aware grouped lines, char_order_map, and protected label boxes for a PDF page."""
    page_chars = chars if chars is not None else page.dedupe_chars().chars
    tables = _find_page_tables(page)
    layout = _detect_page_math_layout(page, page_chars, tables)
    non_table_chars = [c for c in page_chars if not any(_inside(c, t.bbox) for t in tables)]
    lines = _group_chars_into_lines(non_table_chars, layout.char_host_top)
    return lines, layout.char_order_map, layout.protected_boxes


def _normalize_edge_text(text: str, page_number: int) -> tuple[str, bool]:
    stripped = re.sub(r'\s+', ' ', text).strip()
    had_page_num = False
    for pattern in _PAGE_NUM_PATTERNS:
        stripped, count = pattern.subn('', stripped)
        if count:
            had_page_num = True
    p = str(page_number)
    for pattern in (rf'^{p}(?:$|(?=[\s\-–—|/:]))', rf'(?:^|(?<=[\s\-–—|/:])){p}$'):
        stripped, count = re.subn(pattern, '', stripped)
        if count:
            had_page_num = True
    cleaned = re.sub(r'\s+', ' ', stripped).strip(_EDGE_SEP_CHARS)
    if cleaned and re.fullmatch(r'\d+', cleaned):
        had_page_num = True
        cleaned = ''
    return cleaned.casefold(), had_page_num


def _filter_running_edge_blocks(blocks: list[SourceBlock], page_heights: dict[int, float]) -> list[SourceBlock]:
    total_pages = len(page_heights)
    if total_pages < 3:
        return blocks
    candidates: dict[int, tuple[str, str, bool]] = {}
    seen_pages: dict[tuple[str, str], set[int]] = {}
    for idx, block in enumerate(blocks):
        page = block.source.page
        bbox = block.source.bbox
        if page is None or bbox is None or page not in page_heights:
            continue
        height = page_heights[page]
        if bbox[1] <= 0.12 * height:
            edge = 'top'
        elif bbox[3] >= 0.88 * height:
            edge = 'bottom'
        else:
            continue
        text = ''.join(r.text for r in block.runs).strip()
        if not text or _RUNNING_EDGE_EXEMPT_RE.match(text):
            continue
        normalized, had_page_num = _normalize_edge_text(text, page)
        candidates[idx] = (edge, normalized, had_page_num)
        if normalized:
            seen_pages.setdefault((edge, normalized), set()).add(page)
    drop: set[int] = set()
    for idx, (edge, normalized, had_page_num) in candidates.items():
        if not normalized:
            if had_page_num:
                drop.add(idx)
        else:
            count = len(seen_pages[(edge, normalized)])
            if count >= 3 or count * 2 >= total_pages:
                drop.add(idx)
    if not drop:
        return blocks
    filtered = [block for idx, block in enumerate(blocks) if idx not in drop]
    for order, block in enumerate(filtered):
        block.order = order
    return filtered


def read_pdf(path: Path, document_id: UUID,
             on_unit: Callable[[list[SourceBlock]], None] | None = None) -> ExtractedDocument:
    result = ExtractedDocument(document_id=document_id, suggested_title=path.stem, blocks=[], warnings=[])
    try:
        pdf = pdfplumber.open(path)
    except PDFPasswordIncorrect:
        result.warnings.append(Issue(code='pdf_encrypted', message='PDF được mã hóa; cần bản không mã hóa.'))
        return result
    except Exception as exc:
        # pdfminer has several independent syntax/parser exception hierarchies.
        encrypted = isinstance(exc.__context__, PDFPasswordIncorrect) or any(isinstance(arg, PDFPasswordIncorrect) for arg in exc.args)
        result.warnings.append(Issue(code='pdf_encrypted' if encrypted else 'pdf_corrupted',
                                     message='PDF được mã hóa; cần bản không mã hóa.' if encrypted else f'Không đọc được PDF ({type(exc).__name__}).'))
        return result
    page_heights: dict[int, float] = {}
    pdfium_doc = None
    pdfium_failed = False

    def _get_pdfium_doc():
        nonlocal pdfium_doc, pdfium_failed
        if pdfium_doc is None and not pdfium_failed:
            try:
                with _RENDER_LOCK:
                    pdfium_doc = pdfium.PdfDocument(path)
            except Exception:
                pdfium_failed = True
        return pdfium_doc

    try:
        with pdf:
            try:
                pages = pdf.pages
            except Exception as exc:
                result.warnings.append(Issue(code='pdf_corrupted', message=f'Không đọc được danh sách trang ({type(exc).__name__}).'))
                return result
            for page in pages:
                try:
                    page_heights[page.page_number] = float(page.height)
                    result.anchors.append({'kind': 'pdf_page', 'page': page.page_number, 'width': float(page.width), 'height': float(page.height)})
                    blocks, math_warnings = _page_blocks(page, document_id, len(result.blocks), pdf_path=path, get_pdfium_doc=_get_pdfium_doc)
                    result.warnings.extend(math_warnings)
                    if not page.chars and page.images:
                        result.warnings.append(Issue(code='pdf_no_text_layer', message='Trang PDF không có lớp chữ; cần OCR trước khi nhập.',
                                                     source_refs=[SourceRef(document_id=document_id, block_ids=[], page=page.page_number)]))
                except Exception as exc:
                    result.warnings.append(Issue(code='pdf_corrupted', message=f'Không đọc được trang ({type(exc).__name__}).',
                                                 source_refs=[SourceRef(document_id=document_id, block_ids=[], page=page.page_number)]))
                    break
                finally:
                    page.flush_cache()
                    page.get_textmap.cache_clear()
                result.blocks.extend(blocks)
                if on_unit is not None:
                    on_unit(blocks)
    finally:
        if pdfium_doc is not None:
            with _RENDER_LOCK:
                pdfium_doc.close()
    if len(page_heights) >= 3:
        result.blocks = _filter_running_edge_blocks(result.blocks, page_heights)
        kept_ids = {block.id for block in result.blocks}
        filtered_warnings: list[Issue] = []
        for warning in result.warnings:
            if warning.code != COMPLEX_MATH_CODE:
                filtered_warnings.append(warning)
                continue
            kept_refs = []
            for ref in warning.source_refs:
                if not ref.block_ids:
                    kept_refs.append(ref)
                else:
                    remaining = [bid for bid in ref.block_ids if bid in kept_ids]
                    if remaining:
                        kept_refs.append(ref.model_copy(update={'block_ids': remaining}))
            if kept_refs:
                filtered_warnings.append(warning.model_copy(update={'source_refs': kept_refs}))
        result.warnings = filtered_warnings
    if not result.blocks and not result.warnings:
        result.warnings.append(Issue(code='pdf_no_text_layer', message='PDF không có lớp chữ; cần OCR trước khi nhập.'))
    return result


def render_pdf_page(path: Path, page: int, max_edge: int = 1600) -> bytes:
    if page < 1 or max_edge < 1:
        raise ValueError('page and max_edge must be positive')
    with _RENDER_LOCK, pdfium.PdfDocument(path) as document:
        if page > len(document):
            raise ValueError('PDF page is outside the document')
        with closing(document[page - 1]) as pdf_page:
            scale = max_edge / max(pdf_page.get_size())
            with closing(pdf_page.render(scale=scale)) as bitmap:
                image = bitmap.to_pil()
                image.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
                output = BytesIO()
                image.save(output, format='PNG')
                image.close()
                return output.getvalue()
