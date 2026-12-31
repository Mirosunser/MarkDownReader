import type { RevealRequest } from '../types';

const SKIP_TEXT_SELECTOR =
  '.mermaid-source, .mermaid-error, .frontmatter-raw, .code-copy, script, style';

const HIGHLIGHT_NAME = 'search-reveal';
const BLOCK_FLASH_CLASS = 'search-reveal-block-flash';

export type RevealHitMode = 'range' | 'block' | 'none';

export interface RevealHitResult {
  ok: boolean;
  mode: RevealHitMode;
  range?: Range;
  block?: HTMLElement;
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

interface FlattenedText {
  text: string;
  segments: TextSegment[];
}

interface LineRange {
  start: number;
  end: number;
}

let flashTimer: number | null = null;
let flashedBlock: HTMLElement | null = null;

function parseLineAttr(element: Element, name: string): number | null {
  const raw = element.getAttribute(name);
  if (raw === null) return null;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : null;
}

function elementDepth(element: Element): number {
  let depth = 0;
  let current: Element | null = element;
  while (current) {
    depth += 1;
    current = current.parentElement;
  }
  return depth;
}

function openAncestorDetails(element: Element): void {
  let current: Element | null = element;
  while (current) {
    if (current instanceof HTMLDetailsElement) current.open = true;
    current = current.parentElement;
  }
}

function findTargetBlock(
  container: HTMLElement,
  targetLine0: number,
): { block: HTMLElement; exact: boolean } | null {
  const syncRows = Array.from(container.querySelectorAll<HTMLElement>('[data-sync-line]')).filter(
    (element) => parseLineAttr(element, 'data-sync-line') === targetLine0,
  );
  if (syncRows.length > 0) {
    return {
      block: syncRows.reduce((best, candidate) =>
        elementDepth(candidate) > elementDepth(best) ? candidate : best,
      ),
      exact: true,
    };
  }

  const covered = Array.from(container.querySelectorAll<HTMLElement>('[data-src-start]'))
    .map((element) => {
      const start = parseLineAttr(element, 'data-src-start');
      const rawEnd = parseLineAttr(element, 'data-src-end');
      if (start === null) return null;
      const end = rawEnd === null ? start + 1 : Math.max(rawEnd, start + 1);
      return { element, start, end };
    })
    .filter(
      (entry): entry is { element: HTMLElement; start: number; end: number } =>
        entry !== null && entry.start <= targetLine0 && targetLine0 < entry.end,
    );

  if (covered.length > 0) {
    covered.sort((a, b) => {
      const span = a.end - a.start - (b.end - b.start);
      if (span !== 0) return span;
      return elementDepth(b.element) - elementDepth(a.element);
    });
    return { block: covered[0].element, exact: true };
  }

  // Empty lines / footnote-like areas without an exact covering range: use the nearest source anchor.
  const anchors = Array.from(
    container.querySelectorAll<HTMLElement>('[data-src-start], [data-sync-line]'),
  );
  let nearest: { element: HTMLElement; distance: number; depth: number; span: number } | null = null;
  for (const element of anchors) {
    const start = parseLineAttr(element, 'data-src-start') ?? parseLineAttr(element, 'data-sync-line');
    if (start === null) continue;
    const rawEnd = parseLineAttr(element, 'data-src-end');
    const span = rawEnd === null ? 1 : Math.max(rawEnd - start, 1);
    const candidate = {
      element,
      distance: Math.abs(start - targetLine0),
      depth: elementDepth(element),
      span,
    };
    if (
      !nearest ||
      candidate.distance < nearest.distance ||
      (candidate.distance === nearest.distance &&
        (candidate.depth > nearest.depth ||
          (candidate.depth === nearest.depth && candidate.span < nearest.span)))
    ) {
      nearest = candidate;
    }
  }
  return nearest ? { block: nearest.element, exact: false } : null;
}

function collectTextNodes(root: Node): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    const node = current as Text;
    const value = node.nodeValue ?? '';
    const parent = node.parentElement;
    if (
      value.length > 0 &&
      parent &&
      !parent.closest(SKIP_TEXT_SELECTOR) &&
      !parent.closest('[hidden]')
    ) {
      nodes.push(node);
    }
    current = walker.nextNode();
  }
  return nodes;
}

function flattenTextNodes(root: Node): FlattenedText {
  const segments: TextSegment[] = [];
  let text = '';
  for (const node of collectTextNodes(root)) {
    const value = node.nodeValue ?? '';
    if (!value) continue;
    const start = text.length;
    text += value;
    segments.push({ node, start, end: text.length });
  }
  return { text, segments };
}

function findOccurrences(text: string, query: string, caseSensitive: boolean): number[] {
  if (!query) return [];
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];
  const matches: number[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) break;
    matches.push(index);
    from = index + Math.max(1, needle.length);
  }
  return matches;
}

function countOccurrences(text: string, query: string, caseSensitive: boolean): number {
  return findOccurrences(text, query, caseSensitive).length;
}

function locateTextOffset(
  segments: TextSegment[],
  offset: number,
  preferEnd: boolean,
): { node: Text; offset: number } | null {
  if (segments.length === 0) return null;
  const clamped = Math.max(0, Math.min(offset, segments[segments.length - 1].end));
  if (preferEnd) {
    for (const segment of segments) {
      if (clamped <= segment.end && clamped >= segment.start) {
        return {
          node: segment.node,
          offset: Math.min(clamped - segment.start, (segment.node.nodeValue ?? '').length),
        };
      }
    }
  } else {
    for (const segment of segments) {
      if (clamped < segment.end && clamped >= segment.start) {
        return {
          node: segment.node,
          offset: Math.min(clamped - segment.start, (segment.node.nodeValue ?? '').length),
        };
      }
    }
  }
  const last = segments[segments.length - 1];
  return { node: last.node, offset: (last.node.nodeValue ?? '').length };
}

function createRange(
  segments: TextSegment[],
  start: number,
  end: number,
): Range | null {
  if (end <= start) return null;
  const startPosition = locateTextOffset(segments, start, false);
  const endPosition = locateTextOffset(segments, end, true);
  if (!startPosition || !endPosition) return null;
  const range = document.createRange();
  try {
    range.setStart(startPosition.node, startPosition.offset);
    range.setEnd(endPosition.node, endPosition.offset);
  } catch {
    return null;
  }
  return range;
}

function lineRangesOf(text: string): LineRange[] {
  const ranges: LineRange[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 0x0a) {
      ranges.push({ start, end: i });
      start = i + 1;
    }
  }
  ranges.push({ start, end: text.length });
  return ranges;
}

function rawMatchCountBefore(
  content: string,
  query: string,
  caseSensitive: boolean,
  startLine: number,
  targetLine0: number,
  targetCol0: number,
): number {
  if (!query) return 0;
  const lines = content.split(/\r?\n/);
  let count = 0;
  const first = Math.max(0, startLine);
  const last = Math.min(targetLine0, lines.length - 1);
  for (let lineIndex = first; lineIndex <= last; lineIndex += 1) {
    const line = lines[lineIndex] ?? '';
    const limit =
      lineIndex < targetLine0 ? line.length : Math.max(0, Math.min(line.length, targetCol0));
    count += countOccurrences(line.slice(0, limit), query, caseSensitive);
  }
  return count;
}

function rawMatchesBeforePosition(
  content: string,
  query: string,
  caseSensitive: boolean,
  targetLine0: number,
  targetCol0: number,
): number {
  return rawMatchCountBefore(content, query, caseSensitive, 0, targetLine0, targetCol0);
}

function normalizedContext(text: string): string {
  return text
    .toLowerCase()
    .replace(/[*_`~#>|[\]()!\\-]/g, '')
    .replace(/\s+/g, '');
}

function bigrams(text: string): Map<string, number> {
  const result = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i += 1) {
    const pair = text.slice(i, i + 2);
    result.set(pair, (result.get(pair) ?? 0) + 1);
  }
  return result;
}

function contextSimilarity(candidate: string, target: string): number {
  const a = bigrams(normalizedContext(candidate));
  const b = bigrams(normalizedContext(target));
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  let total = 0;
  for (const [pair, count] of a) {
    total += count;
    overlap += Math.min(count, b.get(pair) ?? 0);
  }
  let bTotal = 0;
  for (const count of b.values()) bTotal += count;
  return (2 * overlap) / Math.max(1, total + bTotal);
}

function chooseGenericMatch(
  fullText: string,
  matches: number[],
  content: string,
  request: RevealRequest,
  blockStart: number,
  blockEnd: number,
  targetLine0: number,
  targetCol0: number,
): number {
  if (matches.length <= 1) return matches[0] ?? -1;
  const query = request.query ?? '';
  const caseSensitive = Boolean(request.caseSensitive);
  const rawCount = rawMatchCountBefore(
    content,
    query,
    caseSensitive,
    blockStart,
    targetLine0,
    targetCol0,
  );
  // Raw occurrence count is the strongest signal; clamp it to the rendered occurrence list.
  const expectedIndex = Math.max(0, Math.min(rawCount, matches.length - 1));
  const lines = content.split(/\r?\n/);
  const targetLineText = lines[targetLine0] ?? '';
  const targetRelativeLine = Math.max(
    0,
    targetLine0 - Math.max(0, Math.min(blockStart, blockEnd - 1)),
  );
  let bestIndex = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < matches.length; i += 1) {
    const start = matches[i];
    const before = fullText.slice(Math.max(0, start - 28), start);
    const after = fullText.slice(start + query.length, start + query.length + 28);
    const candidateContext = before + query + after;
    const renderedLine = fullText.slice(0, start).split('\n').length - 1;
    const similarity = contextSimilarity(candidateContext, targetLineText);
    const orderPenalty = Math.abs(i - expectedIndex);
    const linePenalty = Math.abs(renderedLine - targetRelativeLine);
    const score = similarity * 10 - orderPenalty * 3.5 - linePenalty * 0.75;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  return matches[bestIndex];
}

function getHighlightContext(): {
  highlights: { set(name: string, highlight: unknown): void; delete(name: string): void };
  HighlightCtor: new (...ranges: Range[]) => unknown;
} | null {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return null;
  const highlightCtor = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown })
    .Highlight;
  if (typeof highlightCtor !== 'function') return null;
  const highlights = (CSS as unknown as {
    highlights: { set(name: string, highlight: unknown): void; delete(name: string): void };
  }).highlights;
  if (!highlights) return null;
  return { highlights, HighlightCtor: highlightCtor };
}

function clearSelectionWithin(container?: HTMLElement | null): void {
  try {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    const root: Node = container ?? document.body;
    if (
      root === document.body ||
      root.contains(range.startContainer) ||
      root.contains(range.endContainer)
    ) {
      selection.removeAllRanges();
    }
  } catch {
    // ignore selection failures
  }
}

export function clearSearchRevealHighlight(container?: HTMLElement | null): void {
  try {
    getHighlightContext()?.highlights.delete(HIGHLIGHT_NAME);
  } catch {
    // CSS Custom Highlight API is optional.
  }
  if (flashTimer !== null) {
    window.clearTimeout(flashTimer);
    flashTimer = null;
  }
  if (flashedBlock) {
    flashedBlock.classList.remove(BLOCK_FLASH_CLASS);
    flashedBlock = null;
  }
  const root: ParentNode = container ?? document;
  if (typeof (root as ParentNode).querySelectorAll === 'function') {
    root.querySelectorAll<HTMLElement>(`.${BLOCK_FLASH_CLASS}`).forEach((element) => {
      element.classList.remove(BLOCK_FLASH_CLASS);
    });
  }
  clearSelectionWithin(container);
}

function scrollToRectangle(container: HTMLElement, rect: DOMRect): void {
  const containerRect = container.getBoundingClientRect();
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const offset = Math.max(100, container.clientHeight * 0.28);
  const targetTop = container.scrollTop + (rect.top - containerRect.top) - offset;
  container.scrollTo({
    top: Math.max(0, Math.min(maxScrollTop, targetTop)),
    behavior: 'smooth',
  });
}

function applyRangeHighlight(range: Range, container: HTMLElement): void {
  const highlight = getHighlightContext();
  if (highlight) {
    try {
      highlight.highlights.set(HIGHLIGHT_NAME, new highlight.HighlightCtor(range));
    } catch {
      // fall back to the selection below
    }
  }
  try {
    const active = document.activeElement;
    const editing = Boolean(
      active &&
        (active instanceof HTMLElement) &&
        (active.isContentEditable || active.matches('textarea, input, .cm-editor')),
    );
    if (!editing) {
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  } catch {
    // Selection highlighting is best-effort; the custom highlight still applies.
  }
  const rect = range.getBoundingClientRect();
  if (rect.width !== 0 || rect.height !== 0) {
    scrollToRectangle(container, rect);
  } else {
    const fallback = range.startContainer.parentElement?.closest<HTMLElement>(
      '[data-src-start], [data-sync-line], .code-block',
    );
    if (fallback) scrollToRectangle(container, fallback.getBoundingClientRect());
  }
}

function flashBlock(block: HTMLElement): void {
  if (flashTimer !== null) window.clearTimeout(flashTimer);
  if (flashedBlock && flashedBlock !== block) flashedBlock.classList.remove(BLOCK_FLASH_CLASS);
  flashedBlock = block;
  block.classList.remove(BLOCK_FLASH_CLASS);
  // Restart the CSS animation even when the same block is clicked twice.
  void block.offsetWidth;
  block.classList.add(BLOCK_FLASH_CLASS);
  flashTimer = window.setTimeout(() => {
    block.classList.remove(BLOCK_FLASH_CLASS);
    if (flashedBlock === block) flashedBlock = null;
    flashTimer = null;
  }, 1700);
}

function blockResult(container: HTMLElement, block: HTMLElement): RevealHitResult {
  openAncestorDetails(block);
  flashBlock(block);
  scrollToRectangle(container, block.getBoundingClientRect());
  return { ok: true, mode: 'block', block };
}

function revealCodeBlock(
  container: HTMLElement,
  codeBlock: HTMLElement,
  content: string,
  request: RevealRequest,
  targetLine0: number,
  targetCol0: number,
): RevealHitResult {
  const blockStart = parseLineAttr(codeBlock, 'data-src-start') ?? targetLine0;
  const sourceLines = content.split(/\r?\n/);
  const firstLine = sourceLines[blockStart] ?? '';
  const isFence = /^\s*(?:`{3,}|~{3,})/.test(firstLine);
  const codeLineIndex = isFence ? targetLine0 - (blockStart + 1) : targetLine0 - blockStart;
  const codeElement = codeBlock.querySelector<HTMLElement>('code');
  if (!codeElement || codeLineIndex < 0 || !request.query) {
    return blockResult(container, codeBlock);
  }
  const flattened = flattenTextNodes(codeElement);
  const lineRanges = lineRangesOf(flattened.text);
  if (codeLineIndex >= lineRanges.length) return blockResult(container, codeBlock);
  const lineRange = lineRanges[codeLineIndex];
  const lineText = flattened.text.slice(lineRange.start, lineRange.end);
  const matches = findOccurrences(lineText, request.query, Boolean(request.caseSensitive));
  if (matches.length === 0) return blockResult(container, codeBlock);
  const chosen = matches.reduce((best, candidate) =>
    Math.abs(candidate - targetCol0) < Math.abs(best - targetCol0) ? candidate : best,
  );
  const range = createRange(
    flattened.segments,
    lineRange.start + chosen,
    lineRange.start + chosen + request.query.length,
  );
  if (!range) return blockResult(container, codeBlock);
  applyRangeHighlight(range, container);
  return { ok: true, mode: 'range', range, block: codeBlock };
}

function revealInBlock(
  container: HTMLElement,
  block: HTMLElement,
  content: string,
  request: RevealRequest,
  targetLine0: number,
  targetCol0: number,
): RevealHitResult {
  openAncestorDetails(block);
  const codeBlock = block.closest<HTMLElement>('.code-block');
  if (codeBlock) {
    return revealCodeBlock(container, codeBlock, content, request, targetLine0, targetCol0);
  }
  if (!request.query) return blockResult(container, block);

  const flattened = flattenTextNodes(block);
  const matches = findOccurrences(flattened.text, request.query, Boolean(request.caseSensitive));
  if (matches.length === 0) return blockResult(container, block);

  const blockStart =
    parseLineAttr(block, 'data-src-start') ??
    parseLineAttr(block, 'data-sync-line') ??
    targetLine0;
  const rawEnd =
    parseLineAttr(block, 'data-src-end') ??
    (parseLineAttr(block, 'data-sync-line') !== null ? blockStart + 1 : targetLine0 + 1);
  const blockEnd = Math.max(rawEnd, blockStart + 1);
  const chosen = chooseGenericMatch(
    flattened.text,
    matches,
    content,
    request,
    blockStart,
    blockEnd,
    targetLine0,
    targetCol0,
  );
  if (chosen < 0) return blockResult(container, block);
  const range = createRange(
    flattened.segments,
    chosen,
    chosen + request.query.length,
  );
  if (!range) return blockResult(container, block);
  applyRangeHighlight(range, container);
  return { ok: true, mode: 'range', range, block };
}

function revealGlobal(
  container: HTMLElement,
  content: string,
  request: RevealRequest,
  targetLine0: number,
  targetCol0: number,
): RevealHitResult {
  if (!request.query) return { ok: false, mode: 'none' };
  const flattened = flattenTextNodes(container);
  const matches = findOccurrences(flattened.text, request.query, Boolean(request.caseSensitive));
  if (matches.length === 0) return { ok: false, mode: 'none' };
  const expected = request.line
    ? rawMatchesBeforePosition(
        content,
        request.query,
        Boolean(request.caseSensitive),
        targetLine0,
        targetCol0,
      )
    : 0;
  const chosenIndex = Math.max(0, Math.min(expected, matches.length - 1));
  const start = matches[chosenIndex];
  const range = createRange(
    flattened.segments,
    start,
    start + request.query.length,
  );
  if (!range) return { ok: false, mode: 'none' };
  applyRangeHighlight(range, container);
  return { ok: true, mode: 'range', range };
}

/**
 * Reveal a full-text-search hit inside the rendered reader:
 * - locate the most specific block covering the target source line;
 * - narrow code blocks to the target code line;
 * - build a cross-node DOM Range and scroll it to ~28% from the top;
 * - highlight with CSS Custom Highlight API (and selection when not editing).
 *
 * Never throws; callers can use `ok` to decide whether to show a fallback toast.
 */
export function revealHitInReader(
  container: HTMLElement,
  content: string,
  request: RevealRequest,
): RevealHitResult {
  try {
    if (!container) return { ok: false, mode: 'none' };
    clearSearchRevealHighlight(container);
    const targetLine0 = Math.max(0, (request.line ?? 1) - 1);
    const targetCol0 = Math.max(0, (request.column ?? 1) - 1);
    const target = request.line ? findTargetBlock(container, targetLine0) : null;
    if (target?.exact) {
      return revealInBlock(container, target.block, content, request, targetLine0, targetCol0);
    }
    if (request.query) {
      const globalResult = revealGlobal(container, content, request, targetLine0, targetCol0);
      if (globalResult.ok) return globalResult;
    }
    if (target) {
      return blockResult(container, target.block);
    }
    return revealGlobal(container, content, request, targetLine0, targetCol0);
  } catch {
    return { ok: false, mode: 'none' };
  }
}
