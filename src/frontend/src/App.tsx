import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { BookOpen, GitFork, LoaderCircle, X } from 'lucide-react';
import { invoke } from './bridge/host';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { ReaderView } from './components/ReaderView';
import { EditorView } from './components/EditorView';
import { DiffView } from './components/DiffView';
import { OutlinePanel } from './components/OutlinePanel';
import { UpdateBanner } from './components/UpdateBanner';
import { StatusBar } from './components/StatusBar';
import { QuickOpenModal } from './components/QuickOpenModal';
import { ConfirmDialog } from './components/Modal';
import { BackgroundLayer } from './components/BackgroundLayer';
import { SettingsView } from './components/SettingsView';
import { WindowTitleBar } from './components/WindowTitleBar';

const MindMapOutlinerView = lazy(() => import('./components/MindMapOutlinerView'));
const NewMindMapModalLazy = lazy(() =>
  import('./components/NewMindMapModal').then((m) => ({ default: m.NewMindMapModal })),
);
import {
  flushPersistedState,
  isTabDirty,
  selectActiveTab,
  tabsForRoot,
  useAppStore,
} from './state/useAppStore';
import type { Tab } from './types';
import { basename, dirname } from './utils/path';

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}

async function waitForRenderReady(): Promise<void> {
  try {
    await document.fonts.ready;
  } catch {
    // Font loading API is optional; rendering can continue without it.
  }
  await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
  const started = performance.now();
  while (performance.now() - started < 7000) {
    const pending = document.querySelectorAll(
      '.mermaid-block[data-mermaid-state="pending"], .mermaid-block[data-mermaid-state="rendering"]',
    );
    if (pending.length === 0) break;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 60));
  }
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

function App() {
  const initialized = useAppStore((state) => state.initialized);
  const initError = useAppStore((state) => state.initError);
  const activeTab = useAppStore(selectActiveTab);
  const viewMode = useAppStore((state) => state.viewMode);
  const diffOpen = useAppStore((state) => state.diffOpen);
  const outlineOpen = useAppStore((state) => state.outlineOpen);
  const sidebarOpen = useAppStore((state) => state.sidebarOpen);
  const exporting = useAppStore((state) => state.exporting);
  const settingsOpen = useAppStore((state) => state.settingsOpen);
  const toasts = useAppStore((state) => state.toasts);
  const dismissToast = useAppStore((state) => state.dismissToast);
  const hasRoot = useAppStore((state) => state.roots.length > 0);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [newMindMapOpen, setNewMindMapOpen] = useState(false);
  const closingRef = useRef(false);

  const dirty = isTabDirty(activeTab);

  useEffect(() => {
    void useAppStore.getState().init();
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => {
      useAppStore.getState().setSystemTheme(media.matches ? 'dark' : 'light');
    };
    media.addEventListener('change', handler);
    return () => media.removeEventListener('change', handler);
  }, []);

  useEffect(() => {
    document.title = activeTab
      ? `${dirty ? '● ' : ''}${activeTab.name} — MarkDownReader`
      : 'MarkDownReader';
  }, [activeTab?.name, activeTab?.path, dirty]);

  const requestCloseTab = useCallback((tab: Tab) => {
    if (isTabDirty(tab)) {
      setConfirm({
        title: '有未保存的修改',
        message: `“${tab.name}”包含尚未保存的修改。关闭后这些修改将丢失。`,
        confirmLabel: '放弃修改并关闭',
        danger: true,
        onConfirm: () => {
          useAppStore.getState().closeTab(tab.id);
          setConfirm(null);
        },
      });
    } else {
      useAppStore.getState().closeTab(tab.id);
    }
  }, []);

  const requestCloseActiveTab = useCallback(() => {
    const tab = selectActiveTab(useAppStore.getState());
    if (tab) requestCloseTab(tab);
  }, [requestCloseTab]);

  const requestRemoveRoot = useCallback((root: string) => {
    const state = useAppStore.getState();
    const dirtyTabs = tabsForRoot(state.tabs, root).filter(isTabDirty);
    if (dirtyTabs.length > 0) {
      const names = dirtyTabs.slice(0, 3).map((tab) => tab.name).join('、');
      setConfirm({
        title: '移除根目录',
        message: `根目录“${basename(root)}”下有 ${dirtyTabs.length} 个未保存的标签（${names}${dirtyTabs.length > 3 ? ' 等' : ''}）。移除后这些标签会被关闭，未保存的修改将丢失。`,
        confirmLabel: '放弃修改并移除',
        danger: true,
        onConfirm: async () => {
          await useAppStore.getState().removeRoot(root);
          setConfirm(null);
        },
      });
    } else {
      void state.removeRoot(root);
    }
  }, []);

  const exportPdf = useCallback(async () => {
    const state = useAppStore.getState();
    const tab = selectActiveTab(state);
    if (!tab) {
      state.showToast('没有打开的文件', 'info');
      return;
    }
    if (state.exporting) return;
    const previous = {
      viewMode: state.viewMode,
      diffOpen: state.diffOpen,
      diffOverride: state.diffOverride,
    };
    useAppStore.setState({
      exporting: true,
      diffOpen: false,
      diffOverride: null,
      viewMode: 'reader',
    });
    try {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      await waitForRenderReady();
      const baseName = tab.name.replace(/\.[^.]+$/, '') || tab.name;
      const response = await invoke<{ cancelled?: boolean; saved?: boolean; path?: string }>(
        'export.pdf',
        { defaultName: `${baseName}.pdf`, defaultDir: dirname(tab.path) },
        120000,
      );
      if (response?.saved) {
        useAppStore
          .getState()
          .showToast(response.path ? `PDF 已导出：${response.path}` : 'PDF 已导出', 'success');
      }
    } catch (error) {
      useAppStore
        .getState()
        .showToast(
          `导出 PDF 失败：${error instanceof Error ? error.message : String(error)}`,
          'error',
        );
    } finally {
      useAppStore.setState({
        exporting: false,
        viewMode: previous.viewMode,
        diffOpen: previous.diffOpen,
        diffOverride: previous.diffOverride,
      });
    }
  }, []);

  const handleCloseRequest = useCallback(() => {
    if (closingRef.current) return;
    const state = useAppStore.getState();
    const dirtyTabs = state.tabs.filter(isTabDirty);
    if (dirtyTabs.length === 0) {
      closingRef.current = true;
      void (async () => {
        await flushPersistedState();
        try {
          await invoke('app.confirmClose');
        } catch (error) {
          closingRef.current = false;
          state.showToast(
            `关闭窗口失败：${error instanceof Error ? error.message : String(error)}`,
            'error',
          );
        }
      })();
      return;
    }
    const names = dirtyTabs.slice(0, 4).map((tab) => tab.name).join('、');
    setConfirm({
      title: '关闭窗口？',
      message: `有 ${dirtyTabs.length} 个标签包含未保存的修改：${names}${dirtyTabs.length > 4 ? ' 等' : ''}。关闭窗口将丢弃这些修改。`,
      confirmLabel: '放弃更改并关闭窗口',
      danger: true,
      onConfirm: async () => {
        await flushPersistedState();
        await invoke('app.confirmClose');
        setConfirm(null);
      },
    });
  }, []);

  useEffect(() => {
    const listener = () => handleCloseRequest();
    window.addEventListener('mdr:close-requested', listener);
    return () => window.removeEventListener('mdr:close-requested', listener);
  }, [handleCloseRequest]);

  // Issue #1 fallback: when returning to the window, switching tabs/roots (store
  // actions call reconcile directly), or while foreground-visible, do a cheap
  // stat-only reconciliation. Hidden/minimized windows pause the timer.
  useEffect(() => {
    let disposed = false;
    const reconcile = () => {
      if (disposed || document.visibilityState !== 'visible') return;
      void useAppStore.getState().reconcileActiveTab();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') reconcile();
    };
    window.addEventListener('focus', reconcile);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && document.hasFocus()) reconcile();
    }, 2000);
    return () => {
      disposed = true;
      window.removeEventListener('focus', reconcile);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      const state = useAppStore.getState();
      if (key === ',') {
        event.preventDefault();
        event.stopPropagation();
        if (state.settingsOpen) state.closeSettings();
        else state.openSettings();
        return;
      }
      if (
        document.querySelector('.modal-backdrop, .quick-open-backdrop, .mermaid-modal-backdrop')
      ) {
        return;
      }
      if (state.settingsOpen) return;

      if (key === 'e' && event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        void exportPdf();
        return;
      }
      if (key === 'e' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        const next =
          state.viewMode === 'reader'
            ? 'split'
            : state.viewMode === 'split'
              ? 'source'
              : state.viewMode === 'source'
                ? 'mindmap'
                : 'reader';
        state.setViewMode(next);
        return;
      }
      if (key === 'f' && event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        state.requestSearchFocus();
        return;
      }
      if (key === 'p' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        state.setQuickOpenOpen(true);
        return;
      }
      if (key === 's' && !event.shiftKey) {
        const target = event.target as Element | null;
        if (target?.closest?.('.inline-block-editor')) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        void state.saveTab();
        return;
      }
      if (key === 'w' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        requestCloseActiveTab();
        return;
      }
      if (key === '=' || key === '+') {
        event.preventDefault();
        event.stopPropagation();
        state.setFontSize(state.fontSize + 1);
        return;
      }
      if (key === '-' || key === '_') {
        event.preventDefault();
        event.stopPropagation();
        state.setFontSize(state.fontSize - 1);
        return;
      }
      if (key === '0') {
        event.preventDefault();
        event.stopPropagation();
        state.setFontSize(16);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [exportPdf, requestCloseActiveTab]);

  useEffect(() => {
    const onDragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (event: DragEvent) => {
      const files = Array.from(event.dataTransfer?.files ?? []) as Array<File & { path?: string }>;
      if (files.length === 0) return;
      event.preventDefault();
      const paths = files
        .map((file) => file.path)
        .filter((path): path is string => typeof path === 'string' && path.length > 0);
      if (paths.length > 0) void useAppStore.getState().handleOpenPaths(paths);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const startResize = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = useAppStore.getState().sidebarWidth;
    document.body.classList.add('resizing-sidebar');
    const onMove = (moveEvent: MouseEvent) => {
      useAppStore.getState().setSidebarWidth(startWidth + moveEvent.clientX - startX);
    };
    const onUp = () => {
      document.body.classList.remove('resizing-sidebar');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  if (!initialized) {
    return (
      <div className="boot-screen">
        <div className="boot-logo">
          <BookOpen size={32} />
        </div>
        <h1>MarkDownReader</h1>
        <p>轻量、秒开、纯离线的 Markdown 阅读与轻编辑。</p>
        <div className="boot-status">
          <LoaderCircle size={16} className="spin" />
          正在载入工作区…
        </div>
      </div>
    );
  }

  if (initError) {
    return (
      <div className="boot-screen fatal">
        <div className="boot-logo">
          <BookOpen size={32} />
        </div>
        <h1>无法载入 MarkDownReader</h1>
        <p>{initError}</p>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          重新载入
        </button>
      </div>
    );
  }

  const toastLayer = (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.type}`}>
          <span>{toast.message}</span>
          <button type="button" title="关闭提示" onClick={() => dismissToast(toast.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );

  const confirmLayer = confirm ? (
    <ConfirmDialog
      title={confirm.title}
      message={confirm.message}
      confirmLabel={confirm.confirmLabel}
      danger={confirm.danger}
      onConfirm={confirm.onConfirm}
      onCancel={() => {
        closingRef.current = false;
        setConfirm(null);
      }}
    />
  ) : null;

  if (settingsOpen) {
    return (
      <div className="app-shell settings-shell">
        <BackgroundLayer />
        <WindowTitleBar />
        <SettingsView />
        {toastLayer}
        {confirmLayer}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <BackgroundLayer />
      <WindowTitleBar />
      <TopBar
        onRequestCloseTab={requestCloseTab}
        onRequestRemoveRoot={requestRemoveRoot}
        onExportPdf={() => void exportPdf()}
      />
      <div className="app-body">
        {sidebarOpen && <Sidebar />}
        {sidebarOpen && (
          <div
            className="sidebar-resizer"
            title="拖动调整侧栏宽度"
            onMouseDown={startResize}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整侧栏宽度"
          />
        )}
        <main className="main-pane">
          <div className="main-content">
            {!activeTab ? (
              <WelcomeScreen
                hasRoot={hasRoot}
                onPickFolder={() => void useAppStore.getState().pickAndAddRoot()}
                onQuickOpen={() => useAppStore.getState().setQuickOpenOpen(true)}
                onNewMindMap={() => setNewMindMapOpen(true)}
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
        </main>
        {outlineOpen && activeTab && !diffOpen && viewMode !== 'mindmap' && <OutlinePanel />}
      </div>
      <StatusBar />
      <QuickOpenModal />
      {exporting && (
        <div className="export-overlay" role="status">
          <LoaderCircle size={20} className="spin" />
          正在准备 PDF…
        </div>
      )}
      {toastLayer}
      {confirmLayer}
      {newMindMapOpen && (
        <Suspense fallback={null}>
          <NewMindMapModalLazy onClose={() => setNewMindMapOpen(false)} />
        </Suspense>
      )}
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

export default App;
