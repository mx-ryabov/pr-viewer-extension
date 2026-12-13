// Rendered ("rich") Markdown diff.
//
// 1. Split old and new Markdown into top-level blocks with markdown-it (list items become their own blocks).
// 2. Diff the block sequences.
// 3. Render unchanged blocks normally, added blocks green, removed blocks red.
//    A removed block followed by a similar added block of the same kind becomes one "modified"
//    block with word-level <ins>/<del> marks.

import MarkdownItFactory, { type MarkdownIt } from 'markdown-it';
import { diffArrays, diffLines } from 'diff';

export type BlockKind = string;

export interface MdBlock {
  kind: BlockKind;
  /** For list items: "ul" or "ol". */
  list?: 'ul' | 'ol';
  /** Ordered list item number. */
  order?: number;
  src: string;
  /** Fence info string (language). */
  lang?: string;
  /** Fence/code body without the fence lines. */
  code?: string;
  /** 1-based first and last source line (inclusive), used to anchor review comments. */
  start: number;
  end: number;
}

export type DiffEntry =
  | { op: 'equal'; block: MdBlock }
  | { op: 'added'; block: MdBlock }
  | { op: 'removed'; block: MdBlock }
  | { op: 'modified'; oldBlock: MdBlock; block: MdBlock };

export interface MdRenderer {
  md: MarkdownIt;
  highlight?: (code: string, lang: string) => string;
}

export function createMarkdown(highlight?: (code: string, lang: string) => string): MarkdownIt {
  return MarkdownItFactory({
    html: false,
    linkify: true,
    typographer: false,
    highlight: highlight ? (code, lang) => highlight(code, lang) : undefined,
  });
}

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\r?\n?/;

export function splitBlocks(md: MarkdownIt, src: string, env: Record<string, unknown> = {}): MdBlock[] {
  const blocks: MdBlock[] = [];
  let body = src.replace(/\r\n/g, '\n');
  const fm = FRONT_MATTER.exec(body);
  if (fm) {
    const text = fm[0].replace(/\n$/, '');
    const n = text.split('\n').length;
    blocks.push({ kind: 'frontmatter', src: text, code: text.split('\n').slice(1, -1).join('\n'), start: 1, end: n });
    // Blank out the front matter but keep line numbers stable.
    body = '\n'.repeat(text.split('\n').length - 1) + body.slice(text.length);
  }
  const lines = body.split('\n');
  const tokens = md.parse(body, env);
  const slice = (map: [number, number]) => lines.slice(map[0], map[1]).join('\n').replace(/\s+$/, '');
  /** Line range of a token without its trailing blank lines. */
  const range = (map: [number, number], src: string) => ({ start: map[0] + 1, end: map[0] + Math.max(1, src.split('\n').length) });

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.level !== 0 || !t.map || t.nesting === -1) continue;
    if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') {
      const list = t.type === 'bullet_list_open' ? 'ul' : 'ol';
      let start = Number(t.attrGet('start') ?? 1);
      for (let j = i + 1; j < tokens.length; j++) {
        const it = tokens[j];
        if (it.level === 0 && it.nesting === -1) {
          i = j;
          break;
        }
        if (it.type === 'list_item_open' && it.level === 1 && it.map) {
          const info = Number(it.info);
          const order = list === 'ol' ? (Number.isFinite(info) && it.info !== '' ? info : start) : undefined;
          start = (order ?? start) + 1;
          const src = slice(it.map as [number, number]);
          blocks.push({ kind: `li-${list}`, list, order, src, ...range(it.map as [number, number], src) });
        }
      }
      continue;
    }
    let kind: string = t.type.replace(/_open$/, '');
    if (t.type === 'heading_open') kind = t.tag;
    const src = slice(t.map as [number, number]);
    const block: MdBlock = { kind, src, ...range(t.map as [number, number], src) };
    if (t.type === 'fence' || t.type === 'code_block') {
      block.kind = 'code';
      block.lang = t.info.trim().split(/\s+/)[0] ?? '';
      block.code = t.content.replace(/\n$/, '');
    }
    blocks.push(block);
  }
  return blocks;
}

/** Comparison key. Ordered list numbers are ignored, so inserting an item does not mark all following items. */
const blockKey = (b: MdBlock) => `${b.kind}\u0000${b.list === 'ol' ? b.src.replace(/^\d+([.)])/, '#$1') : b.src}`;

export function diffBlocks(oldBlocks: MdBlock[], newBlocks: MdBlock[]): DiffEntry[] {
  const changes = diffArrays(oldBlocks, newBlocks, { comparator: (a, b) => blockKey(a) === blockKey(b) });
  const entries: DiffEntry[] = [];
  for (let c = 0; c < changes.length; c++) {
    const ch = changes[c];
    if (!ch.added && !ch.removed) {
      ch.value.forEach((block) => entries.push({ op: 'equal', block }));
      continue;
    }
    if (ch.removed && changes[c + 1]?.added) {
      const removed = ch.value;
      const added = changes[c + 1].value;
      c++;
      pairBlocks(removed, added, entries);
      continue;
    }
    ch.value.forEach((block) => entries.push({ op: ch.added ? 'added' : 'removed', block }));
  }
  return entries;
}

/** Pair removed/added blocks positionally when they are of the same kind and similar enough. */
function pairBlocks(removed: MdBlock[], added: MdBlock[], out: DiffEntry[]) {
  let r = 0;
  let a = 0;
  while (r < removed.length || a < added.length) {
    const rb = removed[r];
    const ab = added[a];
    if (rb && ab && rb.kind === ab.kind && similarity(rb.src, ab.src) >= 0.4) {
      out.push({ op: 'modified', oldBlock: rb, block: ab });
      r++;
      a++;
      continue;
    }
    // Look ahead: maybe the removed block matches a later added block (an insertion before it).
    if (rb && ab) {
      const laterAdded = added.findIndex((x, k) => k > a && x.kind === rb.kind && similarity(rb.src, x.src) >= 0.4);
      const laterRemoved = removed.findIndex((x, k) => k > r && x.kind === ab.kind && similarity(x.src, ab.src) >= 0.4);
      if (laterAdded !== -1 && (laterRemoved === -1 || laterAdded - a <= laterRemoved - r)) {
        out.push({ op: 'added', block: ab });
        a++;
        continue;
      }
      if (laterRemoved !== -1) {
        out.push({ op: 'removed', block: rb });
        r++;
        continue;
      }
    }
    if (rb) {
      out.push({ op: 'removed', block: rb });
      r++;
    } else {
      out.push({ op: 'added', block: ab });
      a++;
    }
  }
}

const WORD = /&[#\w]+;|\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

function words(s: string): string[] {
  return s.match(WORD) ?? [];
}

export function similarity(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  if (wa.length === 0 && wb.length === 0) return 1;
  let equal = 0;
  for (const ch of diffArrays(wa, wb)) {
    if (!ch.added && !ch.removed) equal += ch.value.join('').length;
  }
  return equal / Math.max(wa.join('').length, wb.join('').length, 1);
}

/** Split HTML into tag tokens and word tokens. */
export function tokenizeHtml(html: string): string[] {
  const tokens: string[] = [];
  for (const part of html.split(/(<[^>]+>)/)) {
    if (!part) continue;
    if (part.startsWith('<')) tokens.push(part);
    else tokens.push(...words(part));
  }
  return tokens;
}

const isTag = (t: string) => t.startsWith('<');

/**
 * Word-level diff of two HTML fragments. The output keeps every tag of the new HTML, so it stays
 * well formed. Deleted text appears inside <del>, inserted text inside <ins>. Deleted tags are dropped.
 */
export function htmlWordDiff(oldHtml: string, newHtml: string): string {
  const changes = diffArrays(tokenizeHtml(oldHtml), tokenizeHtml(newHtml));
  let out = '';
  for (const ch of changes) {
    if (!ch.added && !ch.removed) {
      out += ch.value.join('');
      continue;
    }
    const wrap = ch.added ? 'ins' : 'del';
    let run = '';
    const flush = () => {
      if (run) {
        out += run.trim() ? `<${wrap}>${run}</${wrap}>` : run;
        run = '';
      }
    };
    for (const tok of ch.value) {
      if (isTag(tok)) {
        flush();
        if (ch.added) out += tok;
      } else {
        run += tok;
      }
    }
    flush();
  }
  return out;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export class MdDiffRenderer {
  constructor(
    private readonly md: MarkdownIt,
    private readonly highlight?: (code: string, lang: string) => string,
  ) {}

  /** Render one block to HTML. List items render to a bare <li>. */
  renderBlock(block: MdBlock, env: Record<string, unknown>): string {
    if (block.kind === 'frontmatter') {
      return `<pre class="md-frontmatter"><code>${escapeHtml(block.code ?? '')}</code></pre>`;
    }
    const html = this.md.render(block.src, env);
    if (block.list) {
      const m = /^\s*<(ul|ol)[^>]*>\s*([\s\S]*?)\s*<\/\1>\s*$/.exec(html);
      let li = m ? m[2] : html;
      if (block.order !== undefined) li = li.replace(/^<li/, `<li value="${block.order}"`);
      return li;
    }
    return html;
  }

  private renderCodeDiff(oldBlock: MdBlock, block: MdBlock): string {
    const rows = diffLines((oldBlock.code ?? '') + '\n', (block.code ?? '') + '\n');
    let body = '';
    for (const ch of rows) {
      const cls = ch.added ? 'code-ins' : ch.removed ? 'code-del' : '';
      const lines = ch.value.replace(/\n$/, '').split('\n');
      for (const line of lines) {
        const sign = ch.added ? '+' : ch.removed ? '-' : ' ';
        body += `<span class="code-line ${cls}"><span class="code-sign">${sign}</span>${escapeHtml(line) || ' '}</span>`;
      }
    }
    const lang = block.lang ? ` data-lang="${escapeHtml(block.lang)}"` : '';
    return `<pre class="md-code-diff"${lang}><code>${body}</code></pre>`;
  }

  /** Render a full rich diff. Returns HTML plus counts of changed blocks. */
  render(oldSrc: string, newSrc: string): { html: string; changes: number } {
    const oldEnv: Record<string, unknown> = {};
    const newEnv: Record<string, unknown> = {};
    const oldBlocks = splitBlocks(this.md, oldSrc, oldEnv);
    const newBlocks = splitBlocks(this.md, newSrc, newEnv);
    const entries = diffBlocks(oldBlocks, newBlocks);

    let html = '';
    let changes = 0;
    let openList: 'ul' | 'ol' | undefined;
    const closeList = () => {
      if (openList) html += `</${openList}>`;
      openList = undefined;
    };

    for (const e of entries) {
      const block = e.block;
      const isOld = e.op === 'removed';
      const env = isOld ? oldEnv : newEnv;
      let inner: string;
      if (e.op === 'modified') {
        inner =
          block.kind === 'code'
            ? this.renderCodeDiff(e.oldBlock, block)
            : htmlWordDiff(this.renderBlock(e.oldBlock, oldEnv), this.renderBlock(block, newEnv));
      } else {
        inner = this.renderBlock(block, env);
      }
      if (e.op !== 'equal') changes++;
      // Every block carries its source line range, so review comments can anchor to it.
      const attrs = ` data-md-side="${isOld ? 'old' : 'new'}" data-md-start="${block.start}" data-md-end="${block.end}"`;
      const cls = `md-block${e.op === 'equal' ? '' : ` md-change md-${e.op}`}`;

      if (block.list) {
        if (openList !== block.list) {
          closeList();
          html += `<${block.list} class="md-list">`;
          openList = block.list;
        }
        html += inner.replace(/^<li/, `<li class="${cls}"${attrs}`);
        continue;
      }
      closeList();
      html += `<div class="${cls}"${attrs}>${inner}</div>`;
    }
    closeList();
    return { html, changes };
  }
}
