/**
 * Source-line slice helpers for inline block editing and task-checkbox toggles
 * in Reader mode. All line numbers are 0-based indices into LF-normalized text
 * (matching markdown-it's `token.map` contract and `FsUtil.DecodeBytes`).
 */

export interface ReplaceSliceResult {
  ok: boolean;
  content: string;
  /** Number of actual source lines written by a successful replacement. */
  writtenLineCount?: number;
  reason?: 'stale' | 'invalid-range';
}

export function normalizeLf(text: string): string {
  return (text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function splitLines(content: string): { lines: string[]; hadTrailingNewline: boolean } {
  const normalized = normalizeLf(content);
  const hadTrailingNewline = normalized.endsWith('\n');
  const lines = normalized.split('\n');
  if (hadTrailingNewline) lines.pop();
  return { lines, hadTrailingNewline };
}

function joinLines(lines: string[], hadTrailingNewline: boolean): string {
  if (lines.length === 0) return hadTrailingNewline ? '\n' : '';
  return lines.join('\n') + (hadTrailingNewline ? '\n' : '');
}

/** Clamp [startLine, endLine) safely and return the raw source slice for that block. */
export function getLineSlice(content: string, startLine: number, endLine: number): string {
  const { lines } = splitLines(content);
  const start = Math.max(0, Math.min(startLine, lines.length));
  const end = Math.max(start, Math.min(endLine, lines.length));
  return lines.slice(start, end).join('\n');
}

/**
 * Replace lines [startLine, endLine) with `replacement` while leaving every
 * other line (frontmatter, indentation, blank lines, trailing newline) intact.
 */
export function replaceLineSlice(
  content: string,
  startLine: number,
  endLine: number,
  replacement: string,
  expectedOriginal?: string,
): ReplaceSliceResult {
  const { lines, hadTrailingNewline } = splitLines(content);
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 0 ||
    endLine < startLine ||
    startLine > lines.length
  ) {
    return { ok: false, content, reason: 'invalid-range' };
  }

  const clampedEnd = Math.min(endLine, lines.length);
  const currentSlice = lines.slice(startLine, clampedEnd).join('\n');
  if (expectedOriginal !== undefined && currentSlice !== normalizeLf(expectedOriginal)) {
    return { ok: false, content, reason: 'stale' };
  }

  const normalizedReplacement = normalizeLf(replacement);
  const replacementLines =
    normalizedReplacement.length === 0 ? [''] : normalizedReplacement.split('\n');
  // Strip a single trailing empty entry only when the user ended with a newline
  // that already belonged outside this block slice.
  if (
    replacementLines.length > 1 &&
    replacementLines[replacementLines.length - 1] === '' &&
    !currentSlice.endsWith('\n')
  ) {
    replacementLines.pop();
  }

  const nextLines = [
    ...lines.slice(0, startLine),
    ...replacementLines,
    ...lines.slice(clampedEnd),
  ];
  return {
    ok: true,
    content: joinLines(nextLines, hadTrailingNewline),
    writtenLineCount: replacementLines.length,
  };
}

const TASK_ITEM_RE = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/;

/**
 * Toggle the `occurrence`-th GFM task checkbox inside lines [startLine, endLine).
 * Returns `{ ok: true, content }` when toggled, or `{ ok: false, content }` if
 * no matching checkbox exists in that range.
 */
export function toggleTaskCheckboxAt(
  content: string,
  startLine: number,
  endLine: number,
  occurrence = 0,
): { ok: boolean; content: string } {
  const { lines, hadTrailingNewline } = splitLines(content);
  const start = Math.max(0, Math.min(startLine, lines.length));
  const end = Math.max(start, Math.min(endLine, lines.length));

  let seen = 0;
  for (let i = start; i < end; i += 1) {
    const match = TASK_ITEM_RE.exec(lines[i]);
    if (!match) continue;
    if (seen === occurrence) {
      const nextMark = match[2] === ' ' ? 'x' : ' ';
      lines[i] = lines[i].slice(0, match[1].length) + nextMark + lines[i].slice(match[1].length + 1);
      return { ok: true, content: joinLines(lines, hadTrailingNewline) };
    }
    seen += 1;
  }
  return { ok: false, content };
}
