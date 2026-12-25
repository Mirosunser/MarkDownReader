import { useCallback } from 'react';
import type { RefObject } from 'react';
import { invoke } from '../bridge/host';
import { useAppStore } from '../state/useAppStore';
import type { Tab } from '../types';
import { safeDecode, scrollToAnchorIn } from '../utils/dom';
import { isTextFile, resolveFromFile } from '../utils/path';

/**
 * Returns a click handler for links rendered inside markdown. Relative text/Markdown
 * links open in-app, external http(s)/mailto links are delegated to the host whitelist,
 * and in-document hash links scroll the supplied container.
 */
export function useMarkdownLinks(
  tab: Tab | null,
  containerRef: RefObject<HTMLElement | null>,
): (rawHref: string) => Promise<void> {
  const openFile = useAppStore((state) => state.openFile);
  const showToast = useAppStore((state) => state.showToast);

  return useCallback(
    async (rawHref: string) => {
      if (!tab) return;
      const href = rawHref.trim();
      if (!href) return;

      if (href.startsWith('#')) {
        const ok = scrollToAnchorIn(containerRef.current, href.slice(1));
        if (!ok) showToast('未找到对应的锚点', 'info');
        return;
      }

      if (/^(https?:|mailto:)/i.test(href)) {
        try {
          await invoke('shell.openExternal', { url: href });
        } catch (error) {
          showToast(
            `无法打开外部链接：${error instanceof Error ? error.message : String(error)}`,
            'error',
          );
        }
        return;
      }

      // markdown-it percent-encodes backslashes in Windows paths (%5C). Decode
      // before scheme detection so C:%5Cpath is treated as a local drive path.
      const decodedHref = safeDecode(href);
      const isDrivePath = /^[A-Za-z]:[\\/]/.test(decodedHref);
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decodedHref) && !isDrivePath) {
        showToast('不支持打开此链接协议', 'info');
        return;
      }

      const hashIndex = href.indexOf('#');
      const rawAnchor = hashIndex >= 0 ? href.slice(hashIndex + 1) : undefined;
      const target = resolveFromFile(tab.path, href);
      if (!target) return;
      if (!isTextFile(target)) {
        showToast('仅支持在应用内打开 Markdown / 文本文件链接', 'info');
        return;
      }
      await openFile(target, { anchor: rawAnchor ? safeDecode(rawAnchor) : undefined });
    },
    [tab, containerRef, openFile, showToast],
  );
}
