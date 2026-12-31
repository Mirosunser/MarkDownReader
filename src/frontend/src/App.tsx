import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, LoaderCircle, X } from 'lucide-react';
import { invoke } from './bridge/host';
import { ConfirmDialog } from './components/Modal';
import { BackgroundLayer } from './components/BackgroundLayer';
import { WindowTitleBar } from './components/WindowTitleBar';
import { WorkbenchLayout } from './components/WorkbenchLayout';

const SettingsViewLazy = lazy(() =>
  import('./components/SettingsView').then((module) => ({ default: module.SettingsView })),
);
const QuickOpenModalLazy = lazy(() =>
  import('./components/QuickOpenModal').then((module) => ({ default: module.QuickOpenModal })),
);
const NewMindMapModalLazy = lazy(() =>
  import('./components/NewMindMapModal').then((m) => ({ default: m.NewMindMapModal })),
);
import {
  flushPersistedState,
  getFrontendInitMetrics,
  isTabDirty,
  isTabLoaded,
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
      '.mermaid-block[data-mermaid-state="pending"], .mermaid-block[data-mermaid-state="rendering"], .math-pending, code[data-highlight-pending="true"]',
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
  const exporting = useAppStore((state) => state.exporting);
  const settingsOpen = useAppStore((state) => state.settingsOpen);
  const quickOpenOpen = useAppStore((state) => state.quickOpenOpen);
  const toasts = useAppStore((state) => state.toasts);
  const dismissToast = useAppStore((state) => state.dismissToast);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [newMindMapOpen, setNewMindMapOpen] = useState(false);
  const closingRef = useRef(false);
  const reportedUiReadyRef = useRef(false);

  const dirty = isTabDirty(activeTab);

  useEffect(() => {
    void useAppStore.getState().init();
  }, []);

  // Optional end-to-end startup telemetry: report once after the initialized UI has painted two
  // frames. Older hosts simply reject this unknown method; never disturb rendering or startup.
  useEffect(() => {
    if (!initialized || initError || reportedUiReadyRef.current) return;
    reportedUiReadyRef.current = true;
    const state = useAppStore.getState();
    const metrics = getFrontendInitMetrics();
    const payload = {
      initMs: metrics.initMs ?? undefined,
      tabCount: state.tabs.length,
      preloadedHit: metrics.preloadedHit,
    };
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void invoke('app.reportStartupMetrics', payload).catch(() => {
          // Older host without startup telemetry: ignore silently.
        });
      });
    });
  }, [initialized, initError]);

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

  const requestCloseTabs = useCallback((targets: Tab[], actionLabel?: string) => {
    if (targets.length === 0) return;
    const dirtyTabs = targets.filter(isTabDirty);
    if (dirtyTabs.length === 0) {
      // Nothing unsaved: close the whole batch in one store update, no prompt.
      useAppStore.getState().closeTabs(targets.map((tab) => tab.id));
      return;
    }
    const names = dirtyTabs.slice(0, 3).map((tab) => tab.name).join('、');
    setConfirm({
      title: actionLabel ?? '有未保存的修改',
      message: `将关闭总计 ${targets.length} 个标签，其中 ${dirtyTabs.length} 个包含未保存的修改（${names}${dirtyTabs.length > 3 ? ' 等' : ''}）。关闭后这些修改将丢失。`,
      confirmLabel: '放弃修改并关闭',
      danger: true,
      onConfirm: () => {
        useAppStore.getState().closeTabs(targets.map((tab) => tab.id));
        setConfirm(null);
      },
    });
  }, []);

  const requestRemoveRoot = useCallback((root: string) => {
    const state = useAppStore.getState();
    const dirtyTabs = tabsForRoot(state.tabs, root).filter(isTabDirty);
    if (dirtyTabs.length > 0) {
      const names = dirtyTabs.slice(0, 3).map((tab) => tab.name).join('、');
      setConfirm({
        title: '移除已导入文件夹',
        message: `根目录“${basename(root)}”下有 ${dirtyTabs.length} 个未保存的标签（${names}${dirtyTabs.length > 3 ? ' 等' : ''}）。仅从软件列表移除，不会删除本地磁盘文件，但未保存的修改将丢失。`,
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

  const requestRemoveAllRoots = useCallback(() => {
    const state = useAppStore.getState();
    if (state.roots.length === 0) return;
    const dirtyTabs = state.tabs.filter(isTabDirty);
    if (dirtyTabs.length > 0) {
      const names = dirtyTabs.slice(0, 3).map((tab) => tab.name).join('、');
      setConfirm({
        title: '移除全部已导入文件夹',
        message: `将移除全部 ${state.roots.length} 个已导入文件夹并关闭其 ${state.tabs.length} 个标签，其中 ${dirtyTabs.length} 个标签包含未保存的修改（${names}${dirtyTabs.length > 3 ? ' 等' : ''}）。仅从软件列表移除，不会删除本地磁盘文件，但未保存的修改将丢失。`,
        confirmLabel: '放弃修改并全部移除',
        danger: true,
        onConfirm: async () => {
          await useAppStore.getState().removeAllRoots();
          setConfirm(null);
        },
      });
      return;
    }
    setConfirm({
      title: '移除全部已导入文件夹',
      message: `将从软件列表移出全部 ${state.roots.length} 个已导入文件夹并关闭其标签（不会删除本地磁盘文件）。`,
      confirmLabel: '全部移除',
      onConfirm: async () => {
        await useAppStore.getState().removeAllRoots();
        setConfirm(null);
      },
    });
  }, []);

  const exportPdf = useCallback(async () => {
    const state = useAppStore.getState();
    const tab = selectActiveTab(state);
    if (!tab) {
      state.showToast('没有打开的文件', 'info');
      return;
    }
    if (!isTabLoaded(tab) || tab.loading) {
      state.showToast('文件尚未载入完成，暂不能导出 PDF', 'info');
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
      if (key === 'f' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        const target = event.target as Element | null;
        const focusInCm = Boolean(target?.closest?.('.cm-editor'));
        state.requestDocFind(focusInCm);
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
        <Suspense
          fallback={
            <div
              className="boot-status"
              style={{ flex: 1, padding: '48px', justifyContent: 'center' }}
            >
              <LoaderCircle size={18} className="spin" />
              正在载入设置…
            </div>
          }
        >
          <SettingsViewLazy />
        </Suspense>
        {toastLayer}
        {confirmLayer}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <BackgroundLayer />
      <WindowTitleBar />
      <WorkbenchLayout
        onRequestCloseTab={requestCloseTab}
        onRequestCloseTabs={requestCloseTabs}
        onRequestRemoveRoot={requestRemoveRoot}
        onRequestRemoveAllRoots={requestRemoveAllRoots}
        onExportPdf={() => void exportPdf()}
        onNewMindMap={() => setNewMindMapOpen(true)}
      />
      {quickOpenOpen && (
        <Suspense fallback={null}>
          <QuickOpenModalLazy />
        </Suspense>
      )}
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

export default App;
