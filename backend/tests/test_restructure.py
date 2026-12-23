from uuid import uuid4

from test_library import add_question, draft, setup_bank


def test_split_merge_preserves_source(client):
    bank = setup_bank(client)
    chapter = bank['chapters'][0]['id']
    refs = [{'document_id': str(uuid4()), 'block_ids': [str(i)]} for i in range(2)]
    originals = []
    for ref in refs:
        originals.append(add_question(client, bank, draft(chapter, source_refs=[ref])))
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    merged = draft(chapter, source_refs=refs)
    payload = {'bank_revision': bank['revision'], 'question_ids': [q['id'] for q in originals], 'source_block_ids': ['0', '1'], 'replacements': [merged]}
    response = client.post(f"/api/v1/banks/{bank['id']}/restructure", json=payload)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result['question_ids'] == [merged['id']]
    assert client.post(f"/api/v1/banks/{bank['id']}/restructure", json=payload).status_code == 409
    split = [draft(chapter, source_refs=[ref]) for ref in refs]
    response = client.post(f"/api/v1/banks/{bank['id']}/restructure", json=payload | {'bank_revision': result['revision'], 'question_ids': [merged['id']], 'replacements': split})
    assert response.status_code == 200
    items = client.get(f"/api/v1/banks/{bank['id']}/questions").json()['items']
    assert len(items) == 2
    assert {r['block_ids'][0] for q in items for r in q['source_refs']} == {'0', '1'}
    assert all(q['source_number'] == '1' for q in items)


def test_restructure_cannot_discard_sources_or_partially_delete(client):
    bank = setup_bank(client)
    original = add_question(client, bank, draft(bank['chapters'][0]['id'], source_refs=[{'document_id': str(uuid4()), 'block_ids': ['block']}]))
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    response = client.post(f"/api/v1/banks/{bank['id']}/restructure", json={'bank_revision': bank['revision'], 'question_ids': [original['id']], 'source_block_ids': ['block'], 'replacements': [draft(original['chapter_id'])]})
    assert response.status_code == 422
    assert client.get(f"/api/v1/questions/{original['id']}").status_code == 200
    assert client.get(f"/api/v1/banks/{bank['id']}").json()['revision'] == bank['revision']


def test_restructure_reuses_question_and_choice_ids(client):
    bank = setup_bank(client)
    original = add_question(client, bank, draft(bank['chapters'][0]['id']))
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    replacement = original | {'stem': [{'text': 'Restructured'}]}
    response = client.post(f"/api/v1/banks/{bank['id']}/restructure", json={'bank_revision': bank['revision'], 'question_ids': [original['id']], 'source_block_ids': [], 'replacements': [replacement]})
    assert response.status_code == 200, response.text
    reloaded = client.get(f"/api/v1/questions/{original['id']}").json()
    assert reloaded['revision'] == original['revision'] + 1
    assert reloaded['choices'] == original['choices']


def test_restructure_keeps_choice_sources_and_reference_geometry(client):
    bank = setup_bank(client)
    question = draft(bank['chapters'][0]['id'])
    question['choices'][0]['source_refs'] = [{'document_id': str(uuid4()), 'block_ids': ['choice-block'], 'page': 3, 'bbox': [1, 2, 3, 4]}]
    original = add_question(client, bank, question)
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    replacement = draft(original['chapter_id'])
    payload = {'bank_revision': bank['revision'], 'question_ids': [original['id']], 'source_block_ids': ['choice-block'], 'replacements': [replacement]}
    assert client.post(f"/api/v1/banks/{bank['id']}/restructure", json=payload).status_code == 422
    replacement['source_refs'] = original['choices'][0]['source_refs']
    response = client.post(f"/api/v1/banks/{bank['id']}/restructure", json=payload)
    assert response.status_code == 200
    assert client.get(f"/api/v1/questions/{replacement['id']}").json()['source_refs'] == original['choices'][0]['source_refs']
