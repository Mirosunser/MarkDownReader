import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  Coffee,
  Columns2,
  FolderTree,
  ListTree,
  Moon,
  Settings2,
  Sparkles,
  Sun,
} from 'lucide-react';
import { invoke, onHostEvent } from '../bridge/host';
import { useAppStore } from '../state/useAppStore';
import { LAYOUT_PRESETS } from '../layout/workbenchLayout';
import type { Theme } from '../types';

interface WindowStatePayload {
  isMaximized?: boolean;
}

const THEMES: Array<{ theme: Theme; label: string; icon: typeof Sun }> = [
  { theme: 'dark', label: '夜间 · Night', icon: Moon },
  { theme: 'light', label: '日间 · Day', icon: Sun },
  { theme: 'sepia', label: '护眼 · EyeCare', icon: Coffee },
];

export function WindowTitleBar() {
  const sidebarOpen = useAppStore((state) => state.sidebarOpen);
  const outlineOpen = useAppStore((state) => state.outlineOpen);
  const theme = useAppStore((state) => state.theme);
  const glassEnabled = useAppStore((state) => state.glassEnabled);
  const acrylicEnabled = useAppStore((state) => state.acrylicEnabled);
  const setTheme = useAppStore((state) => state.setTheme);
  const toggleSidebar = useAppStore((state) => state.toggleSidebar);
  const toggleOutline = useAppStore((state) => state.toggleOutline);
  const setGlassEnabled = useAppStore((state) => state.setGlassEnabled);
  const openSettings = useAppStore((state) => state.openSettings);
  const applyLayoutPreset = useAppStore((state) => state.applyLayoutPreset);
  const resetWorkbenchLayout = useAppStore((state) => state.resetWorkbenchLayout);
  const [maximized, setMaximized] = useState(false);
  const [presetMenu, setPresetMenu] = useState<{ x: number; y: number } | null>(null);
  const presetButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let active = true;
    void invoke<WindowStatePayload>('window.getState')
      .then((res) => {
        if (active && typeof res?.isMaximized === 'boolean') {
          setMaximized(res.isMaximized);
        }
      })
      .catch(() => {
        // Running outside native host (e.g. plain browser preview)
      });
    const unsubscribe = onHostEvent<WindowStatePayload>('window:stateChanged', (payload) => {
      if (typeof payload?.isMaximized === 'boolean') {
        setMaximized(payload.isMaximized);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!presetMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('.wb-preset-menu, .wb-layout-preset-btn')) return;
      setPresetMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPresetMenu(null);
    };
    const closeSimple = () => setPresetMenu(null);
    window.addEventListener('mousedown', close, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', closeSimple);
    window.addEventListener('scroll', closeSimple, true);
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', closeSimple);
      window.removeEventListener('scroll', closeSimple, true);
    };
  }, [presetMenu]);

  function togglePresetMenu() {
    if (presetMenu) {
      setPresetMenu(null);
      return;
    }
    const rect = presetButtonRef.current?.getBoundingClientRect();
    const x = Math.max(8, Math.min(rect?.left ?? 12, window.innerWidth - 280 - 8));
    const y = Math.max(8, Math.min((rect?.bottom ?? 44) + 6, window.innerHeight - 380 - 8));
    setPresetMenu({ x, y });
  }

  function handleMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest('button, a, input, select, [data-no-drag="true"], .wb-title-chip, .wb-layout-preset-btn')) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    const onMove = (moveEvent: MouseEvent) => {
      if (started) return;
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) return;
      started = true;
      cleanup();
      void invoke('window.startDrag').catch(() => {});
    };
    const onUp = () => cleanup();
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function handleDoubleClick(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target as Element | null;
    if (target?.closest('button, a, input, select, [data-no-drag="true"], .wb-title-chip, .wb-layout-preset-btn')) return;
    void invoke<WindowStatePayload>('window.toggleMaximize')
      .then((res) => {
        if (typeof res?.isMaximized === 'boolean') setMaximized(res.isMaximized);
      })
      .catch(() => {});
  }

  const glassTitle = !glassEnabled
    ? '毛玻璃：已关闭（点击开启）'
    : acrylicEnabled
      ? '毛玻璃：已开启（系统 Acrylic）'
      : '毛玻璃：系统 Acrylic 不可用 · 已回退实色光晕';

  return (
    <div
      className="window-titlebar wb-titlebar"
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
    >
      <div className="window-titlebar-left wb-title-left" data-no-drag="true">
        <span className="wb-brand">
          <span className="window-titlebar-logo" aria-hidden="true">
            <svg
              width="12"
              height="12"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M1 11V3L6 8L11 3V11" />
            </svg>
          </span>
          <span className="window-titlebar-brand">MarkDownReader</span>
        </span>

        <span className="wb-title-divider" aria-hidden="true" />

        <button
          type="button"
          className={`wb-title-chip${sidebarOpen ? ' active' : ''}`}
          onClick={toggleSidebar}
          aria-pressed={sidebarOpen}
          title={sidebarOpen ? '隐藏文件栏' : '显示文件栏'}
        >
          <FolderTree size={14} />
          <span>文件栏</span>
        </button>
        <button
          type="button"
          className={`wb-title-chip${outlineOpen ? ' active' : ''}`}
          onClick={toggleOutline}
          aria-pressed={outlineOpen}
          title={outlineOpen ? '隐藏大纲栏' : '显示大纲栏'}
        >
          <ListTree size={14} />
          <span>大纲栏</span>
        </button>
        <button
          ref={presetButtonRef}
          type="button"
          className={`wb-title-chip wb-layout-preset-btn${presetMenu ? ' active' : ''}`}
          onClick={togglePresetMenu}
          aria-haspopup="menu"
          aria-expanded={Boolean(presetMenu)}
          title="选择布局预设 / 重置默认三栏"
        >
          <Columns2 size={14} />
          <span>布局预设</span>
          <ChevronDown size={12} className="wb-preset-chevron" />
        </button>
      </div>

      <div className="wb-title-drag" aria-hidden="true" />

      <div className="wb-title-right" data-no-drag="true">
        <button
          type="button"
          className={`icon-button glass-toggle wb-title-icon${glassEnabled ? ' active' : ''} ${
            !glassEnabled ? 'fallback' : acrylicEnabled ? 'acrylic' : 'fallback'
          }`}
          onClick={() => void setGlassEnabled(!glassEnabled)}
          title={glassTitle}
          aria-label="切换毛玻璃"
          aria-pressed={glassEnabled}
        >
          <Sparkles size={16} />
        </button>
        <div className="segmented theme-switch wb-title-themes" role="group" aria-label="主题">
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
          className="icon-button topbar-settings-button wb-title-icon"
          onClick={openSettings}
          title="打开设置 (Ctrl+,)"
          aria-label="打开设置"
        >
          <Settings2 size={17} />
        </button>
        <div className="window-titlebar-controls">
          <button
            type="button"
            className="window-ctrl-btn"
            title="最小化"
            aria-label="最小化"
            onClick={() => void invoke('window.minimize').catch(() => {})}
          >
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round">
              <path d="M1.5 7H12.5" />
            </svg>
          </button>
          <button
            type="button"
            className="window-ctrl-btn"
            title={maximized ? '还原' : '最大化'}
            aria-label={maximized ? '还原' : '最大化'}
            onClick={() =>
              void invoke<WindowStatePayload>('window.toggleMaximize')
                .then((res) => {
                  if (typeof res?.isMaximized === 'boolean') setMaximized(res.isMaximized);
                })
                .catch(() => {})
            }
          >
            {maximized ? (
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round">
                <path d="M4.5 4.5H12.5V12.5H4.5Z M9.5 4.5V1.5H1.5V9.5H4.5" />
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round">
                <rect x="1.5" y="1.5" width="11" height="11" rx="1" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="window-ctrl-btn close"
            title="关闭"
            aria-label="关闭"
            onClick={() => void invoke('window.close').catch(() => {})}
          >
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <path d="M2 2L12 12M12 2L2 12" />
            </svg>
          </button>
        </div>
      </div>

      {presetMenu && createPortal(
        <div
          className="context-menu wb-preset-menu"
          role="menu"
          aria-label="布局预设"
          style={{ left: presetMenu.x, top: presetMenu.y, width: 272 }}
        >
          <div className="wb-preset-heading">布局预设</div>
          {LAYOUT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="menuitem"
              className="wb-preset-item"
              onClick={() => {
                applyLayoutPreset(preset.id);
                setPresetMenu(null);
              }}
            >
              <span>{preset.label}</span>
              {preset.id === 'classic' && <span className="wb-preset-hint">默认</span>}
            </button>
          ))}
          <div className="wb-preset-sep" />
          <button
            type="button"
            role="menuitem"
            className="wb-preset-item"
            onClick={() => {
              resetWorkbenchLayout();
              setPresetMenu(null);
            }}
          >
            <span>重置默认布局</span>
            <span className="wb-preset-hint">经典三栏</span>
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
