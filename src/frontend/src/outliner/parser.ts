import type { OutlineDoc, OutlineNode, OutlineNodeKind } from './types';
import { normalizeLf } from '../utils/sourceBlocks';

const HEADING_RE = /^(#{1,6})[ \t]+(.*?)(?:[ \t]+#+[ \t]*)?$/;
const LIST_ITEM_RE = /^([ \t]*)([-*+]|\d+[.)])[ \t]+(.*)$/;
const TASK_PREFIX_RE = /^\[([ xX])\][ \t]+(.*)$/;
const FENCE_OPEN_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const HR_RE = /^[ \t]*(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const TABLE_SEP_RE = /^[ \t]*\|?(?:[ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*:?-{2,}:?[ \t]*\|?[ \t]*$/;

let uidCounter = 1;

export function createNodeId(prefix = 'n'): string {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter.toString(36)}`;
}

function indentWidth(raw: string): number {
  let width = 0;
  for (let i = 0; i < raw.length; i += 1) {
    width += raw[i] === '\t' ? 2 : 1;
  }
  return width;
}

function extractFrontmatter(lines: string[]): { frontmatter: string; startIndex: number } {
  if (lines.length === 0 || lines[0].trim() !== '---') {
    return { frontmatter: '', startIndex: 0 };
  }
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === '---' || trimmed === '...') {
      const fmLines = lines.slice(0, i + 1);
      return { frontmatter: fmLines.join('\n'), startIndex: i + 1 };
    }
  }
  return { frontmatter: '', startIndex: 0 };
}

function detectRawLabel(markdown: string, firstLine: string): { label: string; summary: string } {
  const trimmed = firstLine.trim();
  const fenceMatch = FENCE_OPEN_RE.exec(firstLine);
  if (fenceMatch) {
    const info = fenceMatch[2].trim().split(/\s+/)[0] ?? '';
    if (info.toLowerCase() === 'mermaid') {
      return { label: 'Mermaid', summary: 'Mermaid 图表' };
    }
    return { label: info ? `代码 (${info})` : '代码块', summary: markdown.split('\n')[1]?.trim() || '代码块' };
  }
  if (trimmed.startsWith('$$')) {
    return { label: '公式块', summary: markdown.replace(/\$\$/g, '').trim().slice(0, 60) || '公式块' };
  }
  if (HR_RE.test(firstLine)) {
    return { label: '分割线', summary: '────────' };
  }
  if (trimmed.startsWith('>')) {
    if (/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(trimmed)) {
      return { label: '提示框', summary: trimmed.replace(/^>\s*/, '').slice(0, 60) };
    }
    return { label: '引用', summary: trimmed.replace(/^>\s*/, '').slice(0, 60) };
  }
  if (trimmed.includes('|') && markdown.split('\n').length >= 2 && TABLE_SEP_RE.test(markdown.split('\n')[1] ?? '')) {
    const cols = trimmed.replace(/^\|+|\|+$/g, '').split('|').map((c) => c.trim()).filter(Boolean).slice(0, 4);
    return { label: '表格', summary: cols.join(' · ') || '表格' };
  }
  if (/^<\/?[a-zA-Z]/.test(trimmed)) {
    return { label: 'HTML', summary: trimmed.slice(0, 60) };
  }
  return { label: '段落', summary: trimmed.slice(0, 80) };
}

function buildDeterministicId(pathKey: string, used: Set<string>): string {
  const clean = pathKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'node';
  if (!used.has(clean)) {
    used.add(clean);
    return clean;
  }
  let n = 2;
  while (used.has(`${clean}_${n}`)) n += 1;
  const candidate = `${clean}_${n}`;
  used.add(candidate);
  return candidate;
}

/**
 * Parse Markdown into a lossless OutlineDoc.
 * - YAML frontmatter is kept verbatim on `doc.frontmatter`.
 * - Headings (#..######) build the main skeleton stack.
 * - Lists / tasks nest under the current heading or parent list item by indentation.
 * - Code fences, Mermaid, math blocks, tables, alerts, blockquotes, HTML, HR, and prose
 *   paragraphs are kept verbatim as `raw` nodes so round-trip serialization never drops data.
 */
export function parseMarkdownToOutline(content: string, docTitle = '未命名导图'): OutlineDoc {
  const normalized = normalizeLf(content);
  const hadTrailingNewline = normalized.endsWith('\n');
  const lines = normalized.split('\n');
  if (hadTrailingNewline) lines.pop();

  const { frontmatter, startIndex } = extractFrontmatter(lines);
  const usedIds = new Set<string>(['root']);

  const root: OutlineNode = {
    id: 'root',
    kind: 'document',
    text: docTitle.replace(/\.(md|markdown|mdx|txt)$/i, '') || docTitle || '未命名导图',
    level: 0,
    children: [],
  };

  // Heading stack holds active ancestor headings from lowest level to highest level.
  const headingStack: OutlineNode[] = [root];
  // List stack holds active list items within the current heading scope.
  let listStack: Array<{ indent: number; contentIndent: number; node: OutlineNode }> = [];

  let i = startIndex;
  let pendingBlanks = 0;

  // Track if there were leading blanks right after frontmatter
  while (i < lines.length && lines[i].trim() === '') {
    pendingBlanks += 1;
    i += 1;
  }

  const currentHeadingParent = (): OutlineNode => headingStack[headingStack.length - 1] ?? root;

  // A fenced block / quote / table indented past the current list item belongs
  // to that list item. Keep the list stack alive so following indented items
  // remain nested children instead of being flattened to column 0.
  const rawParentFor = (firstLine: string): OutlineNode | undefined => {
    const top = listStack.length > 0 ? listStack[listStack.length - 1] : null;
    if (!top) return undefined;
    const leading = indentWidth(/^[ \t]*/.exec(firstLine)?.[0] ?? '');
    return leading > top.indent ? top.node : undefined;
  };

  const pushRawNode = (
    rawLines: string[],
    startLine: number,
    endLine: number,
    blanks: number,
    parentOverride?: OutlineNode,
  ) => {
    const rawMarkdown = rawLines.join('\n');
    const { label, summary } = detectRawLabel(rawMarkdown, rawLines[0] ?? '');
    const parent = parentOverride ?? currentHeadingParent();
    const stackEntry = parentOverride
      ? listStack.find((entry) => entry.node === parentOverride)
      : undefined;
    const id = buildDeterministicId(`raw_${startLine}_${parent.children.length}`, usedIds);
    parent.children.push({
      id,
      kind: 'raw',
      text: summary,
      level: parent.level + 1,
      rawMarkdown,
      rawLabel: label,
      rawBaseIndent: stackEntry?.contentIndent,
      blankBefore: blanks,
      srcStart: startLine,
      srcEnd: endLine,
      children: [],
    });
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === '') {
      pendingBlanks += 1;
      i += 1;
      continue;
    }

    // 1. Fenced code block (including mermaid)
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const closeRe = new RegExp(`^[ \\t]*${fenceChar}{${fenceLen},}[ \\t]*$`);
      const blockStart = i;
      const blockLines = [line];
      i += 1;
      while (i < lines.length) {
        blockLines.push(lines[i]);
        if (closeRe.test(lines[i])) {
          i += 1;
          break;
        }
        i += 1;
      }
      const listParent = rawParentFor(line);
      if (!listParent) listStack = [];
      pushRawNode(blockLines, blockStart, i, pendingBlanks, listParent);
      pendingBlanks = 0;
      continue;
    }

    // 2. Display math block ($$ ... $$)
    if (line.trim().startsWith('$$')) {
      const blockStart = i;
      const blockLines = [line];
      const rest = line.trim().slice(2);
      const closesOnSameLine = rest.includes('$$');
      i += 1;
      if (!closesOnSameLine) {
        while (i < lines.length) {
          blockLines.push(lines[i]);
          if (lines[i].trim().includes('$$')) {
            i += 1;
            break;
          }
          i += 1;
        }
      }
      const listParent = rawParentFor(line);
      if (!listParent) listStack = [];
      pushRawNode(blockLines, blockStart, i, pendingBlanks, listParent);
      pendingBlanks = 0;
      continue;
    }

    // 3. Heading (# .. ######)
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      while (headingStack.length > 1 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      const parent = headingStack[headingStack.length - 1] ?? root;
      const id = buildDeterministicId(`h${level}_${i}_${parent.children.length}`, usedIds);
      const node: OutlineNode = {
        id,
        kind: 'heading',
        text,
        level,
        blankBefore: pendingBlanks,
        srcStart: i,
        srcEnd: i + 1,
        children: [],
      };
      parent.children.push(node);
      headingStack.push(node);
      listStack = [];
      pendingBlanks = 0;
      i += 1;
      continue;
    }

    // 4. Horizontal rule
    if (HR_RE.test(line)) {
      const listParent = rawParentFor(line);
      if (!listParent) listStack = [];
      pushRawNode([line], i, i + 1, pendingBlanks, listParent);
      pendingBlanks = 0;
      i += 1;
      continue;
    }

    // 5. List / Task item
    const listMatch = LIST_ITEM_RE.exec(line);
    if (listMatch) {
      const indent = indentWidth(listMatch[1]);
      const marker = listMatch[2];
      const contentIndent = indentWidth(line.slice(0, line.length - listMatch[3].length));
      let body = listMatch[3];
      let kind: OutlineNodeKind = 'list';
      let checked: boolean | undefined;
      const taskMatch = TASK_PREFIX_RE.exec(body);
      if (taskMatch) {
        kind = 'task';
        checked = taskMatch[1].toLowerCase() === 'x';
        body = taskMatch[2];
      }

      while (listStack.length > 0 && listStack[listStack.length - 1].indent >= indent) {
        listStack.pop();
      }
      const parent = listStack.length > 0 ? listStack[listStack.length - 1].node : currentHeadingParent();
      const depth = listStack.length;
      const id = buildDeterministicId(`l${depth}_${i}_${parent.children.length}`, usedIds);
      const node: OutlineNode = {
        id,
        kind,
        text: body,
        level: depth,
        marker,
        checked,
        blankBefore: pendingBlanks,
        srcStart: i,
        srcEnd: i + 1,
        children: [],
      };
      parent.children.push(node);
      listStack.push({ indent, contentIndent, node });
      pendingBlanks = 0;
      i += 1;

      // Capture simple indented continuation lines as `note`
      const noteLines: string[] = [];
      while (i < lines.length) {
        const next = lines[i];
        if (next.trim() === '') break;
        const nextIndent = indentWidth(/^[ \t]*/.exec(next)?.[0] ?? '');
        if (
          nextIndent > indent &&
          nextIndent < contentIndent + 4 &&
          !LIST_ITEM_RE.test(next) &&
          !FENCE_OPEN_RE.test(next) &&
          !HEADING_RE.test(next) &&
          !next.trim().startsWith('$$') &&
          !next.trim().startsWith('>')
        ) {
          noteLines.push(next.trim());
          i += 1;
          node.srcEnd = i;
        } else {
          break;
        }
      }
      if (noteLines.length > 0) {
        node.note = noteLines.join('\n');
      }
      continue;
    }

    // 6. Blockquote / GitHub Alert
    if (line.trimStart().startsWith('>')) {
      const blockStart = i;
      const blockLines = [line];
      i += 1;
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        blockLines.push(lines[i]);
        i += 1;
      }
      const listParent = rawParentFor(line);
      if (!listParent) listStack = [];
      pushRawNode(blockLines, blockStart, i, pendingBlanks, listParent);
      pendingBlanks = 0;
      continue;
    }

    // 7. GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      TABLE_SEP_RE.test(lines[i + 1])
    ) {
      const blockStart = i;
      const blockLines = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        blockLines.push(lines[i]);
        i += 1;
      }
      const listParent = rawParentFor(line);
      if (!listParent) listStack = [];
      pushRawNode(blockLines, blockStart, i, pendingBlanks, listParent);
      pendingBlanks = 0;
      continue;
    }

    // 8. Ordinary paragraph (until blank line or another block opener)
    const blockStart = i;
    const blockLines = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      if (
        next.trim() === '' ||
        HEADING_RE.test(next) ||
        LIST_ITEM_RE.test(next) ||
        FENCE_OPEN_RE.test(next) ||
        HR_RE.test(next) ||
        next.trimStart().startsWith('>') ||
        next.trim().startsWith('$$')
      ) {
        break;
      }
      if (next.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
        break;
      }
      blockLines.push(next);
      i += 1;
    }
    const listParent = rawParentFor(line);
    if (!listParent) listStack = [];
    pushRawNode(blockLines, blockStart, i, pendingBlanks, listParent);
    pendingBlanks = 0;
  }

  return {
    frontmatter,
    hadTrailingNewline,
    root,
  };
}
