import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Modern Chromium (WebView2) only needs WOFF2 for KaTeX. Drop the legacy WOFF/TTF
 * fallbacks from katex.min.css before Vite processes its font URLs, so those
 * files are neither emitted into wwwroot nor embedded into the host assembly.
 */
function stripKatexLegacyFontFallbacks(): Plugin {
  return {
    name: 'strip-katex-legacy-font-fallbacks',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]katex[\\/]dist[\\/]katex(?:\.min)?\.css(?:\?|$)/i.test(id)) return null;
      const stripped = code.replace(
        /,\s*url\([^)]*\.(?:woff|ttf)(?:[?#][^)]*)?\)\s*format\(['"]?(?:woff|truetype)['"]?\)/gi,
        '',
      );
      return stripped === code ? null : { code: stripped, map: null };
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), stripKatexLegacyFontFallbacks()],
  build: {
    outDir: path.resolve(__dirname, '../MarkDownReader.Host/wwwroot'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    cssCodeSplit: true,
    rolldownOptions: {
      output: {
        // Vite 8 / Rolldown: keep stable shared dependencies in their own cacheable
        // chunks while heavy, view-only libraries stay behind their lazy imports.
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](?:react|react-dom|scheduler|zustand)[\\/]/,
              priority: 100,
            },
            {
              name: 'markdown-vendor',
              test: /node_modules[\\/](?:markdown-it|markdown-it-footnote|markdown-it-task-lists|yaml)[\\/]/,
              priority: 90,
            },
            {
              name: 'highlight-vendor',
              test: /node_modules[\\/]highlight\.js[\\/]/,
              priority: 85,
            },
            {
              name: 'diff-vendor',
              test: /node_modules[\\/]diff[\\/]/,
              priority: 80,
            },
            {
              name: 'ui-vendor',
              test: /node_modules[\\/]lucide-react[\\/]/,
              priority: 70,
            },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
});
