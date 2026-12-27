from copy import deepcopy
import re
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from test_library import setup_bank, draft, add_question


def create(client, bank, **changes):
    response = client.post(f"/api/v1/banks/{bank['id']}/exams", json={'scope_kind': 'whole_bank', **changes})
    assert response.status_code == 201, response.text
    return response.json()


def publish(client, exam):
    return client.post(f"/api/v1/exams/{exam['id']}/publish", json={'revision': exam['revision']})


def valid_bank(client):
    bank = setup_bank(client)
    q = draft(bank['chapters'][0]['id'], explanation=[])
    q['correct_choice_id'] = q['choices'][0]['id']
    question = add_question(client, bank, q)
    return client.get(f"/api/v1/banks/{bank['id']}").json(), question


def test_exam_title_suggestions_and_independent_rename(client):
    bank = setup_bank(client)
    whole = create(client, bank, title=' ')
    assert whole['title'] == bank['title']
    assert create(client, bank, scope_kind='chapter', scope_chapter_id=bank['chapters'][0]['id'])['title'] == 'Chapter'
    assert create(client, bank, scope_kind='mixed')['title'] == f"Đề trộn - {bank['title']}"
    response = client.patch(f"/api/v1/exams/{whole['id']}", json={'revision': whole['revision'], 'title': 'My exam'})
    assert response.status_code == 200
    assert client.get(f"/api/v1/banks/{bank['id']}").json()['title'] == bank['title']
    client.patch(f"/api/v1/banks/{bank['id']}", json={'revision': bank['revision'], 'title': 'Renamed bank'})
    assert client.get(f"/api/v1/exams/{whole['id']}").json()['title'] == 'My exam'
    assert len(client.get(f"/api/v1/banks/{bank['id']}/exams").json()) == 3


def test_draft_allowed_with_errors_but_publish_blocked(client, session):
    bank = setup_bank(client)
    q = add_question(client, bank, draft(bank['chapters'][0]['id']))
    exam = create(client, bank)
    assert exam['status'] == 'draft'
    response = publish(client, exam)
    assert response.status_code == 422
    assert any(i['question_id'] == q['id'] for i in response.json()['details']['blocking_issues'])
    from app.exams.models import ExamVersion
    assert session.scalar(select(ExamVersion)) is None
    q['correct_choice_id'] = q['choices'][0]['id']
    assert client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': q}).status_code == 200
    response = publish(client, exam)
    assert response.status_code == 200, response.text
    assert (response.json()['status'], response.json()['published_version']) == ('published', 1)


def test_publish_revalidates_latest_bank_state(client):
    bank, q = valid_bank(client)
    exam = create(client, bank)
    assert client.post(f"/api/v1/exams/{exam['id']}/validate").json()['valid']
    q['correct_choice_id'] = None
    client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': q})
    assert publish(client, exam).status_code == 422


def test_published_version_is_immutable_after_bank_edits(client, session):
    from app.exams.models import ExamVersion
    bank, q = valid_bank(client)
    exam = publish(client, create(client, bank)).json()
    version = session.scalar(select(ExamVersion).where(ExamVersion.exam_id == UUID(exam['id'])))
    snapshot = deepcopy(version.question_pool_snapshot)
    assert snapshot[0]['question_id'] == q['id']
    assert snapshot[0]['correct_choice_id'] == q['correct_choice_id']
    assert version.selection_rules['fixed_question_ids'] == [q['id']]
    assert 'source_refs' not in str(snapshot)
    q['stem'] = [{'text': 'Changed'}]
    q['correct_choice_id'] = q['choices'][1]['id']
    q['choices'] = q['choices'][1:]
    client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': q})
    session.refresh(version)
    assert version.question_pool_snapshot == snapshot
    assert publish(client, exam).json()['published_version'] == 2
    session.refresh(version)
    assert version.question_pool_snapshot == snapshot


def test_exam_stale_revision_409_and_delete(client):
    bank, _ = valid_bank(client)
    exam = create(client, bank)
    url = f"/api/v1/exams/{exam['id']}"
    assert client.patch(url, json={'revision': 1, 'title': 'New'}).status_code == 200
    assert client.patch(url, json={'revision': 1, 'title': 'Stale'}).status_code == 409
    assert publish(client, exam).status_code == 409
    assert client.delete(url).status_code == 204
    assert client.get(url).status_code == 404
    assert client.delete(url).status_code == 404


def test_mixed_publish_does_not_borrow_and_fixed_selection_matches_quotas(client, session):
    from app.exams.models import ExamVersion
    bank, q = valid_bank(client)
    first = bank['chapters'][0]['id']
    bank = client.post(f"/api/v1/banks/{bank['id']}/chapters", json={'bank_revision': bank['revision'], 'title': 'Second'}).json()
    second = bank['chapters'][1]['id']
    rules = [{'chapter_id': first, 'count': 1}, {'chapter_id': second, 'count': 1}]
    exam = create(client, bank, scope_kind='mixed', total_questions=2, allocations=rules)
    response = publish(client, exam)
    assert response.status_code == 422
    assert any(i['code'] == 'insufficient_chapter_questions' and i['chapter_id'] == second
               for i in response.json()['details']['blocking_issues'])
    other = draft(second, explanation=[{'text': 'Chọn B vì...'}])
    other['correct_choice_id'] = other['choices'][0]['id']
    other = add_question(client, bank, other)
    published = publish(client, exam)
    assert published.status_code == 200, published.text
    version = session.scalar(select(ExamVersion).where(ExamVersion.exam_id == UUID(exam['id'])))
    assert set(version.selection_rules['fixed_question_ids']) == {q['id'], other['id']}
    assert version.question_pool_snapshot[1]['shuffle_locked'] is True
    assert [r['count'] for r in version.selection_rules['resolved_allocations']] == [1, 1]


def test_scope_and_settings_input_validation(client):
    bank = setup_bank(client)
    for body in [{'settings': {'max_attempts': 0}}, {'settings': {'duration_minutes': 0}},
                 {'scope_kind': 'chapter', 'scope_chapter_id': str(uuid4())}]:
        response = client.post(f"/api/v1/banks/{bank['id']}/exams", json={'scope_kind': 'whole_bank', **body})
        assert response.status_code == 422
    assert client.get(f'/api/v1/banks/{uuid4()}/exams').status_code == 404


def test_publish_locks_explanation_with_answer_label_separator(client, session):
    from app.exams.models import ExamVersion
    bank, q = valid_bank(client)
    q['explanation'] = [{'text': 'Đáp án: B. Giải thích theo lựa chọn.'}]
    client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': q})
    exam = create(client, bank, draw_mode='per_attempt')
    response = publish(client, exam)
    assert response.status_code == 200
    version = session.scalar(select(ExamVersion).where(ExamVersion.exam_id == UUID(exam['id'])))
    assert version.question_pool_snapshot[0]['shuffle_locked'] is True
    assert 'fixed_question_ids' not in version.selection_rules


def test_invalid_mixed_allocation_returns_422_on_write(client):
    bank = setup_bank(client)
    for rule in [{'percentage': 50}, {'count': -1}, {'count': 1}]:
        response = client.post(f"/api/v1/banks/{bank['id']}/exams", json={
            'scope_kind': 'mixed', 'total_questions': 2,
            'allocations': [{'chapter_id': bank['chapters'][0]['id'], **rule}]})
        assert response.status_code == 422


@pytest.mark.parametrize('choice,explanation', [('Cả A và B.', ''), ('Normal', 'Đáp án:B.')])
def test_shuffle_reference_punctuation(choice, explanation):
    from app.exams.allocation import detect_shuffle_lock
    from app.imports.schemas import QuestionDraft
    q = draft(str(uuid4()), explanation=[{'text': explanation}])
    q['choices'][0]['content'] = [{'text': choice}]
    assert detect_shuffle_lock(QuestionDraft.model_validate(q)) is not None


@pytest.mark.parametrize('rule_values', [({'count': 1}, {'count': 0}),
                                        ({'percentage': 99}, {'percentage': 1})])
def test_mixed_zero_quota_draft_does_not_block_or_enter_snapshot(client, session, rule_values):
    from app.exams.models import ExamVersion
    bank, good = valid_bank(client)
    first = bank['chapters'][0]['id']
    bank = client.post(f"/api/v1/banks/{bank['id']}/chapters", json={
        'bank_revision': bank['revision'], 'title': 'Zero quota'}).json()
    second = bank['chapters'][1]['id']
    add_question(client, bank, draft(second))
    exam = create(client, bank, scope_kind='mixed', total_questions=1, allocations=[
        {'chapter_id': first, **rule_values[0]}, {'chapter_id': second, **rule_values[1]}])
    assert exam['latest_validation']['valid']
    response = publish(client, exam)
    assert response.status_code == 200, response.text
    version = session.scalar(select(ExamVersion).where(ExamVersion.exam_id == UUID(exam['id'])))
    assert [q['question_id'] for q in version.question_pool_snapshot] == [good['id']]


@pytest.mark.parametrize('foreign_chapter', [False, True])
@pytest.mark.parametrize('with_allocations', [False, True])
def test_create_whole_bank_discards_irrelevant_scope_fields(client, foreign_chapter, with_allocations):
    bank = setup_bank(client)
    chapter_id = setup_bank(client)['chapters'][0]['id'] if foreign_chapter else str(uuid4())
    exam = create(client, bank, scope_chapter_id=chapter_id, total_questions=2,
                  allocations=[{'chapter_id': chapter_id, 'count': 2}] if with_allocations else [])
    assert (exam['scope_chapter_id'], exam['total_questions'], exam['allocations']) == (None, None, [])


@pytest.mark.parametrize('scope_kind', ['mixed', 'chapter'])
def test_patch_to_whole_bank_clears_previous_scope(client, scope_kind):
    bank = setup_bank(client)
    chapter_id = bank['chapters'][0]['id']
    fields = {'total_questions': 1, 'allocations': [{'chapter_id': chapter_id, 'count': 1}]} if scope_kind == 'mixed' else {
        'scope_chapter_id': chapter_id}
    exam = create(client, bank, scope_kind=scope_kind, **fields)
    response = client.patch(f"/api/v1/exams/{exam['id']}", json={
        'revision': exam['revision'], 'scope_kind': 'whole_bank'})
    assert response.status_code == 200, response.text
    result = response.json()
    assert (result['scope_chapter_id'], result['total_questions'], result['allocations']) == (None, None, [])


@pytest.mark.parametrize('scope_kind', ['chapter', 'mixed'])
@pytest.mark.parametrize('write', ['create', 'update'])
def test_scope_rejects_foreign_chapter_on_write(client, scope_kind, write):
    bank = setup_bank(client)
    chapter_id = setup_bank(client)['chapters'][0]['id']
    fields = {'scope_kind': scope_kind}
    fields.update({'scope_chapter_id': chapter_id} if scope_kind == 'chapter' else {
        'total_questions': 1, 'allocations': [{'chapter_id': chapter_id, 'count': 1}]})
    if write == 'create':
        response = client.post(f"/api/v1/banks/{bank['id']}/exams", json=fields)
    else:
        exam = create(client, bank)
        response = client.patch(f"/api/v1/exams/{exam['id']}", json={'revision': exam['revision'], **fields})
    assert response.status_code == 422, response.text


def test_chapter_and_mixed_discard_irrelevant_scope_fields(client):
    bank = setup_bank(client)
    chapter_id = bank['chapters'][0]['id']
    chapter = create(client, bank, scope_kind='chapter', scope_chapter_id=chapter_id, total_questions=2,
                     allocations=[{'chapter_id': str(uuid4()), 'count': 2}])
    assert (chapter['total_questions'], chapter['allocations']) == (None, [])
    response = client.patch(f"/api/v1/exams/{chapter['id']}", json={
        'revision': chapter['revision'], 'scope_kind': 'mixed', 'scope_chapter_id': str(uuid4()),
        'total_questions': 1, 'allocations': [{'chapter_id': chapter_id, 'count': 1}]})
    assert response.status_code == 200, response.text
    assert response.json()['scope_chapter_id'] is None


def test_exam_list_reads_only_bank_and_exam_tables(client, session):
    from sqlalchemy import event
    bank, _ = valid_bank(client)
    exam = create(client, bank, settings={'mode': 'exam'})
    statements = []
    def capture(connection, cursor, statement, parameters, context, executemany):
        statements.append(statement)
    event.listen(session.bind, 'before_cursor_execute', capture)
    try:
        response = client.get(f"/api/v1/banks/{bank['id']}/exams")
    finally:
        event.remove(session.bind, 'before_cursor_execute', capture)
    assert response.status_code == 200
    assert [(row['id'], row['mode']) for row in response.json()] == [(exam['id'], 'exam')]
    assert not any(re.search(r'\b(?:from|join)\s+(?:questions|choices|chapters)\b', statement, re.IGNORECASE)
                   for statement in statements)


def test_publish_succeeds_for_pdf_black_text_choices(client):
    bank = setup_bank(client)
    q = draft(bank['chapters'][0]['id'], explanation=[])
    for choice in q['choices']:
        for run in choice['content']:
            run['color'] = '#000000'
    q['correct_choice_id'] = q['choices'][0]['id']
    add_question(client, bank, q)
    exam = create(client, bank)
    validation = client.post(f"/api/v1/exams/{exam['id']}/validate")
    assert validation.status_code == 200, validation.text
    assert validation.json()['valid'] is True
    assert validation.json()['blocking_issues'] == []
    published = publish(client, exam)
    assert published.status_code == 200, published.text
    assert (published.json()['status'], published.json()['published_version']) == ('published', 1)


def test_exam_list_and_detail_report_has_active_attempt(client):
    bank, _ = valid_bank(client)
    exam1 = publish(client, create(client, bank, title='Exam 1')).json()
    exam2 = publish(client, create(client, bank, title='Exam 2')).json()

    assert client.get(f"/api/v1/exams/{exam1['id']}").json()['has_active_attempt'] is False
    listed_before = {row['id']: row['has_active_attempt'] for row in client.get(f"/api/v1/banks/{bank['id']}/exams").json()}
    assert listed_before == {exam1['id']: False, exam2['id']: False}

    started = client.post(f"/api/v1/exams/{exam1['id']}/attempts")
    assert started.status_code == 200, started.text
    attempt_id = started.json()['id']

    assert client.get(f"/api/v1/exams/{exam1['id']}").json()['has_active_attempt'] is True
    assert client.get(f"/api/v1/exams/{exam2['id']}").json()['has_active_attempt'] is False
    listed_active = {row['id']: row['has_active_attempt'] for row in client.get(f"/api/v1/banks/{bank['id']}/exams").json()}
    assert listed_active == {exam1['id']: True, exam2['id']: False}

    submitted = client.post(f'/api/v1/attempts/{attempt_id}/submit')
    assert submitted.status_code == 200, submitted.text

    assert client.get(f"/api/v1/exams/{exam1['id']}").json()['has_active_attempt'] is False
    listed_after = {row['id']: row['has_active_attempt'] for row in client.get(f"/api/v1/banks/{bank['id']}/exams").json()}
    assert listed_after == {exam1['id']: False, exam2['id']: False}
