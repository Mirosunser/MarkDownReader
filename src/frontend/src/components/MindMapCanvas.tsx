import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { LocateFixed, Minus, Plus } from 'lucide-react';
import { BRANCH_COLORS, computeMindMapLayout, edgeBezierPath } from '../outliner/layout';
import type { MindMapDirection, OutlineNode } from '../outliner/types';
import { useAppStore } from '../state/useAppStore';
import { copyText } from '../utils/clipboard';

interface MindMapCanvasProps {
  zoomRoot: OutlineNode;
  activeNodeId: string;
  collapsedIds: Set<string>;
  direction: MindMapDirection;
  showRaw: boolean;
  /** Global "完整文本" mode: every node renders its full text. */
  fullText: boolean;
  /** Individually expanded node ids (single-node full text toggle). */
  expandedTextIds: Set<string>;
  onToggleExpandedText: (id: string) => void;
  fitNonce: number;
  onSelectNode: (id: string) => void;
  onToggleCollapse: (id: string) => void;
  onZoomNode: (id: string) => void;
  onUpdateText: (id: string, text: string) => void;
  onToggleTaskChecked: (id: string) => void;
  onToggleTaskMode: (id: string) => void;
  onInsertSibling: (
    targetId: string,
    position: 'before' | 'after',
    source?: 'outliner' | 'canvas',
  ) => string | null;
  onInsertChild: (parentId: string, source?: 'outliner' | 'canvas') => string | null;
  onDeleteNode: (id: string, source?: 'outliner' | 'canvas') => void;
  onMoveTo: (
    draggedId: string,
    targetId: string,
    placement: 'before' | 'after' | 'inside',
    source?: 'outliner' | 'canvas',
  ) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  node: OutlineNode;
}

export function MindMapCanvas({
  zoomRoot,
  activeNodeId,
  collapsedIds,
  direction,
  showRaw,
  fullText,
  expandedTextIds,
  onToggleExpandedText,
  fitNonce,
  onSelectNode,
  onToggleCollapse,
  onZoomNode,
  onUpdateText,
  onToggleTaskChecked,
  onToggleTaskMode,
  onInsertSibling,
  onInsertChild,
  onDeleteNode,
  onMoveTo,
}: MindMapCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [panning, setPanning] = useState(false);
  const panStartRef = useRef<{ mx: number; my: number; px: number; py: number } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  // Id of a node whose full-text inspector the user explicitly closed. Cleared
  // automatically whenever selection moves elsewhere (or the node is clicked again).
  const [dismissedInspectorId, setDismissedInspectorId] = useState<string | null>(null);
  // Narrow canvas panes lift the reading inspector above the zoom HUD.
  const [narrowCanvas, setNarrowCanvas] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const showToast = useAppStore((state) => state.showToast);

  const layout = useMemo(
    () =>
      computeMindMapLayout(zoomRoot, collapsedIds, direction, showRaw, {
        fullText,
        expandedTextIds,
      }),
    [zoomRoot, collapsedIds, direction, showRaw, fullText, expandedTextIds],
  );

  // Selecting another node must never leave the previous node's reading card
  // on screen; returning to a previously closed node re-opens it.
  useEffect(() => {
    setDismissedInspectorId(null);
  }, [activeNodeId]);

  // Auto-grow the in-place editor with its content, then scroll internally once
  // it reaches the 200px cap (see .mm-node-editor in mindmap.css).
  useEffect(() => {
    if (!editingId) return;
    const el = editorRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.overflowY = 'hidden';
    // offsetHeight/clientHeight difference = vertical border (box-sizing: border-box).
    const border = el.offsetHeight - el.clientHeight;
    const fullHeight = el.scrollHeight + border;
    el.style.height = `${Math.min(200, Math.max(30, fullHeight))}px`;
    el.style.overflowY = fullHeight > 200 ? 'auto' : 'hidden';
  }, [editingId, editDraft]);

  // The reading inspector is for clipped/note nodes and for a node the user
  // individually expanded (so 收起此节点 remains reachable after expansion).
  // A node that only inherits the global fullText mode and has no note stays quiet.
  const inspectedNode = useMemo(() => {
    if (!activeNodeId) return null;
    const ln = layout.nodes.find((node) => node.id === activeNodeId);
    if (!ln) return null;
    if (!ln.truncated && !ln.node.note && !expandedTextIds.has(ln.id)) return null;
    if (dismissedInspectorId === ln.id) return null;
    // While editing this node in place, the editor itself is the full-text view;
    // hide the card so it cannot cover the auto-growing textarea.
    if (editingId === ln.id) return null;
    return ln;
  }, [layout.nodes, activeNodeId, dismissedInspectorId, editingId, expandedTextIds]);

  const handleCopyFullText = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      showToast(
        ok ? '已复制节点全文' : '复制失败，请手动选中文本复制',
        ok ? 'success' : 'error',
      );
    },
    [showToast],
  );

  const inspectedMainText = inspectedNode
    ? inspectedNode.node.kind === 'raw'
      ? inspectedNode.node.rawMarkdown || inspectedNode.node.text
      : inspectedNode.node.text
    : '';
  const inspectedCopyText = inspectedNode
    ? [inspectedMainText, inspectedNode.node.note]
        .filter((part): part is string => Boolean(part && part.trim()))
        .join('\n\n')
    : '';

  // Escape closes the reading card (while editing, the card is hidden and
  // Escape keeps its existing "cancel edit" meaning).
  useEffect(() => {
    if (!inspectedNode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDismissedInspectorId(inspectedNode.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectedNode]);

  const fitToView = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    if (vw <= 0 || vh <= 0) return;

    if (direction === 'balanced') {
      // Balanced/two-sided maps should visually centre the root topic itself.
      // Fitting only the bounding box shifts the root left whenever the right
      // subtree happens to be wider (e.g. one deep branch vs. two shallow ones).
      const root = layout.nodes.find((node) => node.depth === 0);
      if (root) {
        const rootCx = root.x + root.width / 2;
        const rootCy = root.y + root.height / 2;
        const halfW = Math.max(1, rootCx - layout.minX, layout.maxX - rootCx);
        const halfH = Math.max(1, rootCy - layout.minY, layout.maxY - rootCy);
        const nextZoom = Math.max(
          0.12,
          Math.min(1.15, Math.min((vw - 48) / (halfW * 2), (vh - 48) / (halfH * 2))),
        );
        setZoom(nextZoom);
        setPan({ x: vw / 2 - rootCx * nextZoom, y: vh / 2 - rootCy * nextZoom });
        return;
      }
    }

    const scaleX = (vw - 48) / Math.max(1, layout.width);
    const scaleY = (vh - 48) / Math.max(1, layout.height);
    const nextZoom = Math.max(0.12, Math.min(1.15, Math.min(scaleX, scaleY)));
    const cx = (layout.minX + layout.maxX) / 2;
    const cy = (layout.minY + layout.maxY) / 2;
    setZoom(nextZoom);
    setPan({
      x: vw / 2 - cx * nextZoom,
      y: vh / 2 - cy * nextZoom,
    });
  }, [layout.nodes, layout.height, layout.maxX, layout.maxY, layout.minX, layout.minY, layout.width, direction]);

  // Fit on initial mount, when switching zoom root / direction, or when explicitly requested
  useEffect(() => {
    const raf = requestAnimationFrame(() => fitToView());
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitNonce, zoomRoot.id, direction]);

  // Refit whenever the map viewport changes size (sidebar toggle, dual-pane
  // switch, divider drag, window resize) so the tree never opens clipped.
  const lastSizeRef = useRef<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    const observer = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w <= 0 || h <= 0) return;
      setNarrowCanvas(w < 640);
      const previous = lastSizeRef.current;
      if (previous && previous.w === w && previous.h === h) return;
      lastSizeRef.current = { w, h };
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => fitToView());
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [fitToView]);

  // Close context menu on outside click / Escape
  useEffect(() => {
    if (!contextMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [contextMenu]);

  // Keyboard shortcuts when canvas area has focus (and not editing text)
  const beginEditingNewNode = (newNodeId: string | null) => {
    if (!newNodeId) return;
    setEditDraft('');
    setEditingId(newNodeId);
  };

  const onCanvasKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Only handle keys when the canvas itself owns focus. Events bubbling from
    // checkboxes/buttons/textarea must keep their native keyboard behavior.
    if (event.target !== event.currentTarget) return;
    if (editingId) return;
    if (!activeNodeId) return;

    if (event.key === 'Tab') {
      event.preventDefault();
      beginEditingNewNode(onInsertChild(activeNodeId, 'canvas'));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (activeNodeId === zoomRoot.id) beginEditingNewNode(onInsertChild(activeNodeId, 'canvas'));
      else beginEditingNewNode(onInsertSibling(activeNodeId, 'after', 'canvas'));
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      if (activeNodeId !== zoomRoot.id && activeNodeId !== 'root') {
        event.preventDefault();
        onDeleteNode(activeNodeId, 'canvas');
      }
    } else if ((event.ctrlKey || event.metaKey) && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      // Same Ctrl+↑ / Ctrl+↓ fold semantics as the outliner editor.
      const activeLayout = layout.nodes.find((node) => node.id === activeNodeId);
      if (activeLayout?.hasChildren) {
        if (event.key === 'ArrowUp' && !activeLayout.isCollapsed) {
          event.preventDefault();
          onToggleCollapse(activeNodeId);
        } else if (event.key === 'ArrowDown' && activeLayout.isCollapsed) {
          event.preventDefault();
          onToggleCollapse(activeNodeId);
        }
      }
    } else if (event.key === ' ') {
      if (activeNodeId !== zoomRoot.id) {
        event.preventDefault();
        onToggleCollapse(activeNodeId);
      }
    } else if (event.key === 'F2') {
      event.preventDefault();
      const target = layout.nodes.find((n) => n.id === activeNodeId)?.node;
      if (target && target.kind !== 'raw') {
        setEditDraft(target.text);
        setEditingId(target.id);
      }
    }
  };

  const onMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('.mm-node, .mm-zoom-badge, .mm-context-menu, .mm-text-inspector')) return;
    setEditingId(null);
    setContextMenu(null);
    setPanning(true);
    panStartRef.current = {
      mx: event.clientX,
      my: event.clientY,
      px: pan.x,
      py: pan.y,
    };
  };

  useEffect(() => {
    if (!panning) return;
    const onMove = (event: MouseEvent) => {
      const start = panStartRef.current;
      if (!start) return;
      setPan({
        x: start.px + (event.clientX - start.mx),
        y: start.py + (event.clientY - start.my),
      });
    };
    const onUp = () => {
      setPanning(false);
      panStartRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [panning]);

  // React 19 registers wheel listeners as passive, so preventDefault inside
  // onWheel emits a console warning. Bind a native non-passive listener instead.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      // Let the reading inspector scroll its own content instead of zooming the map.
      if ((event.target as HTMLElement | null)?.closest('.mm-text-inspector')) return;
      if (!(event.ctrlKey || event.metaKey || Math.abs(event.deltaY) >= 4)) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;
      const factor = event.deltaY < 0 ? 1.1 : 0.91;
      const nextZoom = Math.max(0.12, Math.min(2.6, zoom * factor));
      const ratio = nextZoom / zoom;
      setZoom(nextZoom);
      setPan({
        x: cursorX - (cursorX - pan.x) * ratio,
        y: cursorY - (cursorY - pan.y) * ratio,
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom, pan.x, pan.y]);

  const commitEdit = (nodeId: string) => {
    if (editingId !== nodeId) return;
    onUpdateText(nodeId, editDraft);
    setEditingId(null);
  };

  const adjustZoom = (factor: number) => {
    const el = wrapRef.current;
    if (!el) return;
    const cx = el.clientWidth / 2;
    const cy = el.clientHeight / 2;
    const nextZoom = Math.max(0.12, Math.min(2.6, zoom * factor));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  return (
    <div
      ref={wrapRef}
      className={`mm-canvas-wrap${panning ? ' panning' : ''}${narrowCanvas ? ' narrow' : ''}`}
      tabIndex={0}
      onMouseDown={onMouseDown}
      onKeyDown={onCanvasKeyDown}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('.mm-node, .mm-text-inspector')) return;
        fitToView();
      }}
    >
      <div
        className="mm-stage"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
        }}
      >
        <svg
          className="mm-edges-svg"
          style={{
            left: `${layout.minX}px`,
            top: `${layout.minY}px`,
            width: `${layout.width}px`,
            height: `${layout.height}px`,
          }}
          viewBox={`${layout.minX} ${layout.minY} ${layout.width} ${layout.height}`}
        >
          {layout.edges.map((edge) => {
            const color = BRANCH_COLORS[Math.max(0, edge.branchIndex) % BRANCH_COLORS.length];
            return (
              <path
                key={edge.id}
                d={edgeBezierPath(edge)}
                fill="none"
                stroke={color}
                strokeWidth={edge.depth === 1 ? 2.6 : 1.9}
                strokeLinecap="round"
                opacity={0.9}
              />
            );
          })}
        </svg>

        {layout.nodes.map((ln) => {
          const isSelected = activeNodeId === ln.id;
          const isEditing = editingId === ln.id;
          const isRoot = ln.depth === 0;
          const color = BRANCH_COLORS[Math.max(0, ln.branchIndex) % BRANCH_COLORS.length];
          const addSide = ln.side === 'left' ? 'left' : 'right';

          return (
            <div
              key={ln.id}
              className={[
                'mm-node',
                `depth-${Math.min(4, ln.depth)}`,
                `kind-${ln.node.kind}`,
                ln.node.kind === 'task' && ln.node.checked ? 'task-checked' : '',
                isSelected ? 'selected' : '',
                isEditing ? 'editing' : '',
                dropTargetId === ln.id ? 'drop-target' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{
                left: `${ln.x}px`,
                top: `${ln.y}px`,
                width: `${ln.width}px`,
                height: `${ln.height}px`,
                fontSize: `${ln.fontSize}px`,
                lineHeight: `${ln.lineHeight}px`,
                borderColor: isRoot ? undefined : color,
              }}
              title={ln.truncated ? ln.node.text : undefined}
              draggable={!isRoot && !isEditing}
              onDragStart={(event) => {
                setDraggingId(ln.id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', ln.id);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDropTargetId(null);
              }}
              onDragOver={(event) => {
                if (!draggingId || draggingId === ln.id || ln.node.kind === 'raw') return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDropTargetId(ln.id);
              }}
              onDragLeave={() => {
                if (dropTargetId === ln.id) setDropTargetId(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (draggingId && draggingId !== ln.id && ln.node.kind !== 'raw') {
                  onMoveTo(draggingId, ln.id, 'inside', 'canvas');
                }
                setDraggingId(null);
                setDropTargetId(null);
              }}
              onClick={(event) => {
                event.stopPropagation();
                setDismissedInspectorId(null);
                onSelectNode(ln.id);
                wrapRef.current?.focus({ preventScroll: true });
              }}
              onDoubleClick={(event) => {
                event.stopPropagation();
                if (ln.node.kind === 'raw') return;
                setEditDraft(ln.node.text);
                setEditingId(ln.id);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setDismissedInspectorId(null);
                onSelectNode(ln.id);
                setContextMenu({
                  x: Math.min(event.clientX, window.innerWidth - 210),
                  y: Math.min(event.clientY, window.innerHeight - 280),
                  node: ln.node,
                });
              }}
            >
              {ln.node.kind === 'task' && (
                <input
                  type="checkbox"
                  checked={Boolean(ln.node.checked)}
                  onChange={() => onToggleTaskChecked(ln.id)}
                  onClick={(event) => event.stopPropagation()}
                  style={{ accentColor: color, cursor: 'pointer', flexShrink: 0 }}
                />
              )}

              <div className="mm-node-content">
                {isEditing ? (
                  <textarea
                    ref={editorRef}
                    className="mm-node-editor"
                    rows={1}
                    autoFocus
                    value={editDraft}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={(event) => {
                      composingRef.current = false;
                      setEditDraft(event.currentTarget.value);
                    }}
                    onChange={(event) => setEditDraft(event.target.value)}
                    onBlur={() => commitEdit(ln.id)}
                    onKeyDown={(event) => {
                      if (composingRef.current) return;
                      if (event.key === 'Enter' && !event.shiftKey) {
                        // Enter commits; Shift+Enter falls through so the textarea
                        // inserts a literal newline without committing.
                        event.preventDefault();
                        commitEdit(ln.id);
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        setEditingId(null);
                      }
                      event.stopPropagation();
                    }}
                  />
                ) : (
                  <span className="mm-node-label">{ln.lines.join('\n')}</span>
                )}
                {ln.node.note && !isEditing && (
                  <span className="mm-node-note">{ln.node.note.split('\n')[0]}</span>
                )}
              </div>

              {/* Full-text / note reading hint. Sits on the card's bottom-right
                  corner and protrudes below the card so it never covers the
                  text or the side-mounted add / collapse buttons. */}
              {(ln.truncated || Boolean(ln.node.note) || expandedTextIds.has(ln.id)) && !isEditing && (
                <button
                  type="button"
                  className={`mm-text-badge${inspectedNode?.id === ln.id ? ' active' : ''}`}
                  title={
                    expandedTextIds.has(ln.id)
                      ? '收起此节点全文'
                      : ln.truncated
                        ? '查看全文'
                        : '查看完整备注'
                  }
                  aria-label={
                    expandedTextIds.has(ln.id)
                      ? '收起此节点全文'
                      : ln.truncated
                        ? '查看全文'
                        : '查看完整备注'
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    setDismissedInspectorId(null);
                    onSelectNode(ln.id);
                    wrapRef.current?.focus({ preventScroll: true });
                  }}
                >
                  {expandedTextIds.has(ln.id) ? '收起' : ln.truncated ? '全文' : '⋯'}
                </button>
              )}

              {/* Add child quick button */}
              {ln.node.kind !== 'raw' && !isEditing && (
                <button
                  type="button"
                  className={`mm-node-add-btn side-${addSide}`}
                  title="添加子节点 (Tab)"
                  onClick={(event) => {
                    event.stopPropagation();
                    beginEditingNewNode(onInsertChild(ln.id, 'canvas'));
                  }}
                >
                  <Plus size={12} />
                </button>
              )}

              {/* Collapse indicator */}
              {!isRoot && ln.hasChildren && (
                <button
                  type="button"
                  className={`mm-node-collapse-btn side-${addSide}${ln.isCollapsed ? ' collapsed' : ''}`}
                  style={
                    ln.isCollapsed
                      ? { background: color, borderColor: color, color: '#0f172a' }
                      : undefined
                  }
                  title={ln.isCollapsed ? '展开子节点' : '折叠子节点'}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleCollapse(ln.id);
                  }}
                >
                  {ln.isCollapsed ? ln.hiddenCount : '−'}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Zoom HUD */}
      <div className="mm-zoom-badge">
        <button type="button" title="缩小" onClick={() => adjustZoom(0.85)}>
          <Minus size={13} />
        </button>
        <span style={{ minWidth: '40px', textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
        <button type="button" title="放大" onClick={() => adjustZoom(1.18)}>
          <Plus size={13} />
        </button>
        <button type="button" title="自适应居中（或双击画布空白）" onClick={fitToView}>
          <LocateFixed size={13} />
        </button>
      </div>

      {/* Full-text / note reading inspector. Only shown for truncated or
          note-bearing nodes; anchored bottom-left so it never overlaps the
          bottom-right zoom HUD (narrow panes lift it above the HUD via CSS). */}
      {inspectedNode && (
        <aside
          className="mm-text-inspector"
          role="dialog"
          aria-label="节点全文阅读"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <div className="mm-inspector-head">
            <div className="mm-inspector-heading">
              <span className="mm-inspector-title">全文阅读</span>
              {inspectedNode.node.kind === 'raw' && inspectedNode.node.rawLabel ? (
                <span className="mm-inspector-chip">{inspectedNode.node.rawLabel}</span>
              ) : null}
              {inspectedNode.truncated ? (
                <span className="mm-inspector-chip warn">卡片已截断</span>
              ) : inspectedNode.hasFullText ? (
                <span className="mm-inspector-chip">已展开</span>
              ) : null}
            </div>
            <div className="mm-inspector-actions">
              <button
                type="button"
                className="mm-inspector-btn primary"
                title="复制节点正文与备注"
                onClick={() => void handleCopyFullText(inspectedCopyText)}
              >
                复制全文
              </button>
              <button
                type="button"
                className="mm-inspector-btn"
                disabled={fullText}
                title={
                  fullText
                    ? '已开启全局「完整文本」；关闭「完整文本」后可单独展开或收起此节点'
                    : inspectedNode.hasFullText
                      ? '在画布上收起此节点（恢复总览截断）'
                      : '在画布上单独展开此节点全文'
                }
                onClick={() => onToggleExpandedText(inspectedNode.id)}
              >
                {inspectedNode.hasFullText ? '收起此节点' : '展开此节点'}
              </button>
              <button
                type="button"
                className="mm-inspector-btn"
                disabled={inspectedNode.node.kind === 'raw'}
                title={
                  inspectedNode.node.kind === 'raw'
                    ? '内容块不支持原地编辑'
                    : '原地编辑此节点（Enter 保存，Shift+Enter 换行）'
                }
                onClick={() => {
                  setEditDraft(inspectedNode.node.text);
                  setEditingId(inspectedNode.id);
                }}
              >
                编辑
              </button>
              <button
                type="button"
                className="mm-inspector-btn"
                title="关闭全文阅读卡片（Esc 也可关闭）"
                onClick={() => {
                  setDismissedInspectorId(inspectedNode.id);
                  wrapRef.current?.focus({ preventScroll: true });
                }}
              >
                关闭
              </button>
            </div>
          </div>
          <div className="mm-inspector-body" tabIndex={0}>
            <div
              className={`mm-inspector-text${inspectedNode.node.kind === 'raw' ? ' is-raw' : ''}`}
            >
              {inspectedMainText || '（空节点）'}
            </div>
            {inspectedNode.node.note && (
              <div className="mm-inspector-note">
                <div className="mm-inspector-note-label">备注</div>
                <div className="mm-inspector-note-text">{inspectedNode.node.note}</div>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Node context menu */}
      {contextMenu && (
        <>
          <div className="mm-menu-backdrop" onClick={() => setContextMenu(null)} />
          <div
            className="mm-context-menu"
            style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          >
            {contextMenu.node.kind !== 'raw' && (
              <>
                <button
                  type="button"
                  className="mm-menu-item"
                  onClick={() => {
                    setEditDraft(contextMenu.node.text);
                    setEditingId(contextMenu.node.id);
                    setContextMenu(null);
                  }}
                >
                  <span>编辑文本</span>
                  <span className="mm-menu-item-meta">双击 / F2</span>
                </button>
                <button
                  type="button"
                  className="mm-menu-item"
                  onClick={() => {
                    beginEditingNewNode(onInsertChild(contextMenu.node.id, 'canvas'));
                    setContextMenu(null);
                  }}
                >
                  <span>新增子节点</span>
                  <span className="mm-menu-item-meta">Tab</span>
                </button>
                {contextMenu.node.id !== zoomRoot.id && (
                  <button
                    type="button"
                    className="mm-menu-item"
                    onClick={() => {
                      beginEditingNewNode(onInsertSibling(contextMenu.node.id, 'after', 'canvas'));
                      setContextMenu(null);
                    }}
                  >
                    <span>新增同级节点</span>
                    <span className="mm-menu-item-meta">Enter</span>
                  </button>
                )}
                {contextMenu.node.kind !== 'heading' && contextMenu.node.kind !== 'document' && (
                  <button
                    type="button"
                    className="mm-menu-item"
                    onClick={() => {
                      onToggleTaskMode(contextMenu.node.id);
                      setContextMenu(null);
                    }}
                  >
                    <span>{contextMenu.node.kind === 'task' ? '转为普通列表' : '转为任务项'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="mm-menu-item"
                  onClick={() => {
                    onZoomNode(contextMenu.node.id);
                    setContextMenu(null);
                  }}
                >
                  <span>聚焦到此分支</span>
                </button>
              </>
            )}
            {contextMenu.node.id !== zoomRoot.id && contextMenu.node.id !== 'root' && (
              <>
                <div className="mm-menu-sep" />
                <button
                  type="button"
                  className="mm-menu-item danger"
                  onClick={() => {
                    onDeleteNode(contextMenu.node.id, 'canvas');
                    setContextMenu(null);
                  }}
                >
                  <span>删除节点及子树</span>
                  <span className="mm-menu-item-meta">Delete</span>
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
