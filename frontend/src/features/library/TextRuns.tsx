import katex from 'katex';
import type { CSSProperties } from 'react';
import type { components } from '../../api/types';
import { InlineQuestionImage } from '../../components/QuestionImages';
import { parseInlineImageSegments } from './inlineImages';
import { parseMathSegments } from './mathParser';

export type TextRun = components['schemas']['TextRun'];
type ImageRef = components['schemas']['QuestionImageRef'];

export function runsToPlainText(runs: TextRun[] | undefined | null): string {
  if (!runs || runs.length === 0) return '';
  return runs.map((run) => run.text).join('');
}

export function plainTextToRuns(text: string): TextRun[] {
  if (!text) return [];
  return [{ text, bold: false, underline: false }];
}

function isDarkNeutral(color: string): boolean {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return false;
  const channels = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));
  const max = Math.max(...channels);
  return max <= 64 && max - Math.min(...channels) <= 24;
}

function normalizeColor(color: string | null | undefined): string | null {
  return color && !isDarkNeutral(color) ? color : null;
}

const LIGHT_NAMED_COLORS = new Set([
  'yellow',
  'cyan',
  'lime',
  'pink',
  'lightyellow',
  'lightgreen',
  'lightblue',
  'lightgray',
  'lightgrey',
  'silver',
  'white',
  'aqua',
  'beige',
  'ivory',
  'lavender',
  'moccasin',
  'wheat',
]);

function isLightBackground(color: string): boolean {
  const normalized = color.trim().toLowerCase();
  if (LIGHT_NAMED_COLORS.has(normalized)) return true;
  let r: number;
  let g: number;
  let b: number;
  if (/^#[0-9a-f]{6}$/.test(normalized)) {
    r = parseInt(normalized.slice(1, 3), 16);
    g = parseInt(normalized.slice(3, 5), 16);
    b = parseInt(normalized.slice(5, 7), 16);
  } else if (/^#[0-9a-f]{3}$/.test(normalized)) {
    r = parseInt(normalized[1] + normalized[1], 16);
    g = parseInt(normalized[2] + normalized[2], 16);
    b = parseInt(normalized[3] + normalized[3], 16);
  } else {
    return false;
  }
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance >= 0.55;
}

function normalizeHighlight(highlight: string | null | undefined): string | null {
  return highlight && highlight.toUpperCase() !== '#FFFFFF' ? highlight : null;
}

function hasSameFormat(a: TextRun, b: TextRun): boolean {
  return (
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    normalizeColor(a.color) === normalizeColor(b.color) &&
    normalizeHighlight(a.highlight) === normalizeHighlight(b.highlight)
  );
}

function coalesceRuns(runs: TextRun[]): TextRun[] {
  const merged: TextRun[] = [];
  for (const run of runs) {
    const prev = merged[merged.length - 1];
    if (prev && hasSameFormat(prev, run)) {
      prev.text += run.text;
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
}

function renderMathHtml(expr: string, displayMode: boolean): string | null {
  try {
    return katex.renderToString(expr, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      output: 'html',
    });
  } catch {
    return null;
  }
}

type ColumnAlign = 'left' | 'center' | 'right' | undefined;

type ContentBlock =
  | { type: 'text'; runs: TextRun[] }
  | { type: 'table'; aligns: ColumnAlign[]; header: TextRun[][]; rows: TextRun[][][] };

function splitRunsByNewline(runs: TextRun[]): TextRun[][] {
  const lines: TextRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split(/\r?\n/);
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([]);
      if (parts[i]) {
        lines[lines.length - 1].push({ ...run, text: parts[i] });
      }
    }
  }
  return lines;
}

function isBlankRuns(runs: TextRun[]): boolean {
  return runs.every((r) => !r.text.trim());
}

function trimCellRuns(runs: TextRun[]): TextRun[] {
  const copy = runs.map((r) => ({ ...r }));
  while (copy.length > 0) {
    const trimmed = copy[0].text.replace(/^\s+/, '');
    if (trimmed) {
      copy[0].text = trimmed;
      break;
    }
    copy.shift();
  }
  while (copy.length > 0) {
    const last = copy[copy.length - 1];
    const trimmed = last.text.replace(/\s+$/, '');
    if (trimmed) {
      last.text = trimmed;
      break;
    }
    copy.pop();
  }
  return coalesceRuns(copy);
}

function hasTrailingEscapedPipe(trimmed: string): boolean {
  if (!trimmed.endsWith('|')) return false;
  let backslashes = 0;
  for (let i = trimmed.length - 2; i >= 0 && trimmed[i] === '\\'; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function splitLineIntoCellRuns(line: TextRun[]): TextRun[][] | null {
  const plain = runsToPlainText(line);
  const trimmed = plain.trim();
  if (!trimmed.includes('|')) return null;

  const cells: TextRun[][] = [[]];
  let sawUnescapedPipe = false;
  let pendingBackslashRun: TextRun | null = null;

  const pushSlice = (template: TextRun, text: string) => {
    if (!text) return;
    cells[cells.length - 1].push({ ...template, text });
  };

  for (const run of line) {
    const text = run.text;
    let bufStart = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (pendingBackslashRun) {
        if (ch === '|') {
          pushSlice(run, '|');
          pendingBackslashRun = null;
          bufStart = i + 1;
          continue;
        }
        if (ch === '\\') {
          pushSlice(pendingBackslashRun, '\\');
          pushSlice(run, '\\');
          pendingBackslashRun = null;
          bufStart = i + 1;
          continue;
        }
        pushSlice(pendingBackslashRun, '\\');
        pendingBackslashRun = null;
        bufStart = i;
        continue;
      }
      if (ch === '\\') {
        if (i > bufStart) pushSlice(run, text.slice(bufStart, i));
        pendingBackslashRun = run;
        bufStart = i + 1;
        continue;
      }
      if (ch === '|') {
        if (i > bufStart) pushSlice(run, text.slice(bufStart, i));
        sawUnescapedPipe = true;
        cells.push([]);
        bufStart = i + 1;
      }
    }
    if (bufStart < text.length) {
      pushSlice(run, text.slice(bufStart));
    }
  }
  if (pendingBackslashRun) {
    pushSlice(pendingBackslashRun, '\\');
  }

  if (!sawUnescapedPipe) return null;

  if (trimmed.startsWith('|') && cells.length > 0 && isBlankRuns(cells[0])) {
    cells.shift();
  }
  if (
    trimmed.endsWith('|') &&
    !hasTrailingEscapedPipe(trimmed) &&
    cells.length > 0 &&
    isBlankRuns(cells[cells.length - 1])
  ) {
    cells.pop();
  }

  if (cells.length === 0) return null;
  return cells.map(trimCellRuns);
}

function parseSeparatorRow(line: TextRun[]): ColumnAlign[] | null {
  const cells = splitLineIntoCellRuns(line);
  if (!cells || cells.length === 0) return null;
  const aligns: ColumnAlign[] = [];
  for (const cell of cells) {
    const text = runsToPlainText(cell).trim();
    if (!/^:?-{3,}:?$/.test(text)) return null;
    const startsColon = text.startsWith(':');
    const endsColon = text.endsWith(':');
    aligns.push(
      startsColon && endsColon
        ? 'center'
        : endsColon
          ? 'right'
          : startsColon
            ? 'left'
            : undefined,
    );
  }
  return aligns;
}

function parseContentBlocks(runs: TextRun[]): ContentBlock[] {
  const lines = splitRunsByNewline(runs);
  const blocks: ContentBlock[] = [];
  let textLines: TextRun[][] = [];

  const flushText = () => {
    if (textLines.length === 0) return;
    const combined: TextRun[] = [];
    for (let i = 0; i < textLines.length; i++) {
      if (i > 0) combined.push({ text: '\n', bold: false, underline: false });
      combined.push(...textLines[i]);
    }
    textLines = [];
    if (combined.length > 0) {
      blocks.push({ type: 'text', runs: coalesceRuns(combined) });
    }
  };

  let i = 0;
  while (i < lines.length) {
    if (i + 1 < lines.length) {
      const headerCells = splitLineIntoCellRuns(lines[i]);
      const aligns = headerCells ? parseSeparatorRow(lines[i + 1]) : null;
      if (headerCells && aligns && headerCells.length === aligns.length) {
        flushText();
        const colCount = headerCells.length;
        const rows: TextRun[][][] = [];
        i += 2;
        while (i < lines.length) {
          if (isBlankRuns(lines[i])) break;
          const rowCells = splitLineIntoCellRuns(lines[i]);
          if (!rowCells) break;
          while (rowCells.length < colCount) rowCells.push([]);
          rows.push(rowCells);
          i++;
        }
        blocks.push({ type: 'table', aligns, header: headerCells, rows });
        continue;
      }
    }
    textLines.push(lines[i]);
    i++;
  }

  flushText();
  return blocks;
}

function renderInlineRuns(
  runs: TextRun[],
  imageById: Map<string, ImageRef>,
  imageUrl?: (id: string) => string,
  keyPrefix = '',
) {
  return runs.map((run, runIndex) => {
    const style: CSSProperties = {};
    if (run.bold) style.fontWeight = 600;
    if (run.italic) style.fontStyle = 'italic';
    if (run.underline) style.textDecoration = 'underline';
    const color = normalizeColor(run.color);
    if (color) style.color = color;
    const highlight = normalizeHighlight(run.highlight);
    if (highlight) {
      style.backgroundColor = highlight;
      style.borderRadius = '3px';
      style.padding = '0 3px';
      if (!color) {
        style.color = isLightBackground(highlight) ? '#0f172a' : '#f8fafc';
      }
    }

    const runKey = keyPrefix ? `${keyPrefix}-${runIndex}` : `${runIndex}`;
    const inlineSegments = parseInlineImageSegments(run.text);
    if (inlineSegments.length === 0) {
      return (
        <span key={runKey} style={style}>
          {run.text}
        </span>
      );
    }

    return inlineSegments.map((inlineSeg, inlineIndex) => {
      const baseKey = `${runKey}-${inlineIndex}`;
      if (inlineSeg.type === 'image' && imageUrl) {
        const matchedImage = imageById.get(inlineSeg.assetId);
        if (matchedImage) {
          return (
            <InlineQuestionImage
              key={baseKey}
              image={matchedImage}
              imageUrl={imageUrl}
              scale={inlineSeg.scale}
            />
          );
        }
      }

      const chunk = inlineSeg.type === 'text' ? inlineSeg.value : inlineSeg.raw;
      const segments = parseMathSegments(chunk);
      if (segments.length === 0) {
        return (
          <span key={baseKey} style={style}>
            {chunk}
          </span>
        );
      }

      return segments.map((segment, segIndex) => {
        const key = `${baseKey}-${segIndex}`;
        if (segment.type === 'text') {
          return (
            <span key={key} style={style}>
              {segment.value}
            </span>
          );
        }
        const html = renderMathHtml(segment.value, segment.displayMode);
        if (html === null) {
          return (
            <span key={key} style={style}>
              {segment.value}
            </span>
          );
        }
        return (
          <span
            key={key}
            className={segment.displayMode ? 'math-display' : 'math-inline'}
            style={style}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      });
    });
  });
}

export function TextRuns({
  runs,
  emptyText,
  images,
  imageUrl,
}: {
  runs: TextRun[] | undefined | null;
  emptyText?: string;
  images?: ImageRef[] | null;
  imageUrl?: (id: string) => string;
}) {
  if (!runs || runs.length === 0 || runs.every((run) => !run.text)) {
    return emptyText ? <span className="muted-text">{emptyText}</span> : null;
  }

  const mergedRuns = coalesceRuns(runs);
  const imageById = new Map<string, ImageRef>();
  if (images) {
    for (const img of images) {
      if (!imageById.has(img.asset_id)) {
        imageById.set(img.asset_id, img);
      }
    }
  }

  if (mergedRuns.every((run) => !run.text.includes('|'))) {
    return <>{renderInlineRuns(mergedRuns, imageById, imageUrl)}</>;
  }

  const blocks = parseContentBlocks(mergedRuns);
  if (blocks.every((block) => block.type === 'text')) {
    return <>{renderInlineRuns(mergedRuns, imageById, imageUrl)}</>;
  }

  return (
    <>
      {blocks.map((block, blockIdx) => {
        if (block.type === 'text') {
          return renderInlineRuns(block.runs, imageById, imageUrl, `b${blockIdx}`);
        }
        return (
          <div key={`t${blockIdx}`} className="q-table-wrap">
            <table className="q-table">
              <thead>
                <tr>
                  {block.header.map((cell, colIdx) => {
                    const align = block.aligns[colIdx];
                    return (
                      <th
                        key={`h${colIdx}`}
                        style={align ? { textAlign: align } : undefined}
                      >
                        {renderInlineRuns(cell, imageById, imageUrl, `b${blockIdx}-h${colIdx}`)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              {block.rows.length > 0 && (
                <tbody>
                  {block.rows.map((row, rowIdx) => (
                    <tr key={`r${rowIdx}`}>
                      {row.map((cell, colIdx) => {
                        const align = block.aligns[colIdx];
                        return (
                          <td
                            key={`c${colIdx}`}
                            style={align ? { textAlign: align } : undefined}
                          >
                            {renderInlineRuns(
                              cell,
                              imageById,
                              imageUrl,
                              `b${blockIdx}-r${rowIdx}-c${colIdx}`,
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        );
      })}
    </>
  );
}
