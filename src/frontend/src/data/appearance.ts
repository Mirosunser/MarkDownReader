import type {
  AppearanceSettings,
  BackgroundSource,
  DefaultViewMode,
  FontFamilyMono,
  FontFamilyUi,
  SettingsCategory,
  StylePreset,
  Theme,
  ThemeMode,
  ViewMode,
} from '../types';

export interface SchemeVariant {
  text: string;
  textStrong: string;
  accent: string;
  accent2: string;
  onAccent: string;
}

export interface ColorScheme {
  id: string;
  name: string;
  lightName: string;
  dark: SchemeVariant;
  light: SchemeVariant;
}

/**
 * Clean-room Aqua liquid-glass palette definitions. Every scheme supplies a dark and
 * light/sepia variant; the card is illustrative, the chosen pair drives CSS variables.
 */
export const COLOR_SCHEMES: ColorScheme[] = [
  {
    id: 'mist-peach',
    name: '云雾白 · 蜜橙',
    lightName: '墨黑 · 朱橙',
    dark: { text: '#EBECEE', textStrong: '#FFFFFF', accent: '#FFA26B', accent2: '#FF7F73', onAccent: '#1B120D' },
    light: { text: '#1E1A17', textStrong: '#0F0C0A', accent: '#D85C2A', accent2: '#F08A4B', onAccent: '#FFFFFF' },
  },
  {
    id: 'moon-gold',
    name: '冷月白 · 暖金',
    lightName: '黛墨 · 琥珀',
    dark: { text: '#E8EEF7', textStrong: '#FFFFFF', accent: '#F5C76B', accent2: '#E7A34A', onAccent: '#1B160C' },
    light: { text: '#1E2430', textStrong: '#101620', accent: '#B37A16', accent2: '#D59A33', onAccent: '#FFFFFF' },
  },
  {
    id: 'ivory-blue',
    name: '象牙白 · 雾蓝',
    lightName: '灰石 · 湖蓝',
    dark: { text: '#F2EFE9', textStrong: '#FFFFFF', accent: '#6E9BE8', accent2: '#4A7FD9', onAccent: '#07111F' },
    light: { text: '#2A2D31', textStrong: '#17191C', accent: '#3D74C9', accent2: '#2F6FE0', onAccent: '#FFFFFF' },
  },
  {
    id: 'rose-ice',
    name: '玫瑰白 · 冰蓝',
    lightName: '深梅 · 冰青',
    dark: { text: '#F3ECEF', textStrong: '#FFFFFF', accent: '#7FD2F0', accent2: '#57B6DF', onAccent: '#0C1820' },
    light: { text: '#3A2231', textStrong: '#22121E', accent: '#2A8DAD', accent2: '#5BB7D7', onAccent: '#FFFFFF' },
  },
  {
    id: 'mint-pink',
    name: '薄荷白 · 浅粉',
    lightName: '松墨 · 樱粉',
    dark: { text: '#E9F3EF', textStrong: '#FFFFFF', accent: '#F09AC2', accent2: '#E277A4', onAccent: '#1F0D16' },
    light: { text: '#1E302B', textStrong: '#10201C', accent: '#C9588B', accent2: '#E27CA7', onAccent: '#FFFFFF' },
  },
  {
    id: 'rice-cyan',
    name: '暖米白 · 天青',
    lightName: '茶墨 · 天青',
    dark: { text: '#F0ECE1', textStrong: '#FFFFFF', accent: '#4DCFD4', accent2: '#2FA7B4', onAccent: '#071B1E' },
    light: { text: '#2E2A20', textStrong: '#1B1811', accent: '#168E96', accent2: '#33B6BA', onAccent: '#FFFFFF' },
  },
  {
    id: 'lab-teal',
    name: '极夜白 · 实验室青',
    lightName: '墨蓝 · 青绿',
    dark: { text: '#F2F8FC', textStrong: '#FFFFFF', accent: '#35E0C8', accent2: '#3D8BFF', onAccent: '#06131F' },
    light: { text: '#132A3A', textStrong: '#081A26', accent: '#0F8C83', accent2: '#0FA394', onAccent: '#FFFFFF' },
  },
  {
    id: 'sage-olive',
    name: '米绢 · 橄榄绿',
    lightName: '深褐 · 橄榄',
    dark: { text: '#E8E2CE', textStrong: '#FFF8E7', accent: '#8FAF3E', accent2: '#6F8F32', onAccent: '#101508' },
    light: { text: '#2F2A1E', textStrong: '#1B1710', accent: '#6B8A2A', accent2: '#8FAF3E', onAccent: '#FFFFFF' },
  },
];

export const UI_FONTS: Array<{ id: FontFamilyUi; label: string; stack: string }> = [
  { id: 'default', label: '系统默认（微软雅黑 / Segoe UI）', stack: "'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif" },
  { id: 'yahei', label: '微软雅黑', stack: "'Microsoft YaHei', 'Microsoft YaHei UI', 'Segoe UI', sans-serif" },
  { id: 'dengxian', label: '等线', stack: "'DengXian', 'Microsoft YaHei', 'Segoe UI', sans-serif" },
  { id: 'pingfang', label: '苹方 / 系统中文', stack: "'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif" },
  { id: 'system', label: '系统 UI 字体', stack: 'system-ui, -apple-system, sans-serif' },
];

export const MONO_FONTS: Array<{ id: FontFamilyMono; label: string; stack: string }> = [
  { id: 'default', label: '默认等宽（Consolas / Cascadia）', stack: "Consolas, 'Cascadia Mono', 'Courier New', monospace" },
  { id: 'cascadia', label: 'Cascadia Code', stack: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace" },
  { id: 'consolas', label: 'Consolas', stack: "Consolas, 'Courier New', monospace" },
  { id: 'jetbrains', label: 'JetBrains Mono（若已安装）', stack: "'JetBrains Mono', Consolas, monospace" },
];

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  stylePreset: 'aqua',
  themeMode: 'dark',
  colorSchemeId: 'mist-peach',
  glassEnabled: true,
  glassBlurPx: 20,
  glassFrostPct: 14,
  glassBrightnessPct: 0,
  popupOpacityPct: 68,
  popupBlurPx: 20,
  bgSource: 'fluid',
  fluidHueDeg: 215,
  fluidSaturationPct: 38,
  fluidAnimated: true,
  selectedWallpaperId: null,
  wallpaperBlurPx: 0,
  wallpaperFrostPct: 0,
  videoBlurPx: 6,
  videoBrightnessPct: 45,
  bgBrightnessPct: 0,
  textHaloEnabled: true,
  fontFamilyUi: 'default',
  fontFamilyMono: 'default',
  contentFontSize: 16,
  codeFontSize: 13,
  lineHeight: 1.72,
  contentMaxWidth: 860,
  capsuleMotionEnabled: true,
  ambientBreathEnabled: false,
  hoverGlowEnabled: true,
  defaultViewMode: 'read',
  autoReloadExternal: true,
};

const THEMES: Theme[] = ['dark', 'light', 'sepia'];
const THEME_MODES: ThemeMode[] = ['dark', 'light', 'sepia', 'system'];
const STYLE_PRESETS: StylePreset[] = ['aqua', 'lab'];
const BG_SOURCES: BackgroundSource[] = ['fluid', 'image', 'video'];
const DEFAULT_VIEWS: DefaultViewMode[] = ['read', 'split', 'source'];
const UI_FONT_IDS = UI_FONTS.map((item) => item.id);
const MONO_FONT_IDS = MONO_FONTS.map((item) => item.id);

function clampStep(value: number, min: number, max: number, step: number, fallback: number): number {
  const numeric = Number.isFinite(value) ? value : fallback;
  const rounded = Math.round(Math.min(max, Math.max(min, numeric)) / step) * step;
  const precision = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  return Number(rounded.toFixed(precision));
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function normalizeAppearance(input: Partial<AppearanceSettings> | null | undefined): AppearanceSettings {
  const d = DEFAULT_APPEARANCE;
  const raw = (input ?? {}) as Partial<AppearanceSettings>;
  const maxWidthValue = typeof raw.contentMaxWidth === 'number' && Number.isFinite(raw.contentMaxWidth)
    ? raw.contentMaxWidth
    : d.contentMaxWidth;
  return {
    stylePreset: pick(raw.stylePreset, STYLE_PRESETS, d.stylePreset),
    themeMode: pick(raw.themeMode, THEME_MODES, d.themeMode),
    colorSchemeId: COLOR_SCHEMES.some((item) => item.id === raw.colorSchemeId) ? raw.colorSchemeId as string : d.colorSchemeId,
    glassEnabled: bool(raw.glassEnabled, d.glassEnabled),
    glassBlurPx: clampStep(Number(raw.glassBlurPx ?? d.glassBlurPx), 0, 40, 0.5, d.glassBlurPx),
    glassFrostPct: clampStep(Number(raw.glassFrostPct ?? d.glassFrostPct), 0, 100, 1, d.glassFrostPct),
    glassBrightnessPct: clampStep(Number(raw.glassBrightnessPct ?? d.glassBrightnessPct), -100, 100, 1, d.glassBrightnessPct),
    popupOpacityPct: clampStep(Number(raw.popupOpacityPct ?? d.popupOpacityPct), 20, 100, 1, d.popupOpacityPct),
    popupBlurPx: clampStep(Number(raw.popupBlurPx ?? d.popupBlurPx), 0, 40, 0.5, d.popupBlurPx),
    bgSource: pick(raw.bgSource, BG_SOURCES, d.bgSource),
    fluidHueDeg: clampStep(Number(raw.fluidHueDeg ?? d.fluidHueDeg), 0, 360, 1, d.fluidHueDeg),
    fluidSaturationPct: clampStep(Number(raw.fluidSaturationPct ?? d.fluidSaturationPct), 0, 100, 1, d.fluidSaturationPct),
    fluidAnimated: bool(raw.fluidAnimated, d.fluidAnimated),
    selectedWallpaperId: typeof raw.selectedWallpaperId === 'string' && raw.selectedWallpaperId ? raw.selectedWallpaperId : null,
    wallpaperBlurPx: clampStep(Number(raw.wallpaperBlurPx ?? d.wallpaperBlurPx), 0, 40, 0.5, d.wallpaperBlurPx),
    wallpaperFrostPct: clampStep(Number(raw.wallpaperFrostPct ?? d.wallpaperFrostPct), 0, 100, 1, d.wallpaperFrostPct),
    videoBlurPx: clampStep(Number(raw.videoBlurPx ?? d.videoBlurPx), 0, 40, 0.5, d.videoBlurPx),
    videoBrightnessPct: clampStep(Number(raw.videoBrightnessPct ?? d.videoBrightnessPct), 0, 100, 1, d.videoBrightnessPct),
    bgBrightnessPct: clampStep(Number(raw.bgBrightnessPct ?? d.bgBrightnessPct), -100, 100, 1, d.bgBrightnessPct),
    textHaloEnabled: bool(raw.textHaloEnabled, d.textHaloEnabled),
    fontFamilyUi: pick(raw.fontFamilyUi, UI_FONT_IDS, d.fontFamilyUi),
    fontFamilyMono: pick(raw.fontFamilyMono, MONO_FONT_IDS, d.fontFamilyMono),
    contentFontSize: clampStep(Number(raw.contentFontSize ?? d.contentFontSize), 12, 24, 1, d.contentFontSize),
    codeFontSize: clampStep(Number(raw.codeFontSize ?? d.codeFontSize), 11, 20, 1, d.codeFontSize),
    // The product default (1.72) is deliberately not on the 0.05 slider lattice.
    // Preserve it exactly so a fresh install is not reported as "1 changed setting".
    lineHeight:
      Math.abs(Number(raw.lineHeight ?? d.lineHeight) - d.lineHeight) < 1e-9
        ? d.lineHeight
        : clampStep(Number(raw.lineHeight ?? d.lineHeight), 1.2, 2.2, 0.05, d.lineHeight),
    contentMaxWidth:
      maxWidthValue === 0
        ? 0
        : clampStep(Number.isFinite(maxWidthValue) ? maxWidthValue : d.contentMaxWidth, 640, 1200, 10, d.contentMaxWidth),
    capsuleMotionEnabled: bool(raw.capsuleMotionEnabled, d.capsuleMotionEnabled),
    ambientBreathEnabled: bool(raw.ambientBreathEnabled, d.ambientBreathEnabled),
    hoverGlowEnabled: bool(raw.hoverGlowEnabled, d.hoverGlowEnabled),
    defaultViewMode: pick(raw.defaultViewMode, DEFAULT_VIEWS, d.defaultViewMode),
    autoReloadExternal: bool(raw.autoReloadExternal, d.autoReloadExternal),
  };
}

export function migrateAppearance(
  rawAppearance: unknown,
  legacy?: { theme?: unknown; glassEnabled?: unknown; contentFontSize?: unknown; fontSize?: unknown },
): AppearanceSettings {
  if (rawAppearance && typeof rawAppearance === 'object') {
    return normalizeAppearance(rawAppearance as Partial<AppearanceSettings>);
  }
  const base: Partial<AppearanceSettings> = {};
  if (typeof legacy?.theme === 'string' && THEMES.includes(legacy.theme as Theme)) {
    base.themeMode = legacy.theme as ThemeMode;
  }
  if (typeof legacy?.glassEnabled === 'boolean') base.glassEnabled = legacy.glassEnabled;
  const legacySize = legacy?.contentFontSize ?? legacy?.fontSize;
  if (typeof legacySize === 'number' && Number.isFinite(legacySize)) base.contentFontSize = legacySize;
  return normalizeAppearance(base);
}

export function resolveTheme(themeMode: ThemeMode, systemTheme: Theme): Theme {
  if (themeMode === 'system') return systemTheme === 'light' ? 'light' : 'dark';
  return themeMode;
}

export function schemeFor(id: string): ColorScheme {
  return COLOR_SCHEMES.find((item) => item.id === id) ?? COLOR_SCHEMES[0];
}

export function schemeVariant(scheme: ColorScheme, theme: Theme): SchemeVariant {
  return theme === 'dark' ? scheme.dark : scheme.light;
}

export function mapDefaultViewMode(mode: DefaultViewMode): ViewMode {
  return mode === 'read' ? 'reader' : mode;
}

export const SETTINGS_CATEGORIES: Array<{ id: SettingsCategory; label: string; en: string; description: string }> = [
  { id: 'appearance', label: '外观与配色', en: 'APPEARANCE', description: '选择玻璃质感、明暗模式与正文字色 / 强调色双色方案。' },
  { id: 'glass', label: '玻璃与弹层', en: 'GLASS & POPUPS', description: '独立调节主窗口的模糊、磨砂、亮度，以及弹层的不透明度与模糊。' },
  { id: 'background', label: '背景与壁纸', en: 'BACKGROUND', description: '流体、图片或视频背景；所有素材仅存储在本地，离线可用。' },
  { id: 'typography', label: '字体与排版', en: 'TYPOGRAPHY', description: '界面与代码字体、正文字号、行高和阅读宽度。' },
  { id: 'reading', label: '阅读与编辑', en: 'READING', description: '默认视图、文件过滤、外部改动与标题栏同步选项。' },
  { id: 'motion', label: '动效与装饰', en: 'MOTION', description: '胶囊过渡、静态/呼吸环境光晕与悬停微高光。' },
];

export const APPEARANCE_KEYS = Object.keys(DEFAULT_APPEARANCE) as Array<keyof AppearanceSettings>;

/** Human friendly labels used by "已修改 N 项" details if needed. */
export const APPEARANCE_LABELS: Record<keyof AppearanceSettings, string> = {
  stylePreset: '风格预设',
  themeMode: '外观模式',
  colorSchemeId: '双色配色方案',
  glassEnabled: '毛玻璃',
  glassBlurPx: '玻璃模糊度',
  glassFrostPct: '磨砂度',
  glassBrightnessPct: '玻璃亮度',
  popupOpacityPct: '弹层不透明度',
  popupBlurPx: '弹层模糊度',
  bgSource: '背景来源',
  fluidHueDeg: '流体色调',
  fluidSaturationPct: '流体浓度',
  fluidAnimated: '流体波动',
  selectedWallpaperId: '选中壁纸',
  wallpaperBlurPx: '壁纸模糊度',
  wallpaperFrostPct: '壁纸磨砂度',
  videoBlurPx: '视频模糊度',
  videoBrightnessPct: '视频亮度',
  bgBrightnessPct: '背景亮度',
  textHaloEnabled: '壁纸文字描边',
  fontFamilyUi: '界面字体',
  fontFamilyMono: '代码字体',
  contentFontSize: '正文字号',
  codeFontSize: '代码字号',
  lineHeight: '正文行高',
  contentMaxWidth: '正文最大宽度',
  capsuleMotionEnabled: '胶囊过渡动效',
  ambientBreathEnabled: '环境光晕呼吸',
  hoverGlowEnabled: '悬停微高光',
  defaultViewMode: '默认打开模式',
  autoReloadExternal: '外部改动自动热重载',
};

function alphaMix(color: string, percent: number): string {
  const p = Math.max(0, Math.min(100, percent));
  return `color-mix(in srgb, ${color} ${p.toFixed(2)}%, transparent)`;
}

/**
 * Push every live-tunable appearance value to CSS custom properties / data attributes.
 * No React re-render is needed for visual changes beyond the caller's own state update.
 */
export function applyAppearanceDom(
  appearance: AppearanceSettings,
  theme: Theme,
  acrylicEnabled: boolean,
): void {
  const root = document.documentElement;
  const style = root.style;
  const scheme = schemeFor(appearance.colorSchemeId);
  const variant = schemeVariant(scheme, theme);
  const isAqua = appearance.stylePreset === 'aqua';
  const dark = theme === 'dark';

  root.dataset.theme = theme;
  root.dataset.style = appearance.stylePreset;
  root.dataset.glass = appearance.glassEnabled ? (acrylicEnabled ? 'on' : 'fallback') : 'off';
  root.dataset.bgSource = appearance.bgSource;
  root.dataset.textHalo = appearance.textHaloEnabled ? 'true' : 'false';
  root.dataset.fluidAnimated = appearance.fluidAnimated ? 'true' : 'false';
  root.dataset.capsuleMotion = appearance.capsuleMotionEnabled ? 'true' : 'false';
  root.dataset.ambientBreath = appearance.ambientBreathEnabled ? 'true' : 'false';
  root.dataset.hoverGlow = appearance.hoverGlowEnabled ? 'true' : 'false';

  const uiFont = UI_FONTS.find((item) => item.id === appearance.fontFamilyUi) ?? UI_FONTS[0];
  const monoFont = MONO_FONTS.find((item) => item.id === appearance.fontFamilyMono) ?? MONO_FONTS[0];
  style.setProperty('--font-ui', uiFont.stack);
  style.setProperty('--font-mono', monoFont.stack);
  style.setProperty('--pl-font-ui', uiFont.stack);
  style.setProperty('--pl-font-mono', monoFont.stack);
  style.setProperty('--content-font-size', `${appearance.contentFontSize}px`);
  style.setProperty('--code-font-size', `${appearance.codeFontSize}px`);
  style.setProperty('--body-line-height', String(appearance.lineHeight));
  style.setProperty('--content-max-width', appearance.contentMaxWidth === 0 ? 'none' : `${appearance.contentMaxWidth}px`);

  // Scheme drives text and accent roles everywhere; style presets only change surface/shape.
  style.setProperty('--app-text', variant.text);
  style.setProperty('--app-text-strong', variant.textStrong);
  style.setProperty('--app-accent', variant.accent);
  style.setProperty('--app-accent-2', variant.accent2);
  style.setProperty('--app-on-accent', variant.onAccent);
  style.setProperty('--pl-head', variant.text);
  style.setProperty('--pl-head-strong', variant.textStrong);
  style.setProperty('--pl-mono', variant.text);
  style.setProperty('--pl-mono-soft', variant.textStrong);
  style.setProperty('--pl-blue', variant.accent);
  style.setProperty('--pl-accent-soft', variant.accent);
  style.setProperty('--pl-accent-alt', variant.accent2);
  style.setProperty('--pl-blue-hover', variant.accent2);
  style.setProperty('--pl-link', variant.accent);
  style.setProperty('--pl-on-accent', variant.onAccent);
  style.setProperty('--pl-logo-bg', variant.accent);
  style.setProperty('--pl-logo-ink', variant.onAccent);
  style.setProperty('--pl-top-active-ink', variant.accent);
  style.setProperty('--pl-select', alphaMix(variant.accent, 16));
  style.setProperty('--pl-nav-active', alphaMix(variant.accent, 14));
  style.setProperty('--pl-chip-on', alphaMix(variant.accent, 20));
  style.setProperty('--pl-hover', alphaMix(variant.text, dark ? 8 : 7));
  style.setProperty(
    '--pl-text-secondary',
    `color-mix(in srgb, ${variant.text} 78%, ${dark ? '#94A3B5' : theme === 'light' ? '#4A6074' : '#5D553D'})`,
  );

  // Background layer knobs.
  style.setProperty('--aqua-fluid-hue', String(appearance.fluidHueDeg));
  style.setProperty('--aqua-fluid-sat', `${appearance.fluidSaturationPct}%`);
  style.setProperty('--aqua-bg-brightness', String(1 + appearance.bgBrightnessPct / 100));
  style.setProperty('--aqua-wallpaper-blur', `${appearance.wallpaperBlurPx}px`);
  style.setProperty('--aqua-wallpaper-frost', `${appearance.wallpaperFrostPct}%`);
  style.setProperty('--aqua-video-blur', `${appearance.videoBlurPx}px`);
  style.setProperty('--aqua-video-brightness', String(appearance.videoBrightnessPct / 100));
  style.setProperty('--aqua-blur', `${appearance.glassBlurPx}px`);
  style.setProperty('--aqua-popup-blur', `${appearance.popupBlurPx}px`);
  style.setProperty(
    '--aqua-text-halo',
    dark
      ? '0 1px 2px rgba(0, 0, 0, 0.45), 0 0 10px rgba(0, 0, 0, 0.24)'
      : theme === 'light'
        ? '0 1px 2px rgba(255, 255, 255, 0.70), 0 0 8px rgba(255, 255, 255, 0.44)'
        : '0 1px 2px rgba(255, 250, 234, 0.68), 0 0 8px rgba(255, 250, 234, 0.35)',
  );

  const glassActive = appearance.glassEnabled && acrylicEnabled;
  const frost = appearance.glassFrostPct / 100;
  const tint = theme === 'dark' ? 0 : theme === 'light' ? 7 : 5;
  const boost = glassActive ? 0 : 55;
  const clampPct = (v: number) => Math.max(12, Math.min(98, v));
  const panel = clampPct((isAqua ? 13 + frost * 34 : 42 + frost * 35) + tint + boost);
  const main = clampPct((isAqua ? 27 + frost * 40 : 58 + frost * 34) + tint + boost);
  const bar = clampPct((isAqua ? 15 + frost * 34 : 42 + frost * 35) + tint + boost);
  const input = clampPct((isAqua ? 38 + frost * 42 : 62 + frost * 30) + tint + (glassActive ? 0 : 20));
  const popup = Math.max(20, Math.min(100, appearance.popupOpacityPct));

  style.setProperty('--panel-fill', alphaMix('var(--pl-card)', panel));
  style.setProperty('--main-fill', alphaMix('var(--pl-card)', main));
  style.setProperty('--bar-fill', alphaMix('var(--pl-top)', bar));
  style.setProperty('--input-fill', alphaMix('var(--pl-input)', input));
  style.setProperty('--popup-fill', alphaMix('var(--pl-card)', popup));

  const brightness = appearance.glassBrightnessPct;
  style.setProperty(
    '--aqua-glass-tint',
    brightness === 0
      ? 'transparent'
      : brightness > 0
        ? `rgba(255, 255, 255, ${(brightness / 100 * 0.20).toFixed(3)})`
        : `rgba(0, 8, 18, ${(Math.abs(brightness) / 100 * 0.34).toFixed(3)})`,
  );
  style.setProperty('--aqua-rim', dark
    ? 'inset 0 0 0 1px rgba(255,255,255,0.22), inset 1px 1px 0 rgba(255,255,255,0.14), inset -1px -1px 0 rgba(0,8,18,0.36), inset 0 2px 6px -3px rgba(255,255,255,0.42)'
    : theme === 'light'
      ? 'inset 0 0 0 1px rgba(255,255,255,0.82), inset 1px 1px 0 rgba(255,255,255,0.92), inset -1px -1px 0 rgba(19,45,83,0.10), inset 0 2px 8px -3px rgba(255,255,255,0.92)'
      : 'inset 0 0 0 1px rgba(255,250,234,0.75), inset 1px 1px 0 rgba(255,250,234,0.85), inset -1px -1px 0 rgba(80,62,26,0.10), inset 0 2px 6px -3px rgba(255,250,234,0.55)');
  style.setProperty('--card-border', dark ? 'rgba(158, 190, 232, 0.18)' : theme === 'light' ? 'rgba(255,255,255,0.78)' : 'rgba(255,250,234,0.72)');
  style.setProperty('--card-border-strong', dark ? 'rgba(196, 218, 244, 0.30)' : theme === 'light' ? 'rgba(255,255,255,0.94)' : 'rgba(255,250,234,0.9)');
  style.setProperty('--highlight-top', dark ? 'rgba(255,255,255,0.20)' : theme === 'light' ? 'rgba(255,255,255,0.70)' : 'rgba(255,250,234,0.62)');
  style.setProperty('--highlight-mid', dark ? 'rgba(255,255,255,0.04)' : theme === 'light' ? 'rgba(255,255,255,0.14)' : 'rgba(255,250,234,0.12)');
  style.setProperty('--aqua-center-pill', style.getPropertyValue('--pl-select') || alphaMix(variant.accent, 16));
  style.setProperty('--body-line-height', String(appearance.lineHeight));
}
