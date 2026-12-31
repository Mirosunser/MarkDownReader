import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { selectActiveTab, useAppStore } from '../state/useAppStore';
import {
  applyDocFindHighlights,
  clearDocFindHighlights,
  collectDocFindMatches,
  getInitialFindSelection,
  type DocFindMatch,
} from '../utils/docFind';

interface DocumentFindBarProps {
  containerRef: RefObject<HTMLDivElement | null>;
}

export function DocumentFindBar({ containerRef }: DocumentFindBarProps) {
  const open = useAppStore((state) => state.docFindOpen);
  const focusNonce = useAppStore((state) => state.docFindFocusNonce);
  const closeDocFind = useAppStore((state) => state.closeDocFind);
  const activeTab = useAppStore(selectActiveTab);
  const viewMode = useAppStore((state) => state.viewMode);
  const splitLayout = useAppStore((state) => state.splitLayout);
  const diffOpen = useAppStore((state) => state.diffOpen);

  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const matchesRef = useRef<DocFindMatch[]>([]);
  const activeIndexRef = useRef(0);
  const lastQueryKeyRef = useRef('');

  // Auto-close when there is no active document or when switching to source mode
  // (source mode uses CodeMirror's built-in find & replace bar).
  useEffect(() => {
    if (!open) return;
    if (!activeTab || (!diffOpen && viewMode === 'source')) {
      closeDocFind();
    }
  }, [open, activeTab, diffOpen, viewMode, closeDocFind]);

  // Focus input and optionally seed from current text selection whenever Ctrl+F triggers.
  useEffect(() => {
    if (!open) return;
    const selected = getInitialFindSelection();
    if (selected) {
      const selNode = window.getSelection()?.anchorNode;
      const inFindBar =
        selNode instanceof Element
          ? Boolean(selNode.closest('.doc-find-bar'))
          : Boolean(selNode?.parentElement?.closest('.doc-find-bar'));
      if (!inFindBar) setQuery(selected);
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [open, focusNonce]);

  const recompute = useCallback(
    (shouldScroll: boolean) => {
      const container = containerRef.current;
      if (!open || !container || !query) {
        matchesRef.current = [];
        activeIndexRef.current = 0;
        setMatchCount(0);
        setActiveIndex(0);
        clearDocFindHighlights(container);
        return;
      }

      const found = collectDocFindMatches(container, query, caseSensitive);
      matchesRef.current = found;
      setMatchCount(found.length);

      if (found.length === 0) {
        activeIndexRef.current = 0;
        setActiveIndex(0);
        clearDocFindHighlights(container);
        return;
      }

      const queryKey = `${activeTab?.id ?? ''}|${viewMode}|${splitLayout}|${diffOpen}|${caseSensitive}|${query}`;
      const queryChanged = queryKey !== lastQueryKeyRef.current;
      lastQueryKeyRef.current = queryKey;

      const nextIndex = queryChanged
        ? 0
        : Math.min(activeIndexRef.current, found.length - 1);
      activeIndexRef.current = nextIndex;
      setActiveIndex(nextIndex);
      applyDocFindHighlights(container, found, nextIndex, shouldScroll || queryChanged);
    },
    [containerRef, open, query, caseSensitive, activeTab?.id, viewMode, splitLayout, diffOpen],
  );

  // Recompute after React commits DOM changes (tab switch, edit, view toggle, query edit).
  useEffect(() => {
    if (!open) {
      matchesRef.current = [];
      clearDocFindHighlights(containerRef.current);
      return;
    }
    const raf = requestAnimationFrame(() => recompute(false));
    return () => cancelAnimationFrame(raf);
  }, [open, recompute, activeTab?.content, containerRef]);

  // Clear highlights on unmount.
  useEffect(() => {
    const container = containerRef.current;
    return () => {
      clearDocFindHighlights(container);
    };
  }, [containerRef]);

  const stepMatch = useCallback(
    (delta: 1 | -1) => {
      const container = containerRef.current;
      if (!container || !query) return;
      // Re-scan lazily if DOM changed or previous list is empty.
      const matches = collectDocFindMatches(container, query, caseSensitive);
      matchesRef.current = matches;
      setMatchCount(matches.length);
      if (matches.length === 0) {
        activeIndexRef.current = 0;
        setActiveIndex(0);
        clearDocFindHighlights(container);
        return;
      }
      const next = (activeIndexRef.current + delta + matches.length) % matches.length;
      activeIndexRef.current = next;
      setActiveIndex(next);
      applyDocFindHighlights(container, matches, next, true);
    },
    [containerRef, query, caseSensitive],
  );

  // Escape closes the find bar from anywhere when no modal is open.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.modal-backdrop, .quick-open-backdrop, .mermaid-modal-backdrop')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      closeDocFind();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, closeDocFind]);

  if (!open || !activeTab) return null;

  const hasQuery = query.length > 0;
  const noResults = hasQuery && matchCount === 0;

  return (
    <div
      className="doc-find-bar"
      role="search"
      aria-label="文档内查找"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className={`doc-find-input-wrap${noResults ? ' no-results' : ''}`}>
        <Search size={14} className="doc-find-icon" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              stepMatch(event.shiftKey ? -1 : 1);
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              stepMatch(1);
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              stepMatch(-1);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              closeDocFind();
            }
          }}
          placeholder="在当前文档中查找…"
          spellCheck={false}
          autoComplete="off"
          aria-label="在当前文档中查找"
        />
        {hasQuery && (
          <span className={`doc-find-count${noResults ? ' empty' : ''}`} aria-live="polite">
            {noResults ? '无结果' : `${activeIndex + 1} / ${matchCount}`}
          </span>
        )}
      </div>

      <button
        type="button"
        className={`doc-find-btn doc-find-case${caseSensitive ? ' active' : ''}`}
        aria-pressed={caseSensitive}
        title="区分大小写"
        aria-label="区分大小写"
        onClick={() => setCaseSensitive((prev) => !prev)}
      >
        Aa
      </button>

      <button
        type="button"
        className="doc-find-btn"
        title="上一处 (Shift+Enter / ↑)"
        aria-label="上一处匹配"
        disabled={matchCount === 0}
        onClick={() => stepMatch(-1)}
      >
        <ChevronUp size={15} />
      </button>

      <button
        type="button"
        className="doc-find-btn"
        title="下一处 (Enter / ↓)"
        aria-label="下一处匹配"
        disabled={matchCount === 0}
        onClick={() => stepMatch(1)}
      >
        <ChevronDown size={15} />
      </button>

      <button
        type="button"
        className="doc-find-btn doc-find-close"
        title="关闭查找 (Esc)"
        aria-label="关闭查找"
        onClick={closeDocFind}
      >
        <X size={15} />
      </button>
    </div>
  );
}
