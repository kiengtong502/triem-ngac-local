"""Contextual state machine over source blocks; no knowledge-based inference."""
from enum import Enum
import re
from uuid import uuid5

from app.imports.schemas import (
    AnswerEntry, ChapterDraft, ChoiceDraft, ExtractedDocument, Issue,
    ParsedDocument, QuestionDraft, SourceBlock, TextRun,
)


QUESTION = re.compile(
    r'^\s*(?:(?P<prefix>Câu|Bài)\s*)?(?P<number>\d+)(?(prefix)(?:\s*\([^()\r\n]{1,40}\))?)\s*[.:)]\s*',
    re.I,
)
CHOICE = re.compile(r'(?<!\S)(?:\(([A-Z])\)|([A-Z])[.)])(?:[ \t]+|$)', re.I)
EXPLANATION = re.compile(r'^\s*(?:Giải thích|Lời giải|Hướng dẫn)(?:\s+giải)?\s*[:.]?\s*', re.I)
_CHAPTER_INDEX = r'(?:nhập\s+môn|nhap\s+mon|mở\s+đầu|mo\s+dau|\d+|[IVXLCDM]+)'
_CHAPTER_RANGE_CONNECTOR = r'\s*(?:[-–—]|->|→|\b(?:đến|tới|to)\b)\s*(?:(?:Chương|Phần)\s+)?'
_CHAPTER_SINGLE_INDEX = (
    rf'(?:nhập\s+môn|nhap\s+mon|mở\s+đầu|mo\s+dau'
    rf'|\d+\b(?!{_CHAPTER_RANGE_CONNECTOR}\d{{1,3}}\b)'
    rf'|[IVXLCDM]+\b(?!{_CHAPTER_RANGE_CONNECTOR}(?-i:[IVXLCDM]+)\b))'
)
CHAPTER = re.compile(
    rf'^\s*(?:Bộ\s+câu\s+hỏi(?:\s+(?:ôn\s+tập|trắc\s+nghiệm))?\s+)?(?P<chapter>(?:Chương|Phần)\s+{_CHAPTER_SINGLE_INDEX})',
    re.I,
)
ANSWER_HEADING = re.compile(
    rf'^\s*(?:Bảng\s+)?đáp án(?:\s+đúng)?(?:\s*\([^()\r\n]{{1,40}}\))?(?:\s+((?:Chương|Phần)\s+{_CHAPTER_INDEX}\b.*?))?\s*:?\s*$',
    re.I,
)
TOC_HEADING = re.compile(r'^\s*(?:MỤC\s+LỤC|TABLE\s+OF\s+CONTENTS)\s*:?\s*$', re.I)
TOC_LINE = re.compile(r'(?:\.{3,}\s*\d+|(?:\.{6,}|…{3,})\s*\d*)\s*$')
_ANSWER_HEADER_TOKEN = r'(?:Câu(?:\s+hỏi)?|Đáp(?:\s+án(?:\s+đúng)?)?|STT)'
ANSWER_TABLE_HEADER = re.compile(
    rf'^\s*(?:{_ANSWER_HEADER_TOKEN}(?:\s+{_ANSWER_HEADER_TOKEN})+|án(?:\s+đúng)?(?:\s+án(?:\s+đúng)?)+)\s*$',
    re.I,
)
INLINE_ANSWER = re.compile(r'^\s*Đáp án(?:\s+đúng)?\s*(?::|：|là)\s*\(?([A-Z])\b\)?[.:：]?\s*', re.I)
ANSWER_PAIR = re.compile(r'(?:Câu\s*)?(\d+)\s*[.:)\-]?\s*([A-Z])\b', re.I)
MATH_SPAN = re.compile(r'\$\$[\s\S]+?\$\$|\$[^$\r\n]+?\$')
CHOICE_START = re.compile(r'(?:\(([A-Z])\)|([A-Z])[.)])(?:[ \t]+|$)', re.I)
CHOICE_TIGHT = re.compile(r'(?:\(([A-Z])\)|([A-Z])[.)])(?=\S)')
BARE_CHOICE_A = re.compile(r'^[ \t]*(A)[ \t]+(?=\S)')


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


def _normalize_table_cell_text(text: str) -> str:
    return re.sub(r'\s*[\r\n]+\s*', ' ', text).strip().replace('|', r'\|')


def _coalesce_runs(runs: list[TextRun]) -> list[TextRun]:
    merged: list[TextRun] = []
    for run in runs:
        if not run.text:
            continue
        if (merged
                and merged[-1].bold == run.bold
                and merged[-1].italic == run.italic
                and merged[-1].underline == run.underline
                and merged[-1].color == run.color
                and merged[-1].highlight == run.highlight):
            merged[-1] = merged[-1].model_copy(update={'text': merged[-1].text + run.text})
        else:
            merged.append(run)
    return merged


def _normalize_table_cell_runs(runs: list[TextRun]) -> list[TextRun]:
    if not runs:
        return []
    if not any(r.bold or r.italic or r.underline or r.color or r.highlight for r in runs):
        text = _normalize_table_cell_text(''.join(r.text for r in runs))
        return [TextRun(text=text)] if text else []

    normalized: list[TextRun] = []
    pending_space_trim = False
    for run in runs:
        text = run.text
        if pending_space_trim:
            text = text.lstrip(' \t')
            if text:
                pending_space_trim = False
        if not text:
            continue
        starts_with_newline = bool(re.match(r'^[ \t]*[\r\n]+', text))
        ends_with_newline = bool(re.search(r'[\r\n]+[ \t]*$', text))
        text = re.sub(r'[ \t]*[\r\n]+[ \t]*', ' ', text)
        if starts_with_newline and normalized:
            while normalized and not normalized[-1].text.rstrip(' \t'):
                normalized.pop()
            if normalized:
                normalized[-1] = normalized[-1].model_copy(update={'text': normalized[-1].text.rstrip(' \t')})
        if ends_with_newline:
            pending_space_trim = True
        if text:
            normalized.append(run.model_copy(update={'text': text}))

    while normalized:
        stripped = normalized[0].text.lstrip()
        if stripped:
            normalized[0] = normalized[0].model_copy(update={'text': stripped})
            break
        normalized.pop(0)
    while normalized:
        stripped = normalized[-1].text.rstrip()
        if stripped:
            normalized[-1] = normalized[-1].model_copy(update={'text': stripped})
            break
        normalized.pop()

    escaped = [
        run.model_copy(update={'text': run.text.replace('|', r'\|')})
        for run in normalized
        if run.text
    ]
    return _coalesce_runs(escaped)


def _extract_row_cell_runs(block: SourceBlock) -> list[list[TextRun]]:
    cells = block.cells or []
    plain = [[TextRun(text=t)] if (t := _normalize_table_cell_text(cell)) else [] for cell in cells]
    if not any(r.bold or r.italic or r.underline or r.color or r.highlight for r in block.runs):
        return plain
    segments: list[list[TextRun]] = [[]]
    for run in block.runs:
        parts = run.text.split('\t')
        for part_index, part in enumerate(parts):
            if part_index > 0:
                segments.append([])
            if part:
                segments[-1].append(run.model_copy(update={'text': part}))
    if len(segments) != len(cells):
        return plain
    styled = [_normalize_table_cell_runs(segment) for segment in segments]
    if all(''.join(r.text for r in s_runs) == ''.join(r.text for r in p_runs)
           for s_runs, p_runs in zip(styled, plain, strict=True)):
        return styled
    return plain


def _format_markdown_table(rows: list[SourceBlock]) -> list[TextRun]:
    row_cells = [_extract_row_cell_runs(row) for row in rows]
    col_count = max(len(cells) for cells in row_cells)
    separator = '| ' + ' | '.join(['---'] * col_count) + ' |'
    output: list[TextRun] = []
    for row_index, cells in enumerate(row_cells):
        if row_index > 0:
            output.append(TextRun(text='\n'))
        padded = cells + [[] for _ in range(col_count - len(cells))]
        output.append(TextRun(text='| '))
        for col_index, cell_runs in enumerate(padded):
            if col_index > 0:
                output.append(TextRun(text=' | '))
            output.extend(cell_runs)
        output.append(TextRun(text=' |'))
        if row_index == 0:
            output.append(TextRun(text='\n' + separator))
    return _coalesce_runs(output)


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


def _is_abbreviated_marker(label: str, rest: str, *, tight: bool = False) -> bool:
    if label == 'C' and re.match(r'Mác\b', rest, re.I):
        return True
    if tight:
        if re.match(r'[A-Za-z]\.', rest):
            return True
        if not re.match(r'[\w"“‘(\[]', rest):
            return True
    return False


def _line_choice_match(text: str, *, allowed_tight_labels=None):
    stripped = text.lstrip(' \t')
    match = CHOICE.match(stripped)
    if match:
        if _is_abbreviated_marker(_choice_label(match), stripped[match.end():]):
            return None
        return match
    tight = CHOICE_TIGHT.match(stripped)
    if tight:
        label = _choice_label(tight)
        if ((allowed_tight_labels is None or label in allowed_tight_labels)
                and not _is_abbreviated_marker(label, stripped[tight.end():], tight=True)):
            return tight
    return None


def _choice_markers(text, start=0, image_offsets=(), *, allow_tight_start=False, allowed_tight_labels=None):
    markers = {m.start(): m for m in image_choice_markers(text, image_offsets, start)}
    if allow_tight_start:
        lead = len(text) - len(text.lstrip(' \t'))
        if lead >= start and lead not in markers:
            tight = CHOICE_TIGHT.match(text, lead)
            if tight:
                label = _choice_label(tight)
                if ((allowed_tight_labels is None or label in allowed_tight_labels)
                        and not _is_abbreviated_marker(label, text[tight.end():], tight=True)):
                    markers[lead] = tight
    return (
        markers[key] for key in sorted(markers)
        if not _is_abbreviated_marker(_choice_label(markers[key]), text[markers[key].end():])
    )


def _choice_matches(text, *, inline=False, opened=False, image_offsets=(), allowed_tight_labels=None):
    matches = _choice_markers(
        text,
        image_offsets=image_offsets,
        allow_tight_start=True,
        allowed_tight_labels=allowed_tight_labels,
    )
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


def _bare_choice_a_match(blocks, index, image_offsets_by_index=(), *, max_lookahead=4):
    text = _text(blocks[index])
    match = BARE_CHOICE_A.match(text)
    if not match:
        return None
    checked = 0
    for next_index in range(index + 1, len(blocks)):
        next_block = blocks[next_index]
        next_text = _text(next_block)
        if not next_text.strip() and not next_block.cells:
            continue
        if (CHAPTER.match(next_text) or ANSWER_HEADING.match(next_text)
                or EXPLANATION.match(next_text) or INLINE_ANSWER.match(next_text)):
            return None
        next_number = QUESTION.match(next_text)
        if next_number and next_number['prefix']:
            return None
        next_offsets = image_offsets_by_index[next_index] if image_offsets_by_index else ()
        next_choices = _choice_matches(
            next_text,
            opened=True,
            image_offsets=next_offsets,
            allowed_tight_labels={'A', 'B'},
        )
        if next_choices:
            if _choice_label(next_choices[0]) == 'B':
                return match
            return None
        checked += 1
        if checked >= max_lookahead:
            break
    return None


def _bare_next_choice_match(blocks, index, existing_labels: set[str], image_offsets_by_index=(), *, max_lookahead=4):
    if not existing_labels:
        return None
    expected = chr(ord('A') + len(existing_labels))
    if expected in existing_labels or expected > 'F':
        return None
    if existing_labels != {chr(ord('A') + i) for i in range(len(existing_labels))}:
        return None
    text = _text(blocks[index])
    match = re.match(rf'^[ \t]*({expected})[ \t]+(?=\S)', text)
    if not match:
        return None
    rest = text[match.end():]
    if re.match(r'(?:và|hoặc|hay|là|đều|cũng|chỉ|trong|của|với|theo|để)\b', rest, re.I):
        return None
    if not (rest[0].isupper() or rest[0].isdigit() or rest[0] in '"“‘(['):
        return None
    if expected in ('B', 'C'):
        next_expected = chr(ord(expected) + 1)
        checked = 0
        for next_index in range(index + 1, len(blocks)):
            next_block = blocks[next_index]
            next_text = _text(next_block)
            if not next_text.strip() and not next_block.cells:
                continue
            if (CHAPTER.match(next_text) or ANSWER_HEADING.match(next_text)
                    or EXPLANATION.match(next_text) or INLINE_ANSWER.match(next_text)):
                return None
            next_number = QUESTION.match(next_text)
            if next_number and next_number['prefix']:
                return None
            next_offsets = image_offsets_by_index[next_index] if image_offsets_by_index else ()
            next_choices = _choice_matches(
                next_text,
                opened=True,
                image_offsets=next_offsets,
                allowed_tight_labels={expected, next_expected},
            )
            if next_choices:
                return match if _choice_label(next_choices[0]) == next_expected else None
            checked += 1
            if checked >= max_lookahead:
                break
        return None
    return match


def _numbered_choices(text, following, image_offsets=()):
    matches = _choice_matches(text, inline=True, image_offsets=image_offsets, allowed_tight_labels={'A'})
    if len(matches) != 1:
        return matches
    first = matches[0]
    lead = text[:first.start()].rstrip()
    second = _line_choice_match(following, allowed_tight_labels={'B'})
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
        other = _line_choice_match(neighbor, allowed_tight_labels={'B'})
        partner = 'B'
    else:
        number = QUESTION.match(previous)
        neighbor = previous[number.end():] if number else previous.lstrip()
        if number:
            inline = _numbered_choices(neighbor, text)
            other = inline[0] if len(inline) == 1 else None
        else:
            other = _line_choice_match(neighbor, allowed_tight_labels={'A'})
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
        matches = _choice_matches(
            text,
            opened=first_choice,
            image_offsets=image_offsets_by_index[next_index] if image_offsets_by_index else (),
            allowed_tight_labels={'B', 'C'} if first_choice else {'A'},
        )
        if not matches and not first_choice:
            bare_a = _bare_choice_a_match(blocks, next_index, image_offsets_by_index)
            if bare_a:
                matches = [bare_a]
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


def _looks_like_toc_continuation(blocks, index, image_offsets_by_index=(), *, max_lookahead=6):
    """Return True if upcoming non-empty lines look like a TOC entry rather than real content."""
    checked = 0
    for next_index in range(index + 1, len(blocks)):
        text = _text(blocks[next_index])
        if not text.strip():
            continue
        if TOC_LINE.search(text):
            return True
        number = QUESTION.match(text)
        if number:
            following = _text(blocks[next_index + 1]) if next_index + 1 < len(blocks) else ''
            offsets = image_offsets_by_index[next_index] if image_offsets_by_index else ()
            inline = _numbered_choices(text[number.end():], following,
                                       [p - number.end() for p in offsets if p >= number.end()])
            if number['prefix'] or _has_choice_group(blocks, next_index, number, inline, image_offsets_by_index):
                return False
        checked += 1
        if checked >= max_lookahead:
            break
    return False


def _chapter_continues_answer_table(blocks, index, image_offsets_by_index=()):
    """Return True if a CHAPTER line inside ANSWER_TABLE introduces more answer rows, not a new question chapter."""
    for next_index in range(index + 1, len(blocks)):
        block = blocks[next_index]
        text = _text(block)
        if not text.strip() and not block.cells:
            continue
        if block.kind == 'table_row' and block.cells:
            cells = [c.strip() for c in block.cells]
            if cells[0].casefold() in ('câu', 'câu hỏi', 'stt', 'đáp án', 'đáp án đúng'):
                return True
            if len(cells) >= 2 and cells[0].isdigit() and re.fullmatch('[A-Z]', cells[1], re.I):
                return True
            if ANSWER_TABLE_HEADER.match(text):
                return True
            pairs = list(ANSWER_PAIR.finditer(text))
            remainder = ANSWER_PAIR.sub('', text).strip(' ,;|\t\r\n')
            return bool(pairs and not remainder)
        if ANSWER_TABLE_HEADER.match(text):
            return True
        number = QUESTION.match(text)
        if number:
            following = _text(blocks[next_index + 1]) if next_index + 1 < len(blocks) else ''
            offsets = image_offsets_by_index[next_index] if image_offsets_by_index else ()
            inline = _numbered_choices(text[number.end():], following,
                                       [p - number.end() for p in offsets if p >= number.end()])
            if _has_choice_group(blocks, next_index, number, inline, image_offsets_by_index):
                return False
        pairs = list(ANSWER_PAIR.finditer(text))
        remainder = ANSWER_PAIR.sub('', text).strip(' ,;|\t\r\n')
        if pairs and not remainder:
            return True
        if len(pairs) == 1 and not text[:pairs[0].start()].strip():
            return True
        return False
    return True


def parse_document(document: ExtractedDocument) -> ParsedDocument:
    result = ParsedDocument(title=document.suggested_title, chapters=[], questions=[], answer_entries=[],
                            unclassified=[], issues=list(document.warnings))
    state = State.UNCLASSIFIED
    in_toc = False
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
            return (marker['chapter'] if marker else title).strip().casefold()

        covered = {chapter_key(e.chapter_hint) for e in result.answer_entries if e.chapter_hint}
        previous_covered = all(chapter_key(c.title) in covered for c in result.chapters if c.id != chapter.id)
        # An unnamed final table can cover earlier chapters that have no separate key.
        if previous_covered or any(CHAPTER.match(_text(b)) and not TOC_LINE.search(_text(b)) for b in blocks[index + 1:]):
            return chapter.title
        return None

    pending_table_target: list[TextRun] | None = None
    pending_table_rows: list[SourceBlock] = []

    def flush_pending_table():
        nonlocal pending_table_target, pending_table_rows
        if pending_table_target is not None and pending_table_rows:
            _append(pending_table_target, _format_markdown_table(pending_table_rows))
        pending_table_target = None
        pending_table_rows = []

    def append_table_row(target: list[TextRun], row_block: SourceBlock):
        nonlocal pending_table_target, pending_table_rows
        if pending_table_target is not target:
            flush_pending_table()
            pending_table_target = target
        pending_table_rows.append(row_block)

    for index, block in enumerate(blocks):
        text = _text(block)
        is_multi_col_table_row = block.kind == 'table_row' and bool(block.cells) and len(block.cells) >= 2
        if not text.strip() and not block.cells:
            flush_pending_table()
            if question is not None and any(block.id in a.get('block_ids', []) for a in document.anchors):
                if block.source not in question.source_refs:
                    question.source_refs.append(block.source)
                if state == State.CHOICES and question.choices:
                    question.choices[-1].source_refs.append(block.source)
            continue
        if TOC_HEADING.match(text) and not result.questions:
            flush_pending_table()
            in_toc = True
            continue
        if TOC_LINE.search(text) and state in (State.UNCLASSIFIED, State.CHAPTER):
            flush_pending_table()
            continue
        number = QUESTION.match(text)
        image_offsets = image_offsets_by_index[index]
        if state == State.CHOICES and question is not None:
            existing_labels = {choice_labels[c.id] for c in question.choices}
            allowed_tight = {chr(ord('A') + i) for i in range(len(existing_labels) + 2)} - existing_labels
        else:
            allowed_tight = {'A'}
        choices = [] if number else _choice_matches(
            text,
            opened=state == State.CHOICES,
            image_offsets=image_offsets,
            allowed_tight_labels=allowed_tight,
        )
        if not number and not choices and not is_multi_col_table_row and state == State.STEM:
            bare_a = _bare_choice_a_match(blocks, index, image_offsets_by_index)
            if bare_a:
                choices = [bare_a]
        elif not number and not choices and not is_multi_col_table_row and state == State.CHOICES and question is not None:
            bare_next = _bare_next_choice_match(
                blocks,
                index,
                {choice_labels[c.id] for c in question.choices},
                image_offsets_by_index,
            )
            if bare_next:
                choices = [bare_next]
        is_chapter = CHAPTER.match(text)
        heading = ANSWER_HEADING.match(text)
        following = _text(blocks[index + 1]) if index + 1 < len(blocks) else ''
        choice_offset = number.end() if number else 0
        inline_choices = _numbered_choices(text[choice_offset:], following,
                                          [p - choice_offset for p in image_offsets if p >= choice_offset]) if number else []
        starts_question = number and (number['prefix'] or state != State.STEM) and (
            (number['prefix'] and state not in (State.EXPLANATION, State.ANSWER_TABLE))
            or _has_choice_group(blocks, index, number, inline_choices, image_offsets_by_index)
        )
        if in_toc:
            if TOC_LINE.search(text):
                flush_pending_table()
                continue
            if starts_question:
                in_toc = False
            elif is_chapter and not _looks_like_toc_continuation(blocks, index, image_offsets_by_index):
                in_toc = False
            elif heading and not _looks_like_toc_continuation(blocks, index, image_offsets_by_index):
                in_toc = False
            else:
                flush_pending_table()
                continue
        if not result.questions and (is_chapter or heading) and _looks_like_toc_continuation(blocks, index, image_offsets_by_index, max_lookahead=2):
            flush_pending_table()
            continue
        if heading:
            flush_pending_table()
            state = State.ANSWER_TABLE
            answer_chapter_hint = (heading.group(1).strip() if heading.group(1) else None) or inherited_answer_chapter(index)
            table_numbers = []
            continue
        if is_chapter:
            flush_pending_table()
            if state == State.ANSWER_TABLE and _chapter_continues_answer_table(blocks, index, image_offsets_by_index):
                answer_chapter_hint = text.strip()
                continue
            chapter = ChapterDraft(id=uuid5(document.document_id, f'chapter:{block.id}'), title=text.strip(), order=len(result.chapters))
            result.chapters.append(chapter)
            question = None
            state = State.CHAPTER
            continue
        if state == State.ANSWER_TABLE and ANSWER_TABLE_HEADER.match(text):
            continue
        if state == State.CHOICES and block.kind == 'heading' and not choices and not starts_question:
            flush_pending_table()
            unclassified(block)
            question = None
            state = State.UNCLASSIFIED
            continue
        styled_heading = block.kind == 'heading' or (state == State.CHAPTER and all(r.bold for r in block.runs if r.text.strip()))
        subsection = re.match(r'^\s*(?:[IVXLCDM]+\s*[-–.:)]|\*)', text, re.I)
        if styled_heading and not number and not choices and not (state == State.ANSWER_TABLE and ANSWER_PAIR.search(text)):
            flush_pending_table()
            if state == State.CHAPTER and not subsection:
                chapter.title += ' ' + text.strip()
            else:
                state = State.UNCLASSIFIED
            question = None
            continue
        if block.kind == 'table_row' and block.cells:
            cells = [c.strip() for c in block.cells]
            if (cells[0].casefold() in ('câu', 'câu hỏi', 'stt')
                    and (any(c.casefold() in ('đáp án', 'đáp án đúng') for c in cells[1:])
                         or (len(cells) > 1 and all(c.isdigit() for c in cells[1:])))):
                flush_pending_table()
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
            remainder = ANSWER_PAIR.sub('', text).strip(' ,;|\t\r\n')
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
            flush_pending_table()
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
            flush_pending_table()
            unclassified(block)
            state = State.UNCLASSIFIED
            continue
        if block.source not in question.source_refs:
            question.source_refs.append(block.source)
        explanation = None if is_multi_col_table_row else EXPLANATION.match(text)
        inline_answer = None if is_multi_col_table_row else INLINE_ANSWER.match(text)
        if inline_answer and state == State.CHOICES:
            flush_pending_table()
            state = State.EXPLANATION
            explanation_block_ids_by_q.setdefault(question.id, set()).add(block.id)
            question.answer_evidence.append(Issue(code='explicit_answer', message=f'Đáp án: {inline_answer.group(1).upper()}',
                                                  question_id=question.id, source_refs=[block.source]))
            _append(question.explanation, slice_runs(block.runs, inline_answer.end()))
        elif explanation or state == State.EXPLANATION:
            state = State.EXPLANATION
            explanation_block_ids_by_q.setdefault(question.id, set()).add(block.id)
            if is_multi_col_table_row:
                append_table_row(question.explanation, block)
            else:
                flush_pending_table()
                _append(question.explanation, slice_runs(block.runs, explanation.end()) if explanation else block.runs)
        elif choices:
            flush_pending_table()
            previous = _text(blocks[index - 1]) if index else ''
            choices = _with_column_choice(text[choice_offset:], choices, previous, following)
            for i, match in enumerate(choices):
                end = choice_offset + choices[i + 1].start() if i + 1 < len(choices) else len(text)
                label = _choice_label(match)
                content = slice_runs(block.runs, choice_offset + match.end(), end)
                if (question.choices
                        and choice_labels.get(question.choices[-1].id) == label
                        and not ''.join(r.text for r in question.choices[-1].content).strip()
                        and not question.choices[-1].images
                        and ''.join(r.text for r in content).strip()):
                    question.choices[-1].content = content
                    if block.source not in question.choices[-1].source_refs:
                        question.choices[-1].source_refs.append(block.source)
                    continue
                choice_id = uuid5(question.id, f'choice:{len(question.choices)}')
                choice_labels[choice_id] = label
                question.choices.append(ChoiceDraft(id=choice_id, content=content, source_refs=[block.source]))
            state = State.CHOICES
        elif state == State.CHOICES and (is_multi_col_table_row or not re.match(r'^\s*Đáp án', text, re.I)):
            if is_multi_col_table_row:
                append_table_row(question.choices[-1].content, block)
            else:
                flush_pending_table()
                _append(question.choices[-1].content, block.runs)
            if block.source not in question.choices[-1].source_refs:
                question.choices[-1].source_refs.append(block.source)
        else:
            if is_multi_col_table_row:
                append_table_row(question.stem, block)
            else:
                flush_pending_table()
                _append(question.stem, block.runs)
    flush_pending_table()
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
