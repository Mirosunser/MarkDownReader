import type { FileNode, FileSortBy, FileSortOrder } from '../types';
import { extname } from './path';

/**
 * Shared collator: Chinese pinyin ordering plus natural numeric ordering, so
 * names like `2_xxx` sort before `10_xxx`.
 */
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function compareNames(a: FileNode, b: FileNode): number {
  const aName = String(a.name ?? '');
  const bName = String(b.name ?? '');
  const primary = collator.compare(aName, bName);
  if (primary !== 0) return primary;
  // Code-point tiebreak keeps the result deterministic even for case/accent variants.
  if (aName < bName) return -1;
  if (aName > bName) return 1;
  return 0;
}

function validMtime(node: FileNode): number | null {
  return typeof node.mtimeMs === 'number' && Number.isFinite(node.mtimeMs) ? node.mtimeMs : null;
}

function compareNodes(
  a: FileNode,
  b: FileNode,
  sortBy: FileSortBy,
  sortOrder: FileSortOrder,
): number {
  // Directories always stay on top, regardless of the sort direction.
  if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;

  const dir = sortOrder === 'asc' ? 1 : -1;

  if (sortBy === 'name') {
    return compareNames(a, b) * dir;
  }

  if (sortBy === 'mtime') {
    const aTime = validMtime(a);
    const bTime = validMtime(b);
    // Entries without a timestamp go to the end of their group (directories /
    // files) and never flip with the direction; names break ties ascending.
    if (aTime === null && bTime === null) return compareNames(a, b);
    if (aTime === null) return 1;
    if (bTime === null) return -1;
    if (aTime !== bTime) return (aTime - bTime) * dir;
    return compareNames(a, b);
  }

  // sortBy === 'type'
  if (a.isDirectory) {
    // Directories have no extension: keep them name-ascending like a file explorer.
    return compareNames(a, b);
  }
  const aExt = extname(a.name);
  const bExt = extname(b.name);
  if (aExt !== bExt) return (aExt < bExt ? -1 : 1) * dir;
  return compareNames(a, b);
}

/**
 * Returns a new tree with every directory's children sorted. The input tree
 * is never mutated; node identities (paths) are preserved so expansion state
 * keyed by path keeps working.
 */
export function sortFileTree(
  root: FileNode,
  sortBy: FileSortBy,
  sortOrder: FileSortOrder,
): FileNode {
  const children = root.children
    ? root.children.map((child) => sortFileTree(child, sortBy, sortOrder))
    : root.children;
  const sorted = children
    ? [...children].sort((a, b) => compareNodes(a, b, sortBy, sortOrder))
    : children;
  return { ...root, children: sorted };
}
