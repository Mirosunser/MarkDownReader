import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ListTree,
  X,
} from 'lucide-react';
import { selectActiveTab, useAppStore } from '../state/useAppStore';
import type { Heading } from '../types';
import { scrollToAnchorIn } from '../utils/dom';

interface OutlineNode extends Heading {
  children: OutlineNode[];
}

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

export function OutlinePanel() {
  const headings = useAppStore((state) => state.headings);
  const activeTab = useAppStore(selectActiveTab);
  const viewMode = useAppStore((state) => state.viewMode);
  const splitLayout = useAppStore((state) => state.splitLayout);
  const setViewMode = useAppStore((state) => state.setViewMode);
  const setOutlineOpen = useAppStore((state) => state.setOutlineOpen);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());

  const tree = useMemo(() => buildOutlineTree(headings), [headings]);
  const parentIds = useMemo(() => collectParentIds(tree), [tree]);
  const parentById = useMemo(() => {
    const map = new Map<string, string>();
    collectParents(tree, null, map);
    return map;
  }, [tree]);
  const allCollapsed = parentIds.length > 0 && parentIds.every((id) => collapsedIds.has(id));

  // A fresh document starts with the whole TOC expanded.
  useEffect(() => {
    setCollapsedIds(new Set());
  }, [activeTab?.id]);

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

  useEffect(() => {
    setActiveId(headings[0]?.id ?? null);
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
      const top = container.getBoundingClientRect().top + 130;
      let current = headings[0]?.id ?? null;
      const maxScroll = container.scrollHeight - container.clientHeight;
      const atBottom = maxScroll > 0 && maxScroll - container.scrollTop <= 4;
      if (atBottom) {
        for (let index = headings.length - 1; index >= 0; index -= 1) {
          const element = document.getElementById(headings[index].id);
          if (element && container.contains(element)) {
            current = headings[index].id;
            break;
          }
        }
        setActiveId((previous) => (previous === current ? previous : current));
        return;
      }
      for (const heading of headings) {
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
  }, [headings, activeTab?.id, activeTab?.content, viewMode, splitLayout]);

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

  function toggleAllChildren() {
    if (allCollapsed) {
      setCollapsedIds(new Set());
      return;
    }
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
    <aside className="outline-panel" aria-label="文档大纲">
      <div className="outline-header">
        <div className="outline-title">
          <ListTree size={16} />
          <span>大纲</span>
          {headings.length > 0 && <span className="outline-count">{headings.length}</span>}
        </div>
        <div className="outline-header-actions">
          {parentIds.length > 0 && (
            <button
              type="button"
              className="icon-button outline-fold-all"
              title={allCollapsed ? '展开全部子标题' : '折叠全部子标题'}
              aria-label={allCollapsed ? '展开全部子标题' : '折叠全部子标题'}
              onClick={toggleAllChildren}
            >
              {allCollapsed ? <ChevronsUpDown size={15} /> : <ChevronsDownUp size={15} />}
            </button>
          )}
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
      <div className="outline-scroll">
        {headings.length === 0 ? (
          <div className="outline-empty">
            <ListTree size={22} />
            <span>当前文档没有标题</span>
          </div>
        ) : (
          <nav className="outline-list" aria-label="标题目录">
            {tree.map((node) => renderNode(node, 0))}
          </nav>
        )}
      </div>
    </aside>
  );
}
