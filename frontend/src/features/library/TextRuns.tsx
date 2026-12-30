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

  return (
    <>
      {mergedRuns.map((run, runIndex) => {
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

        const inlineSegments = parseInlineImageSegments(run.text);
        if (inlineSegments.length === 0) {
          return (
            <span key={runIndex} style={style}>
              {run.text}
            </span>
          );
        }

        return inlineSegments.map((inlineSeg, inlineIndex) => {
          const baseKey = `${runIndex}-${inlineIndex}`;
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
      })}
    </>
  );
}
