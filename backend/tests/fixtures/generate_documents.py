"""Generate synthetic PDFs under the caller's temporary directory only."""
from pathlib import Path

from pypdf import PdfWriter
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas


def generate_documents(directory: Path) -> dict[str, Path]:
    directory.mkdir(parents=True, exist_ok=True)
    for regular, bold in [
        (Path('C:/Windows/Fonts/arial.ttf'), Path('C:/Windows/Fonts/arialbd.ttf')),
        (Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'), Path('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf')),
        (Path('/Library/Fonts/Arial.ttf'), Path('/Library/Fonts/Arial Bold.ttf')),
    ]:
        if regular.exists() and bold.exists():
            pdfmetrics.registerFont(TTFont('Fixture', str(regular)))
            pdfmetrics.registerFont(TTFont('Fixture-Bold', str(bold)))
            break
    else:
        raise RuntimeError('Fixture generation needs Arial or DejaVu Sans with Vietnamese glyphs')
    paths = {name: directory / f'{name}.pdf' for name in ('mixed', 'blank', 'scan', 'encrypted', 'corrupted')}
    c = Canvas(str(paths['mixed']), pagesize=(600, 800), invariant=1)

    def line(text, y, *, bold=False, color=(0, 0, 0), underline=False, highlight=None, annot=None, thin=False):
        font = 'Fixture-Bold' if bold else 'Fixture'
        width = pdfmetrics.stringWidth(text, font, 12)
        if highlight:
            c.setFillColorRGB(*highlight)
            c.rect(40, y - 3, width, 15, fill=1, stroke=0)
        c.setFillColorRGB(*color)
        c.setFont(font, 12)
        c.drawString(40, y, text)
        if underline:
            c.setStrokeColorRGB(0, 0, 0)
            if thin:
                c.rect(40, y - 2, width, .6, fill=1, stroke=0)
            else:
                c.line(40, y - 2, 40 + width, y - 2)
        if annot:
            c.highlightAnnotation('answer', Rect=(40, y - 3, 40 + width, y + 12), Color=annot)

    line('Chương 1. Kiểm thử', 760, bold=True, color=(1, 0, 0))
    line('Câu 1. Câu hỏi bắt đầu ở trang một', 720)
    c.showPage()
    line('và tiếp tục ở trang hai.', 760)
    line('A) Một     B) Hai', 730)
    line('C) Ba', 705, bold=True, underline=True)
    line('Giải thích: Nhắc tới Câu 2 và A. trong đoạn đầu.', 675)
    line('Đoạn tiếp theo vẫn là lời giải.', 645)
    c.showPage()
    line('Câu 2 được nhắc lại trong đoạn qua trang.', 760)
    line('A. là ký hiệu trong lời giải, không phải lựa chọn.', 730)
    line('Kết thúc lời giải nhiều đoạn.', 700)
    line('2) Câu có xung đột', 660)
    line('A. Được định dạng', 635, bold=True, underline=True, thin=True)
    line('B. Được chỉ rõ', 610)
    line('C. Khác', 585)
    line('Đáp án: B', 560)
    line('Bảng đáp án', 530, bold=True)
    for x in (40, 140, 240):
        c.line(x, 440, x, 510)
    for y in (440, 475, 510):
        c.line(40, y, 240, y)
    c.setFont('Fixture', 12)
    for x, y, text in [(50, 487, 'Câu'), (150, 487, 'Đáp án'), (50, 452, '1'), (150, 452, 'C')]:
        c.drawString(x, y, text)
    line('Phần II. Tô sáng', 390, bold=True, color=(1, 0, 0))
    line('Câu 1: Chọn màu nền', 360)
    line('(A) Vàng', 335, highlight=(1, 1, 0))
    line('(B) Không', 310)
    line('(C) Không', 285)
    line('(D) Không', 260)
    line('2. Chọn annotation', 225)
    line('A. Không', 200)
    line('B. Xanh', 175, annot=[0, 1, 0])
    line('C. Không', 150)
    line('D. Không', 125)
    line('E. Không', 100)
    c.save()
    c = Canvas(str(paths['blank']), pagesize=(600, 800), invariant=1)
    c.showPage()
    c.save()
    from PIL import Image
    from reportlab.lib.utils import ImageReader
    c = Canvas(str(paths['scan']), invariant=1)
    c.drawImage(ImageReader(Image.new('RGB', (80, 80), 'gray')), 40, 40, 300, 300)
    # A scan can include a ruled grid without any extractable characters.
    for x in (40, 140, 240):
        c.line(x, 400, x, 500)
    for y in (400, 450, 500):
        c.line(40, y, 240, y)
    c.save()
    writer = PdfWriter(clone_from=paths['mixed'])
    writer.encrypt('fixture-secret')
    writer.write(paths['encrypted'])
    paths['corrupted'].write_bytes(b'not a PDF')
    paths.update(generate_text_documents(directory))
    generate_question_images(directory)
    return paths


def generate_question_images(directory: Path):
    """Synthetic diagrams only; no photographs or private source material."""
    from PIL import Image, ImageDraw
    directory.mkdir(parents=True, exist_ok=True)
    for index, color in enumerate(('#176B54', '#3260A0')):
        image = Image.new('RGB', (800, 360), 'white')
        draw = ImageDraw.Draw(image)
        draw.line([(100, 180), (700, 180)], fill=color, width=6)
        for x, label in [(100, 'Node 1'), (400, 'Node 2'), (700, 'Node 3')]:
            draw.ellipse((x-40, 140, x+40, 220), fill='white', outline=color, width=5)
            draw.text((x-20, 240), label, fill='black')
        image.save(directory / f'diagram-{index}.png')


def generate_text_documents(directory: Path) -> dict[str, Path]:
    """Generate DOCX, Markdown and UTF-8 text reader fixtures in a temp directory."""
    from docx import Document

    directory.mkdir(parents=True, exist_ok=True)
    docx_path = directory / 'reader.docx'
    doc = Document()
    doc.add_paragraph('Câu 1. Câu hỏi?')
    doc.add_paragraph('A. Sai')
    doc.add_paragraph('B. Đúng')
    doc.add_paragraph('Đáp án: B')
    doc.add_paragraph('Đáp án')
    doc.add_paragraph('1. B')
    doc.save(docx_path)
    md_path = directory / 'reader.md'
    md_path.write_text('Câu 1. Câu hỏi?\n\nA. Sai\nB. **Đúng**\n\nĐáp án: B\n\nĐáp án\n1. B\n\n<script>alert(1)</script>', encoding='utf-8')
    txt_path = directory / 'reader.txt'
    txt_path.write_bytes('Câu 1. Câu hỏi?\r\n\r\nA. Sai\r\nB. Đúng\r\nĐáp án: B\r\nĐáp án\r\n1. B'.encode('utf-8-sig'))
    return {'docx': docx_path, 'md': md_path, 'txt': txt_path}
