import { diffLines } from 'diff';

export interface DiffStats {
  added: number;
  removed: number;
}

export function linesOfChange(value: string): string[] {
  if (!value) return [];
  const parts = value.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

export function countLineChanges(before: string, after: string): DiffStats {
  const parts = diffLines(before, after);
  let added = 0;
  let removed = 0;
  for (const part of parts) {
    if (part.added) added += linesOfChange(part.value).length;
    else if (part.removed) removed += linesOfChange(part.value).length;
  }
  return { added, removed };
}
