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


@pytest.mark.parametrize('answer_heading,expected_hint', [
    ('ĐÁP ÁN CHƯƠNG NHẬP MÔN', 'CHƯƠNG NHẬP MÔN'),
    ('Đáp án Chương mở đầu', 'Chương mở đầu'),
    ('Bảng đáp án Chương nhap mon', 'Chương nhap mon'),
    ('Đáp án Phần mo dau:', 'Phần mo dau'),
])
def test_answer_heading_supports_intro_chapters_without_bleeding_into_last_question(answer_heading, expected_hint):
    result = parse_lines([
        'CHƯƠNG NHẬP MÔN: ĐỐI TƯỢNG NGHIÊN CỨU',
        'Câu 50: Mục tiêu của môn học là gì?',
        'A. Một',
        'B. Hai',
        'C. Ba',
        'D. Bốn',
        answer_heading,
        'Câu Câu',
        '1 B 50 B',
    ])
    assert len(result.questions) == 1
    q50 = result.questions[0]
    assert text_of(q50.stem) == 'Mục tiêu của môn học là gì?'
    assert [text_of(c.content) for c in q50.choices] == ['Một', 'Hai', 'Ba', 'Bốn']
    assert [(e.chapter_hint, e.source_number, e.choice_label) for e in result.answer_entries] == [
        (expected_hint, '1', 'B'),
        (expected_hint, '50', 'B'),
    ]
    assert result.unclassified == []


def test_toc_is_skipped_and_chapter_after_answer_table_splits_cleanly():
    doc = document_from_lines([
        'MỤC LỤC',
        '* MỘT SỐ CÂU HỎI GIỚI THIỆU ....................................................... 3',
        'ĐÁP ÁN CHƯƠNG NHẬP MÔN ........................................................... 12',
        'Chương 1: ĐẢNG CỘNG SẢN VIỆT NAM RA ĐỜI VÀ LÃNH ĐẠO',
        'GIÀNH CHÍNH QUYỀN (1930 - 1945) .................................................. 13',
        'ĐÁP ÁN CHƯƠNG I .................................................................. 50',
        'Chương 2: ĐẢNG LÃNH ĐẠO HAI CUỘC KHÁNG CHIẾN',
        '(387 câu) ........................................................................ 52',
        'ĐÁP ÁN CHƯƠNG II .................................................................',
        'CHƯƠNG NHẬP MÔN: ĐỐI TƯỢNG',
        'Câu 1: Câu mở đầu?',
        'A. Một',
        'B. Hai',
        'ĐÁP ÁN CHƯƠNG NHẬP MÔN',
        'Câu Câu',
        '1 B',
        'Chương 1: ĐẢNG CỘNG SẢN VIỆT NAM',
        'I - GIAI ĐOẠN 1930 - 1945',
        'Câu 1: Câu chương 1?',
        'A. Ba',
        'B. Bốn',
        'ĐÁP ÁN CHƯƠNG 1',
        'Câu Câu Câu',
        '1 A',
        'Chương 2: ĐẢNG LÃNH ĐẠO KHÁNG CHIẾN',
        'I - KHÁNG CHIẾN CHỐNG PHÁP',
        '1. Giai đoạn 1945 - 1946',
        'Câu 1: Câu chương 2?',
        'A. Năm',
        'B. Sáu',
        'ĐÁP ÁN CHƯƠNG 2',
        'Câu Câu',
        '1 B',
    ])
    for idx in (17, 25, 26):
        doc.blocks[idx].kind = 'heading'
        doc.blocks[idx].runs[0].bold = True
    result = importlib.import_module('app.imports.parser').parse_document(doc)
    assert [c.title for c in result.chapters] == [
        'CHƯƠNG NHẬP MÔN: ĐỐI TƯỢNG',
        'Chương 1: ĐẢNG CỘNG SẢN VIỆT NAM',
        'Chương 2: ĐẢNG LÃNH ĐẠO KHÁNG CHIẾN',
    ]
    assert len(result.questions) == 3
    assert [q.chapter_id for q in result.questions] == [c.id for c in result.chapters]
    assert [(e.chapter_hint, e.source_number, e.choice_label) for e in result.answer_entries] == [
        ('CHƯƠNG NHẬP MÔN', '1', 'B'),
        ('CHƯƠNG 1', '1', 'A'),
        ('CHƯƠNG 2', '1', 'B'),
    ]


def test_tight_choice_prefix_without_space_avoids_abbreviations():
    result = parse_lines([
        'Câu 368: Phương hướng cơ bản là gì?',
        'C.Mác và P.S. từng bàn về vấn đề này.',
        'A.Tiếp tục hoàn thiện thể chế kinh tế thị trường',
        'B.Đẩy mạnh công nghiệp hóa, hiện đại hóa',
        'C.Mác khẳng định vai trò quyết định của quần chúng',
        'P.S. Ghi chú bổ sung cho phương án B',
        'C.Phát triển văn hóa, con người Việt Nam',
        'D)Tăng cường quốc phòng và an ninh nhân dân',
    ])
    assert len(result.questions) == 1
    q = result.questions[0]
    assert 'C.Mác và P.S.' in text_of(q.stem)
    assert [text_of(c.content) for c in q.choices] == [
        'Tiếp tục hoàn thiện thể chế kinh tế thị trường',
        'Đẩy mạnh công nghiệp hóa, hiện đại hóa\nC.Mác khẳng định vai trò quyết định của quần chúng\nP.S. Ghi chú bổ sung cho phương án B',
        'Phát triển văn hóa, con người Việt Nam',
        'Tăng cường quốc phòng và an ninh nhân dân',
    ]


def test_bare_choice_a_missing_dot_with_following_b_preserves_inline_answer_formatting():
    from app.imports.answers import resolve_inline_answers

    doc = document_from_lines([
        'Câu 155: Thời gian diễn ra sự kiện là khi nào?',
        'A Cuối năm 1930, đầu năm 1931',
        'tại các tỉnh miền Trung',
        'B. Đầu năm 1932',
        'C. Giữa năm 1935',
        'D. Cuối năm 1939',
        'Câu 156: Hãy đọc câu sau:',
        'A student studies Vietnamese history.',
        'A. Đúng',
        'B. Sai',
    ])
    # Mark bare choice A as bold + underline (inline answer style in CĐA).
    doc.blocks[1].runs[0].bold = True
    doc.blocks[1].runs[0].underline = True
    doc.blocks[2].runs[0].bold = True
    doc.blocks[2].runs[0].underline = True

    parsed = resolve_inline_answers(importlib.import_module('app.imports.parser').parse_document(doc))
    assert [q.source_number for q in parsed.questions] == ['155', '156']

    q155 = parsed.questions[0]
    assert [text_of(c.content) for c in q155.choices] == [
        'Cuối năm 1930, đầu năm 1931\ntại các tỉnh miền Trung',
        'Đầu năm 1932',
        'Giữa năm 1935',
        'Cuối năm 1939',
    ]
    assert q155.correct_choice_id == q155.choices[0].id

    q156 = parsed.questions[1]
    assert 'A student studies Vietnamese history.' in text_of(q156.stem)
    assert [text_of(c.content) for c in q156.choices] == ['Đúng', 'Sai']


def test_bare_choice_d_missing_dot_and_empty_duplicate_choice_marker():
    result = parse_lines([
        'Câu 175: Thời gian nào diễn ra sự kiện?',
        'A. Ngày 19/2/1951',
        'B. Ngày 21/7/1952',
        'C. Ngày 22/7/1954',
        'D Ngày 13/5/1957',
        'Câu 183: Mục đích của đường lối đổi mới?',
        'A. Phương án A',
        'B.',
        'B. Phương án B thực sự',
        'C. Phương án C',
        'D. Phương án D',
    ])
    assert [q.source_number for q in result.questions] == ['175', '183']
    assert [text_of(c.content) for c in result.questions[0].choices] == [
        'Ngày 19/2/1951',
        'Ngày 21/7/1952',
        'Ngày 22/7/1954',
        'Ngày 13/5/1957',
    ]
    assert [text_of(c.content) for c in result.questions[1].choices] == [
        'Phương án A',
        'Phương án B thực sự',
        'Phương án C',
        'Phương án D',
    ]


def test_question_prefix_without_space_splits_cleanly():
    from app.imports.readers.pdf import _PROTECTED_EDGE_RE, _PROTECTED_LINE_PREFIX_RE

    result = parse_lines([
        'Câu 144: Nội dung câu 144?',
        'A. Phương án A144',
        'B. Phương án B144',
        'C. Phương án C144',
        'D. Phương án D144',
        'Câu145: Nội dung câu 145?',
        'A. Phương án A145',
        'B. Phương án B145',
        'C. Phương án C145',
        'D. Phương án D145',
        'Câu166: Nội dung câu 166?',
        'A. Phương án A166',
        'B. Phương án B166',
        'C. Phương án C166',
        'D. Phương án D166',
        'Bài1. Nội dung bài 1?',
        'A. Một',
        'B. Hai',
    ])
    assert [q.source_number for q in result.questions] == ['144', '145', '166', '1']
    assert [text_of(q.stem) for q in result.questions] == [
        'Nội dung câu 144?',
        'Nội dung câu 145?',
        'Nội dung câu 166?',
        'Nội dung bài 1?',
    ]
    assert [len(q.choices) for q in result.questions] == [4, 4, 4, 2]
    assert text_of(result.questions[0].choices[-1].content) == 'Phương án D144'
    assert text_of(result.questions[1].choices[-1].content) == 'Phương án D145'
    assert text_of(result.questions[2].choices[-1].content) == 'Phương án D166'
    for sample in ('Câu145: Nội dung', 'Câu166: Nội dung', 'Bài1. Nội dung'):
        assert _PROTECTED_EDGE_RE.match(sample)
        assert _PROTECTED_LINE_PREFIX_RE.match(sample)
    assert not _PROTECTED_EDGE_RE.match('Chương3: Nội dung')
    assert not _PROTECTED_LINE_PREFIX_RE.match('Chương3: Nội dung')
    assert _PROTECTED_EDGE_RE.match('Chương 3: Nội dung')
    assert _PROTECTED_LINE_PREFIX_RE.match('Chương 3: Nội dung')


def _table_block(doc_id, order, cells, runs=None):
    return SourceBlock(
        id=f'b{order}',
        order=order,
        kind='table_row',
        cells=cells,
        runs=runs if runs is not None else [TextRun(text='\t'.join(cells))],
        source=SourceRef(document_id=doc_id, block_ids=[f'b{order}'], page=1),
    )


def _para_block(doc_id, order, text, *, bold=False, italic=False):
    return SourceBlock(
        id=f'b{order}',
        order=order,
        kind='paragraph',
        runs=[TextRun(text=text, bold=bold, italic=italic)],
        source=SourceRef(document_id=doc_id, block_ids=[f'b{order}'], page=1),
    )


def test_stem_and_explanation_tables_render_as_markdown_tables():
    doc_id = uuid4()
    blocks = [
        _para_block(doc_id, 0, 'Câu 1. Quan sát bảng số liệu sau:', bold=True),
        _table_block(doc_id, 1, ['Hướng dẫn', 'Biểu thức']),
        _table_block(doc_id, 2, ['A', 'a | b', 'Dòng 1\nDòng 2', '100']),
        _table_block(doc_id, 3, ['B', 'c', '']),
        _para_block(doc_id, 4, 'Nhận xét nào đúng?', italic=True),
        _para_block(doc_id, 5, 'A. Nhận xét 1'),
        _para_block(doc_id, 6, 'B. Nhận xét 2'),
        _para_block(doc_id, 7, 'Lời giải: Đối chiếu bảng kết quả:'),
        _table_block(doc_id, 8, ['Bước', 'Công thức', 'Kết quả']),
        _table_block(doc_id, 9, ['1', '|x| = 2', 'x = 2\nhoặc x = -2']),
    ]
    doc = ExtractedDocument(document_id=doc_id, suggested_title='Tables', warnings=[], blocks=blocks)
    result = importlib.import_module('app.imports.parser').parse_document(doc)
    assert len(result.questions) == 1
    q = result.questions[0]
    assert text_of(q.stem) == (
        'Quan sát bảng số liệu sau:\n'
        '| Hướng dẫn | Biểu thức |  |  |\n'
        '| --- | --- | --- | --- |\n'
        '| A | a \\| b | Dòng 1 Dòng 2 | 100 |\n'
        '| B | c |  |  |\n'
        'Nhận xét nào đúng?'
    )
    assert any(r.bold and 'Quan sát bảng số liệu sau:' in r.text for r in q.stem)
    assert any(r.italic and 'Nhận xét nào đúng?' in r.text for r in q.stem)
    assert [text_of(c.content) for c in q.choices] == ['Nhận xét 1', 'Nhận xét 2']
    assert text_of(q.explanation) == (
        'Đối chiếu bảng kết quả:\n'
        '| Bước | Công thức | Kết quả |\n'
        '| --- | --- | --- |\n'
        '| 1 | \\|x\\| = 2 | x = 2 hoặc x = -2 |'
    )


def test_choice_data_table_stays_in_choice_and_does_not_trigger_bare_choice():
    doc_id = uuid4()
    blocks = [
        _para_block(doc_id, 0, 'Câu 1. Chọn phương án có bảng đúng:'),
        _para_block(doc_id, 1, 'A. Bảng 1'),
        _para_block(doc_id, 2, 'B. Bảng 2'),
        _para_block(doc_id, 3, 'C. Xem bảng sau:'),
        _table_block(doc_id, 4, ['Ký hiệu', 'Giá trị']),
        _table_block(doc_id, 5, ['D', '10']),
        _para_block(doc_id, 6, 'Ghi chú cuối bảng'),
        _para_block(doc_id, 7, 'D. Không có bảng nào đúng'),
    ]
    doc = ExtractedDocument(document_id=doc_id, suggested_title='ChoiceTable', warnings=[], blocks=blocks)
    result = importlib.import_module('app.imports.parser').parse_document(doc)
    assert len(result.questions) == 1
    q = result.questions[0]
    assert [len(q.choices)] == [4]
    assert text_of(q.choices[2].content) == (
        'Xem bảng sau:\n'
        '| Ký hiệu | Giá trị |\n'
        '| --- | --- |\n'
        '| D | 10 |\n'
        'Ghi chú cuối bảng'
    )
    assert text_of(q.choices[3].content) == 'Không có bảng nào đúng'


def test_choice_layout_table_and_answer_table_are_not_converted_to_markdown_table():
    doc_id = uuid4()
    blocks = [
        _para_block(doc_id, 0, 'Câu 1. Chọn đáp án đúng?'),
        _table_block(doc_id, 1, ['A. Một', 'C. Ba']),
        _table_block(doc_id, 2, ['B. Hai', 'D. Bốn']),
        _table_block(doc_id, 3, ['Câu', 'Đáp án đúng']),
        _table_block(doc_id, 4, ['1', 'C']),
    ]
    doc = ExtractedDocument(document_id=doc_id, suggested_title='ChoiceAndAnswerTables', warnings=[], blocks=blocks)
    result = importlib.import_module('app.imports.parser').parse_document(doc)
    assert len(result.questions) == 1
    q = result.questions[0]
    assert text_of(q.stem) == 'Chọn đáp án đúng?'
    assert [text_of(c.content).strip() for c in q.choices] == ['Một', 'Hai', 'Ba', 'Bốn']
    assert [(e.source_number, e.choice_label) for e in result.answer_entries] == [('1', 'C')]


def test_question_parenthetical_level_label_requires_prefix():
    from app.imports.parser import QUESTION
    from app.imports.readers.pdf import _PROTECTED_EDGE_RE, _PROTECTED_LINE_PREFIX_RE

    result = parse_lines([
        'Câu 1 (Nhận biết): Thủ đô của Việt Nam là gì?',
        'A. Hà Nội',
        'B. Đà Nẵng',
        'Câu 3 (Thông hiểu): Sự kiện nào diễn ra năm 1945?',
        '1945 (năm độc lập). Cách mạng tháng Tám thành công.',
        'A. Đúng',
        'B. Sai',
        'Câu 10 (Vận dụng): Tính giá trị biểu thức sau:',
        'A. 1',
        'B. 2',
        'Câu 5 (0.25 điểm): Chọn đáp án đúng.',
        'A. Phương án A',
        'B. Phương án B',
        'Bài 2 (Vận dụng cao). Xác định kết quả cuối cùng:',
        'A. Kết quả 1',
        'B. Kết quả 2',
    ])
    assert [q.source_number for q in result.questions] == ['1', '3', '10', '5', '2']
    assert text_of(result.questions[0].stem) == 'Thủ đô của Việt Nam là gì?'
    assert text_of(result.questions[1].stem) == (
        'Sự kiện nào diễn ra năm 1945?\n'
        '1945 (năm độc lập). Cách mạng tháng Tám thành công.'
    )
    assert text_of(result.questions[2].stem) == 'Tính giá trị biểu thức sau:'
    assert text_of(result.questions[3].stem) == 'Chọn đáp án đúng.'
    assert text_of(result.questions[4].stem) == 'Xác định kết quả cuối cùng:'
    assert QUESTION.match('1945 (năm độc lập).') is None
    for sample in ('Câu 1 (Nhận biết): Nội dung', 'Câu 5 (0.25 điểm): Nội dung', 'Bài 2 (Vận dụng cao). Nội dung'):
        assert _PROTECTED_EDGE_RE.match(sample)
        assert _PROTECTED_LINE_PREFIX_RE.match(sample)
    assert not _PROTECTED_EDGE_RE.match('1945 (năm độc lập).')
    assert not _PROTECTED_LINE_PREFIX_RE.match('1945 (năm độc lập).')


def test_studocu_chapter_prefix_headings_and_ignore_prose_mentions():
    from app.imports.parser import CHAPTER
    from app.imports.readers.pdf import _PROTECTED_EDGE_RE

    prose = 'Tuyệt vời! Dựa trên đề cương Chương 2 bạn cung cấp, đây là bộ 30 câu hỏi trắc nghiệm.'
    assert CHAPTER.match(prose) is None
    assert _PROTECTED_EDGE_RE.match('BỘ CÂU HỎI ÔN TẬP CHƯƠNG 1: BẢO MẬT MÁY TÍNH')

    result = parse_lines([
        'BỘ CÂU HỎI ÔN TẬP CHƯƠNG 1: BẢO MẬT MÁY TÍNH',
        'Câu 1 (Nhận biết): Nội dung chương 1?',
        'A. Một',
        'B. Hai',
        prose,
        'BỘ CÂU HỎI TRẮC NGHIỆM CHƯƠNG 2: QUẢN LÝ RỦI RO',
        'Câu 1 (Thông hiểu): Nội dung chương 2?',
        'A. Ba',
        'B. Bốn',
        'BỘ CÂU HỎI CHƯƠNG 3: XÁC THỰC',
        'Câu 1 (Vận dụng): Nội dung chương 3?',
        'A. Năm',
        'B. Sáu',
    ])
    assert [c.title for c in result.chapters] == [
        'BỘ CÂU HỎI ÔN TẬP CHƯƠNG 1: BẢO MẬT MÁY TÍNH',
        'BỘ CÂU HỎI TRẮC NGHIỆM CHƯƠNG 2: QUẢN LÝ RỦI RO',
        'BỘ CÂU HỎI CHƯƠNG 3: XÁC THỰC',
    ]
    assert [q.chapter_id for q in result.questions] == [c.id for c in result.chapters]


def test_chapter_range_lines_are_not_parsed_as_single_chapters():
    from app.imports.parser import CHAPTER

    for range_line in (
        'Bộ câu hỏi ôn tập Chương 1–5 • Không kèm đáp án',
        'Chương 1–5',
        'Chương 1-5',
        'Chương 1 - 5',
        'Chương 1 đến Chương 5',
        'Chương 1 đến 5',
        'Chương 1 tới Chương 5',
        'Chương I–V',
        'Chương I đến Chương V',
        'Phần 1–3: Tổng ôn',
    ):
        assert CHAPTER.match(range_line) is None, f'Expected range line rejected: {range_line}'

    for single_line in (
        'Chương 1: Giới thiệu về bảo mật',
        'Chương 1 - Giới thiệu',
        'Chương 1 - Vi xử lý cơ bản',
        'BỘ CÂU HỎI ÔN TẬP CHƯƠNG 2: QUẢN LÝ RỦI RO',
        'Phần II. Tô sáng',
    ):
        assert CHAPTER.match(single_line) is not None, f'Expected single chapter matched: {single_line}'

    result = parse_lines([
        'Bộ câu hỏi ôn tập Chương 1–5 • Không kèm đáp án',
        'Chương 1: Giới thiệu',
        'Câu 1: Nội dung 1?',
        'A. Một',
        'B. Hai',
        'Chương 1-5',
        'Chương 1 đến Chương 5',
        'BỘ CÂU HỎI ÔN TẬP CHƯƠNG 2: QUẢN LÝ RỦI RO',
        'Câu 1: Nội dung 2?',
        'A. Ba',
        'B. Bốn',
    ])
    assert [c.title for c in result.chapters] == [
        'Chương 1: Giới thiệu',
        'BỘ CÂU HỎI ÔN TẬP CHƯƠNG 2: QUẢN LÝ RỦI RO',
    ]
    assert len(result.questions) == 2
    assert [q.chapter_id for q in result.questions] == [c.id for c in result.chapters]


def test_answer_table_multiline_table_row_and_chapter_continuation():
    doc_id = uuid4()
    blocks = [
        _para_block(doc_id, 0, 'Chương Nhập môn'),
        _para_block(doc_id, 1, 'Câu 1. Nội dung chương nhập môn?'),
        _para_block(doc_id, 2, 'A. Một'),
        _para_block(doc_id, 3, 'B. Hai'),
        _para_block(doc_id, 4, 'Chương 1: Cơ sở lý luận'),
        _para_block(doc_id, 5, 'Câu 1. Nội dung chương 1?'),
        _para_block(doc_id, 6, 'A. Một'),
        _para_block(doc_id, 7, 'B. Hai'),
        _para_block(doc_id, 8, 'ĐÁP ÁN'),
        _para_block(doc_id, 9, 'Chương Nhập môn'),
        _table_block(
            doc_id,
            10,
            ['1 B ', '14 B ', '27 A ', '40 B'],
            runs=[TextRun(text='1 B \n14 B \n27 A \n40 B')],
        ),
        _para_block(doc_id, 11, 'Chương 1'),
        _table_block(
            doc_id,
            12,
            ['1 A ', '24 D ', '47 C'],
            runs=[TextRun(text='1 A \n24 D \n47 C')],
        ),
    ]
    doc = ExtractedDocument(document_id=doc_id, suggested_title='MultilineAnswerRow', warnings=[], blocks=blocks)
    result = importlib.import_module('app.imports.parser').parse_document(doc)
    assert [(e.chapter_hint, e.source_number, e.choice_label) for e in result.answer_entries] == [
        ('Chương Nhập môn', '1', 'B'),
        ('Chương Nhập môn', '14', 'B'),
        ('Chương Nhập môn', '27', 'A'),
        ('Chương Nhập môn', '40', 'B'),
        ('Chương 1', '1', 'A'),
        ('Chương 1', '24', 'D'),
        ('Chương 1', '47', 'C'),
    ]
    assert result.unclassified == []
    assert [i for i in result.issues if i.code == 'unclassified_block'] == []


@pytest.mark.parametrize('heading', ['ĐÁP ÁN (ANSWER KEY)', 'BẢNG ĐÁP ÁN (CHÍNH THỨC)'])
def test_answer_heading_parenthetical_subtitle_and_wrapped_table_header(heading):
    from app.imports.parser import ANSWER_TABLE_HEADER

    result = parse_lines([
        'Câu 1. Mạng máy tính là gì?',
        'A. Một',
        'B. Hai',
        'Câu 2. Định tuyến là gì?',
        'A. Ba',
        'B. Bốn',
        heading,
        'Câu Đáp Câu Đáp Câu Đáp Câu Đáp Câu Đáp ',
        'án án án án án',
        '1 A 21 B 41 C 61 C 81 B',
        '2 B 22 B 42 A 62 A 82 A',
    ])
    assert [(e.source_number, e.choice_label) for e in result.answer_entries] == [
        ('1', 'A'), ('21', 'B'), ('41', 'C'), ('61', 'C'), ('81', 'B'),
        ('2', 'B'), ('22', 'B'), ('42', 'A'), ('62', 'A'), ('82', 'A'),
    ]
    assert result.unclassified == []
    assert [i for i in result.issues if i.code == 'unclassified_block'] == []
    for non_header in ('Câu 1 A', '1 A 21 B', 'án lệ là gì', 'Câu hỏi trắc nghiệm', 'án'):
        assert ANSWER_TABLE_HEADER.match(non_header) is None
