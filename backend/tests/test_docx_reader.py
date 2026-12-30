from uuid import uuid4

import pytest

from app.imports.readers.docx import read_docx


def test_doc_extension_rejected(tmp_path):
    with pytest.raises(ValueError, match='docx'):
        read_docx(tmp_path / 'old.DOC', uuid4())


def test_docx_style_inheritance_and_table_order(tmp_path):
    from docx import Document
    from docx.enum.style import WD_STYLE_TYPE
    from docx.enum.text import WD_COLOR_INDEX
    from docx.shared import RGBColor
    path = tmp_path / 'sample.docx'
    document = Document()
    base = document.styles.add_style('InheritedBase', WD_STYLE_TYPE.PARAGRAPH)
    base.font.bold = True
    base.font.underline = True
    base.font.color.rgb = RGBColor(0x12, 0x34, 0xAB)
    derived = document.styles.add_style('InheritedChild', WD_STYLE_TYPE.PARAGRAPH)
    derived.base_style = base
    char_base = document.styles.add_style('CharacterBase', WD_STYLE_TYPE.CHARACTER)
    char_base.font.bold = True
    char_child = document.styles.add_style('CharacterChild', WD_STYLE_TYPE.CHARACTER)
    char_child.base_style = char_base
    p = document.add_paragraph('Câu 1. Chọn đúng?')
    p.style = derived
    marked = p.add_run(' marked')
    marked.style = char_child
    marked.font.highlight_color = WD_COLOR_INDEX.YELLOW
    document.add_paragraph('A. Sai')
    document.add_table(rows=1, cols=2).rows[0].cells[0].text = 'B. Đúng'
    document.add_paragraph('Đáp án: B')
    document.save(path)
    result = read_docx(path, uuid4())
    assert [b.kind for b in result.blocks] == ['paragraph', 'paragraph', 'table_row', 'paragraph']
    run = result.blocks[0].runs[0]
    assert run.bold is True and run.underline is True and run.color == '#1234AB'
    assert result.blocks[0].runs[1].bold is True
    assert result.blocks[0].runs[1].highlight is not None
    from app.imports.parser import parse_document
    from app.imports.answers import resolve_inline_answers
    parsed = resolve_inline_answers(parse_document(result))
    assert len(parsed.questions) == 1


def test_docx_answers_end_to_end(tmp_path):
    from docx import Document
    from app.imports.parser import parse_document
    from app.imports.answers import resolve_inline_answers
    path = tmp_path / 'answers.docx'
    document = Document()
    document.add_paragraph('Câu 1. Inline answer?')
    document.add_paragraph('A. Sai')
    document.add_paragraph('B. Đúng')
    document.add_paragraph('Đáp án: B')
    document.add_paragraph('Câu 2. Separate answer?')
    document.add_paragraph('A. Đúng')
    document.add_paragraph('B. Sai')
    document.add_paragraph('Đáp án')
    table = document.add_table(rows=2, cols=2)
    table.rows[0].cells[0].text, table.rows[0].cells[1].text = 'Câu', 'Đáp án'
    table.rows[1].cells[0].text, table.rows[1].cells[1].text = '2', 'A'
    document.save(path)
    parsed = resolve_inline_answers(parse_document(read_docx(path, uuid4())))
    assert len(parsed.questions) == 2
    assert parsed.questions[0].choices[1].id == parsed.questions[0].correct_choice_id
    assert [(a.source_number, a.choice_label) for a in parsed.answer_entries] == [('2', 'A')]


def test_external_relationship_and_zip_limits(tmp_path):
    from zipfile import ZIP_DEFLATED, ZipFile
    path = tmp_path / 'external.docx'
    with ZipFile(path, 'w', ZIP_DEFLATED) as z:
        z.writestr('word/_rels/document.xml.rels', '<Relationships><Relationship TargetMode="External" Target="https://example.com"/></Relationships>')
    with pytest.raises(ValueError):
        read_docx(path, uuid4())
    bomb = tmp_path / 'oversized.docx'
    with ZipFile(bomb, 'w', ZIP_DEFLATED) as z:
        with z.open('word/document.xml', 'w') as member:
            chunk = b'0' * (1024 * 1024)
            for _ in range(101):
                member.write(chunk)
    with ZipFile(bomb) as z:
        assert z.infolist()[0].file_size > 100 * 1024 * 1024
        assert bomb.stat().st_size < 1024 * 1024
    with pytest.raises(ValueError):
        read_docx(bomb, uuid4())


def test_unsupported_docx_objects_warn(tmp_path):
    from docx import Document
    path = tmp_path / 'unsupported.docx'
    document = Document()
    paragraph = document.add_paragraph('x')._p
    parse_xml = __import__('docx').oxml.parse_xml
    paragraph.append(parse_xml('<w:txbxContent xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'))
    paragraph.append(parse_xml('<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"/>'))
    paragraph.append(parse_xml('<w:object xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:o="urn:schemas-microsoft-com:office:office"><o:OLEObject/></w:object>'))
    document.save(path)
    result = read_docx(path, uuid4())
    warnings = {w.code: w for w in result.warnings}
    for code in ('docx_unsupported_textbox', 'docx_unsupported_equation', 'docx_unsupported_embedded_object'):
        assert code in warnings and warnings[code].source_refs


def test_docx_italic_inheritance_and_explicit_off(tmp_path):
    from docx import Document
    from docx.enum.style import WD_STYLE_TYPE
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    path = tmp_path / 'italic.docx'
    document = Document()
    italic_style = document.styles.add_style('ItalicParagraph', WD_STYLE_TYPE.PARAGRAPH)
    italic_style.font.italic = True

    p1 = document.add_paragraph(style=italic_style)
    p1.add_run('Inherited italic ')
    off_zero = p1.add_run('Explicit off zero ')
    off_zero.italic = False
    off_false = p1.add_run('Explicit off false ')
    el_false = OxmlElement('w:i')
    el_false.set(qn('w:val'), 'false')
    off_false._r.get_or_add_rPr().append(el_false)
    off_off = p1.add_run('Explicit off keyword')
    el_off = OxmlElement('w:i')
    el_off.set(qn('w:val'), 'off')
    off_off._r.get_or_add_rPr().append(el_off)

    p2 = document.add_paragraph()
    p2.add_run('Plain ')
    r_italic = p2.add_run('Direct italic ')
    r_italic.italic = True
    r_both = p2.add_run('Bold italic')
    r_both.bold = True
    r_both.italic = True

    document.save(path)
    result = read_docx(path, uuid4())

    runs_p1 = result.blocks[0].runs
    assert [(r.text, r.italic) for r in runs_p1] == [
        ('Inherited italic ', True),
        ('Explicit off zero ', False),
        ('Explicit off false ', False),
        ('Explicit off keyword', False),
    ]
    runs_p2 = result.blocks[1].runs
    assert [(r.text, r.bold, r.italic) for r in runs_p2] == [
        ('Plain ', False, False),
        ('Direct italic ', False, True),
        ('Bold italic', True, True),
    ]
