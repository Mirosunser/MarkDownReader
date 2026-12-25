export type OutlineNodeKind = 'document' | 'heading' | 'list' | 'task' | 'raw';

export type MindMapSubLayout = 'dual' | 'outline' | 'map';
export type MindMapDirection = 'right' | 'balanced';

export interface OutlineNode {
  id: string;
  kind: OutlineNodeKind;
  text: string;
  note?: string;
  /** For heading: 1..6. For list/task: 0..N relative depth (recomputed on serialize). For document: 0. */
  level: number;
  /** Original bullet/ordered marker such as '-', '*', '+', '1.'. */
  marker?: string;
  /** Task checkbox state when kind === 'task'. */
  checked?: boolean;
  /** Raw markdown content preserved verbatim for kind === 'raw'. */
  rawMarkdown?: string;
  /** Optional raw block label (e.g. '代码块', '表格', '公式', 'Mermaid', '引用', '段落'). */
  rawLabel?: string;
  /** Absolute content-column indent of the list parent when this raw block was
   * parsed. Serializer shifts raw lines by (current contentIndent - this) so
   * code/quotes/tables stay attached when a list item is indented/outdented. */
  rawBaseIndent?: number;
  /** Optional blank lines before this node (helps preserve spacing on round-trip). */
  blankBefore?: number;
  /** 0-based LF line range from last parse (for targeted single-line edits). */
  srcStart?: number;
  srcEnd?: number;
  children: OutlineNode[];
}

export interface OutlineDoc {
  frontmatter: string;
  hadTrailingNewline: boolean;
  root: OutlineNode;
}

export interface MindMapTemplate {
  id: string;
  name: string;
  description: string;
  buildMarkdown: (title: string) => string;
}

export type MindMapExportFormat = 'png' | 'svg' | 'pdf' | 'md' | 'opml' | 'json' | 'html';
