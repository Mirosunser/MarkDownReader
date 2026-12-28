import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ListTree,
  Search,
  X,
} from 'lucide-react';
import { selectActiveTab, useAppStore } from '../state/useAppStore';
import type { Heading } from '../types';
import { scrollToAnchorIn } from '../utils/dom';

interface OutlineNode extends Heading {
  children: OutlineNode[];
}

type OutlineMaxLevel = 2 | 3 | 6;

const LEVEL_FILTERS: Array<{ maxLevel: OutlineMaxLevel; label: string; title: string }> = [
  { maxLevel: 6, label: '全部', title: '显示全部层级标题' },
  { maxLevel: 2, label: 'H1-H2', title: '仅显示 H1-H2 标题' },
  { maxLevel: 3, label: 'H1-H3', title: '仅显示 H1-H3 标题' },
];

/** Turn the flat rendered heading list into a nested TOC using heading levels. */
function buildOutlineTree(headings: Heading[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const heading of headings) {
    const node: OutlineNode = { ...heading, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) stack.pop();
    if (stack.length > 0) stack[stack.length - 1].children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

function collectParentIds(nodes: OutlineNode[], result: string[] = []): string[] {
  for (const node of nodes) {
    if (node.children.length > 0) {
      result.push(node.id);
      collectParentIds(node.children, result);
    }
  }
  return result;
}

function collectParents(nodes: OutlineNode[], parent: string | null, result: Map<string, string>): void {
  for (const node of nodes) {
    if (parent) result.set(node.id, parent);
    collectParents(node.children, node.id, result);
  }
}

function subtreeContains(node: OutlineNode, id: string): boolean {
  if (node.id === id) return true;
  return node.children.some((child) => subtreeContains(child, id));
}

export interface OutlinePanelProps {
  header?: ReactNode;
  horizontal?: boolean;
}

export function OutlinePanel({ header, horizontal = false }: OutlinePanelProps) {
  const headings = useAppStore((state) => state.headings);
  const activeTab = useAppStore(selectActiveTab);
  const viewMode = useAppStore((state) => state.viewMode);
  const splitLayout = useAppStore((state) => state.splitLayout);
  const setViewMode = useAppStore((state) => state.setViewMode);
  const setOutlineOpen = useAppStore((state) => state.setOutlineOpen);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [maxLevel, setMaxLevel] = useState<OutlineMaxLevel>(6);
  const [titleFilter, setTitleFilter] = useState('');

  // Level + text filtering happen before the tree is rebuilt so hidden levels
  // never leave dangling parents behind.
  const visibleHeadings = useMemo(() => {
    const query = titleFilter.trim().toLowerCase();
    return headings.filter((heading) => {
      if (heading.level > maxLevel) return false;
      if (query && !heading.text.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [headings, maxLevel, titleFilter]);

  const visibleHeadingsRef = useRef(visibleHeadings);
  visibleHeadingsRef.current = visibleHeadings;

  const tree = useMemo(() => buildOutlineTree(visibleHeadings), [visibleHeadings]);
  const parentIds = useMemo(() => collectParentIds(tree), [tree]);
  const parentById = useMemo(() => {
    const map = new Map<string, string>();
    collectParents(tree, null, map);
    return map;
  }, [tree]);
  const hasCollapsed = parentIds.some((id) => collapsedIds.has(id));
  const allCollapsed = parentIds.length > 0 && parentIds.every((id) => collapsedIds.has(id));
  const isFiltered = maxLevel !== 6 || titleFilter.trim().length > 0;

  // A fresh document starts with the whole TOC expanded and no text filter.
  useEffect(() => {
    setCollapsedIds(new Set());
    setTitleFilter('');
  }, [activeTab?.id]);

  // If the active heading is hidden by a level/text filter, fall back to the
  // first visible heading so the outline always highlights something valid.
  useEffect(() => {
    setActiveId((previous) => {
      if (visibleHeadings.length === 0) return null;
      if (previous && visibleHeadings.some((heading) => heading.id === previous)) return previous;
      return visibleHeadings[0].id;
    });
  }, [visibleHeadings]);

  // Keep the active heading visible if scrolling moves into a collapsed subtree.
  useEffect(() => {
    if (!activeId) return;
    const ancestors: string[] = [];
    let parent = parentById.get(activeId);
    while (parent) {
      ancestors.push(parent);
      parent = parentById.get(parent);
    }
    if (ancestors.length === 0) return;
    setCollapsedIds((previous) => {
      if (!ancestors.some((id) => previous.has(id))) return previous;
      const next = new Set(previous);
      for (const id of ancestors) next.delete(id);
      return next;
    });
  }, [activeId, parentById]);

  // Scroll spy: highlight the heading currently at the top of the reading
  // container. It reads the latest visible list from a ref so a filter change
  // does not re-run the spy and jump away from the first visible heading.
  useEffect(() => {
    if (headings.length === 0) return;
    if (viewMode === 'source') return;
    const selector =
      viewMode === 'reader'
        ? '.reader-scroll'
        : splitLayout === 'parallel'
          ? '.parallel-split-scroll'
          : '.preview-scroll';
    const container = document.querySelector<HTMLElement>(selector);
    if (!container) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const candidates = visibleHeadingsRef.current;
      if (candidates.length === 0) return;
      const top = container.getBoundingClientRect().top + 130;
      let current = candidates[0]?.id ?? null;
      const maxScroll = container.scrollHeight - container.clientHeight;
      const atBottom = maxScroll > 0 && maxScroll - container.scrollTop <= 4;
      if (atBottom) {
        for (let index = candidates.length - 1; index >= 0; index -= 1) {
          const element = document.getElementById(candidates[index].id);
          if (element && container.contains(element)) {
            current = candidates[index].id;
            break;
          }
        }
        setActiveId((previous) => (previous === current ? previous : current));
        return;
      }
      for (const heading of candidates) {
        const element = document.getElementById(heading.id);
        if (!element || !container.contains(element)) continue;
        if (element.getBoundingClientRect().top <= top) current = heading.id;
        else break;
      }
      setActiveId((previous) => (previous === current ? previous : current));
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(update);
    };
    update();
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [headings, activeTab?.id, activeTab?.content, viewMode, splitLayout, horizontal]);

  function goToHeading(heading: Heading) {
    setActiveId(heading.id);
    const splitSelector = splitLayout === 'parallel' ? '.parallel-split-scroll' : '.preview-scroll';
    if (viewMode === 'source') {
      setViewMode('split');
      window.setTimeout(() => {
        const container = document.querySelector<HTMLElement>(splitSelector);
        scrollToAnchorIn(container, heading.id, 'smooth');
      }, 180);
      return;
    }
    const container = document.querySelector<HTMLElement>(
      viewMode === 'reader' ? '.reader-scroll' : splitSelector,
    );
    scrollToAnchorIn(container, heading.id, 'smooth');
  }

  function toggleNode(node: OutlineNode) {
    const willCollapse = !collapsedIds.has(node.id);
    if (willCollapse && activeId && node.children.some((child) => subtreeContains(child, activeId))) {
      setActiveId(node.id);
    }
    setCollapsedIds((previous) => {
      const next = new Set(previous);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  }

  function expandAll() {
    setCollapsedIds(new Set());
  }

  function collapseAll() {
    if (parentIds.length === 0) return;
    if (activeId) {
      let topId = activeId;
      let parent = parentById.get(topId);
      while (parent) {
        topId = parent;
        parent = parentById.get(topId);
      }
      setActiveId(topId);
    }
    setCollapsedIds(new Set(parentIds));
  }

  function clearFilters() {
    setTitleFilter('');
    setMaxLevel(6);
  }

  function renderNode(node: OutlineNode, depth: number): ReactNode {
    const hasChildren = node.children.length > 0;
    const collapsed = collapsedIds.has(node.id);
    const active = activeId === node.id;
    return (
      <div key={node.id} className="outline-node">
        <div
          className={`outline-row${active ? ' active' : ''}`}
          style={{ paddingLeft: `${depth * 12}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              className="outline-toggle"
              aria-expanded={!collapsed}
              aria-label={`${collapsed ? '展开' : '折叠'}子标题：${node.text}`}
              title={collapsed ? '展开子标题' : '折叠子标题'}
              onClick={(event) => {
                event.stopPropagation();
                toggleNode(node);
              }}
            >
              {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            </button>
          ) : (
            <span className="outline-toggle-spacer" aria-hidden="true" />
          )}
          <button
            type="button"
            className={`outline-item level-${node.level}${active ? ' active' : ''}`}
            title={node.text}
            onClick={() => goToHeading(node)}
          >
            <span className="outline-item-label">{node.text}</span>
          </button>
        </div>
        {hasChildren && !collapsed && (
          <div className="outline-children" role="group">
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  }

  return (
    <aside
      className={`outline-panel wb-outline-panel${horizontal ? ' outline-horizontal' : ''}`}
      aria-label="文档大纲"
    >
      {header ?? (
        <div className="outline-header">
          <div className="outline-title">
            <ListTree size={16} />
            <span>大纲</span>
            {headings.length > 0 && <span className="outline-count">{headings.length}</span>}
          </div>
          <div className="outline-header-actions">
            <button
              type="button"
              className="icon-button"
              title="隐藏大纲"
              aria-label="隐藏大纲"
              onClick={() => setOutlineOpen(false)}
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}

      <div className="outline-tools">
        <div className="outline-tools-row">
          <div
            className="segmented outline-level-filter"
            role="group"
            aria-label="标题层级过滤"
          >
            {LEVEL_FILTERS.map((item) => (
              <button
                key={item.maxLevel}
                type="button"
                className={maxLevel === item.maxLevel ? 'active' : ''}
                aria-pressed={maxLevel === item.maxLevel}
                title={item.title}
                onClick={() => setMaxLevel(item.maxLevel)}
              >
                {item.label}
              </button>
            ))}
          </div>
          {!horizontal && (
            <div className="outline-actions">
              <button
                type="button"
                className="btn btn-small btn-ghost outline-action"
                title="展开全部标题"
                aria-label="全部展开"
                disabled={!hasCollapsed}
                onClick={expandAll}
              >
                <ChevronsUpDown size={14} />
                <span>全部展开</span>
              </button>
              <button
                type="button"
                className="btn btn-small btn-ghost outline-action"
                title="折叠全部标题"
                aria-label="全部折叠"
                disabled={parentIds.length === 0 || allCollapsed}
                onClick={collapseAll}
              >
                <ChevronsDownUp size={14} />
                <span>全部折叠</span>
              </button>
            </div>
          )}
        </div>
        <div className="filter-box outline-filter-input">
          <Search size={13} />
          <input
            type="text"
            value={titleFilter}
            placeholder="筛选标题…"
            spellCheck={false}
            aria-label="筛选标题"
            onChange={(event) => setTitleFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && titleFilter) {
                event.stopPropagation();
                setTitleFilter('');
              }
            }}
          />
          {titleFilter && (
            <button
              type="button"
              title="清除标题筛选"
              aria-label="清除标题筛选"
              onClick={() => setTitleFilter('')}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      <div className={`outline-scroll${horizontal ? ' outline-scroll-horizontal' : ''}`}>
        {headings.length === 0 ? (
          <div className="outline-empty">
            <ListTree size={22} />
            <span>当前文档没有标题</span>
          </div>
        ) : visibleHeadings.length === 0 ? (
          <div className="outline-empty outline-empty-filtered">
            {titleFilter.trim() ? <Search size={22} /> : <ListTree size={22} />}
            <span>
              {titleFilter.trim()
                ? `没有匹配“${titleFilter.trim()}”的标题`
                : '当前层级下没有标题'}
            </span>
            {isFiltered && (
              <button type="button" className="btn btn-small btn-ghost" onClick={clearFilters}>
                清除筛选
              </button>
            )}
          </div>
        ) : horizontal ? (
          <nav className="outline-flat" aria-label="标题目录">
            {visibleHeadings.map((heading) => {
              const active = activeId === heading.id;
              return (
                <button
                  key={heading.id}
                  type="button"
                  className={`outline-flat-item level-${heading.level}${active ? ' active' : ''}`}
                  title={heading.text}
                  aria-current={active ? 'location' : undefined}
                  onClick={() => goToHeading(heading)}
                >
                  <span className="outline-flat-level">H{heading.level}</span>
                  <span className="outline-flat-label">{heading.text}</span>
                </button>
              );
            })}
          </nav>
        ) : (
          <nav className="outline-list" aria-label="标题目录">
            {tree.map((node) => renderNode(node, 0))}
          </nav>
        )}
      </div>
    </aside>
  );
}
