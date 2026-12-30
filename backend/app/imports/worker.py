"""Database queue coordinator; parsing runs in a disposable subprocess."""
import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
from uuid import UUID

from sqlalchemy import or_, select, text, update
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_engine
from app.imports.answers import resolve_inline_answers
from app.imports.matching import chapter_matches, choice_for_label, source_number, text_runs
from app.imports.merge import sync_missing_answer
from app.imports.models import AnswerEntry, ImportJob, SourceBlock, SourceDocument
from app.imports.parser import parse_document
from app.imports.readers.docx import read_docx
from app.imports.readers.pdf import read_pdf
from app.imports.readers.plaintext import read_plaintext
from app.imports.routes import status
from app.imports.schemas import ImportStatus
from app.imports.storage import pdf_page_count, resolve_stored_path
from app.library.models import Chapter, Question
from app.library.service import import_question_group, lock_bank, require

COORDINATOR_LOCK = 764923761
_MEMORY_LOCKS: set[int] = set()
_MEMORY_LOCKS_GUARD = threading.Lock()


def _insert_ignore(session: Session, model, values: dict, index_elements: list[str]):
    if session.get_bind().dialect.name == 'sqlite':
        from sqlalchemy.dialects.sqlite import insert as dialect_insert
    else:
        from sqlalchemy.dialects.postgresql import insert as dialect_insert
    return dialect_insert(model).values(**values).on_conflict_do_nothing(index_elements=index_elements)


@contextmanager
def advisory_lock(engine, key: int):
    """Cross-process non-blocking advisory lock (OS file lock on SQLite, pg_try_advisory_lock on PostgreSQL)."""
    if engine.dialect.name == 'sqlite':
        db_path = engine.url.database
        if not db_path or db_path == ':memory:':
            with _MEMORY_LOCKS_GUARD:
                if key in _MEMORY_LOCKS:
                    yield False
                    return
                _MEMORY_LOCKS.add(key)
            try:
                yield True
            finally:
                with _MEMORY_LOCKS_GUARD:
                    _MEMORY_LOCKS.discard(key)
            return
        db_file = Path(db_path)
        db_file.parent.mkdir(parents=True, exist_ok=True)
        lock_path = db_file.parent / f'.{db_file.stem}.{key}.lock'
        handle = open(lock_path, 'a+b')
        try:
            handle.seek(0)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            handle.close()
            yield False
            return
        try:
            yield True
        finally:
            try:
                if os.name == 'nt':
                    import msvcrt
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            handle.close()
            try:
                lock_path.unlink(missing_ok=True)
            except OSError:
                pass
        return

    with engine.connect() as connection:
        locked = bool(connection.scalar(text('SELECT pg_try_advisory_lock(:key)'), {'key': key}))
        connection.commit()
        if not locked:
            yield False
            return
        try:
            yield True
        finally:
            connection.execute(text('SELECT pg_advisory_unlock(:key)'), {'key': key})
            connection.commit()


def image_limits(settings):
    from app.imports.images.types import ImageLimits
    return ImageLimits(max_bytes=settings.max_image_upload_bytes, max_pixels=settings.max_image_pixels,
                       max_occurrences=settings.max_import_image_occurrences,
                       max_total_bytes=settings.max_import_image_bytes, pdf_dpi=settings.import_image_pdf_dpi)


def extract_images(document, path, extracted):
    from app.imports.images.types import ImageExtractionResult
    try:
        if document.kind == 'docx':
            from app.imports.images.docx import extract_docx_images
            return extract_docx_images(path, extracted, image_limits(get_settings()))
        if document.kind == 'pdf':
            from app.imports.images.pdf import extract_pdf_images
            return extract_pdf_images(path, extracted, image_limits(get_settings()))
    except Exception as exc:
        return ImageExtractionResult(complete=False, issues=[{'code': 'image_discovery_error', 'type': type(exc).__name__}])
    return ImageExtractionResult()


def auto_apply_document_answers(session: Session, job: ImportJob, document: SourceDocument, parsed) -> None:
    if document.role != 'questions' or job.checkpoint.get('auto_merged_answers') or not parsed.answer_entries:
        return
    question_ids = [q.id for q in parsed.questions]
    if not question_ids:
        job.checkpoint = {**job.checkpoint, 'auto_merged_answers': True}
        session.commit()
        return
    bank = lock_bank(session, job.bank_id)
    chapters = {c.id: c for c in session.scalars(select(Chapter).where(Chapter.bank_id == job.bank_id))}
    questions = session.scalars(select(Question).where(
        Question.bank_id == job.bank_id, Question.id.in_(question_ids)).order_by(Question.id)).all()
    by_number: dict[str, list[Question]] = {}
    for question in questions:
        number = source_number(question.source_number)
        if number:
            by_number.setdefault(number, []).append(question)
    entries = session.scalars(select(AnswerEntry).where(
        AnswerEntry.bank_id == job.bank_id,
        or_(AnswerEntry.document_id == job.document_id, AnswerEntry.import_job_id == job.id),
    ).order_by(AnswerEntry.id)).all()
    proposals: dict[tuple[UUID, str], object] = {}
    conflicted_keys: set[tuple[UUID, str]] = set()
    references: dict[UUID, list] = {}
    by_id = {q.id: q for q in questions}
    for entry in entries:
        candidates = [q for q in by_number.get(source_number(entry.source_number), [])
                      if not entry.chapter_hint
                      or (q.chapter_id in chapters and chapter_matches(entry.chapter_hint, chapters[q.chapter_id].title))]
        if len(candidates) != 1:
            continue
        q = candidates[0]
        proposed_choice = choice_for_label(session, q.id, entry.choice_label)
        if entry.choice_label is not None and proposed_choice is None:
            continue
        if proposed_choice is not None and q.correct_choice_id is not None and q.correct_choice_id != proposed_choice:
            continue
        explanation = text_runs(entry.explanation) if entry.explanation else None
        if explanation and q.explanation and text_runs(q.explanation) != explanation:
            continue
        matched_any = False
        if proposed_choice is not None and q.correct_choice_id is None:
            key = (q.id, 'correct_choice_id')
            if key in proposals and proposals[key] != proposed_choice:
                conflicted_keys.add(key)
            else:
                proposals[key] = proposed_choice
                matched_any = True
        if explanation and not q.explanation:
            key = (q.id, 'explanation')
            if key in proposals and proposals[key] != explanation:
                conflicted_keys.add(key)
            else:
                proposals[key] = explanation
                matched_any = True
        if matched_any and entry.source_refs:
            references.setdefault(q.id, []).extend(entry.source_refs)
    changed_ids: set[UUID] = set()
    removed_missing = 0
    for (qid, field), value in proposals.items():
        if (qid, field) in conflicted_keys:
            continue
        q = by_id[qid]
        if field == 'correct_choice_id':
            had_missing = any(issue.get('code') == 'missing_answer' for issue in q.issues)
            q.correct_choice_id = value
            sync_missing_answer(q)
            if had_missing and not any(issue.get('code') == 'missing_answer' for issue in q.issues):
                removed_missing += 1
        else:
            q.explanation = value
        changed_ids.add(qid)
    for qid in changed_ids:
        q = by_id[qid]
        refs = [*q.source_refs]
        for ref in references.get(qid, []):
            if ref not in refs:
                refs.append(ref)
        q.source_refs = refs
        q.revision += 1
    if changed_ids:
        bank.revision += 1
        job.issue_count = max(0, job.issue_count - removed_missing)
    job.checkpoint = {**job.checkpoint, 'auto_merged_answers': True}
    session.commit()


def discover_images(session, job, document, path, extracted, parsed, extraction=None):
    from app.imports.images.association import apply_image_captions, suggest_image_targets
    from app.imports.image_candidates import persist_candidates
    from app.imports.images.types import ImageExtractionResult
    if document.image_discovery.get('state') in ('complete', 'not_applicable'):
        return
    if document.kind not in ('docx', 'pdf'):
        document.image_discovery = {'state': 'not_applicable', 'complete': True}
        session.commit()
        return
    result = extraction if extraction is not None else extract_images(document, path, extracted)
    if document.kind == 'pdf':
        from app.imports.images.pdf import append_pdf_math_issues
        append_pdf_math_issues(extracted, result)
    pdf_path = path if document.kind == 'pdf' else None
    suggestions = suggest_image_targets(extracted, parsed, result, pdf_path=pdf_path)
    caption_removals = {}
    if document.role == 'answer_key':
        from dataclasses import replace
        suggestions = [replace(s, targets=[], reason='answer_key_review') for s in suggestions]
    elif document.role == 'questions':
        result, caption_removals = apply_image_captions(
            extracted, parsed, result, suggestions, pdf_path=pdf_path,
        )
    persist_candidates(
        session, job, document, result, suggestions,
        pdf_path=pdf_path, caption_removals=caption_removals,
    )


def prepare_pdf_parse(document, path, extracted, checkpoint):
    from app.imports.images.pdf import exclude_figure_text
    if document.image_discovery.get('state') == 'complete':
        excluded = checkpoint.get('image_parse_excluded_block_ids', [])
        return exclude_figure_text(extracted, excluded_block_ids=excluded), None, excluded
    images = extract_images(document, path, extracted)
    parse_input = exclude_figure_text(extracted, images)
    retained = {b.id for b in parse_input.blocks}
    return parse_input, images, [b.id for b in extracted.blocks if b.id not in retained]


def mark_stopped(job_id: UUID, code: str, message: str, interrupted: bool = False) -> ImportStatus:
    with Session(get_engine()) as session:
        job = require(session, ImportJob, job_id)
        if job.state not in ('queued', 'running'):
            return status(job, session=session)
        job.state = 'interrupted' if interrupted else ('partial' if job.processed_units or job.imported_count else 'failed')
        job.error_code, job.error_message = code, message
        document = session.get(SourceDocument, job.document_id)
        if document and document.kind in ('docx', 'pdf') and document.image_discovery.get('state') not in ('complete', 'not_applicable'):
            document.image_discovery = {**document.image_discovery, 'state': 'partial', 'complete': False,
                                        'issues': [{'code': code, 'message': 'Image discovery did not finish'}]}
        session.commit()
        return status(job, session=session)


def run_job(job_id: UUID) -> ImportStatus:
    # A dedicated lock holds across commits and releases automatically on process death.
    engine = get_engine()
    key = int.from_bytes(job_id.bytes[:8], signed=True)
    with advisory_lock(engine, key) as locked:
        if not locked:
            with Session(engine) as session:
                return status(require(session, ImportJob, job_id), session=session)
        try:
            with Session(engine) as session:
                job = require(session, ImportJob, job_id)
                if job.state != 'queued':
                    return status(job, session=session)
                job.state = 'running'
                session.commit()
                document = require(session, SourceDocument, job.document_id)
                path = resolve_stored_path(document.storage_relpath)
                if document.kind == 'pdf':
                    document.page_count = pdf_page_count(path)
                    job.total_units = document.page_count
                    session.commit()
                unit = 0

                def on_unit(blocks):
                    nonlocal unit
                    unit += 1
                    if unit <= job.processed_units:
                        return
                    for block in blocks:
                        data = block.model_dump(mode='json')
                        session.execute(_insert_ignore(
                            session,
                            SourceBlock,
                            {
                                'bank_id': job.bank_id,
                                'document_id': document.id,
                                'block_id': block.id,
                                'order': block.order,
                                'kind': block.kind,
                                'runs': data['runs'],
                                'source': data['source'],
                                'cells': data['cells'],
                            },
                            index_elements=['document_id', 'block_id'],
                        ))
                    job.processed_units = unit
                    session.commit()

                if document.kind == 'pdf':
                    extracted = read_pdf(path, document.id, on_unit=on_unit)
                elif document.kind == 'docx':
                    extracted = read_docx(path, document.id, on_unit=on_unit)
                else:
                    extracted = read_plaintext(path, document.id, document.kind, on_unit=on_unit)
                extracted.suggested_title = document.filename
                job.total_units = document.page_count if document.kind == 'pdf' else unit
                session.commit()
                pdf_images = None
                parse_input = extracted
                if document.kind == 'pdf':
                    parse_input, pdf_images, excluded = prepare_pdf_parse(document, path, extracted, job.checkpoint)
                    job.checkpoint = {**job.checkpoint, 'image_parse_excluded_block_ids': excluded}
                parsed = resolve_inline_answers(parse_document(parse_input))
                unclassified = {block.id for block in parsed.unclassified}
                if document.role == 'answer_key':
                    # Question-shaped text in an answer key remains reviewable, never imported.
                    unclassified.update(block.id for block in extracted.blocks if any(
                        block.id in ref.block_ids for question in parsed.questions for ref in question.source_refs))
                session.execute(update(SourceBlock).where(SourceBlock.document_id == document.id,
                                SourceBlock.block_id.in_(unclassified)).values(unclassified=True))
                completed = set(job.checkpoint.get('questions', []))
                job.issue_count = len(extracted.warnings) + len(parsed.issues) + sum(
                    len(q.issues) for q in parsed.questions if str(q.id) in completed)
                session.commit()
                if document.role == 'questions':
                    for question in parsed.questions:
                        if str(question.id) in completed:
                            continue
                        count = import_question_group(session, job.bank_id,
                                  [c for c in parsed.chapters if c.id == question.chapter_id], [question])
                        completed.add(str(question.id))
                        job.checkpoint = {**job.checkpoint, 'questions': sorted(completed)}
                        job.imported_count += count
                        job.issue_count += len(question.issues)
                        session.commit()
                answers = set(job.checkpoint.get('answers', []))
                for entry in parsed.answer_entries:
                    if str(entry.id) in answers:
                        continue
                    data = entry.model_dump(mode='json')
                    session.execute(_insert_ignore(
                        session,
                        AnswerEntry,
                        {
                            'id': entry.id,
                            'bank_id': job.bank_id,
                            'import_job_id': job.id,
                            'document_id': document.id,
                            'chapter_hint': entry.chapter_hint,
                            'source_number': entry.source_number,
                            'choice_label': entry.choice_label,
                            'explanation': data['explanation'],
                            'source_refs': data['source_refs'],
                        },
                        index_elements=['id'],
                    ))
                    answers.add(str(entry.id))
                    job.checkpoint = {**job.checkpoint, 'answers': sorted(answers)}
                    session.commit()
                session.execute(
                    update(AnswerEntry)
                    .where(
                        AnswerEntry.bank_id == job.bank_id,
                        AnswerEntry.document_id == document.id,
                        AnswerEntry.import_job_id != job.id,
                    )
                    .values(import_job_id=job.id)
                )
                session.commit()
                auto_apply_document_answers(session, job, document, parsed)
                discover_images(session, job, document, path, extracted, parsed, pdf_images)
                errors = [w for w in extracted.warnings if w.code in ('pdf_corrupted', 'pdf_encrypted', 'pdf_no_text_layer')]
                job.state = ('partial' if job.imported_count or extracted.blocks else 'failed') if errors else 'succeeded'
                if job.state == 'succeeded' and document.image_discovery.get('state') == 'partial':
                    job.state = 'partial'
                job.error_code = errors[0].code if errors else None
                job.error_message = errors[0].message if errors else None
                session.commit()
                return status(job, session=session)
        except (KeyboardInterrupt, SystemExit):
            return mark_stopped(job_id, 'job_interrupted', 'Import was interrupted', interrupted=True)
        except Exception as exc:
            return mark_stopped(job_id, 'job_error', f'Import failed ({type(exc).__name__})')


def worker_main(once: bool = False) -> int:
    engine = get_engine()
    with advisory_lock(engine, COORDINATOR_LOCK) as locked:
        if not locked:
            return 0
        # A prior coordinator/process may have died. Preserve data and require explicit retry.
        with Session(engine) as session:
            stale = session.scalars(select(ImportJob.id).where(ImportJob.state == 'running')).all()
        for identifier in stale:
            key = int.from_bytes(identifier.bytes[:8], signed=True)
            with advisory_lock(engine, key) as job_locked:
                if job_locked:
                    mark_stopped(identifier, 'worker_restarted', 'Previous import process stopped', interrupted=True)
        while True:
            with Session(engine) as session:
                job_id = session.scalar(select(ImportJob.id).where(ImportJob.state == 'queued')
                                        .order_by(ImportJob.created_at, ImportJob.id).limit(1))
            if job_id is None:
                if once:
                    return 0
                time.sleep(1)
                continue
            settings = get_settings()
            env = dict(os.environ, DATABASE_URL=settings.database_url.get_secret_value(), DATA_DIR=str(settings.data_dir),
                       MAX_PDF_PAGES=str(settings.max_pdf_pages))
            try:
                result = subprocess.run([sys.executable, '-m', 'app.imports.worker', '--job', str(job_id)],
                                        timeout=settings.job_timeout_seconds, env=env)
                if result.returncode:
                    mark_stopped(job_id, 'job_interrupted', 'Import subprocess exited', interrupted=True)
            except subprocess.TimeoutExpired:
                mark_stopped(job_id, 'job_timeout', 'Import exceeded its time limit')
            except OSError:
                mark_stopped(job_id, 'worker_error', 'Could not start import subprocess')
            if once:
                return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--once', action='store_true')
    parser.add_argument('--job', type=UUID)
    args = parser.parse_args()
    if args.job:
        run_job(args.job)
    else:
        raise SystemExit(worker_main(once=args.once))
