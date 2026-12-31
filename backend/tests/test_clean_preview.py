from uuid import uuid4

import pytest
from sqlalchemy.orm import Session

from test_library import setup_bank, draft, add_question

FORBIDDEN = {'correct_choice_id', 'explanation', 'source_refs', 'answer_evidence', 'question_id'}
STYLE = {'bold': True, 'italic': False, 'underline': True, 'color': '#ff0000', 'highlight': 'yellow'}


def assert_clean(value):
    if isinstance(value, dict):
        assert FORBIDDEN.isdisjoint(value)
        for child in value.values():
            assert_clean(child)
    elif isinstance(value, list):
        for child in value:
            assert_clean(child)


def make_question(client, count=3):
    bank = setup_bank(client)
    q = draft(bank['chapters'][0]['id'])
    q['choices'] = [{'id': str(uuid4()), 'content': [{'text': f'{chr(65+i)}. x² + {i}'}]} for i in range(count)]
    return bank, q


def preview(client, q):
    response = client.get(f"/api/v1/questions/{q['id']}/preview")
    assert response.status_code == 200, response.text
    return response.json()


def test_no_answer_leak_in_preview(client):
    bank, q = make_question(client)
    ref = {'document_id': str(uuid4()), 'block_ids': ['secret']}
    q.update(correct_choice_id=q['choices'][0]['id'], source_refs=[ref],
             answer_evidence=[{'code': 'bold_underline_answer', 'message': 'A is correct', 'source_refs': [ref]}],
             issues=[{'code': 'answer_conflict', 'message': 'Answer A', 'source_refs': [ref]}])
    q['choices'][0]['content'][0].update(STYLE)
    q['choices'][0]['source_refs'] = [ref]
    saved = add_question(client, bank, q)
    result = preview(client, saved)
    assert_clean(result)
    run = result['choices'][0]['content'][0]
    assert not run['bold'] and not run['underline'] and run['color'] is None and run['highlight'] is None
    assert result['issues'] == []
    assert client.get(f"/api/v1/questions/{q['id']}").json()['correct_choice_id'] == q['correct_choice_id']


def test_semantic_negation_preserved(client):
    bank, q = make_question(client)
    q['stem'] = [{'text': 'KHÔNG', **STYLE}]
    q['choices'][0]['content'] = [{'text': 'A. KHÔNG', **STYLE}]
    q['choice_format_decisions'] = {q['choices'][0]['id']: 'keep_semantic'}
    result = preview(client, add_question(client, bank, q))
    assert result['stem'] == q['stem']
    assert result['choices'][0]['content'] == q['choices'][0]['content']
    assert result['issues'] == []


@pytest.mark.parametrize('decision', ['strip_answer_marks', 'keep_semantic'])
def test_uncertain_choice_format_needs_review(client, session, decision):
    bank, q = make_question(client)
    q['choices'][0]['content'][0]['bold'] = True
    saved = add_question(client, bank, q)
    result = preview(client, saved)
    assert [i['code'] for i in result['issues']] == ['format_review']
    assert not result['choices'][0]['content'][0]['bold']
    saved['choice_format_decisions'] = {saved['choices'][0]['id']: decision}
    response = client.put(f"/api/v1/questions/{saved['id']}", json={'revision': saved['revision'], 'question': saved})
    assert response.status_code == 200, response.text
    from app.library.service import get_question
    with Session(session.bind) as fresh:
        assert get_question(fresh, saved['id'], bank['id']).choice_format_decisions == saved['choice_format_decisions']
    result = preview(client, saved)
    assert result['issues'] == []
    assert result['choices'][0]['content'][0]['bold'] == (decision == 'keep_semantic')


@pytest.mark.parametrize('count', [3, 5])
def test_variable_choices_preview(client, count):
    bank, q = make_question(client, count)
    saved = add_question(client, bank, q)
    assert preview(client, saved)['choices'] == [{'id': c['id'], 'content': c['content'], 'images': []} for c in saved['choices']]


def test_preview_missing(client):
    assert client.get(f'/api/v1/questions/{uuid4()}/preview').status_code == 404


@pytest.mark.parametrize('key,value', [('foreign', 'keep_semantic'), ('valid', 'invalid')])
def test_invalid_decisions_rejected(client, key, value):
    bank, q = make_question(client)
    q['choice_format_decisions'] = {q['choices'][0]['id'] if key == 'valid' else str(uuid4()): value}
    response = client.post(f"/api/v1/banks/{bank['id']}/questions", json={'bank_revision': bank['revision'], 'question': q})
    assert response.status_code == 422


def test_neutral_dark_and_white_highlight_do_not_trigger_format_review(client):
    bank, q = make_question(client, count=4)
    q['choices'][0]['content'][0]['color'] = '#000000'
    q['choices'][1]['content'][0]['color'] = '#111111'
    q['choices'][2]['content'][0].update({'color': '#000000', 'highlight': '#FFFFFF'})
    q['choices'][3]['content'][0].update({'highlight': ' #ffffff '})
    saved = add_question(client, bank, q)
    result = preview(client, saved)
    assert result['issues'] == []


@pytest.mark.parametrize('style', [
    {'color': '#ff0000'},
    {'highlight': 'yellow'},
    {'highlight': '#ffff00'},
    {'bold': True},
    {'underline': True},
])
def test_distinct_formatting_still_triggers_format_review(client, style):
    bank, q = make_question(client)
    q['choices'][0]['content'][0].update(style)
    saved = add_question(client, bank, q)
    result = preview(client, saved)
    assert [i['code'] for i in result['issues']] == ['format_review']

@pytest.mark.parametrize('text', ['-', ')', ' '])
@pytest.mark.parametrize('style', [{'bold': True, 'underline': True}, {'color': '#FF0000'}, {'highlight': '#FFFF00'}])
def test_punctuation_does_not_need_format_review(text, style):
    from test_answers import parsed_question
    from app.imports.schemas import TextRun
    from app.library.preview import build_clean_preview
    question = parsed_question([[TextRun(text='Alpha'), TextRun(text=text, **style)],
                                [TextRun(text='Beta')]]).questions[0]
    clean = build_clean_preview(question)
    assert clean.issues == []
    assert ''.join(r.text for r in clean.choices[0].content) == 'Alpha' + text
    question.choices[0].content[0] = TextRun(text='Alpha', **style)
    assert [i.code for i in build_clean_preview(question).issues] == ['format_review']


def test_italic_does_not_trigger_format_review_and_is_preserved_when_stripping(client):
    from app.imports.schemas import TextRun

    # Backward compatibility: legacy JSON without italic defaults to False
    assert TextRun.model_validate({'text': 'legacy'}).italic is False

    # Case 1: italic-only choice does NOT trigger format_review and keeps italic=True
    bank, q = make_question(client)
    q['choices'][0]['content'] = [
        {'text': 'A. Tác phẩm '},
        {'text': 'Lời kêu gọi toàn quốc kháng chiến', 'italic': True},
    ]
    saved = add_question(client, bank, q)
    result = preview(client, saved)
    assert result['issues'] == []
    assert result['choices'][0]['content'][0]['italic'] is False
    assert result['choices'][0]['content'][1]['italic'] is True

    # Case 2: marked choice (bold+underline+italic) strips answer marks but preserves italic
    bank2, q2 = make_question(client)
    ref = {'document_id': str(uuid4()), 'block_ids': ['b1']}
    q2.update(
        correct_choice_id=q2['choices'][0]['id'],
        answer_evidence=[{'code': 'bold_underline_answer', 'message': 'A', 'source_refs': [ref]}],
    )
    q2['choices'][0]['content'] = [
        {'text': 'A. ', 'bold': True, 'underline': True},
        {'text': 'Bình Ngô đại cáo', 'bold': True, 'underline': True, 'italic': True, 'color': '#ff0000', 'highlight': '#ffff00'},
    ]
    saved2 = add_question(client, bank2, q2)
    result2 = preview(client, saved2)
    assert result2['issues'] == []
    r0, r1 = result2['choices'][0]['content']
    assert r0['bold'] is False and r0['underline'] is False and r0['italic'] is False
    assert r1['bold'] is False and r1['underline'] is False and r1['color'] is None and r1['highlight'] is None
    assert r1['italic'] is True


def test_bold_answer_strips_bold_without_format_review(client):
    bank, q = make_question(client)
    ref = {'document_id': str(uuid4()), 'block_ids': ['b1']}
    q.update(
        correct_choice_id=q['choices'][1]['id'],
        answer_evidence=[{'code': 'bold_answer', 'message': 'Lựa chọn B có bằng chứng định dạng.', 'source_refs': [ref]}],
    )
    q['choices'][1]['content'] = [
        {'text': 'B. Phần mềm độc hại ', 'bold': True},
        {'text': '(Malware)', 'bold': True, 'italic': True},
    ]
    saved = add_question(client, bank, q)
    result = preview(client, saved)
    assert_clean(result)
    assert result['issues'] == []
    r0, r1 = result['choices'][1]['content']
    assert r0['bold'] is False and r0['italic'] is False
    assert r1['bold'] is False and r1['italic'] is True

    # A non-correct bold choice still requires format_review confirmation.
    bank2, q2 = make_question(client)
    q2.update(
        correct_choice_id=q2['choices'][0]['id'],
        answer_evidence=[{'code': 'color_answer', 'message': 'Lựa chọn A có bằng chứng định dạng.', 'source_refs': [ref]}],
    )
    q2['choices'][0]['content'] = [{'text': 'A. Đỏ', 'color': '#FF0000'}]
    q2['choices'][1]['content'] = [{'text': 'B. Đậm nhầm', 'bold': True}]
    saved2 = add_question(client, bank2, q2)
    result2 = preview(client, saved2)
    assert [i['code'] for i in result2['issues']] == ['format_review']
