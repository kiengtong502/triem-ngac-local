"""Conservative evidence-based suggestions; never mutates question references."""
from .types import ImageSuggestion, ImageTarget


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
