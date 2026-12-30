from hashlib import sha256
import json
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import Response
from sqlalchemy import func, or_, select, text, update
from sqlalchemy.orm import Session

from app.auth.dependencies import CurrentUser
from app.db import acquire_write_lock, get_session, is_sqlite_session
from app.imports.models import AnswerEntry, ImportJob, MergeOperation, SourceBlock, SourceDocument
from app.imports.readers.pdf import render_pdf_page
from app.imports.schemas import (ImportStatus, MergeOperationSummary, MergePreview, MergePreviewRequest,
                                MergeRequest, MergeResult, RetryImport, SourceBlockPage, UndoPreview,
                                UndoPreviewRequest, UndoRequest, UndoResult)
from app.imports.storage import pdf_page_count, resolve_stored_path, store_upload
from app.library.models import Bank, Question
from app.library.schemas import ErrorResponse
from app.library.service import fail, lock_bank, require, require_owned_bank, require_owned_resource
from app.library.routes import mutate
from app.imports.matching import build_merge_preview
from app.imports.merge import apply_merge, preview_undo, undo_merge

router = APIRouter(prefix='/api/v1', responses={code: {'model': ErrorResponse} for code in (404, 409, 413, 422)})
DB = Annotated[Session, Depends(get_session)]


@router.post('/banks/{id}/merge-preview', response_model=MergePreview)
def merge_preview(id: UUID, body: MergePreviewRequest, session: DB, user: CurrentUser):
    require_owned_bank(session, id, user.id)
    return mutate(session, build_merge_preview, id, body.import_id, body.scope_chapter_id)


@router.post('/banks/{id}/merge', response_model=MergeResult)
def merge(id: UUID, body: MergeRequest, session: DB, user: CurrentUser):
    require_owned_bank(session, id, user.id)
    def operation(db):
        return apply_merge(db, body.preview_id, body.bank_revision, body.resolutions, bank_id=id)
    return mutate(session, operation)


@router.get('/banks/{id}/merge-operations', response_model=list[MergeOperationSummary])
def list_merge_operations(id: UUID, session: DB, user: CurrentUser):
    require_owned_bank(session, id, user.id)
    require(session, Bank, id)
    operations = list(session.scalars(
        select(MergeOperation)
        .where(MergeOperation.bank_id == id, MergeOperation.state == 'applied')
        .order_by(MergeOperation.created_at.desc(), MergeOperation.applied_revision.desc(), MergeOperation.id.desc())
    ))
    operations.sort(key=lambda op: len(op.changes or []) > 0, reverse=True)
    return [
        MergeOperationSummary(
            id=op.id,
            created_at=op.created_at,
            changed_count=len(op.changes or []),
            undone_at=None,
        )
        for op in operations
    ]


@router.post('/merge-operations/{id}/undo-preview', response_model=UndoPreview)
def undo_preview(id: UUID, body: UndoPreviewRequest, session: DB, user: CurrentUser):
    require_owned_resource(session, MergeOperation, id, user.id)
    return mutate(session, preview_undo, id, body.bank_revision)


@router.post('/merge-operations/{id}/undo', response_model=UndoResult)
def undo(id: UUID, body: UndoRequest, session: DB, user: CurrentUser):
    require_owned_resource(session, MergeOperation, id, user.id)
    result = mutate(session, undo_merge, id, body.bank_revision, body.resolutions)
    return UndoResult(revision=result.revision)


def _job_question_ids(job: ImportJob) -> list[UUID]:
    if job.role != 'questions' or not isinstance(job.checkpoint, dict):
        return []
    ids: list[UUID] = []
    for raw in job.checkpoint.get('questions') or ():
        try:
            ids.append(raw if isinstance(raw, UUID) else UUID(str(raw)))
        except (ValueError, TypeError):
            continue
    return ids


def _answered_question_ids(session: Session, question_ids: set[UUID]) -> set[UUID]:
    if not question_ids:
        return set()
    answered: set[UUID] = set()
    ordered = list(question_ids)
    for start in range(0, len(ordered), 500):
        chunk = ordered[start:start + 500]
        answered.update(session.scalars(
            select(Question.id).where(
                Question.id.in_(chunk),
                Question.correct_choice_id.is_not(None),
            )
        ))
    return answered


def status(job: ImportJob, *, session: Session | None = None,
           filename: str | None = None, answer_entry_count: int | None = None,
           inline_answer_count: int | None = None) -> ImportStatus:
    if session is not None:
        from app.imports.image_candidates import image_counts
        if filename is None:
            filename = session.scalar(select(SourceDocument.filename).where(SourceDocument.id == job.document_id))
        if answer_entry_count is None:
            answer_entry_count = session.scalar(
                select(func.count()).select_from(AnswerEntry).where(
                    AnswerEntry.bank_id == job.bank_id,
                    or_(AnswerEntry.document_id == job.document_id, AnswerEntry.import_job_id == job.id),
                )
            ) or 0
        if inline_answer_count is None:
            inline_answer_count = len(_answered_question_ids(session, set(_job_question_ids(job))))
    return ImportStatus(
        image_discovery=session.get(SourceDocument, job.document_id).image_discovery if session else {'state': 'not_processed'},
        image_counts=image_counts(session, job.document_id) if session else {},
        id=job.id,
        bank_id=job.bank_id,
        role=job.role,
        filename=filename,
        state=job.state,
        processed_units=job.processed_units,
        total_units=job.total_units,
        imported_count=job.imported_count,
        answer_entry_count=answer_entry_count or 0,
        inline_answer_count=inline_answer_count or 0,
        issue_count=job.issue_count,
        error_code=job.error_code,
    )


def statuses(session: Session, jobs: list[ImportJob]) -> list[ImportStatus]:
    if not jobs:
        return []
    doc_ids = {job.document_id for job in jobs}
    job_ids = [job.id for job in jobs]
    filenames = dict(session.execute(
        select(SourceDocument.id, SourceDocument.filename).where(SourceDocument.id.in_(doc_ids))
    ).all())
    counts_by_doc = dict(session.execute(
        select(AnswerEntry.document_id, func.count())
        .where(AnswerEntry.document_id.in_(doc_ids))
        .group_by(AnswerEntry.document_id)
    ).all())
    counts_by_job = dict(session.execute(
        select(AnswerEntry.import_job_id, func.count())
        .where(AnswerEntry.import_job_id.in_(job_ids))
        .group_by(AnswerEntry.import_job_id)
    ).all())
    qids_by_job = {job.id: set(_job_question_ids(job)) for job in jobs}
    all_qids = set().union(*qids_by_job.values()) if qids_by_job else set()
    answered_qids = _answered_question_ids(session, all_qids)
    return [
        status(
            job,
            session=session,
            filename=filenames.get(job.document_id),
            answer_entry_count=max(counts_by_doc.get(job.document_id, 0), counts_by_job.get(job.id, 0)),
            inline_answer_count=len(qids_by_job[job.id] & answered_qids),
        )
        for job in jobs
    ]


def fingerprint(payload: dict) -> str:
    return sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def existing_request(session: Session, request_id: str, payload: str, owner_id: UUID) -> ImportJob | None:
    # Serialize both primary IDs and aliases, including concurrent requests without a bank.
    if is_sqlite_session(session):
        acquire_write_lock(session)
        alias_match = text(
            "EXISTS (SELECT 1 FROM json_each(import_jobs.request_aliases) WHERE key = :request_id)"
        ).bindparams(request_id=request_id)
    else:
        key = int.from_bytes(sha256(request_id.encode()).digest()[:8], signed=True)
        session.execute(text('SELECT pg_advisory_xact_lock(:key)'), {'key': key})
        alias_match = text(
            "EXISTS (SELECT 1 FROM json_each(import_jobs.request_aliases::json) WHERE key = :request_id)"
        ).bindparams(request_id=request_id)
    job = session.scalar(select(ImportJob).where(or_(ImportJob.request_id == request_id,
                         alias_match)).execution_options(populate_existing=True))
    if job is not None:
        require_owned_bank(session, job.bank_id, owner_id)
        previous = job.payload_fingerprint if job.request_id == request_id else job.request_aliases[request_id]
        if previous != payload:
            fail(409, 'request_conflict', 'Request ID was already used with a different payload')
    return job


@router.post('/imports', response_model=ImportStatus, status_code=202)
def upload(session: DB, user: CurrentUser, file: Annotated[UploadFile, File()],
           role: Annotated[Literal['questions', 'answer_key'], Form()],
           request_id: Annotated[str, Form(min_length=1, max_length=128)],
           bank_id: Annotated[UUID | None, Form()] = None):
    if role == 'answer_key' and bank_id is None:
        fail(422, 'bank_required', 'Answer keys require a bank')
    if bank_id is not None:
        require_owned_bank(session, bank_id, user.id)
    stored = store_upload(file.file, file.filename or '', role, bank_id or uuid4())
    retained = False
    try:
        payload = fingerprint({'bank_id': str(bank_id) if bank_id else None, 'role': role,
                               'sha256': stored.sha256, 'filename': file.filename, 'kind': stored.kind})
        job = existing_request(session, request_id, payload, user.id)
        if job is None:
            if bank_id is None:
                bank = Bank(id=uuid4(), owner_id=user.id, title=file.filename or 'Imported questions')
                session.add(bank)
                session.flush()
                bank_id = bank.id
            lock_bank(session, bank_id)
            document = session.scalar(select(SourceDocument).where(SourceDocument.bank_id == bank_id,
                                      SourceDocument.sha256 == stored.sha256, SourceDocument.role == role))
            if document is not None:
                job = session.scalar(select(ImportJob).where(ImportJob.document_id == document.id)
                                     .order_by(ImportJob.created_at.desc(), ImportJob.id.desc()))
                if job is not None:
                    job.request_aliases = {**job.request_aliases, request_id: payload}
            else:
                document = SourceDocument(id=stored.id, bank_id=bank_id, filename=file.filename or '', role=role,
                                          kind=stored.kind, sha256=stored.sha256, size_bytes=stored.size,
                                          storage_relpath=stored.relpath,
                                          page_count=pdf_page_count(stored.path) if stored.kind == 'pdf' else None)
                session.add(document)
                session.flush()
                retained = True
            if job is None:
                job = ImportJob(bank_id=bank_id, document_id=document.id, role=role,
                                request_id=request_id, payload_fingerprint=payload)
                session.add(job)
                session.flush()
        result = status(job, session=session)
        session.commit()
        return result
    except BaseException:
        session.rollback()
        retained = False
        raise
    finally:
        if not retained:
            stored.path.unlink(missing_ok=True)


@router.get('/imports/{id}', response_model=ImportStatus)
def get_import(id: UUID, session: DB, user: CurrentUser):
    require_owned_resource(session, ImportJob, id, user.id)
    return status(require(session, ImportJob, id), session=session)


@router.get('/banks/{id}/imports', response_model=list[ImportStatus])
def list_bank_imports(id: UUID, session: DB, user: CurrentUser, role: Literal['questions', 'answer_key'] | None = None):
    require_owned_bank(session, id, user.id)
    require(session, Bank, id)
    query = select(ImportJob).where(ImportJob.bank_id == id)
    if role is not None:
        query = query.where(ImportJob.role == role)
    jobs = list(session.scalars(query.order_by(ImportJob.created_at.desc(), ImportJob.id.desc())))
    return statuses(session, jobs)


@router.post('/imports/{id}/retry', response_model=ImportStatus, status_code=202)
def retry(id: UUID, body: RetryImport, session: DB, user: CurrentUser):
    require_owned_resource(session, ImportJob, id, user.id)
    try:
        payload = fingerprint({'retry_job_id': str(id)})
        existing = existing_request(session, body.request_id, payload, user.id)
        if existing is not None:
            result = status(existing, session=session)
        else:
            previous = require(session, ImportJob, id)
            # Serialize retry creation with other retries and uploads in this bank.
            lock_bank(session, previous.bank_id)
            session.refresh(previous)
            if previous.state not in ('partial', 'failed', 'interrupted'):
                fail(409, 'retry_not_allowed', 'Only incomplete imports can be retried')
            latest = session.scalar(select(ImportJob).where(ImportJob.document_id == previous.document_id)
                                    .order_by(ImportJob.created_at.desc(), ImportJob.id.desc()))
            if latest.id != previous.id:
                fail(409, 'retry_exists', 'Retry the latest import attempt')
            job = ImportJob(bank_id=previous.bank_id, document_id=previous.document_id, role=previous.role,
                            request_id=body.request_id, payload_fingerprint=payload,
                            processed_units=previous.processed_units, total_units=previous.total_units,
                            imported_count=previous.imported_count, issue_count=previous.issue_count,
                            checkpoint=previous.checkpoint)
            session.add(job)
            session.flush()
            session.execute(
                update(AnswerEntry)
                .where(
                    AnswerEntry.bank_id == previous.bank_id,
                    or_(AnswerEntry.import_job_id == previous.id, AnswerEntry.document_id == previous.document_id),
                )
                .values(import_job_id=job.id)
            )
            result = status(job, session=session)
        session.commit()
        return result
    except BaseException:
        session.rollback()
        raise


def block_page(session: Session, query, offset: int, limit: int) -> SourceBlockPage:
    total = session.scalar(select(func.count()).select_from(query.subquery()))
    rows = session.scalars(query.order_by(SourceBlock.document_id, SourceBlock.order, SourceBlock.block_id)
                           .offset(offset).limit(limit))
    return SourceBlockPage(total=total, items=[{'id': b.block_id, 'order': b.order, 'kind': b.kind,
                           'runs': b.runs, 'source': b.source, 'cells': b.cells} for b in rows])


@router.get('/banks/{id}/unclassified', response_model=SourceBlockPage)
def unclassified(id: UUID, session: DB, user: CurrentUser, offset: Annotated[int, Query(ge=0)] = 0,
                 limit: Annotated[int, Query(ge=1, le=100)] = 50):
    require_owned_bank(session, id, user.id)
    require(session, Bank, id)
    return block_page(session, select(SourceBlock).where(SourceBlock.bank_id == id, SourceBlock.unclassified), offset, limit)


@router.get('/sources/{id}/blocks', response_model=SourceBlockPage)
def blocks(id: UUID, session: DB, user: CurrentUser, offset: Annotated[int, Query(ge=0)] = 0,
           limit: Annotated[int, Query(ge=1, le=100)] = 50):
    require_owned_resource(session, SourceDocument, id, user.id)
    require(session, SourceDocument, id)
    return block_page(session, select(SourceBlock).where(SourceBlock.document_id == id), offset, limit)


@router.get('/sources/{id}/pages/{page}.png', response_class=Response,
            responses={200: {'content': {'image/png': {'schema': {'type': 'string', 'format': 'binary'}}}}})
def page_image(id: UUID, page: int, session: DB, user: CurrentUser):
    require_owned_resource(session, SourceDocument, id, user.id)
    source = require(session, SourceDocument, id)
    if source.kind != 'pdf' or page < 1 or source.page_count is None or page > source.page_count:
        fail(404, 'not_found', 'PDF page not found')
    try:
        content = render_pdf_page(resolve_stored_path(source.storage_relpath), page, max_edge=1600)
    except (ValueError, OSError, RuntimeError):
        fail(404, 'not_found', 'PDF page not available')
    return Response(content, media_type='image/png')
