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

/** Lines shown by one click on a "5 more lines" button. */
export const EXPAND_STEP = 5;

/** Extra unchanged lines shown in one gap: below the change above it, and above the change below it. */
export interface GapExpansion {
  down: number;
  up: number;
}

export interface MdContext {
  /** Unchanged source lines to show around each change. */
  lines: number;
  /** Expansions by gap key (see MdGap.key). */
  expand: ReadonlyMap<string, GapExpansion>;
  /** New-side line ranges that must stay visible, for example lines with review comments. */
  pinned?: readonly (readonly [number, number])[];
}

/** A run of hidden unchanged blocks. */
export interface MdGap {
  /** "top" for the gap before the first change, otherwise the entry index of the change above it. */
  key: string;
  first: number;
  last: number;
  /** Source lines the hidden blocks span. */
  lines: number;
  canDown: boolean;
  canUp: boolean;
}

export interface PreparedDiff {
  entries: DiffEntry[];
  oldEnv: Record<string, unknown>;
  newEnv: Record<string, unknown>;
}

const isChange = (e: DiffEntry) => e.op !== 'equal';

/**
 * Which entries to show. Changed blocks always show. An unchanged block shows when one of its
 * source lines is within `ctx.lines` (plus the gap's expansion) of a change, like the context
 * lines of a code diff. Distances use new-file line numbers; a removed block sits right after
 * the new-side block before it. Without any change everything shows.
 */
export function mdVisibility(entries: readonly DiffEntry[], ctx: MdContext): { visible: boolean[]; gaps: MdGap[] } {
  const visible = entries.map(isChange);
  if (!visible.some(Boolean)) return { visible: entries.map(() => true), gaps: [] };
  // New-side line range of each entry, as change boundaries.
  const startOf: number[] = [];
  const endOf: number[] = [];
  let prevNewEnd = 0;
  entries.forEach((e, i) => {
    if (e.op === 'removed') {
      startOf[i] = prevNewEnd + 1;
      endOf[i] = prevNewEnd;
    } else {
      startOf[i] = e.block.start;
      endOf[i] = e.block.end;
      prevNewEnd = e.block.end;
    }
  });
  const keyOf: string[] = [];
  let prevChange: number | undefined;
  entries.forEach((e, i) => {
    if (isChange(e)) {
      prevChange = i;
      return;
    }
    let next = i + 1;
    while (next < entries.length && !isChange(entries[next])) next++;
    const key = prevChange === undefined ? 'top' : String(prevChange);
    keyOf[i] = key;
    const x = ctx.expand.get(key) ?? { down: 0, up: 0 };
    const down = prevChange === undefined ? Infinity : startOf[i] - endOf[prevChange];
    const up = next < entries.length ? startOf[next] - endOf[i] : Infinity;
    const pinned = ctx.pinned?.some(([a, b]) => a <= endOf[i] && b >= startOf[i]) ?? false;
    visible[i] = pinned || down <= ctx.lines + x.down || up <= ctx.lines + x.up;
  });
  const gaps: MdGap[] = [];
  for (let i = 0; i < entries.length; i++) {
    if (visible[i]) continue;
    let last = i;
    while (last + 1 < entries.length && !visible[last + 1]) last++;
    gaps.push({
      key: keyOf[i],
      first: i,
      last,
      lines: endOf[last] - startOf[i] + 1,
      canDown: keyOf[i] !== 'top',
      canUp: last + 1 < entries.length,
    });
    i = last;
  }
  return { visible, gaps };
}

/**
 * New expansion for one gap after a click. "down"/"up" add EXPAND_STEP lines, more if needed so
 * at least one hidden block appears; "all" shows the whole gap.
 */
export function expandGap(entries: readonly DiffEntry[], ctx: MdContext, key: string, dir: 'down' | 'up' | 'all'): GapExpansion {
  const cur = ctx.expand.get(key) ?? { down: 0, up: 0 };
  if (dir === 'all') return { down: Infinity, up: cur.up };
  const hiddenBefore = mdVisibility(entries, ctx).visible.filter((v) => !v).length;
  let next = cur;
  for (let step = EXPAND_STEP; step < 100000; step += EXPAND_STEP) {
    next = dir === 'down' ? { ...cur, down: cur.down + step } : { ...cur, up: cur.up + step };
    const expand = new Map(ctx.expand).set(key, next);
    if (mdVisibility(entries, { ...ctx, expand }).visible.filter((v) => !v).length < hiddenBefore) break;
  }
  return next;
}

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

export function gapHtml(g: MdGap): string {
  const btn = (dir: string, label: string, title: string) => `<button class="btn small md-expand" data-expand="${dir}" title="${title}">${label}</button>`;
  const n = g.lines === 1 ? '1 unchanged line' : `${g.lines} unchanged lines`;
  return (
    `<div class="md-gap" data-gap="${g.key}">` +
    (g.canDown ? btn('down', `↓ ${EXPAND_STEP} lines`, `Show ${EXPAND_STEP} more lines below the change above`) : '') +
    btn('all', `Show all`, `Show all ${n}`) +
    (g.canUp ? btn('up', `↑ ${EXPAND_STEP} lines`, `Show ${EXPAND_STEP} more lines above the change below`) : '') +
    `<span class="md-gap-label">${n} hidden</span></div>`
  );
}

function similarity(a: string, b: string): number {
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

  /** Split both sides into blocks and diff them. Cache the result to re-render with other context. */
  prepare(oldSrc: string, newSrc: string): PreparedDiff {
    const oldEnv: Record<string, unknown> = {};
    const newEnv: Record<string, unknown> = {};
    const oldBlocks = splitBlocks(this.md, oldSrc, oldEnv);
    const newBlocks = splitBlocks(this.md, newSrc, newEnv);
    return { entries: diffBlocks(oldBlocks, newBlocks), oldEnv, newEnv };
  }

  /**
   * Render a rich diff. Returns HTML plus the count of changed blocks. With `ctx`, unchanged blocks
   * far from a change are replaced by a gap bar with expand buttons (data-gap / data-expand).
   */
  render(oldSrc: string, newSrc: string, ctx?: MdContext): { html: string; changes: number } {
    return this.renderPrepared(this.prepare(oldSrc, newSrc), ctx);
  }

  renderPrepared(prepared: PreparedDiff, ctx?: MdContext): { html: string; changes: number } {
    const { entries, oldEnv, newEnv } = prepared;
    const vis = ctx ? mdVisibility(entries, ctx) : undefined;
    const gapAt = new Map(vis?.gaps.map((g) => [g.first, g]));

    let html = '';
    let changes = 0;
    let openList: 'ul' | 'ol' | undefined;
    const closeList = () => {
      if (openList) html += `</${openList}>`;
      openList = undefined;
    };

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const block = e.block;
      if (vis && !vis.visible[i]) {
        const g = gapAt.get(i);
        if (g) {
          closeList();
          html += gapHtml(g);
        }
        continue;
      }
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
      // A modified block also keeps the range of the old block it replaces (search maps removed lines to it).
      const oldAttrs = e.op === 'modified' ? ` data-md-old-start="${e.oldBlock.start}" data-md-old-end="${e.oldBlock.end}"` : '';
      const attrs = ` data-md-side="${isOld ? 'old' : 'new'}" data-md-start="${block.start}" data-md-end="${block.end}"${oldAttrs}`;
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
