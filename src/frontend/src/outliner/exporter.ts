import { BRANCH_COLORS, computeMindMapLayout, edgeBezierPath, formatNodeDisplayText } from './layout';
import type { MindMapLayoutOptions } from './layout';
import type { MindMapDirection, OutlineNode } from './types';
import type { Theme } from '../types';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

interface ExportPalette {
  bg: string;
  rootBg: string;
  rootText: string;
  nodeBg: string;
  nodeBorder: string;
  nodeText: string;
  muted: string;
  rawBg: string;
}

function getPalette(theme: Theme): ExportPalette {
  if (theme === 'light') {
    return {
      bg: '#f5f8fb',
      rootBg: '#0f766e',
      rootText: '#ffffff',
      nodeBg: '#ffffff',
      nodeBorder: '#cbd5e1',
      nodeText: '#0f172a',
      muted: '#64748b',
      rawBg: '#eef2f6',
    };
  }
  if (theme === 'sepia') {
    return {
      bg: '#f4ecd8',
      rootBg: '#5c6b2e',
      rootText: '#fffef7',
      nodeBg: '#fbf6e8',
      nodeBorder: '#d7c9a6',
      nodeText: '#3b3322',
      muted: '#7a6c52',
      rawBg: '#efe5cc',
    };
  }
  return {
    bg: '#0b1220',
    rootBg: '#0ea5e9',
    rootText: '#f8fafc',
    nodeBg: '#162033',
    nodeBorder: '#334155',
    nodeText: '#f1f5f9',
    muted: '#94a3b8',
    rawBg: '#1e293b',
  };
}

export function buildMindMapSvg(
  root: OutlineNode,
  collapsedIds: Set<string>,
  direction: MindMapDirection,
  showRaw: boolean,
  theme: Theme,
  options?: MindMapLayoutOptions,
): { svg: string; width: number; height: number } {
  const layout = computeMindMapLayout(root, collapsedIds, direction, showRaw, options);
  const p = getPalette(theme);
  const font = "Segoe UI, Microsoft YaHei UI, Microsoft YaHei, PingFang SC, system-ui, sans-serif";

  const edgeSvg = layout.edges
    .map((edge) => {
      const color = BRANCH_COLORS[Math.max(0, edge.branchIndex) % BRANCH_COLORS.length];
      const strokeW = edge.depth === 1 ? 2.6 : 1.9;
      return `<path d="${edgeBezierPath(edge)}" fill="none" stroke="${color}" stroke-width="${strokeW}" stroke-linecap="round" opacity="0.88" />`;
    })
    .join('\n');

  const nodeSvg = layout.nodes
    .map((ln) => {
      const color = ln.depth === 0 ? p.rootBg : BRANCH_COLORS[Math.max(0, ln.branchIndex) % BRANCH_COLORS.length];
      const isRoot = ln.depth === 0;
      const isRaw = ln.node.kind === 'raw';
      const fill = isRoot ? p.rootBg : isRaw ? p.rawBg : p.nodeBg;
      const stroke = isRoot ? p.rootBg : color;
      const strokeW = isRoot ? 2 : ln.depth === 1 ? 1.8 : 1.2;
      const radius = isRoot ? 14 : 10;
      const fontSize = ln.fontSize;
      const fontWeight = isRoot ? 700 : ln.depth === 1 ? 600 : 400;
      const textColor = isRoot ? p.rootText : p.nodeText;
      const lineH = ln.lineHeight;
      const textStartX = ln.x + (isRoot ? 22 : ln.depth === 1 ? 15 : 12) + (ln.node.kind === 'task' ? 18 : 0);
      const totalTextH = ln.lines.length * lineH;
      const firstLineY = ln.y + (ln.height - totalTextH - (ln.node.note ? 16 : 0)) / 2 + fontSize * 0.85;

      const taskSvg =
        ln.node.kind === 'task'
          ? `<rect x="${ln.x + 12}" y="${ln.y + ln.height / 2 - 6}" width="12" height="12" rx="3" fill="${ln.node.checked ? color : 'none'}" stroke="${color}" stroke-width="1.5" />` +
            (ln.node.checked
              ? `<path d="M ${ln.x + 14.5} ${ln.y + ln.height / 2} L ${ln.x + 17.5} ${ln.y + ln.height / 2 + 3} L ${ln.x + 21.5} ${ln.y + ln.height / 2 - 3}" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />`
              : '')
          : '';

      const textLines = ln.lines
        .map(
          (line, idx) =>
            `<text x="${textStartX}" y="${firstLineY + idx * lineH}" font-family="${font}" font-size="${fontSize}" font-weight="${fontWeight}" fill="${textColor}"${ln.node.kind === 'task' && ln.node.checked ? ' text-decoration="line-through" opacity="0.65"' : ''}>${escapeXml(line)}</text>`,
        )
        .join('');

      const noteSvg = ln.node.note
        ? `<text x="${textStartX}" y="${firstLineY + ln.lines.length * lineH + 2}" font-family="${font}" font-size="11" fill="${p.muted}">${escapeXml(formatNodeDisplayText(ln.node.note.split('\n')[0]).slice(0, 32))}</text>`
        : '';

      const badgeSvg =
        ln.isCollapsed && ln.hiddenCount > 0
          ? `<circle cx="${ln.side === 'left' ? ln.x - 10 : ln.x + ln.width + 10}" cy="${ln.y + ln.height / 2}" r="9" fill="${color}" />` +
            `<text x="${ln.side === 'left' ? ln.x - 10 : ln.x + ln.width + 10}" y="${ln.y + ln.height / 2 + 3.5}" text-anchor="middle" font-family="${font}" font-size="10" font-weight="700" fill="#fff">${ln.hiddenCount}</text>`
          : '';

      return `<g><rect x="${ln.x}" y="${ln.y}" width="${ln.width}" height="${ln.height}" rx="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}" />${taskSvg}${textLines}${noteSvg}${badgeSvg}</g>`;
    })
    .join('\n');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(layout.width)}" height="${Math.ceil(layout.height)}" viewBox="${layout.minX} ${layout.minY} ${layout.width} ${layout.height}">
  <rect x="${layout.minX}" y="${layout.minY}" width="${layout.width}" height="${layout.height}" fill="${p.bg}" />
  <g class="edges">${edgeSvg}</g>
  <g class="nodes">${nodeSvg}</g>
</svg>`;

  return { svg, width: Math.ceil(layout.width), height: Math.ceil(layout.height) };
}

export async function renderSvgToPngBase64(svg: string, width: number, height: number, scale = 2): Promise<string> {
  // The app CSP allows `data:` images but not `blob:` (and does not need an
  // exception just for PNG export). Encode the SVG as a data URL so Image can
  // always decode it, then rasterise it on a 2x canvas.
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const img = new Image();
  img.decoding = 'async';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('SVG 图像解码失败'));
    img.src = url;
  });
  const maxDim = 8192;
  const effectiveScale = Math.min(scale, maxDim / Math.max(width, height, 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * effectiveScale));
  canvas.height = Math.max(1, Math.round(height * effectiveScale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 Canvas 上下文');
  ctx.scale(effectiveScale, effectiveScale);
  ctx.drawImage(img, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/png');
  return dataUrl.replace(/^data:image\/png;base64,/, '');
}

export function exportNodeToMarkdown(root: OutlineNode): string {
  const lines: string[] = [];
  const walk = (node: OutlineNode, indent: string) => {
    if (node.kind === 'document') {
      // A document root already containing a heading must not emit a synthetic
      // duplicate title above it.
      if (!node.children.some((child) => child.kind === 'heading')) {
        lines.push(`# ${node.text}`);
        lines.push('');
      }
      for (const child of node.children) walk(child, '');
      return;
    }
    if (node.kind === 'heading') {
      const level = Math.max(1, Math.min(6, node.level || 1));
      lines.push(`${'#'.repeat(level)} ${node.text}`);
      lines.push('');
      for (const child of node.children) walk(child, '');
      return;
    }
    if (node.kind === 'list' || node.kind === 'task') {
      const marker = node.marker || '-';
      const task = node.kind === 'task' ? (node.checked ? '[x] ' : '[ ] ') : '';
      lines.push(`${indent}${marker} ${task}${node.text}`);
      const childIndent = `${indent}${' '.repeat(marker.length + 1)}`;
      if (node.note) {
        for (const nl of node.note.split('\n')) lines.push(`${childIndent}${nl}`);
      }
      for (const child of node.children) walk(child, childIndent);
      return;
    }
    if (node.kind === 'raw') {
      lines.push(node.rawMarkdown ?? node.text);
      lines.push('');
    }
  };
  walk(root, '');
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export function exportNodeToOpml(root: OutlineNode, title: string): string {
  const renderOutline = (node: OutlineNode, indent: string): string => {
    const label = node.kind === 'task' ? `${node.checked ? '[x] ' : '[ ] '}${node.text}` : node.text;
    const noteAttr = node.note ? ` _note="${escapeXml(node.note)}"` : '';
    const children = node.children.filter((c) => c.kind !== 'raw' || (c.rawMarkdown ?? '').trim().length > 0);
    if (children.length === 0) {
      return `${indent}<outline text="${escapeXml(label)}"${noteAttr} />`;
    }
    const inner = children.map((c) => renderOutline(c, `${indent}  `)).join('\n');
    return `${indent}<outline text="${escapeXml(label)}"${noteAttr}>\n${inner}\n${indent}</outline>`;
  };

  const body =
    root.kind === 'document'
      ? root.children.map((c) => renderOutline(c, '    ')).join('\n')
      : renderOutline(root, '    ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head>
    <title>${escapeXml(title)}</title>
    <dateCreated>${new Date().toUTCString()}</dateCreated>
  </head>
  <body>
${body}
  </body>
</opml>
`;
}

export function exportNodeToJson(root: OutlineNode, title: string): string {
  const strip = (node: OutlineNode): Record<string, unknown> => {
    const out: Record<string, unknown> = {
      id: node.id,
      kind: node.kind,
      text: node.text,
    };
    if (node.note) out.note = node.note;
    if (node.kind === 'task') out.checked = Boolean(node.checked);
    if (node.kind === 'heading') out.level = node.level;
    if (node.kind === 'raw') out.rawMarkdown = node.rawMarkdown;
    if (node.children.length > 0) out.children = node.children.map(strip);
    return out;
  };
  return JSON.stringify(
    {
      title,
      exportedAt: new Date().toISOString(),
      root: strip(root),
    },
    null,
    2,
  );
}

export function exportNodeToStandaloneHtml(
  root: OutlineNode,
  title: string,
  collapsedIds: Set<string>,
  direction: MindMapDirection,
  showRaw: boolean,
  theme: Theme,
  options?: MindMapLayoutOptions,
): string {
  const { svg } = buildMindMapSvg(root, collapsedIds, direction, showRaw, theme, options);
  const p = getPalette(theme);

  const renderList = (node: OutlineNode): string => {
    const children = node.children.filter((c) => showRaw || c.kind !== 'raw');
    const label =
      node.kind === 'task'
        ? `<span class="chk">${node.checked ? '☑' : '☐'}</span> <span${node.checked ? ' style="text-decoration:line-through;opacity:.65"' : ''}>${escapeXml(node.text)}</span>`
        : node.kind === 'raw'
          ? `<code>${escapeXml(node.rawLabel || '块')}</code> ${escapeXml(node.text)}`
          : escapeXml(node.text);
    const note = node.note ? `<div class="note">${escapeXml(node.note)}</div>` : '';
    if (children.length === 0) {
      return `<li><div class="item">${label}${note}</div></li>`;
    }
    return `<li><details open><summary>${label}${note}</summary><ul>${children.map(renderList).join('')}</ul></details></li>`;
  };

  const outlineHtml =
    root.kind === 'document'
      ? `<ul>${root.children.filter((c) => showRaw || c.kind !== 'raw').map(renderList).join('')}</ul>`
      : `<ul>${renderList(root)}</ul>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeXml(title)} — 思维导图</title>
<style>
  body{margin:0;font-family:"Segoe UI","Microsoft YaHei UI",system-ui,sans-serif;background:${p.bg};color:${p.nodeText};}
  header{padding:16px 24px;border-bottom:1px solid ${p.nodeBorder};display:flex;align-items:center;justify-content:space-between;gap:12px;}
  header h1{margin:0;font-size:18px;}
  .tabs button{border:1px solid ${p.nodeBorder};background:${p.nodeBg};color:${p.nodeText};padding:6px 14px;border-radius:999px;cursor:pointer;}
  .tabs button.active{background:${p.rootBg};color:${p.rootText};border-color:${p.rootBg};}
  main{padding:20px 24px;}
  .map-wrap{overflow:auto;border:1px solid ${p.nodeBorder};border-radius:14px;background:${p.bg};padding:12px;}
  .map-wrap svg{max-width:none;height:auto;display:block;margin:0 auto;}
  .outline ul{list-style:none;padding-left:20px;margin:4px 0;border-left:1px dashed ${p.nodeBorder};}
  .outline>ul{border-left:none;padding-left:0;}
  .outline summary,.outline .item{padding:4px 6px;border-radius:6px;cursor:pointer;line-height:1.5;}
  .note{font-size:12px;color:${p.muted};margin-top:2px;}
  .hidden{display:none;}
</style>
</head>
<body>
  <header>
    <h1>${escapeXml(title)}</h1>
    <div class="tabs">
      <button id="btnMap" class="active" onclick="show('map')">思维导图</button>
      <button id="btnOut" onclick="show('out')">大纲视图</button>
    </div>
  </header>
  <main>
    <section id="viewMap" class="map-wrap">${svg}</section>
    <section id="viewOut" class="outline hidden">${outlineHtml}</section>
  </main>
  <script>
    function show(mode){
      document.getElementById('viewMap').classList.toggle('hidden', mode!=='map');
      document.getElementById('viewOut').classList.toggle('hidden', mode!=='out');
      document.getElementById('btnMap').classList.toggle('active', mode==='map');
      document.getElementById('btnOut').classList.toggle('active', mode==='out');
    }
  </script>
</body>
</html>`;
}
