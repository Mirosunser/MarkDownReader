import { createNodeId } from './parser';
import type { MindMapTemplate, OutlineDoc, OutlineNode, OutlineNodeKind } from './types';

export interface NodeLocation {
  node: OutlineNode;
  parent: OutlineNode;
  index: number;
}

export function cloneNode(node: OutlineNode): OutlineNode {
  return {
    ...node,
    children: node.children.map(cloneNode),
  };
}

export function cloneDoc(doc: OutlineDoc): OutlineDoc {
  return {
    ...doc,
    root: cloneNode(doc.root),
  };
}

export function findNode(root: OutlineNode, id: string): OutlineNode | null {
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export function findNodeWithParent(root: OutlineNode, id: string): NodeLocation | null {
  for (let i = 0; i < root.children.length; i += 1) {
    const child = root.children[i];
    if (child.id === id) {
      return { node: child, parent: root, index: i };
    }
    const nested = findNodeWithParent(child, id);
    if (nested) return nested;
  }
  return null;
}

export function getAncestorIds(root: OutlineNode, targetId: string): string[] {
  const path: string[] = [];
  const walk = (node: OutlineNode): boolean => {
    path.push(node.id);
    if (node.id === targetId) return true;
    for (const child of node.children) {
      if (walk(child)) return true;
    }
    path.pop();
    return false;
  };
  return walk(root) ? path : [root.id];
}

export function isDescendant(root: OutlineNode, ancestorId: string, candidateId: string): boolean {
  const ancestor = findNode(root, ancestorId);
  if (!ancestor) return false;
  return findNode(ancestor, candidateId) !== null;
}

export function countDescendants(node: OutlineNode, showRaw: boolean): number {
  let count = 0;
  for (const child of node.children) {
    if (!showRaw && child.kind === 'raw') continue;
    count += 1 + countDescendants(child, showRaw);
  }
  return count;
}

export function collectAllCollapsibleIds(root: OutlineNode, showRaw: boolean): Set<string> {
  const ids = new Set<string>();
  const walk = (node: OutlineNode) => {
    const visibleChildren = showRaw ? node.children : node.children.filter((c) => c.kind !== 'raw');
    if (node.kind !== 'document' && visibleChildren.length > 0) {
      ids.add(node.id);
    }
    for (const child of visibleChildren) walk(child);
  };
  walk(root);
  return ids;
}

export interface FlattenedNode {
  node: OutlineNode;
  depth: number;
  parentId: string;
  hasChildren: boolean;
  hiddenChildCount: number;
}

export function flattenVisibleNodes(
  root: OutlineNode,
  collapsedIds: Set<string>,
  showRaw: boolean,
): FlattenedNode[] {
  const result: FlattenedNode[] = [];
  const walk = (parent: OutlineNode, depth: number) => {
    for (const child of parent.children) {
      if (!showRaw && child.kind === 'raw') continue;
      const visibleChildren = showRaw ? child.children : child.children.filter((c) => c.kind !== 'raw');
      const hasChildren = visibleChildren.length > 0;
      const isCollapsed = collapsedIds.has(child.id);
      result.push({
        node: child,
        depth,
        parentId: parent.id,
        hasChildren,
        hiddenChildCount: isCollapsed ? countDescendants(child, showRaw) : 0,
      });
      if (hasChildren && !isCollapsed) {
        walk(child, depth + 1);
      }
    }
  };
  walk(root, 0);
  return result;
}

function makeDefaultChild(parent: OutlineNode, text = '新主题'): OutlineNode {
  if (parent.kind === 'document') {
    return {
      id: createNodeId('h'),
      kind: 'heading',
      text,
      level: 1,
      children: [],
    };
  }
  if (parent.kind === 'heading') {
    // A heading that already contains sub-headings must get another sibling
    // heading: appending a list item at the end would be re-parsed as a child
    // of the last sub-heading instead of this heading.
    if (parent.level < 6 && parent.children.some((child) => child.kind === 'heading')) {
      return {
        id: createNodeId('h'),
        kind: 'heading',
        text,
        level: parent.level + 1,
        children: [],
      };
    }
    return {
      id: createNodeId('l'),
      kind: 'list',
      text,
      level: 0,
      marker: '-',
      children: [],
    };
  }
  return {
    id: createNodeId('l'),
    kind: parent.kind === 'task' ? 'task' : 'list',
    text,
    level: parent.level + 1,
    marker: parent.marker || '-',
    checked: parent.kind === 'task' ? false : undefined,
    children: [],
  };
}

function recalcHeadingLevels(node: OutlineNode, minLevel: number): void {
  if (node.kind === 'heading') {
    const nextLevel = Math.max(1, Math.min(6, minLevel));
    node.level = nextLevel;
    for (const child of node.children) {
      if (child.kind === 'heading') {
        recalcHeadingLevels(child, Math.min(6, nextLevel + 1));
      }
    }
  }
}

function shiftHeadingLevels(node: OutlineNode, delta: number): void {
  if (node.kind === 'heading') {
    node.level = Math.max(1, Math.min(6, node.level + delta));
  }
  for (const child of node.children) shiftHeadingLevels(child, delta);
}

/**
 * Keep non-heading children before heading children. Markdown re-parses any
 * list/quote/table/paragraph after a nested heading as belonging to that
 * heading's subtree, so placing them after a heading child would corrupt the
 * logical tree on the next round-trip.
 */
function insertChildStable(parent: OutlineNode, index: number, child: OutlineNode): void {
  let at = Math.max(0, Math.min(index, parent.children.length));
  if (child.kind !== 'heading') {
    const firstHeading = parent.children.findIndex((item) => item.kind === 'heading');
    if (firstHeading >= 0 && at > firstHeading) at = firstHeading;
  }
  parent.children.splice(at, 0, child);
}

export function updateNodeText(doc: OutlineDoc, id: string, text: string): OutlineDoc {
  const next = cloneDoc(doc);
  const node = findNode(next.root, id);
  if (!node) return doc;
  if (node.kind === 'document') {
    // The virtual document root is not serialized. Materialize it as a real H1
    // so editing the center topic on a document without a unique H1 is durable.
    const title = text.trim();
    if (!title || node.text === text) return doc;
    node.text = title;
    const children = node.children;
    // Existing top-level H1s become H2s under the newly materialized H1.
    for (const child of children) {
      if (child.kind === 'heading' && child.level === 1) shiftHeadingLevels(child, 1);
    }
    const firstChild = children[0];
    const heading: OutlineNode = {
      id: createNodeId('h'),
      kind: 'heading',
      text: title,
      level: 1,
      blankBefore: firstChild?.blankBefore ?? 0,
      children,
    };
    if (firstChild) firstChild.blankBefore = 0;
    node.children = [heading];
    return next;
  }
  if (node.kind === 'raw') {
    if ((node.rawMarkdown ?? '') === text) return doc;
    node.rawMarkdown = text;
    node.text = text.split('\n')[0]?.trim().slice(0, 80) || node.rawLabel || '内容块';
  } else {
    if (node.text === text) return doc;
    node.text = text;
  }
  return next;
}

export function updateNodeNote(doc: OutlineDoc, id: string, note: string): OutlineDoc {
  const next = cloneDoc(doc);
  const node = findNode(next.root, id);
  if (!node || node.kind === 'raw' || node.kind === 'document') return doc;
  const nextNote = note.trim().length > 0 ? note : undefined;
  if (node.note === nextNote) return doc;
  node.note = nextNote;
  return next;
}

export function toggleTaskChecked(doc: OutlineDoc, id: string): OutlineDoc {
  const next = cloneDoc(doc);
  const node = findNode(next.root, id);
  if (!node) return doc;
  if (node.kind === 'task') {
    node.checked = !node.checked;
  } else if (node.kind === 'list') {
    node.kind = 'task';
    node.checked = true;
  }
  return next;
}

export function toggleNodeTaskMode(doc: OutlineDoc, id: string): OutlineDoc {
  const next = cloneDoc(doc);
  const node = findNode(next.root, id);
  if (!node || node.kind === 'document' || node.kind === 'heading' || node.kind === 'raw') {
    return doc;
  }
  if (node.kind === 'task') {
    node.kind = 'list';
    node.checked = undefined;
  } else {
    node.kind = 'task';
    node.checked = false;
  }
  return next;
}

export function insertSibling(
  doc: OutlineDoc,
  targetId: string,
  position: 'before' | 'after' = 'after',
  text = '',
): { doc: OutlineDoc; newNodeId: string | null } {
  const next = cloneDoc(doc);
  const loc = findNodeWithParent(next.root, targetId);
  if (!loc) return { doc, newNodeId: null };

  const target = loc.node;
  const kind: OutlineNodeKind =
    target.kind === 'heading' ? 'heading' : target.kind === 'task' ? 'task' : 'list';
  const newNode: OutlineNode = {
    id: createNodeId(kind === 'heading' ? 'h' : 'l'),
    kind,
    text,
    level: target.level,
    marker: kind === 'heading' ? undefined : target.marker || '-',
    checked: kind === 'task' ? false : undefined,
    children: [],
  };

  const insertAt = position === 'before' ? loc.index : loc.index + 1;
  insertChildStable(loc.parent, insertAt, newNode);
  return { doc: next, newNodeId: newNode.id };
}

export function insertChild(
  doc: OutlineDoc,
  parentId: string,
  text = '新主题',
): { doc: OutlineDoc; newNodeId: string | null } {
  const next = cloneDoc(doc);
  const parent = findNode(next.root, parentId);
  if (!parent || parent.kind === 'raw') return { doc, newNodeId: null };
  const child = makeDefaultChild(parent, text);
  insertChildStable(parent, parent.children.length, child);
  return { doc: next, newNodeId: child.id };
}

export function deleteNode(
  doc: OutlineDoc,
  id: string,
  collapsedIds?: Set<string>,
  showRaw = true,
): { doc: OutlineDoc; focusId: string } {
  if (id === 'root') return { doc, focusId: 'root' };
  const flatBefore = flattenVisibleNodes(doc.root, collapsedIds ?? new Set(), showRaw);
  const flatIdx = flatBefore.findIndex((item) => item.node.id === id);

  const next = cloneDoc(doc);
  const loc = findNodeWithParent(next.root, id);
  if (!loc) return { doc, focusId: 'root' };
  loc.parent.children.splice(loc.index, 1);

  // Pick a focus target that still exists after the whole subtree is removed
  // (flatBefore[flatIdx + 1] is often a child of the deleted node).
  const remaining = flattenVisibleNodes(next.root, collapsedIds ?? new Set(), showRaw);
  const remainingIds = new Set(remaining.map((item) => item.node.id));
  let fallbackId = 'root';
  for (let i = flatIdx - 1; i >= 0; i -= 1) {
    if (remainingIds.has(flatBefore[i].node.id)) {
      fallbackId = flatBefore[i].node.id;
      break;
    }
  }
  if (fallbackId === 'root') {
    for (let i = flatIdx + 1; i < flatBefore.length; i += 1) {
      if (remainingIds.has(flatBefore[i].node.id)) {
        fallbackId = flatBefore[i].node.id;
        break;
      }
    }
  }
  return { doc: next, focusId: fallbackId };
}

export function indentNode(doc: OutlineDoc, id: string): OutlineDoc {
  const next = cloneDoc(doc);
  const loc = findNodeWithParent(next.root, id);
  if (!loc || loc.index === 0) return doc;
  const node = loc.node;
  if (node.kind === 'raw') return doc;

  const prev = loc.parent.children[loc.index - 1];
  if (!prev || prev.kind === 'raw') return doc;

  if (node.kind === 'heading') {
    if (prev.kind !== 'heading') return doc;
    if (node.level >= 6) return doc;
    loc.parent.children.splice(loc.index, 1);
    recalcHeadingLevels(node, Math.max(prev.level + 1, node.level + 1));
    insertChildStable(prev, prev.children.length, node);
    return next;
  }

  // list / task
  loc.parent.children.splice(loc.index, 1);
  node.level = prev.kind === 'heading' ? 0 : prev.level + 1;
  insertChildStable(prev, prev.children.length, node);
  return next;
}

export function outdentNode(doc: OutlineDoc, id: string): OutlineDoc {
  const next = cloneDoc(doc);
  const loc = findNodeWithParent(next.root, id);
  if (!loc || loc.parent.id === 'root') return doc;
  const parentLoc = findNodeWithParent(next.root, loc.parent.id);
  if (!parentLoc) return doc;

  const node = loc.node;
  if (node.kind === 'raw') return doc;

  if (node.kind === 'heading') {
    if (node.level <= 1) return doc;
    loc.parent.children.splice(loc.index, 1);
    const targetLevel =
      parentLoc.parent.kind === 'heading'
        ? Math.max(1, parentLoc.parent.level + 1)
        : Math.max(1, loc.parent.level);
    recalcHeadingLevels(node, targetLevel);
    insertChildStable(parentLoc.parent, parentLoc.index + 1, node);
    return next;
  }

  // list / task
  if (loc.parent.kind === 'heading' && parentLoc.parent.kind === 'document') {
    return doc;
  }
  loc.parent.children.splice(loc.index, 1);
  node.level = parentLoc.parent.kind === 'heading' ? 0 : Math.max(0, loc.parent.level - 1);
  insertChildStable(parentLoc.parent, parentLoc.index + 1, node);
  return next;
}

export function moveNodeStep(doc: OutlineDoc, id: string, direction: 'up' | 'down'): OutlineDoc {
  const next = cloneDoc(doc);
  const loc = findNodeWithParent(next.root, id);
  if (!loc) return doc;
  const targetIndex = direction === 'up' ? loc.index - 1 : loc.index + 1;
  if (targetIndex < 0 || targetIndex >= loc.parent.children.length) return doc;
  const [moved] = loc.parent.children.splice(loc.index, 1);
  loc.parent.children.splice(targetIndex, 0, moved);
  return next;
}

export function moveNodeTo(
  doc: OutlineDoc,
  draggedId: string,
  targetId: string,
  placement: 'before' | 'after' | 'inside',
): OutlineDoc {
  if (draggedId === targetId || draggedId === 'root') return doc;
  if (isDescendant(doc.root, draggedId, targetId)) return doc;

  const next = cloneDoc(doc);
  const draggedLoc = findNodeWithParent(next.root, draggedId);
  if (!draggedLoc) return doc;

  if (placement === 'inside') {
    const target = findNode(next.root, targetId);
    if (!target || target.kind === 'raw') return doc;
    // Dropping a heading (with possible sub-headings) into a list item would
    // leave heading descendants at column 0 and corrupt the outline; keep the
    // document intact instead of silently changing its structure.
    if (draggedLoc.node.kind === 'heading' && target.kind !== 'heading' && target.kind !== 'document') {
      return doc;
    }
    const [moved] = draggedLoc.parent.children.splice(draggedLoc.index, 1);
    if (moved.kind === 'heading') {
      const targetLevel = target.kind === 'document' ? 1 : target.kind === 'heading' ? Math.min(6, target.level + 1) : 2;
      if (target.kind === 'heading' || target.kind === 'document') {
        recalcHeadingLevels(moved, targetLevel);
      } else {
        // Convert heading to list item if dropped inside a list item
        moved.kind = 'list';
        moved.marker = '-';
        moved.level = target.level + 1;
      }
    } else if (moved.kind === 'list' || moved.kind === 'task') {
      moved.level = target.kind === 'heading' || target.kind === 'document' ? 0 : target.level + 1;
    }
    insertChildStable(target, target.children.length, moved);
    return next;
  }

  // before / after targetId
  if (targetId === 'root') return doc;
  const [moved] = draggedLoc.parent.children.splice(draggedLoc.index, 1);
  const targetLoc = findNodeWithParent(next.root, targetId);
  if (!targetLoc) return doc;

  const insertAt = placement === 'before' ? targetLoc.index : targetLoc.index + 1;
  if (moved.kind === 'heading' && targetLoc.parent.kind === 'heading') {
    recalcHeadingLevels(moved, Math.min(6, targetLoc.parent.level + 1));
  } else if (moved.kind === 'heading' && targetLoc.node.kind === 'heading') {
    recalcHeadingLevels(moved, targetLoc.node.level);
  }
  insertChildStable(targetLoc.parent, insertAt, moved);
  return next;
}

export const MIND_MAP_TEMPLATES: MindMapTemplate[] = [
  {
    id: 'blank',
    name: '空白思维导图',
    description: '简洁的中心主题与三个分支，适合自由发散',
    buildMarkdown: (title) =>
      `# ${title}\n\n## 分支 1\n- 要点 1\n- 要点 2\n\n## 分支 2\n- 要点 1\n\n## 分支 3\n- 要点 1\n`,
  },
  {
    id: 'meeting',
    name: '会议纪要',
    description: '议题、讨论要点、决议与待办任务',
    buildMarkdown: (title) =>
      `# ${title}\n\n## 会议信息\n- 时间：\n- 参会人：\n- 目标：\n\n## 核心议题\n- 议题一\n  - 关键结论\n- 议题二\n  - 关键结论\n\n## 行动项\n- [ ] 待办任务 1（负责人 / 截止时间）\n- [ ] 待办任务 2（负责人 / 截止时间）\n`,
  },
  {
    id: 'project',
    name: '项目拆解',
    description: '目标、里程碑、功能模块与风险清单',
    buildMarkdown: (title) =>
      `# ${title}\n\n## 项目目标\n- 核心价值\n- 验收标准\n\n## 阶段规划\n- [ ] 阶段一：需求与设计\n- [ ] 阶段二：核心开发\n- [ ] 阶段三：联调与验收\n\n## 功能模块\n- 模块 A\n  - 子功能\n- 模块 B\n  - 子功能\n\n## 风险与应对\n- 风险点\n  - 应对措施\n`,
  },
  {
    id: 'book',
    name: '读书笔记',
    description: '核心观点、章节摘录、启发与实践',
    buildMarkdown: (title) =>
      `# ${title}\n\n## 一句话总结\n- 核心命题：\n\n## 关键章节\n- 第一部分\n  - 观点与例证\n- 第二部分\n  - 观点与例证\n\n## 个人启发\n- 收获点\n\n## 行动转化\n- [ ] 接下来要尝试的事\n`,
  },
];
