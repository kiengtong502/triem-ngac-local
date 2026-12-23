import codecs
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from typing import BinaryIO
from uuid import UUID, uuid4

import pypdfium2 as pdfium
from docx import Document

from app.config import get_settings
from app.imports.readers.docx import _validate
from app.library.service import fail


@dataclass(frozen=True)
class StoredUpload:
    id: UUID
    path: Path
    relpath: str
    sha256: str
    size: int
    kind: str


def resolve_stored_path(relpath: str) -> Path:
    root = get_settings().data_dir.resolve()
    relative = Path(relpath)
    candidate = (root / relative).resolve()
    if relative.is_absolute() or relative.drive or not candidate.is_relative_to(root) or candidate == root:
        raise ValueError('Stored path must be relative and inside data_dir')
    return candidate


def delete_stored_uploads(relpaths: list[str]) -> None:
    root = get_settings().data_dir.resolve()
    for relpath in relpaths:
        path = resolve_stored_path(relpath)
        path.unlink(missing_ok=True)
        parent = path.parent
        while parent != root and parent.is_relative_to(root):
            try:
                parent.rmdir()
            except FileNotFoundError:
                pass
            except OSError:
                break  # Other uploads still use this directory.
            parent = parent.parent


def pdf_page_count(path: Path) -> int:
    with pdfium.PdfDocument(path) as document:
        count = len(document)
    if count > get_settings().max_pdf_pages:
        fail(422, 'pdf_page_limit', 'PDF exceeds the page limit')
    return count


def store_upload(stream: BinaryIO, filename: str, role: str, bank_id: UUID) -> StoredUpload:
    if role not in ('questions', 'answer_key'):
        fail(422, 'invalid_role', 'Unsupported import role')
    kind = Path(filename).suffix.lower().lstrip('.')
    if kind not in ('pdf', 'docx', 'md', 'txt'):
        fail(422, 'invalid_file_type', 'Use PDF, DOCX, Markdown or UTF-8 text')
    identifier = uuid4()
    relpath = f'{bank_id}/{identifier}.{kind}'
    path = resolve_stored_path(relpath)
    path.parent.mkdir(parents=True, exist_ok=True)
    digest, size, prefix = sha256(), 0, b''
    decoder = codecs.getincrementaldecoder('utf-8-sig')() if kind in ('txt', 'md') else None
    try:
        with path.open('xb') as output:
            while chunk := stream.read(64 * 1024):
                size += len(chunk)
                if size > get_settings().max_upload_bytes:
                    fail(413, 'upload_too_large', 'Upload exceeds the byte limit')
                prefix = (prefix + chunk)[:8]
                if decoder:
                    text = decoder.decode(chunk)
                    if '\x00' in text:
                        raise ValueError('Binary text')
                digest.update(chunk)
                output.write(chunk)
            if decoder:
                decoder.decode(b'', final=True)
        if not size:
            raise ValueError('Empty file')
        if kind == 'pdf':
            if not prefix.startswith(b'%PDF-'):
                raise ValueError('Invalid PDF signature')
            pdf_page_count(path)
        elif kind == 'docx':
            if not prefix.startswith(b'PK\x03\x04'):
                raise ValueError('Invalid DOCX signature')
            _validate(path)
            Document(path)
        elif prefix.startswith((b'%PDF-', b'PK\x03\x04', b'\xd0\xcf\x11\xe0')):
            raise ValueError('Binary file disguised as text')
        return StoredUpload(identifier, path, relpath, digest.hexdigest(), size, kind)
    except BaseException as exc:
        path.unlink(missing_ok=True)
        from fastapi import HTTPException
        if isinstance(exc, (HTTPException, KeyboardInterrupt, SystemExit)):
            raise
        fail(422, 'invalid_file', 'File is corrupt or does not match its extension')
