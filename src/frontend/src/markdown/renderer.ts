/**
 * Offline Markdown rendering pipeline.
 *
 * markdown-it (CommonMark + GFM) → KaTeX, highlight.js, YAML frontmatter,
 * GitHub alerts, local image rewriting and Mermaid placeholders.
 *
 * A fresh markdown-it instance is created for every `renderMarkdown` call, so
 * all per-document state (heading slugs, env) is isolated and rendering is
 * safe to run repeatedly / concurrently. `html` is disabled: raw HTML in the
 * source is always escaped and never executed.
 */
import MarkdownIt from 'markdown-it';
import type {
  Env,
  MarkdownIt as MarkdownItInstance,
  StateBlock,
  StateCore,
  StateInline,
  Token,
} from 'markdown-it';
import footnote from 'markdown-it-footnote';
import taskLists from 'markdown-it-task-lists';
import type HighlightJs from 'highlight.js/lib/common';
import { parse as parseYaml } from 'yaml';
import type {
  Heading,
  MarkdownBlockKind,
  RenderedBlock,
  RenderedMarkdown,
  RenderedMarkdownBlocks,
} from '../types';
import { resolveFromFile, resolvePath } from '../utils/path';

/* -------------------------------------------------------------------------- */
/* Small utilities                                                             */
/* -------------------------------------------------------------------------- */

const HTML_ESCAPE_RE = /[&<>"]/g;
const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

/** Escape text for HTML content and double-quoted attributes. */
function escapeHtml(value: string): string {
  return value.replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? '');
  return text || '未知错误';
}

function firstLine(text: string): string {
  const index = text.indexOf('\n');
  const line = index >= 0 ? text.slice(0, index) : text;
  return line.trim();
}

/* -------------------------------------------------------------------------- */
/* Render env                                                                  */
/* -------------------------------------------------------------------------- */

interface RenderEnv {
  headings: Heading[];
  usedHeadingIds: Set<string>;
  filePath?: string;
}

function ensureRenderEnv(raw: Env | undefined): RenderEnv {
  const env = (raw ?? {}) as unknown as Partial<RenderEnv>;
  if (!Array.isArray(env.headings)) env.headings = [];
  if (!(env.usedHeadingIds instanceof Set)) env.usedHeadingIds = new Set<string>();
  return env as RenderEnv;
}

/* -------------------------------------------------------------------------- */
/* Heading text + slugs                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Flatten inline tokens to the text a reader would see: formatting markers
 * (`**`, `` ` ``, link syntax, …) are gone, literal text is kept. Footnote
 * reference markers are omitted so they never leak into TOC labels/ids.
 */
function inlinePlainText(tokens: Token[] | null | undefined): string {
  if (!tokens || tokens.length === 0) return '';
  let out = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'text_special':
      case 'code_inline':
      case 'math_inline':
      case 'math_block':
        out += token.content;
        break;
      case 'image': {
        if (token.children && token.children.length > 0) {
          out += inlinePlainText(token.children);
        } else {
          out += token.content;
        }
        break;
      }
      case 'softbreak':
      case 'hardbreak':
        out += ' ';
        break;
      case 'footnote_ref':
      case 'footnote_anchor':
      case 'html_inline':
      case 'html_block':
        break;
      default:
        if (token.children && token.children.length > 0) {
          out += inlinePlainText(token.children);
        }
        break;
    }
  }
  return out;
}

/**
 * Deterministic, URL-friendly slug that keeps letters/numbers from every
 * script (including Chinese), combining marks, underscores and hyphens.
 */
function slugifyHeading(text: string): string {
  const slug = text
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/[\s\u3000]+/g, '-')
    .replace(/[^\p{L}\p{N}\p{M}_-]/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'section';
}

/** First occurrence keeps the base slug; duplicates get -1, -2, … */
function uniqueHeadingId(text: string, used: Set<string>): string {
  const base = slugifyHeading(text);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 1;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  const id = `${base}-${suffix}`;
  used.add(id);
  return id;
}

function headingLevel(token: Token): number {
  const match = /^h([1-6])$/i.exec(token.tag);
  return match ? Number(match[1]) : 1;
}

/* -------------------------------------------------------------------------- */
/* YAML frontmatter                                                            */
/* -------------------------------------------------------------------------- */

type FrontmatterEntry = [key: string, value: unknown];

function safeJson(value: unknown): string {
  try {
    const json = JSON.stringify(value, null, 2);
    return typeof json === 'string' ? json : String(value);
  } catch {
    return String(value);
  }
}

function formatFrontmatterScalar(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return safeJson(value);
}

/**
 * `<details class="frontmatter" open>` card: summary "元信息 / N 项", a
 * key/value grid for top-level YAML entries, a parse-error notice when the
 * YAML is invalid and a collapsible raw-YAML pre (opened on parse errors).
 */
function sourceRangeAttrs(map: [number, number] | null | undefined): string {
  if (!map || map.length < 2) return '';
  return ` data-src-start="${map[0]}" data-src-end="${map[1]}"`;
}

function renderFrontmatterCard(rawYaml: string, map?: [number, number] | null): string {
  let parsed: unknown;
  let parseError: string | null = null;
  try {
    parsed = parseYaml(rawYaml);
  } catch (error) {
    parseError = errorMessage(error);
  }

  let entries: FrontmatterEntry[] = [];
  if (!parseError && parsed !== null && parsed !== undefined) {
    if (typeof parsed === 'object' && !Array.isArray(parsed)) {
      entries = Object.entries(parsed as Record<string, unknown>);
    } else {
      entries = [['值', parsed]];
    }
  }

  let body = '';
  if (parseError) {
    body += `<div class="frontmatter-error" role="alert">YAML 解析失败：${escapeHtml(parseError)}</div>\n`;
  } else if (entries.length > 0) {
    const rows = entries
      .map(([key, value]) => {
        let valueHtml: string;
        if (value !== null && typeof value === 'object') {
          valueHtml = `<code class="frontmatter-json">${escapeHtml(safeJson(value))}</code>`;
        } else {
          valueHtml = escapeHtml(formatFrontmatterScalar(value));
        }
        return `<dt class="frontmatter-key">${escapeHtml(key)}</dt><dd class="frontmatter-value">${valueHtml}</dd>`;
      })
      .join('\n');
    body += `<dl class="frontmatter-grid">\n${rows}\n</dl>\n`;
  } else {
    body += `<p class="frontmatter-empty">未包含可展示的元信息。</p>\n`;
  }

  // Raw YAML stays available (and is forced open when parsing failed) so the
  // original text is never hidden from the reader.
  const rawDetails = `<details class="frontmatter-raw-details"${parseError ? ' open' : ''}>\n<summary>原始 YAML</summary>\n<pre class="frontmatter-raw">${escapeHtml(rawYaml)}</pre>\n</details>\n`;

  return (
    `<details class="frontmatter"${sourceRangeAttrs(map)} open>\n` +
    `<summary class="frontmatter-summary">元信息 / ${entries.length} 项</summary>\n` +
    `<div class="frontmatter-body">\n${body}${rawDetails}</div>\n` +
    `</details>\n`
  );
}

/**
 * Frontmatter is only recognised at the very beginning of the document and
 * only when a closing `---` / `...` line exists; otherwise `---` is left to
 * the thematic-break rule and no content is consumed.
 */
function frontmatterBlockRule(
  state: StateBlock,
  startLine: number,
  _endLine: number,
  silent: boolean,
): boolean {
  if (startLine !== 0 || state.parentType !== 'root' || state.level !== 0) return false;
  // Opening marker must be at column 0 of the first line.
  if (state.bMarks[0] + state.tShift[0] !== 0) return false;
  const openLine = state.src.slice(state.bMarks[0], state.eMarks[0]);
  if (!/^---[ \t]*$/.test(openLine)) return false;

  let closeLine = -1;
  for (let line = 1; line < state.lineMax; line += 1) {
    const text = state.src.slice(state.bMarks[line], state.eMarks[line]);
    if (/^(?:---|\.\.\.)[ \t]*$/.test(text)) {
      closeLine = line;
      break;
    }
  }
  if (closeLine < 0) return false;
  if (silent) return true;

  const yamlLines: string[] = [];
  for (let line = 1; line < closeLine; line += 1) {
    yamlLines.push(state.src.slice(state.bMarks[line], state.eMarks[line]));
  }

  const token = state.push('frontmatter', '', 0);
  token.block = true;
  token.content = yamlLines.join('\n');
  token.map = [0, closeLine + 1];
  token.markup = '---';
  state.line = closeLine + 1;
  return true;
}

/* -------------------------------------------------------------------------- */
/* GitHub alerts                                                               */
/* -------------------------------------------------------------------------- */

const ALERT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const;
type AlertKind = (typeof ALERT_KINDS)[number];

const ALERT_TITLES: Record<AlertKind, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

const ALERT_ICONS: Record<AlertKind, string> = {
  note:
    '<svg class="markdown-alert-icon" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">' +
    '<path fill-rule="evenodd" d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0ZM7.25 7a.75.75 0 0 1 1.5 0v4.25a.75.75 0 0 1-1.5 0V7Zm.75-3.25a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z"/>' +
    '</svg>',
  tip:
    '<svg class="markdown-alert-icon" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">' +
    '<path d="M8 1.25a4.55 4.55 0 0 0-2.66 8.24c.4.29.66.73.73 1.21l.05.36h3.76l.05-.36c.07-.48.33-.92.73-1.21A4.55 4.55 0 0 0 8 1.25Z"/>' +
    '<path d="M6 12.35h4v.75a1.35 1.35 0 0 1-1.35 1.35h-1.3A1.35 1.35 0 0 1 6 13.1v-.75Z"/>' +
    '<path d="M6.65 14.75h2.7c-.1.56-.58.95-1.2.95h-.3c-.62 0-1.1-.39-1.2-.95Z"/>' +
    '</svg>',
  important:
    '<svg class="markdown-alert-icon" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">' +
    '<path fill-rule="evenodd" d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0ZM7.25 4.25a.75.75 0 0 1 1.5 0v4.25a.75.75 0 0 1-1.5 0V4.25ZM8 10.9a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z"/>' +
    '</svg>',
  warning:
    '<svg class="markdown-alert-icon" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">' +
    '<path fill-rule="evenodd" d="M8.87 1.42a1 1 0 0 0-1.74 0L.98 12.52A1 1 0 0 0 1.85 14h12.3a1 1 0 0 0 .87-1.48L8.87 1.42ZM7.25 5.5a.75.75 0 0 1 1.5 0v3.75a.75.75 0 0 1-1.5 0V5.5ZM8 10.9a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z"/>' +
    '</svg>',
  caution:
    '<svg class="markdown-alert-icon" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">' +
    '<path fill-rule="evenodd" d="M5.2 1h5.6L15 5.2v5.6L10.8 15H5.2L1 10.8V5.2L5.2 1ZM7.25 4.35a.75.75 0 0 1 1.5 0v4.25a.75.75 0 0 1-1.5 0V4.35ZM8 10.7a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z"/>' +
    '</svg>',
};

// Case-insensitive marker at the start of the first paragraph. It must be
// followed by whitespace, a newline or end-of-paragraph so `[!NOTEWORTHY]`
// stays ordinary text.
const ALERT_MARKER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?=[ \t\n]|$)/i;

function toAlertKind(value: string): AlertKind | null {
  const lower = value.toLowerCase();
  return (ALERT_KINDS as readonly string[]).includes(lower) ? (lower as AlertKind) : null;
}

function findMatchingBlockquoteClose(tokens: Token[], openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < tokens.length; i += 1) {
    if (tokens[i].type === 'blockquote_open') depth += 1;
    else if (tokens[i].type === 'blockquote_close') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Core rule (runs right after `inline`, before linkify): rewrite blockquotes
 * whose first paragraph starts with `[!NOTE]`/`[!TIP]`/… into alert tokens.
 *
 * The marker paragraph is re-parsed without the marker; when nothing remains
 * the empty paragraph is hidden so the alert title is followed directly by
 * the rest of the blockquote. Nested blockquotes remain ordinary blockquotes
 * (and may become alerts themselves when processed later in the same pass).
 */
function githubAlertsRule(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i += 1) {
    const open = tokens[i];
    if (open.type !== 'blockquote_open') continue;

    const paragraphOpen = tokens[i + 1];
    const inline = tokens[i + 2];
    if (
      !paragraphOpen ||
      !inline ||
      paragraphOpen.type !== 'paragraph_open' ||
      inline.type !== 'inline'
    ) {
      continue;
    }

    const match = ALERT_MARKER_RE.exec(inline.content);
    if (!match) continue;
    const kind = toAlertKind(match[1]);
    if (!kind) continue;

    const closeIndex = findMatchingBlockquoteClose(tokens, i);
    if (closeIndex < 0) continue;

    // Remove the marker prefix (and the line break / spaces right after it).
    let rest = inline.content.slice(match[0].length);
    rest = rest.replace(/^[ \t]*(?:\n|$)?/, '');
    const hasRemainingContent = rest.trim().length > 0;

    if (hasRemainingContent) {
      const children: Token[] = [];
      state.md.inline.parse(rest, state.md, state.env, children);
      inline.content = rest;
      inline.children = children;
    } else {
      inline.content = '';
      inline.children = [];
      const paragraphClose = tokens[i + 3];
      if (paragraphClose && paragraphClose.type === 'paragraph_close') {
        paragraphOpen.hidden = true;
        paragraphClose.hidden = true;
      }
    }

    open.type = 'alert_open';
    open.tag = 'div';
    open.attrs = null;
    open.meta = { alertKind: kind };

    const close = tokens[closeIndex];
    close.type = 'alert_close';
    close.tag = 'div';
    close.attrs = null;
  }
}

/* -------------------------------------------------------------------------- */
/* Math (KaTeX)                                                                */
/* -------------------------------------------------------------------------- */

type KatexApi = (typeof import('katex'))['default'];

let katexRuntime: KatexApi | null = null;
let katexLoadPromise: Promise<KatexApi> | null = null;

/**
 * Load KaTeX and its stylesheet once, on the first document that actually needs
 * math. Documents without formulas never download the KaTeX chunk or fonts.
 */
export function ensureKatexLoaded(): Promise<KatexApi> {
  if (katexRuntime) return Promise.resolve(katexRuntime);
  if (!katexLoadPromise) {
    katexLoadPromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ])
      .then(([module]) => {
        katexRuntime = module.default;
        return katexRuntime;
      })
      .catch((error) => {
        // Allow a later document/view to retry after a transient chunk-load failure.
        katexLoadPromise = null;
        throw error;
      });
  }
  return katexLoadPromise;
}

function renderPendingMath(tex: string, displayMode: boolean): string {
  return (
    `<span class="math-pending${displayMode ? ' math-pending-display' : ''}" ` +
    `data-math-display="${displayMode ? 'true' : 'false'}">${escapeHtml(tex)}</span>`
  );
}

function renderKatexLoaded(katex: KatexApi, tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      output: 'htmlAndMathml',
    });
  } catch (error) {
    // `throwOnError: false` normally keeps KaTeX from throwing; if something
    // unexpected happens (e.g. a non-parse exception) show readable source
    // and the error message instead of breaking the whole document.
    const message = errorMessage(error);
    return (
      `<span class="katex-error" title="${escapeHtml(message)}">${escapeHtml(tex)}</span>` +
      `<span class="math-error-message">KaTeX 渲染失败：${escapeHtml(message)}</span>`
    );
  }
}

function renderKatex(tex: string, displayMode: boolean): string {
  if (!katexRuntime) return renderPendingMath(tex, displayMode);
  return renderKatexLoaded(katexRuntime, tex, displayMode);
}

/**
 * Render the `.math-pending` placeholders inside `container` in place. Once the
 * shared KaTeX chunk is loaded, subsequent `renderMarkdown` calls emit real
 * KaTeX synchronously (no placeholder and no flicker).
 */
export async function hydrateMathIn(container: HTMLElement): Promise<void> {
  if (!container) return;
  const pending = Array.from(container.querySelectorAll<HTMLElement>('.math-pending'));
  if (pending.length === 0) return;

  let katex: KatexApi;
  try {
    katex = await ensureKatexLoaded();
  } catch (error) {
    const message = `KaTeX 加载失败：${errorMessage(error)}`;
    for (const placeholder of pending) {
      if (!container.contains(placeholder)) continue;
      const tex = placeholder.textContent ?? '';
      placeholder.outerHTML =
        `<span class="katex-error" title="${escapeHtml(message)}">${escapeHtml(tex)}</span>` +
        `<span class="math-error-message">${escapeHtml(message)}</span>`;
    }
    return;
  }

  for (const placeholder of pending) {
    // A tab switch / re-render during the async load may have replaced this DOM.
    if (!container.contains(placeholder)) continue;
    const tex = placeholder.textContent ?? '';
    const displayMode = placeholder.dataset.mathDisplay === 'true';
    placeholder.outerHTML = renderKatexLoaded(katex, tex, displayMode);
  }
}

function renderMathBlock(tex: string, map?: [number, number] | null): string {
  return `<div class="katex-block"${sourceRangeAttrs(map)}>${renderKatex(tex, true)}</div>\n`;
}

function renderMathInline(tex: string): string {
  return `<span class="math-inline">${renderKatex(tex, false)}</span>`;
}

/** Text of a block line, without its block-context indentation. */
function blockLineText(state: StateBlock, line: number): string {
  const start = state.bMarks[line] + state.tShift[line];
  const end = state.eMarks[line];
  return start < end ? state.src.slice(start, end) : '';
}

/**
 * Index of a closing `$$` that ends `line` (trailing spaces allowed), or -1.
 * A `$$` preceded by an odd number of backslashes is considered escaped.
 */
function findClosingMathDelimiter(line: string): number {
  const trimmed = line.replace(/[ \t]+$/, '');
  if (!trimmed.endsWith('$$')) return -1;
  const index = trimmed.length - 2;
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && trimmed.charCodeAt(i) === 0x5c; i -= 1) backslashes += 1;
  return backslashes % 2 === 1 ? -1 : index;
}

/**
 * Block math: `$$…$$` on one line, or an opening `$$` (optionally followed by
 * the first line of TeX) closed by a line ending in `$$`.
 *
 * Registered before `fence` with paragraph alt-termination so a `$$` block can
 * also interrupt a paragraph, while `code` still wins for 4-space indented
 * input.
 */
function mathBlockRule(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const first = blockLineText(state, startLine);
  if (!first.startsWith('$$')) return false;

  const firstClose = findClosingMathDelimiter(first);
  let lastLine = -1;
  let rawContent = '';

  if (firstClose > 2) {
    // `$$ … $$` entirely on the opening line (needs at least one content char).
    rawContent = first.slice(2, firstClose);
    lastLine = startLine;
  } else if (firstClose === 2) {
    // `$$$$` — empty / ambiguous, leave it to the paragraph rule.
    return false;
  } else {
    // Multi-line. The opening line may already carry content after `$$`.
    const parts: string[] = [first.slice(2)];
    for (let line = startLine + 1; line < endLine; line += 1) {
      const text = blockLineText(state, line);
      const closeAt = findClosingMathDelimiter(text);
      if (closeAt >= 0) {
        parts.push(text.slice(0, closeAt));
        lastLine = line;
        break;
      }
      parts.push(text);
    }
    if (lastLine < 0) return false;
    rawContent = parts.join('\n');
  }

  const tex = rawContent.trim();
  if (!tex) return false;
  if (silent) return true;

  const token = state.push('math_block', 'div', 0);
  token.block = true;
  token.content = tex;
  token.markup = '$$';
  token.map = [startLine, lastLine + 1];
  state.line = lastLine + 1;
  return true;
}

/**
 * Inline math: `$…$` inside a single paragraph line.
 *
 * To avoid turning currency into formulas (`$5 and $10`):
 *  - the opening `$` must not be followed by whitespace, another `$` or EOL;
 *  - the first unescaped `$` is the only closing candidate; it must not be
 *    preceded by whitespace and must not be followed by a digit;
 *  - escaped dollars (`\$`) and newlines terminate the search.
 * Code spans/fences never reach this rule because markdown-it consumes them
 * with the backticks/fence rules.
 */
function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  const pos = state.pos;
  const max = state.posMax;

  if (src.charCodeAt(pos) !== 0x24 /* $ */) return false;
  if (pos + 1 >= max) return false;
  if (src.charCodeAt(pos + 1) === 0x24) return false; // `$$` belongs to block math

  // Do not start a single-dollar formula in the middle of a `$$` run:
  // `Text $$x$$ more` would otherwise be half-parsed as "$" + math + "$".
  // (A `$` that was itself escaped as `\$` is fine to follow with math.)
  if (pos > 0 && src.charCodeAt(pos - 1) === 0x24) {
    let backslashes = 0;
    for (let i = pos - 2; i >= 0 && src.charCodeAt(i) === 0x5c; i -= 1) backslashes += 1;
    if (backslashes % 2 === 0) return false;
  }

  const firstCode = src.charCodeAt(pos + 1);
  if (firstCode === 0x20 || firstCode === 0x09 || firstCode === 0x0a || firstCode === 0x0d) {
    return false;
  }

  let end = pos + 1;
  let closing = -1;
  while (end < max) {
    const code = src.charCodeAt(end);
    if (code === 0x0a || code === 0x0d) return false; // no cross-line inline math
    if (code === 0x5c /* \ */) {
      end += 2; // skip an escaped character (e.g. `\$`)
      continue;
    }
    if (code === 0x24) {
      closing = end;
      break;
    }
    end += 1;
  }
  if (closing < 0 || closing === pos + 1) return false;

  const before = src.charCodeAt(closing - 1);
  if (before === 0x20 || before === 0x09 || before === 0x0a || before === 0x0d) return false;

  const after = closing + 1 < max ? src.charCodeAt(closing + 1) : -1;
  if (after >= 0x30 && after <= 0x39) return false; // `$5 and $10`, `$5-$10`

  if (!silent) {
    const token = state.push('math_inline', '', 0);
    token.content = src.slice(pos + 1, closing);
    token.markup = '$';
  }
  state.pos = closing + 1;
  return true;
}

/* -------------------------------------------------------------------------- */
/* Code fences + Mermaid placeholders                                          */
/* -------------------------------------------------------------------------- */

interface CodeBlockParts {
  /** Language label shown in the header. */
  label: string;
  /** Value for the wrapper's data-lang attribute. */
  dataLang: string;
  /** Class attribute for the inner <code> element. */
  codeClass: string;
  /** Already-escaped / highlighted inner HTML. */
  innerHtml: string;
  /** Optional extra attributes (already escaped) on the inner <code> element. */
  codeAttrs?: string;
  /** Optional 0-based source line range [start, end). */
  map?: [number, number] | null;
}

function wrapCodeBlock(parts: CodeBlockParts): string {
  return (
    `<div class="code-block" data-lang="${escapeHtml(parts.dataLang)}"${sourceRangeAttrs(parts.map)}>` +
    `<div class="code-header"><span class="code-lang">${escapeHtml(parts.label)}</span>` +
    `<button type="button" class="code-copy">复制代码</button></div>` +
    `<pre><code class="${escapeHtml(parts.codeClass)}"${parts.codeAttrs ?? ''}>${parts.innerHtml}</code></pre></div>\n`
  );
}

function normalizeFenceLanguage(info: string): string {
  const first = info.trim().split(/\s+/)[0] ?? '';
  return first.toLowerCase();
}

type HighlightApi = typeof HighlightJs;

let highlightRuntime: HighlightApi | null = null;
let highlightLoadPromise: Promise<HighlightApi> | null = null;

/** Load highlight.js/common once, only when a fenced code block has a language. */
function ensureHighlightLoaded(): Promise<HighlightApi> {
  if (highlightRuntime) return Promise.resolve(highlightRuntime);
  if (!highlightLoadPromise) {
    highlightLoadPromise = import('highlight.js/lib/common')
      .then((module) => {
        highlightRuntime = module.default;
        return highlightRuntime;
      })
      .catch((error) => {
        highlightLoadPromise = null;
        throw error;
      });
  }
  return highlightLoadPromise;
}

function renderHighlightPending(code: string, lang: string, map?: [number, number] | null): string {
  return wrapCodeBlock({
    label: lang,
    dataLang: lang,
    codeClass: `hljs language-${lang}`,
    innerHtml: escapeHtml(code),
    codeAttrs: ` data-highlight-pending="true" data-highlight-lang="${escapeHtml(lang)}"`,
    map,
  });
}

/**
 * Highlight `.hljs[data-highlight-pending]` code blocks in place once the
 * highlight.js/common chunk is available. Unknown languages simply keep their
 * safe escaped text, exactly like the synchronous path.
 */
export async function hydrateHighlightIn(container: HTMLElement): Promise<void> {
  if (!container) return;
  const pending = Array.from(
    container.querySelectorAll<HTMLElement>('code[data-highlight-pending="true"]'),
  );
  if (pending.length === 0) return;

  let runtime: HighlightApi;
  try {
    runtime = await ensureHighlightLoaded();
  } catch (error) {
    // Let PDF export / placeholder waits finish even if the optional chunk failed.
    for (const code of pending) {
      if (container.contains(code)) delete code.dataset.highlightPending;
    }
    throw error;
  }

  for (const code of pending) {
    if (!container.contains(code)) continue;
    const lang = code.dataset.highlightLang ?? '';
    const source = code.textContent ?? '';
    if (lang && runtime.getLanguage(lang)) {
      try {
        code.innerHTML = runtime.highlight(source, {
          language: lang,
          ignoreIllegals: true,
        }).value;
      } catch {
        // Keep the escaped plain source if highlighting unexpectedly fails.
      }
    }
    delete code.dataset.highlightPending;
    delete code.dataset.highlightLang;
  }
}

function renderHighlightedFence(code: string, lang: string, map?: [number, number] | null): string {
  // No language: render escaped plain text with a `text` label (no auto
  // detection — deterministic and fast for arbitrary Agent output).
  if (!lang) {
    return wrapCodeBlock({
      label: 'text',
      dataLang: 'text',
      codeClass: 'hljs',
      innerHtml: escapeHtml(code),
      map,
    });
  }

  if (!highlightRuntime) return renderHighlightPending(code, lang, map);

  if (highlightRuntime.getLanguage(lang)) {
    try {
      const highlighted = highlightRuntime.highlight(code, {
        language: lang,
        ignoreIllegals: true,
      }).value;
      return wrapCodeBlock({
        label: lang,
        dataLang: lang,
        codeClass: `hljs language-${lang}`,
        innerHtml: highlighted,
        map,
      });
    } catch {
      // fall through to plain escaped output
    }
  }

  // Unknown language: keep the label for context, never run auto-detection.
  return wrapCodeBlock({
    label: lang,
    dataLang: lang,
    codeClass: `hljs language-${lang}`,
    innerHtml: escapeHtml(code),
    map,
  });
}

function renderIndentedCode(code: string, map?: [number, number] | null): string {
  return wrapCodeBlock({
    label: 'text',
    dataLang: 'text',
    codeClass: 'hljs',
    innerHtml: escapeHtml(code),
    map,
  });
}

/** Exact DOM contract shared with `mermaidRunner.ts` and ReaderView. */
function renderMermaidPlaceholder(source: string, map?: [number, number] | null): string {
  return (
    `<div class="mermaid-block" data-mermaid-state="pending"${sourceRangeAttrs(map)}>\n` +
    `  <div class="mermaid-toolbar"><span class="mermaid-label">Mermaid</span><button type="button" class="mermaid-open" title="放大查看">放大</button></div>\n` +
    `  <pre class="mermaid-source">${escapeHtml(source)}</pre>\n` +
    `  <div class="mermaid-diagram"></div>\n` +
    `  <div class="mermaid-error" hidden></div>\n` +
    `</div>\n`
  );
}

/* -------------------------------------------------------------------------- */
/* Local image rewriting                                                       */
/* -------------------------------------------------------------------------- */

const LOCAL_MEDIA_URL_PREFIX = 'https://local-media.invalid/?path=';

function makeLocalMediaUrl(absoluteWindowsPath: string): string {
  return `${LOCAL_MEDIA_URL_PREFIX}${encodeURIComponent(absoluteWindowsPath)}`;
}

/** Convert a safe `file:` URL into an absolute Windows path. */
function fileUrlToWindowsPath(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'file:') return null;
    let pathname = decodeURIComponent(url.pathname);
    if (url.host && url.host.toLowerCase() !== 'localhost') {
      // file://server/share/file → \\server\share\file
      const unc = `\\\\${url.host}${pathname.replace(/\//g, '\\')}`;
      return unc;
    }
    if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
    const windowsPath = pathname.replace(/\//g, '\\');
    if (/^[A-Za-z]:\\/.test(windowsPath) || windowsPath.startsWith('\\\\')) return windowsPath;
    return null;
  } catch {
    return null;
  }
}

function renderBlockedRemoteImage(alt: string, url: string): string {
  const safeAlt = escapeHtml(alt);
  const safeUrl = escapeHtml(url);
  return (
    `<span class="remote-image-blocked" title="离线模式未加载外链图片：${safeUrl}">` +
    `离线模式未加载外链图片：${safeAlt} (${safeUrl})</span>`
  );
}

function renderUnresolvedLocalImage(alt: string, src: string): string {
  const safeAlt = escapeHtml(alt);
  const safeSrc = escapeHtml(src);
  return (
    `<span class="local-image-unresolved" title="无法解析本地图片路径">` +
    `未加载本地图片：${safeAlt} (${safeSrc})</span>`
  );
}

/**
 * Image renderer.
 *  - `data:` URIs are left untouched (no network involved).
 *  - http(s) / protocol-relative / other remote schemes become an escaped
 *    placeholder; the reader never initiates a network request.
 *  - absolute Windows paths, safe `file:` URLs and relative paths (resolved
 *    against the current document directory) are rewritten to the local
 *    media virtual host handled by the .NET host.
 */
function renderImageToken(token: Token, filePath?: string): string {
  const rawSrc = String(token.attrGet('src') ?? '').trim();
  const rawTitle = token.attrGet('title');
  const title = rawTitle == null ? '' : String(rawTitle);
  const altRaw =
    token.children && token.children.length > 0
      ? inlinePlainText(token.children)
      : token.content || '';
  const alt = altRaw.replace(/\s+/g, ' ').trim();
  const altAttr = ` alt="${escapeHtml(alt)}"`;
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';

  if (!rawSrc) return renderUnresolvedLocalImage(alt, rawSrc);

  // Embedded data images are safe to keep as-is.
  if (/^data:/i.test(rawSrc)) {
    return `<img src="${escapeHtml(rawSrc)}"${altAttr}${titleAttr}>`;
  }

  // Remote images are blocked outright (offline-first; CSP also denies them).
  if (/^https?:/i.test(rawSrc) || rawSrc.startsWith('//')) {
    return renderBlockedRemoteImage(alt, rawSrc);
  }

  // markdown-it percent-encodes backslashes in link destinations
  // (`C:\Pics\a.png` arrives as `C:%5CPics%5Ca.png`), so decode path
  // separators before classifying absolute Windows paths / UNC shares.
  const pathSrc = rawSrc.replace(/%5c/gi, '\\').replace(/%2f/gi, '/');

  // Absolute Windows path (drive letter or UNC) — local.
  if (/^[A-Za-z]:[\\/]/.test(pathSrc) || pathSrc.startsWith('\\\\')) {
    const abs = resolvePath('', pathSrc);
    if (abs) return `<img src="${escapeHtml(makeLocalMediaUrl(abs))}"${altAttr}${titleAttr}>`;
    return renderUnresolvedLocalImage(alt, rawSrc);
  }

  // Other URL schemes never leave the app.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawSrc)) {
    if (/^file:/i.test(rawSrc)) {
      const converted = fileUrlToWindowsPath(rawSrc);
      if (converted) {
        const abs = resolvePath('', converted);
        if (abs) return `<img src="${escapeHtml(makeLocalMediaUrl(abs))}"${altAttr}${titleAttr}>`;
      }
    }
    return renderBlockedRemoteImage(alt, rawSrc);
  }

  // Relative path (also covers `/root-relative` and `%20` / spaces).
  if (!filePath) return renderUnresolvedLocalImage(alt, rawSrc);
  const abs = resolveFromFile(filePath, rawSrc);
  if (!abs) return renderUnresolvedLocalImage(alt, rawSrc);
  return `<img src="${escapeHtml(makeLocalMediaUrl(abs))}"${altAttr}${titleAttr}>`;
}

/* -------------------------------------------------------------------------- */
/* Renderer factory                                                            */
/* -------------------------------------------------------------------------- */

function createMarkdownRenderer(): MarkdownItInstance {
  const md = new MarkdownIt({
    html: false, // critical: raw HTML is always escaped
    xhtmlOut: false,
    breaks: false,
    linkify: true,
    typographer: false,
    langPrefix: 'language-',
  });

  // GFM footnotes + task lists. Task-list checkboxes stay disabled because
  // reading is read-only (editing happens in the CodeMirror source view).
  // `@types/markdown-it-footnote` still imports the legacy @types/markdown-it
  // namespace while markdown-it 15 ships its own types; the runtime contract
  // is identical, so bridge the two type identities here.
  md.use(footnote as unknown as (md: MarkdownItInstance) => void);
  md.use(taskLists, { enabled: false, label: false, labelAfter: false });

  /* ----------------------------- block rules ----------------------------- */
  md.block.ruler.before('hr', 'frontmatter', frontmatterBlockRule);
  md.block.ruler.before('fence', 'math_block', mathBlockRule, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });
  md.inline.ruler.after('escape', 'math_inline', mathInlineRule);
  md.core.ruler.after('inline', 'github_alerts', githubAlertsRule);
  md.core.ruler.after('github_alerts', 'source_line_map', (state: StateCore) => {
    const mappedTypes = new Set([
      'heading_open',
      'paragraph_open',
      'blockquote_open',
      'alert_open',
      'bullet_list_open',
      'ordered_list_open',
      'list_item_open',
    ]);
    for (const token of state.tokens) {
      if (!token.map || token.hidden) continue;
      if (mappedTypes.has(token.type)) {
        token.attrSet('data-src-start', String(token.map[0]));
        token.attrSet('data-src-end', String(token.map[1]));
      } else if (token.type === 'tr_open') {
        token.attrSet('data-sync-line', String(token.map[0]));
      }
    }
  });

  /* --------------------------- frontmatter card -------------------------- */
  md.renderer.rules.frontmatter = (tokens, idx) =>
    renderFrontmatterCard(tokens[idx].content, tokens[idx].map);

  /* ------------------------------ headings ------------------------------- */
  md.renderer.rules.heading_open = (tokens, idx, options, rawEnv, self) => {
    const token = tokens[idx];
    const env = ensureRenderEnv(rawEnv);
    const inline = tokens[idx + 1];
    const rawText =
      inline && inline.type === 'inline'
        ? inline.children && inline.children.length > 0
          ? inlinePlainText(inline.children)
          : inline.content
        : '';
    const text = rawText.replace(/\s+/g, ' ').trim();
    const id = uniqueHeadingId(text, env.usedHeadingIds);
    token.attrSet('id', id);
    env.headings.push({ id, text, level: headingLevel(token) });
    return self.renderToken(tokens, idx, options);
  };

  /* ------------------------------- alerts -------------------------------- */
  md.renderer.rules.alert_open = (tokens, idx) => {
    const meta = tokens[idx].meta as { alertKind?: string } | null;
    const kind = (meta && meta.alertKind ? toAlertKind(meta.alertKind) : null) ?? 'note';
    return (
      `<div class="markdown-alert markdown-alert-${kind}" role="note"${sourceRangeAttrs(tokens[idx].map)}>\n` +
      `<div class="markdown-alert-title">${ALERT_ICONS[kind]}<span class="markdown-alert-label">${ALERT_TITLES[kind]}</span></div>\n`
    );
  };
  md.renderer.rules.alert_close = () => '</div>\n';

  /* ------------------------------- tables -------------------------------- */
  md.renderer.rules.table_open = (tokens, idx, options, _env, self) =>
    `<div class="table-wrap"${sourceRangeAttrs(tokens[idx].map)}>${self.renderToken(tokens, idx, options)}`;
  md.renderer.rules.table_close = (tokens, idx, options, _env, self) =>
    `${self.renderToken(tokens, idx, options)}</div>\n`;

  /* ------------------------------- images -------------------------------- */
  md.renderer.rules.image = (tokens, idx, _options, rawEnv) => {
    const env = rawEnv as unknown as Partial<RenderEnv> | undefined;
    return renderImageToken(tokens[idx], env?.filePath);
  };

  /* ---------------------------- code / mermaid --------------------------- */
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const lang = normalizeFenceLanguage(token.info || '');
    if (lang === 'mermaid') return renderMermaidPlaceholder(token.content, token.map);
    return renderHighlightedFence(token.content, lang, token.map);
  };
  md.renderer.rules.code_block = (tokens, idx) =>
    renderIndentedCode(tokens[idx].content, tokens[idx].map);

  /* -------------------------------- math --------------------------------- */
  md.renderer.rules.math_block = (tokens, idx) =>
    renderMathBlock(tokens[idx].content, tokens[idx].map);
  md.renderer.rules.math_inline = (tokens, idx) => renderMathInline(tokens[idx].content);

  return md;
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Render Markdown source to safe HTML plus the list of headings that were
 * actually rendered (H1–H6 in document order, including KaTeX-free plain
 * text and deterministic unique ids).
 *
 * @param source   Raw Markdown source (frontmatter included).
 * @param options  `filePath` is the absolute path of the Markdown file; it is
 *                 used as the base directory when resolving relative images.
 */
export function renderMarkdown(
  source: string,
  options?: { filePath?: string },
): RenderedMarkdown {
  const normalized = (source ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const env: RenderEnv = {
    headings: [],
    usedHeadingIds: new Set<string>(),
    filePath: options?.filePath,
  };
  const md = createMarkdownRenderer();
  const html = md.render(normalized, env as unknown as Env);
  return { html, headings: env.headings };
}

function classifyTopLevelToken(token: Token): MarkdownBlockKind {
  switch (token.type) {
    case 'frontmatter':
      return 'frontmatter';
    case 'heading_open':
      return 'heading';
    case 'paragraph_open':
      return 'paragraph';
    case 'bullet_list_open':
    case 'ordered_list_open':
      return 'list';
    case 'blockquote_open':
      return 'blockquote';
    case 'alert_open':
      return 'alert';
    case 'table_open':
      return 'table';
    case 'fence':
      return normalizeFenceLanguage(token.info || '') === 'mermaid' ? 'mermaid' : 'code';
    case 'code_block':
      return 'code';
    case 'math_block':
      return 'math';
    case 'hr':
      return 'hr';
    case 'footnote_block_open':
      return 'footnote';
    default:
      return 'paragraph';
  }
}

/**
 * Parse the whole document once (preserving reference links, footnotes and
 * deterministic heading slug deduplication), then split into top-level paired
 * blocks (raw source lines + rendered HTML) for bilingual-style parallel split
 * view. Every non-blank line in the document is covered so no source is ever
 * hidden or lost.
 */
export function renderMarkdownBlocks(
  source: string,
  options?: { filePath?: string },
): RenderedMarkdownBlocks {
  const normalized = (source ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const hadTrailingNewline = normalized.endsWith('\n');
  const lines = normalized.split('\n');
  if (hadTrailingNewline) lines.pop();

  const env: RenderEnv = {
    headings: [],
    usedHeadingIds: new Set<string>(),
    filePath: options?.filePath,
  };
  const md = createMarkdownRenderer();
  const tokens = md.parse(normalized, env as unknown as Env);

  interface RawGroup {
    kind: MarkdownBlockKind;
    startLine: number;
    endLine: number;
    html: string;
    isFootnoteBlock: boolean;
  }

  const groups: RawGroup[] = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    let endIdx = i;
    if (token.nesting === 1) {
      let depth = 1;
      for (let j = i + 1; j < tokens.length; j += 1) {
        depth += tokens[j].nesting;
        if (depth === 0) {
          endIdx = j;
          break;
        }
      }
    }
    const slice = tokens.slice(i, endIdx + 1);
    const kind = classifyTopLevelToken(token);
    const html = md.renderer.render(slice, md.options, env as unknown as Env);
    const mapped = slice.find((t) => t.map && t.map.length >= 2)?.map;

    if (kind === 'footnote') {
      groups.push({
        kind: 'footnote',
        startLine: -1,
        endLine: -1,
        html,
        isFootnoteBlock: true,
      });
    } else if (mapped) {
      const startLine = Math.max(0, Math.min(mapped[0], lines.length));
      const endLine = Math.max(startLine, Math.min(mapped[1], lines.length));
      // Trim trailing blank lines that markdown-it sometimes includes in map[1].
      let trimmedEnd = endLine;
      while (trimmedEnd > startLine + 1 && lines[trimmedEnd - 1].trim() === '') {
        trimmedEnd -= 1;
      }
      groups.push({
        kind,
        startLine,
        endLine: trimmedEnd,
        html,
        isFootnoteBlock: false,
      });
    }
    i = endIdx + 1;
  }

  const covered = new Uint8Array(lines.length);
  const mappedGroups = groups.filter((g) => !g.isFootnoteBlock);
  const footnoteGroups = groups.filter((g) => g.isFootnoteBlock);

  for (const g of mappedGroups) {
    for (let l = g.startLine; l < g.endLine && l < lines.length; l += 1) {
      covered[l] = 1;
    }
  }

  // Collect uncovered non-blank line ranges (e.g. link reference definitions
  // `[id]: url` or footnote definitions `[^1]: text`) so 100% of content stays editable.
  const metaGroups: RawGroup[] = [];
  let lineIdx = 0;
  while (lineIdx < lines.length) {
    if (covered[lineIdx] || lines[lineIdx].trim() === '') {
      lineIdx += 1;
      continue;
    }
    const start = lineIdx;
    while (lineIdx < lines.length && !covered[lineIdx] && lines[lineIdx].trim() !== '') {
      lineIdx += 1;
    }
    metaGroups.push({
      kind: 'meta',
      startLine: start,
      endLine: lineIdx,
      html: '<div class="parallel-meta-hint">引用 / 脚注定义（原文已保留）</div>',
      isFootnoteBlock: false,
    });
  }

  const ordered = [...mappedGroups, ...metaGroups].sort(
    (a, b) => a.startLine - b.startLine || a.endLine - b.endLine,
  );

  const blocks: RenderedBlock[] = ordered.map((g, idx) => ({
    key: `blk-${idx}-${g.startLine}`,
    kind: g.kind,
    startLine: g.startLine,
    endLine: g.endLine,
    source: lines.slice(g.startLine, g.endLine).join('\n'),
    html: g.html,
  }));

  for (let f = 0; f < footnoteGroups.length; f += 1) {
    blocks.push({
      key: `footnote-${f}`,
      kind: 'footnote',
      startLine: -1,
      endLine: -1,
      source: '',
      html: footnoteGroups[f].html,
      readonly: true,
    });
  }

  if (blocks.length === 0) {
    blocks.push({
      key: 'empty-0',
      kind: 'paragraph',
      startLine: 0,
      endLine: lines.length,
      source: normalized,
      html: '',
    });
  }

  return { blocks, headings: env.headings };
}
