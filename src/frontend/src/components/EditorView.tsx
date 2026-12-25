import { useDeferredValue, useEffect, useRef, useState } from 'react';
import { EditorState, Transaction } from '@codemirror/state';
import {
  drawSelection,
  dropCursor,
  EditorView as CodeMirrorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { oneDark } from '@codemirror/theme-one-dark';
import { MarkdownContent } from './MarkdownContent';
import { MermaidModal } from './MermaidModal';
import { ParallelSplitView } from './ParallelSplitView';
import { useMarkdownLinks } from './useMarkdownLinks';
import { renderMarkdown } from '../markdown/renderer';
import { selectActiveTab, useAppStore } from '../state/useAppStore';
import type { Theme } from '../types';
import { scrollToAnchorIn } from '../utils/dom';
import { pathKey } from '../utils/path';
import { syncEditorToPreview, syncPreviewToEditor } from '../utils/splitScrollSync';

function makeEditorTheme(theme: Theme) {
  return CodeMirrorView.theme(
    {
      '&': {
        height: '100%',
        backgroundColor: 'var(--editor-bg)',
        color: 'var(--text)',
        fontSize: '14.5px',
      },
      '&.cm-focused': { outline: 'none' },
      '.cm-scroller': {
        fontFamily: 'var(--font-mono)',
        lineHeight: '1.7',
        overflow: 'auto',
      },
      '.cm-content': {
        caretColor: 'var(--accent)',
        padding: '18px 0 120px',
      },
      '.cm-line': { padding: '0 18px 0 10px' },
      '.cm-gutters': {
        backgroundColor: 'var(--editor-gutter)',
        color: 'var(--muted)',
        borderRight: '1px solid var(--border)',
      },
      '.cm-activeLine': { backgroundColor: 'var(--hover-bg)' },
      '.cm-activeLineGutter': {
        backgroundColor: 'var(--hover-bg)',
        color: 'var(--text)',
      },
      '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
        backgroundColor: 'var(--selection-bg) !important',
      },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
      '.cm-search': { fontSize: '13px' },
      '.cm-textfield': {
        backgroundColor: 'var(--input-bg)',
        color: 'var(--text)',
        border: '1px solid var(--border)',
        borderRadius: '5px',
        padding: '3px 7px',
      },
      '.cm-button': {
        backgroundImage: 'none',
        backgroundColor: 'var(--surface-2)',
        color: 'var(--text)',
        border: '1px solid var(--border)',
        borderRadius: '5px',
        padding: '2px 8px',
      },
      '.cm-panels': {
        backgroundColor: 'var(--surface)',
        color: 'var(--text)',
        borderColor: 'var(--border)',
      },
      '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
      '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
      '.cm-tooltip': {
        backgroundColor: 'var(--surface)',
        color: 'var(--text)',
        border: '1px solid var(--border)',
      },
      '.cm-matchingBracket': {
        backgroundColor: 'var(--accent-soft)',
        outline: '1px solid var(--accent)',
      },
    },
    { dark: theme === 'dark' },
  );
}

export function EditorView() {
  const tab = useAppStore(selectActiveTab);
  const theme = useAppStore((state) => state.theme);
  const viewMode = useAppStore((state) => state.viewMode);
  const splitLayout = useAppStore((state) => state.splitLayout);
  const setSplitLayout = useAppStore((state) => state.setSplitLayout);
  const setTabContent = useAppStore((state) => state.setTabContent);
  const setHeadings = useAppStore((state) => state.setHeadings);
  const pendingAnchor = useAppStore((state) => state.pendingAnchor);
  const clearPendingAnchor = useAppStore((state) => state.clearPendingAnchor);
  const revealRequest = useAppStore((state) => state.revealRequest);
  const clearRevealRequest = useAppStore((state) => state.clearRevealRequest);

  const isParallelSplit = viewMode === 'split' && splitLayout === 'parallel';

  const editorHostRef = useRef<HTMLDivElement>(null);
  const editorViewRef = useRef<CodeMirrorView | null>(null);
  const previewScrollRef = useRef<HTMLDivElement>(null);
  const [mermaid, setMermaid] = useState<{ svg: string; source: string } | null>(null);
  const deferredContent = useDeferredValue(tab?.content ?? '');
  const openLink = useMarkdownLinks(tab, previewScrollRef);

  useEffect(() => {
    if (isParallelSplit) return;
    const host = editorHostRef.current;
    if (!host || !tab) return;
    const tabId = tab.id;
    const state = EditorState.create({
      doc: tab.content,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        dropCursor(),
        CodeMirrorView.lineWrapping,
        markdown(),
        bracketMatching(),
        indentOnInput(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        search({ top: true }),
        keymap.of([
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          indentWithTab,
          { key: 'Mod-h', run: openSearchPanel },
        ]),
        CodeMirrorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          const text = update.state.doc.toString();
          const store = useAppStore.getState();
          const current = store.tabs.find((item) => item.id === tabId);
          if (current && current.content !== text) store.setTabContent(tabId, text);
        }),
        CodeMirrorView.theme({ '.cm-scroller': { fontFamily: 'var(--font-mono)' } }),
        ...(theme === 'dark' ? [oneDark] : []),
        makeEditorTheme(theme),
      ],
    });
    const view = new CodeMirrorView({ state, parent: host });
    editorViewRef.current = view;
    const observer = new ResizeObserver(() => view.requestMeasure());
    observer.observe(host);
    return () => {
      observer.disconnect();
      view.destroy();
      if (editorViewRef.current === view) editorViewRef.current = null;
    };
  }, [tab?.id, theme, isParallelSplit]);

  // Keep CodeMirror in sync with external reloads / accepted disk versions.
  useEffect(() => {
    const view = editorViewRef.current;
    if (!view || !tab) return;
    const current = view.state.doc.toString();
    if (current === tab.content) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: tab.content },
      annotations: Transaction.addToHistory.of(false),
    });
  }, [tab?.id, tab?.content]);

  // Locate a search hit in the editor.
  useEffect(() => {
    if (!revealRequest || !tab || pathKey(revealRequest.path) !== pathKey(tab.path)) return;
    const view = editorViewRef.current;
    if (!view) return;
    const lineNumber = Math.min(Math.max(revealRequest.line ?? 1, 1), view.state.doc.lines);
    const line = view.state.doc.line(lineNumber);
    const columnOffset = Math.min(Math.max((revealRequest.column ?? 1) - 1, 0), line.length);
    const pos = line.from + columnOffset;
    view.dispatch({
      selection: { anchor: pos },
      effects: CodeMirrorView.scrollIntoView(pos, { y: 'center' }),
    });
    view.focus();
    clearRevealRequest(revealRequest.nonce);
  }, [revealRequest, tab?.id, tab?.path, clearRevealRequest]);

  // Two-way block-aligned scroll sync for continuous split preview (source line ↔ rendered block).
  useEffect(() => {
    if (viewMode !== 'split' || isParallelSplit) return;
    const view = editorViewRef.current;
    const preview = previewScrollRef.current;
    if (!view || !preview) return;
    const scroller = view.scrollDOM;
    let activeSource: 'editor' | 'preview' | null = null;
    let clearTimer: number | null = null;
    let raf = 0;

    const armLock = (source: 'editor' | 'preview') => {
      activeSource = source;
      if (clearTimer !== null) window.clearTimeout(clearTimer);
      clearTimer = window.setTimeout(() => {
        activeSource = null;
        clearTimer = null;
      }, 110);
    };

    const onEditorScroll = () => {
      if (activeSource === 'preview') return;
      armLock('editor');
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (activeSource !== 'editor') return;
        syncEditorToPreview(view, preview);
      });
    };

    const onPreviewScroll = () => {
      if (activeSource === 'editor') return;
      armLock('preview');
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (activeSource !== 'preview') return;
        syncPreviewToEditor(view, preview);
      });
    };

    // Align immediately when entering split view.
    const initRaf = requestAnimationFrame(() => {
      syncEditorToPreview(view, preview);
    });

    scroller.addEventListener('scroll', onEditorScroll, { passive: true });
    preview.addEventListener('scroll', onPreviewScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onEditorScroll);
      preview.removeEventListener('scroll', onPreviewScroll);
      cancelAnimationFrame(initRaf);
      if (raf) cancelAnimationFrame(raf);
      if (clearTimer !== null) window.clearTimeout(clearTimer);
    };
  }, [viewMode, tab?.id, isParallelSplit]);

  useEffect(() => {
    if (!pendingAnchor || !tab || pendingAnchor.tabId !== tab.id || viewMode !== 'split' || isParallelSplit) return;
    const container = previewScrollRef.current;
    if (!container) return;
    let attempts = 0;
    let timer: number | undefined;
    const attempt = () => {
      if (scrollToAnchorIn(container, pendingAnchor.anchor, 'smooth')) {
        clearPendingAnchor(pendingAnchor.nonce);
      } else if (++attempts < 12) {
        timer = window.setTimeout(attempt, 60);
      }
    };
    attempt();
    return () => {
      if (timer) window.clearTimeout(timer);
    };
  }, [pendingAnchor, tab?.id, tab?.content, viewMode, clearPendingAnchor]);

  // Keep the outline useful even in source-only mode.
  useEffect(() => {
    if (viewMode !== 'source' || !tab) return;
    const timer = window.setTimeout(() => {
      try {
        const result = renderMarkdown(tab.content, { filePath: tab.path });
        setHeadings(result.headings);
      } catch {
        // renderer is defensive; keep the previous outline if something unexpected happens
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [viewMode, tab?.content, tab?.path, setHeadings]);

  useEffect(() => {
    setMermaid(null);
  }, [tab?.id]);

  if (!tab) return null;

  return (
    <div className="editor-view-container">
      {viewMode === 'split' && (
        <div className="split-layout-bar">
          <div className="split-layout-switch" role="group" aria-label="分屏排布方式">
            <button
              type="button"
              className={splitLayout === 'parallel' ? 'active' : ''}
              onClick={() => setSplitLayout('parallel')}
              title="中英对照翻译式：每段源码与渲染结果左右逐行精确对齐"
            >
              段落对照
            </button>
            <button
              type="button"
              className={splitLayout === 'continuous' ? 'active' : ''}
              onClick={() => setSplitLayout('continuous')}
              title="传统连续分屏：左侧完整 CodeMirror 编辑器，右侧连续预览"
            >
              连续源码
            </button>
          </div>
          <span className="split-layout-caption">
            {splitLayout === 'parallel'
              ? '段落对照模式 · 左侧编辑源码，右侧同排实时渲染对齐'
              : '连续源码模式 · 支持 Ctrl+F/H 全文查找替换与双向锚点滚动'}
          </span>
        </div>
      )}
      {isParallelSplit ? (
        <ParallelSplitView />
      ) : (
        <div className={`editor-shell mode-${viewMode}`}>
          <div className="editor-pane">
            <div ref={editorHostRef} className="editor-host" />
          </div>
          {viewMode === 'split' && (
            <>
              <div className="split-divider" aria-hidden="true" />
              <div className="preview-pane">
                <div ref={previewScrollRef} className="preview-scroll">
                  <MarkdownContent
                    content={deferredContent}
                    filePath={tab.path}
                    theme={theme}
                    onHeadings={setHeadings}
                    onOpenLink={(href) => {
                      void openLink(href);
                    }}
                    onMermaidOpen={(svg, source) => setMermaid({ svg, source })}
                  />
                </div>
              </div>
            </>
          )}
          {mermaid && (
            <MermaidModal
              svg={mermaid.svg}
              source={mermaid.source}
              theme={theme}
              onClose={() => setMermaid(null)}
            />
          )}
        </div>
      )}
    </div>
  );
}
