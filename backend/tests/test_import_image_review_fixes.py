from dataclasses import replace
from uuid import UUID
import pytest

from reportlab.pdfgen import canvas

from app.imports.readers.pdf import read_pdf
from app.imports.parser import parse_document
from app.imports.images.pdf import extract_pdf_images, exclude_figure_text
from app.imports.images.types import ImageLimits

DOCUMENT_ID = UUID('1a5da929-2504-48c6-ad2c-87d52673c99f')


def retry_pdf(path):
    c = canvas.Canvas(str(path), pagesize=(400, 600))
    c.drawString(20, 560, '1. Use chart')
    c.rect(60, 380, 160, 110)
    c.line(70, 390, 190, 460)
    c.drawString(85, 425, 'Chart label')
    c.drawString(20, 340, 'A. First')
    c.drawString(20, 320, 'B. Second')
    c.drawString(20, 260, '2. Next question')
    c.drawString(20, 230, 'A. Third')
    c.drawString(20, 210, 'B. Fourth')
    c.save()


def test_pdf_retry_identity_uses_original_source_index(tmp_path, monkeypatch):
    from app.imports.images import pdf
    path = tmp_path / 'retry.pdf'
    retry_pdf(path)
    doc = read_pdf(path, DOCUMENT_ID)
    original = pdf.crop_pdf_image
    def fail(*args):
        raise ValueError('transient_render_failure')
    monkeypatch.setattr(pdf, 'crop_pdf_image', fail)
    failed = extract_pdf_images(path, doc, ImageLimits())
    assert not failed.complete and failed.occurrences[0].png is None
    first = parse_document(exclude_figure_text(doc, failed))
    monkeypatch.setattr(pdf, 'crop_pdf_image', original)
    succeeded = extract_pdf_images(path, doc, ImageLimits())
    retry = parse_document(exclude_figure_text(doc, succeeded))
    assert succeeded.complete and len(retry.questions) == 2
    assert [q.id for q in first.questions] == [q.id for q in retry.questions]
    assert [q.id for q in retry.questions] == [q.id for q in parse_document(doc).questions]
    assert retry.questions[1].id == UUID('36ccfab1-a126-5b18-b8d0-2f3f3fe322fa')


def test_complete_pdf_reuses_parse_classification_without_render(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from app.imports import worker
    path = tmp_path / 'complete.pdf'
    retry_pdf(path)
    doc = read_pdf(path, DOCUMENT_ID)
    first_input, result, excluded = worker.prepare_pdf_parse(
        SimpleNamespace(kind='pdf', image_discovery={'state': 'partial'}), path, doc, {})
    assert result.complete and excluded
    def forbidden(*args):
        raise AssertionError('Completed discovery must not render again')
    monkeypatch.setattr(worker, 'extract_images', forbidden)
    retried_input, result, _ = worker.prepare_pdf_parse(
        SimpleNamespace(kind='pdf', image_discovery={'state': 'complete'}), path, doc,
        {'image_parse_excluded_block_ids': excluded})
    assert result is None
    assert parse_document(retried_input) == parse_document(first_input)


@pytest.mark.parametrize('shape', ['circle', 'rectangle_and_line'])
def test_pdf_vector_choices_inside_table_are_never_silently_discarded(tmp_path, shape):
    from PIL import Image
    from io import BytesIO
    path = tmp_path / 'vector-table.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800))
    c.drawString(30, 760, '1. Select a shape')
    for x in (30, 280, 530):
        c.line(x, 500, x, 700)
    for y in (500, 600, 700):
        c.line(30, y, 530, y)
    for label, x, y in [('A', 40, 680), ('B', 290, 680), ('C', 40, 580), ('D', 290, 580)]:
        c.drawString(x, y, label + '.')
        if shape == 'circle':
            c.circle(x + 100, y - 30, 22, stroke=1, fill=0)
        else:
            c.rect(x + 78, y - 50, 44, 40, stroke=1, fill=0)
            c.line(x + 78, y - 50, x + 122, y - 10)
    c.save()
    doc = read_pdf(path, DOCUMENT_ID)
    result = extract_pdf_images(path, doc, ImageLimits())
    assert len(result.occurrences) == 4
    assert result.complete and all(o.png for o in result.occurrences)
    for occurrence in result.occurrences:
        assert occurrence.locator.page == 1 and occurrence.locator.bbox
        if occurrence.png:
            with Image.open(BytesIO(occurrence.png)) as image:
                assert image.getextrema()[0][0] < 20  # Actual dark circle pixels, not an empty crop.
        else:
            assert not result.complete and any(issue.get('locator', {}).get('bbox') == occurrence.locator.bbox for issue in result.issues)
    parsed = parse_document(exclude_figure_text(doc, result))
    assert len(parsed.questions[0].choices) == 4


def test_docx_no_space_image_choice_anchors_preserve_four_labels_and_targets(tmp_path):
    from io import BytesIO
    from uuid import uuid5
    from docx import Document
    from test_import_image_docx import png
    from app.imports.readers.docx import read_docx
    from app.imports.images.docx import extract_docx_images
    from app.imports.images.association import suggest_image_targets
    d = Document()
    d.add_paragraph('Câu 1. Select a shape')
    paragraph = d.add_paragraph()
    for label in 'ABCD':
        paragraph.add_run(label + '.')
        paragraph.add_run().add_picture(BytesIO(png()))
    path = tmp_path / 'no-spaces.docx'
    d.save(path)
    doc = read_docx(path, DOCUMENT_ID)
    assert ''.join(r.text for r in doc.blocks[1].runs) == 'A.B.C.D.'
    parsed = parse_document(doc)
    choices = parsed.questions[0].choices
    assert [c.id for c in choices] == [uuid5(parsed.questions[0].id, f'choice:{i}') for i in range(4)]
    assert all(c.content == [] for c in choices)
    result = extract_docx_images(path, doc, ImageLimits())
    suggestions = suggest_image_targets(doc, parsed, result)
    assert len(suggestions) == 4
    assert [s.targets[0].choice_id for s in suggestions] == [c.id for c in choices]
    assert all(s.reason == 'choice_anchor' for s in suggestions)
    text_only = doc.model_copy(update={'anchors': []})
    assert parse_document(text_only).questions[0].choices == []


def test_image_boundary_precedes_text_space_following_the_image():
    from app.imports.parser import image_choice_markers
    assert [(m.start(), m.end()) for m in image_choice_markers('A. B.', [2, 5])] == [(0, 2), (3, 5)]
