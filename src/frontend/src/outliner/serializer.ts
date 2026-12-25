import type { OutlineDoc, OutlineNode } from './types';

function pushBlankLines(out: string[], count: number): void {
  for (let i = 0; i < count; i += 1) out.push('');
}

function serializeNode(
  node: OutlineNode,
  out: string[],
  indent: string,
  isFirstAfterStart: boolean,
  prevKind: OutlineNode['kind'] | null,
): void {
  let blanks = node.blankBefore ?? -1;

  if (blanks < 0) {
    // Sensible default spacing for newly created nodes
    if (isFirstAfterStart) {
      blanks = 0;
    } else if (node.kind === 'heading' || prevKind === 'heading' || node.kind === 'raw' || prevKind === 'raw') {
      blanks = 1;
    } else {
      blanks = 0;
    }
  } else if (isFirstAfterStart) {
    // Preserve leading blank lines only after frontmatter (already tracked)
    blanks = Math.min(blanks, 2);
  }

  pushBlankLines(out, blanks);

  if (node.kind === 'heading') {
    const level = Math.max(1, Math.min(6, node.level || 1));
    out.push(`${'#'.repeat(level)} ${node.text}`);
    let childPrev: OutlineNode['kind'] | null = 'heading';
    let childFirst = true;
    for (const child of node.children) {
      serializeNode(child, out, '', false, childFirst ? 'heading' : childPrev);
      childPrev = child.kind;
      childFirst = false;
    }
    return;
  }

  if (node.kind === 'list' || node.kind === 'task') {
    const marker = node.marker || '-';
    const taskPrefix = node.kind === 'task' ? (node.checked ? '[x] ' : '[ ] ') : '';
    out.push(`${indent}${marker} ${taskPrefix}${node.text}`);
    // Continuation content and nested lists must start at the parent marker's
    // content column. Fixed 2-space indentation corrupts ordered lists ("1. ")
    // and causes markdown-it to render following bullets outside the <ol>.
    const childIndent = `${indent}${' '.repeat(marker.length + 1)}`;
    if (node.note && node.note.trim().length > 0) {
      for (const noteLine of node.note.split('\n')) {
        out.push(`${childIndent}${noteLine}`);
      }
    }
    let childPrev: OutlineNode['kind'] | null = node.kind;
    for (const child of node.children) {
      serializeNode(child, out, childIndent, false, childPrev);
      childPrev = child.kind;
    }
    return;
  }

  if (node.kind === 'raw') {
    const raw = node.rawMarkdown ?? node.text ?? '';
    const targetIndent = indent.length;
    const baseIndent = node.rawBaseIndent ?? 0;
    const delta = targetIndent > 0 || node.rawBaseIndent !== undefined ? targetIndent - baseIndent : 0;
    for (const rawLine of raw.split('\n')) {
      if (rawLine.trim() === '') {
        out.push('');
        continue;
      }
      if (delta === 0) {
        out.push(rawLine);
      } else if (delta > 0) {
        out.push(`${' '.repeat(delta)}${rawLine}`);
      } else {
        let remove = -delta;
        let index = 0;
        while (remove > 0 && index < rawLine.length && (rawLine[index] === ' ' || rawLine[index] === '\t')) {
          remove -= rawLine[index] === '\t' ? 2 : 1;
          index += 1;
        }
        out.push(rawLine.slice(index));
      }
    }
  }
}

/**
 * Serialize an OutlineDoc back to standard Markdown, preserving frontmatter,
 * heading hierarchy, nested lists/tasks, notes, raw blocks, and trailing newline.
 */
export function serializeOutlineDoc(doc: OutlineDoc): string {
  const out: string[] = [];

  if (doc.frontmatter) {
    for (const line of doc.frontmatter.split('\n')) {
      out.push(line);
    }
    if (doc.root.children.length > 0 && (doc.root.children[0].blankBefore ?? 1) === 0) {
      // Keep direct adjacency if user originally had none
    }
  }

  let prevKind: OutlineNode['kind'] | null = null;
  for (let i = 0; i < doc.root.children.length; i += 1) {
    const child = doc.root.children[i];
    serializeNode(child, out, '', i === 0 && !doc.frontmatter, prevKind);
    prevKind = child.kind;
  }

  if (out.length === 0) return doc.hadTrailingNewline ? '\n' : '';
  return out.join('\n') + (doc.hadTrailingNewline ? '\n' : '');
}
