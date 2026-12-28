import { lazy, Suspense, useMemo } from 'react';
import {
  BookOpen,
  CodeXml,
  Columns2,
  FileDown,
  GitCompare,
  GitFork,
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
import { EditorView } from './EditorView';
import { DiffView } from './DiffView';
import { UpdateBanner } from './UpdateBanner';
import { StatusBar } from './StatusBar';
import { useAppStore, isTabDirty, selectActiveTab, tabsForRoot } from '../state/useAppStore';
import type { Tab, ViewMode } from '../types';

const MindMapOutlinerView = lazy(() => import('./MindMapOutlinerView'));

const MODES: Array<{ mode: ViewMode; label: string; title: string }> = [
  { mode: 'reader', label: '阅读', title: '阅读模式 (Ctrl+E 切换)' },
  { mode: 'split', label: '分屏', title: '分屏实时预览 (Ctrl+E 切换)' },
  { mode: 'source', label: '源码', title: 'CodeMirror 源码编辑 (Ctrl+E 切换)' },
  { mode: 'mindmap', label: '导图', title: '幕布大纲与思维导图 (Ctrl+E 切换)' },
];

interface MainReadingPaneProps {
  onRequestCloseTab: (tab: Tab) => void;
  onRequestRemoveRoot: (root: string) => void;
  onExportPdf: () => void;
  onNewMindMap: () => void;
  onDragHandleMouseDown: (event: React.MouseEvent<HTMLElement>) => void;
}

export function MainReadingPane({
  onRequestCloseTab,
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

  const rootTabs = useMemo(() => tabsForRoot(tabs, currentRoot), [tabs, currentRoot]);
  const hasRoot = roots.length > 0;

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
        <div className="tab-strip wb-tab-strip" role="tablist" aria-label="打开的文件">
          {rootTabs.length === 0 && <span className="tab-strip-empty">未打开文件</span>}
          {rootTabs.map((tab) => {
            const active = activeTab?.id === tab.id;
            const dirty = isTabDirty(tab);
            return (
              <div
                key={tab.id}
                className={`tab${active ? ' active' : ''}${dirty ? ' dirty' : ''}`}
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                title={`${tab.path}${dirty ? '  • 未保存' : ''}`}
                onClick={() => setActiveTab(tab.id)}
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

      <div className="main-content">
        {!activeTab ? (
          <WelcomeScreen
            hasRoot={hasRoot}
            onPickFolder={() => void useAppStore.getState().pickAndAddRoot()}
            onQuickOpen={() => useAppStore.getState().setQuickOpenOpen(true)}
            onNewMindMap={onNewMindMap}
          />
        ) : diffOpen ? (
          <DiffView />
        ) : viewMode === 'reader' ? (
          <ReaderView />
        ) : viewMode === 'mindmap' ? (
          <Suspense
            fallback={
              <div className="boot-status" style={{ padding: '48px', justifyContent: 'center' }}>
                <LoaderCircle size={18} className="spin" />
                正在载入大纲与思维导图…
              </div>
            }
          >
            <MindMapOutlinerView />
          </Suspense>
        ) : (
          <EditorView />
        )}
      </div>
      {activeTab && !diffOpen && <UpdateBanner />}
      <StatusBar />
    </main>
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
