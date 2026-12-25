/**
 * Source-line ↔ rendered-block anchor-interpolated scroll sync for split view.
 *
 * Uses `data-src-start` attributes emitted by `markdown/renderer.ts` on block
 * elements so tall code fences, Mermaid diagrams, tables, images and YAML
 * frontmatter stay aligned with the matching CodeMirror source line instead of
 * drifting like naive percentage scrolling.
 */
import type { EditorView as CodeMirrorView } from '@codemirror/view';

export interface SyncAnchor {
  line: number; // 0-based source line
  top: number; // scrollTop offset in preview container
}

/**
 * Collect strictly increasing (sourceLine, previewTop) anchors from rendered
 * blocks inside `preview`. Recomputed on scroll so async Mermaid/image sizing
 * and window resizes never leave stale offsets.
 */
export function collectPreviewAnchors(
  preview: HTMLElement,
  totalLines: number,
): SyncAnchor[] {
  const maxPreviewScroll = Math.max(0, preview.scrollHeight - preview.clientHeight);
  const previewRect = preview.getBoundingClientRect();
  const baseScrollTop = preview.scrollTop;

  const nodes = Array.from(preview.querySelectorAll<HTMLElement>('[data-src-start], [data-sync-line]'));
  const raw: SyncAnchor[] = [];

  for (const node of nodes) {
    // Skip elements inside collapsed details / hidden containers.
    if (node.offsetParent === null && node.getClientRects().length === 0) continue;
    const rawLine = node.getAttribute('data-sync-line') ?? node.getAttribute('data-src-start');
    if (rawLine === null) continue;
    const line = Number.parseInt(rawLine, 10);
    if (!Number.isFinite(line) || line < 0) continue;
    const rect = node.getBoundingClientRect();
    const top = Math.max(0, rect.top - previewRect.top + baseScrollTop);
    raw.push({ line, top });
  }

  raw.sort((a, b) => a.line - b.line || a.top - b.top);

  const anchors: SyncAnchor[] = [{ line: 0, top: 0 }];
  for (const item of raw) {
    const prev = anchors[anchors.length - 1];
    if (item.line <= prev.line) continue;
    if (item.top < prev.top) continue;
    anchors.push(item);
  }

  const endLine = Math.max(1, totalLines);
  const last = anchors[anchors.length - 1];
  if (endLine > last.line && maxPreviewScroll >= last.top) {
    anchors.push({ line: endLine, top: maxPreviewScroll });
  } else if (last.top < maxPreviewScroll) {
    anchors.push({ line: Math.max(endLine, last.line + 1), top: maxPreviewScroll });
  }

  return anchors;
}

/** Map a continuous 0-based source line to a preview scrollTop using anchors. */
export function sourceLineToPreviewTop(line: number, anchors: SyncAnchor[]): number {
  if (anchors.length === 0) return 0;
  if (line <= anchors[0].line) return anchors[0].top;
  const last = anchors[anchors.length - 1];
  if (line >= last.line) return last.top;

  for (let i = 0; i < anchors.length - 1; i += 1) {
    const a = anchors[i];
    const b = anchors[i + 1];
    if (line >= a.line && line <= b.line) {
      const span = b.line - a.line;
      if (span <= 0) return a.top;
      const ratio = (line - a.line) / span;
      return a.top + ratio * (b.top - a.top);
    }
  }
  return last.top;
}

/** Map a preview scrollTop back to a continuous 0-based source line. */
export function previewTopToSourceLine(scrollTop: number, anchors: SyncAnchor[]): number {
  if (anchors.length === 0) return 0;
  if (scrollTop <= anchors[0].top) return anchors[0].line;
  const last = anchors[anchors.length - 1];
  if (scrollTop >= last.top) return last.line;

  for (let i = 0; i < anchors.length - 1; i += 1) {
    const a = anchors[i];
    const b = anchors[i + 1];
    if (scrollTop >= a.top && scrollTop <= b.top) {
      const span = b.top - a.top;
      if (span <= 0) return a.line;
      const ratio = (scrollTop - a.top) / span;
      return a.line + ratio * (b.line - a.line);
    }
  }
  return last.line;
}

/** Continuous 0-based source line currently at the top edge of CodeMirror viewport. */
export function getEditorTopLine(view: CodeMirrorView): number {
  const scroller = view.scrollDOM;
  const topY = scroller.scrollTop;
  if (topY <= 0) return 0;
  const block = view.lineBlockAtHeight(topY);
  const lineNumber0 = view.state.doc.lineAt(block.from).number - 1;
  const frac = block.height > 0 ? Math.min(1, Math.max(0, (topY - block.top) / block.height)) : 0;
  return lineNumber0 + frac;
}

/** Pixel scrollTop in CodeMirror corresponding to a continuous 0-based source line. */
export function getEditorScrollTopForLine(view: CodeMirrorView, continuousLine: number): number {
  const doc = view.state.doc;
  if (doc.lines <= 0 || continuousLine <= 0) return 0;
  const maxLine0 = doc.lines - 1;
  const clamped = Math.min(maxLine0, Math.max(0, continuousLine));
  const lineIndex = Math.floor(clamped);
  const frac = clamped - lineIndex;
  const line = doc.line(lineIndex + 1);
  const block = view.lineBlockAt(line.from);
  return block.top + frac * block.height;
}

/**
 * Sync preview scrollTop to align with CodeMirror's top visible source line.
 */
export function syncEditorToPreview(view: CodeMirrorView, preview: HTMLElement): void {
  const scroller = view.scrollDOM;
  const editorMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const previewMax = Math.max(0, preview.scrollHeight - preview.clientHeight);
  if (scroller.scrollTop <= 1) {
    preview.scrollTop = 0;
    return;
  }
  if (editorMax > 0 && scroller.scrollTop >= editorMax - 1) {
    preview.scrollTop = previewMax;
    return;
  }
  const anchors = collectPreviewAnchors(preview, view.state.doc.lines);
  const line = getEditorTopLine(view);
  const target = sourceLineToPreviewTop(line, anchors);
  preview.scrollTop = Math.min(previewMax, Math.max(0, target));
}

/**
 * Sync CodeMirror scrollTop to align with the preview's top visible block.
 */
export function syncPreviewToEditor(view: CodeMirrorView, preview: HTMLElement): void {
  const scroller = view.scrollDOM;
  const editorMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const previewMax = Math.max(0, preview.scrollHeight - preview.clientHeight);
  if (preview.scrollTop <= 1) {
    scroller.scrollTop = 0;
    return;
  }
  if (previewMax > 0 && preview.scrollTop >= previewMax - 1) {
    scroller.scrollTop = editorMax;
    return;
  }
  const anchors = collectPreviewAnchors(preview, view.state.doc.lines);
  const line = previewTopToSourceLine(preview.scrollTop, anchors);
  const target = getEditorScrollTopForLine(view, line);
  scroller.scrollTop = Math.min(editorMax, Math.max(0, target));
}
