"""Portable synthetic source fixtures. No files from users or Downloads."""
from io import BytesIO
from pathlib import Path
import json

from docx import Document
from PIL import Image, ImageDraw


def picture():
    image = Image.new('RGB', (160, 100), 'white')
    draw = ImageDraw.Draw(image)
    draw.rectangle((10, 10, 70, 90), outline='#16665d', width=3)
    draw.ellipse((90, 20, 150, 80), outline='#16665d', width=3)
    out = BytesIO()
    image.save(out, 'PNG')
    return out.getvalue()


def generate_import_images(destination: Path):
    destination.mkdir(parents=True, exist_ok=True)
    document = Document()
    document.sections[0].header.paragraphs[0].add_run().add_picture(BytesIO(picture()))
    for number in range(1, 13):
        p = document.add_paragraph(f'Câu {number}. Chọn hình phù hợp?')
        if number in (1, 2):
            p.add_run().add_picture(BytesIO(picture()))
        if number == 2:
            p.add_run().add_picture(BytesIO(picture()))
        if number == 3:
            table = document.add_table(rows=1, cols=4)
            for label, cell in zip('ABCD', table.rows[0].cells):
                cell.text = label + '.'
                cell.paragraphs[0].add_run().add_picture(BytesIO(picture()))
        else:
            for label in 'ABCD':
                p = document.add_paragraph(f'{label}. ' + ('' if number == 1 and label == 'A' else f'Lựa chọn {label}'))
                if number == 1 and label == 'A':
                    p.add_run().add_picture(BytesIO(picture()))
    document.save(destination / 'image-questions.docx')
    from reportlab.pdfgen import canvas
    from reportlab.lib.utils import ImageReader
    c = canvas.Canvas(str(destination / 'image-questions.pdf'), pagesize=(400, 500), invariant=1)
    for number in range(1, 13):
        c.drawString(20, 460, f'{number}. Select a figure?')
        c.drawImage(ImageReader(BytesIO(picture())), 80, 290, width=160, height=100, mask='auto')
        for i, label in enumerate('ABCD'):
            c.drawString(20, 250 - i * 25, f'{label}. Option {label}')
        if number == 12:
            c.rect(260, 290, 90, 100)
            c.drawString(270, 330, 'Chart')
        c.showPage()
    c.save()
    (destination / 'image-manifest.json').write_text(json.dumps({
        'docx': {'questions': 12, 'choices_per_question': 4, 'occurrences': 9,
                 'header_occurrences': 1, 'image_only_choices': 5},
        'pdf': {'questions': 12, 'choices_per_question': 4, 'raster_occurrences': 12, 'vector_regions': 1},
    }, indent=2), encoding='utf-8')


def generate_no_image_suite(destination: Path):
    """Eleven sources per format, ten question documents, 73 questions and answer modes."""
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas
    destination.mkdir(parents=True, exist_ok=True)
    fonts = [Path('C:/Windows/Fonts/arial.ttf'), Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'), Path('/Library/Fonts/Arial.ttf')]
    font = next((p for p in fonts if p.exists()), None)
    if font is None:
        raise RuntimeError('Synthetic Vietnamese PDFs need Arial or DejaVu Sans')
    pdfmetrics.registerFont(TTFont('NoImageFixture', str(font)))
    specs = [(f'{i:02d}_mode', 8 if i == 2 else 6) for i in range(1, 8)] + [('08A_questions', 6), ('08B_keys', 0), ('09_multiline', 6), ('10_combined', 17)]
    manifest = []
    for name, count in specs:
        mode = int(name[:2]) if name[:2].isdigit() else 0
        content, counts = [], []
        groups = [4, 4, 3, 3, 3] if mode == 10 else ([3, 3] if mode in (4, 5, 6, 7, 8) and count else [count])
        number, keys = 0, 0
        if name == '08B_keys':
            content.append(('text', 'Đáp án', False))
            content.extend(('text', f'{n}. B', False) for n in range(1, 7))
            keys = 6
        else:
            for chapter_index, size in enumerate(groups, 1):
                if len(groups) > 1:
                    content.append(('text', f'Chương {chapter_index}. Nội dung', True))
                chapter_numbers = []
                for _ in range(size):
                    number += 1
                    chapter_numbers.append(number)
                    prefix = f'Câu {number}.' if mode != 2 else f'{number})'
                    content.append(('text', f'{prefix} Select correct option?', False))
                    if mode == 9:
                        content.append(('text', 'Additional multiline context.', False))
                    choice_count = [4, 4, 2, 3, 5, 4][number - 1] if mode == 9 else 4
                    counts.append(choice_count)
                    for label in 'ABCDE'[:choice_count]:
                        content.append(('text', f'{label}. Option {label} for item {number}', mode == 3 and label == 'B'))
                    if mode == 1 or (mode == 10 and number <= 4):
                        content.append(('text', 'Đáp án: B', False))
                if mode in (4, 5, 7, 10):
                    key_numbers = [n for n in chapter_numbers if mode != 10 or n > 4]
                    if key_numbers:
                        content.append(('text', f'Đáp án Chương {chapter_index}. Nội dung', True))
                        if mode == 4:
                            content.append(('table', [['Câu', *map(str, key_numbers)], ['Đáp án', *['B'] * len(key_numbers)]], False))
                        elif mode == 5:
                            content.append(('table', [['Câu', 'Đáp án', 'Giải thích'], *[[str(n), 'B', 'Reason'] for n in key_numbers]], False))
                        else:
                            content.extend(('text', f'{n}. B', False) for n in key_numbers)
                        keys += len(key_numbers)
            if mode == 6:
                content.append(('text', 'Đáp án', True))
                content.append(('table', [['Câu', *map(str, range(1, count + 1))], ['Đáp án', *['B'] * count]], False))
                keys = count
        doc = Document()
        c = canvas.Canvas(str(destination / f'{name}.pdf'), pagesize=(600, 800), invariant=1)
        y = 760
        def space(height):
            nonlocal y
            if y - height < 45:
                c.showPage(); y = 760
            c.setFont('NoImageFixture', 11)
        for kind, value, marked in content:
            if kind == 'text':
                p = doc.add_paragraph()
                run = p.add_run(value)
                run.bold = run.underline = marked
                if mode == 3 and marked:
                    from docx.enum.text import WD_COLOR_INDEX
                    run.font.highlight_color = WD_COLOR_INDEX.YELLOW
                space(19)
                if mode == 3 and marked:
                    c.setFillColorRGB(1, 1, 0)
                    c.rect(29, y - 3, pdfmetrics.stringWidth(value, 'NoImageFixture', 11) + 2, 15, fill=1, stroke=0)
                    c.setFillColorRGB(0, 0, 0)
                c.drawString(30, y, value)
                if marked:
                    c.line(30, y - 2, 30 + pdfmetrics.stringWidth(value, 'NoImageFixture', 11), y - 2)
                y -= 19
            else:
                table = doc.add_table(rows=len(value), cols=len(value[0]))
                space(len(value) * 24 + 10)
                width = min(125, 540 / len(value[0]))
                for ri, row in enumerate(value):
                    for ci, text in enumerate(row):
                        table.cell(ri, ci).text = text
                        c.rect(30 + ci * width, y - (ri + 1) * 24, width, 24)
                        c.drawString(34 + ci * width, y - ri * 24 - 16, text)
                y -= len(value) * 24 + 10
        doc.save(destination / f'{name}.docx')
        c.save()
        manifest.append({'name': name, 'questions': count, 'key_entries': keys, 'choice_counts': counts})
    (destination / 'no-image-manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    return manifest
