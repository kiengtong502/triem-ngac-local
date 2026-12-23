"""Unit and integration tests for Word OMML -> LaTeX conversion in DOCX imports."""
from uuid import uuid4

from docx import Document
from docx.oxml import parse_xml

from app.imports.answers import resolve_inline_answers
from app.imports.parser import parse_document
from app.imports.readers.docx import read_docx
from app.imports.readers.omml import omml_to_latex

M_NS = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'
W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'


def _math(inner: str):
    return parse_xml(f'<m:oMath {M_NS} {W_NS}>{inner}</m:oMath>')


def _math_para(inner: str):
    return parse_xml(f'<m:oMathPara {M_NS} {W_NS}><m:oMath>{inner}</m:oMath></m:oMathPara>')


def _r(text: str) -> str:
    return f'<m:r><m:t>{text}</m:t></m:r>'


def test_omml_fractions_radicals_and_scripts():
    # Stacked fraction: \frac{x^{2}+1}{x-1}
    frac = _math(
        '<m:f>'
        '<m:num><m:sSup><m:e>' + _r('x') + '</m:e><m:sup>' + _r('2') + '</m:sup></m:sSup>' + _r('+1') + '</m:num>'
        '<m:den>' + _r('x-1') + '</m:den>'
        '</m:f>'
    )
    latex, unsupported = omml_to_latex(frac)
    assert unsupported == set()
    assert latex == r'\frac{x^{2}+1}{x-1}'

    # Binomial (noBar) and linear fraction
    binom = _math('<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>' + _r('n') + '</m:num><m:den>' + _r('k') + '</m:den></m:f>')
    assert omml_to_latex(binom) == (r'\binom{n}{k}', set())

    lin = _math('<m:f><m:fPr><m:type m:val="lin"/></m:fPr><m:num>' + _r('a') + '</m:num><m:den>' + _r('b') + '</m:den></m:f>')
    assert omml_to_latex(lin) == ('{a}/{b}', set())

    # Square root with degHide and nth root
    sqrt = _math('<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg>' + _r('2') + '</m:deg><m:e>' + _r('x+1') + '</m:e></m:rad>')
    assert omml_to_latex(sqrt) == (r'\sqrt{x+1}', set())

    nth = _math('<m:rad><m:deg>' + _r('3') + '</m:deg><m:e>' + _r('8x') + '</m:e></m:rad>')
    assert omml_to_latex(nth) == (r'\sqrt[3]{8x}', set())

    # Subscript, subSup, and pre-script
    sub_sup = _math('<m:sSubSup><m:e>' + _r('x') + '</m:e><m:sub>' + _r('i') + '</m:sub><m:sup>' + _r('2') + '</m:sup></m:sSubSup>')
    assert omml_to_latex(sub_sup) == ('x_{i}^{2}', set())

    pre = _math('<m:sPre><m:sub>' + _r('6') + '</m:sub><m:sup>' + _r('12') + '</m:sup><m:e>' + _r('C') + '</m:e></m:sPre>')
    assert omml_to_latex(pre) == ('{}^{12}_{6}C', set())


def test_omml_nary_integrals_sums_and_limits():
    # Definite integral (default chr is integral sign)
    integral = _math(
        '<m:nary>'
        '<m:sub>' + _r('0') + '</m:sub>'
        '<m:sup>' + _r('π') + '</m:sup>'
        '<m:e><m:func><m:fName>' + _r('sin') + '</m:fName><m:e>' + _r('x') + '</m:e></m:func>' + _r('dx') + '</m:e>'
        '</m:nary>'
    )
    latex, unsupported = omml_to_latex(integral)
    assert unsupported == set()
    assert latex == r'\int_{0}^{\pi} \sin xdx'

    # Indefinite integral with subHide/supHide
    indef = _math(
        '<m:nary>'
        '<m:naryPr><m:chr m:val="∫"/><m:subHide m:val="1"/><m:supHide m:val="1"/></m:naryPr>'
        '<m:sub>' + _r('a') + '</m:sub><m:sup>' + _r('b') + '</m:sup>'
        '<m:e>' + _r('f(x)dx') + '</m:e>'
        '</m:nary>'
    )
    assert omml_to_latex(indef) == (r'\int f(x)dx', set())

    # Summation
    sigma = _math(
        '<m:nary>'
        '<m:naryPr><m:chr m:val="∑"/></m:naryPr>'
        '<m:sub>' + _r('i=1') + '</m:sub>'
        '<m:sup>' + _r('n') + '</m:sup>'
        '<m:e><m:sSub><m:e>' + _r('a') + '</m:e><m:sub>' + _r('i') + '</m:sub></m:sSub></m:e>'
        '</m:nary>'
    )
    assert omml_to_latex(sigma) == (r'\sum_{i=1}^{n} a_{i}', set())

    # Limit: \lim_{x \to \infty} \frac{1}{x}
    lim = _math(
        '<m:func>'
        '<m:fName><m:limLow><m:e>' + _r('lim') + '</m:e><m:lim>' + _r('x→∞') + '</m:lim></m:limLow></m:fName>'
        '<m:e><m:f><m:num>' + _r('1') + '</m:num><m:den>' + _r('x') + '</m:den></m:f></m:e>'
        '</m:func>'
    )
    assert omml_to_latex(lim) == (r'\lim_{x\to\infty} \frac{1}{x}', set())

    # Upper limit (\overset) and custom operatorname
    upp = _math('<m:limUpp><m:e>' + _r('AB') + '</m:e><m:lim>' + _r('→') + '</m:lim></m:limUpp>')
    assert omml_to_latex(upp) == (r'\overset{\to}{AB}', set())

    op = _math('<m:func><m:fName>' + _r('sgn') + '</m:fName><m:e>' + _r('x') + '</m:e></m:func>')
    assert omml_to_latex(op) == (r'\operatorname{sgn} x', set())


def test_omml_matrices_cases_delimiters_and_accents():
    # Matrix inside parentheses
    matrix = _math(
        '<m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/></m:dPr><m:e>'
        '<m:m>'
        '<m:mr><m:e>' + _r('1') + '</m:e><m:e>' + _r('2') + '</m:e></m:mr>'
        '<m:mr><m:e>' + _r('3') + '</m:e><m:e>' + _r('4') + '</m:e></m:mr>'
        '</m:m>'
        '</m:e></m:d>'
    )
    assert omml_to_latex(matrix) == (r'\left(\begin{matrix}1 & 2 \\ 3 & 4\end{matrix}\right)', set())

    # System of equations via m:d with '{' and endChr="" wrapping m:eqArr -> \begin{cases}
    cases_eqarr = _math(
        '<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr><m:e>'
        '<m:eqArr>'
        '<m:e>' + _r('x+y=3') + '</m:e>'
        '<m:e>' + _r('2x-y=0') + '</m:e>'
        '</m:eqArr>'
        '</m:e></m:d>'
    )
    assert omml_to_latex(cases_eqarr) == (r'\begin{cases}x+y=3 \\ 2x-y=0\end{cases}', set())

    # System of equations via m:d wrapping 1-column matrix -> \begin{cases}
    cases_mat = _math(
        '<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr><m:e>'
        '<m:m>'
        '<m:mr><m:e>' + _r('x≥0') + '</m:e></m:mr>'
        '<m:mr><m:e>' + _r('x≠1') + '</m:e></m:mr>'
        '</m:m>'
        '</m:e></m:d>'
    )
    assert omml_to_latex(cases_mat) == (r'\begin{cases}x\ge0 \\ x\ne1\end{cases}', set())

    # Delimiter with sepChr
    pair = _math(
        '<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/><m:sepChr m:val=";"/></m:dPr>'
        '<m:e>' + _r('a') + '</m:e><m:e>' + _r('b') + '</m:e></m:d>'
    )
    assert omml_to_latex(pair) == (r'\left[a; b\right]', set())

    # Accents, bars, groupChr, unicode symbols
    acc_vec = _math('<m:acc><m:accPr><m:chr m:val="&#x20D7;"/></m:accPr><m:e>' + _r('AB') + '</m:e></m:acc>')
    assert omml_to_latex(acc_vec) == (r'\overrightarrow{AB}', set())

    acc_single_vec = _math('<m:acc><m:accPr><m:chr m:val="&#x20D7;"/></m:accPr><m:e>' + _r('u') + '</m:e></m:acc>')
    assert omml_to_latex(acc_single_vec) == (r'\vec{u}', set())

    bar_top = _math('<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>' + _r('z') + '</m:e></m:bar>')
    assert omml_to_latex(bar_top) == (r'\overline{z}', set())

    group_under = _math('<m:groupChr><m:groupChrPr><m:chr m:val="&#x23DF;"/><m:pos m:val="bot"/></m:groupChrPr><m:e>' + _r('a+b') + '</m:e></m:groupChr>')
    assert omml_to_latex(group_under) == (r'\underbrace{a+b}', set())

    greek = _math(_r('αx + Δ ≤ Ω'))
    assert omml_to_latex(greek) == (r'\alpha x + \Delta \le \Omega', set())


def test_docx_omml_end_to_end_questions_tables_and_warnings(tmp_path):
    path = tmp_path / 'math_exam.docx'
    doc = Document()

    # Question 1: inline math mixed with bold text in stem
    p1 = doc.add_paragraph()
    r1 = p1.add_run('Câu 1. Tính tích phân ')
    r1.bold = True
    p1._p.append(_math(
        '<m:nary><m:sub>' + _r('0') + '</m:sub><m:sup>' + _r('1') + '</m:sup>'
        '<m:e><m:f><m:num>' + _r('1') + '</m:num><m:den><m:rad><m:radPr><m:degHide/></m:radPr><m:e>'
        '<m:sSup><m:e>' + _r('x') + '</m:e><m:sup>' + _r('2') + '</m:sup></m:sSup>' + _r('+1')
        + '</m:e></m:rad></m:den></m:f>' + _r('dx') + '</m:e></m:nary>'
    ))
    p1.add_run(' bằng bao nhiêu?')

    # Standalone display equation paragraph ($$...$$)
    p_disp = doc.add_paragraph()
    p_disp._p.append(_math_para(
        '<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr><m:e>'
        '<m:eqArr><m:e>' + _r('x+y=2') + '</m:e><m:e>' + _r('x-y=0') + '</m:e></m:eqArr>'
        '</m:e></m:d>'
    ))

    # Choices A, B, C, D with inline formulas
    for label, num, den in [('A. ', '1', '2'), ('B. ', '3', '4'), ('C. ', '5', '6'), ('D. ', '7', '8')]:
        pc = doc.add_paragraph()
        pc.add_run(label)
        pc._p.append(_math('<m:f><m:num>' + _r(num) + '</m:num><m:den>' + _r(den) + '</m:den></m:f>'))

    doc.add_paragraph('Đáp án: B')

    # Table cell containing formula
    tbl = doc.add_table(rows=1, cols=2)
    tbl.rows[0].cells[0].text = 'Công thức'
    cell_p = tbl.rows[0].cells[1].paragraphs[0]
    cell_p.add_run('Giá trị ')
    cell_p._p.append(_math('<m:rad><m:deg>' + _r('3') + '</m:deg><m:e>' + _r('27') + '</m:e></m:rad>'))

    # Mixed oMathPara with regular text -> inline $...$
    p_mixed = doc.add_paragraph('Xem công thức ')
    p_mixed._p.append(_math_para(_r('a+b=c')))

    doc.save(path)

    extracted = read_docx(path, uuid4())
    # Clean conversion should NOT emit docx_unsupported_equation
    assert not any(w.code == 'docx_unsupported_equation' for w in extracted.warnings)

    # Verify ordering and style preservation in stem
    stem_block = extracted.blocks[0]
    assert stem_block.runs[0].text == 'Câu 1. Tính tích phân '
    assert stem_block.runs[0].bold is True
    assert stem_block.runs[1].text == r'$\int_{0}^{1} \frac{1}{\sqrt{x^{2}+1}}dx$'
    assert stem_block.runs[2].text == ' bằng bao nhiêu?'

    # Verify standalone oMathPara wrapped in $$...$$
    assert extracted.blocks[1].runs[0].text == r'$$\begin{cases}x+y=2 \\ x-y=0\end{cases}$$'

    # Verify table cell preserves formula
    table_block = next(b for b in extracted.blocks if b.kind == 'table_row')
    assert table_block.cells == ['Công thức', r'Giá trị $\sqrt[3]{27}$']

    # Verify mixed oMathPara wrapped in inline $...$
    mixed_block = extracted.blocks[-1]
    assert [r.text for r in mixed_block.runs] == ['Xem công thức ', '$a+b=c$']

    # Verify end-to-end parser + answer resolution still works cleanly
    parsed = resolve_inline_answers(parse_document(extracted))
    assert len(parsed.questions) == 1
    q = parsed.questions[0]
    assert len(q.choices) == 4
    assert ''.join(r.text for r in q.choices[1].content) == r'$\frac{3}{4}$'
    assert q.correct_choice_id == q.choices[1].id


def test_docx_omml_warns_on_unsupported_tag_and_empty_omath(tmp_path):
    path = tmp_path / 'unsupported_omml.docx'
    doc = Document()

    p_unknown = doc.add_paragraph('Biểu thức lạ: ')
    p_unknown._p.append(_math('<m:futureUnsupportedOp>' + _r('x') + '</m:futureUnsupportedOp>'))

    p_empty = doc.add_paragraph('Rỗng: ')
    p_empty._p.append(parse_xml(f'<m:oMath {M_NS}/>'))

    doc.save(path)

    extracted = read_docx(path, uuid4())
    eq_warnings = [w for w in extracted.warnings if w.code == 'docx_unsupported_equation']
    assert len(eq_warnings) == 2
    assert all(w.source_refs for w in eq_warnings)
    # Unsupported tag still preserves inner text fallback
    assert ''.join(r.text for r in extracted.blocks[0].runs) == 'Biểu thức lạ: $x$'


def test_docx_hyperlink_and_ins_runs_preserve_order_and_style(tmp_path):
    path = tmp_path / 'hyperlink_ins.docx'
    doc = Document()
    p = doc.add_paragraph()
    p._p.append(parse_xml(
        f'<w:ins {W_NS} w:id="1" w:author="a">'
        f'<w:r><w:rPr><w:b/></w:rPr><w:t>Theo </w:t></w:r>'
        f'</w:ins>'
    ))
    p._p.append(_math('<m:f><m:num>' + _r('1') + '</m:num><m:den>' + _r('2') + '</m:den></m:f>'))
    p._p.append(parse_xml(
        f'<w:hyperlink {W_NS}>'
        f'<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t> xem thêm</w:t></w:r>'
        f'</w:hyperlink>'
    ))
    doc.save(path)

    extracted = read_docx(path, uuid4())
    runs = extracted.blocks[0].runs
    assert [r.text for r in runs] == ['Theo ', r'$\frac{1}{2}$', ' xem thêm']
    assert runs[0].bold is True
    assert runs[2].underline is True
    assert not any(w.code == 'docx_unsupported_equation' for w in extracted.warnings)


def test_docx_omml_formula_touching_choice_after_unexplained_question(tmp_path):
    path = tmp_path / 'seven_questions_matrix_glued_choice.docx'
    doc = Document()

    for n in range(1, 5):
        doc.add_paragraph(f'Câu {n}. Tính giá trị câu {n}:')
        doc.add_paragraph('A. $1$')
        doc.add_paragraph('B. $2$')
        doc.add_paragraph('C. $3$')
        doc.add_paragraph('D. $4$')
        doc.add_paragraph('Đáp án: A')
        if n <= 3:
            doc.add_paragraph(f'Lời giải: Giải thích câu {n}.')

    # Question 5: no explanation after inline answer
    doc.add_paragraph('Câu 5. Nghiệm của hệ phương trình sau là:')
    p5_math = doc.add_paragraph()
    p5_math._p.append(_math_para(
        '<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr><m:e>'
        '<m:eqArr><m:e>' + _r('x+y=5') + '</m:e><m:e>' + _r('2x-y=1') + '</m:e></m:eqArr>'
        '</m:e></m:d>'
    ))
    doc.add_paragraph('A. $(x; y) = (2; 3)$')
    doc.add_paragraph('B. $(x; y) = (3; 2)$')
    doc.add_paragraph('C. $(x; y) = (1; 4)$')
    doc.add_paragraph('D. $(x; y) = (4; 1)$')
    doc.add_paragraph('Đáp án: A')

    # Question 6: matrix oMathPara immediately followed by "A. " and oMath "5" in the same paragraph
    doc.add_paragraph('Câu 6. Tính định thức của ma trận:')
    p6_matrix_and_a = doc.add_paragraph()
    p6_matrix_and_a._p.append(_math_para(
        _r('M=') +
        '<m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/></m:dPr><m:e>'
        '<m:m>'
        '<m:mr><m:e>' + _r('2') + '</m:e><m:e>' + _r('1') + '</m:e></m:mr>'
        '<m:mr><m:e>' + _r('3') + '</m:e><m:e>' + _r('4') + '</m:e></m:mr>'
        '</m:m>'
        '</m:e></m:d>'
    ))
    p6_matrix_and_a.add_run('A. ')
    p6_matrix_and_a._p.append(_math(_r('5')))
    for label, val in [('B. ', '8'), ('C. ', '11'), ('D. ', '-5')]:
        pc = doc.add_paragraph()
        pc.add_run(label)
        pc._p.append(_math(_r(val)))
    doc.add_paragraph('Đáp án: A')
    doc.add_paragraph('Lời giải: $det(M) = 2 \\cdot 4 - 1 \\cdot 3 = 5$.')

    # Question 7
    p7 = doc.add_paragraph('Câu 7. Tính giá trị căn bậc ba ')
    p7._p.append(_math('<m:rad><m:deg>' + _r('3') + '</m:deg><m:e>' + _r('27') + '</m:e></m:rad>'))
    p7.add_run('.')
    for label, val in [('A. ', '5'), ('B. ', '7'), ('C. ', '9'), ('D. ', '11')]:
        pc = doc.add_paragraph()
        pc.add_run(label)
        pc._p.append(_math(_r(val)))
    doc.add_paragraph('Đáp án: B')

    doc.save(path)

    extracted = read_docx(path, uuid4())
    parsed = resolve_inline_answers(parse_document(extracted))

    assert len(parsed.questions) == 7
    assert [q.source_number for q in parsed.questions] == ['1', '2', '3', '4', '5', '6', '7']
    assert [len(q.choices) for q in parsed.questions] == [4, 4, 4, 4, 4, 4, 4]

    q5 = parsed.questions[4]
    assert ''.join(r.text for r in q5.explanation) == ''
    assert q5.correct_choice_id == q5.choices[0].id

    q6 = parsed.questions[5]
    assert r'$M=\left(\begin{matrix}2 & 1 \\ 3 & 4\end{matrix}\right)$' in ''.join(r.text for r in q6.stem)
    assert [''.join(r.text for r in c.content) for c in q6.choices] == ['$5$', '$8$', '$11$', '$-5$']
    assert q6.correct_choice_id == q6.choices[0].id
    assert '$det(M) = 2 \\cdot 4 - 1 \\cdot 3 = 5$.' in ''.join(r.text for r in q6.explanation)


def test_docx_soft_breaks_and_parser_glued_formula_choice(tmp_path):
    from app.imports.schemas import ExtractedDocument, SourceBlock, SourceRef, TextRun

    # Soft line breaks (<w:br/> inside w:r and <w:cr/> in w:p) are preserved as '\n'
    path = tmp_path / 'soft_breaks.docx'
    doc = Document()
    p = doc.add_paragraph()
    p._p.append(parse_xml(f'<w:r {W_NS}><w:t>Câu 1. Tính </w:t></w:r>'))
    p._p.append(_math(_r('x+1')))
    p._p.append(parse_xml(f'<w:r {W_NS}><w:br/><w:t>A) 1</w:t></w:r>'))
    p._p.append(parse_xml(f'<w:cr {W_NS}/>'))
    p._p.append(parse_xml(f'<w:r {W_NS}><w:t>B) 2</w:t></w:r>'))
    doc.save(path)

    parsed_docx = parse_document(read_docx(path, uuid4()))
    assert len(parsed_docx.questions) == 1
    assert ''.join(r.text for r in parsed_docx.questions[0].stem) == 'Tính $x+1$'
    assert [''.join(r.text for r in c.content) for c in parsed_docx.questions[0].choices] == ['1', '2']

    # Direct parser handling when raw block has formula glued to "A." without newline
    doc_id = uuid4()
    lines = [
        'Câu 5. Hệ phương trình:',
        'A. $(2; 3)$',
        'B. $(3; 2)$',
        'Đáp án: A',
        'Câu 6. Tính định thức của ma trận:',
        r'$M=\left(\begin{matrix}2 & 1 \\ 3 & 4\end{matrix}\right)$A. $5$',
        'B. $8$',
        'C. $11$',
        'D. $-5$',
        'Đáp án: A',
        'Lời giải: $det(M) = 5$.',
    ]
    extracted = ExtractedDocument(
        document_id=doc_id,
        suggested_title='Glued',
        warnings=[],
        blocks=[
            SourceBlock(
                id=f'b{i}',
                order=i,
                kind='paragraph',
                runs=[TextRun(text=line)],
                source=SourceRef(document_id=doc_id, block_ids=[f'b{i}']),
            )
            for i, line in enumerate(lines)
        ],
    )
    parsed = resolve_inline_answers(parse_document(extracted))
    assert [q.source_number for q in parsed.questions] == ['5', '6']
    assert ''.join(r.text for r in parsed.questions[0].explanation) == ''
    assert [''.join(r.text for r in c.content) for c in parsed.questions[1].choices] == ['$5$', '$8$', '$11$', '$-5$']
    assert ''.join(r.text for r in parsed.questions[1].explanation) == '$det(M) = 5$.'
