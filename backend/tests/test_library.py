from uuid import uuid4

from sqlalchemy.orm import Session


def setup_bank(client):
    response = client.post('/api/v1/banks', json={'title': 'Draft bank'})
    assert response.status_code == 200
    bank = response.json()
    response = client.post(f"/api/v1/banks/{bank['id']}/chapters", json={'bank_revision': bank['revision'], 'title': 'Chapter'})
    assert response.status_code == 200
    return response.json()


def draft(chapter_id, **changes):
    value = dict(id=str(uuid4()), chapter_id=chapter_id, source_number='1', stem=[{'text': 'Question'}],
                 choices=[{'id': str(uuid4()), 'content': [{'text': str(i)}]} for i in range(3)],
                 correct_choice_id=None, explanation=[{'text': 'First paragraph'}, {'text': 'Second paragraph', 'bold': True}])
    return value | changes


def add_question(client, bank, question):
    response = client.post(f"/api/v1/banks/{bank['id']}/questions", json={'bank_revision': bank['revision'], 'question': question})
    assert response.status_code == 200, response.text
    return response.json()


def test_draft_survives_new_session(client, session):
    bank = setup_bank(client)
    original = add_question(client, bank, draft(bank['chapters'][0]['id']))
    session.commit()
    engine = session.bind
    session.close()
    from app.library.service import get_question
    with Session(engine) as fresh:
        reloaded = get_question(fresh, original['id'], bank['id'])
        assert len(reloaded.choices) == 3
        assert reloaded.correct_choice_id is None
        assert reloaded.explanation == type(reloaded).model_validate(original).explanation
        assert str(reloaded.id) == original['id']


def test_remove_correct_choice_clears_answer(client):
    bank = setup_bank(client)
    question = draft(bank['chapters'][0]['id'])
    question['correct_choice_id'] = question['choices'][0]['id']
    saved = add_question(client, bank, question)
    saved['choices'] = saved['choices'][1:]
    response = client.put(f"/api/v1/questions/{saved['id']}", json={'revision': saved['revision'], 'question': saved})
    assert response.status_code == 200
    result = response.json()
    assert result['correct_choice_id'] is None
    assert any(issue['code'] == 'missing_answer' for issue in result['issues'])
    assert [c['id'] for c in result['choices']] == [c['id'] for c in saved['choices']]


def test_two_tabs_stale_revision(client):
    bank = setup_bank(client)
    saved = add_question(client, bank, draft(bank['chapters'][0]['id']))
    updated = saved | {'stem': [{'text': 'New text'}]}
    assert client.put(f"/api/v1/questions/{saved['id']}", json={'revision': saved['revision'], 'question': updated}).status_code == 200
    assert client.put(f"/api/v1/questions/{saved['id']}", json={'revision': saved['revision'], 'question': saved}).status_code == 409
    assert client.get(f"/api/v1/questions/{saved['id']}").json()['stem'][0]['text'] == 'New text'
    latest = client.get(f"/api/v1/banks/{bank['id']}").json()
    assert client.patch(f"/api/v1/banks/{bank['id']}", json={'revision': latest['revision'], 'title': 'New title'}).status_code == 200
    assert client.patch(f"/api/v1/banks/{bank['id']}", json={'revision': latest['revision'], 'title': 'Old tab'}).status_code == 409
    assert client.get(f"/api/v1/banks/{bank['id']}").json()['title'] == 'New title'


def test_foreign_answer_rejected_and_manual_draft_allowed(client):
    bank = setup_bank(client)
    first = add_question(client, bank, draft(bank['chapters'][0]['id']))
    assert first['source_refs'] == []
    assert any(i['code'] == 'missing_answer' for i in first['issues'])
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    invalid = draft(bank['chapters'][0]['id'], correct_choice_id=first['choices'][0]['id'])
    response = client.post(f"/api/v1/banks/{bank['id']}/questions", json={'bank_revision': bank['revision'], 'question': invalid})
    assert response.status_code == 422
    assert set(response.json()) == {'code', 'message', 'details'}
    invalid['correct_choice_id'] = str(uuid4())
    assert client.post(f"/api/v1/banks/{bank['id']}/questions", json={'bank_revision': bank['revision'], 'question': invalid}).status_code == 422


def test_pagination_filter_and_missing_ids(client):
    bank = setup_bank(client)
    for _ in range(3):
        add_question(client, bank, draft(bank['chapters'][0]['id']))
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    response = client.get(f"/api/v1/banks/{bank['id']}/questions?offset=1&limit=1&issue_code=missing_answer")
    assert response.status_code == 200
    assert response.json()['total'] == 3
    assert len(response.json()['items']) == 1
    assert client.get(f"/api/v1/banks/{bank['id']}/questions?limit=101").status_code == 422
    assert client.get(f'/api/v1/questions/{uuid4()}').status_code == 404
    assert client.get(f'/api/v1/banks/{uuid4()}').status_code == 404
    assert client.get('/api/v1/banks/invalid').status_code == 422
    assert bank['question_count'] == 3
    assert client.get('/api/v1/banks').json()[0]['id'] == bank['id']


def test_chapter_update_and_cross_bank_validation(client):
    bank = setup_bank(client)
    chapter_id = bank['chapters'][0]['id']
    response = client.patch(f'/api/v1/chapters/{chapter_id}', json={'bank_revision': bank['revision'], 'title': 'Renamed', 'order': 9})
    assert response.status_code == 200
    assert response.json()['chapters'][0] == {'id': chapter_id, 'title': 'Renamed', 'order': 0, 'question_count': 0}
    assert response.json()['revision'] == bank['revision'] + 1
    assert client.patch(f'/api/v1/chapters/{chapter_id}', json={'bank_revision': bank['revision'], 'title': 'Stale', 'order': 0}).status_code == 409
    other = setup_bank(client)
    response = client.post(f"/api/v1/banks/{other['id']}/questions", json={'bank_revision': other['revision'], 'question': draft(chapter_id)})
    assert response.status_code == 422


def test_bank_lock_serializes_concurrent_updates(client, session):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from fastapi import HTTPException
    from app.library.service import update_bank

    bank = setup_bank(client)
    barrier = Barrier(2)

    def update(title):
        with Session(session.bind) as db:
            barrier.wait(timeout=5)
            try:
                result = update_bank(db, bank['id'], bank['revision'], title)
                db.commit()
                return 200, result.title
            except HTTPException as exc:
                db.rollback()
                return exc.status_code, None

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(update, ['Tab A', 'Tab B']))
    assert sorted(status for status, _ in results) == [200, 409]
    latest = client.get(f"/api/v1/banks/{bank['id']}").json()
    assert latest['revision'] == bank['revision'] + 1
    assert latest['title'] == next(title for status, title in results if status == 200)


def test_questions_follow_chapter_and_creation_order(client):
    bank = setup_bank(client)
    bank = client.post(f"/api/v1/banks/{bank['id']}/chapters", json={'bank_revision': bank['revision'], 'title': 'Second'}).json()
    expected = {c['id']: [] for c in bank['chapters']}
    for chapter in reversed(bank['chapters']):
        for number in range(1, 5):
            bank = client.get(f"/api/v1/banks/{bank['id']}").json()
            saved = add_question(client, bank, draft(chapter['id'], source_number=str(number)))
            expected[chapter['id']].append(saved['id'])
    items = client.get(f"/api/v1/banks/{bank['id']}/questions").json()['items']
    assert [q['id'] for q in items] == [qid for c in bank['chapters'] for qid in expected[c['id']]]


def test_restructure_keeps_replacements_between_neighbors(client):
    bank = setup_bank(client)
    chapter = bank['chapters'][0]['id']
    originals = []
    for number in range(3):
        originals.append(add_question(client, bank, draft(chapter, source_number=str(number))))
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    replacements = [draft(chapter), draft(chapter)]
    response = client.post(f"/api/v1/banks/{bank['id']}/restructure", json={
        'bank_revision': bank['revision'], 'question_ids': [originals[1]['id']],
        'source_block_ids': [], 'replacements': replacements})
    assert response.status_code == 200, response.text
    items = client.get(f"/api/v1/banks/{bank['id']}/questions").json()['items']
    assert [q['id'] for q in items] == [originals[0]['id'], *[q['id'] for q in replacements], originals[2]['id']]


def test_bank_summary_and_detail_expose_created_at(client):
    from datetime import datetime

    created = client.post('/api/v1/banks', json={'title': 'Timestamped bank'})
    assert created.status_code == 200, created.text
    detail = created.json()
    assert isinstance(detail['created_at'], str)
    parsed_detail = datetime.fromisoformat(detail['created_at'])
    assert parsed_detail.tzinfo is not None

    listed = client.get('/api/v1/banks')
    assert listed.status_code == 200, listed.text
    summaries = listed.json()
    match = next(row for row in summaries if row['id'] == detail['id'])
    assert isinstance(match['created_at'], str)
    assert datetime.fromisoformat(match['created_at']) == parsed_detail


def test_bank_position_numbering_across_insert_move_delete_and_filters(client):
    bank = setup_bank(client)
    ch1 = bank['chapters'][0]['id']
    bank = client.post(
        f"/api/v1/banks/{bank['id']}/chapters",
        json={'bank_revision': bank['revision'], 'title': 'Chapter 2'},
    ).json()
    ch2 = bank['chapters'][1]['id']

    # Seed 5 questions in Chapter 1 (source_number '1'..'5') and 3 in Chapter 2 (source_number '6'..'8').
    seeded_ch1 = []
    for i in range(1, 6):
        latest_bank = client.get(f"/api/v1/banks/{bank['id']}").json()
        q = draft(ch1, source_number=str(i), stem=[{'text': f'Ch1 Q{i}'}])
        q['correct_choice_id'] = q['choices'][0]['id']
        created = add_question(client, latest_bank, q)
        assert created['bank_position'] == i
        seeded_ch1.append(created)

    seeded_ch2 = []
    for i in range(6, 9):
        latest_bank = client.get(f"/api/v1/banks/{bank['id']}").json()
        # Give question with source_number '7' a missing_answer issue for issue_code filter test.
        q = draft(ch2, source_number=str(i), stem=[{'text': f'Ch2 Q{i}'}])
        if i != 7:
            q['correct_choice_id'] = q['choices'][0]['id']
        created = add_question(client, latest_bank, q)
        assert created['bank_position'] == i
        seeded_ch2.append(created)

    # 1) Insert BEFORE question 3 -> new question is bank_position=3, old Q3 becomes 4.
    latest_bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    before_q3 = draft(ch1, source_number=None, stem=[{'text': 'Inserted before Q3'}])
    before_q3['correct_choice_id'] = before_q3['choices'][0]['id']
    resp = client.post(
        f"/api/v1/banks/{bank['id']}/questions",
        json={'bank_revision': latest_bank['revision'], 'before_id': seeded_ch1[2]['id'], 'question': before_q3},
    )
    assert resp.status_code == 200, resp.text
    inserted_before = resp.json()
    assert inserted_before['bank_position'] == 3
    assert inserted_before['source_number'] is None

    items = client.get(f"/api/v1/banks/{bank['id']}/questions?limit=100").json()['items']
    assert [(q['bank_position'], q['source_number']) for q in items] == [
        (1, '1'), (2, '2'), (3, None), (4, '3'), (5, '4'), (6, '5'),
        (7, '6'), (8, '7'), (9, '8'),
    ]

    # 2) Insert AFTER old Q3 (now at position 4) -> new question becomes 5, old Q4 becomes 6, etc.
    latest_bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    after_q3 = draft(ch1, source_number=None, stem=[{'text': 'Inserted after Q3'}])
    after_q3['correct_choice_id'] = after_q3['choices'][0]['id']
    resp = client.post(
        f"/api/v1/banks/{bank['id']}/questions",
        json={'bank_revision': latest_bank['revision'], 'after_id': seeded_ch1[2]['id'], 'question': after_q3},
    )
    assert resp.status_code == 200, resp.text
    inserted_after = resp.json()
    assert inserted_after['bank_position'] == 5

    items = client.get(f"/api/v1/banks/{bank['id']}/questions?limit=100").json()['items']
    assert [(q['bank_position'], q['source_number']) for q in items] == [
        (1, '1'), (2, '2'), (3, None), (4, '3'), (5, None), (6, '4'), (7, '5'),
        (8, '6'), (9, '7'), (10, '8'),
    ]

    # 3) Move position 7 (seeded_ch1[4], source_number='5') UP to position 6.
    latest_bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    move_resp = client.post(
        f"/api/v1/questions/{seeded_ch1[4]['id']}/move",
        json={'bank_revision': latest_bank['revision'], 'direction': 'up'},
    )
    assert move_resp.status_code == 200, move_resp.text
    moved_q = client.get(f"/api/v1/questions/{seeded_ch1[4]['id']}").json()
    assert moved_q['bank_position'] == 6
    assert moved_q['source_number'] == '5'
    displaced_q = client.get(f"/api/v1/questions/{seeded_ch1[3]['id']}").json()
    assert displaced_q['bank_position'] == 7
    assert displaced_q['source_number'] == '4'

    # 4) Filtering by chapter_id, issue_code, and pagination preserve global bank_position.
    ch2_page = client.get(f"/api/v1/banks/{bank['id']}/questions?chapter_id={ch2}&offset=1&limit=2").json()
    assert ch2_page['total'] == 3
    assert [(q['bank_position'], q['source_number']) for q in ch2_page['items']] == [
        (9, '7'), (10, '8'),
    ]

    issue_page = client.get(f"/api/v1/banks/{bank['id']}/questions?issue_code=missing_answer").json()
    assert issue_page['total'] == 1
    assert [(q['bank_position'], q['source_number']) for q in issue_page['items']] == [(9, '7')]

    paged = client.get(f"/api/v1/banks/{bank['id']}/questions?offset=5&limit=3").json()
    assert [(q['bank_position'], q['source_number']) for q in paged['items']] == [
        (6, '5'), (7, '4'), (8, '6'),
    ]

    # 5) PUT update_question returns accurate bank_position (even when moving chapters).
    updated_payload = moved_q | {'chapter_id': ch2}
    put_resp = client.put(
        f"/api/v1/questions/{moved_q['id']}",
        json={'revision': moved_q['revision'], 'question': updated_payload},
    )
    assert put_resp.status_code == 200, put_resp.text
    assert put_resp.json()['bank_position'] == 10
    assert put_resp.json()['source_number'] == '5'

    # 6) Delete inserted_before (currently position 3) -> positions stay contiguous 1..9.
    latest_bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    del_resp = client.delete(
        f"/api/v1/questions/{inserted_before['id']}?bank_revision={latest_bank['revision']}&revision={inserted_before['revision']}"
    )
    assert del_resp.status_code == 200, del_resp.text
    after_delete = client.get(f"/api/v1/banks/{bank['id']}/questions?limit=100").json()['items']
    assert [q['bank_position'] for q in after_delete] == list(range(1, 10))
    assert [q['source_number'] for q in after_delete] == ['1', '2', '3', None, '4', '6', '7', '8', '5']


def test_bank_detail_returns_chapter_question_counts_including_empty_chapter(client):
    bank = setup_bank(client)
    ch1 = bank['chapters'][0]['id']
    bank = client.post(
        f"/api/v1/banks/{bank['id']}/chapters",
        json={'bank_revision': bank['revision'], 'title': 'Chapter 2'},
    ).json()
    ch2 = bank['chapters'][1]['id']
    bank = client.post(
        f"/api/v1/banks/{bank['id']}/chapters",
        json={'bank_revision': bank['revision'], 'title': 'Empty Chapter'},
    ).json()
    ch3 = bank['chapters'][2]['id']

    for idx in range(3):
        latest = client.get(f"/api/v1/banks/{bank['id']}").json()
        add_question(client, latest, draft(ch1, source_number=f'1.{idx + 1}'))

    latest = client.get(f"/api/v1/banks/{bank['id']}").json()
    add_question(client, latest, draft(ch2, source_number='2.1'))

    detail = client.get(f"/api/v1/banks/{bank['id']}").json()
    assert detail['question_count'] == 4
    counts_by_id = {c['id']: c['question_count'] for c in detail['chapters']}
    assert counts_by_id == {ch1: 3, ch2: 1, ch3: 0}


def test_list_questions_issue_code_any_and_specific(client):
    bank = setup_bank(client)
    ch1 = bank['chapters'][0]['id']

    # 1) Clean question (no issues)
    q_clean = draft(ch1, source_number='1', stem=[{'text': 'Clean question'}])
    q_clean['correct_choice_id'] = q_clean['choices'][0]['id']
    created_clean = add_question(client, bank, q_clean)
    assert created_clean['issues'] == []

    # 2) Question with missing_answer
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    q_missing = draft(ch1, source_number='2', stem=[{'text': 'Missing answer question'}])
    created_missing = add_question(client, bank, q_missing)
    assert [i['code'] for i in created_missing['issues']] == ['missing_answer']

    # 3) Question with format_review only
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    q_format_id = str(uuid4())
    q_format = draft(
        ch1,
        id=q_format_id,
        source_number='3',
        stem=[{'text': 'Format review question'}],
        issues=[{'code': 'format_review', 'message': 'Check format', 'question_id': q_format_id}],
    )
    q_format['correct_choice_id'] = q_format['choices'][0]['id']
    created_format = add_question(client, bank, q_format)
    assert [i['code'] for i in created_format['issues']] == ['format_review']

    # 4) Question with multiple issues (choice_count_warning + missing_answer)
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    q_multi_id = str(uuid4())
    q_multi = draft(
        ch1,
        id=q_multi_id,
        source_number='4',
        stem=[{'text': 'Multiple issues question'}],
        issues=[{'code': 'choice_count_warning', 'message': 'Too few choices', 'question_id': q_multi_id}],
    )
    created_multi = add_question(client, bank, q_multi)
    assert {i['code'] for i in created_multi['issues']} == {'choice_count_warning', 'missing_answer'}

    any_resp = client.get(f"/api/v1/banks/{bank['id']}/questions?issue_code=__any__")
    assert any_resp.status_code == 200
    any_page = any_resp.json()
    assert any_page['total'] == 3
    assert [item['id'] for item in any_page['items']] == [
        created_missing['id'],
        created_format['id'],
        created_multi['id'],
    ]
    assert created_clean['id'] not in [item['id'] for item in any_page['items']]

    missing_page = client.get(f"/api/v1/banks/{bank['id']}/questions?issue_code=missing_answer").json()
    assert missing_page['total'] == 2
    assert [item['id'] for item in missing_page['items']] == [created_missing['id'], created_multi['id']]

    format_page = client.get(f"/api/v1/banks/{bank['id']}/questions?issue_code=format_review").json()
    assert format_page['total'] == 1
    assert [item['id'] for item in format_page['items']] == [created_format['id']]

    choice_warn_page = client.get(f"/api/v1/banks/{bank['id']}/questions?issue_code=choice_count_warning").json()
    assert choice_warn_page['total'] == 1
    assert [item['id'] for item in choice_warn_page['items']] == [created_multi['id']]


def test_list_questions_issue_code_answered(client):
    bank = setup_bank(client)
    ch1 = bank['chapters'][0]['id']

    # 1) Clean answered question (no issues)
    q_clean = draft(ch1, source_number='1', stem=[{'text': 'Clean answered question'}])
    q_clean['correct_choice_id'] = q_clean['choices'][0]['id']
    created_clean = add_question(client, bank, q_clean)
    assert created_clean['correct_choice_id'] is not None

    # 2) Unanswered question (correct_choice_id is None)
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    q_missing = draft(ch1, source_number='2', stem=[{'text': 'Unanswered question'}])
    created_missing = add_question(client, bank, q_missing)
    assert created_missing['correct_choice_id'] is None

    # 3) Answered question that still has another non-answer issue
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    q_format_id = str(uuid4())
    q_format = draft(
        ch1,
        id=q_format_id,
        source_number='3',
        stem=[{'text': 'Answered format review question'}],
        issues=[{'code': 'format_review', 'message': 'Check format', 'question_id': q_format_id}],
    )
    q_format['correct_choice_id'] = q_format['choices'][1]['id']
    created_format = add_question(client, bank, q_format)
    assert created_format['correct_choice_id'] is not None

    resp = client.get(f"/api/v1/banks/{bank['id']}/questions?issue_code=__answered__")
    assert resp.status_code == 200
    page = resp.json()
    assert page['total'] == 2
    assert [item['id'] for item in page['items']] == [created_clean['id'], created_format['id']]
    assert all(item['correct_choice_id'] is not None for item in page['items'])
    assert created_missing['id'] not in [item['id'] for item in page['items']]


def test_save_question_clears_review_issues_on_edit_only(client):
    bank = setup_bank(client)
    ch1 = bank['chapters'][0]['id']

    # 1) Creating a question via POST preserves review issues and increments bank.issue_count
    q1_id = str(uuid4())
    q1 = draft(
        ch1,
        id=q1_id,
        source_number='1',
        stem=[{'text': 'Imported conflict question'}],
        issues=[
            {'code': 'answer_conflict', 'message': 'Conflicting answers', 'question_id': q1_id},
            {'code': 'format_review', 'message': 'Check formatting', 'question_id': q1_id},
        ],
    )
    q1['correct_choice_id'] = q1['choices'][0]['id']
    created = add_question(client, bank, q1)
    assert [i['code'] for i in created['issues']] == ['answer_conflict', 'format_review']
    detail = client.get(f"/api/v1/banks/{bank['id']}").json()
    assert detail['issue_count'] == 2

    # 2) Editing via PUT with a valid correct_choice_id clears all review issues and decrements bank.issue_count
    updated_resp = client.put(
        f"/api/v1/questions/{created['id']}",
        json={'revision': created['revision'], 'question': created},
    )
    assert updated_resp.status_code == 200, updated_resp.text
    updated = updated_resp.json()
    assert updated['issues'] == []
    detail = client.get(f"/api/v1/banks/{bank['id']}").json()
    assert detail['issue_count'] == 0

    # 3) Editing via PUT with correct_choice_id=None clears old review issues and leaves only missing_answer
    q2_id = str(uuid4())
    q2 = draft(
        ch1,
        id=q2_id,
        source_number='2',
        stem=[{'text': 'Unanswered review question'}],
        issues=[
            {'code': 'answer_conflict', 'message': 'Conflicting answers', 'question_id': q2_id},
            {'code': 'format_review', 'message': 'Check formatting', 'question_id': q2_id},
        ],
    )
    created_q2 = add_question(client, detail, q2)
    assert [i['code'] for i in created_q2['issues']] == ['answer_conflict', 'format_review', 'missing_answer']
    detail = client.get(f"/api/v1/banks/{bank['id']}").json()
    assert detail['issue_count'] == 3

    created_q2['correct_choice_id'] = None
    updated_q2_resp = client.put(
        f"/api/v1/questions/{created_q2['id']}",
        json={'revision': created_q2['revision'], 'question': created_q2},
    )
    assert updated_q2_resp.status_code == 200, updated_q2_resp.text
    updated_q2 = updated_q2_resp.json()
    assert [i['code'] for i in updated_q2['issues']] == ['missing_answer']
    detail = client.get(f"/api/v1/banks/{bank['id']}").json()
    assert detail['issue_count'] == 1


def _seed_source_and_job(session: Session, bank_id, filename='exam.pdf', role='questions', page_count=20):
    from uuid import UUID
    from app.imports.models import ImportJob, SourceDocument

    doc = SourceDocument(
        id=uuid4(),
        bank_id=UUID(str(bank_id)),
        filename=filename,
        role=role,
        kind='pdf',
        sha256=uuid4().hex,
        size_bytes=1024,
        storage_relpath=f'sources/{bank_id}/{uuid4().hex}.pdf',
        page_count=page_count,
    )
    session.add(doc)
    session.flush()
    job = ImportJob(
        id=uuid4(),
        bank_id=UUID(str(bank_id)),
        document_id=doc.id,
        role=role,
        request_id=f'req-{uuid4().hex}',
        payload_fingerprint=uuid4().hex,
        state='succeeded',
    )
    session.add(job)
    session.flush()
    return doc, job


def test_answer_source_refs_from_answer_entry_on_other_page(client, session):
    from uuid import UUID
    from app.imports.models import AnswerEntry

    bank = setup_bank(client)
    chapter_id = bank['chapters'][0]['id']
    doc, job = _seed_source_and_job(session, bank['id'])

    q = draft(
        chapter_id,
        source_number='7',
        source_refs=[{'document_id': str(doc.id), 'block_ids': ['q-7'], 'page': 2, 'bbox': None}],
    )
    created = add_question(client, bank, q)

    session.add(
        AnswerEntry(
            id=uuid4(),
            bank_id=UUID(bank['id']),
            import_job_id=job.id,
            document_id=doc.id,
            chapter_hint=None,
            source_number='7',
            choice_label='B',
            explanation=[],
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['ans-7'], 'page': 12, 'bbox': None}],
        )
    )
    session.commit()

    list_resp = client.get(f"/api/v1/banks/{bank['id']}/questions").json()
    assert list_resp['total'] == 1
    assert list_resp['items'][0]['answer_source_refs'] == [
        {'document_id': str(doc.id), 'block_ids': ['ans-7'], 'page': 12, 'bbox': None}
    ]

    get_resp = client.get(f"/api/v1/questions/{created['id']}").json()
    assert get_resp['answer_source_refs'] == [
        {'document_id': str(doc.id), 'block_ids': ['ans-7'], 'page': 12, 'bbox': None}
    ]


def test_answer_source_refs_disambiguates_chapters_by_chapter_hint(client, session):
    from uuid import UUID
    from app.imports.models import AnswerEntry

    resp = client.post('/api/v1/banks', json={'title': 'Multi-chapter bank'})
    assert resp.status_code == 200
    bank = resp.json()
    bank = client.post(
        f"/api/v1/banks/{bank['id']}/chapters",
        json={'bank_revision': bank['revision'], 'title': 'Chương 1: Đại số'},
    ).json()
    bank = client.post(
        f"/api/v1/banks/{bank['id']}/chapters",
        json={'bank_revision': bank['revision'], 'title': 'Chương 2: Hình học'},
    ).json()
    ch1_id = bank['chapters'][0]['id']
    ch2_id = bank['chapters'][1]['id']

    doc, job = _seed_source_and_job(session, bank['id'], page_count=30)

    q1 = add_question(
        client,
        bank,
        draft(
            ch1_id,
            source_number='1',
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c1-q1'], 'page': 2, 'bbox': None}],
        ),
    )
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    q2 = add_question(
        client,
        bank,
        draft(
            ch2_id,
            source_number='1',
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c2-q1'], 'page': 11, 'bbox': None}],
        ),
    )

    session.add_all([
        AnswerEntry(
            id=uuid4(),
            bank_id=UUID(bank['id']),
            import_job_id=job.id,
            document_id=doc.id,
            chapter_hint='Chương 1',
            source_number='1',
            choice_label='A',
            explanation=[],
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c1-ans1'], 'page': 9, 'bbox': None}],
        ),
        AnswerEntry(
            id=uuid4(),
            bank_id=UUID(bank['id']),
            import_job_id=job.id,
            document_id=doc.id,
            chapter_hint='Chương 2',
            source_number='1',
            choice_label='C',
            explanation=[],
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c2-ans1'], 'page': 22, 'bbox': None}],
        ),
    ])
    session.commit()

    items = client.get(f"/api/v1/banks/{bank['id']}/questions").json()['items']
    by_id = {item['id']: item for item in items}
    assert by_id[q1['id']]['answer_source_refs'][0]['page'] == 9
    assert by_id[q1['id']]['answer_source_refs'][0]['block_ids'] == ['c1-ans1']
    assert by_id[q2['id']]['answer_source_refs'][0]['page'] == 22
    assert by_id[q2['id']]['answer_source_refs'][0]['block_ids'] == ['c2-ans1']


def test_answer_source_refs_from_answer_evidence(client, session):
    bank = setup_bank(client)
    chapter_id = bank['chapters'][0]['id']
    doc, _ = _seed_source_and_job(session, bank['id'])
    ans_doc, _ = _seed_source_and_job(session, bank['id'], filename='answers.pdf', role='answer_key', page_count=5)
    session.commit()

    ev_ref = {'document_id': str(ans_doc.id), 'block_ids': ['ev-1'], 'page': 3, 'bbox': None}
    q = draft(
        chapter_id,
        source_number='4',
        source_refs=[{'document_id': str(doc.id), 'block_ids': ['q-4'], 'page': 1, 'bbox': None}],
        answer_evidence=[
            {'code': 'answer_key', 'message': 'Đáp án: A', 'source_refs': [ev_ref, ev_ref]},
        ],
    )
    created = add_question(client, bank, q)
    assert created['answer_source_refs'] == [ev_ref]

    listed = client.get(f"/api/v1/banks/{bank['id']}/questions").json()['items']
    assert listed[0]['answer_source_refs'] == [ev_ref]


def test_source_page_links_maps_chapters_and_answer_pages(client, session):
    from uuid import UUID
    from app.imports.models import AnswerEntry

    resp = client.post('/api/v1/banks', json={'title': 'Multi-chapter page links'})
    assert resp.status_code == 200
    bank = resp.json()
    bank = client.post(
        f"/api/v1/banks/{bank['id']}/chapters",
        json={'bank_revision': bank['revision'], 'title': 'Chương 1: Đại số'},
    ).json()
    bank = client.post(
        f"/api/v1/banks/{bank['id']}/chapters",
        json={'bank_revision': bank['revision'], 'title': 'Chương 2: Hình học'},
    ).json()
    ch1_id = bank['chapters'][0]['id']
    ch2_id = bank['chapters'][1]['id']

    doc, job = _seed_source_and_job(session, bank['id'], page_count=120)

    # Chương 1: trang 21 -> đáp án trang 51; trang 25 -> đáp án cùng trang (không đưa vào page_to_answer)
    add_question(
        client,
        bank,
        draft(
            ch1_id,
            source_number='1',
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c1-q1'], 'page': 21, 'bbox': None}],
        ),
    )
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    add_question(
        client,
        bank,
        draft(
            ch1_id,
            source_number='2',
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c1-q2'], 'page': 25, 'bbox': None}],
            answer_evidence=[
                {
                    'code': 'inline_answer',
                    'message': 'Đáp án: B',
                    'source_refs': [{'document_id': str(doc.id), 'block_ids': ['c1-q2-ans'], 'page': 25, 'bbox': None}],
                }
            ],
        ),
    )
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    # Chương 2: trang 53 -> đáp án trang 113
    add_question(
        client,
        bank,
        draft(
            ch2_id,
            source_number='1',
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c2-q1'], 'page': 53, 'bbox': None}],
        ),
    )

    session.add_all([
        AnswerEntry(
            id=uuid4(),
            bank_id=UUID(bank['id']),
            import_job_id=job.id,
            document_id=doc.id,
            chapter_hint='Chương 1',
            source_number='1',
            choice_label='A',
            explanation=[],
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c1-ans1'], 'page': 51, 'bbox': None}],
        ),
        AnswerEntry(
            id=uuid4(),
            bank_id=UUID(bank['id']),
            import_job_id=job.id,
            document_id=doc.id,
            chapter_hint='Chương 1',
            source_number='2',
            choice_label='B',
            explanation=[],
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c1-q2-ans'], 'page': 25, 'bbox': None}],
        ),
        AnswerEntry(
            id=uuid4(),
            bank_id=UUID(bank['id']),
            import_job_id=job.id,
            document_id=doc.id,
            chapter_hint='Chương 2',
            source_number='1',
            choice_label='C',
            explanation=[],
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c2-ans1'], 'page': 113, 'bbox': None}],
        ),
        # Trang tiếp theo của bảng đáp án Chương 2 (trang 114)
        AnswerEntry(
            id=uuid4(),
            bank_id=UUID(bank['id']),
            import_job_id=job.id,
            document_id=doc.id,
            chapter_hint='Chương 2',
            source_number='40',
            choice_label='D',
            explanation=[],
            source_refs=[{'document_id': str(doc.id), 'block_ids': ['c2-ans40'], 'page': 114, 'bbox': None}],
        ),
    ])
    session.commit()

    links_resp = client.get(f"/api/v1/banks/{bank['id']}/source-page-links")
    assert links_resp.status_code == 200
    data = links_resp.json()

    assert data['page_to_answer'] == {
        f'{doc.id}:21': {'document_id': str(doc.id), 'block_ids': ['c1-ans1'], 'page': 51, 'bbox': None},
        f'{doc.id}:53': {'document_id': str(doc.id), 'block_ids': ['c2-ans1'], 'page': 113, 'bbox': None},
    }
    assert f'{doc.id}:25' not in data['page_to_answer']
    assert data['answer_pages'] == [f'{doc.id}:51', f'{doc.id}:113', f'{doc.id}:114']
