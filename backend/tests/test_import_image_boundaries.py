from io import BytesIO
from uuid import uuid4

from docx import Document
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader

from app.imports.readers.docx import read_docx
from app.imports.readers.pdf import read_pdf
from app.imports.parser import parse_document
from app.imports.images.pdf import extract_pdf_images, exclude_figure_text
from app.imports.images.types import ImageLimits
from test_import_image_docx import png


def test_docx_two_questions_in_adjacent_image_cells(tmp_path):
    d = Document()
    table = d.add_table(rows=1, cols=2)
    for n, cell in enumerate(table.rows[0].cells, 1):
        cell.text = f'Câu {n}. Chọn hình?'
        cell.add_paragraph().add_run().add_picture(BytesIO(png()))
        for label in 'ABCD':
            cell.add_paragraph(f'{label}. Nội dung')
    path = tmp_path / 'table.docx'
    d.save(path)
    parsed = parse_document(read_docx(path, uuid4()))
    assert [q.source_number for q in parsed.questions] == ['1', '2']
    assert [len(q.choices) for q in parsed.questions] == [4, 4]


def test_pdf_image_table_labels_and_partial_two_column_section(tmp_path):
    path = tmp_path / 'cells.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800))
    c.drawString(30, 760, '1. ' + 'Long heading ' * 5)
    for x in (30, 280, 530):
        c.line(x, 510, x, 700)
    for y in (510, 605, 700):
        c.line(30, y, 530, y)
    for label, x, y in [('A', 40, 680), ('B', 290, 680), ('C', 40, 585), ('D', 290, 585)]:
        c.drawString(x, y, label + '.')
        c.drawImage(ImageReader(BytesIO(png())), x + 40, y - 60, width=60, height=45)
    for x, n in [(30, 2), (315, 3)]:
        c.drawString(x, 450, f'{n}. Separate column?')
        c.drawImage(ImageReader(BytesIO(png())), x + 70, 380, width=60, height=45)
        for i, label in enumerate('ABCD'):
            c.drawString(x, 360 - i * 20, f'{label}. Option')
    c.drawString(30, 230, '4. ' + 'Long next heading ' * 4)
    for i, label in enumerate('ABCD'):
        c.drawString(30, 200 - i * 20, f'{label}. Option')
    c.save()
    doc = read_pdf(path, uuid4())
    images = extract_pdf_images(path, doc, ImageLimits())
    parsed = parse_document(exclude_figure_text(doc, images))
    assert [q.source_number for q in parsed.questions] == ['1', '2', '3', '4']
    assert all(len(q.choices) == 4 for q in parsed.questions)
    assert len(images.occurrences) == 6
    assert all(o.png for o in images.occurrences)
