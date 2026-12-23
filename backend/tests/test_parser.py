import importlib
import json
import pytest
from pathlib import Path
from uuid import uuid4

from app.imports.schemas import ExtractedDocument, SourceBlock, SourceRef, TextRun
from fixtures.generate_documents import generate_documents


def fixture_parsed(tmp_path):
    reader = importlib.import_module('app.imports.readers.pdf')
    parser = importlib.import_module('app.imports.parser')
    document = reader.read_pdf(generate_documents(tmp_path)['mixed'], uuid4())
    return parser.parse_document(document)


def labels():
    return json.loads((Path(__file__).parent / 'fixtures/pdf_cases.json').read_text(encoding='utf-8'))['mixed']


def test_mixed_question_formats(tmp_path):
    result = fixture_parsed(tmp_path)
    assert [c.title for c in result.chapters] == labels()['chapters']
    assert [q.source_number for q in result.questions] == labels()['numbers']
    assert [len(q.choices) for q in result.questions] == labels()['choice_counts']
    q = result.questions[0]
    assert 'và tiếp tục ở trang hai.' in ''.join(r.text for r in q.stem)
    assert {r.page for r in q.source_refs} >= {1, 2, 3}
    assert len({q.id for q in result.questions}) == 4
    assert result.questions[0].chapter_id != result.questions[2].chapter_id


def test_explanation_contains_question_markers(tmp_path):
    result = fixture_parsed(tmp_path)
    explanation = ''.join(r.text for r in result.questions[0].explanation)
    for fragment in labels()['explanation_fragments']:
        assert fragment in explanation
    assert len(result.questions) == 4
    assert 'Kết thúc lời giải' not in ''.join(r.text for r in result.questions[1].stem)


def test_answer_table_at_chapter_end(tmp_path):
    result = fixture_parsed(tmp_path)
    assert [[e.chapter_hint, e.source_number, e.choice_label] for e in result.answer_entries] == labels()['answer_entries']
    assert result.answer_entries[0].source_refs[0].page == 3


def document_from_lines(lines):
    doc_id = uuid4()
    return ExtractedDocument(document_id=doc_id, suggested_title='Test', warnings=[], blocks=[
        SourceBlock(id=f'b{i}', order=i, kind='paragraph', runs=[TextRun(text=t)],
                    source=SourceRef(document_id=doc_id, block_ids=[f'b{i}'], page=1))
        for i, t in enumerate(lines)
    ])


def parse_lines(lines):
    return importlib.import_module('app.imports.parser').parse_document(document_from_lines(lines))


def test_colored_heading_after_choice_does_not_bleed_into_last_choice():
    from app.imports.answers import resolve_inline_answers
    document = document_from_lines(['Câu 1. Khi nào?', 'A. 1945', 'B. 1946',
                                    'C. 1947', 'D. 15/8/1947',
                                    '2. Đường lối kháng chiến toàn quốc (1946 - 1950)',
                                    'Câu 2. Tiếp theo?', 'A. Một', 'B. Hai'])
    document.blocks[3].runs = [TextRun(text='C. 1947', bold=True, underline=True)]
    document.blocks[5].kind = 'heading'
    document.blocks[5].runs = [TextRun(text=document.blocks[5].runs[0].text, bold=True, color='#FF0000')]
    parsed = importlib.import_module('app.imports.parser').parse_document(document)
    question = resolve_inline_answers(parsed).questions[0]
    assert ''.join(r.text for r in question.choices[-1].content) == '15/8/1947'
    assert question.correct_choice_id == question.choices[2].id
    assert not any(i.code == 'answer_conflict' for i in question.issues)
    assert [b.id for b in parsed.unclassified] == ['b5']
    assert [q.source_number for q in parsed.questions] == ['1', '2']


@pytest.mark.parametrize('next_question', ['Câu 2. Hỏi tiếp?', '2. Hỏi tiếp?'])
def test_heading_styled_next_question_after_choices_is_preserved(next_question):
    document = document_from_lines(['Câu 1. Hỏi?', 'A. Một', 'B. Hai',
                                    next_question, 'A. Ba', 'B. Bốn'])
    document.blocks[3].kind = 'heading'
    document.blocks[3].runs = [TextRun(text=next_question, bold=True)]
    parsed = importlib.import_module('app.imports.parser').parse_document(document)
    assert [q.source_number for q in parsed.questions] == ['1', '2']
    assert [[''.join(r.text for r in c.content) for c in q.choices]
            for q in parsed.questions] == [['Một', 'Hai'], ['Ba', 'Bốn']]
    assert ''.join(r.text for r in parsed.questions[1].stem) == 'Hỏi tiếp?'
    assert parsed.unclassified == []


@pytest.mark.parametrize('a,b', [('A. ', 'B. '), ('A) ', 'B) '), ('(A) ', '(B) '), ('a. ', 'b. ')])
def test_choice_prefix_removed_across_styled_runs(a, b):
    document = document_from_lines(['Câu 1. Ai?', a + 'C. Mác', b + 'V.I. Lênin'])
    document.blocks[1].runs = [TextRun(text=a[:1], bold=True),
                               TextRun(text=a[1:] + 'C. Mác', bold=True, underline=True,
                                       color='#FF0000', highlight='#FFFF00')]
    question = importlib.import_module('app.imports.parser').parse_document(document).questions[0]
    assert [''.join(r.text for r in c.content) for c in question.choices] == ['C. Mác', 'V.I. Lênin']
    assert question.choices[0].content == [TextRun(text='C. Mác', bold=True, underline=True,
                                                color='#FF0000', highlight='#FFFF00')]


@pytest.mark.parametrize('heading', [True, False])
def test_trailing_table_does_not_inherit_last_of_multiple_unanswered_chapters(heading):
    lines = ['Chương 1', 'Câu 1. Hỏi?', 'A. Một', 'B. Hai',
             'Chương 2', 'Câu 1. Hỏi tiếp?', 'A. Ba', 'B. Bốn']
    doc = document_from_lines(lines + (['BẢNG ĐÁP ÁN'] if heading else []) + ['Câu Đáp án', '1 A'])
    for block, cells in zip(doc.blocks[-2:], [['Câu', 'Đáp án'], ['1', 'A']], strict=True):
        block.kind = 'table_row'
        block.cells = cells
    result = importlib.import_module('app.imports.parser').parse_document(doc)
    assert len(result.answer_entries) == 1
    assert result.answer_entries[0].chapter_hint is None


def test_trailing_table_inherits_chapter_when_previous_chapters_have_keys():
    result = parse_lines(['Chương 1', 'Câu 1. Hỏi?', 'A. Một', 'B. Hai', 'BẢNG ĐÁP ÁN', '1. A',
                          'Chương 2', 'Câu 1. Hỏi tiếp?', 'A. Ba', 'B. Bốn', 'BẢNG ĐÁP ÁN', '1. B'])
    assert [(e.chapter_hint, e.choice_label) for e in result.answer_entries] == [('Chương 1', 'A'), ('Chương 2', 'B')]


def text_of(runs):
    return ''.join(r.text for r in runs)


def test_case1_real_question_after_explanation_with_abbreviated_name():
    result = parse_lines(['Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Lời giải: C. Mác và V.I. Lênin',
                          'Câu 2. Ai?', 'C. Mác và V.I. Lênin nghiên cứu gì?', 'A. Một', 'B. Hai'])
    assert [len(q.choices) for q in result.questions] == [2, 2]
    assert 'C. Mác và V.I. Lênin' in text_of(result.questions[1].stem)
    assert text_of(result.questions[0].explanation) == 'C. Mác và V.I. Lênin'


def test_case2_prose_choice_mentions_do_not_end_explanation():
    result = parse_lines(['Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Lời giải:',
                          'Câu 2: Ví dụ C. Mác và V.I. Lênin', 'Ta xét A. trước rồi B. sau.'])
    assert len(result.questions) == 1
    assert 'Ta xét A. trước rồi B. sau.' in text_of(result.questions[0].explanation)


def test_case3_numbered_stem_and_choice_continuations_are_not_questions():
    result = parse_lines(['Câu 1. Xét các ý', '1. Ý một', '2. Ý hai', 'A. Đúng', '1. Chi tiết', 'B. Sai'])
    assert len(result.questions) == 1
    assert text_of(result.questions[0].stem) == 'Xét các ý\n1. Ý một\n2. Ý hai'
    assert len(result.questions[0].choices) == 2
    assert '1. Chi tiết' in text_of(result.questions[0].choices[0].content)


def test_case3_numbered_list_directly_before_choices_stays_in_stem():
    result = parse_lines(['Câu 1. Xét các ý', '1. Ý một', '2. Ý hai', 'A. Đúng', 'B. Sai'])
    assert len(result.questions) == 1
    assert text_of(result.questions[0].stem) == 'Xét các ý\n1. Ý một\n2. Ý hai'
    assert len(result.questions[0].choices) == 2


def test_real_question_with_numbered_list_can_end_explanation():
    result = parse_lines(['Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Lời giải: Xong',
                          'Câu 2. Xét các ý', '1. Ý một', '2. Ý hai', 'A. Đúng', 'B. Sai'])
    assert [len(q.choices) for q in result.questions] == [2, 2]
    assert text_of(result.questions[1].stem) == 'Xét các ý\n1. Ý một\n2. Ý hai'


@pytest.mark.parametrize('a,b', [('A.', 'B.'), ('A)', 'B)'), ('(A)', '(B)')])
def test_case4_names_preserved_in_stem_choices_and_explanation(a, b):
    result = parse_lines(['Bài 1. Học thuyết', 'V.I. Lênin và C. Mác',
                          f'{a} Chủ nghĩa C. Mác và V.I. Lênin   {b} Khác',
                          'Giải thích: C. Mác và V.I. Lênin', 'V.I. Lênin tiếp tục C. Mác'])
    assert len(result.questions) == 1
    q = result.questions[0]
    assert text_of(q.stem) == 'Học thuyết\nV.I. Lênin và C. Mác'
    assert [text_of(c.content).strip() for c in q.choices] == ['Chủ nghĩa C. Mác và V.I. Lênin', 'Khác']
    assert text_of(q.explanation) == 'C. Mác và V.I. Lênin\nV.I. Lênin tiếp tục C. Mác'


def test_inline_group_on_question_line_can_end_explanation():
    result = parse_lines(['Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Lời giải: Xong',
                          'Câu 2. Chọn A. Chủ nghĩa C. Mác B. V.I. Lênin'])
    assert [len(q.choices) for q in result.questions] == [2, 2]
    assert text_of(result.questions[1].stem).strip() == 'Chọn'


@pytest.mark.parametrize('heading,hint', [('Bảng đáp án Chương 1', 'Chương 1'),
    ('Bảng đáp án Chương 1. Kiểm thử', 'Chương 1. Kiểm thử'), ('Đáp án Phần II', 'Phần II')])
def test_case5_answer_heading_sets_own_chapter(heading, hint):
    result = parse_lines(['Chương 1', 'Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Chương 2', heading, '1. A'])
    assert [(e.chapter_hint, e.choice_label) for e in result.answer_entries] == [(hint, 'A')]
    assert len(result.questions) == 1


def test_case5_chapter_inside_answer_table_stays_in_table():
    result = parse_lines(['Chương 1', 'Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Chương 2',
                          'Bảng đáp án', 'Chương 1', '1. A', 'Chương 2', '1. B',
                          'Câu 2. Hỏi tiếp', 'A. Ba', 'B. Bốn'])
    assert [c.title for c in result.chapters] == ['Chương 1', 'Chương 2']
    assert [(e.chapter_hint, e.choice_label) for e in result.answer_entries] == [('Chương 1', 'A'), ('Chương 2', 'B')]
    assert [len(q.choices) for q in result.questions] == [2, 2]


@pytest.mark.parametrize('marker,explanation', [('Đáp án: B. Vì B đúng', 'Vì B đúng'), ('Đáp án là B', '')])
def test_answer_line_is_removed_from_stem_and_keeps_explanation(marker, explanation):
    from app.imports.answers import resolve_inline_answers
    result = resolve_inline_answers(parse_lines(['Câu 1. Hỏi', 'A. Một', 'B. Hai', marker]))
    q = result.questions[0]
    assert text_of(q.stem) == 'Hỏi'
    assert text_of(q.explanation) == explanation
    assert text_of(q.choices[1].content) == 'Hai'
    assert q.correct_choice_id == q.choices[1].id


def test_unclassified_and_answer_list_are_preserved():
    parser = importlib.import_module('app.imports.parser')
    result = parser.parse_document(document_from_lines(['Nội dung chưa phân loại', 'Chương 1', 'Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Đáp án', '1. B', 'không thể phân tích']))
    assert [e.choice_label for e in result.answer_entries] == ['B']
    assert len(result.unclassified) == 2
    assert 'unclassified_block' in {i.code for i in result.issues}


def test_explanation_numbered_paragraph_is_not_a_new_question():
    parser = importlib.import_module('app.imports.parser')
    result = parser.parse_document(document_from_lines(['Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Lời giải:', 'Câu 2. Đây là ví dụ trong lời giải', 'A. Đây là ký hiệu', 'Đoạn cuối']))
    assert len(result.questions) == 1
    assert 'Đoạn cuối' in ''.join(r.text for r in result.questions[0].explanation)


def test_answer_table_without_heading_keeps_explanation_cells():
    parser = importlib.import_module('app.imports.parser')
    doc = document_from_lines(['Chương 1', 'Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Câu Đáp án Lời giải', '1 B Vì có bằng chứng'])
    for block, cells in zip(doc.blocks[-2:], [['Câu', 'Đáp án', 'Lời giải'], ['1', 'B', 'Vì có bằng chứng']], strict=True):
        block.kind = 'table_row'
        block.cells = cells
    result = parser.parse_document(doc)
    assert len(result.answer_entries) == 1
    assert result.answer_entries[0].choice_label == 'B'
    assert ''.join(r.text for r in result.answer_entries[0].explanation) == 'Vì có bằng chứng'


def test_answer_list_keeps_explanation_and_horizontal_table():
    parser = importlib.import_module('app.imports.parser')
    doc = document_from_lines(['Chương 1', 'Đáp án', '1. B - Vì có bằng chứng', 'Câu 2 3', 'Đáp án A C'])
    for block, cells in zip(doc.blocks[-2:], [['Câu', '2', '3'], ['Đáp án', 'A', 'C']], strict=True):
        block.kind = 'table_row'
        block.cells = cells
    result = parser.parse_document(doc)
    assert [(e.source_number, e.choice_label) for e in result.answer_entries] == [('1', 'B'), ('2', 'A'), ('3', 'C')]
    assert 'Vì có bằng chứng' in ''.join(r.text for r in result.answer_entries[0].explanation)


@pytest.mark.parametrize('line,expected', [
    ('Câu 1.A. Một B. Hai C. Ba D. Bốn', ['Một ', 'Hai ', 'Ba ', 'Bốn']),
    ('1)A) Một B) Hai', ['Một ', 'Hai']),
])
def test_inline_choices_touching_question_number_keep_first_choice(line, expected):
    q, = parse_lines([line]).questions
    assert text_of(q.stem) == ''
    assert [text_of(c.content) for c in q.choices] == expected


@pytest.mark.parametrize('rows,expected_answers,next_number', [
    (['Bảng đáp án', 'Chương 1', '1. A', '2. B', '1. Câu mới sau bảng?'], [('1', 'A'), ('2', 'B')], '1'),
    (['Đáp án', '1. A', '2. Câu hai?'], [('1', 'A')], '2'),
])
def test_numbered_answer_rows_stay_in_table_before_bare_question(rows, expected_answers, next_number):
    result = parse_lines(['Chương 1', *rows, 'A. Một', 'B. Hai'])
    assert [(e.source_number, e.choice_label) for e in result.answer_entries] == expected_answers
    assert {e.chapter_hint for e in result.answer_entries} == {'Chương 1'}
    q, = result.questions
    assert q.source_number == next_number
    assert text_of(q.stem) == rows[-1].split('. ', 1)[1]
    assert [text_of(c.content) for c in q.choices] == ['Một', 'Hai']


def test_explanation_numbered_steps_do_not_claim_bare_questions_choices():
    result = parse_lines(['Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Lời giải:', '1. Bước một',
                          '2. Bước hai', '2. Câu hỏi hai?', 'A. Đúng', 'B. Sai'])
    first, second = result.questions
    assert text_of(first.explanation) == '1. Bước một\n2. Bước hai'
    assert second.source_number == '2'
    assert text_of(second.stem) == 'Câu hỏi hai?'
    assert [text_of(c.content) for c in second.choices] == ['Đúng', 'Sai']


@pytest.mark.parametrize('lines', [
    ['1. Câu hỏi mới?', 'A. Đúng', 'B. Sai'],
    ['1. Chọn phát biểu đúng', 'A. Đúng', 'B. Sai'],
    ['1. Câu hỏi mới A. Đúng B. Sai'],
])
def test_explanation_explicit_example_does_not_claim_later_bare_question(lines):
    result = parse_lines(['Câu 9. Hỏi', 'A. Một', 'B. Hai', 'Lời giải:', 'Câu 2. Ví dụ', *lines])
    first, second = result.questions
    assert text_of(first.explanation) == 'Câu 2. Ví dụ'
    assert second.source_number == '1'
    assert [text_of(c.content).strip() for c in second.choices] == ['Đúng', 'Sai']


def test_numbered_choice_continuation_still_allows_question_to_end_explanation():
    result = parse_lines(['Câu 1. Hỏi', 'A. Một', 'B. Hai', 'Lời giải: Xong', '2. Hỏi tiếp',
                          'A. Đúng', '1. Chi tiết', 'B. Sai'])
    first, second = result.questions
    assert text_of(first.explanation) == 'Xong'
    assert text_of(second.choices[0].content) == 'Đúng\n1. Chi tiết'
    assert text_of(second.choices[1].content) == 'Sai'


@pytest.mark.parametrize('line,stem,following,expected', [
    ('Câu 1. A. Một', '', ['B. Hai', 'C. Ba', 'D. Bốn'], ['Một', 'Hai', 'Ba', 'Bốn']),
    ('Câu 1. Chọn: A. Một', 'Chọn: ', ['B. Hai', 'C. Ba', 'D. Bốn'], ['Một', 'Hai', 'Ba', 'Bốn']),
    ('Câu 1. Chọn? (A) Một', 'Chọn? ', ['(B) Hai'], ['Một', 'Hai']),
])
def test_first_choice_on_question_line_continues_on_next_line(line, stem, following, expected):
    q, = parse_lines([line, *following]).questions
    assert text_of(q.stem) == stem
    assert [text_of(c.content) for c in q.choices] == expected


def test_first_choice_on_question_line_can_end_explanation():
    result = parse_lines(['Câu 1. Hỏi', 'A. X', 'B. Y', 'Lời giải: Z', 'Câu 2. A. Một', 'B. Hai'])
    first, second = result.questions
    assert text_of(first.explanation) == 'Z'
    assert second.source_number == '2'
    assert [text_of(c.content) for c in second.choices] == ['Một', 'Hai']


@pytest.mark.parametrize('first,second,expected', [
    ('A. Một   C. Ba', 'B. Hai   D. Bốn', ['Một', 'Hai', 'Ba', 'Bốn']),
    ('A. Chủ nghĩa C. Mác\tC. Ba', 'B. V.I. Lênin', ['Chủ nghĩa C. Mác', 'V.I. Lênin', 'Ba']),
    ('A. Một C. Ba', 'B. Hai D. Bốn', ['Một', 'Hai', 'Ba', 'Bốn']),
])
def test_vertical_choice_columns_preserve_label_order_and_names(first, second, expected):
    q, = parse_lines(['Câu 1. Hỏi?', first, second]).questions
    assert [text_of(c.content).strip() for c in q.choices] == expected


@pytest.mark.parametrize('suffix,explanation', [('', ''), ('. Vì đúng', 'Vì đúng'), (': Vì đúng', 'Vì đúng')])
def test_parenthesized_answer_line_consumes_separator(suffix, explanation):
    q, = parse_lines(['Câu 1. Hỏi', 'A. Một', 'B. Hai', f'Đáp án: (B){suffix}']).questions
    assert [e.message for e in q.answer_evidence] == ['Đáp án: B']
    assert text_of(q.explanation) == explanation


@pytest.mark.parametrize('intro', ['CHƯƠNG NHẬP MÔN', 'Chương mở đầu'])
def test_multiline_chapters_ignore_subheadings(intro):
    doc = document_from_lines([intro, 'NỘI DUNG NHẬP MÔN', 'Câu 1. Hỏi?', 'A. Một', 'B. Hai',
        'Chương 1', 'LỊCH SỬ', 'VIỆT NAM', 'I - Mục con', '* MỘT SỐ CÂU HỎI...',
        'Câu 2. Hỏi?', 'A. Một', 'B. Hai', 'Chương 2'])
    for i in [0, 1, 5, 6, 7, 8, 9, 13]:
        doc.blocks[i].kind = 'heading'
        doc.blocks[i].runs[0].bold = True
        doc.blocks[i].runs[0].color = '#FF0000'
    result = importlib.import_module('app.imports.parser').parse_document(doc)
    assert [c.title for c in result.chapters] == [intro + ' NỘI DUNG NHẬP MÔN', 'Chương 1 LỊCH SỬ VIỆT NAM']
    assert len(result.questions) == 2
    assert [q.chapter_id for q in result.questions] == [c.id for c in result.chapters]


def test_bold_content_inside_choice_is_preserved():
    doc = document_from_lines(['Chương 1', 'Câu 1. Hỏi?', 'A. Một', 'nội dung đậm', 'B. Hai'])
    doc.blocks[3].runs[0].bold = True
    result = importlib.import_module('app.imports.parser').parse_document(doc)
    assert 'nội dung đậm' in ''.join(r.text for r in result.questions[0].choices[0].content)
