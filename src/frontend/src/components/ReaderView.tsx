import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Pencil, Quote, Save, X } from 'lucide-react';
import { MarkdownContent, type EditableBlockRequest } from './MarkdownContent';
import { useMarkdownLinks } from './useMarkdownLinks';
import { isTabLoaded, selectActiveTab, useAppStore } from '../state/useAppStore';
import { copyText } from '../utils/clipboard';
import { clearSearchRevealHighlight, revealHitInReader } from '../utils/revealHit';
import { pathKey, relativePath } from '../utils/path';
import { scrollToAnchorIn } from '../utils/dom';
import { getLineSlice, replaceLineSlice, toggleTaskCheckboxAt } from '../utils/sourceBlocks';

const MermaidModalLazy = lazy(() =>
  import('./MermaidModal').then((module) => ({ default: module.MermaidModal })),
);

interface SelectionState {
  x: number;
  y: number;
  text: string;
}

interface HoveredBlockState {
  startLine: number;
  endLine: number;
  top: number;
  right: number;
  element: HTMLElement;
}

interface EditingBlockState {
  tabId: string;
  startLine: number;
  endLine: number;
  originalSlice: string;
  draft: string;
  top: number;
  left: number;
  width: number;
  minHeight: number;
  element: HTMLElement;
}

function parseRange(element: Element): { startLine: number; endLine: number } | null {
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

export function ReaderView() {
  const tab = useAppStore(selectActiveTab);
  const theme = useAppStore((state) => state.theme);
  const readerEditEnabled = useAppStore((state) => state.readerEditEnabled);
  const pendingAnchor = useAppStore((state) => state.pendingAnchor);
  const revealRequest = useAppStore((state) => state.revealRequest);
  const setHeadings = useAppStore((state) => state.setHeadings);
  const setScrollRatio = useAppStore((state) => state.setScrollRatio);
  const setTabContent = useAppStore((state) => state.setTabContent);
  const saveTab = useAppStore((state) => state.saveTab);
  const clearPendingAnchor = useAppStore((state) => state.clearPendingAnchor);
  const clearRevealRequest = useAppStore((state) => state.clearRevealRequest);
  const showToast = useAppStore((state) => state.showToast);

  const scrollRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const editorCardRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastTabIdRef = useRef<string | null>(null);
  const lastContentRef = useRef<string>('');
  const lastScrollTopRef = useRef(0);
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [mermaid, setMermaid] = useState<{ svg: string; source: string } | null>(null);
  const [hovered, setHovered] = useState<HoveredBlockState | null>(null);
  const [editing, setEditing] = useState<EditingBlockState | null>(null);
  const openLink = useMarkdownLinks(tab, scrollRef);

  // Restore / keep scroll position across tab switches & reloads.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !tab) return;
    const storeState = useAppStore.getState();
    const pendingReveal = storeState.revealRequest;
    const pendingAnchor = storeState.pendingAnchor;
    const hasRevealForTab = Boolean(
      pendingReveal && pathKey(pendingReveal.path) === pathKey(tab.path),
    );
    const hasAnchorForTab = Boolean(pendingAnchor && pendingAnchor.tabId === tab.id);
    if (lastTabIdRef.current !== tab.id) {
      lastTabIdRef.current = tab.id;
      lastContentRef.current = tab.content;
      // A search hit / outline anchor from this open is about to scroll; never let the
      // historical ratio restore (including its trailing rAF) pull the viewport back.
      if (hasRevealForTab || hasAnchorForTab) return;
      const ratio = useAppStore.getState().scrollByFile[pathKey(tab.path)] ?? 0;
      const apply = () => {
        const currentElement = scrollRef.current;
        if (!currentElement) return;
        currentElement.scrollTop =
          ratio * Math.max(0, currentElement.scrollHeight - currentElement.clientHeight);
        lastScrollTopRef.current = currentElement.scrollTop;
      };
      apply();
      const raf = requestAnimationFrame(apply);
      return () => cancelAnimationFrame(raf);
    }
    if (hasRevealForTab || hasAnchorForTab) {
      lastContentRef.current = tab.content;
      return;
    }
    if (lastContentRef.current !== tab.content) {
      lastContentRef.current = tab.content;
      const top = lastScrollTopRef.current;
      element.scrollTop = top;
      const raf = requestAnimationFrame(() => {
        if (scrollRef.current === element) element.scrollTop = top;
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [tab?.id, tab?.content]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !tab) return;
    let raf = 0;
    const onScroll = () => {
      lastScrollTopRef.current = element.scrollTop;
      setSelection((previous) => (previous ? null : previous));
      setHovered((previous) => (previous ? null : previous));
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        const max = element.scrollHeight - element.clientHeight;
        if (max > 0) setScrollRatio(tab.path, element.scrollTop / max);
      });
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      element.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [tab?.id, tab?.path, setScrollRatio]);

  useEffect(() => {
    setMermaid(null);
    setSelection(null);
    setHovered(null);
    setEditing(null);
  }, [tab?.id]);

  // Clear the persistent cross-session search highlight when leaving this tab / view.
  useEffect(() => {
    clearSearchRevealHighlight();
    return () => clearSearchRevealHighlight();
  }, [tab?.id]);

  // Exiting edit mode cleanly closes any active inline editor and hover pill.
  useEffect(() => {
    if (!readerEditEnabled) {
      setHovered(null);
      setEditing(null);
    }
  }, [readerEditEnabled]);

  // Dim the underlying DOM node while its inline editor overlay is open.
  useEffect(() => {
    if (!editing) return;
    const node = editing.element;
    node.setAttribute('data-inline-editing', 'true');
    return () => {
      node.removeAttribute('data-inline-editing');
    };
  }, [editing]);

  // Auto-focus and auto-size the inline textarea.
  useLayoutEffect(() => {
    if (!editing) return;
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(editing.minHeight, ta.scrollHeight)}px`;
  }, [editing?.draft, editing?.minHeight, Boolean(editing)]);

  useEffect(() => {
    if (!editing) return;
    const ta = textareaRef.current;
    if (!ta) return;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, [editing?.tabId, editing?.startLine, editing?.endLine]);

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

  useEffect(() => {
    if (!revealRequest || !tab || pathKey(revealRequest.path) !== pathKey(tab.path)) return;
    const container = scrollRef.current;
    if (!container) return;
    const result = revealHitInReader(container, tab.content, revealRequest);
    if (result.ok) {
      lastScrollTopRef.current = container.scrollTop;
      lastContentRef.current = tab.content;
    } else {
      const targetLabel = revealRequest.query
        ? `“${revealRequest.query}”`
        : revealRequest.line
          ? `第 ${revealRequest.line} 行`
          : '目标';
      showToast(
        `已打开文件，但未在渲染正文中定位到${targetLabel}；可切换到分屏或源码按行定位。`,
        'info',
      );
    }
    clearRevealRequest(revealRequest.nonce);
  }, [
    revealRequest,
    tab?.id,
    tab?.path,
    tab?.content,
    clearRevealRequest,
    showToast,
  ]);

  const openBlockEditor = useCallback(
    (request: EditableBlockRequest) => {
      if (!tab || !stageRef.current) return;
      const stageRect = stageRef.current.getBoundingClientRect();
      const blockRect = request.element.getBoundingClientRect();
      const originalSlice = getLineSlice(tab.content, request.startLine, request.endLine);
      const top = Math.max(0, blockRect.top - stageRect.top - 8);
      const left = Math.max(8, blockRect.left - stageRect.left - 12);
      const maxWidth = Math.max(260, stageRect.width - left - 12);
      const width = Math.min(maxWidth, Math.max(blockRect.width + 24, 340));
      setHovered(null);
      setSelection(null);
      setEditing({
        tabId: tab.id,
        startLine: request.startLine,
        endLine: request.endLine,
        originalSlice,
        draft: originalSlice,
        top,
        left,
        width,
        minHeight: Math.max(48, Math.min(blockRect.height + 8, 420)),
        element: request.element,
      });
    },
    [tab],
  );

  const commitInlineEdit = useCallback(
    async (alsoSave: boolean) => {
      if (!editing) return;
      const currentTab = useAppStore.getState().tabs.find((item) => item.id === editing.tabId);
      if (!currentTab) {
        setEditing(null);
        return;
      }
      if (editing.draft === editing.originalSlice) {
        setEditing(null);
        if (alsoSave) await saveTab(currentTab.id);
        return;
      }
      const result = replaceLineSlice(
        currentTab.content,
        editing.startLine,
        editing.endLine,
        editing.draft,
        editing.originalSlice,
      );
      if (!result.ok) {
        if (result.reason === 'stale') {
          showToast('文件内容已被外部更新，请重新打开该块编辑。', 'error');
        } else {
          showToast('无法定位该文本块的行范围。', 'error');
        }
        setEditing(null);
        return;
      }
      setTabContent(currentTab.id, result.content);
      setEditing(null);
      if (alsoSave) {
        await saveTab(currentTab.id);
      }
    },
    [editing, saveTab, setTabContent, showToast],
  );

  // Clicking outside the inline editor commits edits cleanly (or closes if unchanged).
  useEffect(() => {
    if (!editing) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && editorCardRef.current?.contains(target)) return;
      void commitInlineEdit(false);
    };
    window.addEventListener('mousedown', onPointerDown, true);
    return () => window.removeEventListener('mousedown', onPointerDown, true);
  }, [editing, commitInlineEdit]);

  const handleToggleCheckbox = useCallback(
    (startLine: number, endLine: number, occurrence: number) => {
      if (!tab || !readerEditEnabled) return;
      const result = toggleTaskCheckboxAt(tab.content, startLine, endLine, occurrence);
      if (result.ok) setTabContent(tab.id, result.content);
    },
    [tab, readerEditEnabled, setTabContent],
  );

  const handleStageMouseMove = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!readerEditEnabled || editing || !stageRef.current) return;
      const target = event.target as Element | null;
      if (!target) return;
      if (target.closest('.inline-edit-pill, .inline-block-editor')) return;
      const block = target.closest('[data-src-start][data-src-end]') as HTMLElement | null;
      if (!block || !stageRef.current.contains(block)) {
        setHovered((prev) => (prev ? null : prev));
        return;
      }
      const range = parseRange(block);
      if (!range) {
        setHovered((prev) => (prev ? null : prev));
        return;
      }
      if (hovered?.element === block) return;
      const stageRect = stageRef.current.getBoundingClientRect();
      const blockRect = block.getBoundingClientRect();
      setHovered({
        startLine: range.startLine,
        endLine: range.endLine,
        top: Math.max(4, blockRect.top - stageRect.top + 4),
        right: Math.max(8, stageRect.right - blockRect.right + 4),
        element: block,
      });
    },
    [readerEditEnabled, editing, hovered?.element],
  );

  const captureSelection = useCallback(() => {
    if (editing) {
      setSelection(null);
      return;
    }
    const currentSelection = window.getSelection();
    if (!currentSelection || currentSelection.rangeCount === 0 || currentSelection.isCollapsed) {
      setSelection(null);
      return;
    }
    const range = currentSelection.getRangeAt(0);
    const text = currentSelection.toString().trim();
    const container = scrollRef.current;
    if (!text || !container || !container.contains(range.commonAncestorContainer)) {
      setSelection(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelection(null);
      return;
    }
    const width = 124;
    const height = 38;
    const x = Math.min(Math.max(rect.left + rect.width / 2 - width / 2, 8), window.innerWidth - width - 8);
    const y = rect.top > height + 20 ? rect.top - height - 8 : rect.bottom + 10;
    setSelection({ x, y, text });
  }, [editing]);

  async function copyQuote() {
    if (!selection || !tab) return;
    const relative = relativePath(tab.rootPath, tab.path);
    const quoted = selection.text
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join('\n');
    const payload = `${quoted}\n\n— \`${relative}\``;
    const ok = await copyText(payload);
    if (ok) {
      showToast('已复制引用片段', 'success');
      setSelection(null);
      window.getSelection()?.removeAllRanges();
    } else {
      showToast('复制失败', 'error');
    }
  }

  function handleInlineKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setEditing(null);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      void commitInlineEdit(false);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      void commitInlineEdit(true);
      return;
    }
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${target.value.slice(0, start)}  ${target.value.slice(end)}`;
      setEditing((prev) => (prev ? { ...prev, draft: next } : prev));
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = start + 2;
          textareaRef.current.selectionEnd = start + 2;
        }
      });
    }
  }

  // The wrapper shows the loading state; never render a placeholder empty document as content.
  if (!tab || !isTabLoaded(tab) || tab.loading) return null;

  return (
    <div className="reader-pane">
      <div
        ref={scrollRef}
        className="reader-scroll"
        onMouseDown={() => clearSearchRevealHighlight(scrollRef.current)}
        onMouseUp={captureSelection}
        onKeyUp={captureSelection}
      >
        <div
          ref={stageRef}
          className={`reader-content-stage${readerEditEnabled ? ' editable' : ''}`}
          onMouseMove={handleStageMouseMove}
          onMouseLeave={() => setHovered(null)}
        >
          <MarkdownContent
            content={tab.content}
            filePath={tab.path}
            theme={theme}
            editable={readerEditEnabled}
            onHeadings={setHeadings}
            onOpenLink={(href) => {
              void openLink(href);
            }}
            onMermaidOpen={(svg, source) => setMermaid({ svg, source })}
            onToggleCheckbox={handleToggleCheckbox}
            onRequestBlockEdit={openBlockEditor}
          />
          {readerEditEnabled && hovered && !editing && (
            <button
              type="button"
              className="inline-edit-pill"
              style={{ top: hovered.top, right: hovered.right }}
              title="编辑该块（或直接双击）"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                openBlockEditor({
                  startLine: hovered.startLine,
                  endLine: hovered.endLine,
                  element: hovered.element,
                })
              }
            >
              <Pencil size={12} />
              <span>编辑</span>
            </button>
          )}
          {editing && (
            <div
              ref={editorCardRef}
              className="inline-block-editor"
              style={{
                top: editing.top,
                left: editing.left,
                width: editing.width,
              }}
            >
              <div className="inline-block-editor-bar">
                <span className="inline-block-line-chip">
                  L{editing.startLine + 1}–L{Math.max(editing.startLine + 1, editing.endLine)}
                </span>
                <div className="inline-block-editor-actions">
                  <button
                    type="button"
                    className="inline-action-btn"
                    title="取消 (Esc)"
                    onClick={() => setEditing(null)}
                  >
                    <X size={13} />
                    <span>取消</span>
                  </button>
                  <button
                    type="button"
                    className="inline-action-btn"
                    title="应用到文档 (Ctrl+Enter)"
                    onClick={() => void commitInlineEdit(false)}
                  >
                    <Check size={13} />
                    <span>完成</span>
                  </button>
                  <button
                    type="button"
                    className="inline-action-btn primary"
                    title="应用并保存到磁盘 (Ctrl+S)"
                    onClick={() => void commitInlineEdit(true)}
                  >
                    <Save size={13} />
                    <span>保存</span>
                  </button>
                </div>
              </div>
              <textarea
                ref={textareaRef}
                className="inline-block-textarea"
                value={editing.draft}
                spellCheck={false}
                onChange={(event) =>
                  setEditing((prev) => (prev ? { ...prev, draft: event.target.value } : prev))
                }
                onKeyDown={handleInlineKeyDown}
              />
            </div>
          )}
        </div>
      </div>
      {selection && (
        <div
          className="selection-toolbar"
          style={{ left: selection.x, top: selection.y }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <Quote size={14} />
          <button type="button" onClick={() => void copyQuote()} title="复制为带文件路径的 Markdown 引用">
            复制引用
          </button>
        </div>
      )}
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
