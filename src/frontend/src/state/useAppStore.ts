import { create } from 'zustand';
import { HostError, invoke, isConflictError, onHostEvent } from '../bridge/host';
import type {
  AppInitResult,
  AppearanceSettings,
  DiffOverride,
  Encoding,
  FileNode,
  FileSortBy,
  FileSortOrder,
  FsChangedPayload,
  Heading,
  InitialPath,
  PendingExternal,
  PersistedStateV1,
  ReadFileResult,
  RevealRequest,
  SettingsCategory,
  SidebarTab,
  SplitLayout,
  Tab,
  Theme,
  ToastMessage,
  UpdateNotice,
  ViewMode,
  WallpaperItem,
  WriteFileResult,
} from '../types';
import {
  DEFAULT_APPEARANCE,
  applyAppearanceDom,
  mapDefaultViewMode,
  migrateAppearance,
  normalizeAppearance,
  resolveTheme,
} from '../data/appearance';
import { countLineChanges } from '../utils/diff';
import {
  defaultWorkbenchLayout,
  hasPanel,
  insertRelative,
  normalizeWorkbenchLayout,
  presetWorkbenchLayout,
  removeLeaf,
} from '../layout/workbenchLayout';
import type { LayoutPresetId, WorkbenchLayoutState } from '../layout/workbenchLayout';
import {
  basename,
  dirname,
  isSubPath,
  isTextFile,
  normalizePath,
  pathKey,
} from '../utils/path';

const DEFAULT_SIDEBAR_WIDTH = 288;
const MIN_SIDEBAR_WIDTH = 210;
const MAX_SIDEBAR_WIDTH = 520;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 24;
const DEFAULT_FONT_SIZE = 16;
const PERSIST_DEBOUNCE = 450;

let toastSequence = 0;
let persistTimer: number | null = null;
let lastPersistSignature = '';
let tabSequence = 0;
let reconciling = false;
/** Per-tab monotonic request generation for reloadExternalTab (drops stale async reads). */
const reloadSeqByTab = new Map<string, number>();
/** In-flight placeholder hydration promises keyed by tab id (dedupe). */
const tabLoadPromises = new Map<string, Promise<Tab | null>>();
/** Monotonic generation/highest request per tab (drops stale reads). */
const tabLoadLatest = new Map<string, number>();
let tabLoadSequence = 0;
let revealSequence = 0;
let anchorSequence = 0;
/** Host-prewarmed files, only consulted while init/openFile run before the map is cleared. */
let initPreloadedFiles: Map<string, ReadFileResult> | null = null;
let wallpapersLoaded = false;
let wallpapersEnsurePromise: Promise<void> | null = null;
let initStartedAt = 0;
let initCompletedAt: number | null = null;
let initPreloadedHit = false;

export interface FrontendInitMetrics {
  initMs: number | null;
  preloadedHit: boolean;
}

/** Lightweight metrics for the optional app.reportStartupMetrics host telemetry. */
export function getFrontendInitMetrics(): FrontendInitMetrics {
  return {
    initMs:
      initStartedAt > 0 && initCompletedAt !== null
        ? Math.max(0, initCompletedAt - initStartedAt)
        : null,
    preloadedHit: initPreloadedHit,
  };
}

/**
 * Tab identity is deliberately independent from its path. Renaming a file must
 * not change which tab (and undo/selection state) points at it; opening a new
 * file with the old path then naturally creates a separate tab.
 */
function newTabId(): string {
  tabSequence += 1;
  return `tab-${Date.now().toString(36)}-${tabSequence.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface OpenFileOptions {
  rootPath?: string;
  anchor?: string;
  line?: number;
  column?: number;
  query?: string;
  caseSensitive?: boolean;
  quiet?: boolean;
}

export interface AppStore {
  initialized: boolean;
  initError: string | null;
  roots: string[];
  currentRoot: string | null;
  tabs: Tab[];
  activeTabByRoot: Record<string, string>;
  theme: Theme;
  glassEnabled: boolean;
  acrylicEnabled: boolean;
  appearance: AppearanceSettings;
  wallpapers: WallpaperItem[];
  settingsOpen: boolean;
  settingsCategory: SettingsCategory;
  systemTheme: Theme;
  viewMode: ViewMode;
  splitLayout: SplitLayout;
  readerEditEnabled: boolean;
  sidebarWidth: number;
  sidebarOpen: boolean;
  outlineOpen: boolean;
  workbenchLayout: WorkbenchLayoutState;
  fontSize: number;
  onlyMarkdown: boolean;
  fileSortBy: FileSortBy;
  fileSortOrder: FileSortOrder;
  scrollByFile: Record<string, number>;
  headings: Heading[];
  pendingAnchor: { tabId: string; anchor: string; nonce: number } | null;
  revealRequest: RevealRequest | null;
  diffOpen: boolean;
  diffOverride: DiffOverride | null;
  quickOpenOpen: boolean;
  sidebarTab: SidebarTab;
  searchFocusNonce: number;
  docFindOpen: boolean;
  docFindFocusNonce: number;
  cmSearchNonce: number;
  treeVersion: number;
  exporting: boolean;
  toasts: ToastMessage[];

  init: () => Promise<void>;
  openFile: (path: string, options?: OpenFileOptions) => Promise<Tab | null>;
  ensureTabLoaded: (id: string) => Promise<Tab | null>;
  closeTab: (id: string) => void;
  closeTabs: (ids: string[]) => void;
  setActiveTab: (id: string) => void;
  switchRoot: (root: string) => Promise<void>;
  addRoot: (path: string, activate?: boolean) => Promise<boolean>;
  pickAndAddRoot: () => Promise<void>;
  removeRoot: (root: string) => Promise<void>;
  removeAllRoots: () => Promise<void>;
  setTabContent: (id: string, content: string) => void;
  saveTab: (id?: string) => Promise<boolean>;
  refreshTabFromDisk: (id: string) => Promise<void>;
  acceptDiskVersion: (id: string) => void;
  keepLocalEdits: (id: string) => void;
  dismissNotice: (id: string) => void;
  openDiff: () => boolean;
  openConflictDiff: (id: string) => boolean;
  closeDiff: () => void;
  setViewMode: (mode: ViewMode) => void;
  setSplitLayout: (layout: SplitLayout) => void;
  setReaderEditEnabled: (enabled: boolean) => void;
  toggleReaderEdit: () => void;
  setTheme: (theme: Theme) => void;
  setGlassEnabled: (enabled: boolean) => Promise<void>;
  setFontSize: (size: number) => void;
  openSettings: () => void;
  closeSettings: () => void;
  setSettingsCategory: (category: SettingsCategory) => void;
  updateAppearance: (patch: Partial<AppearanceSettings>) => Promise<void>;
  resetAppearance: () => Promise<void>;
  setSystemTheme: (theme: Theme) => void;
  refreshWallpapers: () => Promise<void>;
  importWallpaper: (kind: 'image' | 'video') => Promise<void>;
  deleteWallpaper: (id: string) => Promise<void>;
  setOnlyMarkdown: (onlyMarkdown: boolean) => void;
  setFileSortBy: (sortBy: FileSortBy) => void;
  setFileSortOrder: (sortOrder: FileSortOrder) => void;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  setSidebarWidth: (width: number) => void;
  toggleOutline: () => void;
  setOutlineOpen: (open: boolean) => void;
  setWorkbenchLayout: (layout: WorkbenchLayoutState) => void;
  applyLayoutPreset: (preset: LayoutPresetId) => void;
  resetWorkbenchLayout: () => void;
  setHeadings: (headings: Heading[]) => void;
  setPendingAnchorFromLink: (tabId: string, anchor: string) => void;
  clearPendingAnchor: (nonce: number) => void;
  clearRevealRequest: (nonce: number) => void;
  setScrollRatio: (path: string, ratio: number) => void;
  setQuickOpenOpen: (open: boolean) => void;
  setSidebarTab: (tab: SidebarTab) => void;
  requestSearchFocus: () => void;
  requestDocFind: (preferCodeMirror?: boolean) => void;
  closeDocFind: () => void;
  bumpTree: () => void;
  setExporting: (exporting: boolean) => void;
  showToast: (message: string, type?: ToastMessage['type']) => void;
  dismissToast: (id: number) => void;
  handleFsChanged: (payload: FsChangedPayload) => Promise<void>;
  reconcileActiveTab: () => Promise<void>;
  handleOpenPaths: (paths: string[]) => Promise<void>;
  handleRenameResult: (oldPath: string, newPath: string, isDirectory: boolean) => Promise<void>;
  handleDeleteResult: (path: string, isDirectory: boolean) => Promise<void>;
}

export function isTabLoaded(tab: Tab | null | undefined): boolean {
  return Boolean(tab && tab.loaded !== false);
}

export function isTabDirty(tab: Tab | null | undefined): boolean {
  return Boolean(tab && isTabLoaded(tab) && tab.content !== tab.savedContent);
}

export function selectActiveTab(state: {
  tabs: Tab[];
  currentRoot: string | null;
  activeTabByRoot: Record<string, string>;
}): Tab | null {
  if (!state.currentRoot) return null;
  const id = state.activeTabByRoot[pathKey(state.currentRoot)];
  return state.tabs.find((tab) => tab.id === id) ?? null;
}

export function tabsForRoot(tabs: Tab[], root: string | null): Tab[] {
  if (!root) return [];
  const key = pathKey(root);
  return tabs.filter((tab) => pathKey(tab.rootPath) === key);
}

export function findRootForPath(roots: string[], path: string): string | null {
  let best: string | null = null;
  for (const root of roots) {
    if (isSubPath(root, path) && (!best || root.length > best.length)) best = root;
  }
  return best;
}

function normalizeRoots(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    const normalized = normalizePath(entry);
    const key = pathKey(normalized);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark' || value === 'sepia';
}

function isViewMode(value: unknown): value is ViewMode {
  return value === 'reader' || value === 'split' || value === 'source' || value === 'mindmap';
}

function isFileSortBy(value: unknown): value is FileSortBy {
  return value === 'name' || value === 'mtime' || value === 'type';
}

function isFileSortOrder(value: unknown): value is FileSortOrder {
  return value === 'asc' || value === 'desc';
}

function makeTab(rootPath: string, data: ReadFileResult, id?: string): Tab {
  const path = normalizePath(data.path);
  return {
    id: id || newTabId(),
    path,
    rootPath: normalizePath(rootPath),
    name: basename(path),
    content: data.content,
    savedContent: data.content,
    encoding: data.encoding,
    eol: data.eol,
    sha256: data.sha256,
    size: data.size,
    mtimeMs: data.mtimeMs,
    prevSnapshot: null,
    externalBatchActive: false,
    lastStepSnapshot: null,
    externalUpdateCount: 0,
    pendingExternal: null,
    notice: null,
    missing: false,
    loaded: true,
    loading: false,
  };
}

/** Metadata-only tab shell restored at startup; disk content is read by ensureTabLoaded. */
function makePlaceholderTab(rootPath: string, path: string, id?: string): Tab {
  const normalizedPath = normalizePath(path);
  return {
    id: id || newTabId(),
    path: normalizedPath,
    rootPath: normalizePath(rootPath),
    name: basename(normalizedPath),
    content: '',
    savedContent: '',
    encoding: 'utf8',
    eol: 'LF',
    sha256: '',
    size: 0,
    mtimeMs: 0,
    prevSnapshot: null,
    externalBatchActive: false,
    lastStepSnapshot: null,
    externalUpdateCount: 0,
    pendingExternal: null,
    notice: null,
    missing: false,
    loaded: false,
    loading: false,
  };
}

function forgetTabLoad(id: string): void {
  tabLoadPromises.delete(id);
  tabLoadLatest.delete(id);
}

function readFileWithInitCache(path: string): Promise<ReadFileResult> {
  const preloaded = initPreloadedFiles?.get(pathKey(path));
  if (preloaded) {
    initPreloadedHit = true;
    return Promise.resolve(preloaded);
  }
  return invoke<ReadFileResult>('fs.readFile', { path });
}

/** True when two texts differ only by trailing newline characters (zero line changes). */
function isTrailingNewlineOnlyChange(a: string, b: string): boolean {
  if (a === b) return false;
  const stripTrailingNewlines = (text: string) => text.replace(/(?:\r?\n)+$/, '');
  return stripTrailingNewlines(a) === stripTrailingNewlines(b);
}

function remapPrefix(path: string, oldPrefix: string, newPrefix: string): string {
  const oldP = normalizePath(oldPrefix);
  const newP = normalizePath(newPrefix);
  if (pathKey(path) === pathKey(oldP)) return newP;
  if (isSubPath(oldP, path)) {
    const suffix = normalizePath(path).slice(oldP.length);
    return normalizePath(`${newP}${suffix}`);
  }
  return path;
}

function remapScrollKey(key: string, oldKey: string, newKey: string, isDirectory: boolean): string {
  if (key === oldKey) return newKey;
  if (isDirectory && key.startsWith(`${oldKey}\\`)) return `${newKey}${key.slice(oldKey.length)}`;
  return key;
}

function pushToast(message: string, type: ToastMessage['type'] = 'info'): void {
  const id = ++toastSequence;
  const state = useAppStore.getState();
  useAppStore.setState({
    toasts: [...state.toasts.slice(-3), { id, message, type }],
  });
  window.setTimeout(
    () => useAppStore.getState().dismissToast(id),
    type === 'error' ? 6500 : 3800,
  );
}

function errorText(error: unknown): string {
  if (error instanceof HostError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

function buildPersisted(state: AppStore): PersistedStateV1 {
  return {
    version: 1,
    roots: state.roots,
    currentRoot: state.currentRoot,
    tabs: state.tabs.map((tab) => ({ id: tab.id, path: tab.path, rootPath: tab.rootPath })),
    activeTabByRoot: state.activeTabByRoot,
    theme: state.theme,
    glassEnabled: state.glassEnabled,
    appearance: state.appearance,
    viewMode: state.viewMode,
    sidebarWidth: state.sidebarWidth,
    sidebarOpen: state.sidebarOpen,
    outlineOpen: state.outlineOpen,
    workbenchLayout: state.workbenchLayout,
    fontSize: state.fontSize,
    onlyMarkdown: state.onlyMarkdown,
    fileSortBy: state.fileSortBy,
    fileSortOrder: state.fileSortOrder,
    scrollByFile: state.scrollByFile,
  };
}

function panelVisibleInLayout(layout: WorkbenchLayoutState, panel: 'files' | 'outline'): boolean {
  return hasPanel(layout.tree, panel) || Boolean(layout.floating[panel]);
}

async function reloadExternalTab(tabId: string): Promise<void> {
  const initial = useAppStore.getState().tabs.find((tab) => tab.id === tabId);
  if (!initial) return;
  const seq = (reloadSeqByTab.get(tabId) ?? 0) + 1;
  reloadSeqByTab.set(tabId, seq);
  let data: ReadFileResult;
  try {
    data = await invoke<ReadFileResult>('fs.readFile', { path: initial.path });
  } catch (error) {
    const current = useAppStore.getState().tabs.find((tab) => tab.id === tabId);
    if (!current) return;
    if (reloadSeqByTab.get(tabId) !== seq) return;
    if (pathKey(current.path) !== pathKey(initial.path)) return;
    const message = errorText(error);
    if (/不存在|找不到|not found|does not exist|Could not find/i.test(message)) {
      markTabMissing(tabId, '文件已从磁盘删除或移动。');
    }
    return;
  }
  if (reloadSeqByTab.get(tabId) !== seq) return;

  useAppStore.setState((state) => {
    // Re-check the generation inside the updater so an older read can never
    // overwrite a newer applied version.
    if (reloadSeqByTab.get(tabId) !== seq) return state;
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab || pathKey(tab.path) !== pathKey(initial.path)) return state;
    if (tab.sha256 === data.sha256 && !tab.missing) return state;

    const dirty = tab.content !== tab.savedContent;
    if (!dirty) {
      const wasMissing = Boolean(tab.missing);
      const changed = tab.content !== data.content;
      const base: Tab = {
        ...tab,
        content: data.content,
        savedContent: data.content,
        encoding: data.encoding,
        eol: data.eol,
        sha256: data.sha256,
        size: data.size,
        mtimeMs: data.mtimeMs,
        pendingExternal: null,
        missing: false,
      };

      // A1: file exists with unchanged text (e.g. recovered from a transient
      // missing state, or metadata/encoding-only change).
      if (!changed) {
        let next: Tab = base;
        if (wasMissing) {
          if (tab.externalBatchActive && tab.prevSnapshot !== null) {
            const stats = countLineChanges(tab.prevSnapshot, data.content);
            if (
              (stats.added === 0 && stats.removed === 0) ||
              isTrailingNewlineOnlyChange(tab.prevSnapshot, data.content)
            ) {
              next = {
                ...base,
                notice: null,
                prevSnapshot: null,
                lastStepSnapshot: null,
                externalUpdateCount: 0,
                externalBatchActive: false,
              };
            } else {
              const count = Math.max(
                tab.externalUpdateCount,
                tab.notice?.kind === 'updated' ? (tab.notice.count ?? 0) : 0,
                1,
              );
              next = {
                ...base,
                notice: {
                  kind: 'updated',
                  added: stats.added,
                  removed: stats.removed,
                  count,
                },
              };
            }
          } else {
            next = { ...base, notice: null };
          }
        }
        return {
          tabs: state.tabs.map((item) => (item.id === tabId ? next : item)),
        };
      }

      // A2: clean external text change -> accumulate against the batch baseline.
      const continueBatch = tab.externalBatchActive && tab.prevSnapshot !== null;
      const baseline = continueBatch ? tab.prevSnapshot! : tab.content;
      const nextCount = continueBatch
        ? Math.max(
            tab.externalUpdateCount,
            tab.notice?.kind === 'updated' ? (tab.notice.count ?? 0) : 0,
          ) + 1
        : 1;
      const stats = countLineChanges(baseline, data.content);
      if (
        (stats.added === 0 && stats.removed === 0) ||
        isTrailingNewlineOnlyChange(baseline, data.content)
      ) {
        const next: Tab = {
          ...base,
          notice: null,
          prevSnapshot: null,
          lastStepSnapshot: null,
          externalUpdateCount: 0,
          externalBatchActive: false,
        };
        return {
          tabs: state.tabs.map((item) => (item.id === tabId ? next : item)),
        };
      }
      const next: Tab = {
        ...base,
        prevSnapshot: baseline,
        lastStepSnapshot: nextCount > 1 ? tab.content : null,
        externalUpdateCount: nextCount,
        externalBatchActive: true,
        notice: {
          kind: 'updated',
          added: stats.added,
          removed: stats.removed,
          count: nextCount,
        },
      };
      return {
        tabs: state.tabs.map((item) => (item.id === tabId ? next : item)),
      };
    }

    // Branch B: local unsaved edits -> conflict with the latest disk version.
    if (tab.pendingExternal?.sha256 === data.sha256) return state;
    const pending: PendingExternal = {
      content: data.content,
      sha256: data.sha256,
      size: data.size,
      mtimeMs: data.mtimeMs,
      encoding: data.encoding,
      eol: data.eol,
    };
    const stats = countLineChanges(tab.savedContent, data.content);
    const activeTab = selectActiveTab(state);
    const syncConflictOverride = Boolean(
      state.diffOpen && state.diffOverride && activeTab?.id === tabId,
    );
    return {
      tabs: state.tabs.map((item) =>
        item.id === tabId
          ? {
              ...item,
              pendingExternal: pending,
              externalBatchActive: false,
              externalUpdateCount: 0,
              lastStepSnapshot: null,
              notice: {
                kind: 'conflict',
                added: stats.added,
                removed: stats.removed,
                message: '磁盘文件已被外部修改',
              },
            }
          : item,
      ),
      ...(syncConflictOverride && state.diffOverride
        ? { diffOverride: { ...state.diffOverride, after: data.content } }
        : {}),
    };
  });
}

function markTabMissing(tabId: string, message: string): void {
  useAppStore.setState((state) => ({
    tabs: state.tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            missing: true,
            pendingExternal: null,
            notice: { kind: 'deleted', added: 0, removed: 0, message },
          }
        : tab,
    ),
  }));
}

export const useAppStore = create<AppStore>()((set, get) => ({
  initialized: false,
  initError: null,
  roots: [],
  currentRoot: null,
  tabs: [],
  activeTabByRoot: {},
  theme: 'dark',
  glassEnabled: true,
  acrylicEnabled: false,
  appearance: DEFAULT_APPEARANCE,
  wallpapers: [],
  settingsOpen: false,
  settingsCategory: 'appearance',
  systemTheme: 'dark',
  viewMode: 'reader',
  splitLayout: 'parallel',
  readerEditEnabled: false,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  sidebarOpen: true,
  outlineOpen: true,
  workbenchLayout: defaultWorkbenchLayout(),
  fontSize: DEFAULT_FONT_SIZE,
  onlyMarkdown: true,
  fileSortBy: 'name',
  fileSortOrder: 'asc',
  scrollByFile: {},
  headings: [],
  pendingAnchor: null,
  revealRequest: null,
  diffOpen: false,
  diffOverride: null,
  quickOpenOpen: false,
  sidebarTab: 'files',
  searchFocusNonce: 0,
  docFindOpen: false,
  docFindFocusNonce: 0,
  cmSearchNonce: 0,
  treeVersion: 0,
  exporting: false,
  toasts: [],

  async init() {
    if (get().initialized) return;
    initStartedAt = performance.now();
    initCompletedAt = null;
    initPreloadedHit = false;
    try {
      const initData = await invoke<AppInitResult>('app.getInit');
      const raw: Partial<PersistedStateV1> =
        initData.state && typeof initData.state === 'object'
          ? (initData.state as Partial<PersistedStateV1>)
          : {};
      const persistedRoots = normalizeRoots(raw.roots);
      const roots = [...persistedRoots];
      const systemTheme: Theme = initData.systemTheme === 'light' ? 'light' : 'dark';
      let appearance = migrateAppearance(raw.appearance, {
        theme: raw.theme,
        glassEnabled: raw.glassEnabled,
        contentFontSize: (raw as { contentFontSize?: unknown }).contentFontSize ?? raw.fontSize,
      });
      const theme: Theme = resolveTheme(appearance.themeMode, systemTheme);
      const glassEnabled = appearance.glassEnabled;
      const acrylicEnabled = initData.acrylicEnabled === true;
      const viewMode: ViewMode = isViewMode(raw.viewMode) ? raw.viewMode : mapDefaultViewMode(appearance.defaultViewMode);
      const sidebarWidth = clamp(
        typeof raw.sidebarWidth === 'number' ? raw.sidebarWidth : DEFAULT_SIDEBAR_WIDTH,
        MIN_SIDEBAR_WIDTH,
        MAX_SIDEBAR_WIDTH,
      );
      const fontSize = appearance.contentFontSize;
      const preloadedFiles = new Map<string, ReadFileResult>();
      if (Array.isArray(initData.preloadedFiles)) {
        for (const file of initData.preloadedFiles) {
          if (!file || typeof file.path !== 'string') continue;
          const normalized = normalizePath(file.path);
          if (normalized) preloadedFiles.set(pathKey(normalized), file);
        }
      }
      initPreloadedFiles = preloadedFiles;
      const initialPaths: InitialPath[] = Array.isArray(initData.initialPaths)
        ? initData.initialPaths
        : [];
      const hasCliFiles = initialPaths.some((item) => {
        if (!item || typeof item.path !== 'string' || item.isDirectory) return false;
        return normalizePath(item.path).length > 0;
      });
      let currentRoot: string | null =
        typeof raw.currentRoot === 'string'
          ? (roots.find((root) => pathKey(root) === pathKey(raw.currentRoot as string)) ?? null)
          : null;
      if (!currentRoot) currentRoot = roots[0] ?? null;

      const tabs: Tab[] = [];
      const restoredTabIds = new Set<string>();
      if (Array.isArray(raw.tabs)) {
        for (const entry of raw.tabs) {
          if (!entry || typeof entry.path !== 'string') continue;
          const path = normalizePath(entry.path);
          if (!path || tabs.some((tab) => pathKey(tab.path) === pathKey(path))) continue;
          let rootPath =
            typeof entry.rootPath === 'string'
              ? normalizePath(entry.rootPath)
              : (findRootForPath(persistedRoots, path) ?? dirname(path));
          if (!persistedRoots.some((root) => pathKey(root) === pathKey(rootPath))) {
            const alternative = findRootForPath(persistedRoots, path);
            if (!alternative) continue;
            rootPath = alternative;
          }
          if (!isSubPath(rootPath, path)) continue;
          const restoredId =
            typeof entry.id === 'string' && entry.id && !restoredTabIds.has(entry.id)
              ? entry.id
              : undefined;
          // Restore every valid tab as a metadata-only placeholder first; only the first-screen
          // active tab is read below. Inactive placeholders are hydrated on demand.
          const tab = makePlaceholderTab(rootPath, path, restoredId);
          restoredTabIds.add(tab.id);
          tabs.push(tab);
        }
      }

      const rawActive =
        raw.activeTabByRoot && typeof raw.activeTabByRoot === 'object' ? raw.activeTabByRoot : {};
      const activeTabByRoot: Record<string, string> = {};
      for (const root of roots) {
        const key = pathKey(root);
        const wanted = rawActive[key];
        const rootTabs = tabs.filter((tab) => pathKey(tab.rootPath) === key);
        const wantedTab =
          typeof wanted === 'string'
            ? (rootTabs.find((tab) => tab.id === wanted) ??
              // One-time migration from the old pathKey-derived tab.id scheme.
              rootTabs.find((tab) => `tab-${pathKey(tab.path)}` === wanted))
            : undefined;
        if (wantedTab) {
          activeTabByRoot[key] = wantedTab.id;
        } else if (rootTabs.length > 0) {
          activeTabByRoot[key] = rootTabs[0].id;
        }
      }

      // Load only the first-screen active tab. The host prewarm is consumed by pathKey with zero
      // extra IPC; if it is missing or unreadable, skip it and try the remaining tabs of the root
      // in order until one loads (matching the old skip-missing-tab behavior).
      if (currentRoot && !hasCliFiles) {
        const rootKey = pathKey(currentRoot);
        const activeId = activeTabByRoot[rootKey];
        const candidates = tabs.filter((tab) => pathKey(tab.rootPath) === rootKey);
        const activeIndex = activeId ? candidates.findIndex((tab) => tab.id === activeId) : -1;
        if (activeIndex > 0) {
          const [activeCandidate] = candidates.splice(activeIndex, 1);
          candidates.unshift(activeCandidate);
        }
        let loadedId: string | null = null;
        for (const candidate of candidates) {
          try {
            const data = await readFileWithInitCache(candidate.path);
            const loadedTab = makeTab(candidate.rootPath, data, candidate.id);
            const index = tabs.findIndex((tab) => tab.id === candidate.id);
            if (index >= 0) tabs[index] = loadedTab;
            loadedId = candidate.id;
            break;
          } catch {
            // Persisted active/candidate file no longer exists or is unreadable; silently skip it.
            const index = tabs.findIndex((tab) => tab.id === candidate.id);
            if (index >= 0) tabs.splice(index, 1);
          }
        }
        if (loadedId) activeTabByRoot[rootKey] = loadedId;
        else delete activeTabByRoot[rootKey];
      }

      const scrollByFile: Record<string, number> = {};
      if (raw.scrollByFile && typeof raw.scrollByFile === 'object') {
        for (const [key, value] of Object.entries(raw.scrollByFile)) {
          if (typeof value === 'number' && Number.isFinite(value)) {
            scrollByFile[key] = clamp(value, 0, 1);
          }
        }
      }

      let wallpapers: WallpaperItem[] = [];
      const needsWallpapers =
        appearance.bgSource !== 'fluid' || Boolean(appearance.selectedWallpaperId);
      if (needsWallpapers) {
        const preloadedWallpapers = Array.isArray(initData.wallpapers) ? initData.wallpapers : null;
        if (preloadedWallpapers) {
          wallpapers = preloadedWallpapers;
          wallpapersLoaded = true;
        } else {
          try {
            const listed = await invoke<WallpaperItem[]>('wallpaper.list');
            wallpapers = Array.isArray(listed) ? listed : [];
            wallpapersLoaded = true;
          } catch (error) {
            console.warn('wallpaper.list failed', error);
          }
        }
      }
      if (
        appearance.selectedWallpaperId &&
        !wallpapers.some((item) => item.id === appearance.selectedWallpaperId)
      ) {
        appearance = normalizeAppearance({ ...appearance, selectedWallpaperId: null, bgSource: 'fluid' });
      }
      if (appearance.bgSource !== 'fluid' && !appearance.selectedWallpaperId) {
        appearance = normalizeAppearance({ ...appearance, bgSource: 'fluid' });
      }

      applyAppearanceDom(appearance, theme, acrylicEnabled);
      const workbenchLayout = normalizeWorkbenchLayout(raw.workbenchLayout);
      set({
        roots,
        currentRoot,
        tabs,
        activeTabByRoot,
        theme,
        glassEnabled,
        acrylicEnabled,
        appearance,
        wallpapers,
        systemTheme,
        viewMode,
        sidebarWidth,
        workbenchLayout,
        sidebarOpen: panelVisibleInLayout(workbenchLayout, 'files'),
        outlineOpen: panelVisibleInLayout(workbenchLayout, 'outline'),
        fontSize,
        onlyMarkdown: typeof raw.onlyMarkdown === 'boolean' ? raw.onlyMarkdown : true,
        fileSortBy: isFileSortBy(raw.fileSortBy) ? raw.fileSortBy : 'name',
        fileSortOrder: isFileSortOrder(raw.fileSortOrder) ? raw.fileSortOrder : 'asc',
        scrollByFile,
      });

      // Command-line paths take precedence over the persisted workspace selection.
      let cliCurrent: string | null = null;
      const cliFiles: string[] = [];
      for (const item of initialPaths) {
        if (!item || typeof item.path !== 'string') continue;
        const absolute = normalizePath(item.path);
        if (!absolute) continue;
        // A CLI file that lives inside an already-favourited root must not add a
        // nested duplicate root for its directory. Prefer the deepest existing root.
        const dir = item.isDirectory ? absolute : (findRootForPath(get().roots, absolute) ?? dirname(absolute));
        if (!get().roots.some((root) => pathKey(root) === pathKey(dir))) {
          set((state) => ({ roots: [...state.roots, dir] }));
        }
        cliCurrent = dir;
        if (!item.isDirectory) cliFiles.push(absolute);
      }
      if (cliCurrent) set({ currentRoot: cliCurrent });

      // App.StartHost already seeded persisted roots. Only sync when CLI added/changed roots.
      const allowedRoots = get().roots;
      const rootsChanged =
        allowedRoots.length !== persistedRoots.length ||
        allowedRoots.some((root, index) => pathKey(root) !== pathKey(persistedRoots[index] ?? ''));
      if (rootsChanged) {
        try {
          await invoke('workspace.setRoots', { roots: allowedRoots });
        } catch (error) {
          console.warn('workspace.setRoots failed', error);
        }
      }

      for (const file of cliFiles) {
        await get().openFile(file, { quiet: true });
      }

      let finalRoot = get().currentRoot;
      if (cliCurrent && cliFiles.length === 0) finalRoot = cliCurrent;
      if (finalRoot && !get().roots.some((root) => pathKey(root) === pathKey(finalRoot as string))) {
        finalRoot = get().roots[0] ?? null;
      }
      if (finalRoot !== get().currentRoot) set({ currentRoot: finalRoot });
      // Only re-apply when the resolved theme differs from the theme the host already applied.
      if (initData.hostTheme !== get().theme) {
        try {
          await invoke('app.setTheme', { theme: get().theme });
        } catch (error) {
          console.warn('app.setTheme failed', error);
        }
      }
      applyAppearanceDom(get().appearance, get().theme, get().acrylicEnabled);
      lastPersistSignature = JSON.stringify(buildPersisted(get()));
      initCompletedAt = performance.now();
      set({ initialized: true, initError: null });
      // Commit/render first, then start watching asynchronously; never block TTI on the watcher.
      if (finalRoot) {
        void invoke('watcher.watchRoot', { rootPath: finalRoot }).catch((error) => {
          console.warn('watcher.watchRoot failed', error);
        });
      }
    } catch (error) {
      console.error('Initialisation failed', error);
      initCompletedAt = performance.now();
      set({ initialized: true, initError: errorText(error) });
    } finally {
      initPreloadedFiles = null;
    }
  },

  async openFile(rawPath, options = {}) {
    const path = normalizePath(rawPath);
    if (!path) return null;
    let state = get();
    let existing = state.tabs.find((tab) => pathKey(tab.path) === pathKey(path));
    if (existing) {
      if (!isTabLoaded(existing)) {
        const loaded = await get().ensureTabLoaded(existing.id);
        if (!loaded) {
          if (!options.quiet) pushToast('无法打开文件：文件不可读或已从磁盘删除', 'error');
          return null;
        }
        state = get();
        existing = state.tabs.find((tab) => tab.id === loaded.id) ?? loaded;
      }
      const target = existing;
      const previousActive = selectActiveTab(state);
      const root = target.rootPath;
      const rootChanged = pathKey(state.currentRoot ?? '') !== pathKey(root);
      const locateRequested = Boolean(options.anchor || options.line || options.query);
      const nextPendingAnchor = options.anchor
        ? { tabId: target.id, anchor: options.anchor, nonce: ++anchorSequence }
        : undefined;
      const nextRevealRequest =
        options.line || options.query
          ? {
              path: target.path,
              line: options.line,
              column: options.column,
              query: options.query,
              caseSensitive: options.caseSensitive,
              nonce: ++revealSequence,
            }
          : undefined;
      set((current) => ({
        currentRoot: root,
        activeTabByRoot: { ...current.activeTabByRoot, [pathKey(root)]: target.id },
        headings: previousActive?.id === target.id ? current.headings : [],
        diffOpen: locateRequested
          ? false
          : previousActive?.id === target.id
            ? current.diffOpen
            : false,
        diffOverride: locateRequested
          ? null
          : previousActive?.id === target.id
            ? current.diffOverride
            : null,
        ...(nextPendingAnchor ? { pendingAnchor: nextPendingAnchor } : {}),
        ...(nextRevealRequest ? { revealRequest: nextRevealRequest } : {}),
      }));
      if (rootChanged) {
        try {
          await invoke('watcher.watchRoot', { rootPath: root });
        } catch (error) {
          pushToast(`监听目录失败：${errorText(error)}`, 'error');
        }
      }
      return target;
    }

    let rootPath = options.rootPath
      ? normalizePath(options.rootPath)
      : findRootForPath(state.roots, path);
    try {
      if (!rootPath) {
        rootPath = dirname(path);
        if (!get().roots.some((root) => pathKey(root) === pathKey(rootPath as string))) {
          set((current) => ({ roots: [...current.roots, rootPath as string] }));
          await invoke('workspace.setRoots', { roots: get().roots });
        }
      }
      const data = await readFileWithInitCache(path);
      state = get();
      existing = state.tabs.find((tab) => pathKey(tab.path) === pathKey(path));
      if (existing) {
        const target = existing;
        const previousActive = selectActiveTab(get());
        const locateRequested = Boolean(options.anchor || options.line || options.query);
        const nextPendingAnchor = options.anchor
          ? { tabId: target.id, anchor: options.anchor, nonce: ++anchorSequence }
          : undefined;
        const nextRevealRequest =
          options.line || options.query
            ? {
                path: target.path,
                line: options.line,
                column: options.column,
                query: options.query,
                caseSensitive: options.caseSensitive,
                nonce: ++revealSequence,
              }
            : undefined;
        set((current) => ({
          currentRoot: target.rootPath,
          activeTabByRoot: { ...current.activeTabByRoot, [pathKey(target.rootPath)]: target.id },
          headings: previousActive?.id === target.id ? current.headings : [],
          diffOpen: locateRequested
            ? false
            : previousActive?.id === target.id
              ? current.diffOpen
              : false,
          diffOverride: locateRequested
            ? null
            : previousActive?.id === target.id
              ? current.diffOverride
              : null,
          ...(nextPendingAnchor ? { pendingAnchor: nextPendingAnchor } : {}),
          ...(nextRevealRequest ? { revealRequest: nextRevealRequest } : {}),
        }));
        return target;
      }
      const dataPath = normalizePath(data.path);
      const actualRoot = findRootForPath(get().roots, dataPath) ?? rootPath;
      const tab = makeTab(actualRoot, data);
      const previousRoot = get().currentRoot;
      const nextPendingAnchor = options.anchor
        ? { tabId: tab.id, anchor: options.anchor, nonce: ++anchorSequence }
        : undefined;
      const nextRevealRequest =
        options.line || options.query
          ? {
              path: tab.path,
              line: options.line,
              column: options.column,
              query: options.query,
              caseSensitive: options.caseSensitive,
              nonce: ++revealSequence,
            }
          : undefined;
      set((current) => ({
        tabs: [...current.tabs, tab],
        currentRoot: actualRoot,
        activeTabByRoot: { ...current.activeTabByRoot, [pathKey(actualRoot)]: tab.id },
        headings: [],
        diffOpen: false,
        diffOverride: null,
        ...(nextPendingAnchor ? { pendingAnchor: nextPendingAnchor } : {}),
        ...(nextRevealRequest ? { revealRequest: nextRevealRequest } : {}),
      }));
      if (pathKey(previousRoot ?? '') !== pathKey(actualRoot)) {
        try {
          await invoke('watcher.watchRoot', { rootPath: actualRoot });
        } catch (error) {
          pushToast(`监听目录失败：${errorText(error)}`, 'error');
        }
      }
      return tab;
    } catch (error) {
      if (!options.quiet) pushToast(`无法打开文件：${errorText(error)}`, 'error');
      return null;
    }
  },

  async ensureTabLoaded(id) {
    const existing = get().tabs.find((tab) => tab.id === id);
    if (!existing) return null;
    if (isTabLoaded(existing)) return existing;
    const inFlight = tabLoadPromises.get(id);
    if (inFlight) return inFlight;

    const seq = ++tabLoadSequence;
    tabLoadLatest.set(id, seq);
    const requestedPath = existing.path;
    const requestedKey = pathKey(requestedPath);
    let promise!: Promise<Tab | null>;
    promise = (async () => {
      set((state) => ({
        tabs: state.tabs.map((tab) =>
          tab.id === id && tab.loaded === false ? { ...tab, loading: true } : tab,
        ),
      }));
      try {
        const data = await readFileWithInitCache(requestedPath);
        if (tabLoadLatest.get(id) !== seq) return null;
        let loadedTab: Tab | null = null;
        set((state) => ({
          tabs: state.tabs.map((tab) => {
            if (tab.id !== id) return tab;
            if (tabLoadLatest.get(id) !== seq) return tab;
            if (pathKey(tab.path) !== requestedKey) {
              return tab.loading ? { ...tab, loading: false } : tab;
            }
            loadedTab = makeTab(tab.rootPath, data, tab.id);
            return loadedTab;
          }),
        }));
        return loadedTab;
      } catch (error) {
        if (tabLoadLatest.get(id) !== seq) return null;
        const message = errorText(error);
        const missing = /不存在|找不到|not found|does not exist|Could not find/i.test(message);
        set((state) => ({
          tabs: state.tabs.map((tab) => {
            if (tab.id !== id) return tab;
            if (pathKey(tab.path) !== requestedKey) {
              return tab.loading ? { ...tab, loading: false } : tab;
            }
            return tab.loaded === false
              ? { ...tab, loading: false, missing: missing ? true : tab.missing }
              : tab;
          }),
        }));
        return null;
      } finally {
        if (tabLoadPromises.get(id) === promise) tabLoadPromises.delete(id);
      }
    })();
    tabLoadPromises.set(id, promise);
    return promise;
  },

  closeTab(id) {
    const state = get();
    const index = state.tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    reloadSeqByTab.delete(id);
    forgetTabLoad(id);
    const tab = state.tabs[index];
    const rootKey = pathKey(tab.rootPath);
    const wasActive = state.activeTabByRoot[rootKey] === id;
    const remaining = state.tabs.filter((item) => item.id !== id);
    const activeMap = { ...state.activeTabByRoot };
    if (wasActive) {
      const siblings = state.tabs.filter((item) => pathKey(item.rootPath) === rootKey);
      const position = siblings.findIndex((item) => item.id === id);
      const next = siblings[position + 1] ?? siblings[position - 1];
      if (next && remaining.some((item) => item.id === next.id)) activeMap[rootKey] = next.id;
      else delete activeMap[rootKey];
    }
    set({
      tabs: remaining,
      activeTabByRoot: activeMap,
      headings: wasActive ? [] : state.headings,
      diffOpen: wasActive ? false : state.diffOpen,
      diffOverride: wasActive ? null : state.diffOverride,
    });
    if (wasActive) {
      const nextId = activeMap[rootKey];
      const next = nextId ? remaining.find((tab) => tab.id === nextId) : undefined;
      if (next && !isTabLoaded(next)) void get().ensureTabLoaded(next.id);
    }
  },

  closeTabs(ids) {
    if (ids.length === 0) return;
    const state = get();
    const idSet = new Set(ids);
    const closing = state.tabs.filter((tab) => idSet.has(tab.id));
    if (closing.length === 0) return;

    // Remove every target tab in one update (and therefore one persistence pass).
    const remaining = state.tabs.filter((tab) => !idSet.has(tab.id));
    const activeMap = { ...state.activeTabByRoot };
    for (const tab of closing) {
      reloadSeqByTab.delete(tab.id);
      forgetTabLoad(tab.id);
    }

    // Only roots whose currently active tab is being closed need a new active tab.
    const affectedRootKeys = new Set<string>();
    for (const tab of closing) {
      const rootKey = pathKey(tab.rootPath);
      if (activeMap[rootKey] === tab.id) affectedRootKeys.add(rootKey);
    }
    for (const rootKey of affectedRootKeys) {
      const activeId = activeMap[rootKey];
      const siblings = state.tabs.filter((tab) => pathKey(tab.rootPath) === rootKey);
      const activeIndex = siblings.findIndex((tab) => tab.id === activeId);
      if (activeIndex < 0) {
        delete activeMap[rootKey];
        continue;
      }
      // Prefer the nearest still-open tab to the right of the old position;
      // fall back to the last still-open tab on its left.
      let next: Tab | undefined;
      for (let i = activeIndex + 1; i < siblings.length; i += 1) {
        if (!idSet.has(siblings[i].id)) {
          next = siblings[i];
          break;
        }
      }
      if (!next) {
        for (let i = activeIndex - 1; i >= 0; i -= 1) {
          if (!idSet.has(siblings[i].id)) {
            next = siblings[i];
            break;
          }
        }
      }
      if (next) activeMap[rootKey] = next.id;
      else delete activeMap[rootKey];
    }

    const currentActive = selectActiveTab(state);
    const activeClosed = Boolean(currentActive && idSet.has(currentActive.id));
    set({
      tabs: remaining,
      activeTabByRoot: activeMap,
      headings: activeClosed ? [] : state.headings,
      diffOpen: activeClosed ? false : state.diffOpen,
      diffOverride: activeClosed ? null : state.diffOverride,
    });
    const nextIdsToLoad: string[] = [];
    for (const rootKey of affectedRootKeys) {
      const nextId = activeMap[rootKey];
      if (!nextId) continue;
      const next = remaining.find((tab) => tab.id === nextId);
      if (next && !isTabLoaded(next)) nextIdsToLoad.push(next.id);
    }
    for (const nextId of nextIdsToLoad) void get().ensureTabLoaded(nextId);
  },

  setActiveTab(id) {
    const state = get();
    const tab = state.tabs.find((item) => item.id === id);
    if (!tab) return;
    const rootChanged = pathKey(state.currentRoot ?? '') !== pathKey(tab.rootPath);
    const previous = selectActiveTab(state);
    set((current) => ({
      currentRoot: tab.rootPath,
      activeTabByRoot: { ...current.activeTabByRoot, [pathKey(tab.rootPath)]: id },
      headings: previous?.id === id ? current.headings : [],
      diffOpen: previous?.id === id ? current.diffOpen : false,
      diffOverride: previous?.id === id ? current.diffOverride : null,
    }));
    if (!isTabLoaded(tab)) void get().ensureTabLoaded(id);
    if (rootChanged) {
      void invoke('watcher.watchRoot', { rootPath: tab.rootPath }).catch((error) => {
        pushToast(`监听目录失败：${errorText(error)}`, 'error');
      });
    }
    void get().reconcileActiveTab();
  },

  async switchRoot(root) {
    const normalized = normalizePath(root);
    const state = get();
    if (!state.roots.some((item) => pathKey(item) === pathKey(normalized))) return;
    const key = pathKey(normalized);
    const rootTabs = state.tabs.filter((tab) => pathKey(tab.rootPath) === key);
    let active = state.activeTabByRoot[key];
    if (!active || !rootTabs.some((tab) => tab.id === active)) active = rootTabs[0]?.id;
    set((current) => ({
      currentRoot: normalized,
      activeTabByRoot: active
        ? { ...current.activeTabByRoot, [key]: active }
        : current.activeTabByRoot,
      headings: [],
      diffOpen: false,
      diffOverride: null,
    }));
    if (active) {
      const activeTab = get().tabs.find((tab) => tab.id === active);
      if (activeTab && !isTabLoaded(activeTab)) void get().ensureTabLoaded(activeTab.id);
    }
    void get().reconcileActiveTab();
    try {
      await invoke('watcher.watchRoot', { rootPath: normalized });
    } catch (error) {
      pushToast(`监听目录失败：${errorText(error)}`, 'error');
    }
  },

  async addRoot(path, activate = true) {
    const normalized = normalizePath(path);
    if (!normalized) return false;
    const state = get();
    if (!state.roots.some((root) => pathKey(root) === pathKey(normalized))) {
      set({ roots: [...state.roots, normalized] });
      try {
        await invoke('workspace.setRoots', { roots: get().roots });
      } catch (error) {
        pushToast(`无法添加根目录：${errorText(error)}`, 'error');
        return false;
      }
    }
    if (activate) await get().switchRoot(normalized);
    else set((current) => ({ treeVersion: current.treeVersion + 1 }));
    return true;
  },

  async pickAndAddRoot() {
    try {
      const picked = await invoke<string | null>('dialog.pickFolder');
      if (picked) await get().addRoot(picked, true);
    } catch (error) {
      pushToast(`选择文件夹失败：${errorText(error)}`, 'error');
    }
  },

  async removeRoot(root) {
    const normalized = normalizePath(root);
    const key = pathKey(normalized);
    const state = get();
    // Idempotent: ignore a root that is not in the imported list (e.g. duplicate clicks).
    if (!state.roots.some((item) => pathKey(item) === key)) return;
    const remainingTabs = state.tabs.filter((tab) => pathKey(tab.rootPath) !== key);
    const removedTabs = state.tabs.filter((tab) => pathKey(tab.rootPath) === key);
    const remainingRoots = state.roots.filter((item) => pathKey(item) !== key);
    const activeMap = { ...state.activeTabByRoot };
    delete activeMap[key];
    let currentRoot = state.currentRoot;
    const rootWasCurrent = pathKey(currentRoot ?? '') === key;
    if (rootWasCurrent) {
      currentRoot = remainingRoots[0] ?? null;
      if (currentRoot && !activeMap[pathKey(currentRoot)]) {
        const rootTabs = remainingTabs.filter(
          (tab) => pathKey(tab.rootPath) === pathKey(currentRoot as string),
        );
        if (rootTabs[0]) activeMap[pathKey(currentRoot)] = rootTabs[0].id;
      }
    }
    const scrollByFile = { ...state.scrollByFile };
    for (const tab of removedTabs) delete scrollByFile[pathKey(tab.path)];
    for (const tab of removedTabs) {
      reloadSeqByTab.delete(tab.id);
      forgetTabLoad(tab.id);
    }
    set({
      roots: remainingRoots,
      tabs: remainingTabs,
      activeTabByRoot: activeMap,
      currentRoot,
      scrollByFile,
      headings: rootWasCurrent ? [] : state.headings,
      diffOpen: rootWasCurrent ? false : state.diffOpen,
      diffOverride: rootWasCurrent ? null : state.diffOverride,
    });
    if (rootWasCurrent && currentRoot) {
      const after = get();
      const activeId = after.activeTabByRoot[pathKey(currentRoot)];
      if (activeId && after.tabs.some((tab) => tab.id === activeId)) {
        void get().reconcileActiveTab();
      }
    }
    try {
      await invoke('workspace.setRoots', { roots: remainingRoots });
      if (currentRoot) await invoke('watcher.watchRoot', { rootPath: currentRoot });
      else await invoke('watcher.stop');
    } catch (error) {
      console.warn('removeRoot backend sync failed', error);
    }
    pushToast(`已移出文件夹“${basename(normalized)}”（本地文件未删除）`, 'info');
  },

  async removeAllRoots() {
    const state = get();
    if (state.roots.length === 0) return;
    const count = state.roots.length;
    reloadSeqByTab.clear();
    tabLoadPromises.clear();
    tabLoadLatest.clear();
    set({
      roots: [],
      currentRoot: null,
      tabs: [],
      activeTabByRoot: {},
      scrollByFile: {},
      headings: [],
      diffOpen: false,
      diffOverride: null,
    });
    try {
      await invoke('workspace.setRoots', { roots: [] });
      await invoke('watcher.stop');
    } catch (error) {
      console.warn('removeAllRoots backend sync failed', error);
    }
    pushToast(`已移出全部 ${count} 个文件夹（本地文件未删除）`, 'info');
  },

  setTabContent(id, content) {
    set((state) => {
      const current = state.tabs.find((tab) => tab.id === id);
      if (!current || !isTabLoaded(current) || current.loading) return state;
      if (current.content === content) return state;
      return {
        tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, content } : tab)),
      };
    });
  },

  async saveTab(id) {
    const state = get();
    const tab = id ? state.tabs.find((item) => item.id === id) : selectActiveTab(state);
    if (!tab || !isTabLoaded(tab) || tab.loading) return false;
    if (tab.content === tab.savedContent) return true;
    const savedText = tab.content;
    const baseBefore = tab.savedContent;
    try {
      const result = await invoke<WriteFileResult>('fs.writeFile', {
        path: tab.path,
        content: savedText,
        encoding: tab.encoding,
        eol: tab.eol,
        baseSha256: tab.sha256 || null,
      });
      set((current) => ({
        tabs: current.tabs.map((item) =>
          item.id === tab.id
            ? {
                ...item,
                savedContent: savedText,
                prevSnapshot: baseBefore,
                externalBatchActive: false,
                externalUpdateCount: 0,
                lastStepSnapshot: null,
                sha256: result.sha256,
                size: result.size,
                mtimeMs: result.mtimeMs,
                encoding: result.encoding,
                eol: result.eol,
                savedAt: Date.now(),
                missing: false,
                pendingExternal: null,
                notice:
                  item.notice && item.notice.kind !== 'conflict' ? null : item.notice,
              }
            : item,
        ),
      }));
      pushToast('已保存', 'success');
      return true;
    } catch (error) {
      if (isConflictError(error)) {
        pushToast('磁盘文件已被外部修改，正在载入新版本供你比较，不会覆盖你的编辑。', 'error');
        await reloadExternalTab(tab.id);
      } else {
        pushToast(`保存失败：${errorText(error)}`, 'error');
      }
      return false;
    }
  },

  async refreshTabFromDisk(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab) return;
    if (!isTabLoaded(tab)) {
      await get().ensureTabLoaded(id);
      return;
    }
    await reloadExternalTab(id);
  },

  acceptDiskVersion(id) {
    const state = get();
    const tab = state.tabs.find((item) => item.id === id);
    if (!tab?.pendingExternal) return;
    const pending = tab.pendingExternal;
    set((current) => ({
      tabs: current.tabs.map((item) =>
        item.id === id
          ? {
              ...item,
              content: pending.content,
              savedContent: pending.content,
              prevSnapshot: item.content,
              externalBatchActive: false,
              externalUpdateCount: 0,
              lastStepSnapshot: null,
              encoding: pending.encoding,
              eol: pending.eol,
              sha256: pending.sha256,
              size: pending.size,
              mtimeMs: pending.mtimeMs,
              pendingExternal: null,
              notice: null,
              missing: false,
            }
          : item,
      ),
    }));
    pushToast('已载入磁盘版本', 'success');
  },

  keepLocalEdits(id) {
    const state = get();
    const tab = state.tabs.find((item) => item.id === id);
    if (!tab?.pendingExternal) return;
    const pending = tab.pendingExternal;
    set((current) => ({
      tabs: current.tabs.map((item) =>
        item.id === id
          ? {
              ...item,
              sha256: pending.sha256,
              mtimeMs: pending.mtimeMs,
              size: pending.size,
              externalBatchActive: false,
              externalUpdateCount: 0,
              lastStepSnapshot: null,
              pendingExternal: null,
              notice: null,
            }
          : item,
      ),
    }));
    pushToast('已保留你的编辑；下次保存将写入磁盘。', 'info');
  },

  dismissNotice(id) {
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== id) return tab;
        if (tab.notice?.kind === 'updated') {
          // Keep prevSnapshot/lastStep/count for a final look via the top Diff button,
          // but end the batch so the next external update starts a fresh baseline.
          return { ...tab, notice: null, externalBatchActive: false };
        }
        return {
          ...tab,
          notice: null,
          externalBatchActive: false,
          externalUpdateCount: 0,
          lastStepSnapshot: null,
        };
      }),
    }));
  },

  openDiff() {
    const tab = selectActiveTab(get());
    if (!tab || !isTabLoaded(tab) || tab.loading) {
      pushToast(tab ? '文件尚未载入完成' : '没有打开的文件', 'info');
      return false;
    }
    if (tab.prevSnapshot === null) {
      pushToast('暂无变更记录', 'info');
      return false;
    }
    set({ diffOpen: true, diffOverride: null });
    return true;
  },

  openConflictDiff(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || !isTabLoaded(tab) || tab.loading) return false;
    if (!tab?.pendingExternal) {
      if (tab?.notice?.kind === 'updated') return get().openDiff();
      pushToast('暂无可对比的磁盘版本', 'info');
      return false;
    }
    set({
      diffOpen: true,
      diffOverride: {
        before: tab.content,
        after: tab.pendingExternal.content,
        beforeLabel: '我的编辑（未保存）',
        afterLabel: '磁盘版本',
      },
    });
    return true;
  },

  closeDiff() {
    set({ diffOpen: false, diffOverride: null });
  },

  setViewMode(mode) {
    set({ viewMode: mode, diffOpen: false, diffOverride: null });
  },

  setSplitLayout(layout) {
    set({ splitLayout: layout });
  },

  setReaderEditEnabled(enabled) {
    set({ readerEditEnabled: enabled });
  },

  toggleReaderEdit() {
    set((state) => ({ readerEditEnabled: !state.readerEditEnabled }));
  },

  setTheme(theme) {
    void get().updateAppearance({ themeMode: theme });
  },

  async setGlassEnabled(enabled) {
    const before = get().glassEnabled;
    await get().updateAppearance({ glassEnabled: enabled });
    if (get().glassEnabled === enabled && enabled !== before) {
      pushToast(
        enabled
          ? get().acrylicEnabled
            ? '毛玻璃已开启'
            : '毛玻璃已开启；系统 Acrylic 不可用，已回退为实色光晕背景'
          : '毛玻璃已关闭，已切换为实色光晕背景',
        'info',
      );
    }
  },

  setFontSize(size) {
    const clamped = clamp(Math.round(size), MIN_FONT_SIZE, MAX_FONT_SIZE);
    const next = normalizeAppearance({ ...get().appearance, contentFontSize: clamped });
    set({ fontSize: next.contentFontSize, appearance: next });
    applyAppearanceDom(next, get().theme, get().acrylicEnabled);
  },

  async updateAppearance(patch) {
    const previous = get().appearance;
    const next = normalizeAppearance({ ...previous, ...patch });
    const previousTheme = get().theme;
    const resolved = resolveTheme(next.themeMode, get().systemTheme);
    const glassChanged = next.glassEnabled !== previous.glassEnabled;
    const viewChanged = patch.defaultViewMode !== undefined && next.defaultViewMode !== previous.defaultViewMode;
    set({
      appearance: next,
      theme: resolved,
      glassEnabled: next.glassEnabled,
      fontSize: next.contentFontSize,
      ...(viewChanged ? { viewMode: mapDefaultViewMode(next.defaultViewMode) } : {}),
    });
    applyAppearanceDom(next, resolved, get().acrylicEnabled);
    if (resolved !== previousTheme) {
      try {
        await invoke('app.setTheme', { theme: resolved });
      } catch (error) {
        console.warn('app.setTheme failed', error);
      }
    }
    if (glassChanged) {
      try {
        const response = await invoke<{ enabled?: boolean; acrylicEnabled?: boolean } | boolean>(
          'app.setGlassEnabled',
          { enabled: next.glassEnabled },
        );
        const acrylicEnabled =
          typeof response === 'object' && response !== null
            ? response.acrylicEnabled === true
            : get().acrylicEnabled;
        set({ acrylicEnabled });
        applyAppearanceDom(get().appearance, get().theme, acrylicEnabled);
      } catch (error) {
        const reverted = normalizeAppearance({ ...next, glassEnabled: previous.glassEnabled });
        set({ appearance: reverted, glassEnabled: previous.glassEnabled });
        applyAppearanceDom(reverted, get().theme, get().acrylicEnabled);
        pushToast(`切换毛玻璃失败：${errorText(error)}`, 'error');
      }
    }
  },

  async resetAppearance() {
    await get().updateAppearance({ ...DEFAULT_APPEARANCE });
    pushToast('外观设置已还原为默认值', 'success');
  },

  setSystemTheme(theme) {
    if (get().systemTheme === theme) return;
    set({ systemTheme: theme });
    if (get().appearance.themeMode === 'system') {
      const resolved = resolveTheme('system', theme);
      if (resolved !== get().theme) {
        set({ theme: resolved });
        applyAppearanceDom(get().appearance, resolved, get().acrylicEnabled);
        void invoke('app.setTheme', { theme: resolved }).catch((error) => {
          console.warn('app.setTheme failed', error);
        });
      }
    }
  },

  openSettings() {
    set({ settingsOpen: true });
    if (!wallpapersLoaded && !wallpapersEnsurePromise) {
      wallpapersEnsurePromise = get()
        .refreshWallpapers()
        .finally(() => {
          wallpapersEnsurePromise = null;
        });
    }
  },

  closeSettings() {
    set({ settingsOpen: false });
  },

  setSettingsCategory(category) {
    set({ settingsCategory: category });
  },

  async refreshWallpapers() {
    try {
      const listed = await invoke<WallpaperItem[]>('wallpaper.list');
      const wallpapers = Array.isArray(listed) ? listed : [];
      set({ wallpapers });
      wallpapersLoaded = true;
      const appearance = get().appearance;
      if (
        appearance.selectedWallpaperId &&
        !wallpapers.some((item) => item.id === appearance.selectedWallpaperId)
      ) {
        await get().updateAppearance({ selectedWallpaperId: null, bgSource: 'fluid' });
      }
    } catch (error) {
      wallpapersLoaded = false;
      console.warn('wallpaper.list failed', error);
    }
  },

  async importWallpaper(kind) {
    try {
      const method = kind === 'image' ? 'wallpaper.pickAndImportImage' : 'wallpaper.pickAndImportVideo';
      const item = await invoke<WallpaperItem | null>(method);
      if (!item) return;
      await get().refreshWallpapers();
      if (!get().wallpapers.some((entry) => entry.id === item.id)) {
        set((state) => ({ wallpapers: [...state.wallpapers, item] }));
      }
      await get().updateAppearance({ selectedWallpaperId: item.id, bgSource: kind });
      pushToast(
        kind === 'image' ? `已导入图片壁纸：${item.name}` : `已导入视频壁纸：${item.name}`,
        'success',
      );
    } catch (error) {
      pushToast(`导入壁纸失败：${errorText(error)}`, 'error');
    }
  },

  async deleteWallpaper(id) {
    try {
      await invoke('wallpaper.delete', { id });
      set((state) => ({ wallpapers: state.wallpapers.filter((item) => item.id !== id) }));
      if (get().appearance.selectedWallpaperId === id) {
        await get().updateAppearance({ selectedWallpaperId: null, bgSource: 'fluid' });
      }
      pushToast('已删除壁纸', 'success');
    } catch (error) {
      pushToast(`删除壁纸失败：${errorText(error)}`, 'error');
    }
  },

  setOnlyMarkdown(onlyMarkdown) {
    set({ onlyMarkdown });
    set((state) => ({ treeVersion: state.treeVersion + 1 }));
  },

  setFileSortBy(sortBy) {
    if (get().fileSortBy === sortBy) return;
    set({ fileSortBy: sortBy });
  },

  setFileSortOrder(sortOrder) {
    if (get().fileSortOrder === sortOrder) return;
    set({ fileSortOrder: sortOrder });
  },

  toggleSidebar() {
    get().setSidebarOpen(!get().sidebarOpen);
  },

  setSidebarOpen(open) {
    const state = get();
    const layout = state.workbenchLayout;
    if (open) {
      if (panelVisibleInLayout(layout, 'files')) {
        if (!state.sidebarOpen) set({ sidebarOpen: true });
        return;
      }
      const tree = insertRelative(layout.tree, 'main', 'files', 'left');
      get().setWorkbenchLayout({ tree, floating: { ...layout.floating } });
      return;
    }
    if (!panelVisibleInLayout(layout, 'files')) {
      if (state.sidebarOpen) set({ sidebarOpen: false });
      return;
    }
    const tree = removeLeaf(layout.tree, 'files') ?? layout.tree;
    const floating = { ...layout.floating };
    delete floating.files;
    get().setWorkbenchLayout({ tree, floating });
  },

  setSidebarWidth(width) {
    set({ sidebarWidth: clamp(Math.round(width), MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH) });
  },

  toggleOutline() {
    get().setOutlineOpen(!get().outlineOpen);
  },

  setOutlineOpen(open) {
    const state = get();
    const layout = state.workbenchLayout;
    if (open) {
      if (panelVisibleInLayout(layout, 'outline')) {
        if (!state.outlineOpen) set({ outlineOpen: true });
        return;
      }
      const tree = insertRelative(layout.tree, 'main', 'outline', 'right');
      get().setWorkbenchLayout({ tree, floating: { ...layout.floating } });
      return;
    }
    if (!panelVisibleInLayout(layout, 'outline')) {
      if (state.outlineOpen) set({ outlineOpen: false });
      return;
    }
    const tree = removeLeaf(layout.tree, 'outline') ?? layout.tree;
    const floating = { ...layout.floating };
    delete floating.outline;
    get().setWorkbenchLayout({ tree, floating });
  },

  setWorkbenchLayout(layout) {
    const normalized = normalizeWorkbenchLayout(layout);
    set({
      workbenchLayout: normalized,
      sidebarOpen: panelVisibleInLayout(normalized, 'files'),
      outlineOpen: panelVisibleInLayout(normalized, 'outline'),
    });
  },

  applyLayoutPreset(preset) {
    get().setWorkbenchLayout(presetWorkbenchLayout(preset));
  },

  resetWorkbenchLayout() {
    get().setWorkbenchLayout(presetWorkbenchLayout('classic'));
  },

  setHeadings(headings) {
    set((state) => {
      if (
        state.headings.length === headings.length &&
        state.headings.every(
          (heading, index) =>
            heading.id === headings[index].id &&
            heading.text === headings[index].text &&
            heading.level === headings[index].level,
        )
      ) {
        return state;
      }
      return { headings };
    });
  },

  setPendingAnchorFromLink(tabId, anchor) {
    set({ pendingAnchor: { tabId, anchor, nonce: ++anchorSequence } });
  },

  clearPendingAnchor(nonce) {
    set((state) =>
      state.pendingAnchor?.nonce === nonce ? { pendingAnchor: null } : state,
    );
  },

  clearRevealRequest(nonce) {
    set((state) => (state.revealRequest?.nonce === nonce ? { revealRequest: null } : state));
  },

  setScrollRatio(path, ratio) {
    const key = pathKey(path);
    const value = clamp(ratio, 0, 1);
    set((state) => {
      const previous = state.scrollByFile[key];
      if (typeof previous === 'number' && Math.abs(previous - value) < 0.0005) return state;
      return { scrollByFile: { ...state.scrollByFile, [key]: value } };
    });
  },

  setQuickOpenOpen(open) {
    set({ quickOpenOpen: open });
  },

  setSidebarTab(tab) {
    set({ sidebarTab: tab });
  },

  requestSearchFocus() {
    get().setSidebarOpen(true);
    set((state) => ({
      sidebarTab: 'search',
      searchFocusNonce: state.searchFocusNonce + 1,
    }));
  },

  requestDocFind(preferCodeMirror = false) {
    const state = get();
    const active = selectActiveTab(state);
    if (!active) {
      pushToast('没有打开的文件', 'info');
      return;
    }
    if (!isTabLoaded(active) || active.loading) {
      void get().ensureTabLoaded(active.id);
      return;
    }
    const useCodeMirror =
      !state.diffOpen &&
      (state.viewMode === 'source' ||
        (preferCodeMirror && state.viewMode === 'split' && state.splitLayout === 'continuous'));
    if (useCodeMirror) {
      set((current) => ({
        docFindOpen: false,
        cmSearchNonce: current.cmSearchNonce + 1,
      }));
      return;
    }
    set((current) => ({
      docFindOpen: true,
      docFindFocusNonce: current.docFindFocusNonce + 1,
    }));
  },

  closeDocFind() {
    if (!get().docFindOpen) return;
    set({ docFindOpen: false });
  },

  bumpTree() {
    set((state) => ({ treeVersion: state.treeVersion + 1 }));
  },

  setExporting(exporting) {
    set({ exporting });
  },

  showToast(message, type = 'info') {
    pushToast(message, type);
  },

  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },

  /**
   * Low-cost foreground reconciliation for issue #1: compare one active file's
   * size/mtime via fs.statFile (no content read/hash) and let reloadExternalTab
   * do the exact SHA-256 decision. This is only a fallback for rare dropped FSW
   * events; the normal hot-reload path remains event-driven.
   */
  async reconcileActiveTab() {
    const state = get();
    const active = selectActiveTab(state);
    if (!active) return;
    if (!isTabLoaded(active)) {
      if (active.missing) {
        // A missing placeholder is kept quiet; only re-attempt hydration if the file actually
        // reappears on disk (otherwise every foreground reconcile would flash "loading").
        let stat: { exists?: boolean } | null = null;
        try {
          stat = await invoke<{ exists?: boolean }>('fs.statFile', { path: active.path });
        } catch {
          return;
        }
        const current = selectActiveTab(get());
        if (!current || current.id !== active.id || !current.missing || isTabLoaded(current)) return;
        if (stat?.exists === true) await get().ensureTabLoaded(current.id);
        return;
      }
      await get().ensureTabLoaded(active.id);
      return;
    }
    if (reconciling) return;
    if (active.loading || !state.appearance.autoReloadExternal) return;
    const tabId = active.id;
    const initialPath = active.path;
    reconciling = true;
    try {
      let stat: { exists?: boolean; size?: number; mtimeMs?: number } | null = null;
      try {
        stat = await invoke<{ exists?: boolean; size?: number; mtimeMs?: number }>('fs.statFile', {
          path: initialPath,
        });
      } catch {
        // Access-denied/transient stat failure must never mark an open tab missing.
        return;
      }
      if (!get().appearance.autoReloadExternal) return;
      const current = get().tabs.find((tab) => tab.id === tabId);
      if (!current || pathKey(current.path) !== pathKey(initialPath)) return;
      if (!stat || stat.exists === false) {
        if (!current.missing) markTabMissing(tabId, '文件已从磁盘删除或移动。');
        return;
      }
      const sizeChanged = typeof stat.size === 'number' && stat.size !== current.size;
      const mtimeChanged =
        typeof stat.mtimeMs === 'number' && Math.abs(stat.mtimeMs - current.mtimeMs) >= 1;
      if (current.missing || sizeChanged || mtimeChanged) {
        await reloadExternalTab(tabId);
      }
    } finally {
      reconciling = false;
    }
  },

  async handleFsChanged(payload) {
    if (!payload || typeof payload.path !== 'string') return;
    get().bumpTree();
    if (!get().appearance.autoReloadExternal) return;
    const kind = payload.kind;
    const path = normalizePath(payload.path);
    if (kind === 'rescan') {
      const state = get();
      for (const tab of state.tabs) {
        if (!isTabLoaded(tab)) continue;
        if (!state.currentRoot || isSubPath(state.currentRoot, tab.path)) {
          await reloadExternalTab(tab.id);
        }
      }
      return;
    }
    if (kind === 'renamed' && payload.oldPath) {
      const oldPath = normalizePath(payload.oldPath);
      const beforeRename = get().tabs;
      const sourceIds = new Set(
        beforeRename
          .filter((tab) =>
            payload.isDirectory ? isSubPath(oldPath, tab.path) : pathKey(tab.path) === pathKey(oldPath),
          )
          .map((tab) => tab.id),
      );
      // A rename can overwrite a different already-open file (atomic-replace
      // writes, or a real rename onto an open target). Those target tabs must be
      // reloaded too; exclude tabs migrated from oldPath so each is handled once.
      const overwrittenTargetIds = beforeRename
        .filter(
          (tab) =>
            !sourceIds.has(tab.id) &&
            (payload.isDirectory ? isSubPath(path, tab.path) : pathKey(tab.path) === pathKey(path)),
        )
        .map((tab) => tab.id);
      await get().handleRenameResult(oldPath, path, Boolean(payload.isDirectory));
      for (const id of sourceIds) {
        if (get().tabs.some((tab) => tab.id === id && isTabLoaded(tab))) {
          await reloadExternalTab(id);
        }
      }
      for (const id of overwrittenTargetIds) {
        if (get().tabs.some((tab) => tab.id === id && isTabLoaded(tab))) {
          await reloadExternalTab(id);
        }
      }
      return;
    }
    if (kind === 'deleted' || payload.exists === false) {
      const affected = get().tabs.filter((tab) =>
        payload.isDirectory ? isSubPath(path, tab.path) : pathKey(tab.path) === pathKey(path),
      );
      if (affected.length > 0) {
        for (const tab of affected) {
          markTabMissing(tab.id, '文件已从磁盘删除或移动。');
        }
      }
      return;
    }
    if (kind === 'created' || kind === 'changed') {
      if (payload.isDirectory) return;
      const affected = get().tabs.filter(
        (tab) => isTabLoaded(tab) && pathKey(tab.path) === pathKey(path),
      );
      for (const tab of affected) {
        if (tab.sha256 !== payload.sha256 || tab.missing) {
          await reloadExternalTab(tab.id);
        }
      }
    }
  },

  async handleOpenPaths(paths) {
    if (!Array.isArray(paths) || paths.length === 0) return;
    let classified: Array<{ path: string; isDirectory: boolean; exists: boolean }> = [];
    try {
      classified = await invoke('app.classifyPaths', { paths });
    } catch {
      classified = paths.map((path) => ({
        path: normalizePath(path),
        isDirectory: !isTextFile(path),
        exists: true,
      }));
    }
    for (const item of classified) {
      if (!item.exists) continue;
      if (item.isDirectory) {
        await get().addRoot(item.path, true);
      } else if (isTextFile(item.path)) {
        await get().openFile(item.path);
      } else {
        pushToast(`仅支持打开 Markdown / 文本文件或文件夹：${basename(item.path)}`, 'info');
      }
    }
  },

  async handleRenameResult(rawOldPath, rawNewPath, isDirectory) {
    const oldPath = normalizePath(rawOldPath);
    const newPath = normalizePath(rawNewPath);
    if (!oldPath || !newPath || pathKey(oldPath) === pathKey(newPath) && oldPath === newPath) return;
    const oldKey = pathKey(oldPath);
    const newKey = pathKey(newPath);
    const before = get();
    const renamedIds = before.tabs
      .filter((tab) => (isDirectory ? isSubPath(oldPath, tab.path) : pathKey(tab.path) === oldKey))
      .map((tab) => tab.id);
    for (const id of renamedIds) forgetTabLoad(id);
    const rootChanged =
      before.roots.some((root) =>
        isDirectory ? isSubPath(oldPath, root) : pathKey(root) === oldKey,
      ) ||
      before.tabs.some((tab) =>
        isDirectory ? isSubPath(oldPath, tab.path) : pathKey(tab.path) === oldKey,
      );
    void rootChanged;

    set((state) => {
      const mapPath = (path: string) =>
        isDirectory
          ? remapPrefix(path, oldPath, newPath)
          : pathKey(path) === oldKey
            ? normalizePath(`${dirname(path)}\\${basename(newPath)}`)
            : path;
      const roots = state.roots.map(mapPath);
      const currentRoot = state.currentRoot ? mapPath(state.currentRoot) : null;
      const tabs = state.tabs.map((tab) => {
        const matches = isDirectory ? isSubPath(oldPath, tab.path) : pathKey(tab.path) === oldKey;
        if (!matches) return tab;
        const nextPath = mapPath(tab.path);
        const nextRoot = mapPath(tab.rootPath);
        return {
          ...tab,
          path: nextPath,
          rootPath: nextRoot,
          name: basename(nextPath),
          loading: false,
        };
      });
      const activeTabByRoot: Record<string, string> = {};
      for (const [key, value] of Object.entries(state.activeTabByRoot)) {
        activeTabByRoot[remapScrollKey(key, oldKey, newKey, isDirectory)] = value;
      }
      const scrollByFile: Record<string, number> = {};
      for (const [key, value] of Object.entries(state.scrollByFile)) {
        scrollByFile[remapScrollKey(key, oldKey, newKey, isDirectory)] = value;
      }
      const revealRequest = state.revealRequest
        ? { ...state.revealRequest, path: mapPath(state.revealRequest.path) }
        : null;
      const pendingAnchor = state.pendingAnchor
        ? {
            ...state.pendingAnchor,
            tabId: tabs.find((tab) => tab.id === state.pendingAnchor!.tabId)?.id ?? state.pendingAnchor.tabId,
          }
        : null;
      return { roots, currentRoot, tabs, activeTabByRoot, scrollByFile, revealRequest, pendingAnchor };
    });

    const after = get();
    const activeAfter = selectActiveTab(after);
    if (
      activeAfter &&
      renamedIds.includes(activeAfter.id) &&
      !isTabLoaded(activeAfter) &&
      !activeAfter.loading
    ) {
      void get().ensureTabLoaded(activeAfter.id);
    }
    try {
      if (JSON.stringify(before.roots) !== JSON.stringify(after.roots)) {
        await invoke('workspace.setRoots', { roots: after.roots });
      }
      if (after.currentRoot && pathKey(before.currentRoot ?? '') !== pathKey(after.currentRoot)) {
        await invoke('watcher.watchRoot', { rootPath: after.currentRoot });
      }
    } catch (error) {
      console.warn('rename backend sync failed', error);
    }
  },

  async handleDeleteResult(rawPath, isDirectory) {
    const path = normalizePath(rawPath);
    const key = pathKey(path);
    const before = get();
    set((state) => {
      const matchesTab = (tab: Tab) =>
        isDirectory ? isSubPath(path, tab.path) : pathKey(tab.path) === key;
      const removed = state.tabs.filter(matchesTab);
      const tabs = state.tabs.filter((tab) => !matchesTab(tab));
      for (const tab of removed) {
        reloadSeqByTab.delete(tab.id);
        forgetTabLoad(tab.id);
      }
      const roots = state.roots.filter((root) =>
        isDirectory ? !isSubPath(path, root) : pathKey(root) !== key,
      );
      let currentRoot = state.currentRoot;
      const activeTabByRoot = { ...state.activeTabByRoot };
      const activeRemoved = removed.some(
        (tab) => activeTabByRoot[pathKey(tab.rootPath)] === tab.id,
      );
      const activeBeforeDelete = state.currentRoot
        ? activeTabByRoot[pathKey(state.currentRoot)]
        : undefined;
      const wasActive = removed.some((tab) => tab.id === activeBeforeDelete);
      const currentRootRemoved =
        currentRoot !== null &&
        !roots.some((root) => pathKey(root) === pathKey(currentRoot as string));
      if (activeRemoved) {
        const affectedRootKeys = new Set<string>();
        for (const tab of removed) {
          const rootKey = pathKey(tab.rootPath);
          if (activeTabByRoot[rootKey] === tab.id) {
            affectedRootKeys.add(rootKey);
            delete activeTabByRoot[rootKey];
          }
        }
        // Pick a remaining tab for roots that still have tabs after deletion.
        // Iterate the recorded keys: the deleted keys are no longer present in
        // Object.keys(activeTabByRoot) at this point.
        for (const rootKey of affectedRootKeys) {
          if (activeTabByRoot[rootKey]) continue;
          const rootTabs = tabs.filter((tab) => pathKey(tab.rootPath) === rootKey);
          if (rootTabs.length > 0) activeTabByRoot[rootKey] = rootTabs[0].id;
        }
      }
      if (currentRootRemoved) {
        currentRoot = roots[0] ?? null;
        if (currentRoot && !activeTabByRoot[pathKey(currentRoot)]) {
          const rootTabs = tabs.filter(
            (tab) => pathKey(tab.rootPath) === pathKey(currentRoot as string),
          );
          if (rootTabs[0]) activeTabByRoot[pathKey(currentRoot)] = rootTabs[0].id;
        }
      }
      const scrollByFile = { ...state.scrollByFile };
      for (const tab of removed) delete scrollByFile[pathKey(tab.path)];
      return {
        roots,
        tabs,
        activeTabByRoot,
        currentRoot,
        scrollByFile,
        headings: wasActive ? [] : state.headings,
        diffOpen: wasActive ? false : state.diffOpen,
        diffOverride: wasActive ? null : state.diffOverride,
      };
    });
    const after = get();
    const activeAfter = selectActiveTab(after);
    if (activeAfter && !isTabLoaded(activeAfter)) {
      void get().ensureTabLoaded(activeAfter.id);
    }
    try {
      if (JSON.stringify(before.roots) !== JSON.stringify(after.roots)) {
        await invoke('workspace.setRoots', { roots: after.roots });
      }
      if (pathKey(before.currentRoot ?? '') !== pathKey(after.currentRoot ?? '')) {
        if (after.currentRoot) await invoke('watcher.watchRoot', { rootPath: after.currentRoot });
        else await invoke('watcher.stop');
      }
    } catch (error) {
      console.warn('delete backend sync failed', error);
    }
  },
}));

// Debounced state persistence owned by the store so UI components do not need to know about it.
useAppStore.subscribe((state) => {
  if (!state.initialized) return;
  const snapshot = buildPersisted(state);
  const signature = JSON.stringify(snapshot);
  if (signature === lastPersistSignature) return;
  if (persistTimer !== null) window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    const current = buildPersisted(useAppStore.getState());
    const currentSignature = JSON.stringify(current);
    if (currentSignature === lastPersistSignature) return;
    lastPersistSignature = currentSignature;
    void invoke('state.save', { state: current }).catch((error) => {
      console.warn('state.save failed', error);
    });
  }, PERSIST_DEBOUNCE);
});

export async function flushPersistedState(): Promise<void> {
  const state = useAppStore.getState();
  if (!state.initialized) return;
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  const snapshot = buildPersisted(state);
  const signature = JSON.stringify(snapshot);
  if (signature === lastPersistSignature) return;
  lastPersistSignature = signature;
  try {
    await invoke('state.save', { state: snapshot });
  } catch (error) {
    console.warn('state.save failed during flush', error);
  }
}

/**
 * Installs host-pushed event handlers exactly once. Called from main.tsx.
 */
export function installHostEventListeners(): void {
  onHostEvent<FsChangedPayload>('fs:changed', (payload) => {
    void useAppStore.getState().handleFsChanged(payload);
  });
  onHostEvent<{ paths: string[] }>('app:openPaths', (payload) => {
    void useAppStore.getState().handleOpenPaths(payload?.paths ?? []);
  });
  onHostEvent('app:closeRequested', () => {
    window.dispatchEvent(new CustomEvent('mdr:close-requested'));
  });
}

export type { Encoding, FileNode, Heading, Theme, ViewMode };
