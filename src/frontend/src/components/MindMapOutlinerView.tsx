import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlignLeft,
  ChevronRight,
  Columns2,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FolderTree,
  GitFork,
  ListTree,
  Minimize2,
  Maximize2,
  Redo2,
  Trash2,
  Undo2,
} from 'lucide-react';
import { invoke } from '../bridge/host';
import {
  buildMindMapSvg,
  exportNodeToJson,
  exportNodeToOpml,
  exportNodeToStandaloneHtml,
  renderSvgToPngBase64,
} from '../outliner/exporter';
import { parseMarkdownToOutline } from '../outliner/parser';
import { serializeOutlineDoc } from '../outliner/serializer';
import {
  cloneDoc,
  collectAllCollapsibleIds,
  deleteNode,
  findNode,
  flattenVisibleNodes,
  getAncestorIds,
  indentNode,
  insertChild,
  insertSibling,
  moveNodeStep,
  moveNodeTo,
  outdentNode,
  toggleNodeTaskMode,
  toggleTaskChecked,
  updateNodeNote,
  updateNodeText,
} from '../outliner/treeOps';
import type {
  MindMapDirection,
  MindMapExportFormat,
  MindMapSubLayout,
  OutlineDoc,
  OutlineNode,
} from '../outliner/types';
import { isTabDirty, selectActiveTab, useAppStore } from '../state/useAppStore';
import { dirname, pathKey } from '../utils/path';
import { ConfirmDialog } from './Modal';
import { MindMapCanvas } from './MindMapCanvas';
import { NewMindMapModal } from './NewMindMapModal';
import { OutlinerEditor } from './OutlinerEditor';
import '../styles/mindmap.css';

const SUB_LAYOUT_KEY = 'mdr:mindmap-sublayout';
const DIRECTION_KEY = 'mdr:mindmap-direction';
const FULL_TEXT_KEY = 'mdr:mindmap-fulltext';
const MAX_HISTORY = 100;
type FocusSource = 'outliner' | 'canvas';
type TextUndoState = {
  nodeId: string;
  kind: 'text' | 'note';
  time: number;
  pendingSnapshot?: OutlineDoc | null;
};

function loadStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const val = window.localStorage.getItem(key) as T | null;
    if (val && allowed.includes(val)) return val;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function loadStoredBool(key: string, fallback: boolean): boolean {
  try {
    const val = window.localStorage.getItem(key);
    if (val === '1' || val === 'true') return true;
    if (val === '0' || val === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function nodeContains(root: OutlineNode, targetId: string): boolean {
  if (root.id === targetId) return true;
  return root.children.some((child) => nodeContains(child, targetId));
}

function findRevealNode(
  root: OutlineNode,
  line0: number,
  query: string,
  caseSensitive: boolean,
): OutlineNode | null {
  const covers: Array<{ node: OutlineNode; depth: number; span: number }> = [];
  const walkCover = (node: OutlineNode, depth: number) => {
    if (node.srcStart !== undefined) {
      const start = node.srcStart;
      const end = Math.max(node.srcEnd ?? start + 1, start + 1);
      if (line0 >= start && line0 < end) {
        covers.push({ node, depth, span: end - start });
      }
    }
    for (const child of node.children) walkCover(child, depth + 1);
  };
  walkCover(root, 0);
  if (covers.length > 0) {
    covers.sort((a, b) => a.span - b.span || b.depth - a.depth);
    return covers[0].node;
  }
  if (!query) return null;

  const needle = caseSensitive ? query : query.toLowerCase();
  const textMatches: Array<{ node: OutlineNode; depth: number; distance: number }> = [];
  const walkText = (node: OutlineNode, depth: number) => {
    const fields = [node.text, node.note, node.rawMarkdown].filter(
      (value): value is string => Boolean(value),
    );
    const matched = fields.some((field) =>
      (caseSensitive ? field : field.toLowerCase()).includes(needle),
    );
    if (matched) {
      const distance =
        node.srcStart !== undefined ? Math.abs(node.srcStart - line0) : Number.MAX_SAFE_INTEGER;
      textMatches.push({ node, depth, distance });
    }
    for (const child of node.children) walkText(child, depth + 1);
  };
  walkText(root, 0);
  if (textMatches.length === 0) return null;
  textMatches.sort((a, b) => a.distance - b.distance || b.depth - a.depth);
  return textMatches[0].node;
}

const EXPORT_OPTIONS: Array<{
  format: MindMapExportFormat;
  label: string;
  desc: string;
  ext: string;
  filter: string;
}> = [
  { format: 'png', label: 'PNG 图片', desc: '2x 高清位图', ext: '.png', filter: 'PNG 图片 (*.png)|*.png' },
  { format: 'svg', label: 'SVG 矢量图', desc: '无限缩放', ext: '.svg', filter: 'SVG 矢量图 (*.svg)|*.svg' },
  { format: 'pdf', label: 'PDF 文档', desc: '打印级导图', ext: '.pdf', filter: 'PDF 文档 (*.pdf)|*.pdf' },
  { format: 'md', label: 'Markdown', desc: '标准大纲文本', ext: '.md', filter: 'Markdown (*.md)|*.md' },
  { format: 'opml', label: 'OPML', desc: '幕布 / XMind 通用', ext: '.opml', filter: 'OPML 大纲 (*.opml)|*.opml' },
  { format: 'json', label: 'JSON', desc: '结构化节点树', ext: '.json', filter: 'JSON (*.json)|*.json' },
  { format: 'html', label: '独立 HTML', desc: '离线可交互网页', ext: '.html', filter: 'HTML 网页 (*.html)|*.html' },
];

export default function MindMapOutlinerView() {
  const tab = useAppStore(selectActiveTab);
  const theme = useAppStore((state) => state.theme);
  const setTabContent = useAppStore((state) => state.setTabContent);
  const showToast = useAppStore((state) => state.showToast);
  const revealRequest = useAppStore((state) => state.revealRequest);
  const clearRevealRequest = useAppStore((state) => state.clearRevealRequest);

  const [subLayout, setSubLayout] = useState<MindMapSubLayout>(() =>
    loadStored(SUB_LAYOUT_KEY, ['dual', 'outline', 'map'] as const, 'dual'),
  );
  const [direction, setDirection] = useState<MindMapDirection>(() =>
    loadStored(DIRECTION_KEY, ['right', 'balanced'] as const, 'balanced'),
  );
  const [showRaw, setShowRaw] = useState(false);
  const [fullText, setFullText] = useState<boolean>(() =>
    loadStoredBool(FULL_TEXT_KEY, false),
  );
  const [expandedTextIds, setExpandedTextIds] = useState<Set<string>>(() => new Set());
  const [outlinerWidth, setOutlinerWidth] = useState(410);
  const [resizing, setResizing] = useState(false);
  const [fitNonce, setFitNonce] = useState(0);
  const [focusRequest, setFocusRequest] = useState<{ nonce: number; target: FocusSource }>({
    nonce: 0,
    target: 'outliner',
  });

  const [doc, setDoc] = useState<OutlineDoc>(() =>
    tab ? parseMarkdownToOutline(tab.content, tab.name) : parseMarkdownToOutline('', '未命名'),
  );
  const [activeNodeId, setActiveNodeId] = useState<string>('root');
  const [zoomNodeId, setZoomNodeId] = useState<string>('root');
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const [undoStack, setUndoStack] = useState<OutlineDoc[]>([]);
  const [redoStack, setRedoStack] = useState<OutlineDoc[]>([]);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportOnlyZoomed, setExportOnlyZoomed] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [printSvg, setPrintSvg] = useState<string | null>(null);

  // Start as "no tab yet" so the first effect run follows the full tab-switch
  // path (including auto-collapse heuristics for large docs on first open).
  const lastTabIdRef = useRef<string | null>(null);
  const lastEmittedContentRef = useRef<string | null>(null);
  const pendingEmitRef = useRef<{ tabId: string; doc: OutlineDoc } | null>(null);
  const emitTimerRef = useRef<number | null>(null);
  const docRef = useRef(doc);
  const lastTextUndoRef = useRef<TextUndoState | null>(null);
  docRef.current = doc;

  // Sync from tab content when switching tabs or when external reload / source mode modifies tab.content
  useEffect(() => {
    if (!tab) return;
    const isTabSwitch = lastTabIdRef.current !== tab.id;
    const isOwnEmit = !isTabSwitch && lastEmittedContentRef.current === tab.content;

    if (isOwnEmit) return;

    const parsed = parseMarkdownToOutline(tab.content, tab.name);
    setDoc(parsed);
    lastTextUndoRef.current = null;
    lastTabIdRef.current = tab.id;
    lastEmittedContentRef.current = tab.content;

    if (isTabSwitch) {
      setUndoStack([]);
      setRedoStack([]);
      setActiveNodeId('root');
      setZoomNodeId('root');
      setExpandedTextIds(new Set());
      // Auto-collapse deeper branches on medium/large docs so the mind map opens as a clean overview
      const totalCollapsible = collectAllCollapsibleIds(parsed.root, false).size;
      const visibleBefore = flattenVisibleNodes(parsed.root, new Set(), false).length;
      if (totalCollapsible > 10 || (visibleBefore > 26 && totalCollapsible > 0)) {
        const autoCollapsed = new Set<string>();
        const walk = (n: typeof parsed.root, depth: number) => {
          const isSingleH1 =
            n.kind === 'document' &&
            n.children.filter((c) => c.kind !== 'raw').length === 1 &&
            n.children.find((c) => c.kind !== 'raw')?.kind === 'heading';
          const effectiveDepth = isSingleH1 ? depth : depth + 1;
          const hasVisibleChildren = n.children.some((c) => c.kind !== 'raw');
          if (depth >= 2 && hasVisibleChildren && !isSingleH1) {
            // Keep top-level H1 & its direct H2 branches visible; fold deeper sub-lists by default
            autoCollapsed.add(n.id);
          }
          n.children.forEach((c) => walk(c, effectiveDepth + 1));
        };
        walk(parsed.root, 0);
        setCollapsedIds(autoCollapsed);
      } else {
        setCollapsedIds(new Set());
      }
      setFitNonce((n) => n + 1);
    } else {
      // Preserve zoom/active if they still exist
      setZoomNodeId((prev) => (findNode(parsed.root, prev) ? prev : 'root'));
      setActiveNodeId((prev) => (findNode(parsed.root, prev) ? prev : 'root'));
    }
  }, [tab?.id, tab?.content, tab?.name]);

  // Full-text search hit from the sidebar: select/expand the most specific outline node covering
  // the target source line (or matching the query), reset zoom when needed, and focus it.
  useEffect(() => {
    if (!revealRequest || !tab || pathKey(revealRequest.path) !== pathKey(tab.path)) return;
    let cancelled = false;
    let retryFrame = 0;
    let attempts = 0;
    const applyReveal = () => {
      if (cancelled) return;
      const currentTab = useAppStore.getState().tabs.find((item) => item.id === tab.id);
      const synced =
        lastTabIdRef.current === tab.id &&
        Boolean(currentTab) &&
        lastEmittedContentRef.current === currentTab!.content;
      if (!synced && attempts < 8) {
        attempts += 1;
        retryFrame = requestAnimationFrame(applyReveal);
        return;
      }
      const root = docRef.current.root;
      const line0 = Math.max(0, (revealRequest.line ?? 1) - 1);
      const target = findRevealNode(
        root,
        line0,
        revealRequest.query ?? '',
        Boolean(revealRequest.caseSensitive),
      );
      if (!target) {
        clearRevealRequest(revealRequest.nonce);
        return;
      }

      const currentZoom = findNode(root, zoomNodeId);
      if (!currentZoom || !nodeContains(currentZoom, target.id)) {
        setZoomNodeId('root');
      }
      const ancestors = getAncestorIds(root, target.id);
      setCollapsedIds((previous) => {
        let changed = false;
        const next = new Set(previous);
        for (const id of ancestors) {
          if (next.delete(id)) changed = true;
        }
        return changed ? next : previous;
      });
      if (target.kind === 'raw' && !showRaw) setShowRaw(true);
      setActiveNodeId(target.id);
      setFitNonce((value) => value + 1);
      const focusTarget: FocusSource = subLayout === 'map' ? 'canvas' : 'outliner';
      setFocusRequest((previous) => ({ nonce: previous.nonce + 1, target: focusTarget }));
      clearRevealRequest(revealRequest.nonce);

      // Two frames let the selection/zoom/layout state commit before centering the node.
      retryFrame = requestAnimationFrame(() => {
        if (cancelled) return;
        retryFrame = requestAnimationFrame(() => {
          if (cancelled) return;
          if (focusTarget === 'outliner') {
            const row = Array.from(
              document.querySelectorAll<HTMLElement>('.outliner-row'),
            ).find((element) => element.dataset.nodeId === target.id);
            row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            const input = row?.querySelector<HTMLTextAreaElement>('textarea');
            input?.focus({ preventScroll: true });
          } else {
            const wrap = document.querySelector<HTMLElement>('.mm-canvas-wrap');
            wrap?.focus({ preventScroll: true });
            const selected = document.querySelector<HTMLElement>('.mm-node.selected');
            selected?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
          }
        });
      });
    };

    // Let the tab-content sync effect commit the matching parse before reading docRef.
    retryFrame = requestAnimationFrame(() => {
      retryFrame = requestAnimationFrame(applyReveal);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(retryFrame);
    };
  }, [revealRequest, tab?.id, tab?.path, tab?.content, clearRevealRequest]);

  // Persist layout preferences
  useEffect(() => {
    try {
      window.localStorage.setItem(SUB_LAYOUT_KEY, subLayout);
    } catch {
      // ignore
    }
  }, [subLayout]);

  useEffect(() => {
    try {
      window.localStorage.setItem(DIRECTION_KEY, direction);
    } catch {
      // ignore
    }
  }, [direction]);

  useEffect(() => {
    try {
      window.localStorage.setItem(FULL_TEXT_KEY, fullText ? 'true' : 'false');
    } catch {
      // ignore
    }
  }, [fullText]);

  const flushPendingEmit = useCallback(() => {
    if (emitTimerRef.current !== null) {
      window.clearTimeout(emitTimerRef.current);
      emitTimerRef.current = null;
    }
    const pending = pendingEmitRef.current;
    if (!pending) return;
    pendingEmitRef.current = null;
    const serialized = serializeOutlineDoc(pending.doc);
    lastEmittedContentRef.current = serialized;
    setTabContent(pending.tabId, serialized);
  }, [setTabContent]);

  // Flush any pending markdown sync on unmount
  useEffect(() => {
    return () => {
      flushPendingEmit();
    };
  }, [flushPendingEmit]);

  const scheduleEmitToMarkdown = useCallback(
    (nextDoc: OutlineDoc, immediate = false) => {
      if (!tab) return;
      if (emitTimerRef.current !== null) {
        window.clearTimeout(emitTimerRef.current);
        emitTimerRef.current = null;
      }
      pendingEmitRef.current = { tabId: tab.id, doc: nextDoc };
      if (immediate) flushPendingEmit();
      else emitTimerRef.current = window.setTimeout(flushPendingEmit, 120);
    },
    [flushPendingEmit, tab],
  );

  const commitDoc = useCallback(
    (
      nextDoc: OutlineDoc,
      options?: {
        recordHistory?: boolean;
        immediate?: boolean;
        focusId?: string;
        focusSource?: FocusSource;
      },
    ) => {
      const record = options?.recordHistory ?? true;
      if (record) {
        setUndoStack((stack) => [...stack.slice(-(MAX_HISTORY - 1)), cloneDoc(docRef.current)]);
        // Any structural commit starts a fresh undo entry and ends a text-merge window.
        lastTextUndoRef.current = null;
      }
      setRedoStack([]);
      setDoc(nextDoc);
      scheduleEmitToMarkdown(nextDoc, options?.immediate ?? false);
      if (options?.focusId) {
        setActiveNodeId(options.focusId);
        setFocusRequest((previous) => ({
          nonce: previous.nonce + 1,
          target: options.focusSource ?? 'outliner',
        }));
      }
    },
    [scheduleEmitToMarkdown],
  );

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    lastTextUndoRef.current = null;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s.slice(-(MAX_HISTORY - 1)), cloneDoc(docRef.current)]);
    setDoc(prev);
    scheduleEmitToMarkdown(prev, true);
    setActiveNodeId((id) => (findNode(prev.root, id) ? id : 'root'));
    setZoomNodeId((id) => (findNode(prev.root, id) ? id : 'root'));
  }, [scheduleEmitToMarkdown, undoStack]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    lastTextUndoRef.current = null;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s.slice(-(MAX_HISTORY - 1)), cloneDoc(docRef.current)]);
    setDoc(next);
    scheduleEmitToMarkdown(next, true);
    setActiveNodeId((id) => (findNode(next.root, id) ? id : 'root'));
    setZoomNodeId((id) => (findNode(next.root, id) ? id : 'root'));
  }, [redoStack, scheduleEmitToMarkdown]);

  // Global Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y inside mindmap view (when not typing inside a raw textarea)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      // Raw-block/editor-local drafts have their own editing lifecycle; document
      // undo is intended for outline edits (which commit on every keystroke) even
      // while their textarea still has focus. The host disables browser
      // accelerators, so a native textarea undo stack is not available here.
      if (
        target?.classList?.contains('outliner-raw-textarea') ||
        target?.classList?.contains('mm-text-input') ||
        target?.classList?.contains('mm-node-editor')
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 's' && !event.shiftKey) {
        flushPendingEmit();
        return;
      }
      if (key === 'z' && !event.shiftKey) {
        if (undoStack.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          handleUndo();
        }
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        if (redoStack.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          handleRedo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [flushPendingEmit, handleRedo, handleUndo, redoStack.length, undoStack.length]);

  const zoomRoot = useMemo(() => findNode(doc.root, zoomNodeId) ?? doc.root, [doc.root, zoomNodeId]);
  const breadcrumbs = useMemo(() => {
    const ids = getAncestorIds(doc.root, zoomRoot.id);
    return ids.map((id) => findNode(doc.root, id)).filter((n): n is typeof doc.root => n !== null);
  }, [doc.root, zoomRoot.id]);

  // Node operations
  const onToggleCollapse = useCallback((id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const onZoomNode = useCallback((id: string) => {
    if (!findNode(docRef.current.root, id)) return;
    setZoomNodeId(id);
    setActiveNodeId(id);
    setFitNonce((n) => n + 1);
  }, []);

  const onToggleExpandedText = useCallback((id: string) => {
    setExpandedTextIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    // Card geometry changes when a single node switches between overview and
    // full text, so ask the canvas to refit the tree.
    setFitNonce((n) => n + 1);
  }, []);

  const onToggleFullText = useCallback(() => {
    setFullText((prev) => !prev);
    // Full-map refit after every node's card geometry changes.
    setFitNonce((n) => n + 1);
  }, []);

  const finalizeCompositionUndo = useCallback((kind: 'text' | 'note', id: string): boolean => {
    const last = lastTextUndoRef.current;
    if (last && last.nodeId === id && last.kind === kind && last.pendingSnapshot) {
      const snapshot = last.pendingSnapshot;
      setUndoStack((stack) => [...stack.slice(-(MAX_HISTORY - 1)), cloneDoc(snapshot)]);
      lastTextUndoRef.current = { nodeId: id, kind, time: Date.now(), pendingSnapshot: null };
      return true;
    }
    return false;
  }, []);

  const applyTextChange = useCallback(
    (kind: 'text' | 'note', id: string, isComposing: boolean, next: OutlineDoc) => {
      const now = Date.now();
      const last = lastTextUndoRef.current;
      const same = Boolean(last && last.nodeId === id && last.kind === kind);
      const withinWindow = Boolean(same && now - last!.time <= 500);
      if (isComposing) {
        // IME composition updates the UI/doc but never pushes an undo snapshot.
        // Remember the pre-composition tree once and commit it when composing ends.
        if (!same || !withinWindow || !last?.pendingSnapshot) {
          lastTextUndoRef.current = {
            nodeId: id,
            kind,
            time: now,
            pendingSnapshot: docRef.current,
          };
        } else {
          lastTextUndoRef.current = { ...last!, time: now };
        }
        commitDoc(next, { recordHistory: false, immediate: true });
        return;
      }
      if (same && withinWindow && last?.pendingSnapshot) {
        finalizeCompositionUndo(kind, id);
        commitDoc(next, { recordHistory: false, immediate: true });
        return;
      }
      if (same && withinWindow) {
        // Continuous typing in the same field shares one undo snapshot (500ms window).
        lastTextUndoRef.current = { nodeId: id, kind, time: now, pendingSnapshot: null };
        commitDoc(next, { recordHistory: false, immediate: true });
        return;
      }
      // First change in a new window: recordHistory:true clones the pre-edit doc
      // once and clears any previous merge state inside commitDoc.
      commitDoc(next, { recordHistory: true, immediate: true });
      lastTextUndoRef.current = { nodeId: id, kind, time: now, pendingSnapshot: null };
    },
    [commitDoc, finalizeCompositionUndo],
  );

  const onUpdateText = useCallback(
    (id: string, text: string, isComposing = false) => {
      const next = updateNodeText(docRef.current, id, text);
      if (next === docRef.current) {
        if (!isComposing) finalizeCompositionUndo('text', id);
        return;
      }
      const wasDocumentRoot = id === 'root' && docRef.current.root.kind === 'document';
      // Emit immediately so Ctrl+S, Ctrl+W/close and tab switches always see the
      // latest draft instead of racing a 120ms debounce timer.
      applyTextChange('text', id, isComposing, next);
      if (wasDocumentRoot) {
        const materialized = next.root.children[0];
        if (materialized && materialized.kind === 'heading') {
          setActiveNodeId(materialized.id);
        }
      }
    },
    [applyTextChange, finalizeCompositionUndo],
  );

  const onUpdateNote = useCallback(
    (id: string, note: string, isComposing = false) => {
      const next = updateNodeNote(docRef.current, id, note);
      if (next === docRef.current) {
        if (!isComposing) finalizeCompositionUndo('note', id);
        return;
      }
      applyTextChange('note', id, isComposing, next);
    },
    [applyTextChange, finalizeCompositionUndo],
  );

  const onToggleTaskChecked = useCallback(
    (id: string) => {
      const next = toggleTaskChecked(docRef.current, id);
      if (next === docRef.current) return;
      commitDoc(next, { recordHistory: true, immediate: true });
    },
    [commitDoc],
  );

  const onToggleTaskMode = useCallback(
    (id: string) => {
      const next = toggleNodeTaskMode(docRef.current, id);
      if (next === docRef.current) return;
      commitDoc(next, { recordHistory: true, immediate: true });
    },
    [commitDoc],
  );

  const onInsertSibling = useCallback(
    (targetId: string, position: 'before' | 'after', source: FocusSource = 'outliner') => {
      const { doc: next, newNodeId } = insertSibling(docRef.current, targetId, position, '');
      if (!newNodeId) return null;
      commitDoc(next, { recordHistory: true, immediate: true, focusId: newNodeId, focusSource: source });
      return newNodeId;
    },
    [commitDoc],
  );

  const onInsertChild = useCallback(
    (parentId: string, source: FocusSource = 'outliner') => {
      const { doc: next, newNodeId } = insertChild(docRef.current, parentId, '');
      if (!newNodeId) return null;
      setCollapsedIds((prev) => {
        if (!prev.has(parentId)) return prev;
        const copy = new Set(prev);
        copy.delete(parentId);
        return copy;
      });
      commitDoc(next, { recordHistory: true, immediate: true, focusId: newNodeId, focusSource: source });
      return newNodeId;
    },
    [commitDoc],
  );

  const onDeleteNode = useCallback(
    (id: string, source: FocusSource = 'outliner') => {
      if (id === 'root') return;
      const { doc: next, focusId } = deleteNode(docRef.current, id, collapsedIds, showRaw);
      if (next === docRef.current) return;
      if (zoomNodeId === id) setZoomNodeId('root');
      commitDoc(next, { recordHistory: true, immediate: true, focusId, focusSource: source });
    },
    [collapsedIds, commitDoc, showRaw, zoomNodeId],
  );

  const onIndent = useCallback(
    (id: string, source: FocusSource = 'outliner') => {
      const next = indentNode(docRef.current, id);
      if (next === docRef.current) return;
      commitDoc(next, { recordHistory: true, immediate: true, focusId: id, focusSource: source });
    },
    [commitDoc],
  );

  const onOutdent = useCallback(
    (id: string, source: FocusSource = 'outliner') => {
      const next = outdentNode(docRef.current, id);
      if (next === docRef.current) return;
      commitDoc(next, { recordHistory: true, immediate: true, focusId: id, focusSource: source });
    },
    [commitDoc],
  );

  const onMoveStep = useCallback(
    (id: string, dir: 'up' | 'down', source: FocusSource = 'outliner') => {
      const next = moveNodeStep(docRef.current, id, dir);
      if (next === docRef.current) return;
      commitDoc(next, { recordHistory: true, immediate: true, focusId: id, focusSource: source });
    },
    [commitDoc],
  );

  const onMoveTo = useCallback(
    (
      draggedId: string,
      targetId: string,
      placement: 'before' | 'after' | 'inside',
      source: FocusSource = 'outliner',
    ) => {
      const next = moveNodeTo(docRef.current, draggedId, targetId, placement);
      if (next === docRef.current) return;
      if (placement === 'inside') {
        setCollapsedIds((prev) => {
          if (!prev.has(targetId)) return prev;
          const copy = new Set(prev);
          copy.delete(targetId);
          return copy;
        });
      }
      commitDoc(next, { recordHistory: true, immediate: true, focusId: draggedId, focusSource: source });
    },
    [commitDoc],
  );

  // Split pane resize
  const startResize = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startW = outlinerWidth;
    setResizing(true);
    const onMove = (e: MouseEvent) => {
      setOutlinerWidth(Math.max(260, Math.min(760, startW + (e.clientX - startX))));
    };
    const onUp = () => {
      setResizing(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Multi-format export via native host save dialog
  const handleExport = async (format: MindMapExportFormat) => {
    if (!tab || exporting) return;
    setExportOpen(false);
    setExporting(true);
    const option = EXPORT_OPTIONS.find((o) => o.format === format)!;
    const targetRoot = exportOnlyZoomed ? zoomRoot : doc.root;
    const baseName = (exportOnlyZoomed ? zoomRoot.text : tab.name.replace(/\.[^.]+$/, '')) || 'mindmap';
    const defaultDir = dirname(tab.path);
    // Markdown export from a .md source should never default to overwriting the
    // currently opened file (the Save dialog would point at README.md itself).
    const safeMarkdownName =
      format === 'md' && !exportOnlyZoomed ? `${baseName}-outline` : baseName;
    // Exports must mirror the on-screen reading state: global full-text mode and
    // individually expanded nodes are both baked into the generated SVG/HTML.
    const layoutOptions = { fullText, expandedTextIds };

    try {
      if (format === 'pdf') {
        // Print a dedicated full-map sheet instead of the live viewport: the
        // interactive canvas can be panned/zoomed/cropped by its pane size.
        const { svg } = buildMindMapSvg(
          targetRoot,
          collapsedIds,
          direction,
          showRaw,
          theme,
          layoutOptions,
        );
        setPrintSvg(svg.replace(/^<\?xml[^>]*\?>\s*/, ''));
        document.documentElement.setAttribute('data-export-mindmap', 'true');
        try {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 140));
          const resp = await invoke<{ saved?: boolean; path?: string }>('export.pdf', {
            defaultName: `${baseName}.pdf`,
            defaultDir,
          }, 120000);
          if (resp?.saved) showToast(`已导出 PDF：${resp.path ?? ''}`, 'success');
        } finally {
          document.documentElement.removeAttribute('data-export-mindmap');
          setPrintSvg(null);
        }
        return;
      }

      if (format === 'svg') {
        const { svg } = buildMindMapSvg(
          targetRoot,
          collapsedIds,
          direction,
          showRaw,
          theme,
          layoutOptions,
        );
        const resp = await invoke<{ saved?: boolean; path?: string }>('export.saveFile', {
          defaultName: `${baseName}.svg`,
          defaultDir,
          filter: option.filter,
          defaultExt: option.ext,
          content: svg,
        });
        if (resp?.saved) showToast(`已导出 SVG：${resp.path ?? ''}`, 'success');
        return;
      }

      if (format === 'png') {
        const { svg, width, height } = buildMindMapSvg(
          targetRoot,
          collapsedIds,
          direction,
          showRaw,
          theme,
          layoutOptions,
        );
        const base64Content = await renderSvgToPngBase64(svg, width, height, 2);
        const resp = await invoke<{ saved?: boolean; path?: string }>('export.saveFile', {
          defaultName: `${baseName}.png`,
          defaultDir,
          filter: option.filter,
          defaultExt: option.ext,
          base64Content,
        });
        if (resp?.saved) showToast(`已导出 PNG：${resp.path ?? ''}`, 'success');
        return;
      }

      let content = '';
      if (format === 'md') {
        // A full-document export must keep frontmatter, raw blocks and exact
        // blank-line structure; use the lossless serializer for the whole doc.
        content = exportOnlyZoomed
          ? serializeOutlineDoc({
              frontmatter: '',
              hadTrailingNewline: true,
              root: {
                ...doc.root,
                id: 'root',
                text: baseName,
                children: [{ ...zoomRoot, blankBefore: 0 }],
              },
            })
          : serializeOutlineDoc(doc);
      }
      else if (format === 'opml') content = exportNodeToOpml(targetRoot, baseName);
      else if (format === 'json') content = exportNodeToJson(targetRoot, baseName);
      else if (format === 'html') {
        content = exportNodeToStandaloneHtml(
          targetRoot,
          baseName,
          collapsedIds,
          direction,
          showRaw,
          theme,
          layoutOptions,
        );
      }

      const resp = await invoke<{ saved?: boolean; path?: string }>('export.saveFile', {
        defaultName: `${safeMarkdownName}${option.ext}`,
        defaultDir,
        filter: option.filter,
        defaultExt: option.ext,
        content,
      });
      if (resp?.saved) showToast(`已导出 ${option.label}：${resp.path ?? ''}`, 'success');
    } catch (error) {
      showToast(`导出失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  // Delete current mind map file (move to recycle bin)
  const handleDeleteCurrentFile = async () => {
    if (!tab) return;
    setDeleteConfirmOpen(false);
    try {
      await invoke('fs.delete', { path: tab.path });
      await useAppStore.getState().handleDeleteResult(tab.path, false);
      showToast(`已将“${tab.name}”移入回收站`, 'success');
    } catch (error) {
      showToast(`删除失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  };

  if (!tab) {
    return (
      <div className="mm-empty-state">
        <GitFork size={36} />
        <p style={{ margin: 0 }}>当前未打开文档，可直接新建一篇思维导图。</p>
        <button type="button" className="mm-tool-btn primary" onClick={() => setNewModalOpen(true)}>
          <FilePlus2 size={14} />
          新建思维导图
        </button>
        {newModalOpen && <NewMindMapModal onClose={() => setNewModalOpen(false)} />}
      </div>
    );
  }

  return (
    <div className="mm-shell">
      {/* Toolbar */}
      <div className="mm-toolbar">
        <div className="mm-toolbar-group">
          <button
            type="button"
            className="mm-tool-btn primary"
            title="从模板新建一篇思维导图 (.md)"
            onClick={() => setNewModalOpen(true)}
          >
            <FilePlus2 size={13} />
            新建导图
          </button>

          <button
            type="button"
            className="mm-tool-btn danger"
            title="将当前导图文件移入回收站"
            onClick={() => setDeleteConfirmOpen(true)}
          >
            <Trash2 size={13} />
            删除
          </button>

          <span className="mm-divider" />

          <button
            type="button"
            className={`mm-tool-btn${subLayout === 'outline' ? ' active' : ''}`}
            title="仅显示幕布大纲编辑器"
            onClick={() => setSubLayout('outline')}
          >
            <ListTree size={13} />
            大纲
          </button>
          <button
            type="button"
            className={`mm-tool-btn${subLayout === 'dual' ? ' active' : ''}`}
            title="大纲 + 思维导图双栏实时双向同步"
            onClick={() => setSubLayout('dual')}
          >
            <Columns2 size={13} />
            双栏
          </button>
          <button
            type="button"
            className={`mm-tool-btn${subLayout === 'map' ? ' active' : ''}`}
            title="仅显示交互式思维导图"
            onClick={() => setSubLayout('map')}
          >
            <GitFork size={13} />
            导图
          </button>
        </div>

        <div className="mm-toolbar-group">
          <button
            type="button"
            className="mm-tool-btn mm-icon-btn"
            disabled={undoStack.length === 0}
            title="撤销 (Ctrl+Z)"
            onClick={handleUndo}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="mm-tool-btn mm-icon-btn"
            disabled={redoStack.length === 0}
            title="重做 (Ctrl+Shift+Z)"
            onClick={handleRedo}
          >
            <Redo2 size={14} />
          </button>

          <span className="mm-divider" />

          <button
            type="button"
            className={`mm-tool-btn${direction === 'balanced' ? ' active' : ''}`}
            title="切换逻辑图方向：左右平衡 / 向右展开"
            onClick={() => setDirection((d) => (d === 'balanced' ? 'right' : 'balanced'))}
          >
            <FolderTree size={13} />
            {direction === 'balanced' ? '左右分布' : '向右逻辑'}
          </button>

          <button
            type="button"
            className="mm-tool-btn mm-icon-btn"
            title="全部展开"
            onClick={() => {
              setCollapsedIds(new Set());
              setFitNonce((n) => n + 1);
            }}
          >
            <Maximize2 size={13} />
          </button>
          <button
            type="button"
            className="mm-tool-btn mm-icon-btn"
            title="全部折叠"
            onClick={() => {
              setCollapsedIds(collectAllCollapsibleIds(doc.root, showRaw));
              setFitNonce((n) => n + 1);
            }}
          >
            <Minimize2 size={13} />
          </button>

          <button
            type="button"
            className={`mm-tool-btn${showRaw ? ' active' : ''}`}
            title={showRaw ? '已显示段落/代码/表格块（点击隐藏）' : '默认隐藏段落/代码/表格块，保存时仍完整保留（点击显示）'}
            onClick={() => {
              setShowRaw((v) => !v);
              setFitNonce((n) => n + 1);
            }}
          >
            {showRaw ? <Eye size={13} /> : <EyeOff size={13} />}
            {showRaw ? '含内容块' : '精简节点'}
          </button>

          <button
            type="button"
            className={`mm-tool-btn${fullText ? ' active' : ''}`}
            title={
              fullText
                ? '已开启「完整文本」：所有节点完整展示全文（点击恢复总览截断）'
                : '完整文本：展开所有节点全文，长文本自动撑高卡片（点击切换）'
            }
            aria-pressed={fullText}
            onClick={onToggleFullText}
          >
            <AlignLeft size={13} />
            完整文本
          </button>

          <button
            type="button"
            className="mm-tool-btn"
            disabled={exporting}
            title="选择导出格式（PNG / SVG / PDF / Markdown / OPML / JSON / HTML）"
            onClick={(event) => {
              event.stopPropagation();
              setExportOpen((v) => !v);
            }}
          >
            <Download size={13} />
            {exporting ? '导出中…' : '导出'}
          </button>
        </div>
      </div>

      {/* Focus Breadcrumbs */}
      {breadcrumbs.length > 1 && (
        <div className="mm-breadcrumbs" aria-label="聚焦路径">
          {breadcrumbs.map((crumb, idx) => (
            <span key={crumb.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              {idx > 0 && <ChevronRight size={12} />}
              <button
                type="button"
                className={`mm-crumb${idx === breadcrumbs.length - 1 ? ' current' : ''}`}
                onClick={() => onZoomNode(crumb.id)}
              >
                {crumb.text || '（空主题）'}
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Workspace */}
      <div className={`mm-workspace mode-${subLayout}`}>
        {subLayout !== 'map' && (
          <div
            className="mm-outliner-pane"
            style={subLayout === 'dual' ? { width: `${outlinerWidth}px` } : undefined}
          >
            <OutlinerEditor
              zoomRoot={zoomRoot}
              activeNodeId={activeNodeId}
              collapsedIds={collapsedIds}
              showRaw={showRaw}
              focusRequestNonce={focusRequest.nonce}
              focusRequestTarget={focusRequest.target}
              onSelectNode={setActiveNodeId}
              onToggleCollapse={onToggleCollapse}
              onZoomNode={onZoomNode}
              onUpdateText={onUpdateText}
              onUpdateNote={onUpdateNote}
              onToggleTaskChecked={onToggleTaskChecked}
              onToggleTaskMode={onToggleTaskMode}
              onInsertSibling={onInsertSibling}
              onInsertChild={onInsertChild}
              onDeleteNode={onDeleteNode}
              onIndent={onIndent}
              onOutdent={onOutdent}
              onMoveStep={onMoveStep}
              onMoveTo={onMoveTo}
            />
          </div>
        )}

        {subLayout === 'dual' && (
          <div
            className={`mm-resizer${resizing ? ' dragging' : ''}`}
            title="拖动调整大纲与导图比例"
            onMouseDown={startResize}
          />
        )}

        {subLayout !== 'outline' && (
          <div className="mm-map-pane">
            <MindMapCanvas
              zoomRoot={zoomRoot}
              activeNodeId={activeNodeId}
              collapsedIds={collapsedIds}
              direction={direction}
              showRaw={showRaw}
              fullText={fullText}
              expandedTextIds={expandedTextIds}
              onToggleExpandedText={onToggleExpandedText}
              fitNonce={fitNonce}
              onSelectNode={setActiveNodeId}
              onToggleCollapse={onToggleCollapse}
              onZoomNode={onZoomNode}
              onUpdateText={onUpdateText}
              onToggleTaskChecked={onToggleTaskChecked}
              onToggleTaskMode={onToggleTaskMode}
              onInsertSibling={onInsertSibling}
              onInsertChild={onInsertChild}
              onDeleteNode={onDeleteNode}
              onMoveTo={onMoveTo}
            />
          </div>
        )}
      </div>

      {/* Export format dropdown menu */}
      {exportOpen && (
        <>
          <div className="mm-menu-backdrop" onClick={() => setExportOpen(false)} />
          <div
            className="mm-context-menu"
            style={{ position: 'absolute', top: '48px', right: '14px', width: '248px' }}
          >
            <div className="mm-menu-heading">选择导出格式</div>
            {zoomRoot.id !== 'root' && (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '4px 10px 6px',
                  fontSize: '12px',
                  color: 'var(--muted)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={exportOnlyZoomed}
                  onChange={(e) => setExportOnlyZoomed(e.target.checked)}
                />
                仅导出当前聚焦分支
              </label>
            )}
            <div className="mm-menu-sep" />
            {EXPORT_OPTIONS.map((opt) => (
              <button
                key={opt.format}
                type="button"
                className="mm-menu-item"
                onClick={() => void handleExport(opt.format)}
              >
                <span>{opt.label}</span>
                <span className="mm-menu-item-meta">{opt.desc}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {newModalOpen && <NewMindMapModal onClose={() => setNewModalOpen(false)} />}

      {deleteConfirmOpen && (
        <ConfirmDialog
          title="删除当前导图文件？"
          message={`确定将“${tab.name}”移入回收站吗？${
            isTabDirty(tab) ? '该导图有尚未保存的修改，删除后这些未保存内容将丢失。' : ''
          }删除后仍可从系统回收站恢复。`}
          confirmLabel="移入回收站"
          danger
          onConfirm={() => void handleDeleteCurrentFile()}
          onCancel={() => setDeleteConfirmOpen(false)}
        />
      )}
      {printSvg &&
        createPortal(
          <div
            className="mm-print-sheet"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: printSvg }}
          />,
          document.body,
        )}
    </div>
  );
}
