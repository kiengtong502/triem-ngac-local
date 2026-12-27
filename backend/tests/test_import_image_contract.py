from uuid import uuid4

import pytest
from pydantic import ValidationError


def test_apply_requires_targets_and_trimmed_alt():
    from app.imports.schemas import ImageResolution
    base = dict(candidate_id=uuid4(), revision=1, action='apply', targets=[])
    with pytest.raises(ValidationError):
        ImageResolution(**base, alt='diagram')
    base['targets'] = [dict(question_id=uuid4(), question_revision=1)]
    with pytest.raises(ValidationError):
        ImageResolution(**base, alt='x' * 501)
    assert ImageResolution(**base, alt='').alt == ''
    assert ImageResolution(**base, alt='  ').alt == ''
    assert ImageResolution(**base, alt='  sơ đồ  ').alt == 'sơ đồ'


def test_ignore_allows_no_target_but_never_duplicate_actions():
    from app.imports.schemas import ImageResolutionRequest
    action = dict(candidate_id=uuid4(), revision=1, action='ignore')
    assert ImageResolutionRequest(request_id='r', bank_revision=1, actions=[action])
    with pytest.raises(ValidationError):
        ImageResolutionRequest(request_id='r', bank_revision=1, actions=[action, action])


def test_candidate_view_retains_numeric_source_order():
    from app.imports.schemas import ImageCandidateView
    data = dict(id=uuid4(), document_id=uuid4(), source_key='body/10', source_order=10, asset_id=None,
                locator={}, suggestions=[], state='blocked', revision=1, error_code='invalid_image', applied_targets=[])
    assert ImageCandidateView(**data).model_dump()['source_order'] == 10
