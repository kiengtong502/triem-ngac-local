import importlib
from io import BytesIO
import json
from pathlib import Path
from uuid import uuid4

from PIL import Image
import pytest

from fixtures.generate_documents import generate_documents


def test_case7_white_background_is_not_answer_underline(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.parser import parse_document
    from app.imports.answers import resolve_inline_answers
    pdf = importlib.import_module('app.imports.readers.pdf')
    path = tmp_path / 'white.pdf'
    c = Canvas(str(path))
    c.setFont('Helvetica', 12)
    c.drawString(40, 750, '1. Question')
    c.setFillColorRGB(1, 1, 1)
    c.rect(40, 717, 100, 15, fill=1, stroke=0)
    c.setFillColorRGB(0, 0, 0)
    c.setFont('Helvetica-Bold', 12)
    c.drawString(40, 720, 'A. First')
    c.drawString(40, 690, 'B. Second')
    c.setStrokeColorRGB(1, 1, 1)
    c.line(40, 688, 110, 688)
    c.save()
    document = pdf.read_pdf(path, uuid4())
    assert not any(r.underline for b in document.blocks for r in b.runs)
    q = resolve_inline_answers(parse_document(document)).questions[0]
    assert q.correct_choice_id is None
    assert not q.answer_evidence


def test_highlight_rectangle_has_no_underline(tmp_path):
    pdf = importlib.import_module('app.imports.readers.pdf')
    document = pdf.read_pdf(generate_documents(tmp_path)['mixed'], uuid4())
    runs = [r for b in document.blocks for r in b.runs if 'Vàng' in r.text]
    assert runs and all(r.highlight is not None and not r.underline for r in runs)


@pytest.mark.parametrize('value', ['pattern', [0, 'pattern', 0], object()])
def test_pattern_colors_are_unknown(value):
    from pdfminer.psparser import PSLiteral
    pdf = importlib.import_module('app.imports.readers.pdf')
    assert pdf._color(PSLiteral('Pattern') if value == 'pattern' else value) is None


def test_multiline_table_runs_follow_reading_order(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    pdf = importlib.import_module('app.imports.readers.pdf')
    path = tmp_path / 'table.pdf'
    c = Canvas(str(path))
    for x in (40, 180, 300):
        c.line(x, 650, x, 750)
    for y in (650, 700, 750):
        c.line(40, y, 300, y)
    c.setFont('Helvetica', 12)
    c.drawString(50, 730, 'First line')
    c.drawString(50, 712, 'Second line')
    c.drawString(190, 730, 'Right cell')
    c.drawString(50, 675, 'Bottom')
    c.save()
    rows = [b for b in pdf.read_pdf(path, uuid4()).blocks if b.kind == 'table_row']
    assert ''.join(r.text for r in rows[0].runs) == 'First line\nSecond line\nRight cell'


def test_scan_page_in_mixed_document_has_page_warning(tmp_path):
    from pypdf import PdfWriter
    pdf = importlib.import_module('app.imports.readers.pdf')
    paths = generate_documents(tmp_path)
    writer = PdfWriter()
    writer.append(paths['mixed'])
    writer.append(paths['scan'])
    path = tmp_path / 'mixed_scan.pdf'
    writer.write(path)
    doc_id = uuid4()
    doc = pdf.read_pdf(path, doc_id)
    assert doc.blocks
    warning = next(w for w in doc.warnings if w.code == 'pdf_no_text_layer')
    assert [(s.document_id, s.page) for s in warning.source_refs] == [(doc_id, 4)]


def test_pdf_keeps_format_and_sources(tmp_path):
    pdf = importlib.import_module('app.imports.readers.pdf')
    path = generate_documents(tmp_path)['mixed']
    units = []
    doc_id = uuid4()
    document = pdf.read_pdf(path, doc_id, units.append)
    assert not document.warnings
    assert len(units) == 3
    assert [b for unit in units for b in unit] == document.blocks
    assert [b.order for b in document.blocks] == list(range(len(document.blocks)))
    assert len({b.id for b in document.blocks}) == len(document.blocks)
    assert [b.id for b in pdf.read_pdf(path, doc_id).blocks] == [b.id for b in document.blocks]
    for block in document.blocks:
        assert block.source.document_id == doc_id
        assert block.source.block_ids == [block.id]
        assert block.source.page in (1, 2, 3)
        assert block.source.bbox[2] > block.source.bbox[0]
    runs = [r for b in document.blocks for r in b.runs]
    assert any(r.bold and r.color == '#FF0000' and 'Chương' in r.text for r in runs)
    assert any(r.bold and r.underline and 'Ba' in r.text for r in runs)
    assert any(r.bold and r.underline and 'Được định dạng' in r.text for r in runs)
    assert any(r.highlight == '#FFFF00' and 'Vàng' in r.text for r in runs)
    assert any(r.highlight == '#00FF00' and 'Xanh' in r.text for r in runs)
    rows = [b for b in document.blocks if b.kind == 'table_row']
    assert [b.cells for b in rows] == [['Câu', 'Đáp án'], ['1', 'C']]
    assert not any('Đáp án' == ''.join(r.text for r in b.runs) for b in document.blocks if b.kind != 'table_row')
    png = pdf.render_pdf_page(path, 2, max_edge=450)
    assert png.startswith(b'\x89PNG\r\n\x1a\n')
    with Image.open(BytesIO(png)) as image:
        assert max(image.size) <= 450
        assert abs(image.width / image.height - .75) < .01
    for page in (0, -1, 4):
        with pytest.raises(ValueError):
            pdf.render_pdf_page(path, page)
    with pytest.raises(ValueError):
        pdf.render_pdf_page(path, 1, max_edge=0)


@pytest.mark.parametrize('case', ['blank', 'scan', 'encrypted', 'corrupted'])
def test_unreadable_pdf_has_warning(tmp_path, case):
    pdf = importlib.import_module('app.imports.readers.pdf')
    labels = json.loads((Path(__file__).parent / 'fixtures/pdf_cases.json').read_text(encoding='utf-8'))
    result = pdf.read_pdf(generate_documents(tmp_path)[case], uuid4())
    assert labels[case] in {warning.code for warning in result.warnings}
    assert not result.blocks


def test_owner_only_encrypted_pdf_is_readable(tmp_path):
    from pypdf import PdfWriter
    pdf = importlib.import_module('app.imports.readers.pdf')
    mixed = generate_documents(tmp_path)['mixed']
    owner_only = tmp_path / 'owner_only.pdf'
    writer = PdfWriter(clone_from=mixed)
    writer.encrypt(user_password='', owner_password='owner-secret')
    writer.write(owner_only)
    result = pdf.read_pdf(owner_only, uuid4())
    assert not result.warnings
    assert result.blocks


def test_white_background_rects_and_near_black_bold_do_not_corrupt_blocks(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    pdf = importlib.import_module('app.imports.readers.pdf')
    path = tmp_path / 'word_shading.pdf'
    c = Canvas(str(path))
    for y in (750, 730, 710):
        c.setFillColorRGB(1, 1, 1)
        c.rect(40, y - 3, 400, 16, fill=1, stroke=0)
    c.setFillColorRGB(17 / 255, 24 / 255, 28 / 255)  # #11181C near-black
    c.setFont('Helvetica-Bold', 12)
    c.drawString(40, 750, '1. Question stem?')
    c.setFont('Helvetica', 12)
    c.drawString(40, 730, 'A. First choice')
    c.drawString(40, 710, 'B. Second choice')
    c.save()
    result = pdf.read_pdf(path, uuid4())
    assert all(b.kind == 'paragraph' for b in result.blocks)
    assert len(result.blocks) == 3


def _ensure_unicode_font() -> str:
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    if 'Fixture' in pdfmetrics.getRegisteredFontNames():
        return 'Fixture'
    for regular in (
        Path('C:/Windows/Fonts/arial.ttf'),
        Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'),
        Path('/Library/Fonts/Arial.ttf'),
    ):
        if regular.exists():
            pdfmetrics.registerFont(TTFont('Fixture', str(regular)))
            return 'Fixture'
    raise RuntimeError('Test requires Arial or DejaVu Sans with Vietnamese glyphs')


def test_running_header_footer_and_page_numbers_are_filtered(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.parser import parse_document
    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'running_hf.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    page_nums = ['Trang 1', '- 2 -', '3 / 5', '4', 'Page 5 of 5']
    for page_idx, page_num_label in enumerate(page_nums, start=1):
        c.setFont(font, 10)
        c.drawString(40, 770, 'Khoa Công Nghệ Thông Tin')
        c.setFont(font, 12)
        c.drawString(40, 500, f'Câu {page_idx}: Nội dung câu hỏi số {page_idx}?')
        c.drawString(40, 470, 'A. Phương án đúng')
        c.drawString(40, 440, 'B. Phương án sai')
        c.drawString(40, 410, 'Đáp án: A')
        c.setFont(font, 10)
        footer = (
            f'Giảng Viên: Lê Viết Thanh {page_idx}'
            if page_idx <= 3
            else f'Giảng Viên: Lê Viết Thanh {page_idx}/5'
        )
        c.drawString(40, 50, footer)
        c.drawString(280, 25, page_num_label)
        c.showPage()
    c.save()

    document = pdf.read_pdf(path, uuid4())
    texts = [''.join(r.text for r in b.runs).strip() for b in document.blocks]
    assert [b.order for b in document.blocks] == list(range(len(document.blocks)))
    assert not any('Khoa Công Nghệ Thông Tin' in t for t in texts)
    assert not any('Giảng Viên' in t for t in texts)
    for noise in page_nums:
        assert noise not in texts
    assert sum(1 for t in texts if t.startswith('Câu ')) == 5

    parsed = parse_document(document)
    assert len(parsed.questions) == 5
    for q in parsed.questions:
        stem_text = ''.join(r.text for r in q.stem)
        assert 'Khoa Công Nghệ Thông Tin' not in stem_text
        assert 'Giảng Viên' not in stem_text
        for ch in q.choices:
            choice_text = ''.join(r.text for r in ch.content)
            assert 'Khoa Công Nghệ Thông Tin' not in choice_text
            assert 'Giảng Viên' not in choice_text


def test_protected_question_choice_chapter_answer_at_page_edges_are_not_filtered(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'protected_edges.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    for page_idx in range(1, 6):
        c.setFont(font, 11)
        if page_idx == 1:
            c.drawString(40, 775, 'Chương 1: Mở đầu')
        if page_idx in (1, 3):
            c.drawString(40, 755, f'Câu {page_idx}: Nội dung sát mép trên')
        else:
            c.drawString(40, 755, '1. Câu hỏi đánh số sát mép trên')
        c.drawString(40, 55, 'A. Lựa chọn A sát mép dưới')
        c.drawString(40, 35, 'B. Lựa chọn B sát mép dưới')
        c.drawString(40, 15, 'Đáp án: A')
        c.showPage()
    c.save()

    document = pdf.read_pdf(path, uuid4())
    texts = [''.join(r.text for r in b.runs).strip() for b in document.blocks]
    assert [b.order for b in document.blocks] == list(range(len(document.blocks)))
    assert texts.count('Chương 1: Mở đầu') == 1
    assert 'Câu 1: Nội dung sát mép trên' in texts
    assert 'Câu 3: Nội dung sát mép trên' in texts
    assert texts.count('1. Câu hỏi đánh số sát mép trên') == 3
    assert texts.count('A. Lựa chọn A sát mép dưới') == 5
    assert texts.count('B. Lựa chọn B sát mép dưới') == 5
    assert texts.count('Đáp án: A') == 5


def _patch_tounicode(path: Path, mode: str) -> None:
    from pypdf import PdfReader, PdfWriter
    from pypdf.generic import DecodedStreamObject, NameObject

    reader = PdfReader(path)
    writer = PdfWriter()
    writer.append(reader)
    for fref in writer.pages[0]['/Resources']['/Font'].values():
        fobj = fref.get_object()
        if '/ToUnicode' not in fobj:
            continue
        if mode == 'cid':
            del fobj[NameObject('/ToUnicode')]
        else:
            stream = fobj['/ToUnicode'].get_object()
            data = stream.get_data().decode('latin1').replace('<0058>', f'<{mode}>')
            patched = DecodedStreamObject()
            patched.set_data(data.encode('latin1'))
            fobj[NameObject('/ToUnicode')] = writer._add_object(patched)
    with path.open('wb') as out:
        writer.write(out)


@pytest.mark.parametrize('mode', ['cid', 'E001', 'FFFD'])
def test_complex_math_detects_encoding_errors(tmp_path, mode):
    from reportlab.pdfgen.canvas import Canvas
    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / f'encoding_{mode}.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    c.setFont(font, 12)
    c.drawString(40, 720, '1. Tính ệ' if mode == 'cid' else '1. Tính X')
    c.drawString(40, 690, 'A. 1')
    c.drawString(40, 665, 'B. 2')
    c.save()
    _patch_tounicode(path, mode)

    doc_id = uuid4()
    document = pdf.read_pdf(path, doc_id)
    warnings = [w for w in document.warnings if w.code == 'pdf_complex_math_suspected']
    assert len(warnings) == (2 if mode == 'cid' else 1)
    for warning in warnings:
        assert warning.message == 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.'
        assert len(warning.source_refs) == 1
        ref = warning.source_refs[0]
        assert ref.document_id == doc_id
        assert ref.page == 1
        assert ref.bbox is not None and 50.0 <= ref.bbox[0] < ref.bbox[2] <= 600 and 0 <= ref.bbox[1] < ref.bbox[3] <= 800
        assert ref.block_ids


def test_complex_math_detects_superscript_subscript_and_stacked_fraction(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.parser import parse_document
    from app.imports.answers import resolve_inline_answers

    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'scripts_and_stack.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    # Question 1: inline superscript & subscript
    c.setFont(font, 12)
    c.drawString(40, 740, 'Câu 1: Tính giá trị x')
    c.setFont(font, 8)
    c.drawString(151, 745, '2')
    c.setFont(font, 12)
    c.drawString(159, 740, '+ a')
    c.setFont(font, 8)
    c.drawString(177, 737, 'n')
    c.setFont(font, 12)
    c.drawString(40, 710, 'A. 1')
    c.drawString(40, 690, 'B. 2')

    # Question 2: ordinary text without math
    c.drawString(40, 630, 'Câu 2: Thủ đô của Việt Nam là gì?')
    c.drawString(40, 605, 'A. Hà Nội')
    c.drawString(40, 585, 'B. Hải Phòng')

    # Question 3: stacked fraction (without bar) next to inline anchor
    c.drawString(40, 535, 'Câu 3: Tính giá trị biểu thức sau:')
    c.drawString(40, 505, 'A =')
    c.setFont(font, 10)
    c.drawString(68, 515, 'x + 1')
    c.drawString(68, 497, 'x - 1')
    c.setFont(font, 12)
    c.drawString(40, 465, 'A. 3')
    c.drawString(40, 445, 'B. 4')
    c.save()

    document = pdf.read_pdf(path, uuid4())
    warnings = [w for w in document.warnings if w.code == 'pdf_complex_math_suspected']
    assert len(warnings) == 2

    parsed = resolve_inline_answers(parse_document(document))
    assert len(parsed.questions) == 3
    q1, q2, q3 = parsed.questions
    assert {'pdf_complex_math_suspected', 'missing_answer'}.issubset({i.code for i in q1.issues})
    assert not any(i.code == 'pdf_complex_math_suspected' for i in q2.issues)
    assert {'pdf_complex_math_suspected', 'missing_answer'}.issubset({i.code for i in q3.issues})


def test_complex_math_detects_fraction_bar_and_radical_vectors(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.images.pdf import extract_pdf_images
    from app.imports.images.types import ImageLimits

    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'vectors.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    # Fraction bar between numerator and denominator
    c.setFont(font, 12)
    c.drawString(40, 720, 'Câu 1: Rút gọn P =')
    c.setFont(font, 10)
    c.drawString(155, 729, 'a + b')
    c.setStrokeColorRGB(0, 0, 0)
    c.line(152, 725, 188, 725)
    c.drawString(155, 713, 'a - b')
    c.setFont(font, 12)
    c.drawString(40, 680, 'A. 1')
    c.drawString(40, 660, 'B. 2')

    # Radical sign drawn with diagonal + horizontal overbar around text
    c.drawString(40, 560, 'Câu 2: Tính')
    c.line(110, 564, 114, 558)
    c.line(114, 558, 120, 574)
    c.line(120, 574, 154, 574)
    c.drawString(122, 560, 'x + 2')
    c.drawString(40, 530, 'A. 3')
    c.drawString(40, 510, 'B. 4')
    c.save()

    document = pdf.read_pdf(path, uuid4())
    warnings = [w for w in document.warnings if w.code == 'pdf_complex_math_suspected']
    assert len(warnings) == 2
    assert all(w.source_refs and w.source_refs[0].page == 1 and w.source_refs[0].bbox for w in warnings)

    extraction = extract_pdf_images(path, document, ImageLimits())
    assert extraction.pages == [{'page': 1, 'width': 600.0, 'height': 800.0}]
    math_issues = [i for i in extraction.issues if i.get('code') == 'pdf_complex_math_suspected']
    assert len(math_issues) == 2
    assert all(i['locator']['page'] == 1 and len(i['locator']['bbox']) == 4 for i in math_issues)
    math_occs = [o for o in extraction.occurrences if o.locator.part == 'math_expression']
    vector_occs = [o for o in extraction.occurrences if o.locator.part == 'vector']
    assert len(math_occs) == 2
    assert vector_occs == []
    assert [o.locator.source_key for o in math_occs] == ['p1:math:0', 'p1:math:1']
    assert all(o.png and not o.error_code and o.alt_hint == 'Công thức toán học' for o in math_occs)
    # Tight bbox covers P = (a+b)/(a-b) and √(x+2) without swallowing `Câu 1: Rút gọn` or `Câu 2: Tính`.
    assert math_occs[0].locator.bbox[0] > 115
    assert math_occs[1].locator.bbox[0] > 100


def test_safe_unicode_normalization_and_no_false_positives_on_normal_pdf(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'normal_vietnamese.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    # Colored bold heading
    c.setFillColorRGB(0.8, 0.1, 0.1)
    c.setFont(font, 15)
    c.drawString(40, 760, 'Chương 1: Kiến thức tiếng Việt tổng hợp')
    # Wide page divider rule
    c.setStrokeColorRGB(0.2, 0.2, 0.2)
    c.line(40, 745, 560, 745)
    # Normal body with special spaces, soft hyphen, Unicode minus, Vietnamese diacritics, en-dash
    c.setFillColorRGB(0, 0, 0)
    c.setFont(font, 12)
    c.drawString(40, 710, 'Câu 1: Giá\u00a0trị 5\u2009\u2212\u202f2 bằng bao\u00adnhiêu – chọn đáp án?')
    c.drawString(40, 680, 'A. Ba — đáp án đúng')
    # Answer underline under choice A right above choice B
    c.line(40, 678, 175, 678)
    c.drawString(40, 656, 'B. Bốn (lựa chọn sai)')
    # Normal table
    for x in (40, 160, 280):
        c.line(x, 540, x, 610)
    for y in (540, 575, 610):
        c.line(40, y, 280, y)
    c.drawString(50, 588, 'Câu')
    c.drawString(170, 588, 'Đáp án')
    c.drawString(50, 553, '1')
    c.drawString(170, 553, 'A')
    # Page number at bottom
    c.setFont(font, 10)
    c.drawString(280, 30, 'Trang 1 / 1')
    c.save()

    document = pdf.read_pdf(path, uuid4())
    assert not any(w.code == 'pdf_complex_math_suspected' for w in document.warnings)
    full_text = '\n'.join(''.join(r.text for r in b.runs) for b in document.blocks)
    assert 'Giá trị 5 - 2 bằng baonhiêu – chọn đáp án?' in full_text
    assert '\u00a0' not in full_text
    assert '\u2009' not in full_text
    assert '\u202f' not in full_text
    assert '\u00ad' not in full_text
    assert '\u2212' not in full_text
    assert '—' in full_text


def test_big_operators_limits_and_full_expression_expansion(tmp_path):
    import pdfplumber
    from reportlab.pdfgen.canvas import Canvas

    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'big_ops_and_full_expr.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    c.setFillColorRGB(0, 0, 0)
    c.setStrokeColorRGB(0, 0, 0)

    # Line 1: Integral with top-right / bottom-right limits + continuous expression + variable assignment.
    y1 = 740.0
    c.setFont(font, 12)
    c.drawString(40, y1, 'Câu 1. Tính tích phân xác định: I =')
    c.setFont(font, 18)
    c.drawString(236, y1 - 3, '∫')
    c.setFont(font, 8)
    c.drawString(245, y1 + 10, '1')
    c.drawString(245, y1 - 6, '0')
    c.setFont(font, 12)
    c.drawString(255, y1, '(3x')
    c.setFont(font, 8)
    c.drawString(273, y1 + 5, '2')
    c.setFont(font, 12)
    c.drawString(279, y1, '+ 2x)dx, suy ra kết quả.')

    # Line 2: Summation with centered limits above & below + function assignment f(x) = ...
    y2 = 660.0
    c.setFont(font, 12)
    c.drawString(40, y2, 'Câu 2. Cho f(x) =')
    c.setFont(font, 16)
    c.drawString(142, y2 - 2, '∑')
    c.setFont(font, 8)
    c.drawString(144, y2 + 12, 'n')
    c.drawString(138, y2 - 11, 'i=1')
    c.setFont(font, 12)
    c.drawString(158, y2, 'x')
    c.setFont(font, 8)
    c.drawString(165, y2 + 5, 'i')
    c.setFont(font, 12)
    c.drawString(173, y2, '+ sin(x) với x > 0.')

    # Line 3: lim with lower limit x → 0 and fraction.
    y3 = 580.0
    c.setFont(font, 12)
    c.drawString(40, y3, 'Câu 3. Tính L = lim')
    c.setFont(font, 8)
    c.drawString(132, y3 - 10, 'x→0')
    c.setFont(font, 10)
    c.drawString(158, y3 + 8, 'sin(x)')
    c.line(156, y3 + 4.5, 188, y3 + 4.5)
    c.drawString(169, y3 - 7, 'x')
    c.setFont(font, 12)
    c.drawString(192, y3, '= 1.')
    c.save()

    document = pdf.read_pdf(path, uuid4())
    warnings = [w for w in document.warnings if w.code == 'pdf_complex_math_suspected']
    assert len(warnings) == 3

    # Each question stays on a single block line (limits must NOT drift onto separate lines).
    block_texts = [''.join(r.text for r in b.runs).strip() for b in document.blocks]
    assert len(block_texts) == 3
    assert block_texts[0].startswith('Câu 1. Tính tích phân xác định:')
    assert block_texts[1].startswith('Câu 2. Cho f(x) =')
    assert block_texts[2].startswith('Câu 3. Tính L = lim')

    with pdfplumber.open(path) as doc_pdf:
        page_chars = doc_pdf.pages[0].dedupe_chars().chars

    def chars_in_bbox(bbox):
        bx0, by0, bx1, by1 = bbox
        return ''.join(
            ch['text'] for ch in page_chars
            if bx0 <= (float(ch['x0']) + float(ch['x1'])) / 2 <= bx1
            and by0 <= (float(ch['top']) + float(ch['bottom'])) / 2 <= by1
            and ch['text'].strip()
        )

    w1 = chars_in_bbox(warnings[0].source_refs[0].bbox)
    for must_have in ('I', '=', '∫', '1', '0', '(', '3', 'x', '2', '+', ')', 'dx'):
        assert must_have in w1, f'Missing {must_have!r} in {w1!r}'
    for forbidden in (':', 'định', ',', 'suy', 'ra'):
        assert forbidden not in w1, f'Unexpected {forbidden!r} in {w1!r}'

    w2 = chars_in_bbox(warnings[1].source_refs[0].bbox)
    for must_have in ('f', '(', 'x', ')', '=', '∑', 'n', 'i', '1', 'sin'):
        assert must_have in w2, f'Missing {must_have!r} in {w2!r}'
    for forbidden in ('Cho', 'với', 'Câu'):
        assert forbidden not in w2, f'Unexpected {forbidden!r} in {w2!r}'

    w3 = chars_in_bbox(warnings[2].source_refs[0].bbox)
    for must_have in ('L', '=', 'lim', '→', '0', 'sin', '1'):
        assert must_have in w3, f'Missing {must_have!r} in {w3!r}'
    for forbidden in ('Tính', '.', 'Câu'):
        assert forbidden not in w3, f'Unexpected {forbidden!r} in {w3!r}'


def _ensure_times_or_unicode_font() -> str:
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    if 'TimesFixture' in pdfmetrics.getRegisteredFontNames():
        return 'TimesFixture'
    for candidate in (
        Path('C:/Windows/Fonts/times.ttf'),
        Path('/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf'),
        Path('/Library/Fonts/Times New Roman.ttf'),
    ):
        if candidate.exists():
            pdfmetrics.registerFont(TTFont('TimesFixture', str(candidate)))
            return 'TimesFixture'
    return _ensure_unicode_font()


def test_times_word_latex_edges_for_cau1_prefix_and_cau2_differential(tmp_path):
    import pdfplumber
    from reportlab.pdfgen.canvas import Canvas

    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_times_or_unicode_font()
    path = tmp_path / 'cau1_cau2_edges.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    c.setFillColorRGB(0, 0, 0)
    c.setStrokeColorRGB(0, 0, 0)

    # Câu 1 in Times New Roman (space width == 0.25 * size) + Word/LaTeX gap between `A =` and fraction.
    y1 = 740.0
    c.setFont(font, 12)
    c.drawString(40, y1, 'Câu 1. Rút gọn biểu thức A =')
    # Place fraction 16pt to the right of `A =` (typical Word/LaTeX equation spacing).
    fx = 198.0
    c.setFont(font, 10)
    c.drawString(fx + 2, y1 + 9, 'x')
    c.setFont(font, 7)
    c.drawString(fx + 8, y1 + 13, '2')
    c.setFont(font, 10)
    c.drawString(fx + 13, y1 + 9, '- 1')
    c.line(fx, y1 + 4.5, fx + 34, y1 + 4.5)
    c.drawString(fx + 4, y1 - 7, 'x - 1')
    c.setFont(font, 12)
    c.drawString(fx + 40, y1, '+')
    rx = fx + 54
    c.line(rx, y1 + 4, rx + 3, y1 - 1)
    c.line(rx + 3, y1 - 1, rx + 8, y1 + 13)
    c.line(rx + 8, y1 + 13, rx + 34, y1 + 13)
    c.drawString(rx + 10, y1, '4x')
    c.setFont(font, 8)
    c.drawString(rx + 24, y1 + 5, '2')
    c.setFont(font, 12)
    c.drawString(rx + 38, y1, 'với x > 1.')

    # Câu 2 with thin space between `)` and split `d` + `x`, plus invisible times U+2062 and trailing Vietnamese word.
    y2 = 660.0
    c.setFont(font, 12)
    c.drawString(40, y2, 'Câu 2. Tính tích phân xác định: I =')
    c.setFont(font, 19)
    c.drawString(228, y2 - 4, '∫')
    c.setFont(font, 8)
    c.drawString(238, y2 + 10, '1')
    c.drawString(238, y2 - 6, '0')
    c.setFont(font, 12)
    c.drawString(248, y2, '(3x')
    c.setFont(font, 8)
    c.drawString(266, y2 + 5, '2')
    c.setFont(font, 12)
    c.drawString(272, y2, '+ 2x)\u2009\u2062')
    # Slightly separated `d` and `x`, followed by normal space and Vietnamese word `bằng`.
    c.drawString(306, y2, 'd')
    c.drawString(313.5, y2, 'x bằng 2.')
    c.save()

    document = pdf.read_pdf(path, uuid4())
    warnings = [w for w in document.warnings if w.code == 'pdf_complex_math_suspected']
    assert len(warnings) == 2

    with pdfplumber.open(path) as doc_pdf:
        page_chars = doc_pdf.pages[0].dedupe_chars().chars

    def chars_in_bbox(bbox):
        bx0, by0, bx1, by1 = bbox
        return ''.join(
            ch['text'] for ch in page_chars
            if bx0 <= (float(ch['x0']) + float(ch['x1'])) / 2 <= bx1
            and by0 <= (float(ch['top']) + float(ch['bottom'])) / 2 <= by1
            and ch['text'].strip()
        )

    w1 = chars_in_bbox(warnings[0].source_refs[0].bbox)
    for must_have in ('A', '=', 'x', '2', '-', '1', '+', '4'):
        assert must_have in w1, f'Câu 1 missing {must_have!r} in {w1!r}'
    for forbidden in ('thức', 'biểu', 'với', 'Câu'):
        assert forbidden not in w1, f'Câu 1 swallowed {forbidden!r} in {w1!r}'

    w2 = chars_in_bbox(warnings[1].source_refs[0].bbox)
    for must_have in ('I', '=', '∫', '1', '0', '(', '3', 'x', '2', '+', ')', 'd'):
        assert must_have in w2, f'Câu 2 missing {must_have!r} in {w2!r}'
    assert w2.endswith('dx'), f'Câu 2 must include trailing dx inside bbox, got {w2!r}'
    for forbidden in (':', 'định', 'xác', 'bằng', 'Câu'):
        assert forbidden not in w2, f'Câu 2 swallowed {forbidden!r} in {w2!r}'


def test_tall_brackets_systems_piecewise_and_matrices(tmp_path):
    import pdfplumber
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.images.pdf import extract_pdf_images
    from app.imports.images.types import ImageLimits

    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'tall_brackets.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    c.setFillColorRGB(0, 0, 0)
    c.setStrokeColorRGB(0, 0, 0)

    # 1) Câu 5: tall '{' glyph inline after 'là:' embracing 2 equation lines + choices A-B below.
    c.setFont(font, 12)
    c.drawString(40, 736, 'Câu 5. Nghiệm của hệ phương trình sau là:')
    c.setFont(font, 28)
    c.drawString(282, 728, '{')
    c.setFont(font, 12)
    c.drawString(296, 744, 'x + y = 5')
    c.drawString(296, 726, '2x - y = 1')
    c.drawString(40, 698, 'A. (x; y) = (2; 3)')
    c.drawString(200, 698, 'B. (x; y) = (3; 2)')

    # 2) Piecewise function with left-hand assignment `f(x) =` and medium `{` centered between 2 rows.
    c.setFont(font, 12)
    c.drawString(40, 640, 'Câu 6. Cho f(x) =')
    c.setFont(font, 14)
    c.drawString(142, 639, '{')
    c.setFont(font, 12)
    c.drawString(154, 650, 'x + 1, khi x > 0')
    c.drawString(154, 630, '2x - 1, khi x <= 0')
    c.drawString(40, 602, 'A. 1')

    # 3) Matrix with tall '[' and ']' and left prefix `M =`.
    c.setFont(font, 12)
    c.drawString(40, 540, 'Câu 7. Cho ma trận M =')
    c.setFont(font, 28)
    c.drawString(176, 532, '[')
    c.setFont(font, 12)
    c.drawString(190, 548, '1   2')
    c.drawString(190, 530, '3   4')
    c.setFont(font, 28)
    c.drawString(224, 532, ']')
    c.drawString(40, 502, 'A. -2')

    # 4) System drawn with a vector curly brace (curves/lines) on its own display block.
    c.setFont(font, 12)
    c.drawString(40, 456, 'Câu 8. Giải hệ phương trình:')
    p = c.beginPath()
    p.moveTo(64, 444)
    p.curveTo(58, 444, 58, 434, 54, 428)
    p.curveTo(58, 422, 58, 412, 64, 412)
    c.drawPath(p, stroke=1, fill=0)
    c.drawString(70, 434, 'x + y = 5')
    c.drawString(70, 416, '2x - y = 1')
    c.drawString(40, 386, 'A. (2; 3)')

    # 5) Negative guard: normal prose with parentheses and a lone vertical column divider line.
    c.drawString(40, 320, 'Câu 9. Chọn đáp án đúng (lựa chọn sai sẽ bị trừ điểm):')
    c.drawString(40, 296, 'A. Đáp án một (lựa chọn đúng)')
    c.drawString(40, 274, 'B. Đáp án hai (lựa chọn sai)')
    c.line(540, 260, 540, 340)
    c.save()

    document = pdf.read_pdf(path, uuid4())
    warnings = [w for w in document.warnings if w.code == 'pdf_complex_math_suspected']
    assert len(warnings) == 4

    with pdfplumber.open(path) as doc_pdf:
        page_chars = doc_pdf.pages[0].dedupe_chars().chars

    def chars_in_bbox(bbox):
        bx0, by0, bx1, by1 = bbox
        return ''.join(
            ch['text'] for ch in page_chars
            if bx0 <= (float(ch['x0']) + float(ch['x1'])) / 2 <= bx1
            and by0 <= (float(ch['top']) + float(ch['bottom'])) / 2 <= by1
            and ch['text'].strip()
        )

    w5 = chars_in_bbox(warnings[0].source_refs[0].bbox)
    for token in ('{', 'x+y=5', '2x-y=1'):
        assert token in w5, f'Câu 5 missing {token!r} in {w5!r}'
    for forbidden in ('là', ':', 'A.', '(2;3)'):
        assert forbidden not in w5, f'Câu 5 swallowed {forbidden!r} in {w5!r}'

    w6 = chars_in_bbox(warnings[1].source_refs[0].bbox)
    for token in ('f(x)=', '{', 'x+1', '2x-1'):
        assert token in w6, f'Câu 6 missing {token!r} in {w6!r}'
    for forbidden in ('Cho', 'Câu', 'A.'):
        assert forbidden not in w6, f'Câu 6 swallowed {forbidden!r} in {w6!r}'

    w7 = chars_in_bbox(warnings[2].source_refs[0].bbox)
    for token in ('M=', '[', '1', '2', '3', '4', ']'):
        assert token in w7, f'Câu 7 missing {token!r} in {w7!r}'
    for forbidden in ('trận', 'ma', 'Câu', 'A.'):
        assert forbidden not in w7, f'Câu 7 swallowed {forbidden!r} in {w7!r}'

    w8 = chars_in_bbox(warnings[3].source_refs[0].bbox)
    for token in ('x+y=5', '2x-y=1'):
        assert token in w8, f'Câu 8 missing {token!r} in {w8!r}'
    for forbidden in ('trình', ':', 'A.'):
        assert forbidden not in w8, f'Câu 8 swallowed {forbidden!r} in {w8!r}'

    # Vector brace must be absorbed into math_expression without creating a duplicate vector occurrence.
    extraction = extract_pdf_images(path, document, ImageLimits())
    math_occs = [o for o in extraction.occurrences if o.locator.part == 'math_expression']
    vector_occs = [o for o in extraction.occurrences if o.locator.part == 'vector']
    assert len(math_occs) == 4
    assert all(o.png and not o.error_code for o in math_occs)
    assert vector_occs == []


def test_symbol_bullet_pua_is_normalized_and_not_flagged_as_math(tmp_path):
    from reportlab.pdfgen.canvas import Canvas

    pdf = importlib.import_module('app.imports.readers.pdf')
    assert pdf._normalize_char_text('\uf0b7') == '•'
    assert pdf._is_encoding_error('\uf0b7') is False
    assert pdf._is_encoding_error('\uf0a7') is False
    assert pdf._is_encoding_error('\ue001') is True
    assert pdf._is_encoding_error('\ufffd') is True
    assert pdf._is_encoding_error('(cid:12)') is True

    font = _ensure_unicode_font()
    path = tmp_path / 'symbol_bullet.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    c.setFont(font, 12)
    c.drawString(40, 740, 'X File KHÔNG CÓ đáp án sẵn trong từng câu hỏi')
    c.drawString(40, 710, 'Câu 1: Nội dung lý thuyết?')
    c.drawString(40, 690, 'A. Một')
    c.drawString(40, 670, 'B. Hai')
    c.save()
    _patch_tounicode(path, 'F0B7')

    document = pdf.read_pdf(path, uuid4())
    assert not any(w.code == 'pdf_complex_math_suspected' for w in document.warnings)
    full_text = '\n'.join(''.join(r.text for r in b.runs) for b in document.blocks)
    assert '• File KHÔNG CÓ đáp án sẵn' in full_text
    assert '\uf0b7' not in full_text


def test_dates_blanks_and_underlined_prose_do_not_trigger_math_false_positives(tmp_path):
    from reportlab.pdfgen.canvas import Canvas

    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'prose_false_positive_guards.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    c.setFillColorRGB(0, 0, 0)
    c.setStrokeColorRGB(0, 0, 0)
    c.setFont(font, 14)

    # Stacked choices ending with parenthesized dates at aligned X positions.
    c.drawString(40, 730, 'Câu 1: Hiệp ước nào mở đầu?')
    c.drawString(40, 710, 'A. Hiệp ước Patơnốt (6/6/1884)')
    c.drawString(40, 692, 'B. Hiệp ước Nhâm Tuất (5/6/1862)')
    c.drawString(40, 674, 'C. Hiệp ước Giáp Tuất (15/3/1874)')
    c.drawString(40, 656, 'D. Hiệp ước Quý Mùi (25/8/1883)')

    # Stacked month/year choices.
    c.drawString(40, 616, 'Câu 2: Văn kiện nào ban hành trước?')
    c.drawString(40, 598, 'A. Cương lĩnh chính trị đầu tiên của Đảng (2/1930)')
    c.drawString(40, 580, 'B. Luận cương chính trị đầu tiên của Đảng (10/1930)')
    c.drawString(40, 562, 'C. Thư gửi các cấp đảng bộ (12-1930)')

    # Stacked fill-in-the-blank parentheses across lines.
    c.drawString(40, 520, 'Câu 3: Điền từ còn thiếu vào (_____)?')
    c.drawString(40, 502, 'Phù hợp với (_____) của Việt Nam và (_____) lịch sử')
    c.drawString(40, 484, '(Đảng Cộng sản Việt Nam (2011), Văn kiện Đại hội XI)')

    # Underlined Vietnamese prose ("không phải") directly above another prose line.
    c.drawString(40, 430, 'Câu 4: Ý nghĩa nào sau đây không phải của phong trào 1930 - 1931?')
    c.rect(225, 427.5, 68, 1.3, fill=1, stroke=0)
    c.drawString(40, 412, 'A. Là cuộc tập dượt đầu tiên chuẩn bị cho Tổng khởi nghĩa tháng Tám')
    c.drawString(40, 394, 'B. Khẳng định đường lối lãnh đạo đúng đắn của Đảng')
    c.save()

    document = pdf.read_pdf(path, uuid4())
    warnings = [w for w in document.warnings if w.code == 'pdf_complex_math_suspected']
    assert warnings == []


def test_parenthesized_year_at_page_midpoint_does_not_trigger_false_column_split(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.parser import parse_document

    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'year_midpoint.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    c.setFillColorRGB(0, 0, 0)
    c.setFont(font, 13)

    # Line 2 deliberately starts with "1965)" on the left and places "68)" right at/across mid=300
    # with zero gutter (simulating "(1965-1968)" in CĐA page 97).
    c.drawString(50, 720, 'Câu 273: Điểm giống nhau giữa chiến lược chiến tranh đặc biệt (1961-')
    left_part = '1965) và chiến tranh cục bộ (1965-19'
    right_part = '68) của Mỹ ở Việt Nam là gì?'
    left_w = c.stringWidth(left_part, font, 13)
    start_x = 300.0 - left_w  # puts "19" ending right at mid=300 and "68)" starting right at mid=300
    c.drawString(start_x, 700, left_part + right_part)
    c.drawString(50, 680, 'A. Phá hoại miền Bắc bằng không quân và hải quân hiện đại của Mỹ')
    c.drawString(50, 660, 'B. Đều là loại hình chiến tranh xâm lược thực dân mới của đế quốc Mỹ')
    c.drawString(50, 640, 'C. Đều mở rộng chiến tranh ra toàn cõi Đông Dương ngay từ ban đầu')
    c.drawString(50, 620, 'D. Đều sử dụng quân viễn chinh Mỹ làm lực lượng nòng cốt chủ yếu')

    c.drawString(50, 580, 'Câu 274: Chiến thắng nào mở đầu cao trào tìm Mỹ mà đánh trên chiến trường?')
    c.drawString(50, 560, 'A. Chiến thắng Ấp Bắc (1-1963) làm phá sản chiến thuật trực thăng vận')
    c.drawString(50, 540, 'B. Chiến thắng Bình Giã (12-1964) trên địa bàn miền Đông Nam Bộ')
    c.drawString(50, 520, 'C. Chiến thắng Vạn Tường (8-1965) tại tỉnh Quảng Ngãi miền Trung')
    c.drawString(50, 500, 'D. Chiến thắng Núi Thành (5-1965) mở đầu đánh Mỹ của quân dân ta')
    c.save()

    doc = pdf.read_pdf(path, uuid4())
    parsed = parse_document(doc)
    assert [q.source_number for q in parsed.questions] == ['273', '274']
    q273, q274 = parsed.questions
    assert '1965-1968' in ''.join(r.text for r in q273.stem)
    assert [len(q.choices) for q in parsed.questions] == [4, 4]
    q274_d = ''.join(r.text for r in q274.choices[3].content)
    assert 'Việt Nam là gì' not in q274_d
    assert 'Núi Thành' in q274_d


def test_pdf_detects_italic_and_preserves_run_boundaries(tmp_path):
    from reportlab.pdfgen.canvas import Canvas

    pdf = importlib.import_module('app.imports.readers.pdf')
    path = tmp_path / 'italic.pdf'
    c = Canvas(str(path))
    c.setFillColorRGB(0, 0, 0)
    c.setFont('Helvetica', 12)
    c.drawString(40, 750, 'Normal ')
    x1 = 40 + c.stringWidth('Normal ', 'Helvetica', 12)
    c.setFont('Helvetica-Oblique', 12)
    c.drawString(x1, 750, 'Oblique ')
    x2 = x1 + c.stringWidth('Oblique ', 'Helvetica-Oblique', 12)
    c.setFont('Helvetica-BoldOblique', 12)
    c.drawString(x2, 750, 'BoldOblique')
    c.setFont('Times-Italic', 12)
    c.drawString(40, 725, 'TimesItalic')
    c.save()

    doc = pdf.read_pdf(path, uuid4())
    runs = [r for b in doc.blocks for r in b.runs]
    normal = next(r for r in runs if 'Normal' in r.text)
    oblique = next(r for r in runs if 'Oblique' in r.text and 'Bold' not in r.text)
    bold_oblique = next(r for r in runs if 'BoldOblique' in r.text)
    times_italic = next(r for r in runs if 'TimesItalic' in r.text)

    assert normal.italic is False and normal.bold is False
    assert oblique.italic is True and oblique.bold is False
    assert bold_oblique.italic is True and bold_oblique.bold is True
    assert times_italic.italic is True and times_italic.bold is False
    assert 'Oblique' not in normal.text

    # Also verify slant keyword and adjacent run merging separation in _runs()
    synthetic_chars = [
        {'text': 'A', 'fontname': 'Custom-Regular', 'x0': 10.0, 'x1': 16.0, 'top': 10.0, 'bottom': 20.0, 'size': 12.0},
        {'text': 'B', 'fontname': 'Custom-Slant', 'x0': 16.0, 'x1': 22.0, 'top': 10.0, 'bottom': 20.0, 'size': 12.0},
        {'text': 'C', 'fontname': 'Custom-Slant', 'x0': 22.0, 'x1': 28.0, 'top': 10.0, 'bottom': 20.0, 'size': 12.0},
    ]
    merged = pdf._runs(synthetic_chars, [], [])
    assert [(r.text, r.italic) for r in merged] == [('A', False), ('BC', True)]


def test_filled_thin_rect_table_borders_produce_full_markdown_table(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.parser import parse_document

    pdf = importlib.import_module('app.imports.readers.pdf')
    path = tmp_path / 'filled_rect_table.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    c.setFillColorRGB(0, 0, 0)
    c.setFont('Helvetica', 12)
    c.drawString(50, 740, '1. Compare the following data:')

    # Header shading + 0.75pt filled (non-stroked) horizontal and vertical borders (Edge/Chrome/Word style).
    xs = [50, 180, 320]
    ys = [720, 690, 660, 630]
    c.setFillColorRGB(0.95, 0.95, 0.95)
    c.rect(xs[0], ys[1], xs[-1] - xs[0], ys[0] - ys[1], fill=1, stroke=0)
    c.setFillColorRGB(0, 0, 0)
    for y in ys:
        c.rect(xs[0], y, xs[-1] - xs[0], 0.75, fill=1, stroke=0)
    for x in xs:
        c.rect(x, ys[-1], 0.75, ys[0] - ys[-1] + 0.75, fill=1, stroke=0)

    rows_data = [('Year', 'Value'), ('2021', '120'), ('2022', '138')]
    for idx, (col1, col2) in enumerate(rows_data):
        text_y = ys[idx] - 20
        c.drawString(xs[0] + 10, text_y, col1)
        c.drawString(xs[1] + 10, text_y, col2)

    c.drawString(50, 595, 'A. 2021')
    c.drawString(50, 575, 'B. 2022')
    c.save()

    doc = pdf.read_pdf(path, uuid4())
    table_rows = [b for b in doc.blocks if b.kind == 'table_row']
    assert [b.cells for b in table_rows] == [['Year', 'Value'], ['2021', '120'], ['2022', '138']]

    parsed = parse_document(doc)
    assert len(parsed.questions) == 1
    stem_text = ''.join(r.text for r in parsed.questions[0].stem)
    md_lines = [ln for ln in stem_text.splitlines() if ln.strip().startswith('|')]
    assert md_lines == [
        '| Year | Value |',
        '| --- | --- |',
        '| 2021 | 120 |',
        '| 2022 | 138 |',
    ]


def test_baseline_underline_rect_detected_without_false_table_or_strikethrough(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.answers import resolve_inline_answers
    from app.imports.parser import parse_document

    pdf = importlib.import_module('app.imports.readers.pdf')
    path = tmp_path / 'baseline_underline_and_strike.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    c.setFillColorRGB(0, 0, 0)
    c.setFont('Times-Roman', 13)
    c.drawString(50, 740, '1. Which choice is correct?')

    # Choice A: strikethrough rect across middle of glyphs -> must NOT become underline.
    c.drawString(50, 710, 'A. Struck choice')
    c.rect(50, 714.5, 95, 0.8, fill=1, stroke=0)

    # Choice B: bold + 0.8pt filled underline rect right under baseline (higher than char['bottom'] - 2).
    c.setFont('Times-Bold', 13)
    c.drawString(50, 680, 'B. Correct choice')
    c.rect(50, 678.5, 105, 0.8, fill=1, stroke=0)
    c.save()

    doc = pdf.read_pdf(path, uuid4())
    assert not any(b.kind == 'table_row' for b in doc.blocks)

    runs_a = [r for b in doc.blocks for r in b.runs if 'Struck' in r.text]
    runs_b = [r for b in doc.blocks for r in b.runs if 'Correct' in r.text]
    assert runs_a and not any(r.underline for r in runs_a)
    assert runs_b and all(r.bold and r.underline for r in runs_b)

    resolved = resolve_inline_answers(parse_document(doc))
    q = resolved.questions[0]
    assert q.correct_choice_id == q.choices[1].id

    # Direct boundary check in _runs(): Times New Roman 13pt metrics (bottom=341.06, baseline=338.33).
    char = {
        'text': 'B', 'fontname': 'TimesNewRomanPS-BoldMT',
        'x0': 50.0, 'x1': 59.0, 'top': 328.06, 'bottom': 341.06, 'size': 13.0,
    }
    near_baseline_ul = [{'x0': 49.0, 'x1': 65.0, 'top': 339.0, 'bottom': 339.8}]
    strikethrough_edge = [{'x0': 49.0, 'x1': 65.0, 'top': 334.5, 'bottom': 335.3}]
    assert pdf._runs([char], near_baseline_ul, [])[0].underline is True
    assert pdf._runs([char], strikethrough_edge, [])[0].underline is False


def test_raster_background_yellow_highlight_resolves_highlight_answer(tmp_path):
    from PIL import ImageDraw
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.answers import resolve_inline_answers
    from app.imports.parser import parse_document

    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()

    # Full-page raster background (JPEG) with a yellow highlight strip behind choice B.
    page_w, page_h = 600, 800
    bg = Image.new('RGB', (page_w, page_h), (255, 255, 255))
    draw = ImageDraw.Draw(bg)
    # ReportLab y=640 -> top-left y = 800 - 640 = 160; paint yellow highlight band around choice B.
    draw.rectangle([45, 144, 340, 166], fill=(255, 255, 0))
    bg_buf = BytesIO()
    bg.save(bg_buf, format='JPEG', quality=85)
    bg_buf.seek(0)

    path = tmp_path / 'raster_bg_highlight.pdf'
    c = Canvas(str(path), pagesize=(page_w, page_h))
    c.drawImage(ImageReader(bg_buf), 0, 0, width=page_w, height=page_h)
    c.setFont(font, 12)
    c.setFillColorRGB(0.75, 0, 0)  # Dark red text on white must NOT trigger raster highlight.
    c.drawString(50, 700, 'Câu 1: Phần mềm độc hại tiếng Anh là gì?')
    c.setFillColorRGB(0, 0, 0)
    c.drawString(50, 670, 'A. Antivirus')
    c.drawString(50, 640, 'B. Malware (Phần mềm độc hại)')
    c.drawString(50, 610, 'C. Operating System')
    c.drawString(50, 580, 'D. Web Browser')
    c.save()

    doc = pdf.read_pdf(path, uuid4())
    runs_stem = [r for b in doc.blocks for r in b.runs if 'Phần mềm độc hại tiếng Anh' in r.text]
    runs_a = [r for b in doc.blocks for r in b.runs if 'Antivirus' in r.text]
    runs_b = [r for b in doc.blocks for r in b.runs if 'Malware' in r.text]
    runs_c = [r for b in doc.blocks for r in b.runs if 'Operating' in r.text]
    assert runs_stem and not any(r.highlight for r in runs_stem)
    assert runs_a and not any(r.highlight for r in runs_a)
    assert runs_c and not any(r.highlight for r in runs_c)
    assert runs_b and all(r.highlight == '#FFFF00' for r in runs_b)

    resolved = resolve_inline_answers(parse_document(doc))
    assert len(resolved.questions) == 1
    q = resolved.questions[0]
    assert q.correct_choice_id == q.choices[1].id
    assert [e.code for e in q.answer_evidence] == ['highlight_answer']


def test_running_edge_footer_with_chapter_range_is_filtered_without_fake_chapters(tmp_path):
    from reportlab.pdfgen.canvas import Canvas
    from app.imports.parser import parse_document

    pdf = importlib.import_module('app.imports.readers.pdf')
    font = _ensure_unicode_font()
    path = tmp_path / 'running_chapter_footer.pdf'
    c = Canvas(str(path), pagesize=(600, 800))
    footer = 'Bộ câu hỏi ôn tập Chương 1–5 • Không kèm đáp án'
    running_hdr = 'Phần I: Ôn tập tổng hợp'
    for page_idx in range(1, 5):
        c.setFont(font, 11)
        if page_idx == 1:
            c.drawString(40, 740, 'CHƯƠNG 1: GIỚI THIỆU')
        elif page_idx == 3:
            c.drawString(40, 740, 'CHƯƠNG 2: RỦI RO')
        if page_idx >= 2:
            c.setFont(font, 9)
            c.drawString(40, 775, running_hdr)
        c.setFont(font, 11)
        if page_idx == 2:
            c.drawString(40, 750, 'Câu 2: Nội dung sát biên trên?')
        else:
            c.drawString(40, 620, f'Câu {page_idx}: Nội dung câu hỏi {page_idx}?')
        c.drawString(40, 590, 'A. Một')
        c.drawString(40, 560, 'B. Hai')
        if page_idx == 1:
            c.drawString(40, 75, 'Lời giải: Giải thích sát biên dưới.')
        c.setFont(font, 9)
        c.drawString(40, 40, footer)
        c.showPage()
    c.save()

    doc = pdf.read_pdf(path, uuid4())
    texts = [''.join(r.text for r in b.runs).strip() for b in doc.blocks]
    assert footer not in texts
    assert running_hdr not in texts
    assert 'Câu 2: Nội dung sát biên trên?' in texts
    assert 'Lời giải: Giải thích sát biên dưới.' in texts

    parsed = parse_document(doc)
    assert [ch.title for ch in parsed.chapters] == ['CHƯƠNG 1: GIỚI THIỆU', 'CHƯƠNG 2: RỦI RO']
    assert len(parsed.questions) == 4
