import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { isHorizontalBand, applyPanelDrop, clampFloatingRect, removeLeaf, updateSplitRatio } from '../layout/workbenchLayout';
import type { FloatingRect, LayoutNode, PanelId } from '../layout/workbenchLayout';
import { selectActiveTab, useAppStore } from '../state/useAppStore';
import { OutlinePanel } from './OutlinePanel';
import { Sidebar } from './Sidebar';
import { MainReadingPane } from './MainReadingPane';
import type { Tab } from '../types';

type DropAction = 'top' | 'bottom' | 'left' | 'right' | 'swap';
type DragState = {
  panel: PanelId;
  target?: PanelId;
  action?: DropAction;
  preview?: { left: number; top: number; width: number; height: number };
  compass?: { left: number; top: number };
} | null;
type DropInfo = {
  panel: PanelId;
  target: PanelId;
  action: DropAction;
  preview: { left: number; top: number; width: number; height: number };
  compass: { left: number; top: number };
};

interface WorkbenchLayoutProps {
  onRequestCloseTab: (tab: Tab) => void;
  onRequestCloseTabs: (tabs: Tab[], actionLabel?: string) => void;
  onRequestRemoveRoot: (root: string) => void;
  onRequestRemoveAllRoots: () => void;
  onExportPdf: () => void;
  onNewMindMap: () => void;
}

/** Workbench rectangles for the absolute floating layer, clamped to the current pane. */
function workbenchBounds(el: HTMLElement | null): { w: number; h: number } {
  if (!el) return { w: 1200, h: 760 };
  return { w: Math.max(320, el.clientWidth), h: Math.max(240, el.clientHeight) };
}

function defaultFloatingRect(panel: 'files' | 'outline', bounds: { w: number; h: number }): FloatingRect {
  const h = Math.min(panel === 'files' ? 460 : 420, Math.max(220, bounds.h - 100));
  if (panel === 'files') return { x: 64, y: 52, w: Math.min(310, Math.max(240, bounds.w - 80)), h };
  return { x: Math.max(16, bounds.w - 360), y: 48, w: Math.min(300, Math.max(240, bounds.w - 80)), h };
}

export function WorkbenchLayout({
  onRequestCloseTab,
  onRequestCloseTabs,
  onRequestRemoveRoot,
  onRequestRemoveAllRoots,
  onExportPdf,
  onNewMindMap,
}: WorkbenchLayoutProps) {
  const layout = useAppStore((state) => state.workbenchLayout);
  const headings = useAppStore((state) => state.headings);
  const viewMode = useAppStore((state) => state.viewMode);
  const diffOpen = useAppStore((state) => state.diffOpen);
  const activeTab = useAppStore(selectActiveTab);
  const workbenchRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState>(null);

  // If the window/workbench shrinks while a floating panel is open, pull it back
  // inside the visible workbench instead of letting it escape off-screen.
  useEffect(() => {
    const el = workbenchRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const clampAll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const state = useAppStore.getState();
        const current = state.workbenchLayout.floating;
        if (!current.files && !current.outline) return;
        const bounds = workbenchBounds(el);
        const next: Partial<Record<'files' | 'outline', FloatingRect>> = { ...current };
        let changed = false;
        for (const panel of ['files', 'outline'] as const) {
          const rect = current[panel];
          if (!rect) continue;
          const clamped = clampFloatingRect(rect, bounds);
          if (
            clamped.x !== rect.x ||
            clamped.y !== rect.y ||
            clamped.w !== rect.w ||
            clamped.h !== rect.h
          ) {
            next[panel] = clamped;
            changed = true;
          }
        }
        if (changed) {
          state.setWorkbenchLayout({ ...state.workbenchLayout, floating: next });
        }
      });
    };
    const observer = new ResizeObserver(clampAll);
    observer.observe(el);
    clampAll();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  function computeDrop(panel: PanelId, clientX: number, clientY: number): DropInfo | null {
    const container = workbenchRef.current;
    if (!container) return null;
    const under = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const targetEl = under?.closest('[data-wb-panel]') as HTMLElement | null;
    const target = targetEl?.dataset.wbPanel as PanelId | undefined;
    if (!targetEl || !target || target === panel) return null;
    const rect = targetEl.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const relX = clientX - (rect.left + rect.width / 2);
    const relY = clientY - (rect.top + rect.height / 2);
    let action: DropAction = 'swap';
    if (Math.abs(relX) / Math.max(1, rect.width) > 0.2 || Math.abs(relY) / Math.max(1, rect.height) > 0.2) {
      if (Math.abs(relX) / Math.max(1, rect.width) >= Math.abs(relY) / Math.max(1, rect.height)) {
        action = relX < 0 ? 'left' : 'right';
      } else {
        action = relY < 0 ? 'top' : 'bottom';
      }
    }
    const left = rect.left - containerRect.left;
    const top = rect.top - containerRect.top;
    const width = rect.width;
    const height = rect.height;
    const preview =
      action === 'left'
        ? { left, top, width: width / 2, height }
        : action === 'right'
          ? { left: left + width / 2, top, width: width / 2, height }
          : action === 'top'
            ? { left, top, width, height: height / 2 }
            : action === 'bottom'
              ? { left, top: top + height / 2, width, height: height / 2 }
              : { left, top, width, height };
    return {
      panel,
      target,
      action,
      preview,
      compass: { left: left + width / 2, top: top + height / 2 },
    };
  }

  // Custom pointer drag (no HTML5 drag): 5px threshold, five-way compass over the
  // hovered target, drop preview and pure tree transforms on release.
  function startPanelDrag(panel: PanelId, event: React.MouseEvent<HTMLElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let current: DropInfo | null = null;

    const onMove = (moveEvent: MouseEvent) => {
      if (!active && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 5) return;
      if (!active) {
        active = true;
        document.body.classList.add('wb-dragging');
        setDrag({ panel });
      }
      const next = computeDrop(panel, moveEvent.clientX, moveEvent.clientY);
      if (next) {
        current = next;
        setDrag(next);
      } else if (current) {
        current = null;
        setDrag({ panel });
      }
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('wb-dragging');
    };
    const onUp = () => {
      cleanup();
      if (active && current) {
        const state = useAppStore.getState();
        const tree = applyPanelDrop(
          state.workbenchLayout.tree,
          panel,
          current.target,
          current.action,
        );
        state.setWorkbenchLayout({ tree, floating: { ...state.workbenchLayout.floating } });
      }
      setDrag(null);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function startSplitResize(
    splitId: string,
    dir: 'row' | 'col',
    event: React.MouseEvent<HTMLDivElement>,
  ) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const splitEl = event.currentTarget.parentElement as HTMLElement | null;
    if (!splitEl) return;
    const rect = splitEl.getBoundingClientRect();
    const onMove = (moveEvent: MouseEvent) => {
      const ratio =
        dir === 'row'
          ? (moveEvent.clientX - rect.left) / Math.max(1, rect.width)
          : (moveEvent.clientY - rect.top) / Math.max(1, rect.height);
      const state = useAppStore.getState();
      const tree = updateSplitRatio(state.workbenchLayout.tree, splitId, ratio);
      if (tree !== state.workbenchLayout.tree) {
        state.setWorkbenchLayout({ ...state.workbenchLayout, tree });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('wb-resizing');
    };
    document.body.classList.add('wb-resizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function hidePanel(panel: 'files' | 'outline') {
    const state = useAppStore.getState();
    if (panel === 'files') state.setSidebarOpen(false);
    else state.setOutlineOpen(false);
  }

  function floatPanel(panel: 'files' | 'outline') {
    const state = useAppStore.getState();
    const current = state.workbenchLayout;
    if (current.floating[panel]) return;
    const bounds = workbenchBounds(workbenchRef.current);
    const tree = removeLeaf(current.tree, panel) ?? current.tree;
    const rect = clampFloatingRect(defaultFloatingRect(panel, bounds), bounds);
    state.setWorkbenchLayout({
      tree,
      floating: { ...current.floating, [panel]: rect },
    });
  }

  function dockFloating(panel: 'files' | 'outline') {
    const state = useAppStore.getState();
    const current = state.workbenchLayout;
    const action = panel === 'files' ? 'left' : 'right';
    const tree = applyPanelDrop(current.tree, panel, 'main', action);
    const floating = { ...current.floating };
    delete floating[panel];
    state.setWorkbenchLayout({ tree, floating });
  }

  function startFloatMove(panel: 'files' | 'outline', event: React.MouseEvent<HTMLElement>) {
    if (event.button !== 0) return;
    if ((event.target as Element | null)?.closest('button')) return;
    event.preventDefault();
    event.stopPropagation();
    const initial = useAppStore.getState().workbenchLayout.floating[panel];
    if (!initial) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const onMove = (moveEvent: MouseEvent) => {
      const state = useAppStore.getState();
      const current = state.workbenchLayout.floating[panel];
      if (!current) return;
      const bounds = workbenchBounds(workbenchRef.current);
      const next = clampFloatingRect(
        {
          x: initial.x + moveEvent.clientX - startX,
          y: initial.y + moveEvent.clientY - startY,
          w: current.w,
          h: current.h,
        },
        bounds,
      );
      state.setWorkbenchLayout({
        ...state.workbenchLayout,
        floating: { ...state.workbenchLayout.floating, [panel]: next },
      });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('wb-floating-moving');
    };
    document.body.classList.add('wb-floating-moving');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function startFloatResize(panel: 'files' | 'outline', event: React.MouseEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const initial = useAppStore.getState().workbenchLayout.floating[panel];
    if (!initial) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const onMove = (moveEvent: MouseEvent) => {
      const state = useAppStore.getState();
      const current = state.workbenchLayout.floating[panel];
      if (!current) return;
      const bounds = workbenchBounds(workbenchRef.current);
      const next = clampFloatingRect(
        {
          x: current.x,
          y: current.y,
          w: initial.w + moveEvent.clientX - startX,
          h: initial.h + moveEvent.clientY - startY,
        },
        bounds,
      );
      state.setWorkbenchLayout({
        ...state.workbenchLayout,
        floating: { ...state.workbenchLayout.floating, [panel]: next },
      });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('wb-floating-resizing');
    };
    document.body.classList.add('wb-floating-resizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  const panelTitle = (panel: PanelId) => (panel === 'files' ? '文件栏' : '大纲');

  function renderDockHeader(panel: 'files' | 'outline') {
    const title = panelTitle(panel);
    return (
      <div className="wb-dock-head">
        <div
          className="wb-drag-handle"
          title="按住拖动：上 / 下 / 左 / 右拆分或换位"
          role="button"
          tabIndex={-1}
          onMouseDown={(event) => startPanelDrag(panel, event)}
        >
          <span className="wb-grip" aria-hidden="true">⋮⋮</span>
          <span className="wb-dock-title">{title}</span>
          {panel === 'outline' && <span className="wb-dock-count">{headings.length}</span>}
        </div>
        <div className="wb-dock-actions">
          <button
            type="button"
            className="wb-dock-btn"
            title={`悬浮${title}为玻璃窗`}
            aria-label={`悬浮${title}`}
            onClick={() => floatPanel(panel)}
          >
            <Maximize2 size={13} />
          </button>
          <button
            type="button"
            className="wb-dock-btn"
            title={`隐藏${title}`}
            aria-label={`隐藏${title}`}
            onClick={() => hidePanel(panel)}
          >
            <X size={14} />
          </button>
        </div>
      </div>
    );
  }

  function renderFloatingHeader(panel: 'files' | 'outline') {
    const title = panelTitle(panel);
    return (
      <div className="wb-floating-head" onMouseDown={(event) => startFloatMove(panel, event)}>
        <span className="wb-grip" aria-hidden="true">⋮⋮</span>
        <span className="wb-dock-title">{title}</span>
        {panel === 'outline' && <span className="wb-dock-count">{headings.length}</span>}
        <div className="wb-dock-actions">
          <button
            type="button"
            className="wb-dock-btn"
            title="停靠回布局"
            aria-label={`停靠${title}`}
            onClick={() => dockFloating(panel)}
          >
            <Minimize2 size={13} />
          </button>
          <button
            type="button"
            className="wb-dock-btn"
            title={`隐藏${title}`}
            aria-label={`隐藏${title}`}
            onClick={() => hidePanel(panel)}
          >
            <X size={14} />
          </button>
        </div>
      </div>
    );
  }

  const renderLeaf = (panel: PanelId): ReactNode => {
    if (panel === 'main') {
      return (
        <div key="main" className="wb-panel wb-panel-main" data-wb-panel="main">
          <MainReadingPane
            onRequestCloseTab={onRequestCloseTab}
            onRequestCloseTabs={onRequestCloseTabs}
            onRequestRemoveRoot={onRequestRemoveRoot}
            onExportPdf={onExportPdf}
            onNewMindMap={onNewMindMap}
            onDragHandleMouseDown={(event) => startPanelDrag('main', event)}
          />
        </div>
      );
    }
    if (panel === 'files') {
      return (
        <div key="files" className="wb-panel wb-panel-files" data-wb-panel="files">
          <Sidebar
            header={renderDockHeader('files')}
            onRequestRemoveRoot={onRequestRemoveRoot}
            onRequestRemoveAllRoots={onRequestRemoveAllRoots}
          />
        </div>
      );
    }
    const horizontal = isHorizontalBand(layout.tree, 'outline');
    return (
      <div key="outline" className="wb-panel wb-panel-outline" data-wb-panel="outline">
        {viewMode === 'mindmap' && activeTab && !diffOpen ? (
          <aside className={`outline-panel wb-outline-panel${horizontal ? ' outline-horizontal' : ''}`}>
            {renderDockHeader('outline')}
            <div className="outline-empty">
              <span>导图模式自带大纲编辑；切回阅读 / 分屏 / 源码可查看标题目录。</span>
            </div>
          </aside>
        ) : (
          <OutlinePanel header={renderDockHeader('outline')} horizontal={horizontal} />
        )}
      </div>
    );
  };

  const renderNode = (node: LayoutNode): ReactNode => {
    if (node.type === 'leaf') return renderLeaf(node.panel);
    const isRow = node.dir === 'row';
    return (
      <div
        key={node.id}
        className={`wb-split wb-split-${node.dir}`}
        style={{ display: 'flex', flexDirection: isRow ? 'row' : 'column', minWidth: 0, minHeight: 0, flex: '1 1 0%' }}
      >
        <div className="wb-split-child" style={{ flex: `${Math.max(0.15, Math.min(0.85, node.ratio))} 1 0%`, minWidth: 0, minHeight: 0, display: 'flex' }}>
          {renderNode(node.a)}
        </div>
        <div
          className={`wb-resizer ${isRow ? 'wb-resizer-v' : 'wb-resizer-h'}`}
          title={isRow ? '拖动调整左右比例' : '拖动调整上下比例'}
          role="separator"
          aria-orientation={isRow ? 'vertical' : 'horizontal'}
          onMouseDown={(event) => startSplitResize(node.id, node.dir, event)}
        />
        <div className="wb-split-child" style={{ flex: `${Math.max(0.15, Math.min(0.85, 1 - node.ratio))} 1 0%`, minWidth: 0, minHeight: 0, display: 'flex' }}>
          {renderNode(node.b)}
        </div>
      </div>
    );
  };

  const floatingPanels = (['files', 'outline'] as const).filter((panel) => Boolean(layout.floating[panel]));

  return (
    <div ref={workbenchRef} className={`wb-workbench${drag ? ' wb-dragging-active' : ''}`}>
      <div className="wb-root">{renderNode(layout.tree)}</div>

      {floatingPanels.map((panel) => {
        const rect = layout.floating[panel]!;
        const horizontal = false;
        return (
          <div
            key={panel}
            className={`wb-floating wb-floating-${panel}`}
            style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
            data-wb-floating={panel}
          >
            {panel === 'files' ? (
              <Sidebar
                header={renderFloatingHeader('files')}
                floating
                onRequestRemoveRoot={onRequestRemoveRoot}
                onRequestRemoveAllRoots={onRequestRemoveAllRoots}
              />
            ) : (
              <OutlinePanel
                header={renderFloatingHeader('outline')}
                horizontal={horizontal}
              />
            )}
            <div
              className="wb-float-resize"
              title="拖动缩放悬浮窗"
              onMouseDown={(event) => startFloatResize(panel, event)}
            />
          </div>
        );
      })}

      {drag?.target && drag.preview && (
        <div className="wb-drop-layer" aria-hidden="true">
          <div className={`wb-drop-preview action-${drag.action}`} style={drag.preview} />
          {drag.compass && (
            <div className="wb-compass" style={{ left: drag.compass.left, top: drag.compass.top }}>
              <div className="wb-compass-center">
                <button type="button" className={`wb-compass-btn swap${drag.action === 'swap' ? ' active' : ''}`} tabIndex={-1}>换</button>
                <button type="button" className={`wb-compass-btn top${drag.action === 'top' ? ' active' : ''}`} tabIndex={-1}>上</button>
                <button type="button" className={`wb-compass-btn bottom${drag.action === 'bottom' ? ' active' : ''}`} tabIndex={-1}>下</button>
                <button type="button" className={`wb-compass-btn left${drag.action === 'left' ? ' active' : ''}`} tabIndex={-1}>左</button>
                <button type="button" className={`wb-compass-btn right${drag.action === 'right' ? ' active' : ''}`} tabIndex={-1}>右</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
