"""Readers for Markdown and UTF-8 plain text."""
from collections.abc import Callable
from pathlib import Path
from typing import Literal
from uuid import UUID

from markdown_it import MarkdownIt

from app.imports.schemas import ExtractedDocument, SourceBlock, SourceRef, TextRun


def _inline_runs(token, marker: str | None = None) -> list[TextRun]:
    runs: list[TextRun] = []
    styles = {'bold': False, 'italic': False, 'underline': False}
    if marker:
        runs.append(TextRun(text=marker))
    for child in token.children or []:
        if child.type == 'strong_open':
            styles['bold'] = True
        elif child.type == 'em_open':
            styles['italic'] = True
        elif child.type == 'strong_close':
            styles['bold'] = False
        elif child.type == 'em_close':
            styles['italic'] = False
        elif child.type in ('html_inline', 'text', 'code_inline', 'softbreak', 'hardbreak'):
            value = child.content if child.type not in ('softbreak', 'hardbreak') else '\n'
            if value:
                runs.append(TextRun(text=value, **styles))
    return runs


def _coalesce_runs(runs: list[TextRun]) -> list[TextRun]:
    merged: list[TextRun] = []
    for run in runs:
        if not run.text:
            continue
        if (merged
                and merged[-1].bold == run.bold
                and merged[-1].italic == run.italic
                and merged[-1].underline == run.underline
                and merged[-1].color == run.color
                and merged[-1].highlight == run.highlight):
            merged[-1] = merged[-1].model_copy(update={'text': merged[-1].text + run.text})
        else:
            merged.append(run)
    return merged


def read_plaintext(path: Path, document_id: UUID, format: Literal['md', 'txt'],
                   on_unit: Callable[[list[SourceBlock]], None] | None = None) -> ExtractedDocument:
    try:
        text = path.read_bytes().decode('utf-8-sig')
    except UnicodeDecodeError as exc:
        raise ValueError('Tệp không phải UTF-8 hợp lệ; hãy lưu lại dưới dạng UTF-8.') from exc
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    blocks: list[SourceBlock] = []

    def add(kind, runs, cells=None):
        if not ''.join(run.text for run in runs).strip():
            return
        block_id = f'text-b{len(blocks)}'
        block = SourceBlock(id=block_id, order=len(blocks), kind=kind, runs=runs,
                            cells=cells, source=SourceRef(document_id=document_id, block_ids=[block_id]))
        blocks.append(block)
        if on_unit:
            on_unit([block])

    if format == 'txt':
        for line in text.split('\n'):
            if line.strip():
                add('paragraph', [TextRun(text=line)])
    elif format == 'md':
        tokens = MarkdownIt('commonmark', {'html': True}).enable('table').parse(text)
        stack = []
        ordered_item = False
        item_number = 0
        in_table_row = False
        in_table_cell = False
        row_cells: list[str] = []
        row_cell_runs: list[list[TextRun]] = []
        cell_runs: list[TextRun] = []
        for token in tokens:
            if token.type == 'ordered_list_open':
                ordered_item = True
                item_number = int(token.attrGet('start') or 1)
            elif token.type == 'list_item_open' and ordered_item:
                stack.append(('item', f'{item_number}. '))
            elif token.type == 'list_item_close' and ordered_item:
                item_number += 1
                if stack and isinstance(stack[-1], tuple): stack.pop()
            elif token.type == 'ordered_list_close':
                ordered_item = False
            elif token.type == 'tr_open':
                in_table_row = True
                row_cells = []
                row_cell_runs = []
            elif token.type in ('th_open', 'td_open') and in_table_row:
                in_table_cell = True
                cell_runs = []
            elif token.type in ('th_close', 'td_close') and in_table_row:
                in_table_cell = False
                cleaned = [run.model_copy(update={'text': run.text.replace('\t', ' ')}) for run in cell_runs]
                row_cells.append(''.join(run.text for run in cleaned))
                row_cell_runs.append(cleaned)
            elif token.type == 'tr_close' and in_table_row:
                in_table_row = False
                row_runs: list[TextRun] = []
                for cell_index, runs_in_cell in enumerate(row_cell_runs):
                    if cell_index > 0:
                        row_runs.append(TextRun(text='\t'))
                    row_runs.extend(runs_in_cell)
                add('table_row', _coalesce_runs(row_runs), cells=row_cells)
            elif token.type == 'heading_open':
                stack.append('heading')
            elif token.type == 'paragraph_open':
                stack.append('paragraph')
            elif token.type == 'inline':
                if in_table_cell:
                    cell_runs.extend(_inline_runs(token))
                elif stack:
                    marker = next((entry[1] for entry in reversed(stack) if isinstance(entry, tuple)), None)
                    add(stack[-1], _inline_runs(token, marker))
            elif token.type in ('heading_close', 'paragraph_close') and stack:
                stack.pop()
            elif token.type == 'html_block':
                add('paragraph', [TextRun(text=token.content.rstrip('\n'))])
    else:
        raise ValueError("format phải là 'md' hoặc 'txt'")
    return ExtractedDocument(document_id=document_id, suggested_title=path.stem, blocks=blocks, warnings=[])
