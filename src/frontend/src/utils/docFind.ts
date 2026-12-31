/**
 * In-document find & highlight engine using the CSS Custom Highlight API
 * (zero React DOM mutation), plus lightweight attribute markers for textareas
 * in the Outliner / Parallel Split views.
 */

export type DocFindMatch =
  | { kind: 'dom'; range: Range }
  | { kind: 'input'; element: HTMLTextAreaElement | HTMLInputElement; start: number; end: number };

const EXCLUDED_CONTAINER_SELECTOR = [
  '.doc-find-bar',
  '.mermaid-source',
  '.mermaid-error',
  '.frontmatter-raw',
  '.cm-editor',
  '.cm-panels',
  '.inline-block-editor',
  '.parallel-source-cell',
  '.mm-toolbar',
  '.mm-context-menu',
  '.outliner-raw-header',
  '.code-copy',
  '.welcome-screen',
  '.boot-status',
  'script',
  'style',
  'noscript',
  '[aria-hidden="true"]',
].join(', ');

const EXCLUDED_DOM_SELECTOR = [
  EXCLUDED_CONTAINER_SELECTOR,
  'textarea',
  'input',
  'select',
  'option',
  'button',
].join(', ');

const CONTENT_INPUT_SELECTOR = [
  'textarea.outliner-input',
  'textarea.outliner-note-input',
  'textarea.outliner-raw-textarea',
  'input.outliner-doc-title',
].join(', ');

const HIGHLIGHT_ALL = 'doc-find';
const HIGHLIGHT_CURRENT = 'doc-find-current';
const MAX_MATCHES = 1500;

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

function getHighlightRegistry(): HighlightRegistryLike | null {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return null;
  if (typeof (globalThis as Record<string, unknown>).Highlight !== 'function') return null;
  return (CSS as unknown as { highlights: HighlightRegistryLike }).highlights;
}

function makeHighlight(ranges: Range[]): unknown {
  const HighlightCtor = (globalThis as unknown as { Highlight: new (...r: Range[]) => unknown })
    .Highlight;
  return new HighlightCtor(...ranges);
}

function isElementVisible(el: Element): boolean {
  const rects = el.getClientRects();
  if (rects.length === 0) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none';
}

function findScrollContainer(el: Element | null, boundary: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el instanceof HTMLElement ? el : el?.parentElement ?? null;
  while (cur && cur !== boundary) {
    const style = window.getComputedStyle(cur);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      cur.scrollHeight > cur.clientHeight + 2
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/** Collect every visible match of `query` inside `container`. */
export function collectDocFindMatches(
  container: HTMLElement,
  query: string,
  caseSensitive: boolean,
): DocFindMatch[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const needleLen = query.length;
  const matches: DocFindMatch[] = [];

  // In mind-map dual mode (Outliner + Canvas side by side), skip the SVG map pane
  // so outline nodes are counted once from the complete Outliner inputs instead of
  // being double-counted on both sides. In map-only mode the canvas IS scanned.
  const hasDualMindMap = Boolean(container.querySelector('.mm-workspace.mode-dual'));

  // 1. Rendered DOM text nodes (ReaderView, ParallelSplitView preview, DiffView, SVG MindMap)
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && matches.length < MAX_MATCHES) {
    const textNode = node as Text;
    const parent = textNode.parentElement;
    if (
      parent &&
      !parent.closest(EXCLUDED_DOM_SELECTOR) &&
      !(hasDualMindMap && parent.closest('.mm-map-pane')) &&
      isElementVisible(parent)
    ) {
      const raw = textNode.nodeValue ?? '';
      if (raw.length >= needleLen) {
        const haystack = caseSensitive ? raw : raw.toLowerCase();
        let offset = 0;
        while (offset <= haystack.length - needleLen && matches.length < MAX_MATCHES) {
          const idx = haystack.indexOf(needle, offset);
          if (idx < 0) break;
          const range = document.createRange();
          range.setStart(textNode, idx);
          range.setEnd(textNode, idx + needleLen);
          matches.push({ kind: 'dom', range });
          offset = idx + needleLen;
        }
      }
    }
    node = walker.nextNode();
  }

  // 2. Content textareas / inputs (OutlinerEditor nodes, notes, doc title)
  const inputs = container.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(
    CONTENT_INPUT_SELECTOR,
  );
  for (const el of inputs) {
    if (matches.length >= MAX_MATCHES) break;
    if (el.closest(EXCLUDED_CONTAINER_SELECTOR) || !isElementVisible(el)) continue;
    const raw = el.value ?? '';
    if (raw.length < needleLen) continue;
    const haystack = caseSensitive ? raw : raw.toLowerCase();
    let offset = 0;
    while (offset <= haystack.length - needleLen && matches.length < MAX_MATCHES) {
      const idx = haystack.indexOf(needle, offset);
      if (idx < 0) break;
      matches.push({ kind: 'input', element: el, start: idx, end: idx + needleLen });
      offset = idx + needleLen;
    }
  }

  return matches;
}

/** Clear all custom highlights and input markers inside `container`. */
export function clearDocFindHighlights(container?: HTMLElement | null): void {
  const registry = getHighlightRegistry();
  if (registry) {
    registry.delete(HIGHLIGHT_ALL);
    registry.delete(HIGHLIGHT_CURRENT);
  }
  const scope = container ?? document;
  scope.querySelectorAll('[data-doc-find-match]').forEach((el) => {
    el.removeAttribute('data-doc-find-match');
  });
}

/** Apply highlight styles for all matches and mark/scroll the active match. */
export function applyDocFindHighlights(
  container: HTMLElement,
  matches: DocFindMatch[],
  activeIndex: number,
  shouldScroll: boolean,
): void {
  clearDocFindHighlights(container);
  if (matches.length === 0) return;

  const safeIndex = Math.max(0, Math.min(activeIndex, matches.length - 1));
  const active = matches[safeIndex];

  const domRanges: Range[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const item = matches[i];
    if (item.kind === 'dom') {
      domRanges.push(item.range);
    } else {
      item.element.setAttribute('data-doc-find-match', i === safeIndex ? 'current' : 'all');
    }
  }

  // Ensure the active input still wins 'current' if the same textarea has multiple hits.
  if (active.kind === 'input') {
    active.element.setAttribute('data-doc-find-match', 'current');
  }

  const registry = getHighlightRegistry();
  if (registry) {
    if (domRanges.length > 0) {
      registry.set(HIGHLIGHT_ALL, makeHighlight(domRanges));
    }
    if (active.kind === 'dom') {
      registry.set(HIGHLIGHT_CURRENT, makeHighlight([active.range]));
    }
  }

  if (shouldScroll) {
    scrollDocFindMatchIntoView(container, active);
  }
}

export function scrollDocFindMatchIntoView(container: HTMLElement, match: DocFindMatch): void {
  if (match.kind === 'input') {
    match.element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    return;
  }

  const rect = match.range.getBoundingClientRect();
  const scroller = findScrollContainer(match.range.startContainer.parentElement, container);
  if (scroller && (rect.width > 0 || rect.height > 0)) {
    const scrollerRect = scroller.getBoundingClientRect();
    const targetDelta =
      rect.top - scrollerRect.top - Math.max(72, (scroller.clientHeight - rect.height) * 0.36);
    scroller.scrollBy({ top: targetDelta, behavior: 'smooth' });
    return;
  }

  const parent = match.range.startContainer.parentElement;
  parent?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
}

/** Return short single-line selected text (if any) to prefill Ctrl+F cleanly. */
export function getInitialFindSelection(): string {
  const sel = window.getSelection()?.toString() ?? '';
  const trimmed = sel.trim();
  if (!trimmed || trimmed.length > 120 || trimmed.includes('\n')) return '';
  return trimmed;
}
