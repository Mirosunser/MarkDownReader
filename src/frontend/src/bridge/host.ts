import type { AppInitResult, SearchResult, WriteFileResult } from '../types';

interface WebViewMessageEventLike {
  data: unknown;
}

interface WebViewLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', handler: (event: WebViewMessageEventLike) => void): void;
}

interface HostResponse {
  id?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
  code?: string;
  event?: string;
  payload?: unknown;
}

export class HostError extends Error {
  code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'HostError';
    this.code = code;
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: HostError) => void;
  timer: number;
}

const pending = new Map<string, PendingRequest>();
const listeners = new Map<string, Set<(payload: unknown) => void>>();
let initialized = false;
let bridgeSequence = 0;

function getWebView(): WebViewLike | null {
  const chrome = (window as unknown as { chrome?: { webview?: WebViewLike } }).chrome;
  return chrome?.webview ?? null;
}

function dispatchEvent(event: string, payload: unknown): void {
  const handlers = listeners.get(event);
  if (!handlers) return;
  for (const handler of handlers) {
    try {
      handler(payload);
    } catch (error) {
      console.error(`Host event handler failed for ${event}`, error);
    }
  }
}

export function initBridge(): boolean {
  if (initialized) return true;
  const webview = getWebView();
  if (!webview) return false;

  webview.addEventListener('message', (event) => {
    let data = event.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (!data || typeof data !== 'object') return;
    const message = data as HostResponse;
    if (typeof message.event === 'string') {
      dispatchEvent(message.event, message.payload);
      return;
    }
    if (!message.id) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    window.clearTimeout(entry.timer);
    if (message.ok) {
      entry.resolve(message.result);
    } else {
      entry.reject(new HostError(message.error || '宿主请求失败', message.code));
    }
  });
  initialized = true;
  return true;
}

export function hasHostBridge(): boolean {
  return getWebView() !== null;
}

export function invoke<T>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 60000,
): Promise<T> {
  if (!initialized) initBridge();
  const webview = getWebView();
  if (!webview) {
    return Promise.reject(new HostError('此界面需要在 MarkDownReader 宿主窗口中运行。', 'NO_HOST'));
  }
  const id = `req_${Date.now().toString(36)}_${++bridgeSequence}`;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new HostError(`宿主请求超时：${method}`, 'TIMEOUT'));
    }, timeoutMs);
    pending.set(id, {
      resolve: resolve as (value: unknown) => void,
      reject,
      timer,
    });
    try {
      webview.postMessage({ id, method, params });
    } catch (error) {
      pending.delete(id);
      window.clearTimeout(timer);
      reject(new HostError(`无法发送宿主请求：${String(error)}`));
    }
  });
}

export function onHostEvent<T = unknown>(
  event: string,
  handler: (payload: T) => void,
): () => void {
  let handlers = listeners.get(event);
  if (!handlers) {
    handlers = new Set();
    listeners.set(event, handlers);
  }
  const wrapped = handler as (payload: unknown) => void;
  handlers.add(wrapped);
  return () => {
    handlers?.delete(wrapped);
  };
}

export function isConflictError(error: unknown): boolean {
  return error instanceof HostError && error.code === 'CONFLICT';
}

// Convenience typed wrappers for callers that want compile-time checked results.
export type { AppInitResult, SearchResult, WriteFileResult };
