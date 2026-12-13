// Personal review comments: the popup editor, inline display and the hover "+" button.
// Two kinds of anchors: diff2html code rows and rendered Markdown blocks. A comment covers one line
// or a line range (several selected rows, or a Markdown block / several selected blocks).
import type { ReviewComment, WebviewMessage } from '../shared/protocol';
import { anchorFromRow, findRow, pairedRow, rowSideLine, type Side } from './codeNav';
import { h } from './dom';

/** What the comments UI needs to know about one file section. */
export interface CommentTarget {
  filePath: string;
  oldPath?: string;
  fromRev: string;
  toRev: string;
  /** The rendered diff2html container, or null when the section shows no line diff (not rendered yet, Markdown, binary). */
  diffRoot(): HTMLElement | null;
  /** The rendered Markdown article, or null when the section does not show the rendered Markdown view. */
  mdRoot(): HTMLElement | null;
  /** Full source text of one side, when loaded (rendered Markdown view only). */
  sourceText(side: Side): string | undefined;
}

/** Lines a new comment covers. */
export interface LineRange {
  side: Side;
  line: number;
  /** Last line, only when the range spans more than one line. */
  endLine?: number;
}

// ------------------------------------------------------------ Markdown blocks

/** A rendered Markdown block: side and 1-based source line range, from the data-md-* attributes. */
function blockInfo(el: HTMLElement): { side: Side; start: number; end: number } {
  return { side: el.dataset.mdSide === 'old' ? 'old' : 'new', start: Number(el.dataset.mdStart), end: Number(el.dataset.mdEnd) };
}

const mdBlocks = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-md-start]')];

/** The Markdown block on that side whose line range contains the line. */
export function findMdBlock(root: HTMLElement, side: Side, line: number): HTMLElement | undefined {
  return mdBlocks(root).find((el) => {
    const b = blockInfo(el);
    return b.side === side && line >= b.start && line <= b.end;
  });
}

/** Range of a group of blocks: the new side if any block is on it, from the first start to the last end. */
function rangeFromBlocks(blocks: HTMLElement[]): LineRange | undefined {
  const infos = blocks.map(blockInfo);
  if (!infos.length) return undefined;
  const side: Side = infos.some((b) => b.side === 'new') ? 'new' : 'old';
  const own = infos.filter((b) => b.side === side);
  const line = Math.min(...own.map((b) => b.start));
  const end = Math.max(...own.map((b) => b.end));
  return { side, line, endLine: end > line ? end : undefined };
}

// ------------------------------------------------------------ code rows

/**
 * Code rows of a line range in display order. On the new side of a unified diff, removed rows
 * between the first and last matching row are included too, because they sit inside the range.
 */
function rowsInRange(root: HTMLElement, side: Side, line: number, endLine: number): HTMLTableRowElement[] {
  const sides = root.querySelectorAll<HTMLElement>('.d2h-file-side-diff');
  const scope = sides.length === 2 ? sides[side === 'old' ? 0 : 1] : root;
  const rows = [...scope.querySelectorAll<HTMLTableRowElement>('tbody tr')];
  const inRange = (tr: HTMLTableRowElement) => {
    const info = rowSideLine(tr);
    return !!info && info.side === side && info.line >= line && info.line <= endLine && (side === 'new' || info.kind === 'del');
  };
  const first = rows.findIndex(inRange);
  if (first === -1) return [];
  let last = first;
  rows.forEach((tr, i) => {
    if (inRange(tr)) last = i;
  });
  return rows.slice(first, last + 1).filter((tr) => {
    const info = rowSideLine(tr);
    return info && (inRange(tr) || (side === 'new' && info.kind === 'del'));
  });
}

/** Range and quoted code of a group of rows. Mixed removed/other rows get -, + and space markers. */
function rangeFromRows(rows: HTMLTableRowElement[]): (LineRange & { quote: string }) | undefined {
  const seen = new Set<HTMLTableRowElement>();
  const items: { side: Side; line: number; kind: string; text: string }[] = [];
  for (const tr of rows) {
    const a = anchorFromRow(tr);
    if (!a || seen.has(a.row)) continue;
    seen.add(a.row);
    items.push({ side: a.side, line: a.line, kind: a.kind, text: a.row.querySelector('.d2h-code-line-ctn')?.textContent ?? '' });
  }
  if (!items.length) return undefined;
  const side: Side = items.some((i) => i.side === 'new') ? 'new' : 'old';
  const lines = items.filter((i) => i.side === side).map((i) => i.line);
  const line = Math.min(...lines);
  const end = Math.max(...lines);
  const mixed = items.some((i) => i.kind === 'del') && items.some((i) => i.kind !== 'del');
  const mark = (k: string) => (k === 'del' ? '- ' : k === 'ins' ? '+ ' : '  ');
  const quote = items.map((i) => (mixed ? mark(i.kind) : '') + i.text).join('\n');
  return { side, line, endLine: end > line ? end : undefined, quote };
}

// ------------------------------------------------------------ text selection

/** True when the selection covers some text of the element (or all of an empty element). */
function selectionCovers(range: Range, el: Element): boolean {
  const r = document.createRange();
  r.selectNodeContents(el);
  const s = range.comparePoint(r.startContainer, r.startOffset);
  const e = range.comparePoint(r.endContainer, r.endOffset);
  if (s > 0 || e < 0) return false;
  const i = document.createRange();
  if (s < 0) i.setStart(range.startContainer, range.startOffset);
  else i.setStart(r.startContainer, r.startOffset);
  if (e > 0) i.setEnd(range.endContainer, range.endOffset);
  else i.setEnd(r.endContainer, r.endOffset);
  if (i.toString().length > 0) return true;
  return !el.textContent && s === 0 && e === 0 && !(r.startContainer === range.endContainer && r.startOffset === range.endOffset);
}

function currentSelection(): Range | undefined {
  const sel = window.getSelection();
  return sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : undefined;
}

// ------------------------------------------------------------ controller

interface EditorState {
  filePath: string;
  side: Side;
  line: number;
  endLine?: number;
  /** Code or Markdown source quoted in the copied text. */
  quote: string;
  /** The comment covers rendered Markdown blocks. */
  block: boolean;
  /** Comment being edited, or undefined for a new one. */
  editingId?: string;
  card: HTMLElement;
  textarea: HTMLTextAreaElement;
}

/** The line a thread is drawn under: the last line of the range. */
const displayLine = (c: { line: number; endLine?: number }) => c.endLine ?? c.line;

export class CommentsController {
  private comments: ReviewComment[] = [];
  private editor?: EditorState;
  private readonly addBtn: HTMLButtonElement;
  private hover?: { target: CommentTarget; side: Side; line: number; el: HTMLElement };
  /** Split view: observers that keep spacer rows as tall as their comment rows. */
  private readonly observers = new WeakMap<HTMLElement, ResizeObserver[]>();
  /** Quote of the last selected code range, used when the editor opens for that same range. */
  private selectionQuote?: { key: string; quote: string };

  constructor(
    private readonly content: HTMLElement,
    private readonly post: (m: WebviewMessage) => void,
    private readonly targetFor: (filePath: string) => CommentTarget | undefined,
    private readonly targetAt: (el: Element) => CommentTarget | undefined,
    private readonly onChange: () => void,
  ) {
    this.addBtn = h('button', { class: 'cr-add-btn', title: 'Add a comment (select several lines first to comment on all of them)', hidden: true }, '+');
    // Keep the text selection: it decides whether the comment covers several lines.
    this.addBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const hv = this.hover;
      if (!hv) return;
      const r = this.selectionRangeFor(hv.el) ?? { side: hv.side, line: hv.line };
      this.open(hv.target, r);
    });
    this.installHover();
  }

  // ------------------------------------------------------------ data

  setAll(list: ReviewComment[]) {
    this.comments = [...list];
    this.onChange();
  }

  /** A new comparison was loaded: an open editor belongs to the old one, so drop it. */
  reset(list: ReviewComment[]) {
    this.editor = undefined;
    this.hideAdd();
    this.setAll(list);
  }

  all(): readonly ReviewComment[] {
    return this.comments;
  }

  countFor(filePath: string) {
    return this.comments.filter((c) => c.filePath === filePath).length;
  }

  /** Comments written against exactly the revisions shown now. */
  private visible(t: CommentTarget) {
    return this.comments.filter(
      (c) => c.filePath === t.filePath && ((c.side === 'new' && c.rev === t.toRev) || (c.side === 'old' && c.rev === t.fromRev)),
    );
  }

  /**
   * The line range of the current text selection, when it covers the clicked row or block and spans
   * more than one row/block of the same file. Otherwise undefined (a normal one-line comment).
   */
  selectionRangeFor(el: Element): LineRange | undefined {
    const range = currentSelection();
    const target = range && this.targetAt(el);
    if (!range || !target) return undefined;
    const diff = target.diffRoot();
    if (diff) {
      const clicked = el.closest('tr');
      if (!clicked) return undefined;
      const rows = [...diff.querySelectorAll<HTMLTableRowElement>('tbody tr')].filter((tr) => {
        const ctn = tr.querySelector('.d2h-code-line-ctn');
        return rowSideLine(tr) && ctn && selectionCovers(range, ctn);
      });
      const clickedAnchor = anchorFromRow(clicked)?.row;
      if (rows.length < 2 || !rows.some((tr) => tr === clicked || anchorFromRow(tr)?.row === clickedAnchor)) return undefined;
      const r = rangeFromRows(rows);
      if (!r) return undefined;
      // Keep the quote of exactly the selected rows. open() only gets line numbers back
      // (through the host for the context menu), and those cannot tell which removed rows were selected.
      this.selectionQuote = { key: rangeKey(target.filePath, r), quote: r.quote };
      return { side: r.side, line: r.line, endLine: r.endLine };
    }
    const md = target.mdRoot();
    const block = el.closest<HTMLElement>('[data-md-start]');
    if (!md || !block) return undefined;
    const blocks = mdBlocks(md).filter((b) => selectionCovers(range, b));
    if (blocks.length < 2 || !blocks.includes(block)) return undefined;
    return rangeFromBlocks(blocks);
  }

  // ------------------------------------------------------------ editor

  /** Open the popup editor for a line or range (context menu, "+" button), or for an existing comment (Edit). */
  open(target: CommentTarget, range: LineRange, editingId?: string) {
    const existing = editingId ? this.comments.find((c) => c.id === editingId) : undefined;
    let { side, line, endLine } = existing ?? range;
    let quote = existing?.lineText ?? '';
    let block = existing?.block ?? false;
    if (!existing) {
      const diff = target.diffRoot();
      const md = !diff ? target.mdRoot() : null;
      if (diff) {
        const r = rangeFromRows(rowsInRange(diff, side, line, endLine ?? line));
        if (!r) return false;
        ({ side, line, endLine, quote } = r);
        const sel = this.selectionQuote;
        if (sel && sel.key === rangeKey(target.filePath, range)) quote = sel.quote;
        this.selectionQuote = undefined;
      } else if (md) {
        // Widen to whole blocks.
        const blocks = mdBlocks(md).filter((el) => {
          const b = blockInfo(el);
          return b.side === side && b.end >= line && b.start <= (endLine ?? line);
        });
        const r = rangeFromBlocks(blocks);
        if (!r) return false;
        ({ side, line, endLine } = r);
        const src = (target.sourceText(side) ?? '').replace(/\r\n/g, '\n').split('\n');
        quote = src.slice(line - 1, endLine ?? line).join('\n');
        block = true;
      } else {
        return false;
      }
    }

    const textarea = h('textarea', { class: 'cr-input', rows: 4, placeholder: 'Your review comment… (Ctrl+Enter to save, Esc to cancel)' });
    textarea.value = existing?.text ?? '';
    const save = h('button', { class: 'btn primary small' }, existing ? 'Update' : 'Save');
    const cancel = h('button', { class: 'btn small' }, 'Cancel');
    const where = describe(side === 'old' ? (target.oldPath ?? target.filePath) : target.filePath, side, line, endLine);
    const card = h(
      'div',
      { class: 'cr-card cr-editor' },
      h('div', { class: 'cr-card-head' }, h('span', { class: 'cr-where' }, existing ? `Edit comment on ${where}` : `Comment on ${where}`)),
      textarea,
      h('div', { class: 'cr-actions' }, cancel, save),
    );
    const editor: EditorState = { filePath: target.filePath, side, line, endLine, quote, block, editingId, card, textarea };
    save.addEventListener('click', () => this.saveEditor(target));
    cancel.addEventListener('click', () => this.closeEditor());
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.saveEditor(target);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeEditor();
      }
    });
    const previous = this.editor;
    this.editor = editor;
    if (previous && previous.filePath !== target.filePath) {
      const prevTarget = this.targetFor(previous.filePath);
      if (prevTarget) this.decorate(prevTarget);
    }
    this.decorate(target);
    if (!card.isConnected) return false;
    textarea.focus();
    card.scrollIntoView({ block: 'nearest' });
    return true;
  }

  /** Open the editor for a line or range the host names (context-menu command). */
  openFromHost(filePath: string, range: LineRange) {
    const t = this.targetFor(filePath);
    if (t) this.open(t, range);
  }

  private closeEditor() {
    const ed = this.editor;
    this.editor = undefined;
    const t = ed && this.targetFor(ed.filePath);
    if (t) this.decorate(t);
  }

  private saveEditor(target: CommentTarget) {
    const ed = this.editor;
    if (!ed) return;
    const text = ed.textarea.value.trim();
    if (!text) {
      ed.textarea.focus();
      return;
    }
    const existing = ed.editingId ? this.comments.find((c) => c.id === ed.editingId) : undefined;
    const comment: ReviewComment = existing
      ? { ...existing, text }
      : {
          id: makeId(),
          filePath: target.filePath,
          path: ed.side === 'old' ? (target.oldPath ?? target.filePath) : target.filePath,
          side: ed.side,
          line: ed.line,
          ...(ed.endLine ? { endLine: ed.endLine } : {}),
          ...(ed.block ? { block: true } : {}),
          rev: ed.side === 'old' ? target.fromRev : target.toRev,
          lineText: ed.quote,
          text,
          created: new Date().toISOString(),
        };
    this.comments = [...this.comments.filter((c) => c.id !== comment.id), comment];
    this.post({ type: 'saveComment', comment });
    this.editor = undefined;
    this.decorate(target);
    this.onChange();
  }

  private remove(target: CommentTarget, id: string) {
    this.comments = this.comments.filter((c) => c.id !== id);
    this.post({ type: 'deleteComment', id });
    this.decorate(target);
    this.onChange();
  }

  // ------------------------------------------------------------ inline display

  /** Draw comment threads (and the open editor) into a rendered section. Call after every render. */
  decorate(target: CommentTarget) {
    const ed = this.editor?.filePath === target.filePath ? this.editor : undefined;
    const root = target.diffRoot();
    if (root) this.decorateCode(target, root, ed);
    const md = !root ? target.mdRoot() : null;
    if (md) this.decorateMarkdown(target, md, ed);
    if (ed && ed.card.isConnected) ed.textarea.focus({ preventScroll: true });
    else if (ed && (root || md)) this.editor = undefined; // its line is not shown any more
  }

  private thread(target: CommentTarget, items: ReviewComment[], ed: EditorState | undefined, editorHere: boolean): HTMLElement {
    const thread = h('div', { class: 'cr-thread' });
    for (const c of items.sort((a, b) => a.created.localeCompare(b.created))) {
      if (ed?.editingId === c.id) thread.append(ed.card);
      else thread.append(this.commentCard(target, c));
    }
    if (ed && !ed.editingId && editorHere) thread.append(ed.card);
    return thread;
  }

  /** Markdown view: one thread after each commented block (inside the list for list items). */
  private decorateMarkdown(target: CommentTarget, root: HTMLElement, ed: EditorState | undefined) {
    root.querySelectorAll('.cr-md-thread, .cr-md-li').forEach((el) => el.remove());
    root.querySelectorAll('.cr-range').forEach((el) => el.classList.remove('cr-range'));
    const blockFor = (c: { side: Side; line: number; endLine?: number }) =>
      findMdBlock(root, c.side, displayLine(c)) ?? findMdBlock(root, c.side, c.line);
    const groups = new Map<HTMLElement, ReviewComment[]>();
    for (const c of this.visible(target)) {
      const block = blockFor(c);
      if (!block) continue;
      if (!groups.has(block)) groups.set(block, []);
      groups.get(block)!.push(c);
    }
    const edBlock = ed && !ed.editingId ? blockFor(ed) : undefined;
    if (edBlock && !groups.has(edBlock)) groups.set(edBlock, []);
    if (ed?.endLine) {
      for (const el of mdBlocks(root)) {
        const b = blockInfo(el);
        if (b.side === ed.side && b.end >= ed.line && b.start <= ed.endLine) el.classList.add('cr-range');
      }
    }
    for (const [block, items] of groups) {
      const thread = this.thread(target, items, ed, block === edBlock);
      thread.classList.add('cr-md-thread');
      if (block.tagName === 'LI') block.after(h('li', { class: 'cr-md-li' }, thread));
      else block.after(thread);
    }
  }

  private decorateCode(target: CommentTarget, root: HTMLElement, ed: EditorState | undefined) {
    root.querySelectorAll('tr.cr-row, tr.cr-spacer').forEach((r) => r.remove());
    root.querySelectorAll('.cr-range').forEach((el) => el.classList.remove('cr-range'));
    this.observers.get(root)?.forEach((o) => o.disconnect());
    const observers: ResizeObserver[] = [];
    this.observers.set(root, observers);

    const rowFor = (c: { side: Side; line: number; endLine?: number }) =>
      findRow(root, c.side, displayLine(c)) ?? findRow(root, c.side, c.line);
    const groups = new Map<HTMLTableRowElement, ReviewComment[]>();
    for (const c of this.visible(target)) {
      const row = rowFor(c);
      if (!row) continue;
      if (!groups.has(row)) groups.set(row, []);
      groups.get(row)!.push(c);
    }
    const edRow = ed && !ed.editingId ? rowFor(ed) : undefined;
    if (edRow && !groups.has(edRow)) groups.set(edRow, []);
    if (ed?.endLine) rowsInRange(root, ed.side, ed.line, ed.endLine).forEach((tr) => tr.classList.add('cr-range'));

    for (const [row, items] of groups) {
      const thread = this.thread(target, items, ed, row === edRow);
      const commentRow = h('tr', { class: 'cr-row' }, h('td', { colspan: 2 }, thread));
      row.after(commentRow);
      const other = pairedRow(row);
      if (other) {
        const spacerCell = h('td', { colspan: 2 });
        other.after(h('tr', { class: 'cr-spacer' }, spacerCell));
        const sync = () => (spacerCell.style.height = `${commentRow.getBoundingClientRect().height}px`);
        const ro = new ResizeObserver(sync);
        ro.observe(commentRow);
        observers.push(ro);
        sync();
      }
    }
  }

  private commentCard(target: CommentTarget, c: ReviewComment): HTMLElement {
    const del = h('button', { class: 'btn small', title: 'Delete this comment' }, 'Delete');
    let armed: ReturnType<typeof setTimeout> | undefined;
    del.addEventListener('click', () => {
      if (armed) {
        clearTimeout(armed);
        this.remove(target, c.id);
        return;
      }
      del.textContent = 'Click again to delete';
      del.classList.add('danger');
      armed = setTimeout(() => {
        armed = undefined;
        del.textContent = 'Delete';
        del.classList.remove('danger');
      }, 3000);
    });
    const edit = h('button', { class: 'btn small' }, 'Edit');
    edit.addEventListener('click', () => this.open(target, c, c.id));
    const date = new Date(c.created).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const lines = c.endLine ? h('span', { class: 'muted' }, ` · lines ${c.line}–${c.endLine}`) : null;
    return h(
      'div',
      { class: 'cr-card', 'data-comment-id': c.id },
      h('div', { class: 'cr-card-head' }, h('span', { class: 'cr-who' }, 'My comment'), lines, h('span', { class: 'muted' }, ` · ${date}`), h('span', { class: 'spacer' }), edit, del),
      h('div', { class: 'cr-text' }, c.text),
    );
  }

  // ------------------------------------------------------------ hover "+" button

  private installHover() {
    let queued: MouseEvent | undefined;
    this.content.addEventListener('mousemove', (e) => {
      if (!queued) {
        requestAnimationFrame(() => {
          const ev = queued;
          queued = undefined;
          if (ev) this.updateHover(ev);
        });
      }
      queued = e;
    });
    this.content.addEventListener('mouseleave', () => this.hideAdd());
    this.content.addEventListener('scroll', () => this.hideAdd(), { passive: true });
  }

  private hideAdd() {
    this.addBtn.hidden = true;
    this.hover = undefined;
  }

  private showAdd(top: number, left: number) {
    if (!this.addBtn.isConnected) this.content.append(this.addBtn); // a new comparison clears the content
    const c = this.content.getBoundingClientRect();
    this.addBtn.style.top = `${top - c.top + this.content.scrollTop}px`;
    this.addBtn.style.left = `${left - c.left}px`;
    this.addBtn.hidden = false;
  }

  private updateHover(e: MouseEvent) {
    const el = e.target as Element | null;
    if (!el || el === this.addBtn) return;
    const article = el.closest<HTMLElement>('.markdown-body');
    if (article) return this.updateMarkdownHover(article, el, e.clientY);
    const tr = el.closest('tr');
    const anchor = tr && !tr.closest('.cr-row') ? anchorFromRow(tr) : undefined;
    const target = anchor && this.targetAt(tr!);
    if (!anchor || !target) return this.hideAdd();
    // On the gutter of the hovered row (its own side in split view).
    const g = tr!.cells[0].getBoundingClientRect();
    const r = tr!.getBoundingClientRect();
    this.showAdd(r.top + (r.height - 16) / 2, g.left + 2);
    this.hover = { target, side: anchor.side, line: anchor.line, el: tr! };
  }

  /**
   * The "+" sits in the article's left padding, which belongs to no block. So the block is found by
   * the mouse's vertical position, not by the element under it: moving left to the "+" keeps it.
   */
  private updateMarkdownHover(article: HTMLElement, el: Element, y: number) {
    if (el.closest('.cr-md-thread, .cr-md-li')) return this.hideAdd();
    const block = mdBlocks(article).find((b) => {
      const r = b.getBoundingClientRect();
      return y >= r.top && y < r.bottom;
    });
    if (!block) {
      // In the gap between two blocks: keep the current block.
      if (this.hover && article.contains(this.hover.el)) return;
      return this.hideAdd();
    }
    const target = this.targetAt(block);
    if (!target) return this.hideAdd();
    const b = block.getBoundingClientRect();
    const a = article.getBoundingClientRect();
    this.showAdd(b.top + 3, a.left + 6);
    const info = blockInfo(block);
    this.hover = { target, side: info.side, line: info.start, el: block };
  }
}

const rangeKey = (filePath: string, r: LineRange) => `${filePath}|${r.side}|${r.line}|${r.endLine ?? ''}`;

function describe(path: string, side: Side, line: number, endLine?: number) {
  const lines = endLine ? `${line}-${endLine}` : `${line}`;
  return `${path}:${lines}${side === 'old' ? (endLine ? ' (removed)' : ' (removed line)') : ''}`;
}

function makeId() {
  const c = globalThis.crypto as Crypto | undefined;
  return c?.randomUUID ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
