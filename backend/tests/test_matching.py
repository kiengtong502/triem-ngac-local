from uuid import UUID, uuid4

import pytest

from app.imports.matching import chapter_matches, normalized
from app.imports.models import AnswerEntry, ImportJob, SourceDocument
from test_library import add_question, draft, setup_bank
from test_uploads import upload, uploads


def seed(client, session, *, numbers=('1',), role='answer_key', label='B', explanation=None):
    bank = setup_bank(client)
    questions = []
    for number in numbers:
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
        questions.append(add_question(client, bank, draft(bank['chapters'][0]['id'],
                         source_number=number, explanation=[])))
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    document = SourceDocument(id=uuid4(), bank_id=UUID(bank['id']), filename='key.txt', role=role,
                              kind='txt', sha256=str(uuid4()), size_bytes=10, storage_relpath='key.txt')
    session.add(document)
    session.flush()
    job = ImportJob(id=uuid4(), bank_id=document.bank_id, document_id=document.id, role=role,
                    request_id=str(uuid4()), payload_fingerprint='key', state='succeeded')
    session.add(job)
    session.flush()
    entry = AnswerEntry(id=uuid4(), bank_id=document.bank_id, import_job_id=job.id, document_id=document.id,
                        source_number='1', choice_label=label, chapter_hint=None,
                        explanation=explanation or [], source_refs=[{'document_id': str(document.id), 'block_ids': ['key']}])
    session.add(entry)
    session.commit()
    return bank, questions, job, entry


def preview(client, bank, job, **extra):
    response = client.post(f"/api/v1/banks/{bank['id']}/merge-preview", json={'import_id': str(job.id), **extra})
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize('label', list('ABCD'))
def test_merge_stripped_author_choices(client, session, label):
    from app.library.models import Choice
    from sqlalchemy import select
    bank, questions, job, entry = seed(client, session, label=label)
    choices = session.scalars(select(Choice).where(Choice.question_id == UUID(questions[0]['id']))
                              .order_by(Choice.order)).all()
    for choice, text in zip(choices, ['C. Mác', 'V.I. Lênin', 'Ph. Ăngghen']):
        choice.content = [{'text': text}]
    fourth = Choice(id=uuid4(), question_id=choices[0].question_id, order=3,
                    content=[{'text': 'Khác'}], source_refs=[])
    session.add(fourth)
    session.commit()
    row = preview(client, bank, job)['rows'][0]
    assert row['status'] == 'matched'
    assert row['proposed_choice_id'] == str((choices + [fourth])[ord(label) - ord('A')].id)


def test_merge_duplicate_explicit_labels_conflict(client, session):
    from app.library.models import Choice
    from sqlalchemy import select
    bank, questions, job, entry = seed(client, session, label='B')
    choices = session.scalars(select(Choice).order_by(Choice.order)).all()
    for choice, text in zip(choices, ['A. One', 'B. Two', 'B. Three']):
        choice.content = [{'text': text}]
    session.commit()
    row = preview(client, bank, job)['rows'][0]
    assert row['status'] == 'conflict'
    assert row['proposed_choice_id'] is None


def test_duplicate_numbers_require_scope(client, session):
    bank, questions, job, entry = seed(client, session)
    bank = client.post(f"/api/v1/banks/{bank['id']}/chapters",
                       json={'bank_revision': bank['revision'], 'title': 'Chương 2: Next'}).json()
    second = add_question(client, bank, draft(bank['chapters'][1]['id'], explanation=[]))
    result = preview(client, bank, job)
    assert result['rows'][0]['status'] == 'ambiguous'
    assert set(result['rows'][0]['candidate_question_ids']) == {questions[0]['id'], second['id']}
    assert result['rows'][0]['proposed_choice_id'] is None
    assert client.get(f"/api/v1/questions/{second['id']}").json()['correct_choice_id'] is None
    scoped = preview(client, bank, job, scope_chapter_id=bank['chapters'][1]['id'])
    assert scoped['rows'][0]['status'] == 'matched'
    assert scoped['rows'][0]['candidate_question_ids'] == [second['id']]
    entry.chapter_hint = 'Chương 2'
    session.commit()
    assert preview(client, bank, job)['rows'][0]['candidate_question_ids'] == [second['id']]


def test_missing_and_mismatched_key(client, session):
    bank, questions, job, entry = seed(client, session, numbers=('1', '2', '3'))
    entry.source_number = '9'
    session.commit()
    row = preview(client, bank, job)['rows'][0]
    assert row['status'] == 'unmatched'
    assert row['candidate_question_ids'] == []
    assert all(client.get(f"/api/v1/questions/{q['id']}").json()['correct_choice_id'] is None for q in questions)
    entry.source_number = '3'
    session.commit()
    row = preview(client, bank, job)['rows'][0]
    assert row['candidate_question_ids'] == [questions[2]['id']]


def test_foreign_import_and_scope_rejected(client, session):
    bank, questions, job, entry = seed(client, session)
    other = setup_bank(client)
    for target, extra in [(other, {}), (bank, {'scope_chapter_id': other['chapters'][0]['id']})]:
        response = client.post(f"/api/v1/banks/{target['id']}/merge-preview", json={'import_id': str(job.id), **extra})
        assert response.status_code in (404, 409)
        assert set(response.json()) == {'code', 'message', 'details'}


def test_retry_document_entries_and_question_role(client, session):
    bank, questions, job, entry = seed(client, session, role='questions')
    retry = ImportJob(bank_id=job.bank_id, document_id=job.document_id, role=job.role,
                      request_id=str(uuid4()), payload_fingerprint='retry', state='succeeded')
    session.add(retry)
    session.commit()
    assert preview(client, bank, retry)['rows'][0]['status'] == 'matched'


def test_invalid_label_and_explicit_labels(client, session):
    bank, questions, job, entry = seed(client, session, label='Z')
    row = preview(client, bank, job)['rows'][0]
    assert row['status'] == 'conflict'
    assert 'invalid_choice_label' in row['conflicts']
    q = questions[0]
    q['choices'][0]['content'] = [{'text': 'B. First'}]
    q['choices'][1]['content'] = [{'text': 'A. Second'}]
    client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': q})
    entry.choice_label = 'B'
    session.commit()
    assert preview(client, bank, job)['rows'][0]['proposed_choice_id'] == q['choices'][0]['id']


def test_wrong_chapter_hint_never_falls_back_to_number(client, session):
    bank, questions, job, entry = seed(client, session)
    entry.chapter_hint = 'Nonexistent chapter'
    session.commit()
    assert preview(client, bank, job)['rows'][0]['status'] == 'unmatched'


def test_missing_number_does_not_match_unnumbered_question(client, session):
    bank, questions, job, entry = seed(client, session, numbers=(None,))
    entry.source_number = ''
    session.commit()
    assert preview(client, bank, job)['rows'][0]['status'] == 'unmatched'


@pytest.mark.parametrize('texts,label,index', [
    (['Hồ Chí Minh', 'Ph. Ăngghen', 'Tư tưởng X', 'C. Mác'], 'C', 2),
    (['Hồ Chí Minh', 'Ph. Ăngghen', 'Tư tưởng X', 'C. Mác'], 'A', 0),
    (['V.I. Lênin', 'Ph. Ăngghen', 'Tư tưởng X', 'C. Mác'], 'A', 0),
    (['V.I. Lênin', 'Ph. Ăngghen', 'Tư tưởng X', 'C. Mác'], 'C', 2),
    (['c. Third', 'a. First', 'b. Second'], 'C', 0),
    (['(c) Third', '(a) First', 'b) Second'], 'B', 2),
    (['B.No space', 'A.No space', 'Other'], 'A', 0),
    (['C. Mác', 'D. Other', 'Third'], 'C', 2),
    (['B. Second', 'A. First', 'Other'], 'A', 1),
])
def test_choice_labels_require_a_real_group(client, session, texts, label, index):
    bank, qs, job, entry = seed(client, session, label=label)
    q = qs[0]
    q['choices'] = [{'id': str(uuid4()), 'content': [{'text': t}]} for t in texts]
    response = client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': q})
    assert response.status_code == 200, response.text
    row = preview(client, bank, job)['rows'][0]
    assert row['status'] == 'matched'
    assert row['proposed_choice_id'] == q['choices'][index]['id']


@pytest.mark.parametrize('hint,title,expected', [
    ('Phần II', 'Phần II. Tô sáng', True),
    ('Part IV', 'Phần IV. Tô sáng', True),
    ('Phần 2', 'Part 2. Topic', True),
    ('Chapter III', 'Chương III. Topic', True),
    ('CHƯƠNG NHẬP MÔN', 'CHƯƠNG NHẬP MÔN: ĐỐI TƯỢNG, CHỨC NĂNG', True),
    ('Chuong nhap mon', 'CHƯƠNG NHẬP MÔN: ĐỐI TƯỢNG', True),
    ('Chương mở đầu', 'Chương mở đầu. Tổng quan', True),
    ('Chuong mo dau', 'Chương mở đầu: Giới thiệu', True),
    ('Phần mở đầu', 'Chương mở đầu: Giới thiệu', False),
    ('CHƯƠNG NHẬP MÔN', 'Chương 1: Nội dung', False),
    ('Chương 1', 'Phần 1', False),
    ('Phần II', 'Phần III', False),
])
def test_chapter_prefix_group_and_index(hint, title, expected):
    assert chapter_matches(hint, title) is expected


def test_vietnamese_d_normalization():
    assert normalized('Phần đầu') == 'phan dau'


def test_explicit_scope_overrides_differently_formatted_hint(client, session):
    bank, qs, job, entry = seed(client, session)
    entry.chapter_hint = 'Phần II'
    session.commit()
    row = preview(client, bank, job, scope_chapter_id=bank['chapters'][0]['id'])['rows'][0]
    assert row['status'] == 'matched'
    assert row['candidate_question_ids'] == [qs[0]['id']]


@pytest.mark.parametrize('state', ['queued', 'running'])
def test_preview_rejects_in_progress_import(client, session, state):
    bank, qs, job, entry = seed(client, session)
    job.state = state
    session.commit()
    response = client.post(f"/api/v1/banks/{bank['id']}/merge-preview", json={'import_id': str(job.id)})
    assert response.status_code == 409
    assert response.json()['code'] == 'import_in_progress'


def test_uploaded_part_answer_key_matches_chapter(uploads):
    from app.imports.worker import run_job
    job = upload(uploads, data='Phần II. Tô sáng\nCâu 1. Hỏi?\nA. Một\nB. Hai'.encode()).json()
    assert run_job(UUID(job['id'])).state == 'succeeded'
    key = upload(uploads, data='Đáp án Phần II\n1. B'.encode(), bank=job['bank_id'], role='answer_key').json()
    assert run_job(UUID(key['id'])).state == 'succeeded'
    response = uploads.post(f"/api/v1/banks/{job['bank_id']}/merge-preview", json={'import_id': key['id']})
    assert response.status_code == 200, response.text
    row = response.json()['rows'][0]
    assert row['status'] == 'matched'
    assert row['proposed_choice_id'] is not None


def test_unscoped_trailing_key_is_ambiguous_after_question_upload(uploads):
    from app.imports.worker import run_job
    content = '\n'.join(['Chương 1', 'Câu 1. Hỏi?', 'A. Một', 'B. Hai',
                         'Chương 2', 'Câu 1. Hỏi tiếp?', 'A. Ba', 'B. Bốn', 'BẢNG ĐÁP ÁN', '1. A'])
    job = upload(uploads, data=content.encode(), role='questions').json()
    assert run_job(UUID(job['id'])).state == 'succeeded'
    response = uploads.post(f"/api/v1/banks/{job['bank_id']}/merge-preview", json={'import_id': job['id']})
    assert response.status_code == 200, response.text
    rows = response.json()['rows']
    assert len(rows) == 1
    assert rows[0]['status'] == 'ambiguous'
    questions = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert len(questions) == 2
    assert set(rows[0]['candidate_question_ids']) == {q['id'] for q in questions}


def test_merge_row_includes_source_number_answer_label_and_clean_question_preview(client, session):
    bank, qs, job, entry = seed(client, session, numbers=('1', '2'), label='b')
    long_tail = ' '.join(['nội dung mở rộng rất dài'] * 8)
    q1 = client.get(f"/api/v1/questions/{qs[0]['id']}").json()
    q1['stem'] = [{'text': f'Tính tích phân [[img:asset-123]] của hàm số sau: {long_tail}'}]
    res1 = client.put(f"/api/v1/questions/{q1['id']}", json={'revision': q1['revision'], 'question': q1})
    assert res1.status_code == 200, res1.text

    q2 = client.get(f"/api/v1/questions/{qs[1]['id']}").json()
    q2['stem'] = [{'text': 'Công thức [[img:math-9]] đúng là gì?'}]
    res2 = client.put(f"/api/v1/questions/{q2['id']}", json={'revision': q2['revision'], 'question': q2})
    assert res2.status_code == 200, res2.text

    entry.source_number = 'Câu 1.'
    second = AnswerEntry(
        id=uuid4(),
        bank_id=entry.bank_id,
        import_job_id=job.id,
        document_id=job.document_id,
        source_number='2',
        choice_label=None,
        chapter_hint=None,
        explanation=[{'text': 'Chỉ có lời giải'}],
        source_refs=[],
    )
    missing = AnswerEntry(
        id=uuid4(),
        bank_id=entry.bank_id,
        import_job_id=job.id,
        document_id=job.document_id,
        source_number='99',
        choice_label='c',
        chapter_hint=None,
        explanation=[],
        source_refs=[],
    )
    session.add_all([second, missing])
    session.commit()

    rows_by_entry = {row['entry_id']: row for row in preview(client, bank, job)['rows']}

    row1 = rows_by_entry[str(entry.id)]
    assert row1['source_number'] == '1'
    assert row1['proposed_answer_label'] == 'B'
    assert row1['question_preview'] is not None
    assert '[[img:' not in row1['question_preview']
    assert len(row1['question_preview']) <= 120
    assert row1['question_preview'].startswith('Tính tích phân của hàm số sau:')
    assert row1['question_preview'].endswith('…')

    row2 = rows_by_entry[str(second.id)]
    assert row2['source_number'] == '2'
    assert row2['proposed_answer_label'] is None
    assert row2['question_preview'] == 'Công thức đúng là gì?'

    row3 = rows_by_entry[str(missing.id)]
    assert row3['status'] == 'unmatched'
    assert row3['source_number'] == '99'
    assert row3['proposed_answer_label'] == 'C'
    assert row3['question_preview'] is None
