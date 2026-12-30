"""Displayed PDF regions in rotated page coordinates, top-left origin, page 1-based."""
from contextlib import closing
from io import BytesIO
from math import ceil, isfinite
from pathlib import Path
from threading import Lock
import re

import pdfplumber
import pypdfium2 as pdfium

from .normalize import BoundedOutput
from .types import ImageLimits, ImageLocator, ExtractedImage, ImageExtractionResult

RENDER_LOCK = Lock()
PROTECTED = re.compile(r'^\s*(?:(?:Câu|Bài)\s*\d|\d+\s*[.)]|[A-D][.)])', re.I)
MATH_ALT_HINT = 'Công thức toán học'


def _overlap_ratio(a, b) -> float:
    ix0, iy0 = max(a[0], b[0]), max(a[1], b[1])
    ix1, iy1 = min(a[2], b[2]), min(a[3], b[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = (ix1 - ix0) * (iy1 - iy0)
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    smaller = min(area_a, area_b)
    return inter / smaller if smaller > 0 else 0.0


def math_region_key(page: int | None, bbox) -> tuple[int, tuple[float, float, float, float]] | None:
    if page is None or not bbox or len(bbox) != 4:
        return None
    try:
        return (int(page), tuple(round(float(v), 2) for v in bbox))
    except (TypeError, ValueError):
        return None


def crop_pdf_image(path: Path, page: int, bbox, limits: ImageLimits) -> ExtractedImage:
    if page < 1 or len(bbox) != 4 or not all(isfinite(v) for v in bbox):
        raise ValueError('Invalid PDF page or region')
    with RENDER_LOCK, pdfium.PdfDocument(path) as document:
        if page > len(document):
            raise ValueError('Page outside source')
        with closing(document[page - 1]) as pdf_page:
            width, height = pdf_page.get_size()
            x0, y0, x1, y1 = bbox
            if not (0 <= x0 < x1 <= width and 0 <= y0 < y1 <= height):
                raise ValueError('Region outside displayed page')
            scale = limits.pdf_dpi / 72
            if (ceil((x1 - x0) * scale) + 1) * (ceil((y1 - y0) * scale) + 1) > limits.max_pixels:
                raise ValueError('PDF region exceeds pixel limit')
            with closing(pdf_page.render(scale=scale, crop=(x0, height - y1, width - x1, y0), maybe_alpha=True)) as bitmap:
                image = bitmap.to_pil()
                try:
                    output = BoundedOutput(limits.max_bytes)
                    image.save(output, 'PNG')
                    return ExtractedImage(ImageLocator('manual', 'pdf', page=page, bbox=tuple(bbox)),
                                          output.getvalue(), image.width, image.height)
                finally:
                    image.close()


def _bounds(obj, page):
    return (max(0., float(obj['x0'])), max(0., float(obj['top'])),
            min(float(page.width), float(obj['x1'])), min(float(page.height), float(obj['bottom'])))


def _touch(a, b, margin=6):
    return a[0] <= b[2] + margin and b[0] <= a[2] + margin and a[1] <= b[3] + margin and b[1] <= a[3] + margin


def _union(a, b):
    return min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])


def _inside(inner, outer):
    return outer[0] <= inner[0] and inner[2] <= outer[2] and outer[1] <= inner[1] and inner[3] <= outer[3]


def _sort_visual_regions(regions: list[tuple]) -> list[tuple]:
    """Order raster/vector figures in reading order (top-to-bottom rows, left-to-right within a row)."""
    if len(regions) <= 1:
        return regions
    rows: list[list[tuple]] = []
    row_bounds: list[list[float]] = []
    for item in sorted(regions, key=lambda r: (r[1][1], r[1][0])):
        bbox = item[1]
        placed = False
        for idx, (ry0, ry1) in enumerate(row_bounds):
            overlap = min(ry1, bbox[3]) - max(ry0, bbox[1])
            min_h = min(ry1 - ry0, bbox[3] - bbox[1])
            if overlap > 0 and (min_h <= 0 or overlap >= min_h * 0.35):
                rows[idx].append(item)
                row_bounds[idx][0] = min(ry0, bbox[1])
                row_bounds[idx][1] = max(ry1, bbox[3])
                placed = True
                break
        if not placed:
            rows.append([item])
            row_bounds.append([bbox[1], bbox[3]])
    ordered: list[tuple] = []
    for row in rows:
        row.sort(key=lambda r: (r[1][0], r[1][1]))
        ordered.extend(row)
    return ordered


def _table_border(obj, bbox, table_bbox, cells):
    # TableFinder snaps nearby raw edges within 3pt. Require continuous actual
    # cell-edge coverage, not just containment or membership in global X/Y sets.
    tolerance = 3
    x0, y0, x1, y1 = bbox
    if not (table_bbox[0] - tolerance <= x0 <= x1 <= table_bbox[2] + tolerance
            and table_bbox[1] - tolerance <= y0 <= y1 <= table_bbox[3] + tolerance):
        return False
    kind = obj.get('object_type')
    if kind not in ('rect', 'line'):
        return False

    def on_grid(start, end, level, horizontal):
        axis, span = (1, 0) if horizontal else (0, 1)
        segments = sorted((cell[span], cell[span + 2]) for cell in cells if cell is not None
                          and any(abs(level - cell[edge]) <= tolerance for edge in (axis, axis + 2)))
        covered = start
        for low, high in segments:
            if low > covered + tolerance:
                return False
            covered = max(covered, high)
            if covered >= end - tolerance:
                return True
        return False

    if kind == 'rect':
        return (on_grid(x0, x1, y0, True) and on_grid(x0, x1, y1, True)
                and on_grid(y0, y1, x0, False) and on_grid(y0, y1, x1, False))
    return ((abs(y1 - y0) <= .5 and on_grid(x0, x1, (y0 + y1) / 2, True))
            or (abs(x1 - x0) <= .5 and on_grid(y0, y1, (x0 + x1) / 2, False)))


def _is_visible_shape(obj) -> bool:
    from app.imports.readers.pdf import _color
    kind = obj.get('object_type')
    stroked = bool(obj.get('stroke', kind == 'line')) and _color(obj.get('stroking_color')) not in (None, '#FFFFFF')
    filled = bool(obj.get('fill')) and _color(obj.get('non_stroking_color')) not in (None, '#FFFFFF')
    return stroked or filled


def _is_hollow_page_border(bbox, member_boxes, page_width: float, page_height: float) -> bool:
    gw, gh = bbox[2] - bbox[0], bbox[3] - bbox[1]
    if gw < page_width * 0.7 or gh < page_height * 0.7:
        return False
    edge_band = 12.0
    for mb in member_boxes:
        on_left = mb[2] <= bbox[0] + edge_band
        on_right = mb[0] >= bbox[2] - edge_band
        on_top = mb[3] <= bbox[1] + edge_band
        on_bottom = mb[1] >= bbox[3] - edge_band
        if not (on_left or on_right or on_top or on_bottom):
            return False
    return True


def extract_pdf_images(path: Path, document, limits: ImageLimits) -> ImageExtractionResult:
    from hashlib import sha256
    from dataclasses import replace
    from app.imports.images.association import is_standalone_figure_caption
    from app.imports.readers.pdf import _boxes_overlap_strict, protected_label_boxes
    result, total, hashes = ImageExtractionResult(), 0, set()
    math_refs_by_page: dict[int, list] = {}
    for warning in getattr(document, 'warnings', ()):
        if warning.code != 'pdf_complex_math_suspected':
            continue
        for ref in warning.source_refs or ():
            if ref.page is not None and ref.bbox is not None and len(ref.bbox) == 4:
                math_refs_by_page.setdefault(ref.page, []).append(ref)
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            try:
                result.pages.append({'page': page.page_number, 'width': float(page.width), 'height': float(page.height)})
                math_refs = math_refs_by_page.get(page.page_number, [])
                math_bboxes = [tuple(float(v) for v in ref.bbox) for ref in math_refs]
                page_chars = page.dedupe_chars().chars if math_refs else page.chars
                raster = [_bounds(image, page) for image in page.images]
                regions = [('raster', bbox, None, '') for bbox in raster]
                groups = []
                tables = [table for table in page.find_tables() if len(table.cells) >= 2]
                shapes = [*page.rects, *page.curves, *page.lines]
                if len(shapes) > 3000:
                    result.complete = False
                    result.issues.append({'code': 'pdf_vector_complexity_limit', 'page': page.page_number})
                    shapes = []
                for obj in shapes:
                    if not _is_visible_shape(obj):
                        continue
                    bbox = _bounds(obj, page)
                    if (obj.get('fill') and bbox[3] - bbox[1] <= 24 and
                            any(_inside((c['x0'], c['top'], c['x1'], c['bottom']), bbox) for c in page.chars)):
                        continue  # Text highlighting belongs to answer formatting, not image discovery.
                    if bbox[2] - bbox[0] <= 2 and bbox[3] - bbox[1] <= 2:
                        continue
                    if any(_inside(bbox, r) for r in raster):
                        continue
                    if any(_table_border(obj, bbox, table.bbox, table.cells) for table in tables):
                        continue  # Table borders are layout; keep their text and any separate image occurrences.
                    hits = [g for g in groups if _touch(g[0], bbox)]
                    members = [bbox]
                    for g in hits:
                        groups.remove(g)
                        bbox = _union(g[0], bbox)
                        members.extend(g[1])
                    groups.append((bbox, members))
                for bbox, members in groups:
                    if bbox[2] - bbox[0] < 8 or bbox[3] - bbox[1] < 8:
                        continue  # A lone underline is formatting, not a figure.
                    if _is_hollow_page_border(bbox, members, float(page.width), float(page.height)):
                        continue  # Full-page decorative border frames are not figures.
                    for block in document.blocks:
                        b = block.source.bbox
                        text = ''.join(r.text for r in block.runs).strip()
                        if (block.source.page == page.page_number and b and text and len(text) <= 80
                                and not PROTECTED.match(text) and not is_standalone_figure_caption(text)
                                and b[0] >= bbox[0] - 8 and b[2] <= bbox[2] + 8
                                and b[1] >= bbox[3] and b[1] - bbox[3] <= 20):
                            bbox = _union(bbox, b)
                    padded_vec = (max(0, bbox[0] - 3), max(0, bbox[1] - 3),
                                  min(page.width, bbox[2] + 3), min(page.height, bbox[3] + 3))
                    if any(_overlap_ratio(padded_vec, mb) >= 0.6 for mb in math_bboxes):
                        continue  # Prefer the tighter math_expression region over duplicate vector crops.
                    regions.append(('vector', padded_vec, None, ''))
                regions = _sort_visual_regions(regions)
                for math_ref, math_bbox in zip(math_refs, math_bboxes, strict=True):
                    regions.append(('math_expression', math_bbox, tuple(math_ref.block_ids), MATH_ALT_HINT))
                label_boxes = protected_label_boxes(page, page_chars) if math_refs else []
                kind_counts: dict[str, int] = {}
                for kind, bbox, block_ids, alt_hint in regions:
                    if len(result.occurrences) >= limits.max_occurrences:
                        result.complete = False
                        result.issues.append({'code': 'image_occurrence_limit', 'page': page.page_number})
                        append_pdf_math_issues(document, result)
                        return result
                    index = kind_counts.get(kind, 0)
                    kind_counts[kind] = index + 1
                    key_kind = 'math' if kind == 'math_expression' else kind
                    loc = ImageLocator(f'p{page.page_number}:{key_kind}:{index}', 'pdf',
                                       block_ids=block_ids or (), part=kind,
                                       page=page.page_number, bbox=bbox)
                    if kind == 'math_expression':
                        unsafe = any(_boxes_overlap_strict(lb, bbox) for lb in label_boxes)
                    else:
                        blocks = [b for b in document.blocks if b.source.page == loc.page and b.source.bbox]
                        unsafe = any(_touch(b.source.bbox, bbox, margin=0) and PROTECTED.match(''.join(r.text for r in b.runs)) for b in blocks)
                    try:
                        if not page.chars and raster:
                            raise ValueError('pdf_scan_requires_ocr')
                        if unsafe:
                            raise ValueError('pdf_region_contains_question_text')
                        image = crop_pdf_image(path, loc.page, bbox, limits)
                        digest = sha256(image.png).digest()
                        if digest not in hashes:
                            if total + len(image.png) > limits.max_total_bytes:
                                raise ValueError('image_total_bytes_limit')
                            hashes.add(digest)
                            total += len(image.png)
                        result.occurrences.append(replace(image, locator=loc, alt_hint=alt_hint))
                    except ValueError as exc:
                        result.complete = False
                        result.occurrences.append(ExtractedImage(loc, alt_hint=alt_hint, error_code=str(exc)))
                        result.issues.append({'code': str(exc), 'locator': loc.to_dict()})
            except Exception as exc:
                result.complete = False
                result.issues.append({'code': 'pdf_image_page_error', 'page': page.page_number, 'type': type(exc).__name__})
            finally:
                page.flush_cache()
                page.get_textmap.cache_clear()
    append_pdf_math_issues(document, result)
    return result


def load_pdf_chars_by_page(path: Path, pages: set[int]) -> dict[int, tuple]:
    """Load deduped chars, page width, protected labels, and math-aware lines for selected 1-based pages."""
    from app.imports.readers.pdf import analyze_page_math_lines
    if not pages:
        return {}
    data: dict[int, tuple] = {}
    with pdfplumber.open(path) as pdf:
        for page_num in sorted(pages):
            if 1 <= page_num <= len(pdf.pages):
                page = pdf.pages[page_num - 1]
                try:
                    chars = page.dedupe_chars().chars
                    lines, char_order_map, labels = analyze_page_math_lines(page, chars)
                    data[page_num] = (float(page.width), chars, labels, lines, char_order_map)
                finally:
                    page.flush_cache()
                    page.get_textmap.cache_clear()
    return data


def _char_center_inside(char, bbox) -> bool:
    cx = (float(char['x0']) + float(char['x1'])) / 2
    cy = (float(char['top']) + float(char['bottom'])) / 2
    return bbox[0] <= cx <= bbox[2] and bbox[1] <= cy <= bbox[3]


def _choice_marker_spans_on_line(line_chars, page_width: float, char_order_key=None) -> list[tuple[str, float, float]]:
    """Return (label, x0, x1) horizontal cells for A-D choice markers on a single PDF line."""
    from app.imports.readers.pdf import _line_text_with_char_spans
    text, spans = _line_text_with_char_spans(line_chars, char_order_key=char_order_key)
    markers = list(re.finditer(r'(?<!\S)(?:\(([A-D])\)|([A-D])[.)])(?=\s|$)', text))
    if not markers:
        return []
    result: list[tuple[str, float, float]] = []
    positions: list[tuple[str, float]] = []
    for m in markers:
        label = (m.group(1) or m.group(2)).upper()
        hit = [ch for ch, s, e in spans if e > m.start() and s < m.end()]
        if hit:
            positions.append((label, min(float(ch['x0']) for ch in hit)))
    for i, (label, x0) in enumerate(positions):
        x1 = positions[i + 1][1] if i + 1 < len(positions) else page_width
        result.append((label, x0, x1))
    return result


def _split_runs_lines(runs):
    from app.imports.parser import slice_runs
    full = ''.join(r.text for r in runs)
    lines = []
    offset = 0
    for raw in full.splitlines(keepends=True) or ['']:
        content = raw.rstrip('\r\n')
        lines.append((content, slice_runs(runs, offset, offset + len(content))))
        offset += len(raw)
    return lines


def _collapse_line_runs(runs):
    cleaned = []
    for run in runs:
        if not run.text:
            continue
        text = re.sub(r'[ \t]{2,}', ' ', run.text)
        if cleaned and cleaned[-1].text.endswith(' ') and text.startswith(' '):
            text = text[1:]
        if not text:
            continue
        if cleaned and cleaned[-1].model_dump(exclude={'text'}) == run.model_dump(exclude={'text'}):
            cleaned[-1] = cleaned[-1].model_copy(update={'text': cleaned[-1].text + text})
        else:
            cleaned.append(run.model_copy(update={'text': text}))
    while cleaned and cleaned[0].text.startswith((' ', '\t')):
        trimmed = cleaned[0].text.lstrip(' \t')
        if trimmed:
            cleaned[0] = cleaned[0].model_copy(update={'text': trimmed})
            break
        cleaned.pop(0)
    while cleaned and cleaned[-1].text.endswith((' ', '\t')):
        trimmed = cleaned[-1].text.rstrip(' \t')
        if trimmed:
            cleaned[-1] = cleaned[-1].model_copy(update={'text': trimmed})
            break
        cleaned.pop()
    return cleaned


_NO_SPACE_BEFORE_TOKEN = frozenset(' \t([{')
_NO_SPACE_AFTER_TOKEN = frozenset(' \t.,;:!?)]}')


def clean_math_runs_from_pdf(
    runs,
    page_data_by_num,
    source_refs,
    math_regions: list[tuple],
    *,
    choice_label: str | None = None,
):
    """Replace characters inside applied math_expression bboxes with inline [[img:<asset_id>]] tokens.

    Protected label characters and ordinary Vietnamese prose are always preserved.
    """
    from app.imports.parser import slice_runs
    from app.imports.readers.pdf import _boxes_overlap_strict, _line_text_with_char_spans
    from app.imports.schemas import TextRun
    if not runs or not math_regions or not page_data_by_num:
        return runs

    regions_by_page: dict[int, list[tuple[tuple[float, float, float, float], str | None]]] = {}
    for entry in math_regions:
        if len(entry) == 3:
            page_num, bbox, asset_id = entry
        else:
            page_num, bbox = entry
            asset_id = None
        regions_by_page.setdefault(int(page_num), []).append((tuple(float(v) for v in bbox), str(asset_id) if asset_id else None))
    for page_num in regions_by_page:
        regions_by_page[page_num].sort(key=lambda item: (item[0][1], item[0][0]))

    pdf_lines = []
    ref_pages = {r.get('page') for r in (source_refs or []) if isinstance(r, dict) and r.get('page') is not None}
    ref_bboxes_by_page: dict[int, list[tuple[float, float, float, float]]] = {}
    for r in (source_refs or []):
        if isinstance(r, dict) and r.get('page') is not None and r.get('bbox') and len(r['bbox']) == 4:
            ref_bboxes_by_page.setdefault(int(r['page']), []).append(tuple(float(v) for v in r['bbox']))

    for page_num, page_regions in regions_by_page.items():
        if page_num not in page_data_by_num:
            continue
        if ref_pages and page_num not in ref_pages:
            continue
        page_width, _, label_boxes, grouped_lines, char_order_map = page_data_by_num[page_num]
        order_key = (lambda c: char_order_map.get(id(c), (float(c['x0']), 0, float(c['x0'])))) if char_order_map else None
        ref_bboxes = ref_bboxes_by_page.get(page_num, [])
        for line_chars in grouped_lines:
            lx0 = min(float(c['x0']) for c in line_chars)
            ly0 = min(float(c['top']) for c in line_chars)
            lx1 = max(float(c['x1']) for c in line_chars)
            ly1 = max(float(c['bottom']) for c in line_chars)
            line_box = (lx0, ly0, lx1, ly1)
            if not any(_boxes_overlap_strict(line_box, mb) for mb, _ in page_regions):
                continue
            if ref_bboxes and not any(_boxes_overlap_strict(line_box, rb) for rb in ref_bboxes):
                continue
            scoped = line_chars
            if choice_label:
                cells = _choice_marker_spans_on_line(line_chars, page_width, char_order_key=order_key)
                if cells:
                    matched_cell = next((c for c in cells if c[0] == choice_label), None)
                    if matched_cell is not None:
                        _, cx0, cx1 = matched_cell
                        scoped_chars = [
                            c for c in line_chars
                            if cx0 - 1.0 <= (float(c['x0']) + float(c['x1'])) / 2 <= cx1 + 1.0
                        ]
                        if scoped_chars:
                            scoped = scoped_chars
            line_text, spans = _line_text_with_char_spans(scoped, char_order_key=order_key)
            owner_mask: list[str | None] = [None] * len(line_text)
            dropped_any = False
            for ch, s, e in spans:
                is_protected = any(
                    lb[0] <= (float(ch['x0']) + float(ch['x1'])) / 2 <= lb[2]
                    and lb[1] <= (float(ch['top']) + float(ch['bottom'])) / 2 <= lb[3]
                    for lb in label_boxes
                )
                if is_protected:
                    continue
                hit_owner = None
                for mb, aid in page_regions:
                    if _char_center_inside(ch, mb):
                        hit_owner = aid if aid is not None else '__drop__'
                        break
                if hit_owner is not None:
                    for idx in range(s, e):
                        owner_mask[idx] = hit_owner
                    dropped_any = True
            if dropped_any:
                # Assign whitespace strictly between characters of the same math region to that region.
                for idx, ch in enumerate(line_text):
                    if ch.isspace() and owner_mask[idx] is None:
                        prev_owner = next((owner_mask[k] for k in range(idx - 1, -1, -1) if not line_text[k].isspace()), None)
                        next_owner = next((owner_mask[k] for k in range(idx + 1, len(line_text)) if not line_text[k].isspace()), None)
                        if prev_owner is not None and prev_owner == next_owner:
                            owner_mask[idx] = prev_owner
                pdf_lines.append((line_text, owner_mask))

    if not pdf_lines:
        return runs

    def _norm(s: str) -> str:
        return re.sub(r'\s+', ' ', s).strip()

    emitted_assets: set[str] = set()

    def _rebuild_from_owners(line_runs, content: str, content_owners: list[str | None]) -> list[TextRun]:
        rebuilt: list[TextRun] = []
        i = 0
        n = len(content_owners)
        while i < n:
            owner = content_owners[i]
            j = i + 1
            while j < n and content_owners[j] == owner:
                j += 1
            if owner is None:
                piece = slice_runs(line_runs, i, j)
                if piece:
                    if rebuilt and rebuilt[-1].text.endswith(']]'):
                        first_ch = piece[0].text[0]
                        if first_ch not in _NO_SPACE_AFTER_TOKEN:
                            rebuilt.append(TextRun(text=' '))
                    elif rebuilt and not rebuilt[-1].text.endswith((' ', '\t')) and not piece[0].text.startswith((' ', '\t')):
                        if piece[0].text[0] not in _NO_SPACE_AFTER_TOKEN:
                            rebuilt.append(TextRun(text=' '))
                    rebuilt.extend(piece)
            elif owner != '__drop__' and owner not in emitted_assets:
                if rebuilt and not rebuilt[-1].text[-1] in _NO_SPACE_BEFORE_TOKEN:
                    rebuilt.append(TextRun(text=' '))
                rebuilt.append(TextRun(text=f'[[img:{owner}]]'))
                emitted_assets.add(owner)
            i = j
        return _collapse_line_runs(rebuilt)

    kept_lines: list[list[TextRun]] = []
    for content, line_runs in _split_runs_lines(runs):
        stripped = content.strip()
        if not stripped:
            continue
        matched = None
        for pdf_text, owner_mask in pdf_lines:
            pos = pdf_text.find(stripped)
            if pos >= 0:
                matched = (pdf_text, owner_mask, pos, pos + len(stripped))
                break
        if matched is None:
            norm_stripped = _norm(stripped)
            for pdf_text, owner_mask in pdf_lines:
                raw_indices = []
                norm_chars = []
                in_space = False
                for idx, ch in enumerate(pdf_text):
                    if ch.isspace():
                        if norm_chars and not in_space:
                            norm_chars.append(' ')
                            raw_indices.append(idx)
                            in_space = True
                    else:
                        norm_chars.append(ch)
                        raw_indices.append(idx)
                        in_space = False
                while norm_chars and norm_chars[-1] == ' ':
                    norm_chars.pop()
                    raw_indices.pop()
                norm_pdf = ''.join(norm_chars)
                npos = norm_pdf.find(norm_stripped)
                if npos >= 0:
                    rs = raw_indices[npos]
                    re_end = raw_indices[npos + len(norm_stripped) - 1] + 1
                    matched = (pdf_text, owner_mask, rs, re_end)
                    break
        if matched is None:
            kept_lines.append(line_runs)
            continue

        pdf_text, owner_mask, start, end = matched
        sub_owner = owner_mask[start:end]
        if all(o is None for o in sub_owner):
            kept_lines.append(line_runs)
            continue
        content_lead = len(content) - len(content.lstrip())
        sub_text = pdf_text[start:end]
        if sub_text == stripped:
            content_owners: list[str | None] = [None] * len(content)
            for offset_i, o in enumerate(sub_owner):
                content_owners[content_lead + offset_i] = o
            rebuilt = _rebuild_from_owners(line_runs, content, content_owners)
            if rebuilt:
                kept_lines.append(rebuilt)
        else:
            content_nonspace = [idx for idx, ch in enumerate(content) if not ch.isspace()]
            sub_nonspace = [(idx, sub_owner[idx]) for idx, ch in enumerate(sub_text) if not ch.isspace()]
            if len(content_nonspace) == len(sub_nonspace):
                content_owners = [None] * len(content)
                for c_idx, (_, o) in zip(content_nonspace, sub_nonspace):
                    content_owners[c_idx] = o
                for idx, ch in enumerate(content):
                    if ch.isspace():
                        prev_o = next((content_owners[k] for k in range(idx - 1, -1, -1) if not content[k].isspace()), None)
                        next_o = next((content_owners[k] for k in range(idx + 1, len(content)) if not content[k].isspace()), None)
                        if prev_o is not None and prev_o == next_o:
                            content_owners[idx] = prev_o
                        elif prev_o is not None and next_o is None and all(content_owners[k] is not None or content[k].isspace() for k in range(idx)):
                            content_owners[idx] = prev_o
                rebuilt = _rebuild_from_owners(line_runs, content, content_owners)
                if rebuilt:
                    kept_lines.append(rebuilt)
            else:
                kept_lines.append(line_runs)

    out = []
    for line_runs in kept_lines:
        if out:
            out.append(TextRun(text='\n'))
        out.extend(line_runs)
    return out


def append_pdf_math_issues(document, result: ImageExtractionResult) -> None:
    seen_pages = {p.get('page') for p in result.pages}
    for anchor in getattr(document, 'anchors', ()):
        if anchor.get('kind') == 'pdf_page' and anchor.get('page') not in seen_pages:
            result.pages.append({
                'page': anchor['page'],
                'width': float(anchor['width']),
                'height': float(anchor['height']),
            })
            seen_pages.add(anchor['page'])
    result.pages.sort(key=lambda p: p.get('page', 0))
    for warning in getattr(document, 'warnings', ()):
        if warning.code != 'pdf_complex_math_suspected':
            continue
        refs = warning.source_refs or [None]
        for ref in refs:
            locator = (
                {
                    'page': ref.page,
                    'bbox': list(ref.bbox) if ref.bbox is not None else None,
                    'block_ids': list(ref.block_ids),
                }
                if ref is not None
                else {}
            )
            entry = {'code': warning.code, 'message': warning.message, 'locator': locator}
            if entry not in result.issues:
                result.issues.append(entry)


def exclude_figure_text(document, result=None, *, excluded_block_ids=()):
    """Only isolated successfully rendered vector regions own their interior labels."""
    regions = [o.locator for o in result.occurrences if o.png and o.locator.part == 'vector'] if result else []
    indices, index = {}, 0
    for block in sorted(document.blocks, key=lambda b: b.order):
        indices[block.id] = document.source_block_indices.get(block.id, index)
        index = indices[block.id] + (1 if block.kind == 'table_row' and block.cells else len(''.join(r.text for r in block.runs).splitlines(keepends=True) or ['']))
    blocks = [b for b in document.blocks if b.id not in excluded_block_ids and not any(
        b.source.page == loc.page and b.source.bbox and _inside(b.source.bbox, loc.bbox) for loc in regions)]
    return document.model_copy(update={'blocks': blocks, 'source_block_indices': indices})
