import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, LoaderCircle, Search } from 'lucide-react';
import { invoke } from '../bridge/host';
import { useAppStore } from '../state/useAppStore';
import type { FileNode } from '../types';
import { relativePath } from '../utils/path';

interface FlatFile {
  path: string;
  name: string;
  relative: string;
  dir: string;
}

interface ScoredFile {
  file: FlatFile;
  score: number;
}

function flattenTree(node: FileNode, root: string, out: FlatFile[]): void {
  if (!node.isDirectory) {
    const relative = relativePath(root, node.path);
    const slash = relative.lastIndexOf('/');
    out.push({
      path: node.path,
      name: node.name,
      relative,
      dir: slash >= 0 ? relative.slice(0, slash) : '',
    });
    return;
  }
  for (const child of node.children ?? []) flattenTree(child, root, out);
}

function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  const direct = t.indexOf(q);
  if (direct >= 0) {
    return 1000 - direct * 2 + (direct === 0 ? 160 : 0) + Math.max(0, 60 - t.length);
  }
  let qi = 0;
  let last = -1;
  let score = 0;
  for (let i = 0; i < t.length && qi < q.length; i += 1) {
    if (t[i] === q[qi]) {
      score += last >= 0 && i === last + 1 ? 18 : 6;
      if (last < 0) score += Math.max(0, 35 - i);
      last = i;
      qi += 1;
    }
  }
  return qi === q.length ? score : null;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase();
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const flags = new Set<number>();
  const direct = lower.indexOf(q);
  if (direct >= 0) {
    let index = direct;
    while (index >= 0) {
      for (let i = index; i < index + q.length; i += 1) flags.add(i);
      index = lower.indexOf(q, index + q.length);
    }
  } else {
    let qi = 0;
    for (let i = 0; i < lower.length && qi < q.length; i += 1) {
      if (lower[i] === q[qi]) {
        flags.add(i);
        qi += 1;
      }
    }
  }
  if (flags.size === 0) return <>{text}</>;
  const nodes: Array<{ text: string; marked: boolean }> = [];
  for (let i = 0; i < text.length; i += 1) {
    const marked = flags.has(i);
    const last = nodes[nodes.length - 1];
    if (last && last.marked === marked) last.text += text[i];
    else nodes.push({ text: text[i], marked });
  }
  return (
    <>
      {nodes.map((node, index) =>
        node.marked ? <mark key={index}>{node.text}</mark> : <span key={index}>{node.text}</span>,
      )}
    </>
  );
}

export function QuickOpenModal() {
  const open = useAppStore((state) => state.quickOpenOpen);
  const currentRoot = useAppStore((state) => state.currentRoot);
  const openFile = useAppStore((state) => state.openFile);
  const setQuickOpenOpen = useAppStore((state) => state.setQuickOpenOpen);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [files, setFiles] = useState<FlatFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelected(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!currentRoot) {
      setFiles([]);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void invoke<FileNode>('fs.listTree', { rootPath: currentRoot, onlyMarkdown: true })
      .then((tree) => {
        if (cancelled) return;
        const flat: FlatFile[] = [];
        flattenTree(tree, currentRoot, flat);
        setFiles(flat);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, currentRoot]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setQuickOpenOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [open, setQuickOpenOpen]);

  const results = useMemo<ScoredFile[]>(() => {
    const q = query.trim();
    if (!q) return files.slice(0, 200).map((file) => ({ file, score: 0 }));
    const scored: ScoredFile[] = [];
    for (const file of files) {
      const nameScore = fuzzyScore(q, file.name);
      const pathScore = fuzzyScore(q, file.relative);
      if (nameScore === null && pathScore === null) continue;
      const score = (nameScore === null ? -200 : nameScore + 500) + (pathScore ?? 0);
      scored.push({ file, score });
    }
    scored.sort((a, b) => b.score - a.score || a.file.relative.length - b.file.relative.length);
    return scored.slice(0, 120);
  }, [files, query]);

  useEffect(() => {
    setSelected(0);
  }, [query, files]);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  if (!open) return null;

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((value) => Math.min(results.length - 1, value + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((value) => Math.max(0, value - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = results[selected];
      if (chosen) {
        setQuickOpenOpen(false);
        void openFile(chosen.file.path);
      }
    }
  }

  function openResult(file: FlatFile) {
    setQuickOpenOpen(false);
    void openFile(file.path);
  }

  return createPortal(
    <div
      className="quick-open-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setQuickOpenOpen(false);
      }}
    >
      <div className="quick-open" role="dialog" aria-modal="true" aria-label="快速打开文件">
        <div className="quick-open-input-row">
          <Search size={19} />
          <input
            ref={inputRef}
            className="quick-open-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="输入文件名或路径，快速打开…"
            spellCheck={false}
            autoComplete="off"
          />
          {loading && <LoaderCircle size={17} className="spin" />}
          <kbd>Esc</kbd>
        </div>
        <div className="quick-open-results" role="listbox" ref={listRef}>
          {!currentRoot ? (
            <div className="quick-open-empty">尚未添加根目录，请先选择一个文件夹。</div>
          ) : error ? (
            <div className="quick-open-empty error">无法读取文件列表：{error}</div>
          ) : loading && files.length === 0 ? (
            <div className="quick-open-empty">
              <LoaderCircle size={18} className="spin" /> 正在索引文件…
            </div>
          ) : results.length === 0 ? (
            <div className="quick-open-empty">没有匹配的文件</div>
          ) : (
            results.map(({ file }, index) => (
              <button
                key={file.path}
                ref={index === selected ? selectedRef : undefined}
                type="button"
                role="option"
                aria-selected={index === selected}
                className={`quick-open-item${index === selected ? ' selected' : ''}`}
                onMouseEnter={() => setSelected(index)}
                onClick={() => openResult(file)}
                title={file.path}
              >
                <FileText size={16} className="quick-open-file-icon" />
                <span className="quick-open-name">
                  <HighlightedText text={file.name} query={query} />
                </span>
                {file.dir && (
                  <span className="quick-open-dir">
                    <HighlightedText text={file.dir} query={query} />
                  </span>
                )}
              </button>
            ))
          )}
        </div>
        <div className="quick-open-footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>Enter</kbd> 打开
          </span>
          <span>
            <kbd>Esc</kbd> 关闭
          </span>
          <span className="quick-open-count">
            {results.length} / {files.length}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
