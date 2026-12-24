import type { components } from '../../api/types';

type ImageRef = components['schemas']['QuestionImageRef'];
type TextRun = components['schemas']['TextRun'];

export const MIN_INLINE_IMAGE_SCALE = 50;
export const MAX_INLINE_IMAGE_SCALE = 200;
export const DEFAULT_INLINE_IMAGE_SCALE = 100;
export const MATH_FORMULA_ALT = 'Công thức toán học';

const INLINE_IMAGE_TOKEN_SOURCE = '\\[\\[img:([A-Za-z0-9_-]+)(?:\\|(\\d+))?\\]\\]';
const DISPLAY_INLINE_TOKEN_SOURCE = '\\[\\[\\s*(biểu\\s+thức|công\\s+thức|ảnh)\\s+(\\d+)\\s*\\]\\]';

export type InlineImageSegment =
  | { type: 'text'; value: string }
  | { type: 'image'; assetId: string; scale: number; raw: string };

export interface InlineImageLabel {
  assetId: string;
  badge: string;
  token: string;
  kind: 'formula' | 'image';
  index: number;
}

function normalizeDisplayKey(kind: string, index: number): string {
  return `${kind.normalize('NFC').toLocaleLowerCase('vi').replace(/\s+/g, ' ')} ${index}`;
}

export function buildInlineImageLabels(images?: ImageRef[] | null): InlineImageLabel[] {
  if (!images || images.length === 0) return [];
  let formulaCount = 0;
  let imageCount = 0;
  return images.map((img) => {
    if (img.alt.trim() === MATH_FORMULA_ALT) {
      formulaCount += 1;
      return {
        assetId: img.asset_id,
        badge: `Biểu thức ${formulaCount}`,
        token: `[[biểu thức ${formulaCount}]]`,
        kind: 'formula',
        index: formulaCount,
      };
    }
    imageCount += 1;
    return {
      assetId: img.asset_id,
      badge: `Ảnh ${imageCount}`,
      token: `[[ảnh ${imageCount}]]`,
      kind: 'image',
      index: imageCount,
    };
  });
}

export function getInlineImageLabelMap(
  images?: ImageRef[] | null,
): Map<string, InlineImageLabel> {
  const byAssetId = new Map<string, InlineImageLabel>();
  for (const label of buildInlineImageLabels(images)) {
    if (!byAssetId.has(label.assetId)) {
      byAssetId.set(label.assetId, label);
    }
  }
  return byAssetId;
}

export function toDisplayInlineTokens(
  text: string,
  images?: ImageRef[] | null,
): { displayText: string; scales: Record<string, number> } {
  const scales: Record<string, number> = {};
  if (!text) return { displayText: '', scales };
  const labelMap = getInlineImageLabelMap(images);
  const regex = new RegExp(INLINE_IMAGE_TOKEN_SOURCE, 'g');
  const displayText = text.replace(regex, (raw, assetId: string, rawScale?: string) => {
    const label = labelMap.get(assetId);
    if (!label) return raw;
    scales[assetId] =
      rawScale != null ? clampInlineImageScale(rawScale) : DEFAULT_INLINE_IMAGE_SCALE;
    return label.token;
  });
  return { displayText, scales };
}

export function fromDisplayInlineTokens(
  displayText: string,
  images?: ImageRef[] | null,
  scales?: Record<string, number>,
): string {
  if (!displayText) return '';
  const labels = buildInlineImageLabels(images);
  if (labels.length === 0) return displayText;
  const byKey = new Map<string, InlineImageLabel>();
  for (const label of labels) {
    if (label.kind === 'formula') {
      byKey.set(normalizeDisplayKey('biểu thức', label.index), label);
      byKey.set(normalizeDisplayKey('công thức', label.index), label);
    } else {
      byKey.set(normalizeDisplayKey('ảnh', label.index), label);
    }
  }
  const normalized = displayText.normalize('NFC');
  const regex = new RegExp(DISPLAY_INLINE_TOKEN_SOURCE, 'giu');
  return normalized.replace(regex, (raw, kind: string, num: string) => {
    const label = byKey.get(normalizeDisplayKey(kind, Number(num)));
    if (!label) return raw;
    const rawScale = scales?.[label.assetId];
    const clamped =
      rawScale != null ? clampInlineImageScale(rawScale) : DEFAULT_INLINE_IMAGE_SCALE;
    return clamped !== DEFAULT_INLINE_IMAGE_SCALE
      ? formatInlineImageToken(label.assetId, clamped)
      : formatInlineImageToken(label.assetId);
  });
}

export function mapDisplayOffsetToCanonical(
  canonicalText: string,
  images: ImageRef[] | null | undefined,
  displayOffset?: number | null,
): number | undefined {
  if (typeof displayOffset !== 'number' || displayOffset < 0) return undefined;
  const labelMap = getInlineImageLabelMap(images);
  if (labelMap.size === 0) return Math.min(displayOffset, canonicalText.length);

  const regex = new RegExp(INLINE_IMAGE_TOKEN_SOURCE, 'g');
  let canonicalPos = 0;
  let displayPos = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(canonicalText)) !== null) {
    const textLen = match.index - canonicalPos;
    if (displayOffset <= displayPos + textLen) {
      return canonicalPos + (displayOffset - displayPos);
    }
    canonicalPos = match.index;
    displayPos += textLen;

    const label = labelMap.get(match[1]);
    const displayTokenLen = label ? label.token.length : match[0].length;
    const canonicalTokenEnd = match.index + match[0].length;
    const displayTokenEnd = displayPos + displayTokenLen;

    if (displayOffset < displayTokenEnd) {
      return canonicalTokenEnd;
    }
    canonicalPos = canonicalTokenEnd;
    displayPos = displayTokenEnd;
  }

  return Math.min(canonicalPos + (displayOffset - displayPos), canonicalText.length);
}

export function clampInlineImageScale(raw?: number | string | null): number {
  const numeric = typeof raw === 'number' ? raw : raw != null ? Number(raw) : NaN;
  if (!Number.isFinite(numeric)) return DEFAULT_INLINE_IMAGE_SCALE;
  return Math.max(MIN_INLINE_IMAGE_SCALE, Math.min(MAX_INLINE_IMAGE_SCALE, Math.round(numeric)));
}

export function formatInlineImageToken(assetId: string, scale?: number | null): string {
  if (scale == null) return `[[img:${assetId}]]`;
  const clamped = clampInlineImageScale(scale);
  return `[[img:${assetId}|${clamped}]]`;
}

export function parseInlineImageSegments(input: string): InlineImageSegment[] {
  if (!input) return [];
  const regex = new RegExp(INLINE_IMAGE_TOKEN_SOURCE, 'g');
  const segments: InlineImageSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: input.slice(lastIndex, match.index) });
    }
    const assetId = match[1];
    const scale = match[2] != null ? clampInlineImageScale(match[2]) : DEFAULT_INLINE_IMAGE_SCALE;
    segments.push({ type: 'image', assetId, scale, raw: match[0] });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < input.length) {
    segments.push({ type: 'text', value: input.slice(lastIndex) });
  }
  return segments;
}

export function extractInlineImageIds(
  runs: TextRun[] | undefined | null,
  images?: ImageRef[] | null,
): Set<string> {
  const ids = new Set<string>();
  if (!runs || runs.length === 0) return ids;
  const allowed = images ? new Set(images.map((img) => img.asset_id)) : null;
  const fullText = runs.map((r) => r.text).join('');
  for (const segment of parseInlineImageSegments(fullText)) {
    if (segment.type === 'image' && (!allowed || allowed.has(segment.assetId))) {
      ids.add(segment.assetId);
    }
  }
  return ids;
}

export function buildInlineImagesFromRuns(runs: TextRun[] | undefined | null): ImageRef[] {
  const ids = extractInlineImageIds(runs);
  return Array.from(ids, (asset_id) => ({ asset_id, alt: MATH_FORMULA_ALT }));
}

export function buildExplanationImages(
  runs: TextRun[] | undefined | null,
  stemImages?: ImageRef[] | null,
  choices?: Array<{ images?: ImageRef[] | null }> | null,
): ImageRef[] {
  const knownById = new Map<string, ImageRef>();
  for (const img of stemImages ?? []) {
    if (!knownById.has(img.asset_id)) {
      knownById.set(img.asset_id, img);
    }
  }
  for (const choice of choices ?? []) {
    for (const img of choice.images ?? []) {
      if (!knownById.has(img.asset_id)) {
        knownById.set(img.asset_id, img);
      }
    }
  }
  const ids = extractInlineImageIds(runs);
  return Array.from(
    ids,
    (asset_id) => knownById.get(asset_id) ?? { asset_id, alt: MATH_FORMULA_ALT },
  );
}

export function sanitizeInlineImageTokens(
  text: string,
  images?: ImageRef[] | null,
): string {
  if (!text) return '';
  const altById = new Map<string, string>();
  for (const img of images ?? []) {
    if (!altById.has(img.asset_id)) {
      altById.set(img.asset_id, img.alt.trim());
    }
  }
  const regex = new RegExp(INLINE_IMAGE_TOKEN_SOURCE, 'g');
  return text.replace(regex, (_raw, assetId: string) => {
    const alt = altById.get(assetId) ?? '';
    return !alt || alt === MATH_FORMULA_ALT ? '[biểu thức]' : '[ảnh]';
  });
}

export function sanitizeUnmatchedInlineRuns(
  runs: TextRun[] | undefined | null,
  images?: ImageRef[] | null,
): TextRun[] {
  if (!runs || runs.length === 0) return [];
  const knownIds = new Set((images ?? []).map((img) => img.asset_id));
  const regex = new RegExp(INLINE_IMAGE_TOKEN_SOURCE, 'g');
  return runs.map((run) => {
    if (!run.text || !run.text.includes('[[img:')) return run;
    const text = run.text.replace(regex, (raw, assetId: string) =>
      knownIds.has(assetId) ? raw : '[biểu thức]',
    );
    return text === run.text ? run : { ...run, text };
  });
}

export function filterNonInlineImages(
  images: ImageRef[] | undefined | null,
  runs: TextRun[] | undefined | null,
): ImageRef[] {
  if (!images || images.length === 0) return [];
  const inlineIds = extractInlineImageIds(runs, images);
  if (inlineIds.size === 0) return images;
  return images.filter((img) => !inlineIds.has(img.asset_id));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenRegexForAsset(assetId: string): RegExp {
  return new RegExp(`\\[\\[img:${escapeRegExp(assetId)}(?:\\|(\\d+))?\\]\\]`, 'g');
}

export function getInlineImageScale(text: string, assetId: string): number | null {
  const match = tokenRegexForAsset(assetId).exec(text);
  if (!match) return null;
  return match[1] != null ? clampInlineImageScale(match[1]) : DEFAULT_INLINE_IMAGE_SCALE;
}

export function insertInlineImageToken(
  text: string,
  assetId: string,
  selectionStart?: number | null,
  selectionEnd?: number | null,
  scale?: number | null,
): string {
  const token = formatInlineImageToken(assetId, scale);
  if (getInlineImageScale(text, assetId) !== null) {
    return scale != null ? setInlineImageScale(text, assetId, scale) : text;
  }
  const start =
    typeof selectionStart === 'number' && selectionStart >= 0 && selectionStart <= text.length
      ? selectionStart
      : text.length;
  const end =
    typeof selectionEnd === 'number' && selectionEnd >= start && selectionEnd <= text.length
      ? selectionEnd
      : start;
  const before = text.slice(0, start);
  const after = text.slice(end);
  const needSpaceBefore = before.length > 0 && !/[\s([{]$/.test(before);
  const needSpaceAfter = after.length > 0 && !/^[\s.,;:!?)\]}]/.test(after);
  return `${before}${needSpaceBefore ? ' ' : ''}${token}${needSpaceAfter ? ' ' : ''}${after}`;
}

export function setInlineImageScale(
  text: string,
  assetId: string,
  scale: number,
  selectionStart?: number | null,
  selectionEnd?: number | null,
): string {
  const clamped = clampInlineImageScale(scale);
  const token =
    clamped !== DEFAULT_INLINE_IMAGE_SCALE
      ? formatInlineImageToken(assetId, clamped)
      : formatInlineImageToken(assetId);
  const regex = tokenRegexForAsset(assetId);
  if (regex.test(text)) {
    return text.replace(tokenRegexForAsset(assetId), token);
  }
  return insertInlineImageToken(
    text,
    assetId,
    selectionStart,
    selectionEnd,
    clamped !== DEFAULT_INLINE_IMAGE_SCALE ? clamped : null,
  );
}

function displayTokenRegex(displayToken: string): RegExp | null {
  const match = new RegExp(`^${DISPLAY_INLINE_TOKEN_SOURCE}$`, 'iu').exec(
    displayToken.normalize('NFC'),
  );
  if (!match) return null;
  const normalizedKind = match[1].toLocaleLowerCase('vi');
  const kindPattern =
    normalizedKind.startsWith('biểu') || normalizedKind.startsWith('công')
      ? '(?:biểu|công)\\s+thức'
      : 'ảnh';
  return new RegExp(`\\[\\[\\s*${kindPattern}\\s+0*${Number(match[2])}\\s*\\]\\]`, 'giu');
}

export function removeInlineImageTokens(
  text: string,
  assetId: string,
  displayToken?: string,
): string {
  const canonicalRegex = tokenRegexForAsset(assetId);
  const hasCanonical = canonicalRegex.test(text);
  const labelRegex = displayToken ? displayTokenRegex(displayToken) : null;
  const hasLabel = labelRegex ? labelRegex.test(text) : false;
  if (!hasCanonical && !hasLabel) return text;
  let stripped = text.replace(tokenRegexForAsset(assetId), '');
  if (displayToken) {
    const replaceLabelRegex = displayTokenRegex(displayToken);
    if (replaceLabelRegex) {
      stripped = stripped.replace(replaceLabelRegex, '');
    }
  }
  return stripped
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').replace(/ ([.,;:!?)\]}])/g, '$1').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
