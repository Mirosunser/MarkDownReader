/**
 * Small Windows-path helpers shared by the renderer, store and UI.
 * Paths coming from the host are already canonical absolute Windows paths.
 */

export function toBackslash(input: string): string {
  return input.replace(/\//g, '\\');
}

export function normalizePath(input: string): string {
  let p = toBackslash(input.trim());
  if (!p) return '';
  const unc = p.startsWith('\\\\');
  const drive = !unc && /^[A-Za-z]:/.test(p) ? p.slice(0, 2) : '';
  const rootOnly = p === '\\' || p === '/' || /^[A-Za-z]:[\\/]?$/.test(p);
  if (unc) p = p.replace(/^\\+/, '');
  else if (drive) p = p.slice(2).replace(/^\\+/, '');
  else if (p.startsWith('\\')) p = p.replace(/^\\+/, '');

  const parts: string[] = [];
  for (const part of p.split('\\')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
      else if (!drive && !unc) parts.push('..');
    } else {
      parts.push(part);
    }
  }

  if (unc) return `\\\\${parts.join('\\')}`;
  if (drive) return `${drive}\\${parts.join('\\')}`;
  if (rootOnly) return '\\';
  return parts.join('\\') || '.';
}

export function pathKey(input: string): string {
  return normalizePath(input).toLowerCase();
}

export function dirname(input: string): string {
  const p = normalizePath(input);
  if (!p) return '';
  if (/^[A-Za-z]:\\?$/.test(p)) return p.endsWith('\\') ? p : `${p}\\`;
  if (p === '\\') return p;
  const normalized = p.endsWith('\\') ? p.slice(0, -1) : p;
  const idx = normalized.lastIndexOf('\\');
  if (idx < 0) return '.';
  if (idx === 2 && /^[A-Za-z]:/.test(normalized)) return `${normalized.slice(0, 2)}\\`;
  if (idx === 0) return '\\';
  return normalized.slice(0, idx);
}

export function basename(input: string): string {
  const p = normalizePath(input).replace(/\\+$/, '');
  const idx = p.lastIndexOf('\\');
  return idx >= 0 ? p.slice(idx + 1) : p;
}

export function extname(input: string): string {
  const name = basename(input);
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx).toLowerCase() : '';
}

export function isAbsoluteWindowsPath(input: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(input) || /^\\\\/.test(input);
}

/**
 * Resolve a markdown URL path against a base directory.
 * Query/fragment are stripped before decoding so encoded '#'/'?' stay in names.
 */
export function resolvePath(baseDir: string, target: string): string | null {
  if (!target || !target.trim()) return null;
  let t = target.trim();
  t = t.split('#')[0].split('?')[0];
  if (!t) return null;
  try {
    t = decodeURIComponent(t);
  } catch {
    // keep original text if the escape sequence is malformed
  }
  if (/^[A-Za-z]:[\\/]/.test(t) || t.startsWith('\\\\')) return normalizePath(t);
  if (t.startsWith('/')) {
    const drive = /^[A-Za-z]:/.test(baseDir) ? baseDir.slice(0, 2) : '';
    return normalizePath(`${drive}\\${t}`);
  }
  return normalizePath(`${normalizePath(baseDir)}\\${t}`);
}

export function resolveFromFile(filePath: string, target: string): string | null {
  return resolvePath(dirname(filePath), target);
}

export function isSubPath(parent: string, candidate: string): boolean {
  const p = pathKey(parent).replace(/\\+$/, '');
  const c = pathKey(candidate);
  if (!p) return false;
  return c === p || c.startsWith(`${p}\\`);
}

export function relativePath(root: string, full: string): string {
  const r = pathKey(root).replace(/\\+$/, '');
  const f = normalizePath(full);
  if (!isSubPath(root, full)) return f.replace(/\\/g, '/');
  const rel = f.slice(r.length + 1);
  return rel.replace(/\\/g, '/');
}

export function isTextFile(filePath: string): boolean {
  return ['.md', '.markdown', '.mdx', '.txt'].includes(extname(filePath));
}

export function isImageFile(filePath: string): boolean {
  return ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico'].includes(extname(filePath));
}

export function stripExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(0, idx) : name;
}
