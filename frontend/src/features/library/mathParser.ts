export type MathSegment =
  | { type: 'text'; value: string }
  | { type: 'math'; value: string; displayMode: boolean };

function pushText(segments: MathSegment[], chunk: string) {
  if (!chunk) return;
  const last = segments[segments.length - 1];
  if (last && last.type === 'text') {
    last.value += chunk;
  } else {
    segments.push({ type: 'text', value: chunk });
  }
}

function findClosingDelimiter(input: string, start: number, close: string): number {
  let j = start;
  while (j < input.length) {
    if (input[j] === '\\') {
      if (close.startsWith('\\') && input.startsWith(close, j)) {
        return j;
      }
      j += 2;
      continue;
    }
    if (input.startsWith(close, j)) {
      return j;
    }
    j += 1;
  }
  return -1;
}

function findInlineDollarClose(input: string, openIndex: number): number {
  const afterOpen = input[openIndex + 1];
  if (afterOpen === undefined || /\s/.test(afterOpen) || afterOpen === '$') {
    return -1;
  }

  let j = openIndex + 1;
  while (j < input.length) {
    const ch = input[j];
    if (ch === '\n' || ch === '\r') {
      return -1;
    }
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '$') {
      const prevChar = input[j - 1];
      const nextChar = input[j + 1];
      const isValidCloser =
        j > openIndex + 1 &&
        !/\s/.test(prevChar) &&
        nextChar !== '$' &&
        (nextChar === undefined || !/\d/.test(nextChar));
      return isValidCloser ? j : -1;
    }
    j += 1;
  }
  return -1;
}

export function parseMathSegments(input: string): MathSegment[] {
  if (!input) return [];
  const segments: MathSegment[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (ch === '\\') {
      const next = input[i + 1];
      if (next === '\\') {
        pushText(segments, '\\\\');
        i += 2;
        continue;
      }
      if (next === '$') {
        pushText(segments, '$');
        i += 2;
        continue;
      }
      if (next === '[' || next === '(') {
        const displayMode = next === '[';
        const close = displayMode ? '\\]' : '\\)';
        const closeIdx = findClosingDelimiter(input, i + 2, close);
        if (closeIdx !== -1) {
          const expr = input.slice(i + 2, closeIdx).trim();
          if (expr.length > 0) {
            segments.push({ type: 'math', value: expr, displayMode });
            i = closeIdx + 2;
            continue;
          }
        }
        pushText(segments, input.slice(i, i + 2));
        i += 2;
        continue;
      }
      pushText(segments, ch);
      i += 1;
      continue;
    }

    if (ch === '$') {
      if (input[i + 1] === '$') {
        const closeIdx = findClosingDelimiter(input, i + 2, '$$');
        if (closeIdx !== -1) {
          const expr = input.slice(i + 2, closeIdx).trim();
          if (expr.length > 0) {
            segments.push({ type: 'math', value: expr, displayMode: true });
            i = closeIdx + 2;
            continue;
          }
        }
        pushText(segments, '$$');
        i += 2;
        continue;
      }

      const closeIdx = findInlineDollarClose(input, i);
      if (closeIdx !== -1) {
        const expr = input.slice(i + 1, closeIdx).trim();
        if (expr.length > 0) {
          segments.push({ type: 'math', value: expr, displayMode: false });
          i = closeIdx + 1;
          continue;
        }
      }

      pushText(segments, '$');
      i += 1;
      continue;
    }

    let nextSpecial = i + 1;
    while (nextSpecial < input.length && input[nextSpecial] !== '\\' && input[nextSpecial] !== '$') {
      nextSpecial += 1;
    }
    pushText(segments, input.slice(i, nextSpecial));
    i = nextSpecial;
  }

  return segments;
}
