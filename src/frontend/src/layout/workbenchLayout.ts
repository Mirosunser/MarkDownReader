/**
 * workbenchLayout.ts
 *
 * Pure, dependency-free layout engine for the Scheme C modular workbench
 * (see docs/plan-modular-layout-and-mindmap-text.md §2.2 and the prototype
 * docs/ui-scheme-c-preview.html).
 *
 * The workbench tree is a binary tree of leaves (`files`, `main`, `outline`)
 * and splits. In every well-formed state:
 *   - `main` appears exactly once and is always docked in the tree;
 *   - `files` and `outline` appear at most once each in the tree;
 *   - every split has a unique, non-empty id and a ratio within [0.15, 0.85];
 *   - `floating` only holds rects for the optional panels (`files`, `outline`).
 *
 * All exported functions are pure: they never mutate their arguments and
 * every returned tree/state is made of fresh objects, so callers may keep
 * treating layout state as immutable (or safely mutate the returned value).
 * The module has no React/DOM/runtime imports and is safe to use from tests
 * and from the persisted-state normalization path.
 */

export type PanelId = 'files' | 'main' | 'outline';

export type LayoutDir = 'row' | 'col';

export type LayoutNode =
  | { type: 'leaf'; panel: PanelId }
  | { type: 'split'; id: string; dir: LayoutDir; ratio: number; a: LayoutNode; b: LayoutNode };

/** A split node, handy for callers walking the tree. */
export type SplitNode = Extract<LayoutNode, { type: 'split' }>;

export type PanelDropAction = 'top' | 'bottom' | 'left' | 'right' | 'swap';

export interface FloatingRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WorkbenchLayoutState {
  tree: LayoutNode;
  floating: Partial<Record<'files' | 'outline', FloatingRect>>;
}

export type LayoutPresetId =
  | 'classic'
  | 'left-stack'
  | 'bottom-outline'
  | 'bottom-both'
  | 'float-outline'
  | 'focus';

export type LayoutPreset = { id: LayoutPresetId; label: string };

/** Ratio bounds for every split. */
export const MIN_LAYOUT_RATIO = 0.15;
export const MAX_LAYOUT_RATIO = 0.85;

/** Defaults used when clamping floating windows inside the workbench. */
export const DEFAULT_FLOATING_MIN_W = 220;
export const DEFAULT_FLOATING_MIN_H = 160;

/** Upper bound used for persisted floating coordinates/sizes (no viewport is known there). */
export const MAX_FLOATING_COORD = 4096;

/** Maximum number of nodes a valid tree can possibly contain (3 leaves => 5 nodes); kept generous as a safety cap. */
const MAX_TREE_NODES = 16;
const MAX_SPLIT_ID_LENGTH = 64;

/** Default preset order/labels (matches the plan's preset menu). */
function freezePreset(id: LayoutPresetId, label: string): LayoutPreset {
  return Object.freeze({ id, label });
}

export const LAYOUT_PRESETS: readonly LayoutPreset[] = Object.freeze([
  freezePreset('classic', '经典三栏'),
  freezePreset('left-stack', '左上文件+左下大纲'),
  freezePreset('bottom-outline', '底部横向大纲'),
  freezePreset('bottom-both', '上阅读+下文件大纲'),
  freezePreset('float-outline', '悬浮大纲窗'),
  freezePreset('focus', '专注阅读'),
]);

/** Alias for consumers that prefer a `WORKBENCH_` prefix. */
export const WORKBENCH_LAYOUT_PRESETS: readonly LayoutPreset[] = LAYOUT_PRESETS;

/* ============================================================================
 * Internal helpers
 * ========================================================================== */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPanelId(value: unknown): value is PanelId {
  return value === 'files' || value === 'main' || value === 'outline';
}

function isLayoutDir(value: unknown): value is LayoutDir {
  return value === 'row' || value === 'col';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampNumber(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampRatioValue(value: number): number {
  return clampNumber(value, MIN_LAYOUT_RATIO, MAX_LAYOUT_RATIO);
}

/** Clamp a finite ratio; non-finite input falls back to 0.5 so a tree never carries NaN/Infinity. */
function safeRatio(value: number): number {
  return Number.isFinite(value) ? clampRatioValue(value) : 0.5;
}

function leaf(panel: PanelId): Extract<LayoutNode, { type: 'leaf' }> {
  return { type: 'leaf', panel };
}

function makeSplit(id: string, dir: LayoutDir, ratio: number, a: LayoutNode, b: LayoutNode): SplitNode {
  return { type: 'split', id, dir, ratio: safeRatio(ratio), a, b };
}

function cloneNode(node: LayoutNode): LayoutNode {
  if (node.type === 'leaf') return leaf(node.panel);
  return makeSplit(node.id, node.dir, node.ratio, cloneNode(node.a), cloneNode(node.b));
}

function collectSplitIds(node: LayoutNode, out: Set<string>): void {
  if (node.type === 'leaf') return;
  out.add(node.id);
  collectSplitIds(node.a, out);
  collectSplitIds(node.b, out);
}

function splitIdBaseFromPanels(panels: readonly PanelId[]): string {
  return `split-${[...panels].sort().join('-')}`;
}

/** Deterministic allocation: `split-<sorted panels>`, then `-2`, `-3`, ... on collision. */
function allocateUniqueSplitId(base: string, used: Set<string>): string {
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

/* ============================================================================
 * Defaults & presets
 * ========================================================================== */

/**
 * Classic three-column layout: `files 0.21 | (main 0.74 | outline)`.
 * Every call returns fresh objects.
 */
export function defaultWorkbenchLayout(): WorkbenchLayoutState {
  return {
    tree: makeSplit(
      'split-files-main-outline',
      'row',
      0.21,
      leaf('files'),
      makeSplit('split-main-outline', 'row', 0.74, leaf('main'), leaf('outline')),
    ),
    floating: {},
  };
}

/**
 * Build a fresh preset layout. Unknown preset ids (possible from untyped
 * persisted data) fall back to the classic layout.
 *
 * Preset shapes / ratios / floating coordinates follow `PRESET_FNS` in
 * docs/ui-scheme-c-preview.html.
 */
export function presetWorkbenchLayout(preset: LayoutPresetId): WorkbenchLayoutState {
  switch (preset) {
    case 'left-stack':
      // [ (files 0.54 / outline) 0.23 | main ]
      return {
        tree: makeSplit(
          'split-files-main-outline',
          'row',
          0.23,
          makeSplit('split-files-outline', 'col', 0.54, leaf('files'), leaf('outline')),
          leaf('main'),
        ),
        floating: {},
      };
    case 'bottom-outline':
      // files 0.22 | (main 0.77 / outline)
      return {
        tree: makeSplit(
          'split-files-main-outline',
          'row',
          0.22,
          leaf('files'),
          makeSplit('split-main-outline', 'col', 0.77, leaf('main'), leaf('outline')),
        ),
        floating: {},
      };
    case 'bottom-both':
      // (main 0.68 / (files 0.5 | outline))
      return {
        tree: makeSplit(
          'split-files-main-outline',
          'col',
          0.68,
          leaf('main'),
          makeSplit('split-files-outline', 'row', 0.5, leaf('files'), leaf('outline')),
        ),
        floating: {},
      };
    case 'float-outline':
      // files 0.22 | main, with the outline panel floating in a glass window.
      return {
        tree: makeSplit('split-files-main', 'row', 0.22, leaf('files'), leaf('main')),
        floating: { outline: { x: 880, y: 52, w: 256, h: 360 } },
      };
    case 'focus':
      return { tree: leaf('main'), floating: {} };
    case 'classic':
    default:
      return defaultWorkbenchLayout();
  }
}

/* ============================================================================
 * Tree queries
 * ========================================================================== */

/** True when `panel` is docked somewhere in `tree`. Cycle-safe, never throws. */
export function hasPanel(tree: LayoutNode, panel: PanelId): boolean {
  const stack: LayoutNode[] = [tree];
  const seen = new Set<LayoutNode>();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (node.type === 'leaf') {
      if (node.panel === panel) return true;
      continue;
    }
    if (node.type === 'split') {
      stack.push(node.a, node.b);
    }
  }
  return false;
}

/** Alias of {@link hasPanel} (prototype naming). */
export const treeHasPanel: (tree: LayoutNode, panel: PanelId) => boolean = hasPanel;

/**
 * Direct parent split of the leaf `panel`, or null when the panel is absent
 * or is the root leaf. Returns the node from the tree (treat it as read-only).
 */
export function findParentSplit(tree: LayoutNode, panel: PanelId): SplitNode | null {
  const stack: LayoutNode[] = [tree];
  const seen = new Set<LayoutNode>();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (node.type !== 'split') continue;
    // Check both children before descending so a direct leaf child always wins.
    for (const child of [node.a, node.b]) {
      if (!child || typeof child !== 'object') continue;
      if (child.type === 'leaf') {
        if (child.panel === panel) return node;
      } else if (child.type === 'split') {
        stack.push(child);
      }
    }
  }
  return null;
}

/**
 * Prototype rule: the panel is a "horizontal band" when its direct parent is
 * a `col` split (i.e. it sits above/below a sibling and spans the width).
 */
export function isHorizontalBand(tree: LayoutNode, panel: PanelId): boolean {
  const parent = findParentSplit(tree, panel);
  return parent !== null && parent.dir === 'col';
}

/* ============================================================================
 * Tree transformations
 * ========================================================================== */

/**
 * Remove the leaf `panel`, collapsing any split that loses one of its sides.
 * Returns null only when the tree consists of that single leaf.
 *
 * Low-level primitive: removing `main` from a multi-leaf tree yields a tree
 * without `main`; callers that need a complete workbench should use
 * {@link applyPanelDrop} (or re-insert `main` with {@link insertRelative}).
 */
export function removeLeaf(tree: LayoutNode, panel: PanelId): LayoutNode | null {
  if (tree.type === 'leaf') {
    return tree.panel === panel ? null : leaf(tree.panel);
  }
  const a = removeLeaf(tree.a, panel);
  const b = removeLeaf(tree.b, panel);
  if (a === null) return b;
  if (b === null) return a;
  return makeSplit(tree.id, tree.dir, tree.ratio, a, b);
}

/**
 * Swap the positions of leaves `a` and `b`.
 * Only swaps when both panels are currently docked (and `a !== b`); otherwise
 * the tree is returned unchanged. This prevents accidentally losing `main` or
 * creating duplicate leaves when one side is floating/absent.
 */
export function swapLeaves(tree: LayoutNode, a: PanelId, b: PanelId): LayoutNode {
  if (!isPanelId(a) || !isPanelId(b) || a === b) return cloneNode(tree);
  if (!hasPanel(tree, a) || !hasPanel(tree, b)) return cloneNode(tree);
  return swapLeavesInner(tree, a, b);
}

function swapLeavesInner(node: LayoutNode, a: PanelId, b: PanelId): LayoutNode {
  if (node.type === 'leaf') {
    if (node.panel === a) return leaf(b);
    if (node.panel === b) return leaf(a);
    return leaf(node.panel);
  }
  return makeSplit(
    node.id,
    node.dir,
    node.ratio,
    swapLeavesInner(node.a, a, b),
    swapLeavesInner(node.b, a, b),
  );
}

/**
 * Insert the (currently absent) leaf `moving` next to the existing leaf
 * `target` according to `action`.
 *
 * Rules (matching the prototype):
 *   - left/right create a `row` split; top/bottom create a `col` split.
 *   - left/top: moving goes first (a); ratio = 0.72 when moving is `main`, else 0.25.
 *   - right/bottom: target goes first (a); ratio = 0.74 when target is `main`, else 0.5.
 *   - `moving` is only inserted when it is not already in the tree; `target`
 *     must exist and differ from `moving`.
 *   - The new split id is deterministic and unique: `split-<sorted panels>`
 *     with a numeric suffix when that id is already taken.
 */
export function insertRelative(
  tree: LayoutNode,
  target: PanelId,
  moving: PanelId,
  action: 'top' | 'bottom' | 'left' | 'right',
): LayoutNode {
  if (!isPanelId(target) || !isPanelId(moving)) return cloneNode(tree);
  if (target === moving) return cloneNode(tree);
  if (action !== 'top' && action !== 'bottom' && action !== 'left' && action !== 'right') {
    return cloneNode(tree);
  }
  if (hasPanel(tree, moving)) return cloneNode(tree);
  if (!hasPanel(tree, target)) return cloneNode(tree);
  const usedIds = new Set<string>();
  collectSplitIds(tree, usedIds);
  return insertRelativeInner(tree, target, moving, action, usedIds);
}

function insertRelativeInner(
  node: LayoutNode,
  target: PanelId,
  moving: PanelId,
  action: 'top' | 'bottom' | 'left' | 'right',
  usedIds: Set<string>,
): LayoutNode {
  if (node.type === 'leaf') {
    if (node.panel !== target) return leaf(node.panel);
    const splitDir: LayoutDir = action === 'left' || action === 'right' ? 'row' : 'col';
    const movingFirst = action === 'left' || action === 'top';
    const movingLeaf = leaf(moving);
    const targetLeaf = leaf(node.panel);
    const a = movingFirst ? movingLeaf : targetLeaf;
    const b = movingFirst ? targetLeaf : movingLeaf;
    const ratio = movingFirst
      ? moving === 'main'
        ? 0.72
        : 0.25
      : target === 'main'
        ? 0.74
        : 0.5;
    // The new split's two children are the moving and target leaves; its
    // leaf set is therefore always {moving, target}, which gives a stable id
    // base while `allocateUniqueSplitId` avoids collisions with existing ids.
    const id = allocateUniqueSplitId(splitIdBaseFromPanels([moving, target]), usedIds);
    return { type: 'split', id, dir: splitDir, ratio, a, b };
  }
  if (hasPanel(node.a, target)) {
    return makeSplit(
      node.id,
      node.dir,
      node.ratio,
      insertRelativeInner(node.a, target, moving, action, usedIds),
      cloneNode(node.b),
    );
  }
  if (hasPanel(node.b, target)) {
    return makeSplit(
      node.id,
      node.dir,
      node.ratio,
      cloneNode(node.a),
      insertRelativeInner(node.b, target, moving, action, usedIds),
    );
  }
  return cloneNode(node);
}

/**
 * Apply a five-way dock-compass drop:
 *   - `moving === target` or missing target -> no-op.
 *   - `swap`: swaps the two leaves when both are docked; otherwise no-op.
 *   - directional (`top` / `bottom` / `left` / `right`): removes `moving` if
 *     it is docked (so `main` can be repositioned too, and floating panels can
 *     be docked), then inserts it relative to `target` with the prototype
 *     ratios. If `moving` is absent (floating panel), the target is unaffected
 *     apart from the new adjacent split.
 *
 * For any well-formed input tree the result contains `main` exactly once and
 * each optional panel at most once, with unique split ids and clamped ratios.
 */
export function applyPanelDrop(
  tree: LayoutNode,
  moving: PanelId,
  target: PanelId,
  action: PanelDropAction,
): LayoutNode {
  if (!isPanelId(moving) || !isPanelId(target)) return cloneNode(tree);
  if (moving === target) return cloneNode(tree);
  if (!hasPanel(tree, target)) return cloneNode(tree);

  if (action === 'swap') {
    if (!hasPanel(tree, moving)) return cloneNode(tree);
    return swapLeaves(tree, moving, target);
  }
  if (action !== 'top' && action !== 'bottom' && action !== 'left' && action !== 'right') {
    return cloneNode(tree);
  }

  let base = tree;
  if (hasPanel(tree, moving)) {
    const removed = removeLeaf(tree, moving);
    if (removed === null) return cloneNode(tree);
    base = removed;
  }
  return insertRelative(base, target, moving, action);
}

/**
 * Update the `ratio` of the split with the given id, clamping it to
 * [0.15, 0.85] (+/-Infinity clamps to the nearest bound). A NaN/non-number
 * ratio, an empty/unknown id, or a tree without splits leaves the tree
 * structurally unchanged. Returns a fresh tree in every case.
 */
export function updateSplitRatio(tree: LayoutNode, splitId: string, ratio: number): LayoutNode {
  if (typeof splitId !== 'string' || splitId.length === 0) return cloneNode(tree);
  if (typeof ratio !== 'number' || Number.isNaN(ratio)) return cloneNode(tree);
  const clamped = clampRatioValue(ratio);
  return updateSplitRatioInner(tree, splitId, clamped);
}

function updateSplitRatioInner(node: LayoutNode, splitId: string, ratio: number): LayoutNode {
  if (node.type === 'leaf') return leaf(node.panel);
  const nextA = updateSplitRatioInner(node.a, splitId, ratio);
  const nextB = updateSplitRatioInner(node.b, splitId, ratio);
  return makeSplit(node.id, node.dir, node.id === splitId ? ratio : node.ratio, nextA, nextB);
}

/* ============================================================================
 * Floating rectangles
 * ========================================================================== */

function toFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toNonNegativeFinite(value: unknown, fallback: number): number {
  const n = toFiniteNumber(value, fallback);
  return n < 0 ? 0 : n;
}

/**
 * Clamp a floating panel rect so it stays fully inside the workbench bounds.
 *
 *   - default minimum size: 220 x 160;
 *   - width/height are clamped to [min(minW, bounds.w), bounds.w] (and the
 *     equivalent for height), so tiny bounds always win and the rect fits;
 *   - x/y are clamped to [0, bounds - size];
 *   - negative/oversized/NaN rect fields are sanitized, and tiny/zero bounds
 *     produce a finite rect (0 x 0 at the origin when the workbench is empty).
 */
export function clampFloatingRect(
  rect: FloatingRect,
  bounds: { w: number; h: number },
  minW: number = DEFAULT_FLOATING_MIN_W,
  minH: number = DEFAULT_FLOATING_MIN_H,
): FloatingRect {
  const boundsW = toNonNegativeFinite(bounds?.w, 0);
  const boundsH = toNonNegativeFinite(bounds?.h, 0);
  const safeMinW = toNonNegativeFinite(minW, DEFAULT_FLOATING_MIN_W);
  const safeMinH = toNonNegativeFinite(minH, DEFAULT_FLOATING_MIN_H);

  const lowerW = Math.min(safeMinW, boundsW);
  const lowerH = Math.min(safeMinH, boundsH);
  const rawW = toFiniteNumber(rect?.w, lowerW);
  const rawH = toFiniteNumber(rect?.h, lowerH);
  const w = clampNumber(rawW, lowerW, boundsW);
  const h = clampNumber(rawH, lowerH, boundsH);

  const rawX = toFiniteNumber(rect?.x, 0);
  const rawY = toFiniteNumber(rect?.y, 0);
  const x = clampNumber(rawX, 0, Math.max(0, boundsW - w));
  const y = clampNumber(rawY, 0, Math.max(0, boundsH - h));

  return { x, y, w, h };
}

/* ============================================================================
 * Persisted-state normalization
 * ========================================================================== */

interface ParseContext {
  count: number;
  panels: Set<PanelId>;
  splitIds: Set<string>;
}

function isSaneSplitId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_SPLIT_ID_LENGTH) return false;
  if (value.trim().length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Strict structural validation pass producing a fresh tree. Rejects invalid
 * node types, invalid panel ids, invalid split dirs, missing/non-string/
 * empty/overlong/control-character or duplicate split ids, non-finite ratios,
 * duplicate panels, trees without `main`, and trees longer than the node cap.
 * Finite out-of-range ratios are clamped to [0.15, 0.85] while copying.
 */
function parseTree(raw: unknown): LayoutNode | null {
  const ctx: ParseContext = { count: 0, panels: new Set<PanelId>(), splitIds: new Set<string>() };
  const tree = parseNode(raw, ctx);
  if (tree === null) return null;
  if (!ctx.panels.has('main')) return null;
  return tree;
}

function parseNode(raw: unknown, ctx: ParseContext): LayoutNode | null {
  if (ctx.count >= MAX_TREE_NODES) return null;
  if (!isRecord(raw)) return null;

  if (raw.type === 'leaf') {
    const panel = raw.panel;
    if (!isPanelId(panel)) return null;
    if (ctx.panels.has(panel)) return null;
    ctx.count += 1;
    ctx.panels.add(panel);
    return leaf(panel);
  }

  if (raw.type === 'split') {
    const dir = raw.dir;
    const ratio = raw.ratio;
    const id = raw.id;
    if (!isLayoutDir(dir)) return null;
    if (!isFiniteNumber(ratio)) return null;
    if (!isSaneSplitId(id)) return null;
    if (ctx.splitIds.has(id)) return null;
    ctx.count += 1;
    ctx.splitIds.add(id);
    const a = parseNode(raw.a, ctx);
    if (a === null) return null;
    const b = parseNode(raw.b, ctx);
    if (b === null) return null;
    return { type: 'split', id, dir, ratio: clampRatioValue(ratio), a, b };
  }

  return null;
}

function parseFloatingRect(raw: unknown): FloatingRect | null {
  if (!isRecord(raw)) return null;
  const x = raw.x;
  const y = raw.y;
  const w = raw.w;
  const h = raw.h;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(w) || !isFiniteNumber(h)) {
    return null;
  }
  if (w <= 0 || h <= 0) return null;
  return {
    x: clampNumber(x, 0, MAX_FLOATING_COORD),
    y: clampNumber(y, 0, MAX_FLOATING_COORD),
    w: Math.min(w, MAX_FLOATING_COORD),
    h: Math.min(h, MAX_FLOATING_COORD),
  };
}

/**
 * Merge valid floating entries only; malformed entries (non-objects,
 * non-finite numbers, non-positive sizes) are dropped individually and any
 * unsupported keys (`main`, unknown names) are ignored. Valid entries are
 * clamped to x,y >= 0 and <= 4096, with sizes capped at 4096 and kept positive.
 */
function parseFloating(raw: unknown): WorkbenchLayoutState['floating'] {
  const floating: WorkbenchLayoutState['floating'] = {};
  if (!isRecord(raw)) return floating;
  const files = parseFloatingRect(raw.files);
  if (files !== null) floating.files = files;
  const outline = parseFloatingRect(raw.outline);
  if (outline !== null) floating.outline = outline;
  return floating;
}

function normalizeLayoutRecord(record: Record<string, unknown>): WorkbenchLayoutState {
  const tree = parseTree(record.tree);
  if (tree === null) return defaultWorkbenchLayout();
  return {
    tree,
    floating: parseFloating(record.floating),
  };
}

/**
 * Validate and normalize arbitrary persisted data without ever throwing.
 *
 * Accepts either a layout state `{ tree, floating }` or a whole persisted app
 * state object containing a `workbenchLayout` property; anything else (old
 * state without the field, null, primitives, arrays, garbage) falls back to
 * the default classic layout.
 *
 * Policy:
 *   - malformed tree structure (bad node/panel/dir, missing/non-string/empty/
 *     overlong/control-character or duplicate split ids, non-finite ratio,
 *     duplicate panel, missing/duplicate `main`, excessive node count) =>
 *     default classic state with empty floating;
 *   - valid trees are rebuilt with fresh nodes; finite out-of-range ratios
 *     are clamped to [0.15, 0.85]; valid split ids are preserved verbatim;
 *   - valid floating entries are merged in (clamped/sanitized: finite
 *     x,y,w,h with w,h > 0; x,y in [0, 4096], sizes capped at 4096), invalid
 *     entries are dropped individually, unsupported keys are ignored.
 *
 * Always returns deep-fresh objects; never returns references from `raw`.
 */
export function normalizeWorkbenchLayout(raw: unknown): WorkbenchLayoutState {
  try {
    if (isRecord(raw)) {
      if (!('tree' in raw) && 'workbenchLayout' in raw) {
        const inner = raw.workbenchLayout;
        if (isRecord(inner)) return normalizeLayoutRecord(inner);
      } else {
        return normalizeLayoutRecord(raw);
      }
    }
  } catch {
    // Arbitrary persisted data (throwing getters, proxies, ...) must never crash startup.
  }
  return defaultWorkbenchLayout();
}
