import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Check,
  ChevronDown,
  CodeXml,
  Coffee,
  Columns2,
  Copy,
  Ellipsis,
  ExternalLink,
  FileDown,
  FilePlus,
  FileText,
  Folder,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  GitCompare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Pencil,
  Settings2,
  Sparkles,
  Sun,
  Trash,
  X,
} from 'lucide-react';
import { invoke } from '../bridge/host';
import {
  isTabDirty,
  selectActiveTab,
  tabsForRoot,
  useAppStore,
} from '../state/useAppStore';
import type { Tab, Theme, ViewMode } from '../types';
import { copyText } from '../utils/clipboard';
import { emitFileCommand } from '../utils/fileCommands';
import { basename, dirname, isSubPath, relativePath } from '../utils/path';

interface TopBarProps {
  onRequestCloseTab: (tab: Tab) => void;
  onRequestRemoveRoot: (root: string) => void;
  onExportPdf: () => void;
}

const MODES: Array<{ mode: ViewMode; label: string; title: string }> = [
  { mode: 'reader', label: '阅读', title: '阅读模式 (Ctrl+E 切换)' },
  { mode: 'split', label: '分屏', title: '分屏实时预览 (Ctrl+E 切换)' },
  { mode: 'source', label: '源码', title: 'CodeMirror 源码编辑 (Ctrl+E 切换)' },
];

const THEMES: Array<{ theme: Theme; label: string; icon: typeof Sun }> = [
  { theme: 'dark', label: '夜间 · Night', icon: Moon },
  { theme: 'light', label: '日间 · Day', icon: Sun },
  { theme: 'sepia', label: '护眼 · EyeCare', icon: Coffee },
];

export function TopBar({ onRequestCloseTab, onRequestRemoveRoot, onExportPdf }: TopBarProps) {
  const roots = useAppStore((state) => state.roots);
  const currentRoot = useAppStore((state) => state.currentRoot);
  const tabs = useAppStore((state) => state.tabs);
  const activeTab = useAppStore(selectActiveTab);
  const viewMode = useAppStore((state) => state.viewMode);
  const readerEditEnabled = useAppStore((state) => state.readerEditEnabled);
  const diffOpen = useAppStore((state) => state.diffOpen);
  const outlineOpen = useAppStore((state) => state.outlineOpen);
  const sidebarOpen = useAppStore((state) => state.sidebarOpen);
  const theme = useAppStore((state) => state.theme);
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  const switchRoot = useAppStore((state) => state.switchRoot);
  const pickAndAddRoot = useAppStore((state) => state.pickAndAddRoot);
  const setViewMode = useAppStore((state) => state.setViewMode);
  const toggleReaderEdit = useAppStore((state) => state.toggleReaderEdit);
  const openDiff = useAppStore((state) => state.openDiff);
  const closeDiff = useAppStore((state) => state.closeDiff);
  const toggleOutline = useAppStore((state) => state.toggleOutline);
  const toggleSidebar = useAppStore((state) => state.toggleSidebar);
  const setTheme = useAppStore((state) => state.setTheme);
  const showToast = useAppStore((state) => state.showToast);
  const glassEnabled = useAppStore((state) => state.glassEnabled);
  const acrylicEnabled = useAppStore((state) => state.acrylicEnabled);
  const setGlassEnabled = useAppStore((state) => state.setGlassEnabled);
  const openSettings = useAppStore((state) => state.openSettings);
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number } | null>(null);
  const [rootMenu, setRootMenu] = useState<{ x: number; y: number } | null>(null);
  const fileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const glassTitle = !glassEnabled
    ? '毛玻璃：已关闭（点击开启）'
    : acrylicEnabled
      ? '毛玻璃：已开启（系统 Acrylic）'
      : '毛玻璃：系统 Acrylic 不可用 · 已回退实色光晕';

  const rootTabs = useMemo(() => tabsForRoot(tabs, currentRoot), [tabs, currentRoot]);

  const defaultDir = useMemo(() => {
    if (!currentRoot) return null;
    if (activeTab && isSubPath(currentRoot, activeTab.path)) return dirname(activeTab.path);
    return currentRoot;
  }, [currentRoot, activeTab]);

  useEffect(() => {
    if (!fileMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (
        target &&
        (target.closest('.topbar-file-menu') || target.closest('.topbar-file-menu-button'))
      ) {
        return;
      }
      setFileMenu(null);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFileMenu(null);
    };
    const closeSimple = () => setFileMenu(null);
    window.addEventListener('mousedown', close, true);
    window.addEventListener('keydown', closeOnKey, true);
    window.addEventListener('resize', closeSimple);
    window.addEventListener('scroll', closeSimple, true);
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('keydown', closeOnKey, true);
      window.removeEventListener('resize', closeSimple);
      window.removeEventListener('scroll', closeSimple, true);
    };
  }, [fileMenu]);

  useEffect(() => {
    if (!rootMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target && (target.closest('.root-switcher-menu') || target.closest('.root-switcher'))) {
        return;
      }
      setRootMenu(null);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setRootMenu(null);
    };
    const closeSimple = () => setRootMenu(null);
    window.addEventListener('mousedown', close, true);
    window.addEventListener('keydown', closeOnKey, true);
    window.addEventListener('resize', closeSimple);
    window.addEventListener('scroll', closeSimple, true);
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('keydown', closeOnKey, true);
      window.removeEventListener('resize', closeSimple);
      window.removeEventListener('scroll', closeSimple, true);
    };
  }, [rootMenu]);

  function openRootMenu(event: React.MouseEvent<HTMLButtonElement>) {
    if (rootMenu) {
      setRootMenu(null);
      return;
    }
    setFileMenu(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 348;
    setRootMenu({
      x: Math.max(10, Math.min(rect.left, window.innerWidth - width - 10)),
      y: Math.max(10, Math.min(rect.bottom + 8, window.innerHeight - 280)),
    });
  }

  function openFileMenu(event: React.MouseEvent<HTMLButtonElement>) {
    if (fileMenu) {
      setFileMenu(null);
      return;
    }
    setRootMenu(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 236;
    const height = 330;
    setFileMenu({
      x: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8)),
    });
  }

  function openFilesSidebarForCommand() {
    useAppStore.setState({ sidebarOpen: true, sidebarTab: 'files' });
  }

  async function copyActivePath(absolute: boolean) {
    if (!activeTab) {
      showToast('没有打开的文件', 'info');
      return;
    }
    const text = absolute
      ? activeTab.path
      : relativePath(currentRoot ?? activeTab.rootPath, activeTab.path) || activeTab.name;
    const ok = await copyText(text);
    showToast(ok ? `已复制${absolute ? '绝对' : '相对'}路径` : '复制失败', ok ? 'success' : 'error');
  }

  async function revealActive() {
    if (!activeTab) return;
    try {
      await invoke('fs.revealInExplorer', { path: activeTab.path });
    } catch (error) {
      showToast(
        `无法在资源管理器中显示：${error instanceof Error ? error.message : String(error)}`,
        'error',
      );
    }
  }

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-button topbar-sidebar-toggle"
          onClick={toggleSidebar}
          title={sidebarOpen ? '隐藏侧栏' : '显示侧栏'}
          aria-label={sidebarOpen ? '隐藏侧栏' : '显示侧栏'}
        >
          {sidebarOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
        </button>
        <div className="brand" title="MarkDownReader · 离线 Markdown 阅读器">
          <div className="brand-mark">
            <svg
              width="18"
              height="18"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M1 11V3L6 8L11 3V11" />
            </svg>
          </div>
          <div className="brand-text">
            <span className="eyebrow brand-eyebrow">LAB GLASS</span>
            <span className="brand-name">MarkDownReader</span>
          </div>
        </div>
        <div className="root-controls">
          <button
            type="button"
            className={`root-switcher${rootMenu ? ' open' : ''}`}
            onClick={openRootMenu}
            title={currentRoot ?? '选择根目录'}
            aria-label="切换根目录"
            aria-haspopup="menu"
            aria-expanded={Boolean(rootMenu)}
          >
            <FolderOpen size={15} />
            <span className="root-switcher-text">
              <span className="eyebrow root-switcher-eyebrow">ROOT</span>
              <span className="root-switcher-name">
                {currentRoot ? basename(currentRoot) : '选择根目录'}
              </span>
            </span>
            <ChevronDown size={13} className="root-chevron" />
          </button>
          <button
            ref={fileMenuButtonRef}
            type="button"
            className={`icon-button topbar-file-menu-button${fileMenu ? ' active' : ''}`}
            onClick={openFileMenu}
            title="文件操作：新建 / 重命名 / 复制路径 / 移入回收站"
            aria-label="文件操作"
            aria-haspopup="menu"
            aria-expanded={Boolean(fileMenu)}
          >
            <Ellipsis size={18} />
          </button>
        </div>
      </div>

      <div className="tab-strip" role="tablist" aria-label="打开的文件">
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

      <div className="topbar-actions">
        <div className="segmented mode-switch" role="group" aria-label="视图模式">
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
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        {!diffOpen && viewMode === 'reader' && (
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
        )}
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
          className={`icon-button${outlineOpen ? ' active' : ''}`}
          onClick={toggleOutline}
          title={outlineOpen ? '隐藏大纲' : '显示大纲'}
          aria-label={outlineOpen ? '隐藏大纲' : '显示大纲'}
        >
          <PanelRight size={17} />
        </button>
        <button
          type="button"
          className={`icon-button glass-toggle${glassEnabled ? ' active' : ''} ${
            !glassEnabled ? 'fallback' : acrylicEnabled ? 'acrylic' : 'fallback'
          }`}
          onClick={() => void setGlassEnabled(!glassEnabled)}
          title={glassTitle}
          aria-label="切换毛玻璃"
          aria-pressed={glassEnabled}
        >
          <Sparkles size={16} />
        </button>
        <div className="segmented theme-switch" role="group" aria-label="主题">
          {THEMES.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.theme}
                type="button"
                className={theme === item.theme ? 'active' : ''}
                title={item.label}
                aria-label={item.label}
                aria-pressed={theme === item.theme}
                onClick={() => setTheme(item.theme)}
              >
                <Icon size={15} />
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="icon-button topbar-settings-button"
          onClick={openSettings}
          title="打开设置 (Ctrl+,)"
          aria-label="打开设置"
        >
          <Settings2 size={17} />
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
      {rootMenu && createPortal(
        <div
          className="root-switcher-menu"
          role="menu"
          aria-label="切换根目录"
          style={{ left: rootMenu.x, top: rootMenu.y }}
        >
          <div className="root-menu-heading">
            <span className="eyebrow">WORKSPACE ROOTS</span>
            <span className="root-menu-count">{roots.length}</span>
          </div>
          <div className="root-menu-list">
            {roots.map((root) => {
              const current = root === currentRoot;
              const name = basename(root);
              return (
                <div key={root} className={`root-menu-row${current ? ' selected' : ''}`}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={current}
                    className="root-menu-item"
                    title={root}
                    onClick={() => {
                      setRootMenu(null);
                      if (!current) void switchRoot(root);
                    }}
                  >
                    <span className="root-menu-check">
                      {current ? <Check size={14} /> : <Folder size={14} />}
                    </span>
                    <span className="root-menu-text">
                      <span className="root-menu-name">{name}</span>
                      <span className="root-menu-path">{root}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="root-menu-remove"
                    title={`移除根目录 ${name}`}
                    aria-label={`移除根目录 ${name}`}
                    onClick={() => {
                      setRootMenu(null);
                      onRequestRemoveRoot(root);
                    }}
                  >
                    <FolderMinus size={15} />
                  </button>
                </div>
              );
            })}
            {roots.length === 0 && <div className="root-menu-empty">尚未添加根目录</div>}
          </div>
          <div className="root-menu-separator" />
          <button
            type="button"
            role="menuitem"
            className="root-menu-add"
            onClick={() => {
              setRootMenu(null);
              void pickAndAddRoot();
            }}
          >
            <FolderPlus size={15} />
            <span>添加根目录…</span>
          </button>
        </div>,
        document.body,
      )}
      {fileMenu && createPortal(
        <div
          className="context-menu topbar-file-menu"
          role="menu"
          style={{ left: fileMenu.x, top: fileMenu.y }}
          aria-label="文件操作"
        >
          <button
            type="button"
            role="menuitem"
            disabled={!defaultDir}
            onClick={() => {
              if (!defaultDir) return;
              setFileMenu(null);
              openFilesSidebarForCommand();
              emitFileCommand({ command: 'new-file', dirPath: defaultDir });
            }}
          >
            <FilePlus size={15} /> 新建 Markdown 文件
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!defaultDir}
            onClick={() => {
              if (!defaultDir) return;
              setFileMenu(null);
              openFilesSidebarForCommand();
              emitFileCommand({ command: 'new-folder', dirPath: defaultDir });
            }}
          >
            <FolderPlus size={15} /> 新建文件夹
          </button>
          <div className="context-menu-separator" />
          <button
            type="button"
            role="menuitem"
            disabled={!activeTab}
            onClick={() => {
              if (!activeTab) return;
              setFileMenu(null);
              openFilesSidebarForCommand();
              emitFileCommand({ command: 'rename', path: activeTab.path });
            }}
          >
            <Pencil size={15} /> 重命名当前文件
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!activeTab}
            onClick={() => {
              setFileMenu(null);
              void copyActivePath(true);
            }}
          >
            <Copy size={15} /> 复制绝对路径
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!activeTab}
            onClick={() => {
              setFileMenu(null);
              void copyActivePath(false);
            }}
          >
            <Copy size={15} /> 复制相对路径
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!activeTab}
            onClick={() => {
              setFileMenu(null);
              void revealActive();
            }}
          >
            <ExternalLink size={15} /> 在资源管理器中显示
          </button>
          <div className="context-menu-separator" />
          <button
            type="button"
            role="menuitem"
            className="danger"
            disabled={!activeTab}
            onClick={() => {
              if (!activeTab) return;
              setFileMenu(null);
              openFilesSidebarForCommand();
              emitFileCommand({ command: 'delete', path: activeTab.path });
            }}
          >
            <Trash size={15} /> 移入回收站
          </button>
        </div>,
        document.body,
      )}
    </header>
  );
}
