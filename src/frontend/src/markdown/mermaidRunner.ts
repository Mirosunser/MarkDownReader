/**
 * Offline Mermaid renderer for the reader.
 *
 * The Markdown pipeline emits `.mermaid-block` placeholders
 * (`data-mermaid-state="pending"`) whose `.mermaid-source` holds the raw
 * definition. This module turns each placeholder into an inline SVG, following
 * the active reader theme, without any network access.
 *
 * All renders are serialised through one queue because Mermaid keeps global
 * configuration (`mermaid.initialize`) and mutable DOM scratch nodes. A newer
 * `renderMermaidBlocks` run for the same container supersedes older runs, and
 * results are only written when the block is still the current one (and still
 * attached, for containers that were attached when rendering started).
 */
import type mermaid from 'mermaid';
import type { Theme } from '../types';

type MermaidApi = typeof mermaid;

let mermaidRuntime: MermaidApi | null = null;
let mermaidLoadPromise: Promise<MermaidApi> | null = null;

/** Load the Mermaid package once, only after a real `.mermaid-block` asked for a render. */
function ensureMermaidLoaded(): Promise<MermaidApi> {
  if (mermaidRuntime) return Promise.resolve(mermaidRuntime);
  if (!mermaidLoadPromise) {
    mermaidLoadPromise = import('mermaid')
      .then((module) => {
        mermaidRuntime = module.default;
        return mermaidRuntime;
      })
      .catch((error) => {
        mermaidLoadPromise = null;
        throw error;
      });
  }
  return mermaidLoadPromise;
}

/** Mirrors `--font-ui` in theme.css so labels match the rest of the reader. */
const MERMAID_FONT_FAMILY =
  "'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif";

type MermaidTheme = 'default' | 'dark' | 'neutral';

function mermaidThemeFor(theme: Theme): MermaidTheme {
  switch (theme) {
    case 'dark':
      return 'dark';
    case 'sepia':
      return 'neutral';
    case 'light':
    default:
      return 'default';
  }
}

let renderCounter = 0;

function sanitizeId(value: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'mermaid';
}

/**
 * Unique DOM/SVG id per render: counter + timestamp + random suffix, always
 * prefixed with a letter so it is safe as a CSS selector / DOM id. The caller
 * supplied base is kept as a readable prefix.
 */
function createRenderId(base: string): string {
  renderCounter += 1;
  const random = Math.random().toString(36).slice(2, 8);
  return `mmd-${sanitizeId(base)}-${Date.now().toString(36)}-${renderCounter}-${random}`;
}

function initializeMermaid(mermaid: MermaidApi, theme: Theme): void {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: mermaidThemeFor(theme),
    fontFamily: MERMAID_FONT_FAMILY,
    // Do not inject Mermaid's own error diagram into the page on bad syntax;
    // the reader renders a controlled `.mermaid-error` message instead.
    suppressErrorRendering: true,
  });
}

/**
 * Remove temporary nodes Mermaid may leave behind in `<body>` (notably the
 * `d<id>` scratch container on parse errors / after cancellation).
 */
function cleanupMermaidArtifacts(renderId: string): void {
  if (typeof document === 'undefined') return;
  for (const id of [renderId, `d${renderId}`]) {
    const element = document.getElementById(id);
    if (element) element.remove();
  }
}

function describeError(error: unknown): string {
  let message = error instanceof Error ? error.message : String(error ?? '');
  message = message.trim();
  if (!message) message = '未知错误';
  if (message.length > 2000) message = `${message.slice(0, 2000)}…`;
  return message;
}

/* -------------------------------------------------------------------------- */
/* Render queue (protects Mermaid's global initialize/render state)            */
/* -------------------------------------------------------------------------- */

let renderQueue: Promise<void> = Promise.resolve();

function enqueueRender<T>(task: () => Promise<T>): Promise<T> {
  const result = renderQueue.then(task, task);
  renderQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Render one Mermaid definition to an SVG string.
 *
 * `id` is used as a readable prefix; the actual DOM/SVG id is made unique per
 * call so repeated renders and theme switches never collide. Rejects when
 * Mermaid cannot render the source (temporary DOM nodes are cleaned up).
 */
export function renderMermaidSvg(source: string, id: string, theme: Theme): Promise<string> {
  const renderId = createRenderId(id || 'mermaid');
  return enqueueRender(async () => {
    if (!source || !source.trim()) {
      throw new Error('图表源码为空');
    }
    const mermaid = await ensureMermaidLoaded();
    initializeMermaid(mermaid, theme);
    try {
      const result = await mermaid.render(renderId, source);
      if (!result || typeof result.svg !== 'string' || !result.svg) {
        throw new Error('Mermaid 未返回 SVG 内容');
      }
      return result.svg;
    } finally {
      cleanupMermaidArtifacts(renderId);
    }
  });
}

/** Per-container run id: a newer run supersedes all older runs for that node. */
const containerRuns = new WeakMap<HTMLElement, number>();
let runCounter = 0;

/**
 * Render every `.mermaid-block` inside `container` for the given theme.
 *
 * Each block's `.mermaid-source` textContent is rendered sequentially (Mermaid
 * is not concurrency-safe). State is reflected on the block:
 *   - `data-mermaid-state="pending"` while rendering
 *   - `data-mermaid-state="done"` after the SVG was inserted
 *   - `data-mermaid-state="error"` on failure, with `.mermaid-error` shown
 *
 * Never throws: a bad diagram only marks that block as failed.
 */
export async function renderMermaidBlocks(container: HTMLElement, theme: Theme): Promise<void> {
  if (!container) return;

  runCounter += 1;
  const runId = runCounter;
  containerRuns.set(container, runId);

  const blocks = Array.from(container.querySelectorAll<HTMLElement>('.mermaid-block'));
  // When the container lives in the document, a block that is removed while
  // its render is in flight must not be written to. Detached containers (e.g.
  // unit-test harnesses) are allowed to finish.
  const attachedAtStart = container.isConnected;

  for (let index = 0; index < blocks.length; index += 1) {
    // A newer run for this container started — stop producing stale output.
    if (containerRuns.get(container) !== runId) return;

    const block = blocks[index];
    if (attachedAtStart && !block.isConnected) continue;

    const sourceElement = block.querySelector<HTMLElement>('.mermaid-source');
    const diagramElement = block.querySelector<HTMLElement>('.mermaid-diagram');
    const errorElement = block.querySelector<HTMLElement>('.mermaid-error');
    const source = sourceElement?.textContent ?? '';

    if (!diagramElement) {
      // Defensive: a malformed placeholder should fail alone, not the batch.
      block.dataset.mermaidState = 'error';
      if (errorElement) {
        errorElement.hidden = false;
        errorElement.textContent = 'Mermaid 渲染失败：缺少图表容器';
      }
      continue;
    }

    const token = `${runId}-${index}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    block.dataset.mermaidRenderToken = token;
    block.dataset.mermaidState = 'pending';
    if (errorElement) {
      errorElement.hidden = true;
      errorElement.textContent = '';
    }

    const isCurrent = (): boolean => {
      if (containerRuns.get(container) !== runId) return false;
      if (block.dataset.mermaidRenderToken !== token) return false;
      if (attachedAtStart && !block.isConnected) return false;
      return true;
    };

    if (!source.trim()) {
      if (isCurrent()) {
        diagramElement.innerHTML = '';
        block.dataset.mermaidState = 'error';
        if (errorElement) {
          errorElement.hidden = false;
          errorElement.textContent = 'Mermaid 渲染失败：图表源码为空';
        }
      }
      continue;
    }

    try {
      const svg = await renderMermaidSvg(source, `mermaid-block-${index}`, theme);
      if (!isCurrent()) continue;
      diagramElement.innerHTML = svg;
      block.dataset.mermaidState = 'done';
      block.dataset.mermaidTheme = theme;
      if (errorElement) {
        errorElement.hidden = true;
        errorElement.textContent = '';
      }
    } catch (error) {
      if (!isCurrent()) continue;
      // Do not leave an old (possibly wrong-theme) diagram next to the error.
      diagramElement.innerHTML = '';
      block.dataset.mermaidState = 'error';
      if (errorElement) {
        errorElement.hidden = false;
        errorElement.textContent = `Mermaid 渲染失败：${describeError(error)}`;
      }
    }
  }
}
