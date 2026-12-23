from io import BytesIO
from uuid import uuid4

from docx import Document
from PIL import Image

from app.imports.readers.docx import read_docx
from app.imports.parser import parse_document


def png():
    out = BytesIO()
    Image.new('RGB', (32, 24), '#258080').save(out, 'PNG')
    return out.getvalue()


def extract(path):
    from app.imports.images.docx import extract_docx_images
    from app.imports.images.types import ImageLimits
    doc = read_docx(path, uuid4())
    return doc, extract_docx_images(path, doc, ImageLimits())


def test_docx_occurrences_not_media_parts(tmp_path):
    path = tmp_path / 'occurrences.docx'
    d = Document()
    p = d.add_paragraph('Câu 1. Hình nào? ')
    p.add_run().add_picture(BytesIO(png()))
    p.add_run().add_picture(BytesIO(png()))
    p = d.add_paragraph('A. ')
    p.add_run().add_picture(BytesIO(png()))
    d.add_paragraph('B. Khác')
    d.save(path)
    doc, result = extract(path)
    assert result.complete and len(result.occurrences) == 3
    assert len({o.locator.source_key for o in result.occurrences}) == 3
    assert all(o.png and (o.width, o.height) == (32, 24) for o in result.occurrences)
    from app.imports.images.association import suggest_image_targets
    parsed = parse_document(doc)
    suggestions = suggest_image_targets(doc, parsed, result)
    assert [s.reason for s in suggestions] == ['inline_stem', 'inline_stem', 'choice_anchor']
    assert suggestions[2].targets[0].choice_id == parsed.questions[0].choices[0].id


def test_docx_image_only_choices_and_table_anchors(tmp_path):
    path = tmp_path / 'choices.docx'
    d = Document()
    d.add_paragraph('Câu 1. Chọn hình')
    table = d.add_table(rows=1, cols=4)
    for label, cell in zip('ABCD', table.rows[0].cells):
        cell.text = label + '.'
        cell.paragraphs[0].add_run().add_picture(BytesIO(png()))
    d.save(path)
    doc, result = extract(path)
    parsed = parse_document(doc)
    assert len(parsed.questions) == 1
    assert len(parsed.questions[0].choices) == 4
    assert all(not ''.join(r.text for r in c.content).strip() for c in parsed.questions[0].choices)
    assert len({o.locator.cell_path for o in result.occurrences}) == 4
    from app.imports.images.association import suggest_image_targets
    suggestions = suggest_image_targets(doc, parsed, result)
    assert [s.targets[0].choice_id for s in suggestions] == [c.id for c in parsed.questions[0].choices]


def test_docx_floating_unsupported_and_header_reported(tmp_path):
    from docx.oxml.ns import qn
    path = tmp_path / 'special.docx'
    d = Document()
    d.sections[0].header.paragraphs[0].add_run().add_picture(BytesIO(png()))
    p = d.add_paragraph('Câu 1. Hình')
    shape = p.add_run().add_picture(BytesIO(png()))
    shape._inline.tag = qn('wp:anchor')
    d.save(path)
    doc, result = extract(path)
    assert len(result.occurrences) == 2
    assert any(o.locator.part.startswith('word/header') for o in result.occurrences)
    from app.imports.images.association import suggest_image_targets
    assert {s.reason for s in suggest_image_targets(doc, parse_document(doc), result)} == {'decorative', 'ambiguous'}


def test_docx_limits_report_partial_and_bad_image_is_visible(tmp_path):
    from app.imports.images.docx import extract_docx_images
    from app.imports.images.types import ImageLimits
    path = tmp_path / 'limit.docx'
    d = Document()
    for _ in range(3):
        d.add_paragraph('image').add_run().add_picture(BytesIO(png()))
    d.save(path)
    doc = read_docx(path, uuid4())
    result = extract_docx_images(path, doc, ImageLimits(max_occurrences=2))
    assert len(result.occurrences) == 2 and not result.complete
    assert result.issues[0]['code'] == 'image_occurrence_limit'


def test_shared_figure_has_explicit_shared_context_suggestion(tmp_path):
    from app.imports.images.association import suggest_image_targets
    path = tmp_path / 'shared.docx'
    d = Document()
    d.add_paragraph('Câu 1. Hình dùng chung cho Câu 1 và Câu 2.')
    d.add_paragraph().add_run().add_picture(BytesIO(png()))
    d.add_paragraph('A. Một\nB. Hai')
    d.add_paragraph('Câu 2. Theo hình trên?')
    d.add_paragraph('A. Một\nB. Hai')
    d.save(path)
    doc, result = extract(path)
    parsed = parse_document(doc)
    suggestion = suggest_image_targets(doc, parsed, result)[0]
    assert suggestion.reason == 'shared_context'
    assert [t.question_id for t in suggestion.targets] == [q.id for q in parsed.questions]


def test_unsupported_internal_image_is_blocked_with_locator(tmp_path):
    from zipfile import ZipFile
    path = tmp_path / 'unsupported.docx'
    d = Document()
    d.add_paragraph('Câu 1. Figure').add_run().add_picture(BytesIO(png()))
    d.save(path)
    with ZipFile(path) as package:
        parts = [(item.filename, package.read(item)) for item in package.infolist()]
    with ZipFile(path, 'w') as package:
        for name, data in parts:
            package.writestr(name, b'unsupported vector data' if name.startswith('word/media/') else data)
    _, result = extract(path)
    assert not result.complete and len(result.occurrences) == 1
    occurrence = result.occurrences[0]
    assert occurrence.png is None and occurrence.error_code == 'invalid_image'
    assert occurrence.locator.block_ids and occurrence.locator.source_key


def test_same_paragraph_offsets_before_and_after_choice_marker(tmp_path):
    from app.imports.images.association import suggest_image_targets
    path = tmp_path / 'inline.docx'
    d = Document()
    p = d.add_paragraph('Câu 1. Select? ')
    p.add_run().add_picture(BytesIO(png()))
    p.add_run(' A. ')
    p.add_run().add_picture(BytesIO(png()))
    p.add_run(' B. Other')
    d.save(path)
    doc, images = extract(path)
    parsed = parse_document(doc)
    suggestions = suggest_image_targets(doc, parsed, images)
    assert suggestions[0].reason == 'inline_stem'
    assert suggestions[0].targets[0].choice_id is None
    assert suggestions[1].targets[0].choice_id == parsed.questions[0].choices[0].id
