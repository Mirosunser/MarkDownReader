import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Ellipsis,
  ExternalLink,
  FilePlus,
  FileText,
  Folder,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Search,
  Trash,
  X,
} from 'lucide-react';
import { invoke } from '../bridge/host';
import { ConfirmDialog, PromptDialog } from './Modal';
import { selectActiveTab, useAppStore } from '../state/useAppStore';
import type {
  FileNode,
  FileSortBy,
  FileSortOrder,
  SearchHit,
  SearchResult,
  SidebarTab,
} from '../types';
import { copyText } from '../utils/clipboard';
import { emitFileCommand, subscribeFileCommands } from '../utils/fileCommands';
import type { FileCommand } from '../utils/fileCommands';
import { sortFileTree } from '../utils/fileSort';
import {
  basename,
  dirname,
  isSubPath,
  isTextFile,
  pathKey,
  relativePath,
} from '../utils/path';

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

interface ContextMenuState {
  x: number;
  y: number;
  node: FileNode;
}

const FILE_SORT_BY_OPTIONS: Array<{ value: FileSortBy; label: string }> = [
  { value: 'name', label: '名称' },
  { value: 'mtime', label: '修改日期' },
  { value: 'type', label: '类型' },
];

const FILE_SORT_ORDER_OPTIONS: Array<{ value: FileSortOrder; label: string }> = [
  { value: 'asc', label: '递增' },
  { value: 'desc', label: '递减' },
];

const MENU_MARGIN = 8;

type PromptState =
  | { kind: 'new-file'; dirPath: string; initialValue: string }
  | { kind: 'new-folder'; dirPath: string; initialValue: string }
  | { kind: 'rename'; node: FileNode; initialValue: string };

function filterTree(node: FileNode, rawQuery: string, isRoot: boolean): FileNode | null {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return node;
  if (!node.isDirectory) {
    return node.name.toLowerCase().includes(query) || node.path.toLowerCase().includes(query)
      ? node
      : null;
  }
  if (!isRoot && node.name.toLowerCase().includes(query)) return node;
  const children = (node.children ?? [])
    .map((child) => filterTree(child, query, false))
    .filter((child): child is FileNode => child !== null);
  if (!isRoot && children.length === 0) return null;
  return { ...node, children };
}

function findTreeNode(node: FileNode | null, path: string): FileNode | null {
  if (!node) return null;
  if (pathKey(node.path) === pathKey(path)) return node;
  for (const child of node.children ?? []) {
    const found = findTreeNode(child, path);
    if (found) return found;
  }
  return null;
}

function FilesPanel() {
  const currentRoot = useAppStore((state) => state.currentRoot);
  const onlyMarkdown = useAppStore((state) => state.onlyMarkdown);
  const setOnlyMarkdown = useAppStore((state) => state.setOnlyMarkdown);
  const fileSortBy = useAppStore((state) => state.fileSortBy);
  const fileSortOrder = useAppStore((state) => state.fileSortOrder);
  const setFileSortBy = useAppStore((state) => state.setFileSortBy);
  const setFileSortOrder = useAppStore((state) => state.setFileSortOrder);
  const treeVersion = useAppStore((state) => state.treeVersion);
  const activeTab = useAppStore(selectActiveTab);
  const openFile = useAppStore((state) => state.openFile);
  const bumpTree = useAppStore((state) => state.bumpTree);
  const pickAndAddRoot = useAppStore((state) => state.pickAndAddRoot);
  const showToast = useAppStore((state) => state.showToast);

  const [tree, setTree] = useState<FileNode | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null);
  const [sortSubmenuOpen, setSortSubmenuOpen] = useState(false);
  const [submenuPos, setSubmenuPos] = useState<{ x: number; y: number } | null>(null);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileNode | null>(null);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const sortSubmenuAnchorRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setFilter('');
    setExpanded(new Set());
    setTree(null);
    setError(null);
    setContextMenu(null);
    setSortMenu(null);
    setSortSubmenuOpen(false);
    setSubmenuPos(null);
    setPrompt(null);
    setDeleteTarget(null);
  }, [currentRoot]);

  useEffect(() => {
    if (!currentRoot) {
      setTree(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void invoke<FileNode>('fs.listTree', { rootPath: currentRoot, onlyMarkdown })
      .then((result) => {
        if (!cancelled) setTree(result);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(errorMessage(err));
          setTree(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currentRoot, onlyMarkdown, treeVersion]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target || !target.closest('.context-menu')) setContextMenu(null);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    const closeSimple = () => setContextMenu(null);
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
  }, [contextMenu]);

  // Clear the "排序方式" submenu whenever its parent context menu goes away.
  useEffect(() => {
    if (!contextMenu) {
      setSortSubmenuOpen(false);
      setSubmenuPos(null);
    }
  }, [contextMenu]);

  useEffect(() => {
    if (!sortMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target) return;
      if (target.closest('.tree-sort-menu') || target.closest('.tree-sort-button')) return;
      setSortMenu(null);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSortMenu(null);
    };
    const closeSimple = () => setSortMenu(null);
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
  }, [sortMenu]);

  // Clamp portalled menus against the real measured size (narrow windows / bottom edges).
  useLayoutEffect(() => {
    if (!contextMenu || !contextMenuRef.current) return;
    const rect = contextMenuRef.current.getBoundingClientRect();
    const x = Math.max(MENU_MARGIN, Math.min(contextMenu.x, window.innerWidth - rect.width - MENU_MARGIN));
    const y = Math.max(MENU_MARGIN, Math.min(contextMenu.y, window.innerHeight - rect.height - MENU_MARGIN));
    if (x !== contextMenu.x || y !== contextMenu.y) {
      setContextMenu((previous) => (previous ? { ...previous, x, y } : previous));
    }
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!sortMenu || !sortMenuRef.current) return;
    const rect = sortMenuRef.current.getBoundingClientRect();
    const x = Math.max(MENU_MARGIN, Math.min(sortMenu.x, window.innerWidth - rect.width - MENU_MARGIN));
    const y = Math.max(MENU_MARGIN, Math.min(sortMenu.y, window.innerHeight - rect.height - MENU_MARGIN));
    if (x !== sortMenu.x || y !== sortMenu.y) setSortMenu({ x, y });
  }, [sortMenu]);

  useLayoutEffect(() => {
    if (!contextMenu || !sortSubmenuOpen || !submenuPos || !submenuRef.current) return;
    const rect = submenuRef.current.getBoundingClientRect();
    const x = Math.max(MENU_MARGIN, Math.min(submenuPos.x, window.innerWidth - rect.width - MENU_MARGIN));
    const y = Math.max(MENU_MARGIN, Math.min(submenuPos.y, window.innerHeight - rect.height - MENU_MARGIN));
    if (x !== submenuPos.x || y !== submenuPos.y) setSubmenuPos({ x, y });
  }, [contextMenu, sortSubmenuOpen, submenuPos]);

  const filteredTree = useMemo(
    () => (tree ? filterTree(tree, filter, true) : null),
    [tree, filter],
  );

  const sortedTree = useMemo(
    () => (filteredTree ? sortFileTree(filteredTree, fileSortBy, fileSortOrder) : null),
    [filteredTree, fileSortBy, fileSortOrder],
  );

  const effectiveExpanded = useMemo(() => {
    if (!filter.trim()) return expanded;
    const keys = new Set(expanded);
    const walk = (node: FileNode) => {
      if (!node.isDirectory) return;
      if (node.children && node.children.length > 0) keys.add(pathKey(node.path));
      node.children?.forEach(walk);
    };
    if (sortedTree) walk(sortedTree);
    return keys;
  }, [sortedTree, filter, expanded]);

  const toggleExpanded = useCallback((path: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      const key = pathKey(path);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  function openContextMenu(event: React.MouseEvent, node: FileNode) {
    event.preventDefault();
    event.stopPropagation();
    const width = 236;
    // Includes the extra "排序方式" row and separator added above "移入回收站".
    const height = node.isDirectory ? 362 : 330;
    const x = Math.max(MENU_MARGIN, Math.min(event.clientX, window.innerWidth - width - MENU_MARGIN));
    const y = Math.max(MENU_MARGIN, Math.min(event.clientY, window.innerHeight - height - MENU_MARGIN));
    setSortMenu(null);
    setSortSubmenuOpen(false);
    setSubmenuPos(null);
    setContextMenu({ x, y, node });
  }

  function toggleSortMenu(event: React.MouseEvent<HTMLButtonElement>) {
    if (sortMenu) {
      setSortMenu(null);
      return;
    }
    setContextMenu(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 204;
    const height = 196;
    const x = Math.max(MENU_MARGIN, Math.min(rect.right - width, window.innerWidth - width - MENU_MARGIN));
    let y = rect.bottom + 6;
    if (y + height > window.innerHeight - MENU_MARGIN) y = rect.top - height - 6;
    y = Math.max(MENU_MARGIN, Math.min(y, window.innerHeight - height - MENU_MARGIN));
    setSortMenu({ x, y });
  }

  function openSortSubmenu() {
    const parent = contextMenuRef.current;
    const anchor = sortSubmenuAnchorRef.current;
    if (!parent || !anchor) return;
    const parentRect = parent.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const width = 204;
    const height = 196;
    let x = parentRect.right + 4;
    if (x + width > window.innerWidth - MENU_MARGIN) x = parentRect.left - width - 4;
    x = Math.max(MENU_MARGIN, Math.min(x, window.innerWidth - width - MENU_MARGIN));
    let y = anchorRect.top - 6;
    if (y + height > window.innerHeight - MENU_MARGIN) y = window.innerHeight - MENU_MARGIN - height;
    y = Math.max(MENU_MARGIN, Math.min(y, window.innerHeight - height - MENU_MARGIN));
    setSubmenuPos({ x, y });
    setSortSubmenuOpen(true);
  }

  function closeAllMenus() {
    setSortMenu(null);
    setContextMenu(null);
    setSortSubmenuOpen(false);
    setSubmenuPos(null);
  }

  function chooseSortBy(next: FileSortBy) {
    setFileSortBy(next);
    closeAllMenus();
  }

  function chooseSortOrder(next: FileSortOrder) {
    setFileSortOrder(next);
    closeAllMenus();
  }

  function renderSortOptions() {
    return (
      <>
        {FILE_SORT_BY_OPTIONS.map((option) => {
          const active = fileSortBy === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              className={`context-menu-option${active ? ' selected' : ''}`}
              onClick={() => chooseSortBy(option.value)}
            >
              <span className="context-menu-check" aria-hidden="true">
                {active && <Check size={13} />}
              </span>
              <span className="context-menu-option-text">{option.label}</span>
            </button>
          );
        })}
        <div className="context-menu-separator" role="separator" />
        {FILE_SORT_ORDER_OPTIONS.map((option) => {
          const active = fileSortOrder === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              className={`context-menu-option${active ? ' selected' : ''}`}
              onClick={() => chooseSortOrder(option.value)}
            >
              <span className="context-menu-check" aria-hidden="true">
                {active && <Check size={13} />}
              </span>
              <span className="context-menu-option-text">{option.label}</span>
            </button>
          );
        })}
      </>
    );
  }

  function handleNodeClick(node: FileNode) {
    if (node.isDirectory) {
      toggleExpanded(node.path);
    } else if (isTextFile(node.path)) {
      void openFile(node.path);
    } else {
      showToast('暂不支持预览此类型的文件', 'info');
    }
  }

  function startNewFile(dirPath: string) {
    setPrompt({ kind: 'new-file', dirPath, initialValue: '未命名.md' });
  }

  function startNewFolder(dirPath: string) {
    setPrompt({ kind: 'new-folder', dirPath, initialValue: '新建文件夹' });
  }

  function startRename(node: FileNode) {
    setPrompt({ kind: 'rename', node, initialValue: node.name });
  }

  async function submitNewFile(dirPath: string, name: string): Promise<string | null> {
    try {
      const result = await invoke<{ path: string }>('fs.createFile', { dirPath, name });
      setPrompt(null);
      setExpanded((previous) => new Set(previous).add(pathKey(dirPath)));
      bumpTree();
      await openFile(result.path);
      showToast(`已创建 ${basename(result.path)}`, 'success');
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  }

  async function submitNewFolder(dirPath: string, name: string): Promise<string | null> {
    try {
      const result = await invoke<{ path: string; name: string }>('fs.createFolder', {
        dirPath,
        name,
      });
      setPrompt(null);
      setExpanded((previous) => new Set(previous).add(pathKey(dirPath)));
      bumpTree();
      showToast(`已创建文件夹 ${result.name}`, 'success');
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  }

  async function submitRename(node: FileNode, newName: string): Promise<string | null> {
    try {
      const result = await invoke<{ oldPath: string; newPath: string; name: string }>('fs.rename', {
        path: node.path,
        newName,
      });
      setPrompt(null);
      bumpTree();
      await useAppStore.getState().handleRenameResult(result.oldPath, result.newPath, node.isDirectory);
      showToast('已重命名', 'success');
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  }

  async function confirmDelete(node: FileNode): Promise<void> {
    try {
      await invoke('fs.delete', { path: node.path });
      setDeleteTarget(null);
      bumpTree();
      await useAppStore.getState().handleDeleteResult(node.path, node.isDirectory);
      showToast('已移入回收站', 'success');
    } catch (error) {
      throw new Error(errorMessage(error));
    }
  }

  async function copyNodePath(node: FileNode, absolute: boolean) {
    const text = absolute
      ? node.path
      : relativePath(currentRoot ?? node.path, node.path) || basename(node.path);
    const ok = await copyText(text);
    showToast(
      ok ? `已复制${absolute ? '绝对' : '相对'}路径` : '复制失败',
      ok ? 'success' : 'error',
    );
  }

  async function revealNode(node: FileNode) {
    try {
      await invoke('fs.revealInExplorer', { path: node.path });
    } catch (error) {
      showToast(`无法在资源管理器中显示：${errorMessage(error)}`, 'error');
    }
  }

  function renderNode(node: FileNode, depth: number): ReactNode {
    const directory = node.isDirectory;
    const isExpanded = effectiveExpanded.has(pathKey(node.path));
    const active = !directory && activeTab && pathKey(activeTab.path) === pathKey(node.path);
    return (
      <div key={node.path} className="tree-node">
        <button
          type="button"
          className={`tree-row${active ? ' active' : ''}${directory ? ' directory' : ' file'}`}
          style={{ paddingLeft: `${8 + depth * 15}px` }}
          onClick={() => handleNodeClick(node)}
          onContextMenu={(event) => openContextMenu(event, node)}
          title={node.path}
          role="treeitem"
          aria-expanded={directory ? isExpanded : undefined}
        >
          <span className="tree-chevron">
            {directory ? (
              isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />
            ) : null}
          </span>
          <span className="tree-icon">
            {directory ? (
              isExpanded ? <FolderOpen size={16} /> : <Folder size={16} />
            ) : (
              <FileText size={15} />
            )}
          </span>
          <span className="tree-name">{node.name}</span>
        </button>
        {directory && isExpanded && (
          <div role="group">
            {node.children && node.children.length > 0 ? (
              node.children.map((child) => renderNode(child, depth + 1))
            ) : (
              <div className="tree-empty-dir" style={{ paddingLeft: `${30 + depth * 15}px` }}>
                （空）
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // Commands from the top-bar file-action menu open the same dialogs as the tree
  // context menu; a command emitted while this panel is closed is queued by the bus.
  const fileCommandHandlerRef = useRef<(command: FileCommand) => void>(() => undefined);
  useEffect(
    () => subscribeFileCommands((command) => fileCommandHandlerRef.current(command)),
    [],
  );
  fileCommandHandlerRef.current = (command) => {
    switch (command.command) {
      case 'new-file':
        if (command.dirPath) startNewFile(command.dirPath);
        break;
      case 'new-folder':
        if (command.dirPath) startNewFolder(command.dirPath);
        break;
      case 'rename':
      case 'delete':
      case 'copy-abs':
      case 'copy-rel':
      case 'reveal': {
        let node = findTreeNode(tree, command.path ?? '');
        if (
          !node &&
          command.path &&
          (command.command === 'rename' || command.command === 'delete')
        ) {
          // The top-bar action can arrive before FilesPanel's first tree load
          // finishes (or right after switching from search). Construct the minimal
          // node from the command path so the dialog still opens.
          node = { name: basename(command.path), path: command.path, isDirectory: false };
        }
        if (!node) {
          showToast('未在文件树中找到该文件，请先刷新文件树。', 'info');
          return;
        }
        if (command.command === 'rename') startRename(node);
        else if (command.command === 'delete') setDeleteTarget(node);
        else if (command.command === 'copy-abs') void copyNodePath(node, true);
        else if (command.command === 'copy-rel') void copyNodePath(node, false);
        else void revealNode(node);
        break;
      }
    }
  };

  const menuNode = contextMenu?.node;
  const sortByLabel =
    FILE_SORT_BY_OPTIONS.find((option) => option.value === fileSortBy)?.label ?? '名称';
  const sortOrderLabel =
    FILE_SORT_ORDER_OPTIONS.find((option) => option.value === fileSortOrder)?.label ?? '递增';

  return (
    <>
      {!currentRoot ? (
        <div className="sidebar-empty">
          <div className="sidebar-empty-icon">
            <FolderPlus size={28} />
          </div>
          <strong>还没有收藏的根目录</strong>
          <p>选择一个文件夹，或把 Markdown 文件拖入窗口。</p>
          <button type="button" className="btn btn-primary btn-small" onClick={() => void pickAndAddRoot()}>
            选择文件夹
          </button>
        </div>
      ) : (
        <>
          <div className="tree-controls">
            <div className="filter-box">
              <Search size={14} />
              <input
                type="text"
                value={filter}
                placeholder="过滤文件名…"
                spellCheck={false}
                onChange={(event) => setFilter(event.target.value)}
                aria-label="过滤文件名"
              />
              {filter && (
                <button type="button" title="清除过滤" onClick={() => setFilter('')}>
                  <X size={13} />
                </button>
              )}
            </div>
            <div className="tree-controls-meta">
              <label className="checkbox-row" title="仅显示 .md / .markdown / .mdx / .txt 文件">
                <input
                  type="checkbox"
                  checked={onlyMarkdown}
                  onChange={(event) => setOnlyMarkdown(event.target.checked)}
                />
                <span>仅 Markdown/文本</span>
              </label>
              <button
                type="button"
                className={`tree-sort-button${sortMenu ? ' open' : ''}`}
                title={`排序：${sortByLabel} · ${sortOrderLabel}`}
                aria-label={`排序方式：${sortByLabel}，${sortOrderLabel}`}
                aria-haspopup="menu"
                aria-expanded={Boolean(sortMenu)}
                onClick={toggleSortMenu}
              >
                <ArrowUpDown size={12} />
                <span className="tree-sort-label">{sortByLabel}</span>
                {fileSortOrder === 'asc' ? <ArrowUp size={10} /> : <ArrowDown size={10} />}
              </button>
            </div>
          </div>
          <div className="tree-scroll" role="tree" aria-label="文件树">
            {error ? (
              <div className="sidebar-message">
                <strong>无法读取目录</strong>
                <span>{error}</span>
                <button type="button" className="btn btn-small btn-ghost" onClick={bumpTree}>
                  重试
                </button>
              </div>
            ) : loading && !tree ? (
              <div className="sidebar-message">
                <LoaderCircle size={18} className="spin" />
                <span>正在载入文件树…</span>
              </div>
            ) : sortedTree && sortedTree.children && sortedTree.children.length > 0 ? (
              sortedTree.children.map((child) => renderNode(child, 0))
            ) : (
              <div className="sidebar-message">
                <span>{filter.trim() ? '没有匹配的文件' : onlyMarkdown ? '此目录下没有 Markdown/文本文件' : '此目录为空'}</span>
              </div>
            )}
          </div>
        </>
      )}

      {contextMenu && menuNode && createPortal(
        <div
          ref={contextMenuRef}
          className="context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          role="menu"
          onMouseOver={(event) => {
            if (!sortSubmenuOpen) return;
            const button = (event.target as Element | null)?.closest('button');
            if (button && !button.classList.contains('context-menu-parent')) {
              setSortSubmenuOpen(false);
            }
          }}
        >
          {menuNode.isDirectory ? (
            <>
              <button type="button" role="menuitem" onClick={() => { setContextMenu(null); startNewFile(menuNode.path); }}>
                <FilePlus size={15} /> 新建 Markdown 文件
              </button>
              <button type="button" role="menuitem" onClick={() => { setContextMenu(null); startNewFolder(menuNode.path); }}>
                <FolderPlus size={15} /> 新建文件夹
              </button>
              <div className="context-menu-separator" />
            </>
          ) : (
            <>
              <button type="button" role="menuitem" onClick={() => { setContextMenu(null); handleNodeClick(menuNode); }}>
                <FileText size={15} /> 打开
              </button>
              <div className="context-menu-separator" />
            </>
          )}
          <button type="button" role="menuitem" onClick={() => { setContextMenu(null); startRename(menuNode); }}>
            <Pencil size={15} /> 重命名
          </button>
          <button type="button" role="menuitem" onClick={() => { setContextMenu(null); void copyNodePath(menuNode, true); }}>
            <Copy size={15} /> 复制绝对路径
          </button>
          <button type="button" role="menuitem" onClick={() => { setContextMenu(null); void copyNodePath(menuNode, false); }}>
            <Copy size={15} /> 复制相对路径
          </button>
          <button type="button" role="menuitem" onClick={() => { setContextMenu(null); void revealNode(menuNode); }}>
            <ExternalLink size={15} /> 在资源管理器中显示
          </button>
          <div className="context-menu-separator" />
          <button
            ref={sortSubmenuAnchorRef}
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={sortSubmenuOpen}
            className={`context-menu-option context-menu-parent${sortSubmenuOpen ? ' open' : ''}`}
            onMouseEnter={() => {
              if (!sortSubmenuOpen) openSortSubmenu();
            }}
            onClick={() => openSortSubmenu()}
          >
            <ArrowUpDown size={15} />
            <span className="context-menu-option-text">排序方式</span>
            <ChevronRight size={13} className="context-menu-arrow" />
          </button>
          <div className="context-menu-separator" />
          <button
            type="button"
            role="menuitem"
            className="danger"
            onClick={() => { setContextMenu(null); setDeleteTarget(menuNode); }}
          >
            <Trash size={15} /> 移入回收站
          </button>
        </div>,
        document.body,
      )}

      {sortMenu && createPortal(
        <div
          ref={sortMenuRef}
          className="context-menu tree-sort-menu"
          style={{ left: sortMenu.x, top: sortMenu.y }}
          role="menu"
          aria-label="排序方式"
        >
          {renderSortOptions()}
        </div>,
        document.body,
      )}

      {contextMenu && sortSubmenuOpen && submenuPos && createPortal(
        <div
          ref={submenuRef}
          className="context-menu context-menu-submenu"
          style={{ left: submenuPos.x, top: submenuPos.y }}
          role="menu"
          aria-label="排序方式"
          onContextMenu={(event) => event.preventDefault()}
        >
          {renderSortOptions()}
        </div>,
        document.body,
      )}

      {prompt?.kind === 'new-file' && (
        <PromptDialog
          title="新建 Markdown 文件"
          description={`位置：${relativePath(currentRoot ?? prompt.dirPath, prompt.dirPath) || '/'}`}
          label="文件名"
          initialValue={prompt.initialValue}
          placeholder="例如：notes.md"
          confirmLabel="创建并打开"
          selectBaseName
          onSubmit={(value) => submitNewFile(prompt.dirPath, value)}
          onCancel={() => setPrompt(null)}
        />
      )}
      {prompt?.kind === 'new-folder' && (
        <PromptDialog
          title="新建文件夹"
          description={`位置：${relativePath(currentRoot ?? prompt.dirPath, prompt.dirPath) || '/'}`}
          label="文件夹名称"
          initialValue={prompt.initialValue}
          confirmLabel="创建"
          onSubmit={(value) => submitNewFolder(prompt.dirPath, value)}
          onCancel={() => setPrompt(null)}
        />
      )}
      {prompt?.kind === 'rename' && (
        <PromptDialog
          title={prompt.node.isDirectory ? '重命名文件夹' : '重命名文件'}
          description={prompt.node.path}
          label="新名称"
          initialValue={prompt.initialValue}
          confirmLabel="重命名"
          selectBaseName={!prompt.node.isDirectory}
          onSubmit={(value) => submitRename(prompt.node, value)}
          onCancel={() => setPrompt(null)}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="移入回收站？"
          message={`将“${deleteTarget.name}”${deleteTarget.isDirectory ? '及其中的全部内容' : ''}移入 Windows 回收站。需要时可在回收站中还原。`}
          confirmLabel="移入回收站"
          danger
          onConfirm={() => confirmDelete(deleteTarget)}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </>
  );
}

function highlightSnippet(text: string, query: string, caseSensitive: boolean): ReactNode {
  if (!query) return text;
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const index = haystack.indexOf(needle);
  if (index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}

type SearchScope = 'current' | 'all';

function SearchPanel() {
  const roots = useAppStore((state) => state.roots);
  const root = useAppStore((state) => state.currentRoot);
  const searchFocusNonce = useAppStore((state) => state.searchFocusNonce);
  const openFile = useAppStore((state) => state.openFile);
  const showToast = useAppStore((state) => state.showToast);
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [scope, setScope] = useState<SearchScope>('current');
  const [results, setResults] = useState<SearchResult | null>(null);
  const [searchedQuery, setSearchedQuery] = useState('');
  const [searchedCaseSensitive, setSearchedCaseSensitive] = useState(false);
  const [searchedScope, setSearchedScope] = useState<SearchScope>('current');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeHitKey, setActiveHitKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestSequence = useRef(0);
  const searchedScopeRef = useRef<SearchScope>('current');
  const effectiveScope: SearchScope = roots.length > 1 ? scope : 'current';
  const rootsSignature = useMemo(() => roots.map(pathKey).join('|'), [roots]);

  const clearSearchResults = useCallback(() => {
    requestSequence.current += 1;
    setResults(null);
    setSearchedQuery('');
    setError(null);
    setLoading(false);
    setActiveHitKey(null);
  }, []);

  useEffect(() => {
    searchedScopeRef.current = searchedScope;
  }, [searchedScope]);

  useEffect(() => {
    if (searchFocusNonce <= 0) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [searchFocusNonce]);

  // Clear single-root results when switching roots, but keep multi-root results
  // intact so clicking hits across different folders doesn't wipe the result list.
  useEffect(() => {
    if (searchedScopeRef.current === 'all') return;
    clearSearchResults();
  }, [root, clearSearchResults]);

  // If the imported roots list itself changes (added/removed), reset stale multi-root results.
  useEffect(() => {
    if (searchedScopeRef.current !== 'all') return;
    clearSearchResults();
  }, [rootsSignature, clearSearchResults]);

  useEffect(() => {
    return () => {
      requestSequence.current += 1;
    };
  }, []);

  function handleScopeChange(nextScope: SearchScope) {
    if (nextScope === effectiveScope) return;
    setScope(nextScope);
    clearSearchResults();
  }

  async function runSearch() {
    const targetRoots =
      effectiveScope === 'all' ? roots : root ? [root] : roots.length > 0 ? [roots[0]] : [];
    if (targetRoots.length === 0) {
      showToast('请先添加根目录', 'info');
      return;
    }
    const q = query.trim();
    if (!q) {
      showToast('请输入搜索关键词', 'info');
      inputRef.current?.focus();
      return;
    }
    const sequence = ++requestSequence.current;
    setActiveHitKey(null);
    setLoading(true);
    setError(null);
    try {
      const payload =
        effectiveScope === 'all'
          ? { rootPaths: targetRoots, query: q, caseSensitive }
          : { rootPath: targetRoots[0], query: q, caseSensitive };
      const response = await invoke<SearchResult>('fs.searchContent', payload, 120000);
      if (sequence !== requestSequence.current) return;
      setResults(response);
      setSearchedQuery(q);
      setSearchedCaseSensitive(caseSensitive);
      setSearchedScope(effectiveScope);
    } catch (err) {
      if (sequence === requestSequence.current) setError(errorMessage(err));
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }

  async function openHit(hit: SearchHit, index: number) {
    setActiveHitKey(`${hit.path}:${hit.line}:${hit.column}:${index}`);
    await openFile(hit.path, {
      rootPath: hit.rootPath ?? root ?? undefined,
      line: hit.line,
      column: hit.column,
      query: searchedQuery || query.trim(),
      caseSensitive: searchedCaseSensitive,
    });
  }

  if (roots.length === 0) {
    return (
      <div className="sidebar-empty">
        <div className="sidebar-empty-icon">
          <Search size={26} />
        </div>
        <strong>全文搜索</strong>
        <p>请先添加一个根目录，再在工作区中搜索文档内容。</p>
      </div>
    );
  }

  const showRootBadge = searchedScope === 'all' && roots.length > 1;

  return (
    <div className="search-panel">
      <form
        className="search-form"
        onSubmit={(event) => {
          event.preventDefault();
          void runSearch();
        }}
      >
        <div className="search-input-wrap">
          <Search size={15} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={
              effectiveScope === 'all'
                ? `在全部 ${roots.length} 个根目录中搜索…`
                : '在当前根目录中搜索…'
            }
            spellCheck={false}
            autoComplete="off"
            aria-label="全文搜索关键词"
          />
          {query && (
            <button type="button" title="清空" onClick={() => setQuery('')}>
              <X size={13} />
            </button>
          )}
        </div>
        {roots.length > 1 && (
          <div className="segmented search-scope-switch" role="group" aria-label="搜索范围">
            <button
              type="button"
              className={effectiveScope === 'current' ? 'active' : ''}
              onClick={() => handleScopeChange('current')}
              title={root ? `仅搜索当前根目录：${root}` : '仅搜索当前根目录'}
            >
              当前目录
            </button>
            <button
              type="button"
              className={effectiveScope === 'all' ? 'active' : ''}
              onClick={() => handleScopeChange('all')}
              title={`搜索全部 ${roots.length} 个已导入根目录`}
            >
              全部目录 ({roots.length})
            </button>
          </div>
        )}
        <div className="search-options-row">
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={caseSensitive}
              onChange={(event) => setCaseSensitive(event.target.checked)}
            />
            <span>区分大小写</span>
          </label>
          <button type="submit" className="btn btn-primary btn-small" disabled={loading}>
            {loading ? <LoaderCircle size={14} className="spin" /> : <Search size={14} />}
            搜索
          </button>
        </div>
      </form>
      <div className="search-results">
        {error ? (
          <div className="sidebar-message error">
            <strong>搜索失败</strong>
            <span>{error}</span>
          </div>
        ) : loading ? (
          <div className="sidebar-message">
            <LoaderCircle size={18} className="spin" />
            <span>
              {effectiveScope === 'all'
                ? `正在搜索全部 ${roots.length} 个根目录…`
                : '正在搜索当前根目录…'}
            </span>
          </div>
        ) : results ? (
          <>
            <div className="search-meta">
              <span>找到 {results.hits.length} 处匹配</span>
              <span>扫描 {results.filesScanned} 个文件</span>
              {results.truncated && <span className="search-truncated">已截断，最多显示 200 条</span>}
            </div>
            {results.hits.length === 0 ? (
              <div className="sidebar-message">
                <span>没有找到匹配内容</span>
              </div>
            ) : (
              <ul className="search-hit-list">
                {results.hits.map((hit, index) => {
                  const hitKey = `${hit.path}:${hit.line}:${hit.column}:${index}`;
                  return (
                    <li key={hitKey}>
                      <button
                        type="button"
                        className={`search-hit${activeHitKey === hitKey ? ' active' : ''}`}
                        aria-current={activeHitKey === hitKey ? 'true' : undefined}
                        title={`${hit.path}:${hit.line}:${hit.column}`}
                        onClick={() => void openHit(hit, index)}
                      >
                        <div className="search-hit-header">
                          <FileText size={14} />
                          {showRootBadge && hit.rootPath && (
                            <span className="search-hit-root" title={hit.rootPath}>
                              {basename(hit.rootPath)}
                            </span>
                          )}
                          <span className="search-hit-path">{hit.relativePath}</span>
                          <span className="search-hit-line">:{hit.line}</span>
                        </div>
                        <div className="search-hit-snippet">
                          {highlightSnippet(hit.lineText, searchedQuery, searchedCaseSensitive)}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        ) : (
          <div className="search-hint">
            <strong>搜索 Markdown 与文本内容</strong>
            <p>按 Enter 或点击「搜索」。支持中文、忽略大小写，自动跳过超过 5MB 的文件。</p>
            <p>点击结果可跳转到对应位置，并保留文件编码与原始文本。</p>
            <p>阅读文档时按 Ctrl+F 可在当前文档内高亮查找并上下跳转。</p>
          </div>
        )}
      </div>
    </div>
  );
}

function SidebarTools({
  onRequestRemoveRoot,
  onRequestRemoveAllRoots,
}: {
  onRequestRemoveRoot?: (root: string) => void;
  onRequestRemoveAllRoots?: () => void;
}) {
  const roots = useAppStore((state) => state.roots);
  const currentRoot = useAppStore((state) => state.currentRoot);
  const activeTab = useAppStore(selectActiveTab);
  const switchRoot = useAppStore((state) => state.switchRoot);
  const pickAndAddRoot = useAppStore((state) => state.pickAndAddRoot);
  const removeRoot = useAppStore((state) => state.removeRoot);
  const removeAllRoots = useAppStore((state) => state.removeAllRoots);
  const setSidebarTab = useAppStore((state) => state.setSidebarTab);
  const showToast = useAppStore((state) => state.showToast);
  const [rootMenu, setRootMenu] = useState<{ x: number; y: number } | null>(null);
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number } | null>(null);
  const rootMenuRef = useRef<HTMLDivElement>(null);
  const fileMenuRef = useRef<HTMLDivElement>(null);

  const defaultDir = useMemo(() => {
    if (!currentRoot) return null;
    if (activeTab && isSubPath(currentRoot, activeTab.path)) return dirname(activeTab.path);
    return currentRoot;
  }, [currentRoot, activeTab]);

  // Measure the portalled popovers and clamp them inside the viewport.
  useLayoutEffect(() => {
    if (!rootMenu || !rootMenuRef.current) return;
    const rect = rootMenuRef.current.getBoundingClientRect();
    const margin = 8;
    const x = Math.max(margin, Math.min(rootMenu.x, window.innerWidth - rect.width - margin));
    const y = Math.max(margin, Math.min(rootMenu.y, window.innerHeight - rect.height - margin));
    if (x !== rootMenu.x || y !== rootMenu.y) {
      setRootMenu((previous) => (previous ? { x, y } : previous));
    }
  }, [rootMenu]);

  useLayoutEffect(() => {
    if (!fileMenu || !fileMenuRef.current) return;
    const rect = fileMenuRef.current.getBoundingClientRect();
    const margin = 8;
    const x = Math.max(margin, Math.min(fileMenu.x, window.innerWidth - rect.width - margin));
    const y = Math.max(margin, Math.min(fileMenu.y, window.innerHeight - rect.height - margin));
    if (x !== fileMenu.x || y !== fileMenu.y) {
      setFileMenu((previous) => (previous ? { x, y } : previous));
    }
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
    const closeOnScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.root-switcher-menu')) return;
      setRootMenu(null);
    };
    const closeSimple = () => setRootMenu(null);
    window.addEventListener('mousedown', close, true);
    window.addEventListener('keydown', closeOnKey, true);
    window.addEventListener('resize', closeSimple);
    window.addEventListener('blur', closeSimple);
    window.addEventListener('scroll', closeOnScroll, true);
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('keydown', closeOnKey, true);
      window.removeEventListener('resize', closeSimple);
      window.removeEventListener('blur', closeSimple);
      window.removeEventListener('scroll', closeOnScroll, true);
    };
  }, [rootMenu]);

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
    const closeOnScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.topbar-file-menu')) return;
      setFileMenu(null);
    };
    const closeSimple = () => setFileMenu(null);
    window.addEventListener('mousedown', close, true);
    window.addEventListener('keydown', closeOnKey, true);
    window.addEventListener('resize', closeSimple);
    window.addEventListener('blur', closeSimple);
    window.addEventListener('scroll', closeOnScroll, true);
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('keydown', closeOnKey, true);
      window.removeEventListener('resize', closeSimple);
      window.removeEventListener('blur', closeSimple);
      window.removeEventListener('scroll', closeOnScroll, true);
    };
  }, [fileMenu]);

  function openRootMenu(event: React.MouseEvent<HTMLButtonElement>) {
    if (rootMenu) {
      setRootMenu(null);
      return;
    }
    setFileMenu(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 348;
    const margin = 8;
    const estimatedHeight = Math.min(
      window.innerHeight - margin * 2,
      110 + Math.max(roots.length, 1) * 56,
    );
    const x = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    let y = rect.bottom + 6;
    if (y + estimatedHeight > window.innerHeight - margin) {
      y = Math.max(margin, rect.top - estimatedHeight - 6);
    }
    setRootMenu({ x, y });
  }

  function openFileMenu(event: React.MouseEvent<HTMLButtonElement>) {
    if (fileMenu) {
      setFileMenu(null);
      return;
    }
    setRootMenu(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 236;
    const margin = 8;
    const estimatedHeight = Math.min(window.innerHeight - margin * 2, 346);
    const x = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    let y = rect.bottom + 6;
    if (y + estimatedHeight > window.innerHeight - margin) {
      y = Math.max(margin, rect.top - estimatedHeight - 6);
    }
    setFileMenu({ x, y });
  }

  function openFilesSidebarForCommand() {
    setSidebarTab('files');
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
      showToast(`无法在资源管理器中显示：${errorMessage(error)}`, 'error');
    }
  }

  return (
    <>
      <div className="wb-sidebar-tools">
        <button
          type="button"
          className={`root-switcher wb-root-switcher${rootMenu ? ' open' : ''}`}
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
          type="button"
          className={`icon-button topbar-file-menu-button wb-sidebar-more${
            fileMenu ? ' active' : ''
          }`}
          onClick={openFileMenu}
          title="文件操作：新建 / 重命名 / 复制路径 / 移除文件夹 / 移入回收站"
          aria-label="文件操作"
          aria-haspopup="menu"
          aria-expanded={Boolean(fileMenu)}
        >
          <Ellipsis size={18} />
        </button>
      </div>

      {rootMenu && createPortal(
        <div
          ref={rootMenuRef}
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
              const current = Boolean(currentRoot && pathKey(root) === pathKey(currentRoot));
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
                    title={`移除“${name}”（不删除本地文件）`}
                    aria-label={`移除“${name}”（不删除本地文件）`}
                    onClick={() => {
                      setRootMenu(null);
                      if (onRequestRemoveRoot) onRequestRemoveRoot(root);
                      else void removeRoot(root);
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
          <div className="root-menu-actions">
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
            {roots.length > 1 && (
              <button
                type="button"
                role="menuitem"
                className="root-menu-clear"
                title="移除全部已导入文件夹（不删除本地文件）"
                onClick={() => {
                  setRootMenu(null);
                  if (onRequestRemoveAllRoots) onRequestRemoveAllRoots();
                  else void removeAllRoots();
                }}
              >
                <FolderMinus size={15} />
                <span>移除全部…</span>
              </button>
            )}
          </div>
        </div>,
        document.body,
      )}

      {fileMenu && createPortal(
        <div
          ref={fileMenuRef}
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
            disabled={!currentRoot}
            title="仅从已导入列表移除，不删除本地磁盘文件"
            onClick={() => {
              if (!currentRoot) return;
              setFileMenu(null);
              if (onRequestRemoveRoot) onRequestRemoveRoot(currentRoot);
              else void removeRoot(currentRoot);
            }}
          >
            <FolderMinus size={15} /> 移除当前文件夹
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
    </>
  );
}

export interface SidebarProps {
  header?: ReactNode;
  floating?: boolean;
  onRequestRemoveRoot?: (root: string) => void;
  onRequestRemoveAllRoots?: () => void;
}

export function Sidebar({
  header,
  floating,
  onRequestRemoveRoot,
  onRequestRemoveAllRoots,
}: SidebarProps) {
  const sidebarTab = useAppStore((state) => state.sidebarTab);
  const setSidebarTab = useAppStore((state) => state.setSidebarTab);
  const currentRoot = useAppStore((state) => state.currentRoot);
  const activeTab = useAppStore(selectActiveTab);
  const bumpTree = useAppStore((state) => state.bumpTree);
  const removeRoot = useAppStore((state) => state.removeRoot);

  const defaultDir = useMemo(() => {
    if (!currentRoot) return null;
    if (activeTab && isSubPath(currentRoot, activeTab.path)) return dirname(activeTab.path);
    return currentRoot;
  }, [currentRoot, activeTab]);

  function requestNewFile() {
    if (!defaultDir) return;
    setSidebarTab('files');
    emitFileCommand({ command: 'new-file', dirPath: defaultDir });
  }

  function requestNewFolder() {
    if (!defaultDir) return;
    setSidebarTab('files');
    emitFileCommand({ command: 'new-folder', dirPath: defaultDir });
  }

  return (
    <aside className={`sidebar wb-sidebar${floating ? ' wb-panel-floating-content' : ''}`}>
      {header}
      <SidebarTools
        onRequestRemoveRoot={onRequestRemoveRoot}
        onRequestRemoveAllRoots={onRequestRemoveAllRoots}
      />
      <div className="wb-sidebar-tabs-row">
        <div className="sidebar-tabs" role="tablist" aria-label="侧栏视图">
          <SidebarTabButton
            active={sidebarTab === 'files'}
            label="文件树"
            tab="files"
            icon={<FolderOpen size={15} />}
            onSelect={setSidebarTab}
          />
          <SidebarTabButton
            active={sidebarTab === 'search'}
            label="全文搜索"
            tab="search"
            icon={<Search size={15} />}
            onSelect={setSidebarTab}
          />
        </div>
        <div className="sidebar-actions wb-sidebar-quick-actions">
          <button
            type="button"
            className="icon-button"
            title="新建 Markdown 文件"
            aria-label="新建 Markdown 文件"
            disabled={!defaultDir}
            onClick={requestNewFile}
          >
            <FilePlus size={16} />
          </button>
          <button
            type="button"
            className="icon-button"
            title="新建文件夹"
            aria-label="新建文件夹"
            disabled={!defaultDir}
            onClick={requestNewFolder}
          >
            <FolderPlus size={16} />
          </button>
          <button
            type="button"
            className="icon-button"
            title="刷新文件树"
            aria-label="刷新文件树"
            disabled={!currentRoot}
            onClick={bumpTree}
          >
            <RefreshCw size={15} />
          </button>
          <button
            type="button"
            className="icon-button danger-hover"
            title="移除当前已导入文件夹（不删除本地文件）"
            aria-label="移除当前文件夹"
            disabled={!currentRoot}
            onClick={() => {
              if (!currentRoot) return;
              if (onRequestRemoveRoot) onRequestRemoveRoot(currentRoot);
              else void removeRoot(currentRoot);
            }}
          >
            <FolderMinus size={15} />
          </button>
        </div>
      </div>
      <div className="sidebar-body">{sidebarTab === 'files' ? <FilesPanel /> : <SearchPanel />}</div>
    </aside>
  );
}

function SidebarTabButton({
  active,
  label,
  tab,
  icon,
  onSelect,
}: {
  active: boolean;
  label: string;
  tab: SidebarTab;
  icon: ReactNode;
  onSelect: (tab: SidebarTab) => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      className={active ? 'active' : ''}
      onClick={() => onSelect(tab)}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
