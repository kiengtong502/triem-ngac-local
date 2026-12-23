from pathlib import Path
from zipfile import ZipFile
import posixpath
import xml.etree.ElementTree as ET

from .types import ExtractedImage, ImageExtractionResult, ImageLimits, ImageLocator
from .normalize import normalize_image, ImageError

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
V = '{urn:schemas-microsoft-com:vml}'
WP = '{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}'


def anchors_for_element(element, block_id, path, part='word/document.xml'):
    anchors, offset = [], 0

    def walk(node, location, cell=None, floating=False, hint=''):
        nonlocal offset
        if node.tag == W + 'tc':
            cell = location
        floating = floating or node.tag in (WP + 'anchor', W + 'txbxContent')
        props = next((n for n in node.iter() if n.tag == WP + 'docPr'), None)
        if props is not None:
            hint = props.get('descr', '')[:500]
        if node.tag == W + 't':
            offset += len(node.text or '')
        elif node.tag in (W + 'tab', W + 'br', W + 'cr'):
            offset += 1
        if node.tag in (A + 'blip', V + 'imagedata'):
            anchors.append(dict(source_key=f'{part}:{location}', kind='docx', block_ids=[block_id] if block_id else [],
                                offset=offset, cell_path=cell, part=part, floating=floating,
                                relationship=node.get(R + 'embed') or node.get(R + 'id'), alt_hint=hint))
        seen_paragraph = False
        for i, child in enumerate(node):
            if node.tag == W + 'tc' and child.tag == W + 'p':
                if seen_paragraph:
                    offset += 1
                seen_paragraph = True
            walk(child, f'{location}/{i}', cell, floating, hint)
        if node.tag == W + 'tc':
            offset += 1  # Reader separates cells with a tab.

    walk(element, path)
    return anchors


def extract_docx_images(path: Path, document, limits: ImageLimits) -> ImageExtractionResult:
    from app.imports.readers.docx import _validate
    _validate(path)
    result = ImageExtractionResult()
    total, hashes = 0, set()
    from hashlib import sha256
    with ZipFile(path) as package:
        anchors = list(document.anchors)
        for part in sorted(package.namelist()):
            if part.startswith(('word/header', 'word/footer')) and part.endswith('.xml'):
                anchors.extend(anchors_for_element(ET.fromstring(package.read(part)), None, 'root', part))
        for anchor in anchors:
            if len(result.occurrences) >= limits.max_occurrences:
                result.complete = False
                result.issues.append({'code': 'image_occurrence_limit', 'locator': anchor})
                break
            locator = ImageLocator(**{k: (tuple(v) if k == 'block_ids' else v) for k, v in anchor.items()
                                      if k in ImageLocator.__dataclass_fields__})
            try:
                part = anchor['part']
                relfile = posixpath.join(posixpath.dirname(part), '_rels', posixpath.basename(part) + '.rels')
                rels = ET.fromstring(package.read(relfile))
                rel = next(r for r in rels if r.get('Id') == anchor.get('relationship'))
                if rel.get('TargetMode', '').lower() == 'external':
                    raise ImageError('external_image')
                target = posixpath.normpath(posixpath.join(posixpath.dirname(part), rel.get('Target', '')))
                if not target.startswith('word/') or '\\' in target:
                    raise ImageError('invalid_image_path')
                if package.getinfo(target).file_size > limits.max_bytes:
                    raise ImageError('image_too_large')
                png, width, height = normalize_image(package.read(target), limits)
                digest = sha256(png).digest()
                if digest not in hashes:
                    if total + len(png) > limits.max_total_bytes:
                        raise ImageError('image_total_bytes_limit')
                    hashes.add(digest)
                    total += len(png)
                result.occurrences.append(ExtractedImage(locator, png, width, height, anchor.get('alt_hint', '')))
            except (KeyError, StopIteration, ET.ParseError, ImageError) as exc:
                code = exc.code if isinstance(exc, ImageError) else 'unreadable_image'
                result.occurrences.append(ExtractedImage(locator, error_code=code))
                result.issues.append({'code': code, 'locator': locator.to_dict()})
                result.complete = False
    return result
