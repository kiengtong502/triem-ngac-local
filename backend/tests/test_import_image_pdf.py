from io import BytesIO
from uuid import uuid4

from PIL import Image
import pytest
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader

from app.imports.readers.pdf import read_pdf
from app.imports.images.types import ImageLimits
from test_import_image_docx import png


def answer_tables_pdf(path):
    from pathlib import Path
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    font = next((p for p in [Path('C:/Windows/Fonts/arial.ttf'), Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'), Path('/Library/Fonts/Arial.ttf')] if p.exists()), None)
    assert font is not None, 'Portable Vietnamese fixture needs Arial or DejaVu Sans'
    pdfmetrics.registerFont(TTFont('AnswerGridFixture', str(font)))
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setFont('AnswerGridFixture', 12)
    def table(xs, top, rows):
        height, bottom = 32, top - 32 * len(rows)
        c.setFillColorRGB(.9, .9, .9)
        c.rect(xs[0], top - height, xs[-1] - xs[0], height, fill=1, stroke=0)
        for row in range(2, len(rows), 2):
            c.rect(xs[0], top - height * (row + 1), xs[-1] - xs[0], height, fill=1, stroke=0)
        # Contiguous column and grouped-cell fills are table layout too.
        c.rect(xs[1], bottom, xs[2] - xs[1], top - bottom, fill=1, stroke=0)
        c.rect(xs[1], bottom, xs[-1] - xs[1], height, fill=1, stroke=0)
        c.setFillColorRGB(0, 0, 0)
        for x in xs:
            c.line(x, bottom, x, top)
        for row in range(len(rows) + 1):
            c.line(xs[0], top - height * row, xs[-1], top - height * row)
        for row, values in enumerate(rows):
            for x, value in zip(xs, values):
                c.drawString(x + 6, top - height * (row + 1) + 11, value)
    c.drawString(40, 750, 'Đáp án Chương 1')
    table([40, 140, 240, 340, 440], 720, [['Câu', '1', '2', '3'], ['Đáp án', 'A', 'C', 'B']])
    c.drawString(40, 590, 'Đáp án Chương 2')
    # Slightly different real column positions on the same page exercise the
    # reader's default 3pt grid snapping, rather than assuming exact raw edges.
    table([40, 142, 242, 440], 560, [['Câu', 'Đáp án', 'Lời giải'],
        ['1', 'B', 'Lý do một'], ['2', 'A', 'Lý do hai'], ['3', 'D', 'Lý do ba']])
    c.save()


def test_answer_table_grid_preserves_matrix_and_explanation_rows(tmp_path):
    from app.imports.images.pdf import extract_pdf_images, exclude_figure_text
    from app.imports.parser import parse_document
    path = tmp_path / 'filled-answer-tables.pdf'
    answer_tables_pdf(path)
    doc = read_pdf(path, uuid4())
    result = extract_pdf_images(path, doc, ImageLimits())
    assert result.occurrences == [] and result.complete and result.issues == []
    assert [b.cells for b in doc.blocks if b.kind == 'table_row'] == [
        ['Câu', '1', '2', '3'], ['Đáp án', 'A', 'C', 'B'], ['Câu', 'Đáp án', 'Lời giải'],
        ['1', 'B', 'Lý do một'], ['2', 'A', 'Lý do hai'], ['3', 'D', 'Lý do ba']]
    parsed = parse_document(exclude_figure_text(doc, result))
    assert parsed.questions == []
    assert [(e.chapter_hint, e.source_number, e.choice_label) for e in parsed.answer_entries] == [
        ('Chương 1', '1', 'A'), ('Chương 1', '2', 'C'), ('Chương 1', '3', 'B'),
        ('Chương 2', '1', 'B'), ('Chương 2', '2', 'A'), ('Chương 2', '3', 'D')]
    assert [''.join(r.text for r in e.explanation) for e in parsed.answer_entries] == ['', '', '', 'Lý do một', 'Lý do hai', 'Lý do ba']


@pytest.mark.parametrize('kind,bbox,expected', [
    ('rect', (0, 0, 120, 30), True),  # full header
    ('rect', (40, 0, 80, 90), True),  # column
    ('rect', (40, 30, 120, 90), True),  # contiguous 2x2 cells
    ('rect', (0, 0, 42, 30), True),  # raw edge vs snapped grid, 2pt
    ('line', (10, 30, 110, 30), True),  # actual horizontal grid segment
    ('line', (40, 10, 40, 80), True),
    ('line', (10, 15, 30, 15), False),  # interior drawing
    ('line', (0, 0, 120, 90), False),
    ('rect', (10, 10, 30, 20), False),
    ('curve', (0, 0, 40, 30), False),  # never discard curves, even a matching bbox
])
def test_answer_table_grid_requires_real_edges_not_table_containment(kind, bbox, expected):
    from app.imports.images.pdf import _table_border
    cells = [(x, y, x + 40, y + 30) for x in (0, 40, 80) for y in (0, 30, 60)]
    assert _table_border({'object_type': kind}, bbox, (0, 0, 120, 90), cells) is expected
    # Global X/Y coordinates alone do not prove an actual segment across a gap.
    if kind == 'line' and expected:
        assert not _table_border({'object_type': 'line'}, (0, 30, 120, 30), (0, 0, 120, 90),
                                 [(0, 0, 40, 30), (80, 30, 120, 60)])


def choice_layout_pdf(path, layout):
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.drawString(30, 760, '1. Select a figure')
    positions = [(40, 690), (320, 690), (40, 510), (320, 510)] if layout == 'grid' else [(40 + i * 140, 690) for i in range(4)]
    # Actual table cells retain separate label X boxes in the reader. A plain
    # merged text row has no reliable per-choice X evidence and must stay ambiguous.
    for x in ([30, 310, 590] if layout == 'grid' else [30, 170, 310, 450, 590]):
        c.line(x, 430 if layout == 'grid' else 600, x, 720)
    for y in ([430, 600, 720] if layout == 'grid' else [600, 720]):
        c.line(30, y, 590, y)
    for label, (x, y) in zip('ABCD', positions):
        c.drawString(x, y, label + '.')
        c.drawImage(ImageReader(BytesIO(png())), x + 22, y - 65, width=75, height=50)
    c.drawString(30, 350, '2. Next question')
    c.drawString(30, 320, 'A. First')
    c.drawString(30, 300, 'B. Second')
    c.save()


@pytest.mark.parametrize('layout', ['grid', 'horizontal'])
def test_pdf_choice_layout_uses_both_axes_and_unique_cells(tmp_path, layout):
    from dataclasses import replace
    from app.imports.images.pdf import extract_pdf_images, exclude_figure_text
    from app.imports.images.association import suggest_image_targets
    from app.imports.images.types import ImageExtractionResult
    from app.imports.parser import parse_document
    path = tmp_path / f'{layout}.pdf'
    choice_layout_pdf(path, layout)
    doc = read_pdf(path, uuid4())
    images = extract_pdf_images(path, doc, ImageLimits())
    parsed = parse_document(exclude_figure_text(doc, images))
    assert len(images.occurrences) == 4 and len(parsed.questions[0].choices) == 4
    suggestions = suggest_image_targets(doc, parsed, images)
    assert [s.reason for s in suggestions] == ['choice_anchor'] * 4
    assert [s.targets[0].choice_id for s in suggestions] == [c.id for c in parsed.questions[0].choices]
    assert all(len(s.targets) == 1 and s.targets[0].question_id == parsed.questions[0].id for s in suggestions)
    original = parsed.questions[0].choices
    merged = [c.model_copy(update={'source_refs': original[0].source_refs}) for c in original]
    uncertain_q = parsed.questions[0].model_copy(update={'choices': merged})
    uncertain = parsed.model_copy(update={'questions': [uncertain_q, *parsed.questions[1:]]})
    assert suggest_image_targets(doc, uncertain, images)[0].targets == []
    # An image spanning two labelled cells must not be assigned by its nearest centre.
    first, second = images.occurrences[:2]
    crossing = replace(first, locator=replace(first.locator, bbox=(first.locator.bbox[0], first.locator.bbox[1], second.locator.bbox[2], first.locator.bbox[3])))
    ambiguous = suggest_image_targets(doc, parsed, ImageExtractionResult(occurrences=[crossing]))[0]
    assert ambiguous.reason == 'ambiguous' and ambiguous.targets == []
    # Evidence expires well below a label; do not treat arbitrary whitespace as its cell.
    far = replace(first, locator=replace(first.locator, bbox=(65, 400, 135, 430)))
    assert suggest_image_targets(doc, parsed, ImageExtractionResult(occurrences=[far]))[0].targets == []


def fullwidth_above_columns_pdf(path):
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.drawString(30, 760, '1. Full-width figure above columns')
    c.drawImage(ImageReader(BytesIO(png())), 170, 570, width=260, height=110)
    c.drawString(30, 530, 'A. First')
    c.drawString(30, 510, 'B. Second')
    for x, number in [(30, 2), (330, 3)]:
        c.drawString(x, 400, f'{number}. Column question')
        c.drawImage(ImageReader(BytesIO(png())), x + 20, 280, width=90, height=60)
        c.drawString(x, 250, 'A. Yes')
        c.drawString(x, 230, 'B. No')
    c.save()


def test_fullwidth_above_columns_only_rejects_actual_y_overlap(tmp_path):
    from dataclasses import replace
    from app.imports.images.pdf import extract_pdf_images, exclude_figure_text
    from app.imports.images.association import suggest_image_targets
    from app.imports.images.types import ImageExtractionResult
    from app.imports.parser import parse_document
    path = tmp_path / 'mixed-columns.pdf'
    fullwidth_above_columns_pdf(path)
    doc = read_pdf(path, uuid4())
    images = extract_pdf_images(path, doc, ImageLimits())
    parsed = parse_document(exclude_figure_text(doc, images))
    suggestions = suggest_image_targets(doc, parsed, images)
    assert len(images.occurrences) == 3 and len(parsed.questions) == 3
    assert [s.reason for s in suggestions] == ['inline_stem'] * 3
    assert [s.targets[0].question_id for s in suggestions] == [q.id for q in parsed.questions]
    crossing = replace(images.occurrences[0], locator=replace(images.occurrences[0].locator, bbox=(170, 460, 430, 520)))
    rejected = suggest_image_targets(doc, parsed, ImageExtractionResult(occurrences=[crossing]))[0]
    assert rejected.reason == 'ambiguous' and rejected.targets == []


def test_pdf_visual_occurrences_rotation_clip_and_mask(tmp_path):
    from app.imports.images.pdf import extract_pdf_images
    from pypdf import PdfReader, PdfWriter
    path = tmp_path / 'raster.pdf'
    c = canvas.Canvas(str(path), pagesize=(400, 500))
    c.drawString(30, 460, '1. Select a figure')
    c.drawImage(ImageReader(BytesIO(png())), 40, 250, width=80, height=60, mask='auto')
    transparent = BytesIO()
    Image.new('RGBA', (32, 24), (37, 128, 128, 128)).save(transparent, 'PNG')
    c.drawImage(ImageReader(BytesIO(transparent.getvalue())), 220, 250, width=80, height=60, mask='auto')
    c.save()
    writer = PdfWriter()
    writer.add_page(PdfReader(path).pages[0].rotate(90))
    with path.open('wb') as out:
        writer.write(out)
    result = extract_pdf_images(path, read_pdf(path, uuid4()), ImageLimits())
    assert len(result.occurrences) == 2 and result.complete
    assert len({o.locator.source_key for o in result.occurrences}) == 2
    for i, occurrence in enumerate(result.occurrences):
        assert occurrence.locator.page == 1
        assert occurrence.png and not occurrence.error_code
        with Image.open(BytesIO(occurrence.png)) as image:
            assert image.width < image.height
            pixel = image.getpixel((image.width // 2, image.height // 2))[:3]
            expected = (37, 128, 128) if i == 0 else (146, 191, 191)
            assert all(abs(actual - wanted) <= 1 for actual, wanted in zip(pixel, expected))


def test_pdf_vector_region_keeps_labels_without_neighbor_text(tmp_path):
    from app.imports.images.pdf import extract_pdf_images
    path = tmp_path / 'vector.pdf'
    c = canvas.Canvas(str(path), pagesize=(400, 500))
    c.drawString(20, 460, '1. Question outside chart')
    c.rect(60, 240, 160, 110)
    c.line(70, 250, 190, 320)
    c.drawString(85, 285, 'Chart label')
    c.drawString(85, 225, 'Axis label')
    c.drawString(20, 170, 'A. First')
    c.drawString(20, 150, 'B. Second')
    c.save()
    doc = read_pdf(path, uuid4())
    result = extract_pdf_images(path, doc, ImageLimits())
    regions = [o for o in result.occurrences if o.locator.part == 'vector']
    assert len(regions) == 1 and regions[0].png
    assert 140 <= regions[0].locator.bbox[1] <= 160
    assert regions[0].locator.bbox[3] < 300
    from app.imports.images.pdf import exclude_figure_text
    filtered = exclude_figure_text(doc, result)
    text = ' '.join(r.text for b in filtered.blocks for r in b.runs)
    assert 'Chart label' not in text and 'Axis label' not in text and 'Question outside chart' in text and 'A. First' in text


def test_manual_pdf_crop_pixel_guard_before_render(tmp_path):
    from app.imports.images.pdf import crop_pdf_image
    path = tmp_path / 'crop.pdf'
    c = canvas.Canvas(str(path), pagesize=(400, 500))
    c.drawString(20, 460, '1. Text')
    c.save()
    for page, bbox in [(0, (0, 0, 10, 10)), (2, (0, 0, 10, 10)), (1, (-1, 0, 10, 10)), (1, (0, 0, 401, 10)), (1, (10, 10, 0, 0))]:
        with pytest.raises(ValueError):
            crop_pdf_image(path, page, bbox, ImageLimits())
    with pytest.raises(ValueError, match='pixel'):
        crop_pdf_image(path, 1, (0, 0, 400, 500), ImageLimits(max_pixels=10))


def test_pdf_two_columns_page_boundary_and_shared_figure(tmp_path):
    from app.imports.images.pdf import extract_pdf_images, exclude_figure_text
    from app.imports.images.association import suggest_image_targets
    from app.imports.parser import parse_document
    path = tmp_path / 'columns.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800))
    for x, numbers in [(30, range(1, 7)), (330, range(7, 13))]:
        for i, number in enumerate(numbers):
            y = 760 - i * 120
            c.drawString(x, y, f'{number}. Select?')
            for j, label in enumerate('ABCD'):
                c.drawString(x, y - 20 - j * 18, f'{label}. Option')
    c.drawImage(ImageReader(BytesIO(png())), 450, 690, width=70, height=50)
    c.save()
    doc = read_pdf(path, uuid4())
    result = extract_pdf_images(path, doc, ImageLimits())
    parsed = parse_document(exclude_figure_text(doc, result))
    assert len(parsed.questions) == 12
    assert all(len(q.choices) == 4 for q in parsed.questions)
    suggestion = suggest_image_targets(doc, parsed, result)[0]
    assert not suggestion.targets or suggestion.targets[0].question_id == parsed.questions[6].id


def test_pdf_text_highlight_is_not_a_figure(tmp_path):
    from app.imports.images.pdf import extract_pdf_images
    path = tmp_path / 'highlight.pdf'
    c = canvas.Canvas(str(path), pagesize=(400, 500))
    c.drawString(30, 460, '1. Question')
    c.setFillColorRGB(1, 1, 0)
    c.rect(29, 416, 110, 17, fill=1, stroke=0)
    c.setFillColorRGB(0, 0, 0)
    c.drawString(30, 420, 'A. Highlighted')
    c.drawString(30, 390, 'B. Ordinary')
    c.save()
    result = extract_pdf_images(path, read_pdf(path, uuid4()), ImageLimits())
    assert result.complete and result.occurrences == []


def test_pdf_explicit_next_page_figure_belongs_to_continued_stem(tmp_path):
    from app.imports.images.pdf import extract_pdf_images
    from app.imports.images.association import suggest_image_targets
    from app.imports.parser import parse_document
    path = tmp_path / 'page-break.pdf'
    c = canvas.Canvas(str(path), pagesize=(400, 500))
    c.drawString(30, 100, '1. Use the figure on the next page.')
    c.showPage()
    c.drawImage(ImageReader(BytesIO(png())), 100, 350, width=80, height=60)
    for i, label in enumerate('ABCD'):
        c.drawString(30, 290 - i * 25, f'{label}. Option')
    c.save()
    doc = read_pdf(path, uuid4())
    parsed = parse_document(doc)
    images = extract_pdf_images(path, doc, ImageLimits())
    suggestion = suggest_image_targets(doc, parsed, images)[0]
    assert suggestion.reason == 'page_continuation'
    assert suggestion.targets[0].question_id == parsed.questions[0].id
    assert suggestion.targets[0].choice_id is None


def _side_by_side_figures_pdf(path, *, bordered: bool = True, include_captions: bool = True):
    from pathlib import Path
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    font = next((p for p in [
        Path('C:/Windows/Fonts/arial.ttf'),
        Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'),
        Path('/Library/Fonts/Arial.ttf'),
    ] if p.exists()), None)
    assert font is not None, 'Portable Vietnamese fixture needs Arial or DejaVu Sans'
    font_name = 'CaptionFixtureFont'
    if font_name not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont(font_name, str(font)))

    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setFont(font_name, 12)
    c.drawString(40, 720, 'Câu 2. Quan sát Hình 1 và Hình 2 dưới đây. Phát biểu nào đúng?')
    if bordered:
        for x in (40, 290, 540):
            c.line(x, 510, x, 680)
        for y in (510, 680):
            c.line(40, y, 540, y)
    if include_captions:
        c.drawString(135, 650, 'Hình 1:')
        c.drawString(385, 650, 'Hình 2.')
    # Left column: circle (vector curves); Right column: square (vector rect)
    c.circle(160, 575, 40, stroke=1, fill=0)
    c.rect(375, 535, 80, 80, stroke=1, fill=0)
    c.drawString(40, 460, 'A. Hình 1 là hình tròn và Hình 2 là hình vuông.')
    c.drawString(40, 435, 'B. Cả hai hình đều là tam giác.')
    c.save()


@pytest.mark.parametrize('bordered', [True, False])
def test_pdf_side_by_side_figures_attach_captions_and_strip_trailing_labels(tmp_path, bordered):
    from app.imports.images.association import (
        apply_image_captions,
        strip_matched_captions_from_runs,
        suggest_image_targets,
    )
    from app.imports.images.pdf import exclude_figure_text, extract_pdf_images
    from app.imports.parser import parse_document

    path = tmp_path / f'side-by-side-{"bordered" if bordered else "borderless"}.pdf'
    _side_by_side_figures_pdf(path, bordered=bordered, include_captions=True)
    doc = read_pdf(path, uuid4())
    images = extract_pdf_images(path, doc, ImageLimits())
    parsed = parse_document(exclude_figure_text(doc, images))

    assert len(parsed.questions) == 1
    assert len(images.occurrences) == 2
    suggestions = suggest_image_targets(doc, parsed, images, pdf_path=path)
    assert [s.reason for s in suggestions] == ['inline_stem', 'inline_stem']

    captioned, removals = apply_image_captions(doc, parsed, images, suggestions, pdf_path=path)
    assert [o.alt_hint for o in captioned.occurrences] == ['Hình 1', 'Hình 2']
    # Left occurrence is the circle, right occurrence is the square.
    assert captioned.occurrences[0].locator.bbox[0] < captioned.occurrences[1].locator.bbox[0]

    q = parsed.questions[0]
    labels = [label for _key, label in removals.get(q.id, [])]
    cleaned_stem = strip_matched_captions_from_runs(q.stem, labels)
    assert ''.join(r.text for r in cleaned_stem) == 'Quan sát Hình 1 và Hình 2 dưới đây. Phát biểu nào đúng?'


def test_pdf_prose_mentioning_hinh_1_hinh_2_without_standalone_captions_is_preserved(tmp_path):
    from app.imports.images.association import (
        apply_image_captions,
        strip_matched_captions_from_runs,
        suggest_image_targets,
    )
    from app.imports.images.pdf import exclude_figure_text, extract_pdf_images
    from app.imports.parser import parse_document

    path = tmp_path / 'prose-only-hinh.pdf'
    _side_by_side_figures_pdf(path, bordered=False, include_captions=False)
    doc = read_pdf(path, uuid4())
    images = extract_pdf_images(path, doc, ImageLimits())
    parsed = parse_document(exclude_figure_text(doc, images))
    suggestions = suggest_image_targets(doc, parsed, images, pdf_path=path)

    captioned, removals = apply_image_captions(doc, parsed, images, suggestions, pdf_path=path)
    assert [o.alt_hint for o in captioned.occurrences] == ['', '']
    assert removals == {}

    q = parsed.questions[0]
    stem_text = ''.join(r.text for r in q.stem)
    assert stem_text == 'Quan sát Hình 1 và Hình 2 dưới đây. Phát biểu nào đúng?'
    # Even if strip_matched_captions_from_runs is called with ['Hình 1', 'Hình 2'], prose is never cut.
    assert ''.join(r.text for r in strip_matched_captions_from_runs(q.stem, ['Hình 1', 'Hình 2'])) == stem_text


def _side_by_side_bien_figures_pdf(path, *, bordered: bool = True):
    from pathlib import Path
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    font = next((p for p in [
        Path('C:/Windows/Fonts/arial.ttf'),
        Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'),
        Path('/Library/Fonts/Arial.ttf'),
    ] if p.exists()), None)
    assert font is not None, 'Portable Vietnamese fixture needs Arial or DejaVu Sans'
    font_name = 'CaptionFixtureFont'
    if font_name not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont(font_name, str(font)))

    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setFont(font_name, 12)
    c.drawString(40, 720, 'Câu 5. Bảng dưới đây mô tả hai biển hình học. Biển nào có đường bao tròn?')
    if bordered:
        for x in (40, 290, 540):
            c.line(x, 515, x, 680)
        for y in (515, 680):
            c.line(40, y, 540, y)
    # Left column: circle (Biển M); Right column: triangle (Biển N)
    c.circle(160, 610, 40, stroke=1, fill=0)
    tri = c.beginPath()
    tri.moveTo(375, 570)
    tri.lineTo(455, 570)
    tri.lineTo(415, 650)
    tri.close()
    c.drawPath(tri, stroke=1, fill=0)
    # Captions placed right below the shapes (within 20pt) so pdf.py must exclude them from vector crops.
    c.drawString(140, 548, 'Biển M')
    c.drawString(395, 548, 'Biển N')
    c.drawString(40, 460, 'A. Biển M.')
    c.drawString(40, 435, 'B. Biển N.')
    c.save()


@pytest.mark.parametrize('bordered', [True, False])
def test_pdf_side_by_side_bien_m_bien_n_captions_and_stem_cleanup(tmp_path, bordered):
    from app.imports.images.association import (
        apply_image_captions,
        strip_matched_captions_from_runs,
        suggest_image_targets,
    )
    from app.imports.images.pdf import exclude_figure_text, extract_pdf_images
    from app.imports.parser import parse_document

    path = tmp_path / f'bien-m-bien-n-{"bordered" if bordered else "borderless"}.pdf'
    _side_by_side_bien_figures_pdf(path, bordered=bordered)
    doc = read_pdf(path, uuid4())
    images = extract_pdf_images(path, doc, ImageLimits())
    parsed = parse_document(exclude_figure_text(doc, images))

    assert len(parsed.questions) == 1
    assert len(images.occurrences) == 2
    suggestions = suggest_image_targets(doc, parsed, images, pdf_path=path)
    assert [s.reason for s in suggestions] == ['inline_stem', 'inline_stem']

    captioned, removals = apply_image_captions(doc, parsed, images, suggestions, pdf_path=path)
    assert [o.alt_hint for o in captioned.occurrences] == ['Biển M', 'Biển N']
    assert captioned.occurrences[0].locator.bbox[0] < captioned.occurrences[1].locator.bbox[0]

    q = parsed.questions[0]
    raw_stem = ''.join(r.text for r in q.stem)
    assert 'Biển M' in raw_stem and 'Biển N' in raw_stem
    labels = [label for _key, label in removals.get(q.id, [])]
    cleaned_stem = strip_matched_captions_from_runs(q.stem, labels)
    assert ''.join(r.text for r in cleaned_stem) == 'Bảng dưới đây mô tả hai biển hình học. Biển nào có đường bao tròn?'


def test_pdf_white_invisible_shapes_and_page_border_are_ignored(tmp_path):
    from app.imports.images.pdf import extract_pdf_images

    path = tmp_path / 'white-and-border.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800))
    # Decorative full-page border made of thin black edge strips.
    c.setFillColorRGB(0, 0, 0)
    c.rect(50, 60, 500, 3, fill=1, stroke=0)
    c.rect(50, 740, 500, 3, fill=1, stroke=0)
    c.rect(50, 60, 3, 683, fill=1, stroke=0)
    c.rect(547, 60, 3, 683, fill=1, stroke=0)
    # White-filled and white-stroked footer boxes (invisible on white page).
    c.setFillColorRGB(1, 1, 1)
    c.rect(280, 20, 40, 28, fill=1, stroke=0)
    c.setStrokeColorRGB(1, 1, 1)
    c.rect(280, 20, 40, 28, fill=0, stroke=1)
    c.setFillColorRGB(0, 0, 0)
    c.drawString(200, 400, 'COVER TITLE')
    c.showPage()
    # Page 2: real visible vector figure must still be extracted.
    c.setStrokeColorRGB(0, 0, 0)
    c.drawString(40, 740, '1. Look at the diagram')
    c.rect(80, 520, 140, 100, fill=0, stroke=1)
    c.line(90, 530, 210, 610)
    c.drawString(40, 480, 'A. First')
    c.drawString(40, 460, 'B. Second')
    c.save()

    doc = read_pdf(path, uuid4())
    result = extract_pdf_images(path, doc, ImageLimits())
    vectors = [o for o in result.occurrences if o.locator.part == 'vector']
    assert len(vectors) == 1
    assert vectors[0].locator.page == 2
    assert vectors[0].png is not None
