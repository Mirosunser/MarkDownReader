import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Plus } from 'lucide-react';
import {
  hydrateHighlightIn,
  hydrateMathIn,
  renderMarkdown,
  renderMarkdownBlocks,
} from '../markdown/renderer';
import { useMarkdownLinks } from './useMarkdownLinks';
import { selectActiveTab, useAppStore } from '../state/useAppStore';
import type { MarkdownBlockKind, RenderedBlock, Theme } from '../types';
import { copyText } from '../utils/clipboard';
import { scrollToAnchorIn } from '../utils/dom';
import { pathKey } from '../utils/path';
import { replaceLineSlice, toggleTaskCheckboxAt } from '../utils/sourceBlocks';

const MermaidModalLazy = lazy(() =>
  import('./MermaidModal').then((module) => ({ default: module.MermaidModal })),
);

const KIND_LABELS: Record<MarkdownBlockKind, string> = {
  frontmatter: 'YAML',
  heading: '标题',
  paragraph: '段落',
  list: '列表',
  blockquote: '引用',
  alert: 'Alert',
  table: '表格',
  code: '代码',
  mermaid: 'Mermaid',
  math: '公式',
  hr: '分割线',
  footnote: '脚注',
  meta: '定义',
};

interface ActiveRowEdit {
  rowIndex: number;
  startLine: number;
  endLine: number;
  draft: string;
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

interface ParallelPreviewCellProps {
  html: string;
  theme: Theme;
  readonly?: boolean;
  onOpenLink: (href: string) => void;
  onMermaidOpen: (svg: string, source: string) => void;
  onToggleCheckbox: (startLine: number, endLine: number, occurrence: number) => void;
  onFocusSource: () => void;
}

const ParallelPreviewCell = memo(function ParallelPreviewCell({
  html,
  theme,
  readonly,
  onOpenLink,
  onMermaidOpen,
  onToggleCheckbox,
  onFocusSource,
}: ParallelPreviewCellProps) {
  const ref = useRef<HTMLDivElement>(null);
  const showToast = useAppStore((state) => state.showToast);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    if (el.querySelector('.mermaid-block')) {
      void import('../markdown/mermaidRunner')
        .then(({ renderMermaidBlocks }) => {
          if (cancelled) return;
          return renderMermaidBlocks(el, theme);
        })
        .catch((error) => {
          if (cancelled) return;
          console.error('Mermaid renderer failed', error);
          markMermaidLoadFailure(el);
        });
    }
    if (el.querySelector('.math-pending')) {
      void hydrateMathIn(el).catch((error) => {
        console.error('KaTeX renderer failed', error);
      });
    }
    if (el.querySelector('code[data-highlight-pending="true"]')) {
      void hydrateHighlightIn(el).catch((error) => {
        console.error('highlight.js renderer failed', error);
      });
    }
    const boxes = el.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox');
    boxes.forEach((box) => {
      box.disabled = Boolean(readonly);
    });
    return () => {
      cancelled = true;
    };
  }, [html, theme, readonly]);

  async function handleClick(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;

    const checkbox = target.closest('input.task-list-item-checkbox') as HTMLInputElement | null;
    if (checkbox) {
      event.preventDefault();
      if (readonly) return;
      const item = checkbox.closest('li[data-src-start][data-src-end]');
      if (!item) return;
      const s = Number.parseInt(item.getAttribute('data-src-start') ?? '', 10);
      const e = Number.parseInt(item.getAttribute('data-src-end') ?? '', 10);
      if (!Number.isFinite(s) || !Number.isFinite(e)) return;
      const boxes = Array.from(item.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox'));
      const occ = Math.max(0, boxes.indexOf(checkbox));
      onToggleCheckbox(s, e, occ);
      return;
    }

    const copyBtn = target.closest('button.code-copy') as HTMLButtonElement | null;
    if (copyBtn) {
      const code = copyBtn.closest('.code-block')?.querySelector('code')?.textContent ?? '';
      const ok = await copyText(code);
      if (ok) {
        copyBtn.textContent = '已复制';
        copyBtn.classList.add('copied');
        window.setTimeout(() => {
          if (copyBtn.isConnected) {
            copyBtn.textContent = '复制代码';
            copyBtn.classList.remove('copied');
          }
        }, 1500);
        showToast('已复制代码', 'success');
      } else {
        showToast('复制失败', 'error');
      }
      return;
    }

    const mermaidBtn = target.closest('.mermaid-open');
    const diagram = target.closest('.mermaid-diagram');
    if (mermaidBtn || diagram) {
      const block = (mermaidBtn ?? diagram)?.closest('.mermaid-block');
      const svg = block?.querySelector('.mermaid-diagram svg');
      if (!svg) {
        showToast('图表尚未渲染完成', 'info');
        return;
      }
      const source = block?.querySelector('.mermaid-source')?.textContent ?? '';
      onMermaidOpen(svg.outerHTML, source);
      return;
    }

    const anchor = target.closest('a') as HTMLAnchorElement | null;
    if (anchor) {
      event.preventDefault();
      onOpenLink(anchor.getAttribute('href') ?? '');
      return;
    }

    if (target.closest('summary, button, input')) return;
    // Let text selection happen without stealing focus, otherwise click focuses left source.
    const sel = window.getSelection();
    if (!readonly && (!sel || sel.isCollapsed)) {
      onFocusSource();
    }
  }

  return (
    <div
      ref={ref}
      className="markdown-body parallel-preview-body"
      onClick={(event) => {
        void handleClick(event);
      }}
      dangerouslySetInnerHTML={{
        __html: html || '<span class="parallel-empty-preview">空段落（在左侧输入 Markdown）</span>',
      }}
    />
  );
});

interface ParallelSourceCellProps {
  value: string;
  startLine: number;
  endLine: number;
  kind: MarkdownBlockKind;
  readonly?: boolean;
  textareaRef: (el: HTMLTextAreaElement | null) => void;
  onFocus: () => void;
  onBlur: () => void;
  onChange: (nextValue: string) => void;
  onInsertBelow: () => void;
}

function ParallelSourceCell({
  value,
  startLine,
  endLine,
  kind,
  readonly,
  textareaRef,
  onFocus,
  onBlur,
  onChange,
  onInsertBelow,
}: ParallelSourceCellProps) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const lastWidthRef = useRef<number>(0);

  const syncHeight = useCallback(() => {
    const el = localRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = `${Math.max(32, el.scrollHeight)}px`;
    if (el.style.height !== nextHeight) {
      el.style.height = nextHeight;
    }
  }, []);

  useLayoutEffect(() => {
    syncHeight();
  }, [value, syncHeight]);

  // Only re-measure height when the column WIDTH actually changes (never on
  // self height changes, which would cause a ResizeObserver repaint loop).
  useEffect(() => {
    const el = localRef.current;
    const container = el?.parentElement;
    if (!container) return;
    lastWidthRef.current = Math.round(container.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width ?? 0);
      if (width > 0 && width !== lastWidthRef.current) {
        lastWidthRef.current = width;
        syncHeight();
      }
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [syncHeight]);

  const setRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      localRef.current = el;
      textareaRef(el);
    },
    [textareaRef],
  );

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.currentTarget.blur();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      onInsertBelow();
      return;
    }
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      const el = event.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${el.value.slice(0, start)}  ${el.value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        if (localRef.current) {
          localRef.current.selectionStart = start + 2;
          localRef.current.selectionEnd = start + 2;
        }
      });
    }
  }

  const lineLabel =
    startLine >= 0
      ? startLine + 1 === endLine || endLine <= startLine
        ? `L${startLine + 1}`
        : `L${startLine + 1}–${endLine}`
      : '脚注';

  return (
    <div className="parallel-source-inner">
      <div className="parallel-row-meta">
        <span className="parallel-line-badge">{lineLabel}</span>
        <span className={`parallel-kind-badge kind-${kind}`}>{KIND_LABELS[kind]}</span>
      </div>
      {readonly ? (
        <div className="parallel-readonly-source">脚注汇总区（请在对应定义行编辑原文）</div>
      ) : (
        <textarea
          ref={setRef}
          className="parallel-source-textarea"
          value={value}
          rows={1}
          spellCheck={false}
          placeholder="输入 Markdown…"
          onFocus={onFocus}
          onBlur={onBlur}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      )}
    </div>
  );
}

export function ParallelSplitView() {
  const tab = useAppStore(selectActiveTab);
  const theme = useAppStore((state) => state.theme);
  const setTabContent = useAppStore((state) => state.setTabContent);
  const setHeadings = useAppStore((state) => state.setHeadings);
  const pendingAnchor = useAppStore((state) => state.pendingAnchor);
  const clearPendingAnchor = useAppStore((state) => state.clearPendingAnchor);
  const revealRequest = useAppStore((state) => state.revealRequest);
  const clearRevealRequest = useAppStore((state) => state.clearRevealRequest);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaMapRef = useRef<Map<number, HTMLTextAreaElement>>(new Map());
  const selfContentRef = useRef<string | null>(null);
  const [activeEdit, setActiveEdit] = useState<ActiveRowEdit | null>(null);
  const activeEditRef = useRef<ActiveRowEdit | null>(null);
  const [hoveredRow, setHoveredRow] = useState<number | null>(null);
  const [flashedRowIndex, setFlashedRowIndex] = useState<number | null>(null);
  const [mermaid, setMermaid] = useState<{ svg: string; source: string } | null>(null);
  const [splitPct, setSplitPct] = useState<number>(48);
  const [baseSnapshot, setBaseSnapshot] = useState<{ tabId: string; content: string }>({
    tabId: tab?.id ?? '',
    content: tab?.content ?? '',
  });
  const pendingFocusLineRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const openLink = useMarkdownLinks(tab, scrollRef);
  const updateActiveEdit = useCallback((next: ActiveRowEdit | null) => {
    activeEditRef.current = next;
    setActiveEdit(next);
  }, []);

  // Refresh the parsed block structure whenever the tab changes, when an
  // external change arrives, or when no row is actively being edited.
  useEffect(() => {
    if (!tab) return;
    if (baseSnapshot.tabId !== tab.id) {
      selfContentRef.current = null;
      updateActiveEdit(null);
      setBaseSnapshot({ tabId: tab.id, content: tab.content });
      return;
    }
    if (activeEdit && selfContentRef.current === tab.content) {
      // Change came from our own active textarea typing — keep block structure stable.
      return;
    }
    if (activeEdit && selfContentRef.current !== tab.content) {
      // External Agent reload / revert arrived: drop active edit and re-parse cleanly.
      updateActiveEdit(null);
    }
    if (baseSnapshot.content !== tab.content) {
      setBaseSnapshot({ tabId: tab.id, content: tab.content });
    }
  }, [tab?.id, tab?.content, activeEdit, baseSnapshot.tabId, baseSnapshot.content, updateActiveEdit]);

  const parsed = useMemo(
    () => renderMarkdownBlocks(baseSnapshot.content, { filePath: tab?.path }),
    [baseSnapshot.content, tab?.path],
  );

  // Live preview for the single active row being typed.
  const activePreviewHtml = useMemo(() => {
    if (!activeEdit || !tab) return null;
    return renderMarkdown(activeEdit.draft, { filePath: tab.path }).html;
  }, [activeEdit?.draft, tab?.path]);

  // Keep Outline (TOC) fresh.
  useEffect(() => {
    if (!tab) return;
    if (!activeEdit) {
      setHeadings(parsed.headings);
      return;
    }
    const timer = window.setTimeout(() => {
      try {
        setHeadings(renderMarkdown(tab.content, { filePath: tab.path }).headings);
      } catch {
        // ignore transient errors
      }
    }, 240);
    return () => window.clearTimeout(timer);
  }, [parsed.headings, activeEdit, tab?.content, tab?.path, setHeadings]);

  // Focus newly inserted block after re-parse.
  useEffect(() => {
    const targetLine = pendingFocusLineRef.current;
    if (targetLine === null || activeEdit) return;
    const idx = parsed.blocks.findIndex(
      (b) => !b.readonly && targetLine >= b.startLine && targetLine <= b.endLine,
    );
    if (idx >= 0) {
      pendingFocusLineRef.current = null;
      requestAnimationFrame(() => {
        const ta = textareaMapRef.current.get(idx);
        if (ta) {
          ta.focus();
          ta.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      });
    }
  }, [parsed.blocks, activeEdit]);

  // Outline click / relative anchor jump.
  useEffect(() => {
    if (!pendingAnchor || !tab || pendingAnchor.tabId !== tab.id) return;
    const container = scrollRef.current;
    if (!container) return;
    let attempts = 0;
    let timer: number | undefined;
    const attempt = () => {
      if (scrollToAnchorIn(container, pendingAnchor.anchor, 'smooth')) {
        clearPendingAnchor(pendingAnchor.nonce);
      } else if (++attempts < 10) {
        timer = window.setTimeout(attempt, 60);
      }
    };
    attempt();
    return () => {
      if (timer) window.clearTimeout(timer);
    };
  }, [pendingAnchor, tab?.id, tab?.content, clearPendingAnchor]);

  // Full-text search jump (`revealRequest`).
  useEffect(() => {
    if (!revealRequest || !tab || pathKey(revealRequest.path) !== pathKey(tab.path)) return;
    if (baseSnapshot.tabId !== tab.id) return;
    if (baseSnapshot.content !== tab.content) {
      if (activeEditRef.current) updateActiveEdit(null);
      return;
    }
    const container = scrollRef.current;
    if (!container) return;
    const line0 = Math.max(0, (revealRequest.line ?? 1) - 1);
    const column0 = Math.max(0, (revealRequest.column ?? 1) - 1);
    let idx = parsed.blocks.findIndex(
      (b) => !b.readonly && line0 >= b.startLine && line0 < Math.max(b.endLine, b.startLine + 1),
    );
    if (idx < 0) {
      idx = parsed.blocks.findIndex(
        (b) => line0 >= b.startLine && line0 < Math.max(b.endLine, b.startLine + 1),
      );
    }
    const query = revealRequest.query ?? '';
    const caseSensitive = Boolean(revealRequest.caseSensitive);
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.parallel-row'));
    if (idx < 0 && query) {
      // Footnote/frontmatter blocks can have no line mapping; fall back to rendered text.
      const haystack = caseSensitive ? query : query.toLowerCase();
      const textMatches = rows
        .map((row, rowIndex) => {
          const text = row.querySelector('.parallel-preview-body')?.textContent ?? '';
          return (caseSensitive ? text : text.toLowerCase()).includes(haystack)
            ? rowIndex
            : -1;
        })
        .filter((rowIndex) => rowIndex >= 0);
      // Prefer an unmapped readonly block (e.g. footnote definitions) over unrelated rows
      // that happen to contain the same query earlier in the document.
      idx =
        textMatches.find((rowIndex) => parsed.blocks[rowIndex]?.readonly) ??
        textMatches[0] ??
        -1;
    }
    if (idx >= 0 && query && parsed.blocks[idx]?.kind === 'meta') {
      // A footnote definition line can appear in both the raw "meta" row and the readonly
      // rendered footnote block; prefer the readonly block that actually displays the hit.
      const needle = caseSensitive ? query : query.toLowerCase();
      const readonlyMatch = rows.findIndex((row, rowIndex) => {
        if (!parsed.blocks[rowIndex]?.readonly) return false;
        const text = row.querySelector('.parallel-preview-body')?.textContent ?? '';
        return (caseSensitive ? text : text.toLowerCase()).includes(needle);
      });
      if (readonlyMatch >= 0) idx = readonlyMatch;
    }
    if (idx >= 0) {
      const block = parsed.blocks[idx];
      const row = rows[idx] ?? null;
      const ta = textareaMapRef.current.get(idx);
      const flashRow = () => {
        setFlashedRowIndex(idx);
        if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = window.setTimeout(() => {
          setFlashedRowIndex((previous) => (previous === idx ? null : previous));
          flashTimerRef.current = null;
        }, 1700);
      };

      if (block.readonly || !ta) {
        row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        if (block.readonly) flashRow();
      } else {
        const sourceLines = block.source.split('\n');
        const relativeLine = Math.max(
          0,
          Math.min(line0 - block.startLine, Math.max(0, sourceLines.length - 1)),
        );
        let lineStart = 0;
        for (let i = 0; i < relativeLine; i += 1) {
          lineStart += sourceLines[i].length + 1;
        }
        const lineText = sourceLines[relativeLine] ?? '';
        const column = Math.min(Math.max(column0, 0), lineText.length);
        let selectionStart = lineStart + column;
        let selectionEnd = selectionStart;
        if (query) {
          const haystack = caseSensitive ? lineText : lineText.toLowerCase();
          const needle = caseSensitive ? query : query.toLowerCase();
          if (haystack.slice(column, column + needle.length) === needle) {
            selectionEnd = selectionStart + query.length;
          } else {
            const occurrences: number[] = [];
            let from = 0;
            while (from <= haystack.length - needle.length) {
              const found = haystack.indexOf(needle, from);
              if (found < 0) break;
              occurrences.push(found);
              from = found + Math.max(1, needle.length);
            }
            if (occurrences.length > 0) {
              const closest = occurrences.reduce((best, candidate) =>
                Math.abs(candidate - column) < Math.abs(best - column) ? candidate : best,
              );
              selectionStart = lineStart + closest;
              selectionEnd = selectionStart + query.length;
            }
          }
        }
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(selectionStart, selectionEnd);
        row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        // Focusing a row creates its active edit state; re-apply the exact selection after commit.
        requestAnimationFrame(() => {
          const current = textareaMapRef.current.get(idx);
          if (!current) return;
          current.focus({ preventScroll: true });
          current.setSelectionRange(selectionStart, selectionEnd);
        });
      }
    }
    clearRevealRequest(revealRequest.nonce);
  }, [
    revealRequest,
    tab?.id,
    tab?.path,
    baseSnapshot.tabId,
    baseSnapshot.content,
    parsed.blocks,
    clearRevealRequest,
  ]);

  useEffect(() => {
    setMermaid(null);
  }, [tab?.id]);

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    },
    [],
  );

  const handleRowFocus = useCallback((rowIndex: number, block: RenderedBlock) => {
    if (block.readonly) return;
    const prev = activeEditRef.current;
    if (prev && prev.rowIndex === rowIndex) return;
    updateActiveEdit({
      rowIndex,
      startLine: block.startLine,
      endLine: block.endLine,
      draft: block.source,
    });
  }, [updateActiveEdit]);

  const handleRowChange = useCallback(
    (rowIndex: number, block: RenderedBlock, nextDraft: string) => {
      const currentTab = selectActiveTab(useAppStore.getState());
      if (!currentTab) return;

      const prev = activeEditRef.current;
      const startLine = prev && prev.rowIndex === rowIndex ? prev.startLine : block.startLine;
      const endLine = prev && prev.rowIndex === rowIndex ? prev.endLine : block.endLine;
      const result = replaceLineSlice(currentTab.content, startLine, endLine, nextDraft);
      if (result.ok) {
        selfContentRef.current = result.content;
        // Side effects stay outside the React state updater; writtenLineCount
        // reflects trailing-empty-line normalization from replaceLineSlice.
        setTabContent(currentTab.id, result.content);
      }
      const writtenLineCount = result.ok
        ? (result.writtenLineCount ?? Math.max(1, nextDraft.replace(/\r\n?/g, '\n').split('\n').length))
        : Math.max(1, endLine - startLine);
      updateActiveEdit({
        rowIndex,
        startLine,
        endLine: startLine + writtenLineCount,
        draft: nextDraft,
      });
    },
    [setTabContent, updateActiveEdit],
  );

  const handleRowBlur = useCallback(() => {
    updateActiveEdit(null);
    const currentTab = selectActiveTab(useAppStore.getState());
    if (currentTab) {
      selfContentRef.current = null;
      setBaseSnapshot({ tabId: currentTab.id, content: currentTab.content });
    }
  }, [updateActiveEdit]);

  const handleInsertBelow = useCallback(
    (rowIndex: number, block: RenderedBlock) => {
      const currentTab = selectActiveTab(useAppStore.getState());
      if (!currentTab) return;
      const curEnd =
        activeEdit && activeEdit.rowIndex === rowIndex ? activeEdit.endLine : block.endLine;
      const curDraft =
        activeEdit && activeEdit.rowIndex === rowIndex ? activeEdit.draft : block.source;
      const startLine =
        activeEdit && activeEdit.rowIndex === rowIndex ? activeEdit.startLine : block.startLine;
      const nextSlice = `${curDraft}\n\n新段落`;
      const result = replaceLineSlice(currentTab.content, startLine, curEnd, nextSlice);
      if (result.ok) {
        selfContentRef.current = null;
        pendingFocusLineRef.current = curEnd + 1;
        updateActiveEdit(null);
        setTabContent(currentTab.id, result.content);
        setBaseSnapshot({ tabId: currentTab.id, content: result.content });
      }
    },
    [activeEdit, setTabContent, updateActiveEdit],
  );

  const handleAppendBlock = useCallback(() => {
    const currentTab = selectActiveTab(useAppStore.getState());
    if (!currentTab) return;
    const base = currentTab.content.replace(/\r\n?/g, '\n');
    const prefix = base.length === 0 ? '' : base.endsWith('\n\n') ? '' : base.endsWith('\n') ? '\n' : '\n\n';
    const nextContent = `${base}${prefix}新段落\n`;
    const newLineIndex = nextContent.split('\n').length - 2;
    selfContentRef.current = null;
    pendingFocusLineRef.current = Math.max(0, newLineIndex);
    updateActiveEdit(null);
    setTabContent(currentTab.id, nextContent);
    setBaseSnapshot({ tabId: currentTab.id, content: nextContent });
  }, [setTabContent, updateActiveEdit]);

  const handleToggleCheckbox = useCallback(
    (startLine: number, endLine: number, occurrence: number) => {
      const currentTab = selectActiveTab(useAppStore.getState());
      if (!currentTab) return;
      const result = toggleTaskCheckboxAt(currentTab.content, startLine, endLine, occurrence);
      if (result.ok) {
        selfContentRef.current = null;
        updateActiveEdit(null);
        setTabContent(currentTab.id, result.content);
        setBaseSnapshot({ tabId: currentTab.id, content: result.content });
      }
    },
    [setTabContent, updateActiveEdit],
  );

  const startResizeSplit = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = scrollRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (moveEvent: MouseEvent) => {
      const pct = ((moveEvent.clientX - rect.left) / Math.max(1, rect.width)) * 100;
      setSplitPct(Math.min(68, Math.max(30, pct)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  if (!tab) return null;

  const gridStyle = {
    '--parallel-left-col': `${splitPct.toFixed(1)}%`,
  } as React.CSSProperties;

  return (
    <div className="parallel-split-shell" style={gridStyle}>
      <div className="parallel-col-headers" aria-hidden="true">
        <div className="parallel-col-header">
          <span className="eyebrow">SOURCE · 源码</span>
          <span className="parallel-col-count">{parsed.blocks.length} 块</span>
        </div>
        <div
          className="parallel-col-resizer"
          title="拖动调整左右比例"
          onMouseDown={startResizeSplit}
        />
        <div className="parallel-col-header">
          <span className="eyebrow">PREVIEW · 实时对照</span>
          <span className="parallel-col-hint">按段逐行对齐 · Ctrl+Enter 下方插段</span>
        </div>
      </div>

      <div ref={scrollRef} className="parallel-split-scroll">
        <div className="parallel-rows">
          {parsed.blocks.map((block, index) => {
            const isActive = activeEdit?.rowIndex === index;
            const isHovered = hoveredRow === index;
            const currentSource = isActive ? activeEdit.draft : block.source;
            const currentStart = isActive ? activeEdit.startLine : block.startLine;
            const currentEnd = isActive ? activeEdit.endLine : block.endLine;
            const currentHtml = isActive && activePreviewHtml !== null ? activePreviewHtml : block.html;

            return (
              <div
                key={block.key}
                className={`parallel-row${isActive ? ' active' : ''}${isHovered ? ' hovered' : ''}${
                  block.readonly ? ' readonly' : ''
                }${flashedRowIndex === index ? ' search-reveal-block-flash' : ''}`}
                onMouseEnter={() => setHoveredRow(index)}
                onMouseLeave={() => setHoveredRow((prev) => (prev === index ? null : prev))}
              >
                <div className="parallel-cell parallel-source-cell">
                  <ParallelSourceCell
                    value={currentSource}
                    startLine={currentStart}
                    endLine={currentEnd}
                    kind={block.kind}
                    readonly={block.readonly}
                    textareaRef={(el) => {
                      if (el) textareaMapRef.current.set(index, el);
                      else textareaMapRef.current.delete(index);
                    }}
                    onFocus={() => handleRowFocus(index, block)}
                    onBlur={handleRowBlur}
                    onChange={(next) => handleRowChange(index, block, next)}
                    onInsertBelow={() => handleInsertBelow(index, block)}
                  />
                </div>
                <div className="parallel-row-divider" aria-hidden="true" />
                <div className="parallel-cell parallel-preview-cell">
                  <ParallelPreviewCell
                    html={currentHtml}
                    theme={theme}
                    readonly={block.readonly}
                    onOpenLink={(href) => {
                      void openLink(href);
                    }}
                    onMermaidOpen={(svg, source) => setMermaid({ svg, source })}
                    onToggleCheckbox={handleToggleCheckbox}
                    onFocusSource={() => {
                      const ta = textareaMapRef.current.get(index);
                      ta?.focus();
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        <div className="parallel-footer-actions">
          <button
            type="button"
            className="parallel-add-block-btn"
            onClick={handleAppendBlock}
          >
            <Plus size={14} />
            <span>在末尾添加新段落</span>
          </button>
        </div>
      </div>

      {mermaid && (
        <Suspense fallback={null}>
          <MermaidModalLazy
            svg={mermaid.svg}
            source={mermaid.source}
            theme={theme}
            onClose={() => setMermaid(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
