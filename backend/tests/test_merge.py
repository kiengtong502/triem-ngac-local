from uuid import uuid4

import pytest

from test_library import setup_bank
from test_matching import preview, seed
from app.imports.models import AnswerEntry, MergeOperation


def apply(client, bank, p, resolutions=None, **extra):
    if resolutions is None:
        resolutions = [{'entry_id': p['rows'][0]['entry_id'], 'action': 'apply'}]
    return client.post(f"/api/v1/banks/{bank['id']}/merge", json={
        'preview_id': p['id'], 'bank_revision': p['bank_revision'], 'resolutions': resolutions, **extra})


def question(client, q):
    return client.get(f"/api/v1/questions/{q['id']}").json()


def edit(client, q, **changes):
    q = question(client, q)
    response = client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': q | changes})
    assert response.status_code == 200, response.text
    return response.json()


def test_existing_answer_conflict_requires_resolution(client, session):
    bank, qs, job, entry = seed(client, session)
    edit(client, qs[0], correct_choice_id=qs[0]['choices'][0]['id'])
    before = question(client, qs[0])
    before_bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    p = preview(client, bank, job)
    assert p['rows'][0]['status'] == 'conflict'
    assert 'existing_answer' in p['rows'][0]['conflicts']
    assert question(client, qs[0]) == before
    assert client.get(f"/api/v1/banks/{bank['id']}").json() == before_bank
    assert apply(client, bank, p).status_code == 409
    assert question(client, qs[0]) == before
    response = apply(client, bank, p, [{'entry_id': str(entry.id), 'action': 'apply', 'replace_answer': True}])
    assert response.status_code == 200, response.text
    assert question(client, qs[0])['correct_choice_id'] == qs[0]['choices'][1]['id']


@pytest.mark.parametrize('action', ['keep_current', 'restore_before'])
def test_merge_then_undo_preserves_edits(client, session, action):
    bank, qs, job, entry = seed(client, session, explanation=[{'text': 'Imported'}])
    edit(client, qs[0], stem=[{'text': 'Edited before merge'}])
    p = preview(client, bank, job)
    result = apply(client, bank, p)
    assert result.status_code == 200, result.text
    op = result.json()['operation_id']
    edit(client, qs[0], explanation=[{'text': 'New edit'}])
    revision = client.get(f"/api/v1/banks/{bank['id']}").json()['revision']
    up = client.post(f'/api/v1/merge-operations/{op}/undo-preview', json={'bank_revision': revision})
    assert up.status_code == 200, up.text
    assert {i['field']: i['conflict'] for i in up.json()['items']} == {'correct_choice_id': False, 'explanation': True}
    assert client.post(f'/api/v1/merge-operations/{op}/undo', json={'bank_revision': revision, 'resolutions': []}).status_code == 409
    response = client.post(f'/api/v1/merge-operations/{op}/undo', json={'bank_revision': revision, 'resolutions': [
        {'question_id': qs[0]['id'], 'field': 'explanation', 'action': action}]})
    assert response.status_code == 200, response.text
    q = question(client, qs[0])
    assert q['stem'][0]['text'] == 'Edited before merge'
    assert q['explanation'] == ([{'text': 'New edit', 'bold': False, 'underline': False, 'color': None, 'highlight': None}] if action == 'keep_current' else [])
    assert q['correct_choice_id'] is None
    assert any(i['code'] == 'missing_answer' for i in q['issues'])
    assert response.json()['revision'] > result.json()['revision']
    assert client.post(f'/api/v1/merge-operations/{op}/undo-preview', json={'bank_revision': response.json()['revision']}).status_code == 409


def test_stale_preview_409(client, session):
    bank, qs, job, entry = seed(client, session)
    p = preview(client, bank, job)
    edit(client, qs[0], stem=[{'text': 'Changed'}])
    assert apply(client, bank, p).status_code == 409
    revision = client.get(f"/api/v1/banks/{bank['id']}").json()['revision']
    assert apply(client, bank, p, bank_revision=revision).status_code == 409
    assert question(client, qs[0])['correct_choice_id'] is None
    result = apply(client, bank, preview(client, bank, job)).json()
    edit(client, qs[0], stem=[{'text': 'Changed again'}])
    for endpoint in ('undo-preview', 'undo'):
        response = client.post(f"/api/v1/merge-operations/{result['operation_id']}/{endpoint}",
                               json={'bank_revision': result['revision'], 'resolutions': []})
        assert response.status_code == 409
    assert question(client, qs[0])['correct_choice_id'] == qs[0]['choices'][1]['id']


@pytest.mark.parametrize('role', ['questions', 'answer_key'])
def test_merge_does_not_add_questions(client, session, role):
    bank, qs, job, entry = seed(client, session, role=role)
    p = preview(client, bank, job)
    result = apply(client, bank, p)
    assert result.status_code == 200, result.text
    after = client.get(f"/api/v1/banks/{bank['id']}").json()
    assert after['question_count'] == bank['question_count']
    assert after['title'] == bank['title']
    assert not any(i['code'] == 'missing_answer' for i in question(client, qs[0])['issues'])
    assert question(client, qs[0])['source_refs'] or question(client, qs[0])['answer_evidence']
    undo = client.post(f"/api/v1/merge-operations/{result.json()['operation_id']}/undo", json={
        'bank_revision': after['revision'], 'resolutions': []})
    assert undo.status_code == 200, undo.text
    assert undo.json()['revision'] > result.json()['revision']


def test_explanation_only_entry(client, session):
    bank, qs, job, entry = seed(client, session, label=None, explanation=[{'text': 'Reason'}])
    p = preview(client, bank, job)
    assert p['rows'][0]['status'] == 'matched'
    assert apply(client, bank, p).status_code == 200
    q = question(client, qs[0])
    assert q['correct_choice_id'] is None
    assert q['explanation'][0]['text'] == 'Reason'
    assert any(i['code'] == 'missing_answer' for i in q['issues'])


def test_retry_apply_and_foreign_preview(client, session):
    bank, qs, job, entry = seed(client, session)
    p = preview(client, bank, job)
    other = setup_bank(client)
    assert apply(client, other, p).status_code in (404, 409)
    result = apply(client, bank, p)
    assert result.status_code == 200, result.text
    q = question(client, qs[0])
    assert apply(client, bank, p).json() == result.json()
    assert question(client, qs[0]) == q
    assert apply(client, bank, p, [{'entry_id': str(entry.id), 'action': 'skip'}]).status_code == 409


def test_invalid_resolution_and_atomic_failure(client, session):
    bank, qs, job, entry = seed(client, session)
    p = preview(client, bank, job)
    for resolution in [
        {'entry_id': str(entry.id), 'question_id': str(uuid4()), 'action': 'apply'},
        {'entry_id': str(uuid4()), 'action': 'apply'},
    ]:
        assert apply(client, bank, p, [resolution]).status_code in (404, 409, 422)
        assert question(client, qs[0])['correct_choice_id'] is None
    assert client.post(f'/api/v1/merge-operations/{uuid4()}/undo-preview', json={'bank_revision': 1}).status_code == 404


def test_ambiguous_apply_requires_valid_candidate(client, session):
    bank, qs, job, entry = seed(client, session, numbers=('1', '1'))
    p = preview(client, bank, job)
    assert apply(client, bank, p).status_code == 422
    response = apply(client, bank, p, [{'entry_id': str(entry.id), 'question_id': qs[1]['id'], 'action': 'apply'}])
    assert response.status_code == 200, response.text
    assert question(client, qs[0])['correct_choice_id'] is None
    assert question(client, qs[1])['correct_choice_id'] == qs[1]['choices'][1]['id']


def test_conflicting_entries_do_not_partially_apply(client, session):
    bank, qs, job, entry = seed(client, session)
    edit(client, qs[0], correct_choice_id=qs[0]['choices'][0]['id'])
    second = AnswerEntry(id=uuid4(), bank_id=entry.bank_id, import_job_id=job.id, document_id=job.document_id,
                         chapter_hint=None, source_number='1', choice_label='A', explanation=[], source_refs=[])
    session.add(second)
    session.commit()
    p = preview(client, bank, job)
    response = apply(client, bank, p, [{'entry_id': str(e.id), 'action': 'apply', 'replace_answer': True}
                                      for e in (entry, second)])
    assert response.status_code == 409, response.text
    assert question(client, qs[0])['correct_choice_id'] == qs[0]['choices'][0]['id']
    assert session.get(MergeOperation, p['id']).state == 'preview'


def test_explanation_conflict_and_answer_undo_decision(client, session):
    bank, qs, job, entry = seed(client, session, explanation=[{'text': 'Imported reason'}])
    edit(client, qs[0], explanation=[{'text': 'Original reason'}])
    p = preview(client, bank, job)
    assert p['rows'][0]['conflicts'] == ['existing_explanation']
    assert apply(client, bank, p).status_code == 409
    result = apply(client, bank, p, [{'entry_id': str(entry.id), 'action': 'apply', 'replace_explanation': True}]).json()
    edit(client, qs[0], correct_choice_id=qs[0]['choices'][2]['id'])
    revision = client.get(f"/api/v1/banks/{bank['id']}").json()['revision']
    response = client.post(f"/api/v1/merge-operations/{result['operation_id']}/undo", json={
        'bank_revision': revision, 'resolutions': [{'question_id': qs[0]['id'], 'field': 'correct_choice_id', 'action': 'keep_current'}]})
    assert response.status_code == 200, response.text
    q = question(client, qs[0])
    assert q['correct_choice_id'] == qs[0]['choices'][2]['id']
    assert q['explanation'][0]['text'] == 'Original reason'
    assert not any(i['code'] == 'missing_answer' for i in q['issues'])


def test_skip_and_safe_field_keep_current(client, session):
    bank, qs, job, entry = seed(client, session)
    p = preview(client, bank, job)
    skipped = apply(client, bank, p, [{'entry_id': str(entry.id), 'action': 'skip'}])
    assert skipped.status_code == 200
    assert question(client, qs[0])['correct_choice_id'] is None
    p = preview(client, bank, job)
    result = apply(client, bank, p).json()
    response = client.post(f"/api/v1/merge-operations/{result['operation_id']}/undo", json={
        'bank_revision': result['revision'], 'resolutions': [{'question_id': qs[0]['id'], 'field': 'correct_choice_id', 'action': 'keep_current'}]})
    assert response.status_code == 200
    assert question(client, qs[0])['correct_choice_id'] == qs[0]['choices'][1]['id']
    assert apply(client, bank, p).status_code == 409


@pytest.mark.parametrize('endpoint', ['undo-preview', 'undo'])
def test_undo_rejects_question_removed_from_bank(client, session, endpoint):
    from uuid import UUID
    from app.library.models import Question
    bank, qs, job, entry = seed(client, session)
    result = apply(client, bank, preview(client, bank, job)).json()
    session.delete(session.get(Question, UUID(qs[0]['id'])))
    session.commit()
    response = client.post(f"/api/v1/merge-operations/{result['operation_id']}/{endpoint}", json={
        'bank_revision': result['revision'], 'resolutions': []})
    assert response.status_code == 409
    assert response.json()['code'] == 'question_missing'
    assert session.get(MergeOperation, result['operation_id']).state == 'applied'


def test_undo_rejects_deleted_original_answer_choice(client, session):
    bank, qs, job, entry = seed(client, session)
    edit(client, qs[0], correct_choice_id=qs[0]['choices'][0]['id'])
    result = apply(client, bank, preview(client, bank, job), [
        {'entry_id': str(entry.id), 'action': 'apply', 'replace_answer': True}]).json()
    edit(client, qs[0], choices=qs[0]['choices'][1:])
    before = question(client, qs[0])
    revision = client.get(f"/api/v1/banks/{bank['id']}").json()['revision']
    response = client.post(f"/api/v1/merge-operations/{result['operation_id']}/undo", json={
        'bank_revision': revision, 'resolutions': []})
    assert response.status_code == 409
    assert response.json()['code'] == 'invalid_answer'
    assert question(client, qs[0]) == before
    assert session.get(MergeOperation, result['operation_id']).state == 'applied'
