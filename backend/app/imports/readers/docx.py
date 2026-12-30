"""DOCX reader with bounded package validation and OOXML style inheritance."""
from collections.abc import Callable
from pathlib import Path
import re
from uuid import UUID
from zipfile import BadZipFile, ZipFile
import xml.etree.ElementTree as ET

from docx import Document
from docx.oxml.ns import qn
from docx.text.run import Run

from app.imports.readers.omml import omml_to_latex
from app.imports.schemas import ExtractedDocument, Issue, SourceBlock, SourceRef, TextRun

LIMIT = 100 * 1024 * 1024
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
M = '{http://schemas.openxmlformats.org/officeDocument/2006/math}'
_CHOICE_PREFIX = re.compile(r'^[ \t]*(?:\([A-Z]\)|[A-Z][.)])(?:[ \t]+|$)', re.I)


def _validate(path):
    if path.suffix.lower() == '.doc':
        raise ValueError('Không hỗ trợ .doc cũ; hãy chuyển đổi sang .docx.')
    try:
        with ZipFile(path) as archive:
            if sum(item.file_size for item in archive.infolist()) > LIMIT:
                raise ValueError('DOCX vượt quá giới hạn giải nén 100 MiB.')
            for item in archive.infolist():
                if item.filename.endswith('.rels'):
                    root = ET.fromstring(archive.read(item))
                    if any(rel.attrib.get('TargetMode', '').lower() == 'external' for rel in root):
                        raise ValueError('DOCX chứa external relationship và đã bị từ chối.')
    except BadZipFile as exc:
        raise ValueError('Tệp DOCX không phải gói ZIP hợp lệ.') from exc


def _style_chain(style):
    while style is not None:
        yield style
        style = style.base_style


def _theme_colors(path):
    try:
        with ZipFile(path) as archive:
            root = ET.fromstring(archive.read('word/theme/theme1.xml'))
        scheme = root.find('.//{http://schemas.openxmlformats.org/drawingml/2006/main}clrScheme')
        return {node.tag.rsplit('}', 1)[-1]: next(iter(node)).get('val') or next(iter(node)).get('lastClr')
                for node in scheme} if scheme is not None else {}
    except (KeyError, BadZipFile, ET.ParseError):
        return {}


def _props(run, paragraph, doc, theme):
    chain = [run._r.rPr, run.style.element.rPr if run.style else None]
    chain.extend(style.element.rPr for style in _style_chain(paragraph.style) if style.element.rPr is not None)
    defaults = doc.styles.element.xpath('./w:docDefaults/w:rPrDefault/w:rPr')
    chain.extend(defaults)
    found = {}
    for prop in ('b', 'i', 'u', 'color', 'highlight', 'shd'):
        for node in chain:
            if node is None: continue
            el = node.find(qn('w:' + prop))
            if el is not None:
                if prop not in found: found[prop] = el
    color = None
    if found.get('color') is not None:
        val = found['color'].get(qn('w:val'))
        if not val:
            theme_name = found['color'].get(qn('w:themeColor'))
            val = theme.get(theme_name or '')
        if val and val != 'auto': color = '#' + val[-6:].upper()
    highlight = None
    if found.get('highlight') is not None:
        value = found['highlight'].get(qn('w:val'))
        if value not in (None, 'none', 'white', 'auto'): highlight = '#' + value.upper()
    shading = found.get('shd')
    if highlight is None and shading is not None:
        value = shading.get(qn('w:fill'))
        if value and value.lower() not in ('ffffff', 'auto'): highlight = '#' + value[-6:].upper()
    return dict(bold=found.get('b') is not None and found['b'].get(qn('w:val'), '1') not in ('0', 'false', 'off'),
                italic=found.get('i') is not None and found['i'].get(qn('w:val'), '1') not in ('0', 'false', 'off'),
                underline=found.get('u') is not None and found['u'].get(qn('w:val'), 'single') not in ('none', '0'),
                color=color, highlight=highlight)


def _extract_paragraph_runs(paragraph, doc, theme) -> tuple[list[TextRun], bool]:
    items: list[tuple[str, object]] = []
    has_unsupported_equation = False

    def walk(container):
        nonlocal has_unsupported_equation
        for child in container:
            tag = child.tag
            if tag == W + 'r':
                run = Run(child, paragraph)
                if run.text:
                    items.append(('text', TextRun(text=run.text, **_props(run, paragraph, doc, theme))))
            elif tag == W + 'cr' or (tag == W + 'br' and child.get(qn('w:type')) in (None, 'textWrapping')):
                items.append(('text', TextRun(text='\n')))
            elif tag in (W + 'hyperlink', W + 'ins', W + 'smartTag'):
                walk(child)
            elif tag == W + 'sdt':
                content = child.find(W + 'sdtContent')
                if content is not None:
                    walk(content)
            elif tag in (M + 'oMath', M + 'oMathPara'):
                latex, unsupported = omml_to_latex(child)
                if not latex or unsupported:
                    has_unsupported_equation = True
                if latex:
                    kind = 'display_math' if tag == M + 'oMathPara' else 'inline_math'
                    items.append((kind, latex))

    walk(paragraph._p)
    has_text = any(kind == 'text' and val.text.strip() for kind, val in items)
    math_count = sum(1 for kind, _ in items if kind in ('inline_math', 'display_math'))
    runs: list[TextRun] = []
    for idx, (kind, val) in enumerate(items):
        if kind == 'text':
            if idx > 0 and items[idx - 1][0] in ('inline_math', 'display_math') and not val.text.startswith(('\n', '\r')):
                ahead_parts = []
                for next_kind, next_val in items[idx:]:
                    if next_kind != 'text':
                        break
                    ahead_parts.append(next_val.text)
                ahead = ''.join(ahead_parts)
                if _CHOICE_PREFIX.match(ahead) and not re.match(r'^[ \t]*C\.\s*Mác\b', ahead, re.I):
                    runs.append(TextRun(text='\n'))
            runs.append(val)
        elif kind == 'display_math' and not has_text and math_count == 1:
            runs.append(TextRun(text=f'$${val}$$'))
        else:
            runs.append(TextRun(text=f'${val}$'))
    return runs, has_unsupported_equation


def _paragraph_runs(paragraph, doc, theme):
    return _extract_paragraph_runs(paragraph, doc, theme)[0]


def _cell_text_and_warnings(cell, doc, theme) -> tuple[str, bool]:
    lines: list[str] = []
    has_unsupported_equation = False
    for paragraph in cell.paragraphs:
        runs, eq_warn = _extract_paragraph_runs(paragraph, doc, theme)
        has_unsupported_equation = has_unsupported_equation or eq_warn
        lines.append(''.join(r.text for r in runs))
    return '\n'.join(lines), has_unsupported_equation


def read_docx(path: Path, document_id: UUID,
              on_unit: Callable[[list[SourceBlock]], None] | None = None) -> ExtractedDocument:
    _validate(path)
    document = Document(path)
    theme = _theme_colors(path)
    result = ExtractedDocument(document_id=document_id, suggested_title=path.stem, blocks=[], warnings=[])
    body = document.element.body
    from app.imports.images.docx import anchors_for_element
    for body_index, child in enumerate(body):
        kind = None
        runs = []
        cells = None
        has_unsupported_equation = False
        if child.tag == W + 'p':
            paragraph = next((p for p in document.paragraphs if p._p is child), None)
            if paragraph is None: continue
            runs, has_unsupported_equation = _extract_paragraph_runs(paragraph, document, theme)
            if not ''.join(r.text for r in runs).strip() and not any(x.tag in (W+'drawing', W+'pict', W+'txbxContent', M+'oMath', M+'oMathPara', W+'object') for x in child.iter()):
                continue
            kind = 'heading' if paragraph.style.name.startswith('Heading') else 'paragraph'
        elif child.tag == W + 'tbl':
            table = next((t for t in document.tables if t._tbl is child), None)
            if table is None: continue
            if any(n.tag in (W + 'drawing', W + 'pict') for n in child.iter()):
                seen = set()
                cell_blocks: dict[tuple[int, int], list[str]] = {}
                cell_anchors: dict[tuple[int, int], list[dict]] = {}
                for ri, row in enumerate(table.rows):
                    for ci, cell in enumerate(row.cells):
                        if cell._tc in seen:
                            continue
                        seen.add(cell._tc)
                        c_bids: list[str] = []
                        c_anchors: list[dict] = []
                        for pi, paragraph in enumerate(cell.paragraphs):
                            block_id = f'docx-b{len(result.blocks)}'
                            p_runs, eq_warn = _extract_paragraph_runs(paragraph, document, theme)
                            block = SourceBlock(id=block_id, order=len(result.blocks), kind='paragraph',
                                runs=p_runs,
                                source=SourceRef(document_id=document_id, block_ids=[block_id]))
                            result.blocks.append(block)
                            c_bids.append(block_id)
                            anchors = anchors_for_element(paragraph._p, block_id, f'body/{body_index}/row/{ri}/cell/{ci}/p/{pi}')
                            for anchor in anchors:
                                anchor['cell_path'] = f'body/{body_index}/row/{ri}/cell/{ci}'
                            result.anchors.extend(anchors)
                            c_anchors.extend(anchors)
                            if eq_warn:
                                result.warnings.append(Issue(code='docx_unsupported_equation',
                                    message='DOCX có công thức toán chưa được hỗ trợ.', source_refs=[block.source]))
                            if on_unit: on_unit([block])
                        cell_blocks[(ri, ci)] = c_bids
                        cell_anchors[(ri, ci)] = c_anchors
                        for ti, nested in enumerate(cell.tables):
                            result.anchors.extend(anchors_for_element(nested._tbl, None, f'body/{body_index}/row/{ri}/cell/{ci}/nested/{ti}'))
                            result.warnings.append(Issue(code='docx_nested_image_table', message='Hình trong bảng lồng cần chọn vị trí thủ công.'))
                for (ri, ci), c_anchors in cell_anchors.items():
                    if not c_anchors:
                        continue
                    c_bids = list(cell_blocks.get((ri, ci), ()))
                    adj_bids: list[str] = []
                    for adj_ri in (ri - 1, ri + 1):
                        if (adj_ri, ci) in cell_blocks and not cell_anchors.get((adj_ri, ci)):
                            adj_bids.extend(cell_blocks[(adj_ri, ci)])
                    for anchor in c_anchors:
                        anchor['cell_block_ids'] = c_bids
                        if adj_bids:
                            anchor['col_adjacent_block_ids'] = adj_bids
                continue
            for row_index, row in enumerate(table.rows):
                cells = []
                row_eq_warn = False
                for cell in row.cells:
                    cell_text, cell_eq_warn = _cell_text_and_warnings(cell, document, theme)
                    cells.append(cell_text)
                    row_eq_warn = row_eq_warn or cell_eq_warn
                runs = [TextRun(text='\t'.join(cells))]
                block_id = f'docx-b{len(result.blocks)}'
                block = SourceBlock(id=block_id, order=len(result.blocks), kind='table_row', cells=cells, runs=runs,
                                    source=SourceRef(document_id=document_id, block_ids=[block_id]))
                result.blocks.append(block)
                result.anchors.extend(anchors_for_element(row._tr, block_id, f'body/{body_index}/row/{row_index}'))
                if row_eq_warn:
                    result.warnings.append(Issue(code='docx_unsupported_equation',
                        message='DOCX có công thức toán chưa được hỗ trợ.', source_refs=[block.source]))
                if on_unit: on_unit([block])
            continue
        if kind is None: continue
        block_id = f'docx-b{len(result.blocks)}'
        block = SourceBlock(id=block_id, order=len(result.blocks), kind=kind, runs=runs,
                            source=SourceRef(document_id=document_id, block_ids=[block_id]))
        result.blocks.append(block)
        result.anchors.extend(anchors_for_element(child, block_id, f'body/{body_index}'))
        if on_unit: on_unit([block])
        codes = set()
        if has_unsupported_equation:
            codes.add(('docx_unsupported_equation', 'DOCX có công thức toán chưa được hỗ trợ.'))
        for el in child.iter():
            if el.tag == W+'txbxContent': codes.add(('docx_unsupported_textbox', 'DOCX có textbox chưa được hỗ trợ.'))
            elif el.tag in (W+'object', '{urn:schemas-microsoft-com:office:office}OLEObject'):
                codes.add(('docx_unsupported_embedded_object', 'DOCX có đối tượng nhúng chưa được hỗ trợ.'))
        for code, message in codes:
            result.warnings.append(Issue(code=code, message=message, source_refs=[block.source]))
    return result
