import importlib
from uuid import uuid4

import pytest

from app.imports.schemas import ChoiceDraft, ParsedDocument, QuestionDraft, SourceRef, TextRun


def parsed_question(contents, stem='Hỏi', explanation=None):
    source = SourceRef(document_id=uuid4(), block_ids=['b1'], page=1)
    return ParsedDocument(title='Test', chapters=[], answer_entries=[], unclassified=[], issues=[], questions=[
        QuestionDraft(id=uuid4(), chapter_id=uuid4(), stem=[TextRun(text=stem)],
                      choices=[ChoiceDraft(id=uuid4(), content=runs, source_refs=[source]) for runs in contents],
                      source_refs=[source], explanation=explanation or [])])


def resolve(parsed):
    return importlib.import_module('app.imports.answers').resolve_inline_answers(parsed)


@pytest.mark.parametrize('label', list('ABCD'))
def test_stripped_choices_use_position_with_author_initials(label):
    q = resolve(parsed_question([[TextRun(text=t)] for t in
                 ['C. Mác', 'V.I. Lênin', 'Ph. Ăngghen', 'Khác']],
                 stem=f'Hỏi\nĐáp án: {label}')).questions[0]
    assert q.correct_choice_id == q.choices[ord(label) - ord('A')].id


def test_stripped_column_choices_still_resolve_original_label():
    from test_parser import parse_lines
    q = resolve(parse_lines(['Câu 1. Hỏi?', 'A. Một   C. Ba', 'B. Hai   D. Bốn',
                             'Đáp án: B'])).questions[0]
    assert ''.join(r.text for r in next(c for c in q.choices if c.id == q.correct_choice_id).content).strip() == 'Hai'


@pytest.mark.parametrize('explicit', ['', 'Hỏi\nĐáp án: B'])
def test_case6_duplicate_labels_keep_evidence_without_crash(explicit):
    parsed = parsed_question([[TextRun(text='A. Một')], [TextRun(text='B. Hai', highlight='#FFFF00')],
                              [TextRun(text='B. Ba')]], stem=explicit or 'Hỏi')
    q = resolve(parsed).questions[0]
    assert any(e.code == 'highlight_answer' for e in q.answer_evidence)
    assert all(e.source_refs for e in q.answer_evidence)
    if explicit:
        assert q.correct_choice_id is None
        assert 'answer_conflict' in {i.code for i in q.issues}
        assert any(e.code == 'explicit_answer' for e in q.answer_evidence)
    else:
        assert q.correct_choice_id == q.choices[1].id


@pytest.mark.parametrize('field', ['color', 'highlight'])
def test_distinguishing_color_against_uniform_nonblack_baseline(field):
    q = resolve(parsed_question([[TextRun(text='A. Một', **{field: '#000080'})],
        [TextRun(text='B. Hai', **{field: '#ff0000'})], [TextRun(text='C. Ba', **{field: '#000080'})]])).questions[0]
    assert q.correct_choice_id == q.choices[1].id
    assert [e.code for e in q.answer_evidence] == [f'{field}_answer']


def test_explicit_cleanup_strips_leftover_newline():
    q = resolve(parsed_question([[TextRun(text='A. Một')], [TextRun(text='B. Hai')]], stem='Hỏi\nĐáp án: B')).questions[0]
    assert ''.join(r.text for r in q.stem) == 'Hỏi'


@pytest.mark.parametrize('suffix,expected', [('', ''), ('. Vì đúng', 'Vì đúng'), (': Vì đúng', 'Vì đúng')])
def test_parenthesized_explicit_answer_cleanup(suffix, expected):
    q = resolve(parsed_question([[TextRun(text='A. Một')], [TextRun(text='B. Hai')]],
                                explanation=[TextRun(text=f'Đáp án: (B){suffix}')])).questions[0]
    assert q.correct_choice_id == q.choices[1].id
    assert ''.join(r.text for r in q.explanation) == expected


def test_conflicting_answer_evidence():
    result = resolve(parsed_question([[TextRun(text='A. Một', bold=True, underline=True)], [TextRun(text='B. Hai')]], stem='Hỏi\nĐáp án: B'))
    assert result.questions[0].correct_choice_id is None
    assert 'answer_conflict' in {issue.code for issue in result.questions[0].issues}
    assert len(result.questions[0].answer_evidence) == 2
    assert all(e.source_refs for e in result.questions[0].answer_evidence)
    assert 'Đáp án' not in ''.join(r.text for r in result.questions[0].stem)


@pytest.mark.parametrize('style', [{'bold': True, 'underline': True}, {'color': '#FF0000'}, {'highlight': '#00FF00'}])
def test_unique_format_resolves_but_uniform_does_not(style):
    parsed = parsed_question([[TextRun(text='A. Một', **style)], [TextRun(text='B. Hai')], [TextRun(text='C. Ba')]])
    result = resolve(parsed)
    assert result.questions[0].correct_choice_id == result.questions[0].choices[0].id
    uniform = parsed_question([[TextRun(text='A. Một', **style)], [TextRun(text='B. Hai', **style)]])
    assert resolve(uniform).questions[0].correct_choice_id is None


def test_two_equally_marked_choices_conflict():
    result = resolve(parsed_question([[TextRun(text='A. Một', highlight='#FFFF00')], [TextRun(text='B. Hai', highlight='#FFFF00')], [TextRun(text='C. Ba')]]))
    assert result.questions[0].correct_choice_id is None
    assert 'answer_conflict' in {i.code for i in result.questions[0].issues}
    assert len(result.questions[0].answer_evidence) == 2


def test_missing_answer_and_explicit_answer_cleanup():
    result = resolve(parsed_question([[TextRun(text='A. Một')], [TextRun(text='B. Hai')]]))
    assert result.questions[0].correct_choice_id is None
    assert result.questions[0].issues[0].code == 'missing_answer'
    assert result.questions[0].issues[0].source_refs
    parsed = parsed_question([[TextRun(text='A. Một')], [TextRun(text='B. Hai\nĐáp án đúng: B')]])
    result = resolve(parsed)
    assert result.questions[0].correct_choice_id == result.questions[0].choices[1].id
    assert 'Đáp án' not in ''.join(r.text for r in result.questions[0].choices[1].content)
    assert resolve(result) == result


def test_fixture_inline_evidence(tmp_path):
    from test_parser import fixture_parsed, labels
    result = resolve(fixture_parsed(tmp_path))
    for q, label in zip(result.questions, labels()['correct_labels'], strict=True):
        assert q.correct_choice_id == (q.choices[ord(label) - ord('A')].id if label else None)
    assert 'answer_conflict' in {i.code for i in result.questions[1].issues}


def test_near_black_text_color_does_not_conflict_with_bold_underline():
    parsed = parsed_question([
        [TextRun(text='A. Một', color='#000000')],
        [TextRun(text='B. Hai', color='#11181C')],
        [TextRun(text='C. Ba', bold=True, underline=True, color='#11181C')],
        [TextRun(text='D. Bốn', color='#000000')],
    ])
    result = resolve(parsed)
    assert result.questions[0].correct_choice_id == result.questions[0].choices[2].id
    assert not result.questions[0].issues

@pytest.mark.parametrize('text', ['-', ')', ' '])
@pytest.mark.parametrize('style,code', [({'bold': True, 'underline': True}, 'bold_underline_answer'), ({'color': '#FF0000'}, 'color_answer'), ({'highlight': '#FFFF00'}, 'highlight_answer')])
def test_punctuation_is_not_answer_evidence(text, style, code):
    parsed = parsed_question([[TextRun(text='Alpha', **style)],
                              [TextRun(text='Beta'), TextRun(text=text, **style)]])
    q = resolve(parsed).questions[0]
    assert q.correct_choice_id == q.choices[0].id
    assert [e.code for e in q.answer_evidence] == [code]
    assert not any(i.code == 'answer_conflict' for i in q.issues)
    assert q.choices[1].content == parsed.questions[0].choices[1].content


def test_bold_only_full_choice_resolves_as_bold_answer():
    parsed = parsed_question([
        [TextRun(text='A. Phần mềm diệt virus')],
        [TextRun(text='B. Phần mềm độc hại (Malware)', bold=True)],
        [TextRun(text='C. Hệ điều hành')],
        [TextRun(text='D. Trình duyệt web')],
    ])
    resolved = resolve(parsed)
    q = resolved.questions[0]
    assert q.correct_choice_id == q.choices[1].id
    assert [e.code for e in q.answer_evidence] == ['bold_answer']
    assert not q.issues
    assert resolve(resolved) == resolved

    # Non-bold choice prefix with bold short body still computes ratio over the body.
    short = parsed_question([
        [TextRun(text='A. '), TextRun(text='5', bold=True)],
        [TextRun(text='B. 6')],
    ])
    q_short = resolve(short).questions[0]
    assert q_short.correct_choice_id == q_short.choices[0].id
    assert [e.code for e in q_short.answer_evidence] == ['bold_answer']


def test_bold_only_conflict_uniform_and_partial_emphasis():
    # Two fully bold choices out of three -> answer_conflict
    conflict = resolve(parsed_question([
        [TextRun(text='A. Một', bold=True)],
        [TextRun(text='B. Hai', bold=True)],
        [TextRun(text='C. Ba')],
    ])).questions[0]
    assert conflict.correct_choice_id is None
    assert 'answer_conflict' in {i.code for i in conflict.issues}
    assert [e.code for e in conflict.answer_evidence] == ['bold_answer', 'bold_answer']

    # All choices fully bold -> ignored (missing_answer)
    uniform = resolve(parsed_question([
        [TextRun(text='A. Một', bold=True)],
        [TextRun(text='B. Hai', bold=True)],
        [TextRun(text='C. Ba', bold=True)],
    ])).questions[0]
    assert uniform.correct_choice_id is None
    assert [i.code for i in uniform.issues] == ['missing_answer']
    assert not uniform.answer_evidence

    # Emphasis on 1-2 words (< 80%) or bold label only -> does not trigger bold_answer
    emphasis = resolve(parsed_question([
        [TextRun(text='A. '), TextRun(text='KHÔNG', bold=True), TextRun(text=' phải là thuật toán mã hóa đối xứng')],
        [TextRun(text='B. ', bold=True), TextRun(text='Là thuật toán mã hóa đối xứng')],
        [TextRun(text='C. Phương án khác')],
    ])).questions[0]
    assert emphasis.correct_choice_id is None
    assert [i.code for i in emphasis.issues] == ['missing_answer']
    assert not emphasis.answer_evidence


@pytest.mark.parametrize('stronger_style,expected_code,stem', [
    ({'bold': True, 'underline': True}, 'bold_underline_answer', 'Hỏi'),
    ({'color': '#FF0000'}, 'color_answer', 'Hỏi'),
    ({'highlight': '#FFFF00'}, 'highlight_answer', 'Hỏi'),
    ({}, 'explicit_answer', 'Hỏi\nĐáp án: A'),
])
def test_stronger_signals_take_precedence_over_bold_answer(stronger_style, expected_code, stem):
    parsed = parsed_question([
        [TextRun(text='A. Đáp án đúng', **stronger_style)],
        [TextRun(text='B. Đáp án chỉ in đậm', bold=True)],
        [TextRun(text='C. Phương án khác')],
    ], stem=stem)
    q = resolve(parsed).questions[0]
    assert q.correct_choice_id == q.choices[0].id
    assert [e.code for e in q.answer_evidence] == [expected_code]
    assert not q.issues
