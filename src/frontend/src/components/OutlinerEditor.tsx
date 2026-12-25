import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Crosshair,
  ListTodo,
  Plus,
  Trash2,
} from 'lucide-react';
import { flattenVisibleNodes } from '../outliner/treeOps';
import type { OutlineNode } from '../outliner/types';

interface OutlinerEditorProps {
  zoomRoot: OutlineNode;
  activeNodeId: string;
  collapsedIds: Set<string>;
  showRaw: boolean;
  focusRequestNonce: number;
  focusRequestTarget: 'outliner' | 'canvas';
  onSelectNode: (id: string) => void;
  onToggleCollapse: (id: string) => void;
  onZoomNode: (id: string) => void;
  onUpdateText: (id: string, text: string, isComposing?: boolean) => void;
  onUpdateNote: (id: string, note: string, isComposing?: boolean) => void;
  onToggleTaskChecked: (id: string) => void;
  onToggleTaskMode: (id: string) => void;
  onInsertSibling: (targetId: string, position: 'before' | 'after') => void;
  onInsertChild: (parentId: string) => void;
  onDeleteNode: (id: string) => void;
  onIndent: (id: string) => void;
  onOutdent: (id: string) => void;
  onMoveStep: (id: string, direction: 'up' | 'down') => void;
  onMoveTo: (draggedId: string, targetId: string, placement: 'before' | 'after' | 'inside') => void;
}

type DropState = { targetId: string; placement: 'before' | 'after' | 'inside' } | null;

function autoGrow(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.max(22, el.scrollHeight)}px`;
}

export function OutlinerEditor({
  zoomRoot,
  activeNodeId,
  collapsedIds,
  showRaw,
  focusRequestNonce,
  focusRequestTarget,
  onSelectNode,
  onToggleCollapse,
  onZoomNode,
  onUpdateText,
  onUpdateNote,
  onToggleTaskChecked,
  onToggleTaskMode,
  onInsertSibling,
  onInsertChild,
  onDeleteNode,
  onIndent,
  onOutdent,
  onMoveStep,
  onMoveTo,
}: OutlinerEditorProps) {
  const inputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const noteRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const composingRef = useRef(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingRawId, setEditingRawId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropState, setDropState] = useState<DropState>(null);
  const dropRef = useRef<DropState>(null);
  const suppressNextClickRef = useRef(false);

  const flatRows = useMemo(
    () => flattenVisibleNodes(zoomRoot, collapsedIds, showRaw),
    [zoomRoot, collapsedIds, showRaw],
  );

  // Focus & auto-grow whenever requested by keyboard action or parent navigation
  useEffect(() => {
    const el = inputRefs.current.get(activeNodeId);
    if (!el) return;
    if (focusRequestTarget === 'canvas') {
      // The canvas owns the caret for its own inline editor (NEW-01). Only keep
      // the matching outline row visible; do not steal focus from the canvas.
      el.scrollIntoView({ block: 'nearest' });
      return;
    }
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
    el.scrollIntoView({ block: 'nearest' });
    // Only react to explicit keyboard-driven focus requests. Pointer focus on a
    // row or note must never be pulled to the end of the primary input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequestNonce, focusRequestTarget]);

  useEffect(() => {
    inputRefs.current.forEach((el) => autoGrow(el));
    noteRefs.current.forEach((el) => autoGrow(el));
  }, [flatRows]);

  // Shift+Enter on a node that already has a note leaves the existing note
  // textarea mounted (autoFocus does not re-fire); focus it explicitly.
  useEffect(() => {
    if (!editingNoteId) return;
    const el = noteRefs.current.get(editingNoteId);
    if (!el) return;
    autoGrow(el);
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editingNoteId]);

  const focusRow = (id: string) => {
    onSelectNode(id);
    requestAnimationFrame(() => {
      const el = inputRefs.current.get(id);
      if (el) {
        el.focus();
        el.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  // Pointer/mouse-driven sort handles. Native HTML5 drag-and-drop is unreliable
  // for transparent draggable handles inside a scrolling WebView2 list, so the
  // bullet itself tracks mousemove and commits through the same onMoveTo path.
  const startPointerDrag = (event: React.MouseEvent<HTMLElement>, node: OutlineNode) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    const applyDrop = (next: DropState) => {
      dropRef.current = next;
      setDropState(next);
    };
    const onMove = (moveEvent: MouseEvent) => {
      if (!active && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) return;
      if (!active) {
        active = true;
        setDraggingId(node.id);
        document.body.classList.add('outliner-dragging');
      }
      const element = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY) as HTMLElement | null;
      const row = element?.closest('.outliner-row') as HTMLElement | null;
      const targetId = row?.dataset.nodeId;
      if (!row || !targetId || targetId === node.id) {
        if (dropRef.current) applyDrop(null);
        return;
      }
      const rect = row.getBoundingClientRect();
      const ratio = (moveEvent.clientY - rect.top) / Math.max(1, rect.height);
      const placement: 'before' | 'after' | 'inside' =
        ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside';
      const previous = dropRef.current;
      if (!previous || previous.targetId !== targetId || previous.placement !== placement) {
        applyDrop({ targetId, placement });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('outliner-dragging');
      if (active) {
        // A drag that returns to the original bullet still produces a click on
        // the span; consume it so it does not zoom/focus the branch.
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);
      }
      const drop = dropRef.current;
      dropRef.current = null;
      setDropState(null);
      setDraggingId(null);
      if (active && drop && drop.targetId !== node.id) {
        onMoveTo(node.id, drop.targetId, drop.placement);
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="outliner-scroll">
      {zoomRoot.kind !== 'document' && (
        <input
          type="text"
          className="outliner-doc-title"
          value={zoomRoot.text}
          placeholder="输入中心主题…"
          onFocus={() => onSelectNode(zoomRoot.id)}
          onChange={(event) => onUpdateText(zoomRoot.id, event.target.value)}
        />
      )}

      <div className="outliner-list" role="tree" aria-label="幕布大纲">
        {flatRows.map((item, rowIndex) => {
          const { node, depth, hasChildren, hiddenChildCount } = item;
          const isCollapsed = collapsedIds.has(node.id);
          const isActive = activeNodeId === node.id;
          const isDropBefore = dropState?.targetId === node.id && dropState.placement === 'before';
          const isDropAfter = dropState?.targetId === node.id && dropState.placement === 'after';
          const isDropInside = dropState?.targetId === node.id && dropState.placement === 'inside';

          const rowClasses = [
            'outliner-row',
            `kind-${node.kind}`,
            node.kind === 'heading' ? `heading-${node.level}` : '',
            node.kind === 'task' && node.checked ? 'task-checked' : '',
            isActive ? 'active' : '',
            draggingId === node.id ? 'dragging' : '',
            isDropBefore ? 'drop-before' : '',
            isDropAfter ? 'drop-after' : '',
            isDropInside ? 'drop-inside' : '',
          ]
            .filter(Boolean)
            .join(' ');

          const indentPx = depth * 24;

          return (
            <div
              key={node.id}
              data-node-id={node.id}
              className={rowClasses}
              style={{ paddingLeft: `${6 + indentPx}px` }}
              role="treeitem"
              aria-level={depth + 1}
              aria-expanded={hasChildren ? !isCollapsed : undefined}
              onClick={() => onSelectNode(node.id)}
            >
              {/* Indentation guide lines */}
              {Array.from({ length: depth }).map((_, guideIdx) => (
                <span
                  key={guideIdx}
                  className="outliner-guide"
                  style={{ left: `${16 + guideIdx * 24}px` }}
                />
              ))}

              {/* Fold toggle */}
              <button
                type="button"
                className={`outliner-toggle${hasChildren ? ' has-children' : ''}${isCollapsed ? ' collapsed' : ''}`}
                title={isCollapsed ? '展开子节点 (Ctrl+↓)' : '折叠子节点 (Ctrl+↑)'}
                tabIndex={-1}
                onClick={(event) => {
                  event.stopPropagation();
                  if (hasChildren) onToggleCollapse(node.id);
                }}
              >
                {hasChildren ? <ChevronDown size={13} /> : null}
              </button>

              {/* Draggable bullet (click to zoom in; mouse-drag to sort). */}
              <span
                role="button"
                className={`outliner-bullet${hasChildren ? ' has-children' : ''}${node.kind === 'heading' ? ' heading' : ''}`}
                tabIndex={-1}
                title="点击聚焦分支 · 拖动调整层级顺序"
                onMouseDown={(event) => startPointerDrag(event, node)}
                onClick={(event) => {
                  event.stopPropagation();
                  if (suppressNextClickRef.current) {
                    suppressNextClickRef.current = false;
                    return;
                  }
                  if (node.kind !== 'raw') onZoomNode(node.id);
                }}
              >
                <span className="outliner-bullet-dot" />
              </span>

              {/* Task checkbox */}
              {node.kind === 'task' && (
                <input
                  type="checkbox"
                  className="outliner-task-check"
                  checked={Boolean(node.checked)}
                  onChange={() => onToggleTaskChecked(node.id)}
                  onClick={(event) => event.stopPropagation()}
                  aria-label="切换任务完成状态"
                />
              )}

              {/* Content area */}
              <div className="outliner-body">
                {node.kind === 'raw' ? (
                  <div className="outliner-raw-card">
                    <div className="outliner-raw-header">
                      <span className="outliner-raw-badge">{node.rawLabel || '内容块'}</span>
                      <button
                        type="button"
                        className="outliner-mini-btn"
                        style={{ width: 'auto', padding: '0 6px', fontSize: '11px' }}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation();
                          setEditingRawId(editingRawId === node.id ? null : node.id);
                        }}
                      >
                        {editingRawId === node.id ? '完成' : '编辑源码'}
                      </button>
                    </div>
                    {editingRawId === node.id ? (
                      <textarea
                        className="outliner-raw-textarea"
                        value={node.rawMarkdown ?? ''}
                        autoFocus
                        onChange={(event) => onUpdateText(node.id, event.target.value)}
                      onBlur={() => {
                        // Defer so a click on this row's "完成" button still sees
                        // editingRawId === node.id and closes instead of re-opening.
                        window.setTimeout(() => {
                          setEditingRawId((current) => (current === node.id ? null : current));
                        }, 0);
                      }}
                      />
                    ) : (
                      <div
                        className="outliner-raw-preview"
                        title="双击编辑原 Markdown 块"
                        onDoubleClick={() => setEditingRawId(node.id)}
                      >
                        {node.text || '（空内容块）'}
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <textarea
                      ref={(el) => {
                        if (el) inputRefs.current.set(node.id, el);
                        else inputRefs.current.delete(node.id);
                      }}
                      className="outliner-input"
                      rows={1}
                      value={node.text}
                      placeholder={node.kind === 'heading' ? '标题…' : '输入要点…'}
                      onFocus={() => onSelectNode(node.id)}
                      onCompositionStart={() => {
                        composingRef.current = true;
                      }}
                      onCompositionEnd={(event) => {
                        composingRef.current = false;
                        onUpdateText(node.id, event.currentTarget.value, false);
                      }}
                      onChange={(event) => {
                        autoGrow(event.currentTarget);
                        onUpdateText(node.id, event.currentTarget.value, composingRef.current);
                      }}
                      onKeyDown={(event) => {
                        if (composingRef.current) return;

                        if (event.key === 'Enter' && event.shiftKey) {
                          event.preventDefault();
                          setEditingNoteId(node.id);
                          return;
                        }
                        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
                          event.preventDefault();
                          const caret = event.currentTarget.selectionStart ?? 0;
                          const pos = caret === 0 && node.text.length > 0 ? 'before' : 'after';
                          onInsertSibling(node.id, pos);
                          return;
                        }
                        if (event.key === 'Tab') {
                          event.preventDefault();
                          if (event.shiftKey) onOutdent(node.id);
                          else onIndent(node.id);
                          return;
                        }
                        if (event.key === 'Backspace' && node.text.length === 0 && !node.note) {
                          event.preventDefault();
                          onDeleteNode(node.id);
                          return;
                        }
                        if (event.altKey && event.key === 'ArrowUp') {
                          event.preventDefault();
                          onMoveStep(node.id, 'up');
                          return;
                        }
                        if (event.altKey && event.key === 'ArrowDown') {
                          event.preventDefault();
                          onMoveStep(node.id, 'down');
                          return;
                        }
                        if ((event.ctrlKey || event.metaKey) && event.key === 'ArrowUp') {
                          event.preventDefault();
                          if (hasChildren && !isCollapsed) onToggleCollapse(node.id);
                          return;
                        }
                        if ((event.ctrlKey || event.metaKey) && event.key === 'ArrowDown') {
                          event.preventDefault();
                          if (hasChildren && isCollapsed) onToggleCollapse(node.id);
                          return;
                        }
                        if (event.key === 'ArrowUp' && !event.altKey && !event.ctrlKey && event.currentTarget.selectionStart === 0) {
                          if (rowIndex > 0) {
                            event.preventDefault();
                            focusRow(flatRows[rowIndex - 1].node.id);
                          }
                          return;
                        }
                        if (
                          event.key === 'ArrowDown' &&
                          !event.altKey &&
                          !event.ctrlKey &&
                          event.currentTarget.selectionStart === node.text.length
                        ) {
                          if (rowIndex < flatRows.length - 1) {
                            event.preventDefault();
                            focusRow(flatRows[rowIndex + 1].node.id);
                          }
                        }
                      }}
                    />

                    {(node.note !== undefined || editingNoteId === node.id) && (
                      <textarea
                        className="outliner-note-input"
                        rows={1}
                        ref={(el) => {
                          if (el) noteRefs.current.set(node.id, el);
                          else noteRefs.current.delete(node.id);
                        }}
                        value={node.note ?? ''}
                        placeholder="添加备注…（清空自动隐藏）"
                        autoFocus={editingNoteId === node.id}
                        onFocus={() => setEditingNoteId(node.id)}
                        onCompositionStart={() => {
                          composingRef.current = true;
                        }}
                        onCompositionEnd={(event) => {
                          composingRef.current = false;
                          onUpdateNote(node.id, event.currentTarget.value, false);
                        }}
                        onChange={(event) => {
                          autoGrow(event.currentTarget);
                          onUpdateNote(node.id, event.currentTarget.value, composingRef.current);
                        }}
                        onBlur={() => setEditingNoteId(null)}
                      />
                    )}
                  </>
                )}
              </div>

              {isCollapsed && hiddenChildCount > 0 && (
                <span className="outliner-hidden-badge" title={`已折叠 ${hiddenChildCount} 个子项`}>
                  {hiddenChildCount}
                </span>
              )}

              {/* Row quick actions */}
              <div className="outliner-row-actions">
                {node.kind !== 'raw' && (
                  <>
                    <button
                      type="button"
                      className="outliner-mini-btn"
                      title="新增子节点"
                      onClick={(event) => {
                        event.stopPropagation();
                        onInsertChild(node.id);
                      }}
                    >
                      <Plus size={13} />
                    </button>
                    {node.kind !== 'heading' && (
                      <button
                        type="button"
                        className="outliner-mini-btn"
                        title={node.kind === 'task' ? '转为普通列表' : '转为任务项'}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleTaskMode(node.id);
                        }}
                      >
                        <ListTodo size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="outliner-mini-btn"
                      title="聚焦到此分支"
                      onClick={(event) => {
                        event.stopPropagation();
                        onZoomNode(node.id);
                      }}
                    >
                      <Crosshair size={12} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="outliner-mini-btn danger"
                  title="删除节点"
                  onClick={(event) => {
                    event.stopPropagation();
                    onDeleteNode(node.id);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="outliner-add-root"
        onClick={() => onInsertChild(zoomRoot.id)}
      >
        <Plus size={14} />
        添加主题
      </button>

      <div className="outliner-hints" aria-hidden="true">
        <span><kbd>Enter</kbd> 新建同级</span>
        <span><kbd>Tab</kbd> / <kbd>Shift+Tab</kbd> 升降级</span>
        <span><kbd>Shift+Enter</kbd> 备注</span>
        <span><kbd>Alt+↑/↓</kbd> 移动</span>
        <span><kbd>Ctrl+Z</kbd> 撤销</span>
        <span>点击圆点聚焦 · 拖动圆点排序</span>
      </div>
    </div>
  );
}
