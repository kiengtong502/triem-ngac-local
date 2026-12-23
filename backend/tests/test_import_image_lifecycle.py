from uuid import UUID

from test_image_assets import image_dir
from test_library import setup_bank, draft, add_question
from test_import_image_candidates import candidate, resolution
from test_exams import create, publish
from test_attempts import start


def test_published_attempt_image_refs_stay_immutable(user_clients, session, image_dir):
    owner, other = user_clients
    bank = setup_bank(owner)
    original = draft(bank['chapters'][0]['id'])
    original['correct_choice_id'] = original['choices'][0]['id']
    q = add_question(owner, bank, original)
    job, cid = candidate(owner, session, bank)
    body = resolution(owner, bank, cid, [q])
    body['actions'][0]['targets'][0]['choice_id'] = q['choices'][0]['id']
    result = owner.post(f'/api/v1/imports/{job}/image-resolutions', json=body)
    assert result.status_code == 200, result.text
    current = owner.get(f"/api/v1/questions/{q['id']}").json()
    ref = current['choices'][0]['images'][0]
    pending_job, pending_id = candidate(owner, session, bank)
    pending_asset = owner.get(f'/api/v1/imports/{pending_job}/images').json()['items'][0]['asset_id']
    published = publish(owner, create(owner, bank, settings={'shuffle_choices': True}))
    assert published.status_code == 200, published.text
    attempt = start(owner, published.json())
    item = attempt['items'][0]
    issued_choice = next(c for c in item['choices'] if c['id'] == q['choices'][0]['id'])
    assert issued_choice['images'] == [ref]
    route = f"/api/v1/attempts/{attempt['id']}/items/{item['id']}/images/{ref['asset_id']}"
    before = owner.get(route)
    assert before.status_code == 200
    current['choices'][0]['images'] = []
    assert owner.put(f"/api/v1/questions/{q['id']}", json={'revision': current['revision'], 'question': current}).status_code == 200
    from app.library.models import Question
    session.delete(session.get(Question, UUID(q['id'])))
    session.commit()
    assert owner.get(route).content == before.content
    assert other.get(f"/api/v1/images/{ref['asset_id']}").status_code == 404
    assert other.get(f"/api/v1/images/{pending_asset}").status_code == 404
    assert owner.get(f"/api/v1/attempts/{attempt['id']}/items/{item['id']}/images/{pending_asset}").status_code == 404
    assert other.get(route).status_code == 404
