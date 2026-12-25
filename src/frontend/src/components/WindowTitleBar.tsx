import { useEffect, useState } from 'react';
import { invoke, onHostEvent } from '../bridge/host';
import { isTabDirty, selectActiveTab, useAppStore } from '../state/useAppStore';

interface WindowStatePayload {
  isMaximized?: boolean;
}

export function WindowTitleBar() {
  const activeTab = useAppStore(selectActiveTab);
  const settingsOpen = useAppStore((state) => state.settingsOpen);
  const dirty = isTabDirty(activeTab);
  const [maximized, setMaximized] = useState(false);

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

  function handleMouseDown(event: React.MouseEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest('button, a, input, [data-no-drag="true"]')) return;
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
    if (target?.closest('button, a, input, [data-no-drag="true"]')) return;
    void invoke<WindowStatePayload>('window.toggleMaximize')
      .then((res) => {
        if (typeof res?.isMaximized === 'boolean') setMaximized(res.isMaximized);
      })
      .catch(() => {});
  }

  const docLabel = settingsOpen
    ? '玻璃主题与设置'
    : activeTab
      ? `${dirty ? '● ' : ''}${activeTab.name}`
      : '';

  return (
    <div
      className="window-titlebar"
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
    >
      <div className="window-titlebar-left">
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
        {docLabel && (
          <>
            <span className="window-titlebar-dot" aria-hidden="true" />
            <span className="window-titlebar-doc" title={activeTab?.path ?? docLabel}>
              {docLabel}
            </span>
          </>
        )}
      </div>

      <div className="window-titlebar-controls" data-no-drag="true">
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
  );
}
