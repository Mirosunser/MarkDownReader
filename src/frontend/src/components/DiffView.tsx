import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { diffLines } from 'diff';
import { Check, ChevronDown, ChevronUp, GitCompare, X } from 'lucide-react';
import { selectActiveTab, useAppStore } from '../state/useAppStore';
import { isTabDirty } from '../state/useAppStore';
import { linesOfChange } from '../utils/diff';

type RowType = 'context' | 'added' | 'removed';

interface DiffRow {
  index: number;
  type: RowType;
  text: string;
  oldNo: number | null;
  newNo: number | null;
  block: number | null;
}

interface RowGroup {
  kind: 'context' | 'change';
  rows: DiffRow[];
  hasPrev?: boolean;
  hasNext?: boolean;
  block?: number;
  anchorBlock?: number | null;
}

function rowMarker(type: RowType): string {
  if (type === 'added') return '+';
  if (type === 'removed') return '−';
  return ' ';
}

export function DiffView() {
  const tab = useAppStore(selectActiveTab);
  const override = useAppStore((state) => state.diffOverride);
  const closeDiff = useAppStore((state) => state.closeDiff);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<number>>(new Set());
  const [currentBlock, setCurrentBlock] = useState(0);

  const before = override?.before ?? tab?.prevSnapshot ?? '';
  const after = override?.after ?? tab?.content ?? '';
  const beforeLabel = override?.beforeLabel ?? '上一版本';
  const afterLabel = override?.afterLabel ?? (tab && isTabDirty(tab) ? '当前编辑' : '当前内容');

  const rows = useMemo<DiffRow[]>(() => {
    const result: DiffRow[] = [];
    const parts = diffLines(before, after);
    let oldNo = 1;
    let newNo = 1;
    let block = -1;
    let inChange = false;
    let index = 0;
    for (const part of parts) {
      const lines = linesOfChange(part.value);
      if (part.added || part.removed) {
        if (!inChange) {
          block += 1;
          inChange = true;
        }
        for (const text of lines) {
          if (part.added) {
            result.push({ index: index++, type: 'added', text, oldNo: null, newNo: newNo++, block });
          } else {
            result.push({ index: index++, type: 'removed', text, oldNo: oldNo++, newNo: null, block });
          }
        }
      } else {
        inChange = false;
        for (const text of lines) {
          result.push({
            index: index++,
            type: 'context',
            text,
            oldNo: oldNo++,
            newNo: newNo++,
            block: null,
          });
        }
      }
    }
    return result;
  }, [before, after]);

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const row of rows) {
      if (row.type === 'added') added += 1;
      else if (row.type === 'removed') removed += 1;
    }
    return { added, removed };
  }, [rows]);

  const blockCount = useMemo(
    () => rows.reduce((max, row) => (row.block !== null ? Math.max(max, row.block + 1) : max), 0),
    [rows],
  );

  const groups = useMemo<RowGroup[]>(() => {
    const result: RowGroup[] = [];
    const seenBlocks = new Set<number>();
    let i = 0;
    while (i < rows.length) {
      const row = rows[i];
      if (row.type === 'context') {
        let j = i;
        while (j < rows.length && rows[j].type === 'context') j += 1;
        result.push({
          kind: 'context',
          rows: rows.slice(i, j),
          hasPrev: i > 0,
          hasNext: j < rows.length,
        });
        i = j;
      } else {
        let j = i;
        const block = row.block as number;
        while (
          j < rows.length &&
          (rows[j].type === 'added' || rows[j].type === 'removed') &&
          rows[j].block === block
        ) {
          j += 1;
        }
        result.push({
          kind: 'change',
          rows: rows.slice(i, j),
          block,
          anchorBlock: seenBlocks.has(block) ? null : block,
        });
        seenBlocks.add(block);
        i = j;
      }
    }
    return result;
  }, [rows]);

  useEffect(() => {
    setExpandedGroups(new Set());
    setCurrentBlock(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [before, after]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || blockCount === 0) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const top = element.getBoundingClientRect().top + 110;
      let best = 0;
      for (let i = 0; i < blockCount; i += 1) {
        const target = document.getElementById(`diff-block-${i}`);
        if (!target) continue;
        if (target.getBoundingClientRect().top <= top) best = i;
        else break;
      }
      setCurrentBlock(best);
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(update);
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      element.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [blockCount, groups]);

  function jumpTo(index: number) {
    if (blockCount === 0) return;
    const next = Math.max(0, Math.min(blockCount - 1, index));
    setCurrentBlock(next);
    document.getElementById(`diff-block-${next}`)?.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    });
  }

  function renderRow(row: DiffRow, id?: string): ReactNode {
    return (
      <div
        id={id}
        key={row.index}
        className={`diff-row diff-row-${row.type}`}
      >
        <span className="diff-no diff-no-old">{row.oldNo ?? ''}</span>
        <span className="diff-no diff-no-new">{row.newNo ?? ''}</span>
        <span className="diff-sign">{rowMarker(row.type)}</span>
        <span className="diff-text">{row.text || '\u00A0'}</span>
      </div>
    );
  }

  function expandGroup(groupIndex: number) {
    setExpandedGroups((previous) => {
      const next = new Set(previous);
      next.add(groupIndex);
      return next;
    });
  }

  const elements: ReactNode[] = [];
  groups.forEach((group, groupIndex) => {
    if (group.kind === 'change') {
      group.rows.forEach((row, rowIndex) => {
        elements.push(
          renderRow(
            row,
            rowIndex === 0 && group.anchorBlock !== null && group.anchorBlock !== undefined
              ? `diff-block-${group.anchorBlock}`
              : undefined,
          ),
        );
      });
      return;
    }
    const contextRows = group.rows;
    const foldable = contextRows.length > 6 && !expandedGroups.has(groupIndex);
    if (!foldable) {
      for (const row of contextRows) elements.push(renderRow(row));
      return;
    }
    const leading = !group.hasPrev && group.hasNext;
    const trailing = group.hasPrev && !group.hasNext;
    const hidden = contextRows.length - (leading || trailing ? 3 : 6);
    const foldButton = (
      <button
        type="button"
        key={`fold-${groupIndex}`}
        className="diff-fold"
        onClick={() => expandGroup(groupIndex)}
      >
        <ChevronDown size={14} />
        展开 {hidden} 行未变内容
      </button>
    );
    if (leading) {
      elements.push(foldButton);
      for (const row of contextRows.slice(-3)) elements.push(renderRow(row));
    } else if (trailing) {
      for (const row of contextRows.slice(0, 3)) elements.push(renderRow(row));
      elements.push(foldButton);
    } else {
      for (const row of contextRows.slice(0, 3)) elements.push(renderRow(row));
      elements.push(foldButton);
      for (const row of contextRows.slice(-3)) elements.push(renderRow(row));
    }
  });

  if (!tab) return null;
  const noChanges = stats.added === 0 && stats.removed === 0;

  return (
    <div className="diff-view" role="region" aria-label="行级差异">
      <div className="diff-header">
        <div className="diff-heading">
          <div className="diff-icon">
            <GitCompare size={20} />
          </div>
          <div className="diff-heading-text">
            <strong>行级变更</strong>
            <span className="diff-subtitle" title={`${beforeLabel} → ${afterLabel}`}>
              {beforeLabel} → {afterLabel}
            </span>
          </div>
        </div>
        <div className="diff-stats" aria-label={`新增 ${stats.added} 行，删除 ${stats.removed} 行`}>
          <span className="diff-stat-added">+{stats.added}</span>
          <span className="diff-stat-sep">/</span>
          <span className="diff-stat-removed">-{stats.removed}</span>
        </div>
        <div className="diff-nav">
          <button
            type="button"
            className="btn btn-ghost btn-small"
            disabled={blockCount === 0 || currentBlock <= 0}
            onClick={() => jumpTo(currentBlock - 1)}
            title="跳到上一处变更"
          >
            <ChevronUp size={15} />
            上一处
          </button>
          <span className="diff-nav-counter">
            {blockCount > 0 ? `${currentBlock + 1} / ${blockCount}` : '0 / 0'}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            disabled={blockCount === 0 || currentBlock >= blockCount - 1}
            onClick={() => jumpTo(currentBlock + 1)}
            title="跳到下一处变更"
          >
            下一处
            <ChevronDown size={15} />
          </button>
        </div>
        <button type="button" className="btn btn-ghost btn-small diff-exit" onClick={closeDiff}>
          <X size={15} />
          退出 Diff
        </button>
      </div>

      {noChanges ? (
        <div className="diff-empty">
          <div className="diff-empty-icon">
            <Check size={26} />
          </div>
          <strong>内容一致，没有差异</strong>
          <span>{beforeLabel} 与 {afterLabel} 完全相同。</span>
        </div>
      ) : (
        <div className="diff-scroll" ref={scrollRef}>
          <div className="diff-rows">{elements}</div>
        </div>
      )}
    </div>
  );
}
