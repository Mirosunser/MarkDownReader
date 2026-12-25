import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { Theme } from '../types';

interface MermaidModalProps {
  svg: string;
  source: string;
  theme: Theme;
  onClose: () => void;
}

interface ViewState {
  scale: number;
  x: number;
  y: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

function clampScale(scale: number): number {
  return Math.min(8, Math.max(0.25, scale));
}

export function MermaidModal({ svg, source, theme, onClose }: MermaidModalProps) {
  const [view, setView] = useState<ViewState>({ scale: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [onClose]);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setView((current) => ({ ...current, scale: clampScale(current.scale * factor) }));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, []);

  function zoom(factor: number) {
    setView((current) => ({ ...current, scale: clampScale(current.scale * factor) }));
  }

  function reset() {
    setView({ scale: 1, x: 0, y: 0 });
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const stage = event.currentTarget;
    stage.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: view.x,
      originY: view.y,
    };
    setDragging(true);
    event.preventDefault();
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    setView((current) => ({
      ...current,
      x: drag.originX + dx,
      y: drag.originY + dy,
    }));
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
  }

  return createPortal(
    <div
      className={`mermaid-modal-backdrop theme-${theme}`}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="mermaid-modal" role="dialog" aria-modal="true" aria-label="Mermaid 图表预览">
        <div className="mermaid-modal-bar">
          <span className="mermaid-modal-title">Mermaid 图表</span>
          <div className="mermaid-modal-controls">
            <button type="button" title="缩小" onClick={() => zoom(1 / 1.2)}>
              <ZoomOut size={18} />
            </button>
            <span className="mermaid-zoom-value">{Math.round(view.scale * 100)}%</span>
            <button type="button" title="放大" onClick={() => zoom(1.2)}>
              <ZoomIn size={18} />
            </button>
            <button type="button" title="重置缩放和位置" onClick={reset}>
              <RotateCcw size={17} />
            </button>
            <span className="mermaid-modal-divider" />
            <button type="button" title="关闭 (Esc)" onClick={onClose}>
              <X size={20} />
            </button>
          </div>
        </div>
        <div
          ref={stageRef}
          className={`mermaid-modal-stage${dragging ? ' dragging' : ''}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <div
            className="mermaid-modal-canvas"
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
        <div className="mermaid-modal-hint">滚轮缩放 · 拖动平移 · Esc 关闭</div>
        <details className="mermaid-modal-source">
          <summary>查看 Mermaid 源码</summary>
          <pre>{source}</pre>
        </details>
      </div>
    </div>,
    document.body,
  );
}
