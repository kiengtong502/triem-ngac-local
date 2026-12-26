"""Conservative evidence-based suggestions; never mutates question references."""
from collections import Counter
from dataclasses import replace
import re

from .types import ImageExtractionResult, ImageSuggestion, ImageTarget

_CAPTION_MAX_LEN = 40
_CAPTION_PREFIX_MAX_LEN = 24
_HS = r'[^\S\r\n]'
_CAPTION_BLOCKLIST_RE = re.compile(
    r'^(?:'
    rf'(?:Câu|Bài|Phần|Chương|Mục|Đáp{_HS}+án|Lời{_HS}+giải|Hướng{_HS}+dẫn|Trang|Điểm|Chọn|Số)(?=$|{_HS}|[:.])'
    rf'|[A-D]{_HS}*[.):](?=$|{_HS})'
    r')',
    re.IGNORECASE,
)
_CAPTION_KNOWN_PREFIX = (
    r'(?:'
    rf'Hình{_HS}+minh{_HS}+họa|Hình{_HS}+(?:ảnh|vẽ)|Hình'
    r'|Figure|Fig\.?'
    rf'|Biểu{_HS}+đồ|Đồ{_HS}+thị|Sơ{_HS}+đồ|Lược{_HS}+đồ|Bản{_HS}+đồ'
    rf'|Biển{_HS}+báo|Biển'
    rf'|Thí{_HS}+nghiệm|Cấu{_HS}+trúc|Mô{_HS}+hình'
    r'|Ảnh|Bảng|Mẫu|Vật|Khối|Mạch|Tranh|Tấm|Cốc|Ống|Bình'
    r')'
)
_CAPTION_NUM_SUFFIX = r'\d+[a-zA-Z]?(?:\.\d+[a-zA-Z]?)?'
_CAPTION_ROMAN_SUFFIX = r'(?-i:III|II|IV|I|V)'
_CAPTION_ALPHA_SUFFIX = r'[a-zA-Z]'
_CAPTION_KNOWN_BODY = (
    rf'(?P<k_prefix>{_CAPTION_KNOWN_PREFIX})'
    rf'(?:{_HS}*{_CAPTION_NUM_SUFFIX}|{_HS}+(?:{_CAPTION_ROMAN_SUFFIX}|{_CAPTION_ALPHA_SUFFIX}))'
    rf'(?:{_HS}*[:.])?'
)
_CAPTION_GENERAL_PREFIX = rf'[^\W\d_]{{2,}}(?:{_HS}+[^\W\d_]{{2,}})?'
_CAPTION_GENERAL_BODY = (
    rf'(?P<g_prefix>{_CAPTION_GENERAL_PREFIX})'
    rf'{_HS}+(?:{_CAPTION_NUM_SUFFIX}|{_CAPTION_ROMAN_SUFFIX}|{_CAPTION_ALPHA_SUFFIX})'
    rf'(?:{_HS}*[:.])?'
)
_CAPTION_SINGLE_RE = re.compile(
    rf'^(?:{_CAPTION_KNOWN_BODY}|{_CAPTION_GENERAL_BODY})$',
    re.IGNORECASE,
)
_CAPTION_TOKEN_RE = re.compile(
    rf'(?:(?<=^)|(?<={_HS}))(?:{_CAPTION_KNOWN_BODY}|{_CAPTION_GENERAL_BODY})(?=$|{_HS})',
    re.IGNORECASE,
)
_STEM_CAPTION_REASONS = frozenset({'inline_stem', 'page_continuation', 'shared_context', 'table_cell'})
_PDF_CAPTION_MAX_V_GAP = 110.0


def normalize_caption_label(raw: str) -> str:
    label = re.sub(r'\s+', ' ', (raw or '').strip())
    return re.sub(r'\s*[:.]\s*$', '', label).strip()


def _is_valid_caption_match(match: re.Match[str]) -> bool:
    token = match.group(0).strip()
    if not token or len(token) > _CAPTION_MAX_LEN:
        return False
    if _CAPTION_BLOCKLIST_RE.match(token):
        return False
    g_prefix = match.group('g_prefix')
    if g_prefix is not None and len(g_prefix.strip()) > _CAPTION_PREFIX_MAX_LEN:
        return False
    return True


def extract_standalone_captions(text: str) -> list[tuple[str, int, int]]:
    """Return [(clean_label, start, end)] only if the entire line consists of standalone caption labels."""
    stripped = text.strip()
    if not stripped:
        return []
    if len(stripped) <= _CAPTION_MAX_LEN:
        single = _CAPTION_SINGLE_RE.fullmatch(stripped)
        if single and _is_valid_caption_match(single):
            lead = len(text) - len(text.lstrip())
            return [(normalize_caption_label(stripped), lead, lead + len(stripped))]
    matches = list(_CAPTION_TOKEN_RE.finditer(text))
    if len(matches) < 2:
        return []
    if text[:matches[0].start()].strip() or text[matches[-1].end():].strip():
        return []
    for prev, nxt in zip(matches, matches[1:]):
        if prev.end() >= nxt.start() or text[prev.end():nxt.start()].strip():
            return []
    results: list[tuple[str, int, int]] = []
    for m in matches:
        if not _is_valid_caption_match(m):
            return []
        token = m.group(0).strip()
        results.append((normalize_caption_label(token), m.start(), m.end()))
    return results


def is_standalone_figure_caption(text: str) -> bool:
    lines = [line for line in (text or '').splitlines() if line.strip()]
    return bool(lines) and all(extract_standalone_captions(line) for line in lines)


def strip_matched_captions_from_runs(runs, labels: list[str]):
    """Remove only matched standalone caption lines/tokens from stem runs, preserving natural prose."""
    from app.imports.images.pdf import _collapse_line_runs, _split_runs_lines
    from app.imports.parser import slice_runs
    from app.imports.schemas import TextRun

    if not runs or not labels:
        return runs
    remaining = Counter(normalize_caption_label(lbl).casefold() for lbl in labels if (lbl or '').strip())
    if not remaining:
        return runs

    lines = _split_runs_lines(runs)
    kept_reversed: list[list[TextRun]] = []
    for content, line_runs in reversed(lines):
        captions = extract_standalone_captions(content)
        if not captions:
            kept_reversed.append(line_runs)
            continue
        matched_spans: list[tuple[int, int]] = []
        for label, start, end in reversed(captions):
            key = label.casefold()
            if remaining[key] > 0:
                remaining[key] -= 1
                matched_spans.append((start, end))
        if not matched_spans:
            kept_reversed.append(line_runs)
            continue
        if len(matched_spans) == len(captions):
            continue
        matched_spans.sort()
        rebuilt: list[TextRun] = []
        cursor = 0
        for s, e in matched_spans:
            if cursor < s:
                rebuilt.extend(slice_runs(line_runs, cursor, s))
            cursor = e
        if cursor < len(content):
            rebuilt.extend(slice_runs(line_runs, cursor, len(content)))
        collapsed = _collapse_line_runs(rebuilt)
        if collapsed:
            kept_reversed.append(collapsed)

    kept_lines = list(reversed(kept_reversed))
    out: list[TextRun] = []
    for line_runs in kept_lines:
        if out:
            out.append(TextRun(text='\n'))
        out.extend(line_runs)
    return out


def _pdf_multi_caption_boxes(
    block,
    line_text: str,
    captions: list[tuple[str, int, int]],
    page_chars_cache: dict[int, list[dict]],
    pdf_path,
) -> list[tuple[str, tuple[float, float, float, float]]]:
    bbox = tuple(float(v) for v in block.source.bbox)
    bx0, by0, bx1, by1 = bbox
    page_num = block.source.page
    if pdf_path is not None and page_num is not None:
        if page_num not in page_chars_cache:
            try:
                import pdfplumber
                with pdfplumber.open(pdf_path) as pdf:
                    if 1 <= page_num <= len(pdf.pages):
                        page = pdf.pages[page_num - 1]
                        try:
                            page_chars_cache[page_num] = list(page.dedupe_chars().chars)
                        finally:
                            page.flush_cache()
                            page.get_textmap.cache_clear()
                    else:
                        page_chars_cache[page_num] = []
            except Exception:
                page_chars_cache[page_num] = []
        chars = [
            c for c in page_chars_cache.get(page_num, ())
            if bx0 - 2.0 <= (float(c['x0']) + float(c['x1'])) / 2.0 <= bx1 + 2.0
            and by0 - 2.0 <= (float(c['top']) + float(c['bottom'])) / 2.0 <= by1 + 2.0
        ]
        if chars:
            from app.imports.readers.pdf import _line_text_with_char_spans
            pdf_line, spans = _line_text_with_char_spans(chars)
            pdf_captions = extract_standalone_captions(pdf_line)
            if len(pdf_captions) == len(captions):
                exact: list[tuple[str, tuple[float, float, float, float]]] = []
                for label, s, e in pdf_captions:
                    hit = [ch for ch, cs, ce in spans if ce > s and cs < e]
                    if hit:
                        exact.append((
                            label,
                            (
                                min(float(ch['x0']) for ch in hit),
                                min(float(ch['top']) for ch in hit),
                                max(float(ch['x1']) for ch in hit),
                                max(float(ch['bottom']) for ch in hit),
                            ),
                        ))
                if len(exact) == len(captions):
                    return exact
    total_len = max(1, len(line_text))
    width = max(1.0, bx1 - bx0)
    return [
        (label, (bx0 + width * (s / total_len), by0, bx0 + width * (e / total_len), by1))
        for label, s, e in captions
    ]


def _match_pdf_captions(
    candidates: list[tuple[str, tuple[float, float, float, float], str]],
    occurrences: list[tuple[int, object]],
) -> list[tuple[int, str, str]]:
    """Greedy 1-to-1 nearest matching between PDF caption bboxes and image bboxes."""
    edges: list[tuple[tuple, int, int]] = []
    for c_idx, (label, cb, _bid) in enumerate(candidates):
        cx0, cy0, cx1, cy1 = cb
        ccx = (cx0 + cx1) / 2.0
        for o_idx, (_occ_i, occ) in enumerate(occurrences):
            ib = occ.locator.bbox
            if not ib or len(ib) != 4:
                continue
            ix0, iy0, ix1, iy1 = (float(v) for v in ib)
            if cy1 <= iy0:
                v_gap = iy0 - cy1
            elif cy0 >= iy1:
                v_gap = cy0 - iy1
            else:
                v_overlap = min(iy1, cy1) - max(iy0, cy0)
                if v_overlap > 8.0:
                    continue
                v_gap = 0.0
            if v_gap > _PDF_CAPTION_MAX_V_GAP:
                continue
            h_gap = 0.0 if (cx0 <= ix1 and cx1 >= ix0) else max(cx0 - ix1, ix0 - cx1)
            img_w = max(1.0, ix1 - ix0)
            h_center_dist = abs(ccx - (ix0 + ix1) / 2.0)
            if h_gap > max(72.0, img_w * 0.6) or h_center_dist > max(140.0, img_w * 0.85):
                continue
            score = (
                0 if h_gap == 0.0 else 1,
                round(v_gap + h_gap * 1.5 + h_center_dist * 0.35, 2),
                round(cy0, 2),
                round(cx0, 2),
                round(iy0, 2),
                round(ix0, 2),
            )
            edges.append((score, c_idx, o_idx))
    edges.sort(key=lambda item: item[0])
    used_c: set[int] = set()
    used_o: set[int] = set()
    matches: list[tuple[int, str, str]] = []
    for _score, c_idx, o_idx in edges:
        if c_idx in used_c or o_idx in used_o:
            continue
        used_c.add(c_idx)
        used_o.add(o_idx)
        label, _cb, bid = candidates[c_idx]
        occ_i = occurrences[o_idx][0]
        matches.append((occ_i, label, bid))
    return matches


def apply_image_captions(document, parsed, result, suggestions, *, pdf_path=None):
    """Attach nearby standalone figure captions to empty alt_hint and report matched stem removals."""
    if not result.occurrences or not suggestions or not parsed.questions:
        return result, {}

    blocks_by_id = {b.id: b for b in document.blocks}
    block_by_order = {b.order: b for b in document.blocks}
    questions_by_id = {q.id: q for q in parsed.questions}
    suggestions_by_key = {s.source_key: s for s in suggestions}
    exp_bids, _ = _explanation_block_ids_by_question(document, parsed)

    # Group eligible non-math stem occurrences with empty alt_hint by owning question.
    occ_by_q: dict[object, list[tuple[int, object]]] = {}
    for occ_idx, occ in enumerate(result.occurrences):
        if occ.error_code or (occ.alt_hint or '').strip():
            continue
        loc = occ.locator
        if loc.part == 'math_expression':
            continue
        suggestion = suggestions_by_key.get(loc.source_key)
        if not suggestion or suggestion.reason not in _STEM_CAPTION_REASONS or not suggestion.targets:
            continue
        if any(t.choice_id is not None for t in suggestion.targets):
            continue
        owner_id = suggestion.targets[0].question_id
        if owner_id not in questions_by_id:
            continue
        occ_by_q.setdefault(owner_id, []).append((occ_idx, occ))

    if not occ_by_q:
        return result, {}

    updated_occurrences = list(result.occurrences)
    removals_by_q: dict[object, list[tuple[str, str]]] = {}
    page_chars_cache: dict[int, list[dict]] = {}

    docx_anchors_by_key = {
        a.get('source_key'): a for a in document.anchors if a.get('kind') == 'docx'
    }
    docx_image_block_ids = {
        bid for a in document.anchors if a.get('kind') == 'docx' for bid in a.get('block_ids', ())
    }
    docx_table_block_ids = {
        bid for a in document.anchors if a.get('kind') == 'docx' for bid in a.get('cell_block_ids', ())
    }

    for q_id, q_occs in occ_by_q.items():
        q = questions_by_id[q_id]
        q_bids = {bid for r in q.source_refs for bid in r.block_ids}
        choice_bids = {bid for c in q.choices for r in c.source_refs for bid in r.block_ids}
        stem_bids = q_bids - choice_bids - exp_bids

        pdf_by_page: dict[int, list[tuple[int, object]]] = {}
        docx_occs: list[tuple[int, object]] = []
        for occ_idx, occ in q_occs:
            if occ.locator.kind == 'pdf' and occ.locator.page is not None and occ.locator.bbox:
                pdf_by_page.setdefault(int(occ.locator.page), []).append((occ_idx, occ))
            elif occ.locator.kind == 'docx':
                docx_occs.append((occ_idx, occ))

        # PDF caption matching per page
        for page_num, page_occs in pdf_by_page.items():
            candidates: list[tuple[str, tuple[float, float, float, float], str]] = []
            stem_page_blocks = sorted(
                (
                    blocks_by_id[bid] for bid in stem_bids
                    if bid in blocks_by_id
                    and blocks_by_id[bid].source.page == page_num
                    and blocks_by_id[bid].source.bbox
                ),
                key=lambda b: b.order,
            )
            for block in stem_page_blocks:
                text = ''.join(r.text for r in block.runs)
                if block.kind == 'table_row' and block.cells:
                    cell_captions = [
                        (ci, extract_standalone_captions(cell.strip()))
                        for ci, cell in enumerate(block.cells)
                        if cell and cell.strip()
                    ]
                    if cell_captions and all(len(caps) == 1 for _, caps in cell_captions):
                        bx0, by0, bx1, by1 = (float(v) for v in block.source.bbox)
                        col_w = max(1.0, (bx1 - bx0) / max(1, len(block.cells)))
                        for ci, caps in cell_captions:
                            label = caps[0][0]
                            candidates.append((label, (bx0 + ci * col_w, by0, bx0 + (ci + 1) * col_w, by1), block.id))
                        continue
                lines = [ln for ln in text.splitlines() if ln.strip()]
                if len(lines) != 1:
                    continue
                captions = extract_standalone_captions(lines[0])
                if not captions:
                    continue
                if len(captions) == 1:
                    candidates.append((captions[0][0], tuple(float(v) for v in block.source.bbox), block.id))
                else:
                    for label, sub_box in _pdf_multi_caption_boxes(
                        block, lines[0], captions, page_chars_cache, pdf_path,
                    ):
                        candidates.append((label, sub_box, block.id))

            if candidates:
                for occ_idx, label, _bid in _match_pdf_captions(candidates, page_occs):
                    occ = updated_occurrences[occ_idx]
                    updated_occurrences[occ_idx] = replace(occ, alt_hint=label)
                    removals_by_q.setdefault(q_id, []).append((occ.locator.source_key, label))

        # DOCX caption matching (same paragraph, same table cell, adjacent table-column cell, or adjacent stem paragraph)
        if docx_occs:
            used_docx_bids: set[str] = set()
            for occ_idx, occ in docx_occs:
                loc = occ.locator
                anchor = docx_anchors_by_key.get(loc.source_key, {})
                occ_bid = loc.block_ids[0] if len(loc.block_ids) == 1 else None
                occ_block = blocks_by_id.get(occ_bid) if occ_bid else None
                occ_order = occ_block.order if occ_block else None

                matched: tuple[str, str] | None = None

                # 1. Same paragraph text is a standalone single caption
                if occ_bid and occ_bid in stem_bids and occ_bid not in used_docx_bids and occ_block is not None:
                    caps = extract_standalone_captions(''.join(r.text for r in occ_block.runs))
                    if len(caps) == 1:
                        matched = (caps[0][0], occ_bid)

                # 2. Same table cell
                if matched is None and anchor.get('cell_block_ids'):
                    cell_cands = []
                    for bid in anchor['cell_block_ids']:
                        if bid not in stem_bids or bid in used_docx_bids:
                            continue
                        if bid in docx_image_block_ids and bid != occ_bid:
                            continue
                        blk = blocks_by_id.get(bid)
                        if not blk:
                            continue
                        caps = extract_standalone_captions(''.join(r.text for r in blk.runs))
                        if len(caps) == 1:
                            dist = abs(blk.order - occ_order) if occ_order is not None else 0
                            cell_cands.append((dist, blk.order, caps[0][0], bid))
                    if cell_cands:
                        cell_cands.sort()
                        matched = (cell_cands[0][2], cell_cands[0][3])

                # 3. Adjacent row in same table column
                if matched is None and anchor.get('col_adjacent_block_ids'):
                    col_cands = []
                    for bid in anchor['col_adjacent_block_ids']:
                        if bid not in stem_bids or bid in used_docx_bids or bid in docx_image_block_ids:
                            continue
                        blk = blocks_by_id.get(bid)
                        if not blk:
                            continue
                        caps = extract_standalone_captions(''.join(r.text for r in blk.runs))
                        if len(caps) == 1:
                            dist = abs(blk.order - occ_order) if occ_order is not None else 0
                            col_cands.append((dist, blk.order, caps[0][0], bid))
                    if col_cands:
                        col_cands.sort()
                        matched = (col_cands[0][2], col_cands[0][3])

                # 4. Immediately adjacent non-table stem paragraph
                if matched is None and not loc.cell_path and occ_order is not None:
                    for neighbor_order in (occ_order - 1, occ_order + 1):
                        blk = block_by_order.get(neighbor_order)
                        if (not blk or blk.id not in stem_bids or blk.id in used_docx_bids
                                or blk.id in docx_image_block_ids or blk.id in docx_table_block_ids):
                            continue
                        caps = extract_standalone_captions(''.join(r.text for r in blk.runs))
                        if len(caps) == 1:
                            matched = (caps[0][0], blk.id)
                            break

                if matched is not None:
                    label, bid = matched
                    used_docx_bids.add(bid)
                    updated_occurrences[occ_idx] = replace(occ, alt_hint=label)
                    removals_by_q.setdefault(q_id, []).append((loc.source_key, label))

    if not removals_by_q:
        return result, {}
    return replace(result, occurrences=updated_occurrences), removals_by_q


def suggest_image_targets(document, parsed, result, *, pdf_path=None):
    from app.imports.parser import image_choice_markers
    blocks = {b.id: b for b in document.blocks}
    math_pages = {
        occ.locator.page for occ in result.occurrences
        if occ.locator.kind == 'pdf' and occ.locator.part == 'math_expression'
        and not occ.error_code and occ.locator.page is not None
    }
    page_data = {}
    if pdf_path is not None and math_pages:
        from app.imports.images.pdf import load_pdf_chars_by_page
        try:
            page_data = load_pdf_chars_by_page(pdf_path, math_pages)
        except Exception:
            page_data = {}
    suggestions = []
    for occurrence in result.occurrences:
        loc = occurrence.locator
        reason, targets = 'ambiguous', []
        if loc.kind == 'docx' and ('/header' in loc.part or '/footer' in loc.part):
            reason = 'decorative'
        elif loc.kind == 'pdf' and loc.part == 'math_expression' and not occurrence.error_code:
            targets, reason = _pdf_math_target(document, parsed, loc, page_data)
        elif loc.kind == 'pdf' and not occurrence.error_code:
            targets, reason = _pdf_target(document, parsed, loc)
        elif not loc.floating and not occurrence.error_code:
            related = [q for q in parsed.questions if any(set(loc.block_ids) & set(r.block_ids) for r in q.source_refs)]
            if len(related) == 1 and loc.kind == 'docx':
                q = related[0]
                block = blocks.get(next(iter(loc.block_ids), ''))
                text = ''.join(r.text for r in block.runs) if block else ''
                offsets = [a['offset'] for a in document.anchors if set(loc.block_ids) & set(a.get('block_ids', []))
                           and a.get('kind') == 'docx' and not a.get('floating')]
                all_markers = image_choice_markers(text, offsets)
                markers = [m for m in all_markers if m.end() <= loc.offset]
                if markers:
                    label = markers[-1].group(1) or markers[-1].group(2)
                    index = ord(label.upper()) - ord('A')
                    if 0 <= index < len(q.choices):
                        targets = [ImageTarget(q.id, q.choices[index].id)]
                        reason = 'table_cell' if loc.cell_path else 'choice_anchor'
                elif (any(m.start() >= loc.offset for m in all_markers) or
                      not any(set(loc.block_ids) & set(r.block_ids) for c in q.choices for r in c.source_refs)):
                    targets, reason = [ImageTarget(q.id)], 'inline_stem'
                else:
                    choices = [c for c in q.choices if any(set(loc.block_ids) & set(r.block_ids) for r in c.source_refs)]
                    if len(choices) == 1:
                        targets, reason = [ImageTarget(q.id, choices[0].id)], 'choice_anchor'
        if targets and targets[0].choice_id is None and reason not in ('math_expression_stem', 'math_expression_explanation'):
            import re
            q = next(q for q in parsed.questions if q.id == targets[0].question_id)
            stem = ''.join(r.text for r in q.stem)
            shared = re.search(r'dùng\s+chung(.{0,150})', stem, re.I)
            if shared:
                numbers = re.findall(r'Câu\s+(\d+)', shared.group(1), re.I)
                matches = [other for other in parsed.questions if other.chapter_id == q.chapter_id and other.source_number in numbers]
                if len(numbers) >= 2 and len(matches) == len(set(numbers)):
                    targets = [ImageTarget(other.id) for other in matches]
                    reason = 'shared_context'
        suggestions.append(ImageSuggestion(loc.source_key, targets, reason))
    return suggestions


def _pdf_target(document, parsed, loc):
    import re
    size = next((a for a in document.anchors if a.get('kind') == 'pdf_page' and a['page'] == loc.page), None)
    if not size or not loc.bbox:
        return [], 'ambiguous'
    x0, y0, x1, y1 = loc.bbox
    if y0 < size['height'] * .08 or y1 > size['height'] * .94:
        return [], 'decorative'
    continued = []
    for q in parsed.questions:
        first_page = q.source_refs[0].page if q.source_refs else None
        choice_refs = [r for c in q.choices for r in c.source_refs if r.page == loc.page and r.bbox]
        intervening = any(other.source_refs and other.source_refs[0].page == loc.page and
                          other.source_refs[0].bbox and other.source_refs[0].bbox[1] < y1 for other in parsed.questions)
        if (first_page == loc.page - 1 and choice_refs and y1 <= min(r.bbox[1] for r in choice_refs) and not intervening
                and re.search(r'trang\s+tiếp\s+theo|next\s+page', ''.join(r.text for r in q.stem), re.I)):
            continued.append(q)
    if len(continued) == 1:
        return [ImageTarget(continued[0].id)], 'page_continuation'
    starts = []
    for q in parsed.questions:
        refs = [r for r in q.source_refs if r.page == loc.page and r.bbox]
        if refs:
            first = refs[0]
            starts.append((q, first.bbox, refs))
    mid = size['width'] / 2
    has_columns = any(b[0] < mid for _, b, _ in starts) and any(b[0] >= mid for _, b, _ in starts)
    regions = []
    for q, bounds, refs in starts:
        following = [b[1] for other, b, _ in starts if b[1] > bounds[1]
                     and (not has_columns or (b[0] >= mid) == (bounds[0] >= mid))]
        bottom = min(following, default=max(r.bbox[3] for r in refs) + 60)
        regions.append((q, bounds, bottom))
    # Columns elsewhere on a mixed-layout page are not evidence of a gutter here.
    overlapping = [(q, b, bottom) for q, b, bottom in regions if b[1] < y1 and bottom > y0]
    two_columns = any(b[0] < mid for _, b, _ in overlapping) and any(b[0] >= mid for _, b, _ in overlapping)
    if two_columns and x0 < mid < x1:
        return [], 'ambiguous'
    if two_columns:
        regions = [(q, b, bottom) for q, b, bottom in regions if (b[0] >= mid) == ((x0 + x1) / 2 >= mid)]
    matches = []
    for q, bounds, bottom in regions:
        if bounds[1] <= y0 and y1 <= bottom:
            edge = mid if two_columns and bounds[0] < mid else size['width']
            choices = _pdf_choice_cells(q, loc, bottom, edge)
            if len(choices) == 1:
                matches.append((ImageTarget(q.id, choices[0].id), 'choice_anchor'))
            elif not choices and y1 <= min((r.bbox[1] for c in q.choices for r in c.source_refs if r.page == loc.page and r.bbox), default=bottom):
                matches.append((ImageTarget(q.id), 'inline_stem'))
    return ([matches[0][0]], matches[0][1]) if len(matches) == 1 else ([], 'ambiguous')


def _explanation_block_ids_by_question(document, parsed) -> tuple[set[str], dict[object, set[str]]]:
    """Identify source block IDs belonging to explanations or answer keys, mapped to owning question."""
    from app.imports.matching import chapter_matches, source_number
    from app.imports.parser import EXPLANATION, INLINE_ANSWER

    blocks_by_id = {b.id: b for b in document.blocks}
    exp_bids: set[str] = set()
    by_question: dict[object, set[str]] = {}
    for q in parsed.questions:
        choice_bids = {bid for c in q.choices for r in c.source_refs for bid in r.block_ids}
        q_bids_ordered = sorted(
            {bid for r in q.source_refs for bid in r.block_ids if bid in blocks_by_id},
            key=lambda bid: blocks_by_id[bid].order,
        )
        last_choice_order = max((blocks_by_id[bid].order for bid in choice_bids if bid in blocks_by_id), default=-1)
        in_explanation = False
        q_exp: set[str] = set()
        for bid in q_bids_ordered:
            block = blocks_by_id[bid]
            text = ''.join(r.text for r in block.runs)
            if EXPLANATION.match(text) or INLINE_ANSWER.match(text):
                in_explanation = True
            if in_explanation and bid not in choice_bids:
                exp_bids.add(bid)
                q_exp.add(bid)
            elif last_choice_order >= 0 and block.order > last_choice_order and bid not in choice_bids:
                exp_bids.add(bid)
                q_exp.add(bid)
        if q_exp and ''.join(r.text for r in getattr(q, 'explanation', ())).strip():
            by_question[q.id] = q_exp

    chapters_by_id = {c.id: c for c in getattr(parsed, 'chapters', ())}
    questions_by_number: dict[str, list] = {}
    for q in parsed.questions:
        num = source_number(q.source_number)
        if num:
            questions_by_number.setdefault(num, []).append(q)

    for entry in getattr(parsed, 'answer_entries', ()):
        entry_bids: set[str] = set()
        for ref in getattr(entry, 'source_refs', ()):
            entry_bids.update(ref.block_ids)
        exp_bids.update(entry_bids)
        entry_exp_text = ''.join(r.text for r in getattr(entry, 'explanation', ())).strip()
        if not entry_bids or not entry_exp_text:
            continue
        candidates = [
            q for q in questions_by_number.get(source_number(entry.source_number), [])
            if not entry.chapter_hint
            or (q.chapter_id in chapters_by_id and chapter_matches(entry.chapter_hint, chapters_by_id[q.chapter_id].title))
        ]
        if len(candidates) == 1:
            q = candidates[0]
            q_exp_text = ''.join(r.text for r in getattr(q, 'explanation', ())).strip()
            if not q_exp_text or q_exp_text == entry_exp_text:
                by_question.setdefault(q.id, set()).update(entry_bids)

    return exp_bids, by_question


def _explanation_block_ids(document, parsed) -> set[str]:
    """Identify source block IDs belonging to explanations or answer keys (never stem/choice)."""
    exp_bids, _ = _explanation_block_ids_by_question(document, parsed)
    return exp_bids


def _pdf_math_target(document, parsed, loc, page_data):
    """Match a cropped pdf math_expression strictly to one unique stem, choice, or explanation."""
    from app.imports.images.pdf import _choice_marker_spans_on_line
    from app.imports.readers.pdf import _boxes_overlap_strict

    if not loc.page or not loc.bbox or len(loc.bbox) != 4:
        return [], 'ambiguous'
    x0, y0, x1, y1 = (float(v) for v in loc.bbox)
    cy = (y0 + y1) / 2
    loc_bids = set(loc.block_ids)
    size = next((a for a in document.anchors if a.get('kind') == 'pdf_page' and a['page'] == loc.page), None)
    page_width = float(size['width']) if size else 0.0

    exp_bids, exp_bids_by_q = _explanation_block_ids_by_question(document, parsed)
    blocks_by_id = {b.id: b for b in document.blocks}

    # Collect non-explanation stem refs and choice refs per question.
    def _stem_refs_for(q):
        return [
            r for r in q.source_refs
            if r.page == loc.page and r.bbox and not (set(r.block_ids) and set(r.block_ids).issubset(exp_bids))
        ]

    # Reject if bbox physically overlaps non-explanation refs of two distinct questions.
    physically_hit_qs = {}
    for q in parsed.questions:
        q_refs = _stem_refs_for(q)
        c_refs = [r for c in q.choices for r in c.source_refs if r.page == loc.page and r.bbox]
        if any(_boxes_overlap_strict((x0, y0, x1, y1), r.bbox) for r in (*q_refs, *c_refs)):
            physically_hit_qs[q.id] = q

    def _resolve_explanation_target(hit_qs):
        if len(hit_qs) != 1 or physically_hit_qs:
            return [], 'explanation_math'
        owner = hit_qs[0]
        for other in parsed.questions:
            if other.id == owner.id:
                continue
            other_exp_boxes = [
                blocks_by_id[bid].source.bbox
                for bid in exp_bids_by_q.get(other.id, set())
                if bid in blocks_by_id and blocks_by_id[bid].source.page == loc.page and blocks_by_id[bid].source.bbox
            ]
            if any(_boxes_overlap_strict((x0, y0, x1, y1), eb) for eb in other_exp_boxes):
                return [], 'explanation_math'
        return [ImageTarget(owner.id)], 'math_expression_explanation'

    if loc_bids and (loc_bids & exp_bids):
        # Math inside explanation blocks must NEVER fall through to stem or choices.
        if loc_bids - exp_bids:
            return [], 'explanation_math'
        exp_q_hits = [q for q in parsed.questions if loc_bids & exp_bids_by_q.get(q.id, set())]
        return _resolve_explanation_target(exp_q_hits)

    exp_boxes = [
        blocks_by_id[bid].source.bbox
        for bid in exp_bids
        if bid in blocks_by_id and blocks_by_id[bid].source.page == loc.page and blocks_by_id[bid].source.bbox
    ]

    if len(physically_hit_qs) >= 2:
        return [], 'ambiguous'
    if not physically_hit_qs and any(_boxes_overlap_strict((x0, y0, x1, y1), eb) for eb in exp_boxes):
        owned_exp_bids = {bid for bids in exp_bids_by_q.values() for bid in bids}
        unowned_exp_boxes = [
            blocks_by_id[bid].source.bbox
            for bid in (exp_bids - owned_exp_bids)
            if bid in blocks_by_id and blocks_by_id[bid].source.page == loc.page and blocks_by_id[bid].source.bbox
        ]
        if any(_boxes_overlap_strict((x0, y0, x1, y1), eb) for eb in unowned_exp_boxes):
            return [], 'explanation_math'
        exp_box_hits = [
            q for q in parsed.questions
            if any(
                _boxes_overlap_strict((x0, y0, x1, y1), blocks_by_id[bid].source.bbox)
                for bid in exp_bids_by_q.get(q.id, set())
                if bid in blocks_by_id and blocks_by_id[bid].source.page == loc.page and blocks_by_id[bid].source.bbox
            )
        ]
        return _resolve_explanation_target(exp_box_hits)

    # Match questions by shared non-explanation block_ids first.
    matched_qs = {}
    if loc_bids:
        for q in parsed.questions:
            q_bids = {bid for r in q.source_refs if r.page == loc.page for bid in r.block_ids if bid not in exp_bids}
            c_bids = {bid for c in q.choices for r in c.source_refs if r.page == loc.page for bid in r.block_ids}
            if loc_bids & (q_bids | c_bids):
                matched_qs[q.id] = q
    if len(matched_qs) >= 2:
        return [], 'ambiguous'
    if not matched_qs and len(physically_hit_qs) == 1:
        matched_qs = physically_hit_qs
    if not matched_qs:
        # Fallback: single vertical question band on this page (excluding explanation regions).
        starts = []
        for q in parsed.questions:
            refs = _stem_refs_for(q)
            if refs:
                starts.append((q, refs[0].bbox, refs))
        mid = page_width / 2 if page_width else 0.0
        has_columns = bool(mid) and any(b[0] < mid for _, b, _ in starts) and any(b[0] >= mid for _, b, _ in starts)
        band_hits = []
        for q, bounds, refs in starts:
            following = [b[1] for _, b, _ in starts if b[1] > bounds[1]
                         and (not has_columns or (b[0] >= mid) == (bounds[0] >= mid))]
            q_exp_tops = [
                blocks_by_id[bid].source.bbox[1]
                for r in q.source_refs if r.page == loc.page
                for bid in r.block_ids if bid in exp_bids and bid in blocks_by_id and blocks_by_id[bid].source.bbox
            ]
            bottom = min([*following, *q_exp_tops], default=max(r.bbox[3] for r in refs) + 60)
            if has_columns and (bounds[0] >= mid) != (((x0 + x1) / 2) >= mid):
                continue
            if bounds[1] - 12.0 <= cy <= bottom:
                band_hits.append(q)
        if len(band_hits) == 1:
            matched_qs[band_hits[0].id] = band_hits[0]
    if len(matched_qs) != 1:
        return [], 'ambiguous'

    q = next(iter(matched_qs.values()))
    choice_by_id = {c.id: c for c in q.choices}
    choice_hits = {}
    for c in q.choices:
        c_refs = [r for r in c.source_refs if r.page == loc.page]
        if loc_bids and any(loc_bids & set(r.block_ids) for r in c_refs):
            choice_hits[c.id] = c
    if not choice_hits and not loc_bids:
        for c in q.choices:
            c_refs = [r for c in c.source_refs if r.page == loc.page and r.bbox]
            if any(r.bbox[1] - 2.0 <= y1 and y0 <= r.bbox[3] + 2.0 for r in c_refs):
                choice_hits[c.id] = c

    # Helper: resolve using exact PDF choice marker positions on the overlapping math-aware line.
    def resolve_by_markers(allow_stem: bool):
        info = page_data.get(loc.page)
        if not info:
            return None
        pw, _, _, lines, char_order_map = info
        order_key = (lambda c: char_order_map.get(id(c), (float(c['x0']), 0, float(c['x0'])))) if char_order_map else None
        marker_lines = []
        for line_chars in lines:
            ly0 = min(float(c['top']) for c in line_chars)
            ly1 = max(float(c['bottom']) for c in line_chars)
            v_overlap = min(ly1, y1) - max(ly0, y0)
            if v_overlap <= 0.0:
                continue
            spans = _choice_marker_spans_on_line(line_chars, pw, char_order_key=order_key)
            if spans:
                marker_lines.append((v_overlap, len(spans), spans))
        if not marker_lines:
            return None
        _, _, spans = max(marker_lines, key=lambda item: (item[0], item[1]))
        first_marker_x0 = spans[0][1]
        if x0 < first_marker_x0 - 2.0:
            if allow_stem and x1 <= first_marker_x0 + 2.0:
                return ([ImageTarget(q.id)], 'math_expression_stem')
            return ([], 'ambiguous')
        hit_labels = [
            label for label, cx0, cx1 in spans
            if x1 > cx0 + 1.0 and x0 < cx1 - 1.0
        ]
        if len(hit_labels) != 1:
            return ([], 'ambiguous')
        idx = ord(hit_labels[0]) - ord('A')
        if 0 <= idx < len(q.choices):
            return ([ImageTarget(q.id, q.choices[idx].id)], 'math_expression_choice')
        return ([], 'ambiguous')

    if not choice_hits:
        return ([ImageTarget(q.id)], 'math_expression_stem')

    if len(choice_hits) == 1:
        only_choice = next(iter(choice_hits.values()))
        # Only need marker disambiguation when stem shares the exact same block (inline choice after stem).
        stem_refs = _stem_refs_for(q)
        choice_refs = [r for r in only_choice.source_refs if r.page == loc.page and r.bbox]
        shares_stem_block = any(
            set(sr.block_ids) & set(cr.block_ids)
            for sr in stem_refs for cr in choice_refs
        )
        if shares_stem_block:
            resolved = resolve_by_markers(allow_stem=True)
            if resolved is not None:
                return resolved
        return ([ImageTarget(q.id, only_choice.id)], 'math_expression_choice')

    # Multiple choices matched (e.g. A. ... B. ... C. ... D. ... on same row).
    resolved = resolve_by_markers(allow_stem=True)
    if resolved is not None:
        return resolved

    # Fallback without pdf_path: accept only if distinct choice bboxes unambiguously isolate one choice.
    x_hits = []
    for cid, c in choice_hits.items():
        boxes = [r.bbox for r in c.source_refs if r.page == loc.page and r.bbox]
        if any(b[0] - 4.0 <= x0 and x1 <= b[2] + 4.0 and b[1] - 4.0 <= y0 and y1 <= b[3] + 4.0 for b in boxes):
            x_hits.append(cid)
    if len(x_hits) == 1:
        return ([ImageTarget(q.id, choice_by_id[x_hits[0]].id)], 'math_expression_choice')
    return [], 'ambiguous'


def _pdf_choice_cells(question, loc, bottom, right_edge):
    """Require a labelled row, a bounded X cell, and immediate vertical adjacency."""
    x0, y0, x1, y1 = loc.bbox
    anchors = [(c, r.bbox) for c in question.choices for r in c.source_refs if r.page == loc.page and r.bbox]
    matched = {}
    for choice, box in anchors:
        row = [b for _, b in anchors if abs(b[1] - box[1]) <= 8]
        right = min((b[0] - 8 for b in row if b[0] > box[0] + 8), default=right_edge)
        row_bottom = min((b[1] for _, b in anchors if b[1] > box[3] + 8), default=bottom)
        # Never choose solely by nearest centre: crossing cells/rows, remote whitespace,
        # and overlapping source refs remain ambiguous.
        if (box[0] - 8 <= x0 and x1 <= right and box[1] - 8 <= y0
                and y0 <= box[3] + max(24, 2 * (box[3] - box[1])) and y1 <= row_bottom):
            matched[choice.id] = choice
    return list(matched.values())
