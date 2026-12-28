import type { MindMapDirection, OutlineNode } from './types';

export interface LayoutNode {
  id: string;
  node: OutlineNode;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  side: 'center' | 'right' | 'left';
  lines: string[];
  parentId: string | null;
  branchIndex: number;
  hasChildren: boolean;
  isCollapsed: boolean;
  hiddenCount: number;
  fontSize: number;
  lineHeight: number;
  /** True when this node had its text clipped by the line limit (even in full-text mode at 28 lines). */
  truncated: boolean;
  /** True when this node is rendered in full-text mode: global `fullText` or its id is in `expandedTextIds`. */
  hasFullText: boolean;
}

export interface LayoutEdge {
  id: string;
  fromId: string;
  toId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  side: 'right' | 'left';
  branchIndex: number;
  depth: number;
}

export interface MindMapLayout {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface MindMapLayoutOptions {
  /** Render every node with its full text (no 2/3/4-line overview cap; up to 28 lines at 380px). */
  fullText?: boolean;
  /** Individual node ids rendered with full text (single-node "展开此节点"). */
  expandedTextIds?: Set<string>;
}

export const BRANCH_COLORS = [
  '#38bdf8', // sky
  '#34d399', // emerald
  '#a78bfa', // violet
  '#fbbf24', // amber
  '#f472b6', // pink
  '#60a5fa', // blue
  '#fb923c', // orange
  '#2dd4bf', // teal
];

/**
 * Strip common inline Markdown markers purely for clean mind-map card display.
 * The underlying node.text / Markdown file remains untouched during editing.
 */
export function formatNodeDisplayText(raw: string): string {
  return (raw || '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|[\s(（])\*([^*\n]+)\*(?=[\s)）。，、；：,.!?]|$)/g, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * When a document virtual root wraps a single H1 heading (the standard Markdown
 * doc layout, e.g. `# MarkDownReader`), promote that H1 as the visual center
 * node so balanced mode spreads all H2 branches symmetrically left and right.
 */
export function resolveVisualRoot(root: OutlineNode, showRaw: boolean): OutlineNode {
  if (root.kind !== 'document') return root;
  const meaningful = showRaw ? root.children : root.children.filter((c) => c.kind !== 'raw');
  if (meaningful.length === 1 && meaningful[0].kind === 'heading') {
    return meaningful[0];
  }
  return root;
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
const FONT_FAMILY = "'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif";

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  if (typeof document === 'undefined') {
    measureCtx = null;
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    measureCtx = canvas.getContext('2d');
  } catch {
    measureCtx = null;
  }
  return measureCtx;
}

function isWideChar(code: number): boolean {
  return (
    code >= 0x2e80 &&
    (code <= 0xa4cf ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6))
  );
}

export function estimateTextWidth(text: string, fontSize: number, fontWeight = 400): number {
  const ctx = getMeasureCtx();
  if (ctx) {
    ctx.font = `${fontWeight} ${fontSize}px ${FONT_FAMILY}`;
    return ctx.measureText(text).width;
  }
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += isWideChar(text.charCodeAt(i)) ? fontSize * 1.02 : fontSize * 0.6;
  }
  return width;
}

/** Overview-mode default outer card widths (plan section 三): 260 / 240 / 300. */
const OVERVIEW_CARD_WIDTH = { root: 260, branch: 240, leaf: 300 } as const;
/** Full-text mode widens the card to 380px and allows up to 28 wrapped lines. */
const FULL_TEXT_CARD_WIDTH = 380;
const FULL_TEXT_MAX_LINES = 28;
const OVERVIEW_MAX_LINES = { root: 2, branch: 3, leaf: 4 } as const;
/** Bounded, deterministic wrap cache. The key includes text/width/line-limit/font so
 *  overview and full-text measurements can never collide. */
const WRAP_CACHE_LIMIT = 1200;
const wrapCache = new Map<string, { lines: string[]; truncated: boolean }>();

/**
 * Find the largest end index (exclusive) for a line starting at `start` whose
 * measured width fits `maxWidth`. Always advances by at least one character.
 */
function findLineEnd(
  clean: string,
  start: number,
  maxWidth: number,
  fontSize: number,
  fontWeight: number,
): number {
  if (estimateTextWidth(clean.slice(start), fontSize, fontWeight) <= maxWidth) {
    return clean.length;
  }
  let lo = start + 1;
  let hi = clean.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTextWidth(clean.slice(start, mid), fontSize, fontWeight) <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

function wrapText(
  text: string,
  maxWidth: number,
  fontSize: number,
  fontWeight: number,
  maxLines: number,
): { lines: string[]; truncated: boolean } {
  const cacheKey = `${fontSize}|${fontWeight}|${maxWidth}|${maxLines}|${text}`;
  const cached = wrapCache.get(cacheKey);
  if (cached) return cached;

  const clean = formatNodeDisplayText(text) || '未命名';
  const lines: string[] = [];
  let truncated = false;
  let cursor = 0;

  while (cursor < clean.length) {
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }
    const isLastAllowedLine = lines.length === maxLines - 1;
    const end = findLineEnd(clean, cursor, maxWidth, fontSize, fontWeight);
    if (isLastAllowedLine && end < clean.length) {
      // More text remains after this line: keep a prefix of the line and append "…"
      // so the ellipsis itself never exceeds the measured width.
      let last = clean.slice(cursor, end).replace(/\s+$/, '');
      while (last.length > 1 && estimateTextWidth(`${last}…`, fontSize, fontWeight) > maxWidth) {
        last = last.slice(0, -1);
      }
      lines.push(`${last || '…'}…`);
      truncated = true;
      break;
    }
    const line = clean.slice(cursor, end).replace(/\s+$/, '');
    if (line) lines.push(line);
    cursor = end;
    while (cursor < clean.length && clean[cursor] === ' ') cursor += 1;
  }

  const result = { lines: lines.length > 0 ? lines : ['未命名'], truncated };
  if (wrapCache.size >= WRAP_CACHE_LIMIT) {
    const oldestKey = wrapCache.keys().next().value;
    if (oldestKey !== undefined) wrapCache.delete(oldestKey);
  }
  wrapCache.set(cacheKey, result);
  return result;
}

function measureNode(
  node: OutlineNode,
  depth: number,
  fullText: boolean,
): {
  width: number;
  height: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  truncated: boolean;
  hasFullText: boolean;
} {
  const fontSize = depth === 0 ? 16 : depth === 1 ? 13.5 : 12.5;
  const fontWeight = depth === 0 ? 700 : depth === 1 ? 600 : 400;
  const lineHeight = Math.round(fontSize * 1.42);
  const padX = depth === 0 ? 22 : depth === 1 ? 15 : 12;
  const padY = depth === 0 ? 12 : depth === 1 ? 8 : 7;
  // Checkbox footprint: native 13px control + its margins + the 6px flex gap.
  // The old 20px allowance left "待办一" ellipsized to "待办…" at fit zoom.
  const extraTaskW = node.kind === 'task' ? 28 : 0;
  // Card width budgets are outer widths: 260 / 240 / 300 in overview mode and
  // 380 for nodes displaying full text. Text gets the width minus card padding,
  // task checkbox footprint and the +6px DPI safety cushion that is added back
  // to the final width in measureNode's return value.
  const targetCardW = fullText
    ? FULL_TEXT_CARD_WIDTH
    : depth === 0
      ? OVERVIEW_CARD_WIDTH.root
      : depth === 1
        ? OVERVIEW_CARD_WIDTH.branch
        : OVERVIEW_CARD_WIDTH.leaf;
  const maxTextW = Math.max(120, targetCardW - padX * 2 - extraTaskW - 6);
  const maxLines = fullText
    ? FULL_TEXT_MAX_LINES
    : depth === 0
      ? OVERVIEW_MAX_LINES.root
      : depth === 1
        ? OVERVIEW_MAX_LINES.branch
        : OVERVIEW_MAX_LINES.leaf;

  const rawLabel =
    node.kind === 'raw'
      ? `${node.rawLabel || '内容块'}: ${formatNodeDisplayText(node.text)}`
      : node.text || '（空节点）';
  const { lines, truncated } = wrapText(rawLabel, maxTextW, fontSize, fontWeight, maxLines);

  let widest = 0;
  for (const line of lines) {
    widest = Math.max(widest, estimateTextWidth(line, fontSize, fontWeight));
  }
  const noteExtraH = node.note ? 16 : 0;
  // +4px safety cushion for border + subpixel font rendering across DPI scales
  return {
    width: Math.max(depth === 0 ? 116 : 64, Math.ceil(widest + padX * 2 + extraTaskW + 6)),
    height: Math.ceil(lines.length * lineHeight + padY * 2 + noteExtraH + 2),
    lines,
    fontSize,
    lineHeight,
    truncated,
    hasFullText: fullText,
  };
}

function visibleChildrenOf(node: OutlineNode, showRaw: boolean): OutlineNode[] {
  return showRaw ? node.children : node.children.filter((c) => c.kind !== 'raw');
}

function countHidden(node: OutlineNode, showRaw: boolean): number {
  let count = 0;
  for (const child of visibleChildrenOf(node, showRaw)) {
    count += 1 + countHidden(child, showRaw);
  }
  return count;
}

const GAP_X = 64;
const GAP_Y = 12;
const BRANCH_GAP_Y = 20;

interface SubtreeMeta {
  node: OutlineNode;
  depth: number;
  width: number;
  height: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  truncated: boolean;
  hasFullText: boolean;
  hasChildren: boolean;
  isCollapsed: boolean;
  hiddenCount: number;
  children: SubtreeMeta[];
  subtreeHeight: number;
  branchIndex: number;
}

interface MeasureOptions {
  fullText: boolean;
  expandedTextIds: Set<string> | undefined;
}

function buildMeta(
  node: OutlineNode,
  depth: number,
  branchIndex: number,
  collapsedIds: Set<string>,
  showRaw: boolean,
  options: MeasureOptions,
): SubtreeMeta {
  const nodeFullText = options.fullText || Boolean(options.expandedTextIds?.has(node.id));
  const m = measureNode(node, depth, nodeFullText);
  const vis = visibleChildrenOf(node, showRaw);
  const hasChildren = vis.length > 0;
  const isCollapsed = depth > 0 && collapsedIds.has(node.id);
  const childMetas = isCollapsed
    ? []
    : vis.map((c, idx) =>
        buildMeta(c, depth + 1, depth === 0 ? idx : branchIndex, collapsedIds, showRaw, options),
      );

  let childrenTotalH = 0;
  for (let i = 0; i < childMetas.length; i += 1) {
    childrenTotalH += childMetas[i].subtreeHeight;
    if (i > 0) childrenTotalH += depth === 0 ? BRANCH_GAP_Y : GAP_Y;
  }

  return {
    node,
    depth,
    width: m.width,
    height: m.height,
    lines: m.lines,
    fontSize: m.fontSize,
    lineHeight: m.lineHeight,
    truncated: m.truncated,
    hasFullText: m.hasFullText,
    hasChildren,
    isCollapsed,
    hiddenCount: isCollapsed ? countHidden(node, showRaw) : 0,
    children: childMetas,
    subtreeHeight: Math.max(m.height, childrenTotalH),
    branchIndex,
  };
}

function placeSubtree(
  meta: SubtreeMeta,
  side: 'right' | 'left',
  anchorX: number,
  centerY: number,
  parentNode: LayoutNode,
  outNodes: LayoutNode[],
  outEdges: LayoutEdge[],
): void {
  const x = side === 'right' ? anchorX : anchorX - meta.width;
  const y = centerY - meta.height / 2;

  const layoutNode: LayoutNode = {
    id: meta.node.id,
    node: meta.node,
    x,
    y,
    width: meta.width,
    height: meta.height,
    depth: meta.depth,
    side,
    lines: meta.lines,
    parentId: parentNode.id,
    branchIndex: meta.branchIndex,
    hasChildren: meta.hasChildren,
    isCollapsed: meta.isCollapsed,
    hiddenCount: meta.hiddenCount,
    fontSize: meta.fontSize,
    lineHeight: meta.lineHeight,
    truncated: meta.truncated,
    hasFullText: meta.hasFullText,
  };
  outNodes.push(layoutNode);

  const x1 = side === 'right' ? parentNode.x + parentNode.width : parentNode.x;
  const y1 = parentNode.y + parentNode.height / 2;
  const x2 = side === 'right' ? x : x + meta.width;
  const y2 = centerY;

  outEdges.push({
    id: `e_${parentNode.id}_${meta.node.id}`,
    fromId: parentNode.id,
    toId: meta.node.id,
    x1,
    y1,
    x2,
    y2,
    side,
    branchIndex: meta.branchIndex,
    depth: meta.depth,
  });

  if (meta.children.length === 0) return;

  let totalH = 0;
  for (let i = 0; i < meta.children.length; i += 1) {
    totalH += meta.children[i].subtreeHeight;
    if (i > 0) totalH += GAP_Y;
  }

  let cursorY = centerY - totalH / 2;
  const nextAnchorX = side === 'right' ? x + meta.width + GAP_X : x - GAP_X;

  for (const child of meta.children) {
    const childCenterY = cursorY + child.subtreeHeight / 2;
    placeSubtree(child, side, nextAnchorX, childCenterY, layoutNode, outNodes, outEdges);
    cursorY += child.subtreeHeight + GAP_Y;
  }
}

export function computeMindMapLayout(
  root: OutlineNode,
  collapsedIds: Set<string>,
  direction: MindMapDirection,
  showRaw: boolean,
  options?: MindMapLayoutOptions,
): MindMapLayout {
  const effectiveRoot = resolveVisualRoot(root, showRaw);
  const measureOptions: MeasureOptions = {
    fullText: options?.fullText === true,
    expandedTextIds: options?.expandedTextIds,
  };
  const rootMeta = buildMeta(effectiveRoot, 0, -1, collapsedIds, showRaw, measureOptions);
  const rootLayout: LayoutNode = {
    id: rootMeta.node.id,
    node: rootMeta.node,
    x: -rootMeta.width / 2,
    y: -rootMeta.height / 2,
    width: rootMeta.width,
    height: rootMeta.height,
    depth: 0,
    side: 'center',
    lines: rootMeta.lines,
    parentId: null,
    branchIndex: -1,
    hasChildren: rootMeta.hasChildren,
    isCollapsed: false,
    hiddenCount: 0,
    fontSize: rootMeta.fontSize,
    lineHeight: rootMeta.lineHeight,
    truncated: rootMeta.truncated,
    hasFullText: rootMeta.hasFullText,
  };

  const nodes: LayoutNode[] = [rootLayout];
  const edges: LayoutEdge[] = [];

  const rightMetas: SubtreeMeta[] = [];
  const leftMetas: SubtreeMeta[] = [];

  if (direction === 'right') {
    rightMetas.push(...rootMeta.children);
  } else {
    // Greedy height-balanced distribution between left and right sides
    let rightH = 0;
    let leftH = 0;
    for (const child of rootMeta.children) {
      if (rightH <= leftH) {
        rightMetas.push(child);
        rightH += child.subtreeHeight + BRANCH_GAP_Y;
      } else {
        leftMetas.push(child);
        leftH += child.subtreeHeight + BRANCH_GAP_Y;
      }
    }
  }

  const layoutSide = (metas: SubtreeMeta[], side: 'right' | 'left') => {
    if (metas.length === 0) return;
    let totalH = 0;
    for (let i = 0; i < metas.length; i += 1) {
      totalH += metas[i].subtreeHeight;
      if (i > 0) totalH += BRANCH_GAP_Y;
    }
    let cursorY = -totalH / 2;
    const anchorX =
      side === 'right' ? rootLayout.x + rootLayout.width + GAP_X : rootLayout.x - GAP_X;
    for (const child of metas) {
      const childCenterY = cursorY + child.subtreeHeight / 2;
      placeSubtree(child, side, anchorX, childCenterY, rootLayout, nodes, edges);
      cursorY += child.subtreeHeight + BRANCH_GAP_Y;
    }
  };

  layoutSide(rightMetas, 'right');
  layoutSide(leftMetas, 'left');

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }

  const pad = 72;
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;

  return {
    nodes,
    edges,
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(240, maxX - minX),
    height: Math.max(180, maxY - minY),
  };
}

export function edgeBezierPath(edge: LayoutEdge): string {
  const dx = Math.max(28, Math.abs(edge.x2 - edge.x1) * 0.52);
  const cx1 = edge.side === 'right' ? edge.x1 + dx : edge.x1 - dx;
  const cx2 = edge.side === 'right' ? edge.x2 - dx : edge.x2 + dx;
  return `M ${edge.x1} ${edge.y1} C ${cx1} ${edge.y1}, ${cx2} ${edge.y2}, ${edge.x2} ${edge.y2}`;
}
