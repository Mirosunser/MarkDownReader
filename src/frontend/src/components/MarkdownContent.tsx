import { useEffect, useMemo, useRef } from 'react';
import { hydrateHighlightIn, hydrateMathIn, renderMarkdown } from '../markdown/renderer';
import { useAppStore } from '../state/useAppStore';
import type { Heading, Theme } from '../types';
import { copyText } from '../utils/clipboard';

export interface EditableBlockRequest {
  startLine: number;
  endLine: number;
  element: HTMLElement;
}

interface MarkdownContentProps {
  content: string;
  filePath: string;
  theme: Theme;
  className?: string;
  editable?: boolean;
  onHeadings?: (headings: Heading[]) => void;
  onOpenLink?: (href: string) => void;
  onMermaidOpen?: (svg: string, source: string) => void;
  onToggleCheckbox?: (startLine: number, endLine: number, occurrence: number) => void;
  onRequestBlockEdit?: (block: EditableBlockRequest) => void;
}

function parseSourceRange(element: Element | null): { startLine: number; endLine: number } | null {
  if (!element) return null;
  const rawStart = element.getAttribute('data-src-start');
  const rawEnd = element.getAttribute('data-src-end');
  if (rawStart === null || rawEnd === null) return null;
  const startLine = Number.parseInt(rawStart, 10);
  const endLine = Number.parseInt(rawEnd, 10);
  if (!Number.isFinite(startLine) || !Number.isFinite(endLine) || endLine <= startLine) {
    return null;
  }
  return { startLine, endLine };
}

function markMermaidLoadFailure(container: HTMLElement): void {
  container.querySelectorAll<HTMLElement>('.mermaid-block').forEach((block) => {
    if (block.dataset.mermaidState === 'done') return;
    block.dataset.mermaidState = 'error';
    const errorElement = block.querySelector<HTMLElement>('.mermaid-error');
    if (errorElement) {
      errorElement.hidden = false;
      errorElement.textContent = 'Mermaid 渲染失败：无法加载渲染器';
    }
  });
}

export function MarkdownContent({
  content,
  filePath,
  theme,
  className,
  editable = false,
  onHeadings,
  onOpenLink,
  onMermaidOpen,
  onToggleCheckbox,
  onRequestBlockEdit,
}: MarkdownContentProps) {
  const rendered = useMemo(() => renderMarkdown(content, { filePath }), [content, filePath]);
  const containerRef = useRef<HTMLDivElement>(null);
  const showToast = useAppStore((state) => state.showToast);

  useEffect(() => {
    onHeadings?.(rendered.headings);
  }, [rendered, onHeadings]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    let cancelled = false;
    if (element.querySelector('.mermaid-block')) {
      void import('../markdown/mermaidRunner')
        .then(({ renderMermaidBlocks }) => {
          if (cancelled) return;
          return renderMermaidBlocks(element, theme);
        })
        .catch((error) => {
          if (cancelled) return;
          console.error('Mermaid renderer failed', error);
          markMermaidLoadFailure(element);
        });
    }
    if (element.querySelector('.math-pending')) {
      void hydrateMathIn(element).catch((error) => {
        console.error('KaTeX renderer failed', error);
      });
    }
    if (element.querySelector('code[data-highlight-pending="true"]')) {
      void hydrateHighlightIn(element).catch((error) => {
        console.error('highlight.js renderer failed', error);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [rendered.html, theme]);

  // Keep task-list checkboxes disabled in read-only mode and enabled in edit mode.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const boxes = element.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox');
    boxes.forEach((box) => {
      box.disabled = !editable;
    });
  }, [rendered.html, editable]);

  async function handleClick(event: React.MouseEvent<HTMLDivElement>): Promise<void> {
    const rawTarget = event.target as Element | null;
    if (!rawTarget || typeof rawTarget.closest !== 'function') return;

    const checkbox = rawTarget.closest('input.task-list-item-checkbox') as HTMLInputElement | null;
    if (checkbox) {
      event.preventDefault();
      if (!editable || !onToggleCheckbox) return;
      const item = checkbox.closest('li[data-src-start][data-src-end]');
      const range = parseSourceRange(item);
      if (!item || !range) return;
      const allBoxes = Array.from(
        item.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox'),
      );
      const occurrence = Math.max(0, allBoxes.indexOf(checkbox));
      onToggleCheckbox(range.startLine, range.endLine, occurrence);
      return;
    }

    const copyButton = rawTarget.closest('button.code-copy') as HTMLButtonElement | null;
    if (copyButton) {
      const block = copyButton.closest('.code-block');
      const code = block?.querySelector('code')?.textContent ?? '';
      const ok = await copyText(code);
      if (ok) {
        copyButton.textContent = '已复制';
        copyButton.classList.add('copied');
        window.setTimeout(() => {
          if (copyButton.isConnected) {
            copyButton.textContent = '复制代码';
            copyButton.classList.remove('copied');
          }
        }, 1500);
        showToast('已复制代码', 'success');
      } else {
        showToast('复制失败', 'error');
      }
      return;
    }

    const mermaidButton = rawTarget.closest('.mermaid-open');
    const diagram = rawTarget.closest('.mermaid-diagram');
    if (mermaidButton || diagram) {
      const block = (mermaidButton ?? diagram)?.closest('.mermaid-block');
      if (!block) return;
      const svg = block.querySelector('.mermaid-diagram svg');
      if (!svg) {
        showToast('图表尚未渲染完成', 'info');
        return;
      }
      const source = block.querySelector('.mermaid-source')?.textContent ?? '';
      onMermaidOpen?.(svg.outerHTML, source);
      return;
    }

    const anchor = rawTarget.closest('a') as HTMLAnchorElement | null;
    if (anchor) {
      event.preventDefault();
      const href = anchor.getAttribute('href') ?? '';
      onOpenLink?.(href);
    }
  }

  function handleDoubleClick(event: React.MouseEvent<HTMLDivElement>): void {
    if (!editable || !onRequestBlockEdit) return;
    const rawTarget = event.target as Element | null;
    if (!rawTarget || typeof rawTarget.closest !== 'function') return;

    // Leave interactive sub-elements alone on double-click.
    if (
      rawTarget.closest(
        'a, button, input, textarea, summary, .code-copy, .mermaid-open, .mermaid-diagram, .frontmatter-raw-details',
      )
    ) {
      return;
    }

    const block = rawTarget.closest('[data-src-start][data-src-end]') as HTMLElement | null;
    if (!block || !containerRef.current?.contains(block)) return;
    const range = parseSourceRange(block);
    if (!range) return;

    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    onRequestBlockEdit({ startLine: range.startLine, endLine: range.endLine, element: block });
  }

  const classes = ['markdown-body'];
  if (editable) classes.push('reader-editable');
  if (className) classes.push(className);

  return (
    <div
      ref={containerRef}
      className={classes.join(' ')}
      onClick={(event) => {
        void handleClick(event);
      }}
      onDoubleClick={handleDoubleClick}
      dangerouslySetInnerHTML={{ __html: rendered.html }}
    />
  );
}
