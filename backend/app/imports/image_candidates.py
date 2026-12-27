"""Persist source candidates and attach only confident automatic discovery targets."""
from hashlib import sha256
import json
from uuid import UUID

from sqlalchemy import select, func

from app.imports.models import ImportJob, SourceDocument, ImportImageCandidate, ImportImageOperation
from app.imports.schemas import ImageCandidatePage, ImageCandidateView, ImageResolutionResult
from app.library.models import Question, Choice, ImageAsset
from app.library.service import require_owned_resource, lock_bank, check_revision, fail


AUTO_ATTACH_REASONS = frozenset({
    'inline_stem', 'choice_anchor', 'table_cell',
    'shared_context', 'page_continuation',
    'math_expression_stem', 'math_expression_choice', 'math_expression_explanation',
})


def _default_alt(occurrence, question, choice=None):
    hint = (occurrence.alt_hint or '').strip()[:500]
    if hint:
        return hint
    if choice is not None:
        label = chr(ord('A') + choice.order) if 0 <= choice.order < 26 else str(choice.order + 1)
        return f'Hình lựa chọn {label}'
    return f'Hình minh họa câu {question.source_number}' if question.source_number else 'Hình minh họa'


def _auto_attach_confident(session, bank, document, occurrence, asset, suggestion, *, finalize):
    if (not finalize or document.kind not in ('docx', 'pdf') or document.role != 'questions'
            or asset is None or asset.bank_id != bank.id or occurrence.error_code
            or not suggestion or suggestion.get('reason') not in AUTO_ATTACH_REASONS or not suggestion.get('targets')):
        return 'blocked' if occurrence.error_code else 'pending', []
    reason = suggestion.get('reason')
    if reason == 'math_expression_explanation':
        if len(suggestion['targets']) != 1:
            return 'pending', []
        target = suggestion['targets'][0]
        if target.get('choice_id') is not None:
            return 'pending', []
        q = session.get(Question, UUID(str(target['question_id'])), populate_existing=True)
        if not q or q.bank_id != bank.id:
            return 'pending', []
        exp_text = ''.join(r.get('text', '') for r in (q.explanation or []) if isinstance(r, dict)).strip()
        if not exp_text:
            return 'pending', []
        # Explanation math attaches strictly via inline [[img:<asset_id>]] in q.explanation;
        # never append to q.stem_images or choice.images.
        q.revision += 1
        bank.revision += 1
        return 'applied', [{'question_id': str(q.id), 'choice_id': None, 'field': 'explanation'}]
    destinations, questions, applied_targets = [], {}, []
    for target in suggestion['targets']:
        q = session.get(Question, UUID(str(target['question_id'])), populate_existing=True)
        if not q or q.bank_id != bank.id:
            return 'pending', []
        cid = target.get('choice_id')
        choice = session.get(Choice, UUID(str(cid)), populate_existing=True) if cid else None
        if cid and (not choice or choice.question_id != q.id):
            return 'pending', []
        destinations.append((q, choice))
        questions[q.id] = q
        applied_targets.append({'question_id': str(q.id), 'choice_id': str(choice.id) if choice else None})
    changed_choices = set()
    for q, choice in destinations:
        row, field = (choice, 'images') if choice else (q, 'stem_images')
        refs = list(getattr(row, field) or [])
        refs.append({'asset_id': str(asset.id), 'alt': _default_alt(occurrence, q, choice)})
        setattr(row, field, refs)
        if choice is not None:
            changed_choices.add(choice)
    for q in questions.values():
        q.revision += 1
    for choice in changed_choices:
        choice.revision += 1
    bank.revision += 1
    return 'applied', applied_targets


def _clean_and_resolve_math_issues(session, job, document, newly_applied_math, pdf_path=None):
    """Clean extracted garbage text for auto-attached math expressions and prune resolved warnings."""
    from app.imports.images.pdf import clean_math_runs_from_pdf, load_pdf_chars_by_page, math_region_key
    from app.imports.schemas import TextRun

    applied_math_rows = session.scalars(
        select(ImportImageCandidate).where(
            ImportImageCandidate.document_id == document.id,
            ImportImageCandidate.state == 'applied',
        )
    ).all()
    resolved_keys = set()
    for row in applied_math_rows:
        loc = row.locator or {}
        if loc.get('part') == 'math_expression':
            key = math_region_key(loc.get('page'), loc.get('bbox'))
            if key is not None:
                resolved_keys.add(key)
    if not resolved_keys:
        return set()

    if newly_applied_math:
        regions_by_target: dict[tuple[UUID, UUID | None, str], list[tuple[int, tuple[float, float, float, float], str]]] = {}
        affected_q_ids: set[UUID] = set()
        pages_needed: set[int] = set()
        for q_id, c_id, target_field, page_num, bbox, asset_id in newly_applied_math:
            regions_by_target.setdefault((q_id, c_id, target_field), []).append((page_num, bbox, asset_id))
            affected_q_ids.add(q_id)
            pages_needed.add(page_num)

        page_data = {}
        if pdf_path is not None and pages_needed:
            try:
                page_data = load_pdf_chars_by_page(pdf_path, pages_needed)
            except Exception:
                page_data = {}

        for (q_id, c_id, target_field), math_regions in regions_by_target.items():
            q = session.get(Question, q_id, populate_existing=True)
            if not q or q.bank_id != job.bank_id:
                continue
            if target_field == 'explanation':
                runs = [TextRun.model_validate(r) for r in (q.explanation or [])]
                cleaned = (
                    clean_math_runs_from_pdf(runs, page_data, q.source_refs, math_regions)
                    if page_data
                    else list(runs)
                )
                joined = ''.join(r.text for r in cleaned)
                for _, _, asset_id in math_regions:
                    token = f'[[img:{asset_id}]]'
                    if token not in joined:
                        if cleaned and not cleaned[-1].text.endswith((' ', '\t', '\n')):
                            cleaned.append(TextRun(text='\n'))
                        cleaned.append(TextRun(text=token))
                        joined += token
                serialized = [r.model_dump(mode='json') for r in cleaned]
                if serialized != list(q.explanation or []):
                    q.explanation = serialized
                    q.revision += 1
            elif page_data and c_id is not None:
                choice = session.get(Choice, c_id, populate_existing=True)
                if not choice or choice.question_id != q.id:
                    continue
                runs = [TextRun.model_validate(r) for r in (choice.content or [])]
                label = chr(ord('A') + choice.order) if 0 <= choice.order < 26 else None
                cleaned = clean_math_runs_from_pdf(
                    runs, page_data, choice.source_refs, math_regions, choice_label=label,
                )
                serialized = [r.model_dump(mode='json') for r in cleaned]
                if serialized != list(choice.content or []):
                    choice.content = serialized
                    choice.revision += 1
                    q.revision += 1
            elif page_data:
                runs = [TextRun.model_validate(r) for r in (q.stem or [])]
                cleaned = clean_math_runs_from_pdf(
                    runs, page_data, q.source_refs, math_regions,
                )
                serialized = [r.model_dump(mode='json') for r in cleaned]
                if serialized != list(q.stem or []):
                    q.stem = serialized
                    q.revision += 1

        removed_issues = 0
        for q_id in affected_q_ids:
            q = session.get(Question, q_id, populate_existing=True)
            if not q or q.bank_id != job.bank_id:
                continue
            new_issues = []
            changed = False
            for issue in (q.issues or []):
                if issue.get('code') != 'pdf_complex_math_suspected':
                    new_issues.append(issue)
                    continue
                refs = list(issue.get('source_refs') or [])
                if not refs:
                    new_issues.append(issue)
                    continue
                remaining_refs = [
                    r for r in refs
                    if math_region_key(r.get('page'), r.get('bbox')) not in resolved_keys
                ]
                if len(remaining_refs) != len(refs):
                    changed = True
                if remaining_refs:
                    new_issues.append({**issue, 'source_refs': remaining_refs})
                else:
                    removed_issues += 1
            if changed:
                q.issues = new_issues
                q.revision += 1
        if removed_issues:
            job.issue_count = max(0, job.issue_count - removed_issues)

    return resolved_keys


def _strip_matched_captions_from_stems(session, job, caption_removals, newly_applied_stem_keys):
    from app.imports.images.association import strip_matched_captions_from_runs
    from app.imports.schemas import TextRun

    if not caption_removals or not newly_applied_stem_keys:
        return
    for q_id, pairs in caption_removals.items():
        labels = [label for source_key, label in pairs if (q_id, source_key) in newly_applied_stem_keys]
        if not labels:
            continue
        q = session.get(Question, q_id, populate_existing=True)
        if not q or q.bank_id != job.bank_id:
            continue
        runs = [TextRun.model_validate(r) for r in (q.stem or [])]
        cleaned = strip_matched_captions_from_runs(runs, labels)
        serialized = [r.model_dump(mode='json') for r in cleaned]
        if serialized != list(q.stem or []):
            q.stem = serialized
            q.revision += 1


def persist_candidates(session, job, document, extraction, suggestions, *, finalize=True, pdf_path=None, caption_removals=None):
    from uuid import uuid5
    from io import BytesIO
    from dataclasses import asdict
    from app.library.image_assets import store_image
    from app.imports.storage import resolve_stored_path
    from app.imports.images.pdf import math_region_key
    suggestions = {s.source_key: asdict(s) for s in suggestions}
    newly_applied_math: list[tuple[UUID, UUID | None, str, int, tuple[float, float, float, float], str]] = []
    newly_applied_stem_keys: set[tuple[UUID, str]] = set()
    for source_order, occurrence in enumerate(extraction.occurrences):
        identifier = uuid5(document.id, f'{extraction.extractor_version}:{occurrence.locator.source_key}')
        bank = lock_bank(session, job.bank_id)
        if session.get(ImportImageCandidate, identifier):
            session.commit()
            continue
        asset = None
        if occurrence.png:
            digest = sha256(occurrence.png).hexdigest()
            asset = session.scalar(select(ImageAsset).where(ImageAsset.bank_id == job.bank_id, ImageAsset.sha256 == digest))
            if asset is None:
                asset_id = uuid5(document.id, f'asset:{digest}')
                relpath = f'images/{job.bank_id}/{asset_id}.png'
                # A durable intent tracks even a file left by process death before candidate commit.
                staged = list(document.image_discovery.get('staged_paths', []))
                if relpath not in staged:
                    staged.append(relpath)
                document.image_discovery = {**document.image_discovery, 'staged_paths': staged}
                session.commit()
                bank = lock_bank(session, job.bank_id)
                if session.get(ImportImageCandidate, identifier):
                    session.commit()
                    continue
                committed_asset = session.scalar(select(ImageAsset).where(ImageAsset.bank_id == job.bank_id, ImageAsset.sha256 == digest))
                path = resolve_stored_path(relpath)
                # This exact path was journaled before writing and is protected by the bank lock.
                path.with_suffix('.tmp').unlink(missing_ok=True)
                if committed_asset:
                    asset = committed_asset
                elif path.exists():
                    if sha256(path.read_bytes()).hexdigest() != digest:
                        raise ValueError('Staged image does not match its immutable content')
                else:
                    store_image(BytesIO(occurrence.png), job.bank_id, identifier=asset_id)
                if not committed_asset:
                    asset = ImageAsset(id=asset_id, bank_id=job.bank_id, storage_relpath=relpath,
                                   media_type='image/png', width=occurrence.width, height=occurrence.height,
                                   size_bytes=len(occurrence.png), sha256=digest)
                    session.add(asset)
                    session.flush()
        suggestion = suggestions.get(occurrence.locator.source_key)
        if suggestion:
            suggestion = json.loads(json.dumps(suggestion, default=str))
        state, applied_targets = _auto_attach_confident(session, bank, document, occurrence, asset, suggestion, finalize=finalize)
        if state == 'applied' and occurrence.locator.part != 'math_expression':
            for t in applied_targets:
                if t.get('choice_id') is None and t.get('field') != 'explanation':
                    newly_applied_stem_keys.add((UUID(str(t['question_id'])), occurrence.locator.source_key))
        if (state == 'applied' and occurrence.locator.part == 'math_expression'
                and occurrence.locator.page is not None and occurrence.locator.bbox is not None
                and asset is not None and len(applied_targets) == 1):
            t = applied_targets[0]
            target_field = t.get('field') or ('choice' if t['choice_id'] else 'stem')
            newly_applied_math.append((
                UUID(t['question_id']),
                UUID(t['choice_id']) if t['choice_id'] else None,
                target_field,
                int(occurrence.locator.page),
                tuple(float(v) for v in occurrence.locator.bbox),
                str(asset.id),
            ))
        session.add(ImportImageCandidate(id=identifier, bank_id=job.bank_id, document_id=document.id,
                    source_key=occurrence.locator.source_key, extractor_version=extraction.extractor_version,
                    source_order=source_order if finalize else session.scalar(select(func.coalesce(func.max(ImportImageCandidate.source_order), -1))
                        .where(ImportImageCandidate.document_id == document.id)) + 1,
                    asset_id=asset.id if asset else None, locator={**occurrence.locator.to_dict(), 'alt_hint': occurrence.alt_hint},
                    suggestions=[suggestion] if suggestion else [], state=state, applied_targets=applied_targets,
                    error_code=occurrence.error_code))
        session.commit()
    if not finalize:
        return
    lock_bank(session, job.bank_id)
    if document.role == 'questions' and caption_removals and newly_applied_stem_keys:
        _strip_matched_captions_from_stems(session, job, caption_removals, newly_applied_stem_keys)
    resolved_math_keys = set()
    if document.kind == 'pdf' and document.role == 'questions':
        resolved_math_keys = _clean_and_resolve_math_issues(
            session, job, document, newly_applied_math, pdf_path=pdf_path,
        )
    filtered_issues = [
        issue for issue in extraction.issues
        if not (
            issue.get('code') == 'pdf_complex_math_suspected'
            and math_region_key(
                (issue.get('locator') or {}).get('page'),
                (issue.get('locator') or {}).get('bbox'),
            ) in resolved_math_keys
        )
    ]
    unresolved = [p for p in document.image_discovery.get('staged_paths', []) if not session.scalar(
        select(ImageAsset.id).where(ImageAsset.bank_id == job.bank_id, ImageAsset.storage_relpath == p))]
    document.image_discovery = {'version': extraction.extractor_version, 'staged_paths': unresolved,
        'state': 'complete' if extraction.complete else 'partial', 'complete': extraction.complete,
        'issues': filtered_issues[:100], 'additional_issues': max(0, len(filtered_issues) - 100), 'pages': extraction.pages}
    job.checkpoint = {**job.checkpoint, 'images': {'version': extraction.extractor_version, 'complete': extraction.complete}}
    session.commit()


def image_counts(session, document_id):
    return dict(session.execute(select(ImportImageCandidate.state, func.count())
                .where(ImportImageCandidate.document_id == document_id).group_by(ImportImageCandidate.state)).all())


def list_candidates(session, import_id, owner_id, state=None, offset=0, limit=50):
    job = require_owned_resource(session, ImportJob, import_id, owner_id)
    document = session.get(SourceDocument, job.document_id)
    bank = lock_bank(session, job.bank_id)
    query = select(ImportImageCandidate).where(ImportImageCandidate.document_id == job.document_id)
    if state:
        query = query.where(ImportImageCandidate.state == state)
    total = session.scalar(select(func.count()).select_from(query.subquery()))
    rows = session.scalars(query.order_by(ImportImageCandidate.source_order, ImportImageCandidate.id).offset(offset).limit(limit))
    return ImageCandidatePage(items=[ImageCandidateView.model_validate(r, from_attributes=True) for r in rows],
                              total=total, counts=image_counts(session, document.id), discovery=document.image_discovery,
                              bank_revision=bank.revision, document_id=document.id, source_kind=document.kind)


def operation_replay(session, bank_id, request_id, payload):
    fingerprint = sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    existing = session.scalar(select(ImportImageOperation).where(ImportImageOperation.bank_id == bank_id,
                                                                 ImportImageOperation.request_id == request_id))
    if existing and existing.payload_fingerprint != fingerprint:
        fail(409, 'request_conflict', 'Request ID already used with another payload')
    return fingerprint, existing.result if existing else None


def apply_image_resolutions(session, import_id, owner_id, request):
    job = require_owned_resource(session, ImportJob, import_id, owner_id)
    bank = lock_bank(session, job.bank_id)
    fingerprint, replay = operation_replay(session, bank.id, request.request_id,
                                          {'import_id': str(import_id), 'resolutions': request.model_dump(mode='json')})
    if replay is not None:
        return ImageResolutionResult(**replay)
    check_revision(bank.revision, request.bank_revision)
    prepared, questions = [], {}
    for action in request.actions:
        candidate = session.get(ImportImageCandidate, action.candidate_id, populate_existing=True)
        if not candidate or candidate.document_id != job.document_id or candidate.bank_id != bank.id:
            fail(422, 'invalid_candidate', 'Candidate must belong to this source')
        check_revision(candidate.revision, action.revision)
        if candidate.state not in ('pending', 'blocked'):
            fail(409, 'candidate_resolved', 'Image has already been reviewed')
        destinations = []
        if action.action == 'apply':
            asset = session.get(ImageAsset, candidate.asset_id) if candidate.asset_id else None
            if candidate.state == 'blocked' or asset is None or asset.bank_id != bank.id:
                fail(422, 'blocked_image', 'This image cannot be applied')
            for target in action.targets:
                q = session.get(Question, target.question_id, populate_existing=True)
                if not q or q.bank_id != bank.id:
                    fail(422, 'invalid_target', 'Question must belong to this bank')
                check_revision(q.revision, target.question_revision)
                choice = session.get(Choice, target.choice_id) if target.choice_id else None
                if target.choice_id and (not choice or choice.question_id != q.id):
                    fail(422, 'invalid_target', 'Choice must belong to the selected question')
                row, field = (choice, 'images') if choice else (q, 'stem_images')
                if target.position is not None and target.position > len(getattr(row, field) or []):
                    fail(422, 'invalid_position', 'Image position is outside current images')
                destinations.append((row, field, target.position))
                questions[q.id] = q
        prepared.append((candidate, action, destinations))
    # Validate the entire batch before touching any refs or revisions.
    changed_choices = set()
    for candidate, action, destinations in prepared:
        for row, field, position in destinations:
            refs = list(getattr(row, field) or [])
            refs.insert(len(refs) if position is None else position, {'asset_id': str(candidate.asset_id), 'alt': action.alt or 'Hình minh họa'})
            setattr(row, field, refs)
            if field == 'images':
                changed_choices.add(row)
        candidate.state = 'applied' if action.action == 'apply' else 'ignored'
        candidate.applied_targets = [t.model_dump(mode='json') for t in action.targets] if action.action == 'apply' else []
        candidate.revision += 1
    for q in questions.values():
        q.revision += 1
    for choice in changed_choices:
        choice.revision += 1
    bank.revision += 1
    result = ImageResolutionResult(bank_revision=bank.revision, question_revisions={str(q.id): q.revision for q in questions.values()})
    session.add(ImportImageOperation(bank_id=bank.id, request_id=request.request_id, payload_fingerprint=fingerprint,
                                    result=result.model_dump(mode='json')))
    session.flush()
    return result


def create_pdf_crop(session, import_id, owner_id, request):
    from dataclasses import replace
    from uuid import uuid5
    from app.imports.images.pdf import crop_pdf_image
    from app.imports.images.types import ImageExtractionResult
    from app.imports.worker import image_limits
    from app.imports.storage import resolve_stored_path
    from app.config import get_settings
    job = require_owned_resource(session, ImportJob, import_id, owner_id)
    document = session.get(SourceDocument, job.document_id)
    if document.kind != 'pdf':
        fail(422, 'invalid_source', 'Only PDF sources support region selection')
    lock_bank(session, job.bank_id)
    payload = {'import_id': str(import_id), 'crop': request.model_dump(mode='json')}
    fingerprint, replay = operation_replay(session, job.bank_id, request.request_id, payload)
    key = f'crop:{request.request_id}:{fingerprint}'
    identifier = uuid5(document.id, f'1:{key}')
    if replay is not None:
        ready = session.get(ImportImageCandidate, UUID(replay['candidate_id']))
        if ready:
            return ImageCandidateView.model_validate(ready, from_attributes=True)
    existing = session.get(ImportImageCandidate, identifier)
    if not existing:
        settings = get_settings()
        if session.scalar(select(func.count()).select_from(ImportImageCandidate).where(ImportImageCandidate.document_id == document.id)) >= settings.max_import_image_occurrences:
            fail(422, 'image_occurrence_limit', 'Source has reached the image occurrence limit')
        try:
            occurrence = crop_pdf_image(resolve_stored_path(document.storage_relpath), request.page, request.bbox,
                                        image_limits(get_settings()))
        except ValueError as exc:
            fail(422, 'invalid_crop', str(exc))
        source_assets = select(ImportImageCandidate.asset_id).where(ImportImageCandidate.document_id == document.id)
        used = session.scalar(select(func.coalesce(func.sum(ImageAsset.size_bytes), 0)).where(ImageAsset.id.in_(source_assets)))
        digest = sha256(occurrence.png).hexdigest()
        reused = session.scalar(select(ImageAsset.id).where(ImageAsset.id.in_(source_assets), ImageAsset.sha256 == digest).limit(1))
        if not reused and used + len(occurrence.png) > settings.max_import_image_bytes:
            fail(422, 'image_total_bytes_limit', 'Source has reached the image byte limit')
        occurrence = replace(occurrence, locator=replace(occurrence.locator, source_key=key, part='manual'))
        if replay is None:
            session.add(ImportImageOperation(bank_id=job.bank_id, request_id=request.request_id,
                                            payload_fingerprint=fingerprint, result={'candidate_id': str(identifier)}))
            session.commit()
        # Same durable asset path protocol as extraction; never promote a crop to live refs.
        persist_candidates(session, job, document, ImageExtractionResult(occurrences=[occurrence]), [], finalize=False)
    session.flush()
    return ImageCandidateView.model_validate(session.get(ImportImageCandidate, identifier), from_attributes=True)
