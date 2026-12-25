import { useEffect, useMemo } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  Clock,
  Coffee,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Monitor,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash,
  Type,
} from 'lucide-react';
import {
  APPEARANCE_KEYS,
  COLOR_SCHEMES,
  DEFAULT_APPEARANCE,
  MONO_FONTS,
  SETTINGS_CATEGORIES,
  UI_FONTS,
  schemeFor,
  schemeVariant,
} from '../data/appearance';
import { useAppStore } from '../state/useAppStore';
import type {
  AppearanceSettings,
  BackgroundSource,
  FontFamilyMono,
  FontFamilyUi,
  SettingsCategory,
  StylePreset,
  Theme,
  ThemeMode,
  ViewMode,
  WallpaperItem,
} from '../types';
import { SettingsSlider } from './SettingsSlider';

const CATEGORY_ICONS: Record<SettingsCategory, typeof Palette> = {
  appearance: Palette,
  glass: Layers,
  background: ImageIcon,
  typography: Type,
  reading: BookOpen,
  motion: Sparkles,
};

interface SettingsSegmentedProps {
  label?: string;
  value: string;
  options: Array<{ value: string; label: string; icon?: ReactNode }>;
  onChange: (value: string) => void;
}

function SettingsSegmented({ label, value, options, onChange }: SettingsSegmentedProps) {
  return (
    <div className="settings-segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={value === option.value ? 'active' : ''}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  );
}

interface SettingsToggleProps {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

function SettingsToggle({ label, hint, checked, onChange, disabled = false }: SettingsToggleProps) {
  return (
    <div className={`settings-toggle-row${disabled ? ' disabled' : ''}`}>
      <div className="settings-toggle-copy">
        <span className="settings-row-title">{label}</span>
        {hint && <span className="settings-row-hint">{hint}</span>}
      </div>
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        disabled={disabled}
        className={`settings-toggle${checked ? ' on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span />
      </button>
    </div>
  );
}

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

function wallpaperUrl(item: WallpaperItem): string {
  return `https://local-media.invalid/wallpaper?id=${encodeURIComponent(item.id)}`;
}

function Thumbnail({ item }: { item: WallpaperItem }) {
  if (item.kind === 'image') {
    return <img src={wallpaperUrl(item)} alt={item.name} loading="lazy" draggable={false} />;
  }
  return (
    <div className="wallpaper-video-thumb">
      <video src={wallpaperUrl(item)} muted playsInline preload="metadata" />
      <span className="wallpaper-play-badge"><Film size={16} /></span>
    </div>
  );
}

export function SettingsView() {
  const appearance = useAppStore((state) => state.appearance);
  const theme = useAppStore((state) => state.theme);
  const systemTheme = useAppStore((state) => state.systemTheme);
  const acrylicEnabled = useAppStore((state) => state.acrylicEnabled);
  const category = useAppStore((state) => state.settingsCategory);
  const wallpapers = useAppStore((state) => state.wallpapers);
  const onlyMarkdown = useAppStore((state) => state.onlyMarkdown);
  const updateAppearance = useAppStore((state) => state.updateAppearance);
  const setGlassEnabled = useAppStore((state) => state.setGlassEnabled);
  const resetAppearance = useAppStore((state) => state.resetAppearance);
  const setSettingsCategory = useAppStore((state) => state.setSettingsCategory);
  const closeSettings = useAppStore((state) => state.closeSettings);
  const setOnlyMarkdown = useAppStore((state) => state.setOnlyMarkdown);
  const importWallpaper = useAppStore((state) => state.importWallpaper);
  const deleteWallpaper = useAppStore((state) => state.deleteWallpaper);
  const refreshWallpapers = useAppStore((state) => state.refreshWallpapers);

  const categoryMeta = SETTINGS_CATEGORIES.find((item) => item.id === category) ?? SETTINGS_CATEGORIES[0];
  const scheme = schemeFor(appearance.colorSchemeId);
  const variant = schemeVariant(scheme, theme);
  const changedCount = useMemo(
    () => APPEARANCE_KEYS.reduce((count, key) => (appearance[key] !== DEFAULT_APPEARANCE[key] ? count + 1 : count), 0),
    [appearance],
  );
  const images = wallpapers.filter((item) => item.kind === 'image');
  const videos = wallpapers.filter((item) => item.kind === 'video');
  const update = (patch: Partial<AppearanceSettings>) => {
    void updateAppearance(patch);
  };

  useEffect(() => {
    void refreshWallpapers();
  }, [refreshWallpapers]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeSettings();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [closeSettings]);

  function renderAppearance() {
    const modes: Array<{ value: ThemeMode; label: string; icon: ReactNode }> = [
      { value: 'dark', label: '深色', icon: <Moon size={14} /> },
      { value: 'light', label: '浅色', icon: <Sun size={14} /> },
      { value: 'sepia', label: '护眼', icon: <Coffee size={14} /> },
      { value: 'system', label: '跟随系统', icon: <Monitor size={14} /> },
    ];
    return (
      <>
        <div className="settings-card">
          <div className="settings-card-heading">
            <div>
              <span className="eyebrow">STYLE PRESET</span>
              <h3>风格预设</h3>
            </div>
          </div>
          <div className="settings-row-inline">
            <div className="settings-row-copy">
              <span className="settings-row-title">玻璃质感语言</span>
              <span className="settings-row-hint">Aqua 低雾度液态玻璃为默认；也可随时切回 Protocol Lab 实验室玻璃。</span>
            </div>
            <SettingsSegmented
              label="风格预设"
              value={appearance.stylePreset}
              options={[
                { value: 'aqua', label: 'Aqua 液态玻璃' },
                { value: 'lab', label: 'Lab 实验室玻璃' },
              ]}
              onChange={(value) => update({ stylePreset: value as StylePreset })}
            />
          </div>
          <div className="settings-row-inline">
            <div className="settings-row-copy">
              <span className="settings-row-title">外观模式</span>
              <span className="settings-row-hint">
                {appearance.themeMode === 'system'
                  ? `跟随系统当前解析为${systemTheme === 'light' ? '浅色 Day' : '深色 Night'}。`
                  : '深色 Night / 浅色 Day / 护眼 EyeCare，切换后所有面板与标题栏实时同步。'}
              </span>
            </div>
            <SettingsSegmented
              label="外观模式"
              value={appearance.themeMode}
              options={modes}
              onChange={(value) => update({ themeMode: value as ThemeMode })}
            />
          </div>
        </div>

        <div className="settings-card">
          <div className="settings-card-heading">
            <div>
              <span className="eyebrow">TWO-TONE COLOR SCHEMES</span>
              <h3>正文字色 · 强调色</h3>
            </div>
            <div className="scheme-legend">
              <span><i style={{ background: variant.text }} />正文</span>
              <span><i style={{ background: variant.accent }} />强调</span>
            </div>
          </div>
          <div className="settings-row-hint scheme-intro">
            每套方案提供深色与浅色 / 护眼适配；当前模式使用「{theme === 'dark' ? scheme.name : scheme.lightName}」。
          </div>
          <div className="scheme-grid" role="radiogroup" aria-label="双色配色方案">
            {COLOR_SCHEMES.map((item) => {
              const swatch = schemeVariant(item, theme);
              const selected = item.id === appearance.colorSchemeId;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`scheme-card${selected ? ' active' : ''}`}
                  style={{
                    '--scheme-text': swatch.text,
                    '--scheme-accent': swatch.accent,
                    '--scheme-accent-2': swatch.accent2,
                  } as CSSProperties}
                  onClick={() => update({ colorSchemeId: item.id })}
                >
                  <span className="scheme-preview">
                    <span className="scheme-aa" style={{ color: swatch.text }}>Aa</span>
                    <span className="scheme-aa accent" style={{ color: swatch.accent }}>Aa</span>
                  </span>
                  <span className="scheme-name">{theme === 'dark' ? item.name : item.lightName}</span>
                  <span className="scheme-dots">
                    <i style={{ background: swatch.text }} />
                    <i style={{ background: swatch.accent }} />
                  </span>
                  {selected && <span className="scheme-check"><Check size={12} /></span>}
                </button>
              );
            })}
          </div>
        </div>
      </>
    );
  }

  function renderGlass() {
    return (
      <>
        <div className="settings-glass-preview" aria-label="玻璃效果实时预览">
          <div className="settings-preview-copy">
            <span className="eyebrow">LIVE GLASS PREVIEW</span>
            <strong>通透，但不牺牲阅读</strong>
            <p>拖动滑块时，这项预览与整个应用会同步变化。只有容器外壳透光，正文与控件保持清晰。</p>
          </div>
          <div className="settings-preview-chip"><Sparkles size={14} />实时生效</div>
        </div>
        <div className="settings-card">
          <div className="settings-card-heading">
            <div>
              <span className="eyebrow">GLASS SURFACES</span>
              <h3>玻璃质感</h3>
            </div>
            <span className="settings-live-note">{acrylicEnabled ? '系统 Acrylic 已启用' : '实色光晕回退中'}</span>
          </div>
          <SettingsSlider label="玻璃模糊度" hint="窗口与卡片背后的景深模糊" value={appearance.glassBlurPx} defaultValue={DEFAULT_APPEARANCE.glassBlurPx} min={0} max={40} step={0.5} unit="px" onChange={(value) => update({ glassBlurPx: value })} />
          <SettingsSlider label="磨砂度" hint="数值越高，玻璃越厚实、对背景的遮挡越强" value={appearance.glassFrostPct} defaultValue={DEFAULT_APPEARANCE.glassFrostPct} min={0} max={100} step={1} unit="%" onChange={(value) => update({ glassFrostPct: value })} />
          <SettingsSlider label="玻璃亮度" hint="微调整体玻璃面板的明暗" value={appearance.glassBrightnessPct} defaultValue={DEFAULT_APPEARANCE.glassBrightnessPct} min={-100} max={100} step={1} unit="%" onChange={(value) => update({ glassBrightnessPct: value })} />
        </div>
        <div className="settings-card">
          <div className="settings-card-heading">
            <div>
              <span className="eyebrow">POPUP LAYERS</span>
              <h3>独立弹层</h3>
            </div>
          </div>
          <SettingsSlider label="弹层不透明度" hint="菜单、对话框、QuickOpen 与根目录弹层的独立不透明度" value={appearance.popupOpacityPct} defaultValue={DEFAULT_APPEARANCE.popupOpacityPct} min={20} max={100} step={1} unit="%" onChange={(value) => update({ popupOpacityPct: value })} />
          <SettingsSlider label="弹层模糊度" hint="只影响独立弹层，不会让清晰正文发虚" value={appearance.popupBlurPx} defaultValue={DEFAULT_APPEARANCE.popupBlurPx} min={0} max={40} step={0.5} unit="px" onChange={(value) => update({ popupBlurPx: value })} />
        </div>
      </>
    );
  }

  function renderWallpaperCard(item: WallpaperItem) {
    const active = appearance.selectedWallpaperId === item.id && appearance.bgSource === item.kind;
    return (
      <div key={item.id} className={`wallpaper-card${active ? ' active' : ''}`}>
        <button
          type="button"
          className="wallpaper-select"
          aria-label={`使用壁纸 ${item.name}`}
          aria-pressed={active}
          onClick={() => update({ bgSource: item.kind, selectedWallpaperId: item.id })}
        >
          <span className="wallpaper-thumb"><Thumbnail item={item} /></span>
          <span className="wallpaper-meta">
            <span className="wallpaper-name" title={item.name}>{item.name}</span>
            <span className="wallpaper-size">{formatBytes(item.size)}</span>
          </span>
          {active && <span className="wallpaper-active-mark"><Check size={12} /></span>}
        </button>
        <button
          type="button"
          className="wallpaper-delete"
          aria-label={`删除壁纸 ${item.name}`}
          title="删除壁纸"
          onClick={() => void deleteWallpaper(item.id)}
        >
          <Trash size={14} />
        </button>
      </div>
    );
  }

  function renderBackground() {
    const sourceOptions: Array<{ value: BackgroundSource; label: string; icon: ReactNode }> = [
      { value: 'fluid', label: '流体', icon: <Sparkles size={14} /> },
      { value: 'image', label: '图片', icon: <ImageIcon size={14} /> },
      { value: 'video', label: '视频', icon: <Film size={14} /> },
    ];
    return (
      <>
        <div className="settings-card">
          <div className="settings-row-inline">
            <div className="settings-row-copy">
              <span className="eyebrow">BACKGROUND SOURCE</span>
              <span className="settings-row-title">背景来源</span>
              <span className="settings-row-hint">所有背景均在本地渲染；导入的素材只复制到应用私有壁纸目录。</span>
            </div>
            <SettingsSegmented
              label="背景来源"
              value={appearance.bgSource}
              options={sourceOptions}
              onChange={(value) => {
                const source = value as BackgroundSource;
                const list = source === 'image' ? images : source === 'video' ? videos : [];
                if (source === 'fluid') update({ bgSource: 'fluid' });
                else {
                  const first = list.find((item) => item.id === appearance.selectedWallpaperId) ?? list[0];
                  if (first) update({ bgSource: source, selectedWallpaperId: first.id });
                  else update({ bgSource: source, selectedWallpaperId: null });
                }
              }}
            />
          </div>
          {appearance.bgSource === 'image' && (
            <div className="wallpaper-section">
              <div className="wallpaper-grid">
                {images.map(renderWallpaperCard)}
                <button type="button" className="wallpaper-add" onClick={() => void importWallpaper('image')}>
                  <span className="wallpaper-add-icon"><Plus size={20} /></span>
                  <span>自定义图片</span>
                  <small>PNG / JPG / WEBP / GIF / BMP · ≤ 20MB</small>
                </button>
              </div>
              {images.length === 0 && <div className="settings-inline-empty">还没有图片壁纸，添加一张本地图片开始使用。</div>}
              <SettingsSlider label="壁纸模糊度" value={appearance.wallpaperBlurPx} defaultValue={DEFAULT_APPEARANCE.wallpaperBlurPx} min={0} max={40} step={0.5} unit="px" onChange={(value) => update({ wallpaperBlurPx: value })} />
              <SettingsSlider label="壁纸磨砂度" hint="在壁纸上叠加主题色磨砂罩层" value={appearance.wallpaperFrostPct} defaultValue={DEFAULT_APPEARANCE.wallpaperFrostPct} min={0} max={100} step={1} unit="%" onChange={(value) => update({ wallpaperFrostPct: value })} />
            </div>
          )}
          {appearance.bgSource === 'video' && (
            <div className="wallpaper-section">
              <div className="wallpaper-grid">
                {videos.map(renderWallpaperCard)}
                <button type="button" className="wallpaper-add" onClick={() => void importWallpaper('video')} disabled={videos.length >= 3}>
                  <span className="wallpaper-add-icon"><Film size={20} /></span>
                  <span>自定义视频</span>
                  <small>MP4 / WEBM / MOV · ≤ 200MB · 最多 3 个</small>
                </button>
              </div>
              {videos.length === 0 && <div className="settings-inline-empty">还没有视频壁纸。导入后会静音循环播放并自动压暗以保证文字可读。</div>}
              <div className="settings-info-note"><Clock size={15} /><span>视频自动静音、循环播放；若编码无法解码会提示并回退到流体背景。</span></div>
              <SettingsSlider label="视频模糊度" value={appearance.videoBlurPx} defaultValue={DEFAULT_APPEARANCE.videoBlurPx} min={0} max={40} step={0.5} unit="px" onChange={(value) => update({ videoBlurPx: value })} />
              <SettingsSlider label="视频亮度" hint="自动压暗，让前景文字在动态背景上仍然清晰" value={appearance.videoBrightnessPct} defaultValue={DEFAULT_APPEARANCE.videoBrightnessPct} min={0} max={100} step={1} unit="%" onChange={(value) => update({ videoBrightnessPct: value })} />
            </div>
          )}
          {appearance.bgSource === 'fluid' && (
            <div className="wallpaper-section">
              <SettingsSlider label="流体色调" hint="轻轻转动颜色，找到属于你的环境光" value={appearance.fluidHueDeg} defaultValue={DEFAULT_APPEARANCE.fluidHueDeg} min={0} max={360} step={1} unit="°" onChange={(value) => update({ fluidHueDeg: value })} />
              <SettingsSlider label="颜色深浅" value={appearance.fluidSaturationPct} defaultValue={DEFAULT_APPEARANCE.fluidSaturationPct} min={0} max={100} step={1} unit="%" onChange={(value) => update({ fluidSaturationPct: value })} />
              <SettingsToggle label="流体波动" hint="让光斑缓慢漂移；关闭后保持静态画布" checked={appearance.fluidAnimated} onChange={(checked) => update({ fluidAnimated: checked })} />
            </div>
          )}
        </div>
        <div className="settings-card">
          <div className="settings-card-heading">
            <div>
              <span className="eyebrow">READABILITY</span>
              <h3>背景亮度与文字清晰度</h3>
            </div>
          </div>
          <SettingsSlider label="背景亮度" hint="-100 压暗 · +100 提亮 · 0 为原样" value={appearance.bgBrightnessPct} defaultValue={DEFAULT_APPEARANCE.bgBrightnessPct} min={-100} max={100} step={1} unit="%" onChange={(value) => update({ bgBrightnessPct: value })} />
          <SettingsToggle label="壁纸文字描边" hint="仅在图片或视频背景上为正文增加柔和描边；代码块和输入框不受影响" checked={appearance.textHaloEnabled} onChange={(checked) => update({ textHaloEnabled: checked })} />
        </div>
      </>
    );
  }

  function renderTypography() {
    const fullWidth = appearance.contentMaxWidth === 0;
    return (
      <>
        <div className="settings-card">
          <div className="settings-card-heading">
            <div>
              <span className="eyebrow">FONT FAMILY</span>
              <h3>字体选择</h3>
            </div>
          </div>
          <div className="settings-select-row">
            <label htmlFor="settings-ui-font">界面正文字体</label>
            <div className="settings-select-wrap">
              <select
                id="settings-ui-font"
                value={appearance.fontFamilyUi}
                onChange={(event) => update({ fontFamilyUi: event.target.value as FontFamilyUi })}
              >
                {UI_FONTS.map((font) => <option key={font.id} value={font.id}>{font.label}</option>)}
              </select>
              <ChevronDown size={15} />
            </div>
          </div>
          <div className="settings-select-row">
            <label htmlFor="settings-mono-font">等宽代码字体</label>
            <div className="settings-select-wrap">
              <select
                id="settings-mono-font"
                value={appearance.fontFamilyMono}
                onChange={(event) => update({ fontFamilyMono: event.target.value as FontFamilyMono })}
              >
                {MONO_FONTS.map((font) => <option key={font.id} value={font.id}>{font.label}</option>)}
              </select>
              <ChevronDown size={15} />
            </div>
          </div>
        </div>
        <div className="settings-card">
          <div className="settings-card-heading">
            <div>
              <span className="eyebrow">TYPOGRAPHY</span>
              <h3>正文与代码排版</h3>
            </div>
          </div>
          <SettingsSlider label="正文字号" value={appearance.contentFontSize} defaultValue={DEFAULT_APPEARANCE.contentFontSize} min={12} max={24} step={1} unit="px" onChange={(value) => update({ contentFontSize: value })} />
          <SettingsSlider label="代码字号" value={appearance.codeFontSize} defaultValue={DEFAULT_APPEARANCE.codeFontSize} min={11} max={20} step={1} unit="px" onChange={(value) => update({ codeFontSize: value })} />
          <SettingsSlider label="正文行高" value={appearance.lineHeight} defaultValue={DEFAULT_APPEARANCE.lineHeight} min={1.2} max={2.2} step={0.05} unit="×" onChange={(value) => update({ lineHeight: value })} />
          <SettingsSlider label="正文最大阅读宽" hint={fullWidth ? '当前铺满可用宽度' : '限制长文行宽，提升阅读舒适度'} value={fullWidth ? 860 : appearance.contentMaxWidth} defaultValue={DEFAULT_APPEARANCE.contentMaxWidth} min={640} max={1200} step={10} unit="px" disabled={fullWidth} onChange={(value) => update({ contentMaxWidth: value })} />
          <SettingsToggle label="铺满窗口宽度" hint="忽略最大阅读宽度，让正文使用全部可用空间" checked={fullWidth} onChange={(checked) => update({ contentMaxWidth: checked ? 0 : DEFAULT_APPEARANCE.contentMaxWidth })} />
        </div>
      </>
    );
  }

  function renderReading() {
    return (
      <>
        <div className="settings-card">
          <div className="settings-card-heading">
            <div>
              <span className="eyebrow">OPENING BEHAVIOUR</span>
              <h3>阅读与编辑</h3>
            </div>
          </div>
          <div className="settings-row-inline">
            <div className="settings-row-copy">
              <span className="settings-row-title">默认打开模式</span>
              <span className="settings-row-hint">修改后会立即切换当前视图，并作为后续的默认打开模式。</span>
            </div>
            <SettingsSegmented
              label="默认打开模式"
              value={appearance.defaultViewMode}
              options={[
                { value: 'read', label: '阅读' },
                { value: 'split', label: '分屏' },
                { value: 'source', label: '源码' },
              ]}
              onChange={(value) => update({ defaultViewMode: value as AppearanceSettings['defaultViewMode'] })}
            />
          </div>
          <SettingsToggle
            label="默认仅显示 Markdown/文本"
            hint="侧栏文件树只列出 .md / .markdown / .mdx / .txt，可随时在侧栏关闭。"
            checked={onlyMarkdown}
            onChange={setOnlyMarkdown}
          />
          <SettingsToggle
            label="外部改动自动热重载"
            hint="阅读态且无未保存编辑时自动重读并保留滚动位置；有未保存修改时仍会提示冲突，绝不覆盖。"
            checked={appearance.autoReloadExternal}
            onChange={(checked) => update({ autoReloadExternal: checked })}
          />
        </div>
        <div className="settings-note-card">
          <div className="settings-note-icon"><Sparkles size={18} /></div>
          <div>
            <strong>主题图标自动同步</strong>
            <p>窗口标题栏 / 任务栏图标使用圆角 M 品牌标志，并随 Night / Day / EyeCare 主题自动切换配色；此项始终开启。</p>
          </div>
        </div>
      </>
    );
  }

  function renderMotion() {
    return (
      <>
        <div className="settings-card">
          <div className="settings-card-heading">
            <div>
              <span className="eyebrow">MOTION & DECORATION</span>
              <h3>动效与装饰</h3>
            </div>
          </div>
          <SettingsToggle
            label="液态胶囊过渡动效"
            hint="导航、标签和模式胶囊的平滑过渡；关闭后立即切换以减少视觉干扰。"
            checked={appearance.capsuleMotionEnabled}
            onChange={(checked) => update({ capsuleMotionEnabled: checked })}
          />
          <SettingsToggle
            label="呼吸环境光晕"
            hint="让背景光斑缓慢呼吸。默认关闭以保持静态、低开销的画布。"
            checked={appearance.ambientBreathEnabled}
            onChange={(checked) => update({ ambientBreathEnabled: checked })}
          />
          <SettingsToggle
            label="悬停微高光"
            hint="按钮与卡片悬停时上浮并出现柔和光晕；关闭后悬停只保留颜色变化。"
            checked={appearance.hoverGlowEnabled}
            onChange={(checked) => update({ hoverGlowEnabled: checked })}
          />
        </div>
        <div className="settings-note-card">
          <div className="settings-note-icon"><SlidersHorizontal size={18} /></div>
          <div>
            <strong>低开销的装饰</strong>
            <p>所有光晕与流体均为静态 CSS 渐变；只有启用波动或呼吸时才运行缓动动画。系统“减少动态效果”偏好也会生效。</p>
          </div>
        </div>
      </>
    );
  }

  return (
    <div className="settings-view">
      <header className="settings-header settings-glass-card">
        <div className="settings-header-copy">
          <div className="eyebrow settings-eyebrow"><Settings2 size={14} />SETTINGS / GLASS THEME</div>
          <h1>玻璃主题</h1>
          <p>全局玻璃质感、模糊度、磨砂度、背景与配色都可自由调节。所有修改实时生效并自动保存。</p>
        </div>
        <div className="settings-header-actions">
          <span className="settings-live-pill"><span className="settings-live-dot" />实时生效</span>
          <div className="settings-master-switch">
            <span>{appearance.glassEnabled ? '已开启' : '已关闭'}</span>
            <button
              type="button"
              role="switch"
              aria-label="全局毛玻璃开关"
              aria-checked={appearance.glassEnabled}
              className={`settings-toggle${appearance.glassEnabled ? ' on' : ''}`}
              onClick={() => void setGlassEnabled(!appearance.glassEnabled)}
            >
              <span />
            </button>
          </div>
        </div>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav settings-glass-card" aria-label="设置分类">
          <div className="settings-nav-eyebrow eyebrow">CATEGORIES</div>
          {SETTINGS_CATEGORIES.map((item) => {
            const Icon = CATEGORY_ICONS[item.id];
            const active = category === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item${active ? ' active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => setSettingsCategory(item.id)}
              >
                <span className="settings-nav-icon"><Icon size={17} /></span>
                <span className="settings-nav-text">
                  <span>{item.label}</span>
                  <small>{item.en}</small>
                </span>
              </button>
            );
          })}
          <div className="settings-nav-spacer" />
          <div className="settings-nav-foot">
            <span className="eyebrow">AQUA LIQUID GLASS</span>
            <span>Clean-room · 100% offline</span>
          </div>
        </nav>

        <section className="settings-detail settings-glass-card" aria-label={categoryMeta.label}>
          <div className="settings-detail-scroll">
            <div className="settings-detail-header">
              <div className="eyebrow">玻璃主题 / {categoryMeta.en}</div>
              <h2>{categoryMeta.label}</h2>
              <p>{categoryMeta.description}</p>
            </div>
            {category === 'appearance' && renderAppearance()}
            {category === 'glass' && renderGlass()}
            {category === 'background' && renderBackground()}
            {category === 'typography' && renderTypography()}
            {category === 'reading' && renderReading()}
            {category === 'motion' && renderMotion()}
            <div className="settings-detail-end">设置会自动保存到本地状态文件。按 Esc 或点击「返回阅读」立即返回。</div>
          </div>
        </section>
      </div>

      <footer className="settings-footer settings-glass-card">
        <div className="settings-footer-status">
          <span className="settings-live-dot" />
          <span>{changedCount > 0 ? `已修改 ${changedCount} 项` : '所有设置均为默认值'}</span>
        </div>
        <div className="settings-footer-actions">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={changedCount === 0}
            onClick={() => void resetAppearance()}
          >
            <RotateCcw size={15} />
            一键还原
          </button>
          <button type="button" className="btn btn-primary" onClick={closeSettings}>
            <ArrowLeft size={15} />
            返回阅读
          </button>
        </div>
      </footer>
    </div>
  );
}
