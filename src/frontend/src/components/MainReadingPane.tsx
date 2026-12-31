import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  CheckCheck,
  ChevronsRight,
  CodeXml,
  Columns2,
  CopyX,
  FileDown,
  GitCompare,
  GitFork,
  ListX,
  LoaderCircle,
  Minus,
  Pencil,
  Plus,
  Save,
  Search,
  X,
  FileText,
} from 'lucide-react';
import { ReaderView } from './ReaderView';
import { DocumentFindBar } from './DocumentFindBar';
import { UpdateBanner } from './UpdateBanner';
import { StatusBar } from './StatusBar';
import {
  useAppStore,
  isTabDirty,
  isTabLoaded,
  selectActiveTab,
  tabsForRoot,
} from '../state/useAppStore';
import type { Tab, ViewMode } from '../types';

const EditorView = lazy(() =>
  import('./EditorView').then((module) => ({ default: module.EditorView })),
);
const DiffView = lazy(() =>
  import('./DiffView').then((module) => ({ default: module.DiffView })),
);
const MindMapOutlinerView = lazy(() => import('./MindMapOutlinerView'));

const MODES: Array<{ mode: ViewMode; label: string; title: string }> = [
  { mode: 'reader', label: '阅读', title: '阅读模式 (Ctrl+E 切换)' },
  { mode: 'split', label: '分屏', title: '分屏实时预览 (Ctrl+E 切换)' },
  { mode: 'source', label: '源码', title: 'CodeMirror 源码编辑 (Ctrl+E 切换)' },
  { mode: 'mindmap', label: '导图', title: '幕布大纲与思维导图 (Ctrl+E 切换)' },
];

interface MainReadingPaneProps {
  onRequestCloseTab: (tab: Tab) => void;
  onRequestCloseTabs: (tabs: Tab[], actionLabel?: string) => void;
  onRequestRemoveRoot: (root: string) => void;
  onExportPdf: () => void;
  onNewMindMap: () => void;
  onDragHandleMouseDown: (event: React.MouseEvent<HTMLElement>) => void;
}

export function MainReadingPane({
  onRequestCloseTab,
  onRequestCloseTabs,
  onExportPdf,
  onNewMindMap,
  onDragHandleMouseDown,
}: MainReadingPaneProps) {
  const roots = useAppStore((state) => state.roots);
  const currentRoot = useAppStore((state) => state.currentRoot);
  const tabs = useAppStore((state) => state.tabs);
  const activeTab = useAppStore(selectActiveTab);
  const viewMode = useAppStore((state) => state.viewMode);
  const splitLayout = useAppStore((state) => state.splitLayout);
  const readerEditEnabled = useAppStore((state) => state.readerEditEnabled);
  const diffOpen = useAppStore((state) => state.diffOpen);
  const fontSize = useAppStore((state) => state.fontSize);
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  const setViewMode = useAppStore((state) => state.setViewMode);
  const setSplitLayout = useAppStore((state) => state.setSplitLayout);
  const toggleReaderEdit = useAppStore((state) => state.toggleReaderEdit);
  const setFontSize = useAppStore((state) => state.setFontSize);
  const openDiff = useAppStore((state) => state.openDiff);
  const closeDiff = useAppStore((state) => state.closeDiff);
  const setQuickOpenOpen = useAppStore((state) => state.setQuickOpenOpen);
  const docFindOpen = useAppStore((state) => state.docFindOpen);
  const requestDocFind = useAppStore((state) => state.requestDocFind);

  const mainContentRef = useRef<HTMLDivElement>(null);

  const rootTabs = useMemo(() => tabsForRoot(tabs, currentRoot), [tabs, currentRoot]);
  const hasRoot = roots.length > 0;
  const savedTabs = useMemo(() => rootTabs.filter((tab) => !isTabDirty(tab)), [rootTabs]);

  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  const tabMenuRef = useRef<HTMLDivElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);

  function openTabMenu(event: React.MouseEvent, tabId: string) {
    event.preventDefault();
    event.stopPropagation();
    const width = 236;
    const height = 196;
    const margin = 8;
    const x = Math.max(margin, Math.min(event.clientX, window.innerWidth - width - margin));
    const y = Math.max(margin, Math.min(event.clientY, window.innerHeight - height - margin));
    setTabMenu({ x, y, tabId });
  }

  function closeTabMenu() {
    setTabMenu(null);
  }

  // Keep the portalled menu inside the viewport using its measured size.
  useLayoutEffect(() => {
    if (!tabMenu || !tabMenuRef.current) return;
    const rect = tabMenuRef.current.getBoundingClientRect();
    const margin = 8;
    const x = Math.max(margin, Math.min(tabMenu.x, window.innerWidth - rect.width - margin));
    const y = Math.max(margin, Math.min(tabMenu.y, window.innerHeight - rect.height - margin));
    if (x !== tabMenu.x || y !== tabMenu.y) {
      setTabMenu((previous) => (previous ? { ...previous, x, y } : previous));
    }
  }, [tabMenu]);

  useEffect(() => {
    if (!tabMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target || !target.closest('.tab-context-menu')) closeTabMenu();
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeTabMenu();
    };
    const closeSimple = () => closeTabMenu();
    window.addEventListener('mousedown', close, true);
    window.addEventListener('keydown', closeOnKey, true);
    window.addEventListener('resize', closeSimple);
    window.addEventListener('blur', closeSimple);
    window.addEventListener('scroll', closeSimple, true);
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('keydown', closeOnKey, true);
      window.removeEventListener('resize', closeSimple);
      window.removeEventListener('blur', closeSimple);
      window.removeEventListener('scroll', closeSimple, true);
    };
  }, [tabMenu]);

  // If the tab this menu points at disappears, drop the menu silently.
  useEffect(() => {
    if (tabMenu && !rootTabs.some((tab) => tab.id === tabMenu.tabId)) {
      setTabMenu(null);
    }
  }, [tabMenu, rootTabs]);

  // When tabs overflow horizontally, keep the active tab scrolled into view.
  useEffect(() => {
    const strip = tabStripRef.current;
    const activeId = activeTab?.id;
    if (!strip || !activeId) return;
    const element = Array.from(strip.querySelectorAll<HTMLElement>('.tab')).find(
      (node) => node.dataset.tabId === activeId,
    );
    if (!element) return;
    const stripRect = strip.getBoundingClientRect();
    const tabRect = element.getBoundingClientRect();
    const padding = 6;
    if (tabRect.left < stripRect.left) {
      strip.scrollLeft -= stripRect.left - tabRect.left + padding;
    } else if (tabRect.right > stripRect.right) {
      strip.scrollLeft += tabRect.right - stripRect.right + padding;
    }
  }, [activeTab?.id, rootTabs.length, currentRoot]);

  const tabMenuTarget = tabMenu ? rootTabs.find((tab) => tab.id === tabMenu.tabId) : undefined;
  const tabMenuIndex = tabMenuTarget
    ? rootTabs.findIndex((tab) => tab.id === tabMenuTarget.id)
    : -1;

  type TabMenuAction = 'close' | 'others' | 'right' | 'saved' | 'all';

  function runTabMenuAction(action: TabMenuAction) {
    if (!tabMenu) return;
    const tabId = tabMenu.tabId;
    closeTabMenu();
    // Re-locate the target in the freshest rootTabs at execution time.
    const state = useAppStore.getState();
    const latest = tabsForRoot(state.tabs, state.currentRoot);
    const targetIndex = latest.findIndex((tab) => tab.id === tabId);
    const targetTab = targetIndex >= 0 ? latest[targetIndex] : undefined;
    if (!targetTab) return;
    switch (action) {
      case 'close':
        onRequestCloseTab(targetTab);
        break;
      case 'others': {
        const others = latest.filter((tab) => tab.id !== targetTab.id);
        if (others.length > 0) onRequestCloseTabs(others, '关闭其他标签');
        break;
      }
      case 'right': {
        if (targetIndex >= latest.length - 1) return;
        onRequestCloseTabs(latest.slice(targetIndex + 1), '关闭右侧标签页');
        break;
      }
      case 'saved':
        onRequestCloseTabs(latest.filter((tab) => !isTabDirty(tab)));
        break;
      case 'all':
        onRequestCloseTabs(latest, '全部关闭标签');
        break;
    }
  }

  function closeAllRootTabs() {
    const state = useAppStore.getState();
    const latest = tabsForRoot(state.tabs, state.currentRoot);
    if (latest.length === 0) return;
    onRequestCloseTabs(latest, '全部关闭标签');
  }

  return (
    <main className="main-pane wb-main-pane" aria-label="主要阅读区">
      <div className="wb-docbar">
        <div
          className="wb-main-drag wb-drag-handle"
          role="button"
          tabIndex={-1}
          title="按住拖动主要阅读区：上 / 下 / 左 / 右拆分或换位"
          onMouseDown={onDragHandleMouseDown}
        >
          <span className="wb-grip" aria-hidden="true">⋮⋮</span>
        </div>
        <div
          ref={tabStripRef}
          className="tab-strip wb-tab-strip"
          role="tablist"
          aria-label="打开的文件"
          onWheel={(event) => {
            const strip = event.currentTarget;
            if (strip.scrollWidth <= strip.clientWidth || event.deltaY === 0) return;
            strip.scrollLeft += event.deltaY;
          }}
        >
          {rootTabs.length === 0 && <span className="tab-strip-empty">未打开文件</span>}
          {rootTabs.map((tab) => {
            const active = activeTab?.id === tab.id;
            const dirty = isTabDirty(tab);
            return (
              <div
                key={tab.id}
                data-tab-id={tab.id}
                className={`tab${active ? ' active' : ''}${dirty ? ' dirty' : ''}`}
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                title={`${tab.path}${dirty ? '  • 未保存' : ''}`}
                onClick={() => setActiveTab(tab.id)}
                onContextMenu={(event) => openTabMenu(event, tab.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setActiveTab(tab.id);
                  }
                }}
                onMouseDown={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    onRequestCloseTab(tab);
                  }
                }}
              >
                <FileText size={14} className="tab-icon" />
                <span className="tab-name">{tab.name}</span>
                {dirty && (
                  <span className="tab-dirty-dot" aria-label="未保存">
                    •
                  </span>
                )}
                {!dirty && tab.notice && (
                  <span
                    className={`tab-notice-dot notice-${tab.notice.kind}`}
                    title={tab.notice.kind === 'updated' ? '文件已更新' : '有新的状态提示'}
                  />
                )}
                <button
                  type="button"
                  className="tab-close"
                  title="关闭标签 (Ctrl+W)"
                  aria-label={`关闭 ${tab.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRequestCloseTab(tab);
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </div>
        {rootTabs.length > 0 && (
          <button
            type="button"
            className="wb-close-all-tabs"
            title="全部关闭当前根目录标签"
            aria-label="全部关闭"
            onClick={closeAllRootTabs}
          >
            <ListX size={15} />
          </button>
        )}
        <button
          type="button"
          className="wb-quick-open"
          title="快速打开 (Ctrl+P)"
          onClick={() => setQuickOpenOpen(true)}
        >
          <Search size={14} />
          <span>快速打开</span>
          <kbd>Ctrl P</kbd>
        </button>
      </div>

      {tabMenu && tabMenuTarget && createPortal(
        <div
          ref={tabMenuRef}
          className="context-menu tab-context-menu"
          style={{ left: tabMenu.x, top: tabMenu.y }}
          role="menu"
          aria-label="标签页操作"
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            className="context-menu-option"
            onClick={() => runTabMenuAction('close')}
          >
            <X size={14} />
            <span className="context-menu-option-text">关闭</span>
            <span className="context-menu-shortcut">Ctrl+W</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="context-menu-option"
            disabled={rootTabs.length <= 1}
            onClick={() => runTabMenuAction('others')}
          >
            <CopyX size={14} />
            <span className="context-menu-option-text">关闭其他</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="context-menu-option"
            disabled={tabMenuIndex < 0 || tabMenuIndex >= rootTabs.length - 1}
            onClick={() => runTabMenuAction('right')}
          >
            <ChevronsRight size={14} />
            <span className="context-menu-option-text">关闭右侧标签页</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="context-menu-option"
            disabled={savedTabs.length === 0}
            onClick={() => runTabMenuAction('saved')}
          >
            <CheckCheck size={14} />
            <span className="context-menu-option-text">关闭已保存</span>
          </button>
          <div className="context-menu-separator" />
          <button
            type="button"
            role="menuitem"
            className="context-menu-option"
            disabled={rootTabs.length === 0}
            onClick={() => runTabMenuAction('all')}
          >
            <ListX size={14} />
            <span className="context-menu-option-text">全部关闭</span>
          </button>
        </div>,
        document.body,
      )}

      <div className="wb-reading-bar">
        <div className="segmented mode-switch wb-mode-switch" role="group" aria-label="视图模式">
          {MODES.map((item) => (
            <button
              key={item.mode}
              type="button"
              className={!diffOpen && viewMode === item.mode ? 'active' : ''}
              title={item.title}
              onClick={() => setViewMode(item.mode)}
            >
              {item.mode === 'reader' && <BookOpen size={15} />}
              {item.mode === 'split' && <Columns2 size={15} />}
              {item.mode === 'source' && <CodeXml size={15} />}
              {item.mode === 'mindmap' && <GitFork size={15} />}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        <div className="wb-context-tools">
          {!diffOpen && viewMode === 'reader' && (
            <>
              <button
                type="button"
                className={`topbar-button reader-edit-toggle${readerEditEnabled ? ' active' : ''}`}
                onClick={toggleReaderEdit}
                aria-pressed={readerEditEnabled}
                title={
                  readerEditEnabled
                    ? '阅读模式可编辑（点击切回只读）· 双击段落或点任务框即可修改'
                    : '当前为只读模式（点击开启阅读模式就地编辑）'
                }
              >
                <Pencil size={15} />
                <span>{readerEditEnabled ? '编辑中' : '编辑'}</span>
              </button>
              <div className="wb-font-controls" role="group" aria-label="正文字号">
                <button
                  type="button"
                  className="wb-font-btn"
                  title="减小正文字号"
                  aria-label="减小正文字号"
                  onClick={() => setFontSize(fontSize - 1)}
                >
                  <Minus size={12} />
                  <span>A</span>
                </button>
                <span className="wb-font-value" title="当前正文字号">{fontSize}px</span>
                <button
                  type="button"
                  className="wb-font-btn"
                  title="增大正文字号"
                  aria-label="增大正文字号"
                  onClick={() => setFontSize(fontSize + 1)}
                >
                  <Plus size={12} />
                  <span>A</span>
                </button>
              </div>
            </>
          )}
          {!diffOpen && viewMode === 'split' && (
            <div className="segmented wb-split-mode" role="group" aria-label="分屏布局">
              <button
                type="button"
                className={splitLayout === 'parallel' ? 'active' : ''}
                title="段落对照：左侧源码按块对齐右侧渲染块"
                onClick={() => setSplitLayout('parallel')}
              >
                段落对照
              </button>
              <button
                type="button"
                className={splitLayout === 'continuous' ? 'active' : ''}
                title="连续源码：左侧整篇 CodeMirror，右侧连续预览"
                onClick={() => setSplitLayout('continuous')}
              >
                连续源码
              </button>
            </div>
          )}
          {!diffOpen && viewMode === 'source' && (
            <button
              type="button"
              className={`topbar-button wb-save-btn${isTabDirty(activeTab) ? ' dirty' : ''}`}
              onClick={() => void useAppStore.getState().saveTab()}
              title="保存当前文档 (Ctrl+S)"
              disabled={!activeTab}
            >
              <Save size={14} />
              <span>保存</span>
              {isTabDirty(activeTab) && <span className="wb-save-dot" aria-hidden="true" />}
            </button>
          )}
        </div>

        <div className="wb-reading-right">
          <button
            type="button"
            className={`topbar-button find-button${docFindOpen ? ' active' : ''}`}
            disabled={!activeTab}
            onClick={() => requestDocFind(false)}
            title="在当前文档中查找 (Ctrl+F)"
            aria-label="在当前文档中查找"
          >
            <Search size={15} />
            <span>查找</span>
          </button>
          <button
            type="button"
            className={`topbar-button diff-button${diffOpen ? ' active' : ''}`}
            onClick={() => {
              if (diffOpen) closeDiff();
              else openDiff();
            }}
            title="查看本会话最近一次变更"
          >
            <GitCompare size={16} />
            <span>Diff</span>
          </button>
          <button
            type="button"
            className="topbar-button pdf-button"
            onClick={onExportPdf}
            title="导出 PDF (Ctrl+Shift+E)"
          >
            <FileDown size={16} />
            <span>PDF</span>
          </button>
        </div>
      </div>

      <div className="main-content" ref={mainContentRef}>
        <DocumentFindBar containerRef={mainContentRef} />
        {!activeTab ? (
          <WelcomeScreen
            hasRoot={hasRoot}
            onPickFolder={() => void useAppStore.getState().pickAndAddRoot()}
            onQuickOpen={() => useAppStore.getState().setQuickOpenOpen(true)}
            onNewMindMap={onNewMindMap}
          />
        ) : !isTabLoaded(activeTab) || activeTab.loading ? (
          <PaneLoading
            label={
              activeTab.missing && !activeTab.loading
                ? '文件不存在或已被移动。'
                : '正在载入文档…'
            }
            spinner={activeTab.loading || !activeTab.missing}
          />
        ) : diffOpen ? (
          <Suspense fallback={<PaneLoading label="正在载入差异对比…" />}>
            <DiffView />
          </Suspense>
        ) : viewMode === 'reader' ? (
          <ReaderView />
        ) : viewMode === 'mindmap' ? (
          <Suspense fallback={<PaneLoading label="正在载入大纲与思维导图…" />}>
            <MindMapOutlinerView />
          </Suspense>
        ) : (
          <Suspense fallback={<PaneLoading label="正在载入编辑器…" />}>
            <EditorView />
          </Suspense>
        )}
      </div>
      {activeTab && !diffOpen && <UpdateBanner />}
      <StatusBar />
    </main>
  );
}

function PaneLoading({ label, spinner = true }: { label: string; spinner?: boolean }) {
  return (
    <div className="boot-status" style={{ padding: '48px', justifyContent: 'center' }}>
      {spinner && <LoaderCircle size={18} className="spin" />}
      {label}
    </div>
  );
}

function WelcomeScreen({
  hasRoot,
  onPickFolder,
  onQuickOpen,
  onNewMindMap,
}: {
  hasRoot: boolean;
  onPickFolder: () => void;
  onQuickOpen: () => void;
  onNewMindMap: () => void;
}) {
  return (
    <div className="welcome-screen">
      <div className="eyebrow welcome-eyebrow">MARKDOWN READER / LAB GLASS</div>
      <div className="welcome-art">
        <BookOpen size={36} />
      </div>
      <h1>{hasRoot ? '选择一篇文档开始阅读' : '开始使用 MarkDownReader'}</h1>
      <p className="welcome-lead">
        {hasRoot
          ? '从左侧文件树选择文件，或按 Ctrl+P 快速打开当前根目录中的文档。'
          : '选择或拖入一个文件夹，也可以直接拖入 Markdown 文件。'}
      </p>
      <div className="welcome-actions">
        <button type="button" className="btn btn-primary" onClick={onPickFolder}>
          选择文件夹
        </button>
        {hasRoot && (
          <>
            <button type="button" className="btn btn-ghost" onClick={onNewMindMap}>
              <GitFork size={15} style={{ marginRight: '6px' }} />
              新建思维导图
            </button>
            <button type="button" className="btn btn-ghost" onClick={onQuickOpen}>
              快速打开 (Ctrl+P)
            </button>
          </>
        )}
      </div>
      <div className="welcome-tips">
        <div>
          <span className="welcome-tip-keys">
            <kbd>Ctrl</kbd>
            <kbd>P</kbd>
          </span>
          <span>快速打开文件</span>
        </div>
        <div>
          <span className="welcome-tip-keys">
            <kbd>Ctrl</kbd>
            <kbd>E</kbd>
          </span>
          <span>阅读 / 分屏 / 源码 / 导图</span>
        </div>
        <div>
          <span className="welcome-tip-keys">
            <kbd>Ctrl</kbd>
            <kbd>Shift</kbd>
            <kbd>F</kbd>
          </span>
          <span>全文搜索</span>
        </div>
        <div>
          <span className="welcome-tip-keys">
            <kbd>Ctrl</kbd>
            <kbd>Shift</kbd>
            <kbd>E</kbd>
          </span>
          <span>导出 PDF</span>
        </div>
      </div>
    </div>
  );
}
