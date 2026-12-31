import type { WorkbenchLayoutState } from '../layout/workbenchLayout';

export type Theme = 'light' | 'dark' | 'sepia';
export type StylePreset = 'aqua' | 'lab';
export type ThemeMode = Theme | 'system';
export type BackgroundSource = 'fluid' | 'image' | 'video';
export type DefaultViewMode = 'read' | 'split' | 'source';
export type FontFamilyUi = 'default' | 'yahei' | 'dengxian' | 'pingfang' | 'system';
export type FontFamilyMono = 'default' | 'cascadia' | 'consolas' | 'jetbrains';
export type SettingsCategory = 'appearance' | 'glass' | 'background' | 'typography' | 'reading' | 'motion';
export type ViewMode = 'reader' | 'split' | 'source' | 'mindmap';
export type Encoding = 'utf8' | 'utf8-bom' | 'gbk';
export type Eol = 'LF' | 'CRLF';
export type SidebarTab = 'files' | 'search';
export type FileSortBy = 'name' | 'mtime' | 'type';
export type FileSortOrder = 'asc' | 'desc';

export interface FileNode {
  name: string;
  path: string;
  isDirectory: boolean;
  children?: FileNode[] | null;
  size?: number | null;
  mtimeMs?: number | null;
}

export interface ReadFileResult {
  path: string;
  content: string;
  encoding: Encoding;
  eol: Eol;
  size: number;
  mtimeMs: number;
  sha256: string;
}

export interface WriteFileResult {
  path: string;
  sha256: string;
  size: number;
  mtimeMs: number;
  encoding: Encoding;
  eol: Eol;
}

export interface SearchHit {
  path: string;
  relativePath: string;
  rootPath?: string;
  line: number;
  column: number;
  lineText: string;
  preview?: string;
}

export interface SearchResult {
  hits: SearchHit[];
  truncated: boolean;
  filesScanned: number;
}

export interface Heading {
  id: string;
  text: string;
  level: number;
}

export interface RenderedMarkdown {
  html: string;
  headings: Heading[];
}

export type MarkdownBlockKind =
  | 'frontmatter'
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'blockquote'
  | 'alert'
  | 'table'
  | 'code'
  | 'mermaid'
  | 'math'
  | 'hr'
  | 'footnote'
  | 'meta';

export interface RenderedBlock {
  key: string;
  kind: MarkdownBlockKind;
  startLine: number;
  endLine: number;
  source: string;
  html: string;
  readonly?: boolean;
}

export interface RenderedMarkdownBlocks {
  blocks: RenderedBlock[];
  headings: Heading[];
}

export type SplitLayout = 'parallel' | 'continuous';

export interface InitialPath {
  path: string;
  isDirectory: boolean;
}

export interface AppInitResult {
  initialPaths: InitialPath[];
  state: Record<string, unknown> | null;
  appVersion?: string;
  /** Whether the host could activate system Acrylic for the current glass setting. */
  acrylicEnabled?: boolean;
  /** Current Windows app theme (AppsUseLightTheme), used by the "system" appearance mode. */
  systemTheme?: Theme;
  /** First-screen files prewarmed by the host; older hosts omit this field. */
  preloadedFiles?: ReadFileResult[];
  /** Wallpaper list prewarmed only when the persisted appearance uses a custom background. */
  wallpapers?: WallpaperItem[] | null;
  /** Normalized theme currently applied by the native host. */
  hostTheme?: Theme;
}

export interface AppearanceSettings {
  stylePreset: StylePreset;
  themeMode: ThemeMode;
  colorSchemeId: string;
  glassEnabled: boolean;
  glassBlurPx: number;
  glassFrostPct: number;
  glassBrightnessPct: number;
  popupOpacityPct: number;
  popupBlurPx: number;
  bgSource: BackgroundSource;
  fluidHueDeg: number;
  fluidSaturationPct: number;
  fluidAnimated: boolean;
  selectedWallpaperId: string | null;
  wallpaperBlurPx: number;
  wallpaperFrostPct: number;
  videoBlurPx: number;
  videoBrightnessPct: number;
  bgBrightnessPct: number;
  textHaloEnabled: boolean;
  fontFamilyUi: FontFamilyUi;
  fontFamilyMono: FontFamilyMono;
  contentFontSize: number;
  codeFontSize: number;
  lineHeight: number;
  contentMaxWidth: number;
  capsuleMotionEnabled: boolean;
  ambientBreathEnabled: boolean;
  hoverGlowEnabled: boolean;
  defaultViewMode: DefaultViewMode;
  autoReloadExternal: boolean;
}

export interface WallpaperItem {
  id: string;
  kind: 'image' | 'video';
  name: string;
  fileName: string;
  ext: string;
  size: number;
  createdAt: string;
  posterFileName?: string | null;
}

export interface FsChangedPayload {
  kind: 'created' | 'changed' | 'deleted' | 'renamed' | 'rescan';
  path: string;
  oldPath?: string;
  exists?: boolean;
  isDirectory?: boolean;
  sha256?: string | null;
  size?: number | null;
  mtimeMs?: number | null;
}

export type UpdateNoticeKind = 'updated' | 'conflict' | 'deleted' | 'error';

export interface UpdateNotice {
  kind: UpdateNoticeKind;
  added: number;
  removed: number;
  /** Number of external reload rounds merged into this unread update batch. */
  count?: number;
  message?: string;
  /** Optional alternative diff shown by the "查看 Diff" action on conflict. */
  diffBefore?: string;
  diffAfter?: string;
  diffBeforeLabel?: string;
  diffAfterLabel?: string;
}

export interface PendingExternal {
  content: string;
  sha256: string;
  size: number;
  mtimeMs: number;
  encoding: Encoding;
  eol: Eol;
}

export interface Tab {
  id: string;
  path: string;
  rootPath: string;
  name: string;
  content: string;
  savedContent: string;
  encoding: Encoding;
  eol: Eol;
  sha256: string;
  size: number;
  mtimeMs: number;
  prevSnapshot: string | null;
  /** Whether the current unread external-update batch is still accumulating. */
  externalBatchActive: boolean;
  /** Content immediately before the latest external step (for "last step" diff). */
  lastStepSnapshot: string | null;
  /** Number of external reload rounds in the current batch (0 when inactive). */
  externalUpdateCount: number;
  pendingExternal?: PendingExternal | null;
  notice?: UpdateNotice | null;
  missing?: boolean;
  /** False for a metadata-only placeholder restored at startup; omitted/true means hydrated. */
  loaded?: boolean;
  /** True while ensureTabLoaded is reading a placeholder from disk. */
  loading?: boolean;
  savedAt?: number;
}

export interface DiffOverride {
  before: string;
  after: string;
  beforeLabel: string;
  afterLabel: string;
}

export interface ToastMessage {
  id: number;
  message: string;
  type: 'info' | 'success' | 'error';
}

export interface RevealRequest {
  path: string;
  line?: number;
  column?: number;
  query?: string;
  caseSensitive?: boolean;
  nonce: number;
}

export interface PersistedStateV1 {
  version: 1;
  roots: string[];
  currentRoot: string | null;
  tabs: Array<{ id?: string; path: string; rootPath: string }>;
  activeTabByRoot: Record<string, string>;
  theme: Theme;
  glassEnabled: boolean;
  appearance: AppearanceSettings;
  viewMode: ViewMode;
  sidebarWidth: number;
  sidebarOpen: boolean;
  outlineOpen: boolean;
  fontSize: number;
  onlyMarkdown: boolean;
  fileSortBy?: FileSortBy;
  fileSortOrder?: FileSortOrder;
  scrollByFile: Record<string, number>;
  /** Modular free-layout tree + floating rects (scheme C). Older state files omit it. */
  workbenchLayout?: WorkbenchLayoutState;
}
