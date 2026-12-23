"""Contextual state machine over source blocks; no knowledge-based inference."""
from enum import Enum
import re
from uuid import uuid5

from app.imports.schemas import (
    AnswerEntry, ChapterDraft, ChoiceDraft, ExtractedDocument, Issue,
    ParsedDocument, QuestionDraft, SourceBlock, TextRun,
)


QUESTION = re.compile(r'^\s*(?:(?P<prefix>Câu|Bài)\s+)?(?P<number>\d+)\s*[.:)]\s*', re.I)
CHOICE = re.compile(r'(?<!\S)(?:\(([A-Z])\)|([A-Z])[.)])(?:[ \t]+|$)', re.I)
EXPLANATION = re.compile(r'^\s*(?:Giải thích|Lời giải|Hướng dẫn)(?:\s+giải)?\s*[:.]?\s*', re.I)
CHAPTER = re.compile(r'^\s*(?:Chương|Phần)\s+(?:nhập\s+môn|mở\s+đầu|\d+|[IVXLCDM]+)\b', re.I)
ANSWER_HEADING = re.compile(r'^\s*(?:Bảng\s+)?đáp án(?:\s+đúng)?(?:\s+((?:Chương|Phần)\s+(?:\d+|[IVXLCDM]+)\b.*?))?\s*:?\s*$', re.I)
INLINE_ANSWER = re.compile(r'^\s*Đáp án(?:\s+đúng)?\s*(?::|：|là)\s*\(?([A-Z])\b\)?[.:：]?\s*', re.I)
ANSWER_PAIR = re.compile(r'(?:Câu\s*)?(\d+)\s*[.:)\-]?\s*([A-Z])\b', re.I)
MATH_SPAN = re.compile(r'\$\$[\s\S]+?\$\$|\$[^$\r\n]+?\$')
CHOICE_START = re.compile(r'(?:\(([A-Z])\)|([A-Z])[.)])(?:[ \t]+|$)', re.I)


class State(Enum):
    UNCLASSIFIED = 'unclassified'
    CHAPTER = 'chapter'
    STEM = 'stem'
    CHOICES = 'choices'
    EXPLANATION = 'explanation'
    ANSWER_TABLE = 'answer_table'


def slice_runs(runs: list[TextRun], start: int, end: int | None = None) -> list[TextRun]:
    """Slice by character offsets without discarding formatting boundaries."""
    end = sum(len(run.text) for run in runs) if end is None else end
    result = []
    offset = 0
    for run in runs:
        text = run.text[max(0, start - offset):max(0, end - offset)]
        if text:
            result.append(run.model_copy(update={'text': text}))
        offset += len(run.text)
        if offset >= end:
            break
    return result


def _text(block):
    return ''.join(run.text for run in block.runs)


def _append(target, runs):
    if target and runs:
        target.append(TextRun(text='\n'))
    target.extend(runs)


def _choice_label(match):
    return (match.group(1) or match.group(2)).upper()


def _choice_style(match):
    return match.group().strip().upper().replace(_choice_label(match), '')


def choice_label(text: str) -> str | None:
    match = CHOICE.match(text.lstrip())
    if not match:
        return None
    label = _choice_label(match)
    if label == 'C' and re.match(r'Mác\b', text.lstrip()[match.end():], re.I):
        return None
    return label


def image_choice_markers(text, image_offsets=(), start=0):
    markers = {m.start(): m for m in CHOICE.finditer(text, start)}
    offsets = set(image_offsets)
    if offsets:
        for marker in re.finditer(r'(?:\(([A-Z])\)|([A-Z])[.)])', text, re.I):
            end = markers[marker.start()].end() if marker.start() in markers else marker.end()
            boundary = next((p for p in sorted(offsets) if marker.end() <= p <= end), None)
            if (marker.start() >= start and boundary is not None and
                    (marker.start() == 0 or text[marker.start() - 1].isspace() or marker.start() in offsets)):
                markers[marker.start()] = re.compile(r'(?:\(([A-Z])\)|([A-Z])[.)])[ \t]*', re.I).match(text, marker.start(), boundary)
    return [markers[key] for key in sorted(markers)]


def _choice_markers(text, start=0, image_offsets=()):
    return (m for m in image_choice_markers(text, image_offsets, start)
            if not (_choice_label(m) == 'C' and re.match(r'Mác\b', text[m.end():])))


def _choice_matches(text, *, inline=False, opened=False, image_offsets=()):
    matches = _choice_markers(text, image_offsets=image_offsets)
    first = next(matches, None)
    if not first:
        return []
    if not inline and text[:first.start()].strip():
        return []
    if not opened and _choice_label(first) != 'A':
        return []
    selected = [first]
    style = _choice_style(first)
    for match in matches:
        if (ord(_choice_label(match)) == ord(_choice_label(selected[-1])) + 1
                and _choice_style(match) == style):
            selected.append(match)
    return selected


def _numbered_choices(text, following, image_offsets=()):
    matches = _choice_matches(text, inline=True, image_offsets=image_offsets)
    if len(matches) != 1:
        return matches
    first = matches[0]
    lead = text[:first.start()].rstrip()
    second = CHOICE.match(following.lstrip())
    if ((not lead or lead.endswith((':', '?'))) and second and _choice_label(second) == 'B'
            and _choice_style(first) == _choice_style(second)):
        return matches
    return []


def _column_choice(text, first):
    label = {'A': 'C', 'B': 'D'}[_choice_label(first)]
    return next((marker for marker in _choice_markers(text, first.end())
                 if _choice_label(marker) == label and _choice_style(marker) == _choice_style(first)
                 and text[first.end():marker.start()].strip() and text[marker.end():].strip()), None)


def _with_column_choice(text, choices, previous, following):
    if len(choices) != 1 or _choice_label(choices[0]) not in ('A', 'B'):
        return choices
    first = choices[0]
    column = _column_choice(text, first)
    if not column:
        return choices
    before = text[:column.start()]
    gap = before[len(before.rstrip(' \t')):]
    if len(gap) >= 2 or '\t' in gap:
        return [first, column]
    if _choice_label(first) == 'A':
        neighbor = following.lstrip()
        other = CHOICE.match(neighbor)
        partner = 'B'
    else:
        number = QUESTION.match(previous)
        neighbor = previous[number.end():] if number else previous.lstrip()
        if number:
            inline = _numbered_choices(neighbor, text)
            other = inline[0] if len(inline) == 1 else None
        else:
            other = CHOICE.match(neighbor)
        partner = 'A'
    if (other and _choice_label(other) == partner and _choice_style(other) == _choice_style(first)
            and _column_choice(neighbor, other)):
        return [first, column]
    return choices


def _has_choice_group(blocks, index, number, inline, image_offsets_by_index=()):
    """A marker inside an explanation needs a coherent A/B group to end it."""
    if inline:
        # A single inline A has already been confirmed by the next row's B.
        return True
    introduces_list = _text(blocks[index]).rstrip().endswith(':')
    first_choice = False
    list_number = 1
    for next_index in range(index + 1, len(blocks)):
        text = _text(blocks[next_index])
        if CHAPTER.match(text) or EXPLANATION.match(text) or ANSWER_HEADING.match(text):
            return False
        next_number = QUESTION.match(text)
        if next_number:
            if next_number['prefix']:
                return False
            rest = text[next_number.end():]
            following = _text(blocks[next_index + 1]) if next_index + 1 < len(blocks) else ''
            if _numbered_choices(rest, following):
                return False
            if first_choice:
                continue
            # An explicitly numbered stem can introduce a list of items starting at 1.
            if not number['prefix'] or next_number['number'] != str(list_number) or rest.rstrip().endswith('?'):
                return False
            list_number += 1
            continue
        matches = _choice_matches(text, opened=first_choice,
                                  image_offsets=image_offsets_by_index[next_index] if image_offsets_by_index else ())
        if matches:
            if first_choice:
                return _choice_label(matches[0]) == 'B'
            if list_number == 2 and not introduces_list:
                return False
            if len(matches) >= 2:
                return True
            first_choice = True
    return False


def _split_math_choice_spans(text: str) -> list[tuple[int, int]]:
    """Split a line when a choice label is glued immediately after a closing `$`."""
    cuts: list[int] = []
    for math_match in MATH_SPAN.finditer(text):
        pos = math_match.end()
        choice_match = CHOICE_START.match(text, pos)
        if choice_match and not (_choice_label(choice_match) == 'C' and re.match(r'Mác\b', text[choice_match.end():], re.I)):
            cuts.append(pos)
    if not cuts:
        return [(0, len(text))]
    spans: list[tuple[int, int]] = []
    start = 0
    for cut in cuts:
        if cut > start:
            spans.append((start, cut))
        start = cut
    if start < len(text):
        spans.append((start, len(text)))
    return spans


def parse_document(document: ExtractedDocument) -> ParsedDocument:
    result = ParsedDocument(title=document.suggested_title, chapters=[], questions=[], answer_entries=[],
                            unclassified=[], issues=list(document.warnings))
    state = State.UNCLASSIFIED
    chapter = None
    question = None
    table_numbers = []
    answer_chapter_hint = None
    choice_labels = {}
    explanation_block_ids_by_q: dict[object, set[str]] = {}
    blocks = []
    identity_indices = []
    image_offsets_by_index = []
    for block in sorted(document.blocks, key=lambda b: b.order):
        source_index = document.source_block_indices.get(block.id, len(blocks))
        image_offsets = [a['offset'] for a in document.anchors if a.get('kind') == 'docx' and not a.get('floating')
                         and block.id in a.get('block_ids', [])]
        if block.kind == 'table_row' and block.cells:
            blocks.append(block)
            identity_indices.append(source_index)
            image_offsets_by_index.append(image_offsets)
            continue
        # Readers may supply paragraphs containing several physical lines.
        offset = 0
        segment_index = 0
        for line in _text(block).splitlines(keepends=True) or ['']:
            stripped = line.rstrip('\r\n')
            for seg_start, seg_end in _split_math_choice_spans(stripped):
                abs_start = offset + seg_start
                abs_end = offset + seg_end
                blocks.append(block.model_copy(update={'runs': slice_runs(block.runs, abs_start, abs_end)}))
                identity_indices.append(source_index + segment_index)
                image_offsets_by_index.append([p - abs_start for p in image_offsets if abs_start <= p <= abs_end])
                segment_index += 1
            offset += len(line)

    def unclassified(block):
        result.unclassified.append(block)
        result.issues.append(Issue(code='unclassified_block', message='Nội dung chưa phân loại; cần kiểm tra.', source_refs=[block.source]))

    def add_entry(block, number, label, explanation=None):
        result.answer_entries.append(AnswerEntry(
            id=uuid5(document.document_id, f'answer:{block.id}:{len(result.answer_entries)}'),
            chapter_hint=answer_chapter_hint, source_number=number, choice_label=label.upper(),
            explanation=explanation or [], source_refs=[block.source]))

    def inherited_answer_chapter(index):
        if chapter is None:
            return None

        def chapter_key(title):
            marker = CHAPTER.match(title)
            return (marker.group() if marker else title).strip().casefold()

        covered = {chapter_key(e.chapter_hint) for e in result.answer_entries if e.chapter_hint}
        previous_covered = all(chapter_key(c.title) in covered for c in result.chapters if c.id != chapter.id)
        # An unnamed final table can cover earlier chapters that have no separate key.
        if previous_covered or any(CHAPTER.match(_text(b)) for b in blocks[index + 1:]):
            return chapter.title
        return None

    for index, block in enumerate(blocks):
        text = _text(block)
        if not text.strip() and not block.cells:
            if question is not None and any(block.id in a.get('block_ids', []) for a in document.anchors):
                if block.source not in question.source_refs:
                    question.source_refs.append(block.source)
                if state == State.CHOICES and question.choices:
                    question.choices[-1].source_refs.append(block.source)
            continue
        number = QUESTION.match(text)
        image_offsets = image_offsets_by_index[index]
        choices = [] if number else _choice_matches(text, opened=state == State.CHOICES, image_offsets=image_offsets)
        is_chapter = CHAPTER.match(text)
        heading = ANSWER_HEADING.match(text)
        if heading:
            state = State.ANSWER_TABLE
            answer_chapter_hint = heading.group(1) or inherited_answer_chapter(index)
            table_numbers = []
            continue
        if is_chapter:
            if state == State.ANSWER_TABLE:
                answer_chapter_hint = text.strip()
                continue
            chapter = ChapterDraft(id=uuid5(document.document_id, f'chapter:{block.id}'), title=text.strip(), order=len(result.chapters))
            result.chapters.append(chapter)
            question = None
            state = State.CHAPTER
            continue
        following = _text(blocks[index + 1]) if index + 1 < len(blocks) else ''
        choice_offset = number.end() if number else 0
        inline_choices = _numbered_choices(text[choice_offset:], following,
                                          [p - choice_offset for p in image_offsets if p >= choice_offset]) if number else []
        starts_question = number and (number['prefix'] or state != State.STEM) and (
            (number['prefix'] and state not in (State.EXPLANATION, State.ANSWER_TABLE))
            or _has_choice_group(blocks, index, number, inline_choices, image_offsets_by_index)
        )
        if state == State.CHOICES and block.kind == 'heading' and not choices and not starts_question:
            unclassified(block)
            question = None
            state = State.UNCLASSIFIED
            continue
        styled_heading = block.kind == 'heading' or (state == State.CHAPTER and all(r.bold for r in block.runs if r.text.strip()))
        subsection = re.match(r'^\s*(?:[IVXLCDM]+\s*[-–.:)]|\*)', text, re.I)
        if styled_heading and not number and not choices:
            if state == State.CHAPTER and not subsection:
                chapter.title += ' ' + text.strip()
            else:
                state = State.UNCLASSIFIED
            question = None
            continue
        if block.kind == 'table_row' and block.cells:
            cells = [c.strip() for c in block.cells]
            if cells[0].casefold() in ('câu', 'câu hỏi', 'stt') and (any(c.casefold() == 'đáp án' for c in cells[1:]) or all(c.isdigit() for c in cells[1:])):
                if state != State.ANSWER_TABLE:
                    answer_chapter_hint = inherited_answer_chapter(index)
                state = State.ANSWER_TABLE
                table_numbers = [c for c in cells[1:] if c.isdigit()]
                continue
        if state == State.ANSWER_TABLE:
            if block.kind == 'table_row' and block.cells:
                cells = [c.strip() for c in block.cells]
                if cells[0].casefold() in ('câu', 'câu hỏi', 'stt'):
                    table_numbers = [c for c in cells[1:] if c.isdigit()]
                    continue
                if table_numbers and cells[0].casefold() in ('đáp án', 'đáp án đúng'):
                    for n, label in zip(table_numbers, cells[1:]):
                        if re.fullmatch('[A-Z]', label, re.I):
                            add_entry(block, n, label)
                        else:
                            unclassified(block)
                    continue
                if len(cells) >= 2 and cells[0].isdigit() and re.fullmatch('[A-Z]', cells[1], re.I):
                    explanation = [TextRun(text='\n'.join(cells[2:]))] if any(cells[2:]) else []
                    add_entry(block, cells[0], cells[1], explanation)
                    continue
            pairs = list(ANSWER_PAIR.finditer(text))
            remainder = ANSWER_PAIR.sub('', text).strip(' ,;|\t')
            if pairs and not remainder:
                for pair in pairs:
                    add_entry(block, pair.group(1), pair.group(2))
                continue
        if state == State.ANSWER_TABLE and not starts_question:
            if len(pairs) == 1 and not text[:pairs[0].start()].strip():
                pair = pairs[0]
                explanation = slice_runs(block.runs, pair.end())
                add_entry(block, pair.group(1), pair.group(2), explanation)
            else:
                unclassified(block)
            continue
        if starts_question:
            if state == State.ANSWER_TABLE and answer_chapter_hint:
                chapter = next((c for c in result.chapters if c.title == answer_chapter_hint), None)
                if chapter is None:
                    chapter = ChapterDraft(id=uuid5(document.document_id, f'chapter:{block.id}'), title=answer_chapter_hint, order=len(result.chapters))
                    result.chapters.append(chapter)
            if chapter is None:
                chapter = ChapterDraft(id=uuid5(document.document_id, 'chapter:default'), title=document.suggested_title, order=0)
                result.chapters.append(chapter)
            stem_end = choice_offset + inline_choices[0].start() if inline_choices else len(text)
            question = QuestionDraft(id=uuid5(document.document_id, f'question:{block.id}:{identity_indices[index]}'), chapter_id=chapter.id,
                                     source_number=number['number'], stem=slice_runs(block.runs, choice_offset, stem_end), choices=[], source_refs=[block.source])
            result.questions.append(question)
            state = State.STEM
            if not inline_choices:
                continue
            choices = inline_choices
        if question is None:
            unclassified(block)
            state = State.UNCLASSIFIED
            continue
        if block.source not in question.source_refs:
            question.source_refs.append(block.source)
        explanation = EXPLANATION.match(text)
        inline_answer = INLINE_ANSWER.match(text)
        if inline_answer and state == State.CHOICES:
            state = State.EXPLANATION
            explanation_block_ids_by_q.setdefault(question.id, set()).add(block.id)
            question.answer_evidence.append(Issue(code='explicit_answer', message=f'Đáp án: {inline_answer.group(1).upper()}',
                                                  question_id=question.id, source_refs=[block.source]))
            _append(question.explanation, slice_runs(block.runs, inline_answer.end()))
        elif explanation or state == State.EXPLANATION:
            state = State.EXPLANATION
            explanation_block_ids_by_q.setdefault(question.id, set()).add(block.id)
            _append(question.explanation, slice_runs(block.runs, explanation.end()) if explanation else block.runs)
        elif choices:
            previous = _text(blocks[index - 1]) if index else ''
            choices = _with_column_choice(text[choice_offset:], choices, previous, following)
            for i, match in enumerate(choices):
                end = choice_offset + choices[i + 1].start() if i + 1 < len(choices) else len(text)
                choice_id = uuid5(question.id, f'choice:{len(question.choices)}')
                choice_labels[choice_id] = _choice_label(match)
                question.choices.append(ChoiceDraft(id=choice_id,
                    content=slice_runs(block.runs, choice_offset + match.end(), end), source_refs=[block.source]))
            state = State.CHOICES
        elif state == State.CHOICES and not re.match(r'^\s*Đáp án', text, re.I):
            _append(question.choices[-1].content, block.runs)
            if block.source not in question.choices[-1].source_refs:
                question.choices[-1].source_refs.append(block.source)
        else:
            _append(question.stem, block.runs)
    if result.questions:
        # Once labels are stripped, position must retain their meaning in column layouts.
        for question in result.questions:
            question.choices.sort(key=lambda choice: choice_labels[choice.id])
        used = {q.chapter_id for q in result.questions}
        result.chapters = [c for c in result.chapters if c.id in used]
        math_warnings = [w for w in document.warnings if w.code == 'pdf_complex_math_suspected']
        if math_warnings:
            for question in result.questions:
                exp_bids = explanation_block_ids_by_q.get(question.id, set())
                q_block_ids = {bid for ref in question.source_refs for bid in ref.block_ids if bid not in exp_bids}
                q_block_ids.update(bid for choice in question.choices for ref in choice.source_refs for bid in ref.block_ids)
                matched_refs = []
                message = math_warnings[0].message
                for warning in math_warnings:
                    for ref in warning.source_refs:
                        if q_block_ids.intersection(ref.block_ids) and ref not in matched_refs:
                            matched_refs.append(ref)
                            message = warning.message
                if matched_refs and not any(i.code == 'pdf_complex_math_suspected' for i in question.issues):
                    question.issues.append(Issue(
                        code='pdf_complex_math_suspected',
                        message=message,
                        question_id=question.id,
                        source_refs=matched_refs,
                    ))
    return result
