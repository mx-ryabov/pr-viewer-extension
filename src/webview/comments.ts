// Personal review comments: the popup editor, inline display and the hover "+" button.
// Two kinds of anchors: diff2html code rows (one line) and rendered Markdown blocks (a line range).
import type { ReviewComment, WebviewMessage } from '../shared/protocol';
import { anchorFromRow, findRow, pairedRow, type Side } from './codeNav';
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

/** A rendered Markdown block: side and 1-based source line range, from the data-md-* attributes. */
function blockInfo(el: HTMLElement): { side: Side; start: number; end: number } {
  return { side: el.dataset.mdSide === 'old' ? 'old' : 'new', start: Number(el.dataset.mdStart), end: Number(el.dataset.mdEnd) };
}

/** The Markdown block on that side whose line range contains the line. */
export function findMdBlock(root: HTMLElement, side: Side, line: number): HTMLElement | undefined {
  for (const el of root.querySelectorAll<HTMLElement>('[data-md-start]')) {
    const b = blockInfo(el);
    if (b.side === side && line >= b.start && line <= b.end) return el;
  }
  return undefined;
}

/** The comment anchor element for a line: a code row or a Markdown block. */
function anchorFor(target: CommentTarget, side: Side, line: number): HTMLElement | undefined {
  const diff = target.diffRoot();
  if (diff) return findRow(diff, side, line);
  const md = target.mdRoot();
  return md ? findMdBlock(md, side, line) : undefined;
}

interface EditorState {
  filePath: string;
  side: Side;
  line: number;
  /** Last line of a Markdown block. */
  endLine?: number;
  /** Comment being edited, or undefined for a new one. */
  editingId?: string;
  card: HTMLElement;
  textarea: HTMLTextAreaElement;
}

export class CommentsController {
  private comments: ReviewComment[] = [];
  private editor?: EditorState;
  private readonly addBtn: HTMLButtonElement;
  private hoverAnchor?: { target: CommentTarget; side: Side; line: number };
  /** Split view: observers that keep spacer rows as tall as their comment rows. */
  private readonly observers = new WeakMap<HTMLElement, ResizeObserver[]>();

  constructor(
    private readonly content: HTMLElement,
    private readonly post: (m: WebviewMessage) => void,
    private readonly targetFor: (filePath: string) => CommentTarget | undefined,
    private readonly targetAt: (el: Element) => CommentTarget | undefined,
    private readonly onChange: () => void,
  ) {
    this.addBtn = h('button', { class: 'cr-add-btn', title: 'Add a comment on this line', hidden: true }, '+');
    this.addBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const hover = this.hoverAnchor;
      if (hover) this.open(hover.target, hover.side, hover.line);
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

  // ------------------------------------------------------------ editor

  /** Open the popup editor under a line (from the context menu, the "+" button or Edit). */
  open(target: CommentTarget, side: Side, line: number, editingId?: string) {
    const anchor = anchorFor(target, side, line);
    if (!anchor) return false;
    const existing = editingId ? this.comments.find((c) => c.id === editingId) : undefined;
    // A Markdown block comment covers the whole block: its first line and, if longer, its last line.
    let endLine: number | undefined;
    if (anchor.dataset.mdStart && !existing) {
      const b = blockInfo(anchor);
      line = b.start;
      endLine = b.end > b.start ? b.end : undefined;
    } else if (existing) {
      endLine = existing.endLine;
    }
    const textarea = h('textarea', { class: 'cr-input', rows: 4, placeholder: 'Your review comment… (Ctrl+Enter to save, Esc to cancel)' });
    textarea.value = existing?.text ?? '';
    const save = h('button', { class: 'btn primary small' }, existing ? 'Update' : 'Save');
    const cancel = h('button', { class: 'btn small' }, 'Cancel');
    const lines = endLine ? `${line}-${endLine}` : `${line}`;
    const where = `${side === 'old' ? (target.oldPath ?? target.filePath) : target.filePath}:${lines}${side === 'old' ? (endLine ? ' (removed)' : ' (removed line)') : ''}`;
    const card = h(
      'div',
      { class: 'cr-card cr-editor' },
      h('div', { class: 'cr-card-head' }, h('span', { class: 'cr-where' }, existing ? `Edit comment on ${where}` : `Comment on ${where}`)),
      textarea,
      h('div', { class: 'cr-actions' }, cancel, save),
    );
    const editor: EditorState = { filePath: target.filePath, side, line, endLine, editingId, card, textarea };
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
    textarea.focus();
    card.scrollIntoView({ block: 'nearest' });
    return true;
  }

  /** Open the editor for a line the host names (context-menu command). */
  openFromHost(filePath: string, side: Side, line: number) {
    const t = this.targetFor(filePath);
    if (t) this.open(t, side, line);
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
    let comment: ReviewComment;
    if (existing) {
      comment = { ...existing, text };
    } else {
      let lineText: string;
      const anchor = anchorFor(target, ed.side, ed.line);
      if (anchor?.dataset.mdStart) {
        const src = target.sourceText(ed.side) ?? '';
        lineText = src.replace(/\r\n/g, '\n').split('\n').slice(ed.line - 1, ed.endLine ?? ed.line).join('\n');
      } else {
        lineText = anchor?.querySelector('.d2h-code-line-ctn')?.textContent ?? '';
      }
      comment = {
        id: makeId(),
        filePath: target.filePath,
        path: ed.side === 'old' ? (target.oldPath ?? target.filePath) : target.filePath,
        side: ed.side,
        line: ed.line,
        ...(ed.endLine ? { endLine: ed.endLine } : {}),
        rev: ed.side === 'old' ? target.fromRev : target.toRev,
        lineText,
        text,
        created: new Date().toISOString(),
      };
    }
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

  /** Draw comment rows (and the open editor) into a rendered diff. Call after every render. */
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
    const groups = new Map<HTMLElement, ReviewComment[]>();
    for (const c of this.visible(target)) {
      const block = findMdBlock(root, c.side, c.line);
      if (!block) continue;
      if (!groups.has(block)) groups.set(block, []);
      groups.get(block)!.push(c);
    }
    const edBlock = ed ? findMdBlock(root, ed.side, ed.line) : undefined;
    if (edBlock && !groups.has(edBlock)) groups.set(edBlock, []);
    for (const [block, items] of groups) {
      const thread = this.thread(target, items, ed, block === edBlock);
      thread.classList.add('cr-md-thread');
      if (block.tagName === 'LI') block.after(h('li', { class: 'cr-md-li' }, thread));
      else block.after(thread);
    }
  }

  private decorateCode(target: CommentTarget, root: HTMLElement, ed: EditorState | undefined) {
    root.querySelectorAll('tr.cr-row, tr.cr-spacer').forEach((r) => r.remove());
    this.observers.get(root)?.forEach((o) => o.disconnect());
    const observers: ResizeObserver[] = [];
    this.observers.set(root, observers);

    const groups = new Map<string, { side: Side; line: number; items: ReviewComment[] }>();
    for (const c of this.visible(target)) {
      const key = `${c.side}:${c.line}`;
      if (!groups.has(key)) groups.set(key, { side: c.side, line: c.line, items: [] });
      groups.get(key)!.items.push(c);
    }
    if (ed && !groups.has(`${ed.side}:${ed.line}`)) groups.set(`${ed.side}:${ed.line}`, { side: ed.side, line: ed.line, items: [] });

    for (const g of groups.values()) {
      const row = findRow(root, g.side, g.line);
      if (!row) continue;
      const thread = this.thread(target, g.items, ed, !!ed && ed.side === g.side && ed.line === g.line);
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
    edit.addEventListener('click', () => this.open(target, c.side, c.line, c.id));
    const date = new Date(c.created).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    return h(
      'div',
      { class: 'cr-card', 'data-comment-id': c.id },
      h('div', { class: 'cr-card-head' }, h('span', { class: 'cr-who' }, 'My comment'), h('span', { class: 'muted' }, ` · ${date}`), h('span', { class: 'spacer' }), edit, del),
      h('div', { class: 'cr-text' }, c.text),
    );
  }

  // ------------------------------------------------------------ gutter "+" button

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
    this.hoverAnchor = undefined;
  }

  private updateHover(e: MouseEvent) {
    const el = e.target as Element | null;
    if (!el || el === this.addBtn) return;
    if (el.closest('.markdown-body')) return this.updateMarkdownHover(el);
    const tr = el.closest('tr');
    const anchor = tr && !tr.closest('.cr-row') ? anchorFromRow(tr) : undefined;
    const target = anchor && this.targetAt(tr!);
    if (!anchor || !target) return this.hideAdd();
    // Show the button on the gutter of the hovered row (its own side in split view).
    if (!this.addBtn.isConnected) this.content.append(this.addBtn); // a new comparison clears the content
    const gutter = tr!.cells[0];
    const g = gutter.getBoundingClientRect();
    const c = this.content.getBoundingClientRect();
    const r = tr!.getBoundingClientRect();
    this.addBtn.style.top = `${r.top - c.top + this.content.scrollTop + (r.height - 16) / 2}px`;
    this.addBtn.style.left = `${g.left - c.left + 2}px`;
    this.addBtn.hidden = false;
    this.hoverAnchor = { target, side: anchor.side, line: anchor.line };
  }

  private updateMarkdownHover(el: Element) {
    const block = el.closest('.cr-md-thread, .cr-md-li') ? null : el.closest<HTMLElement>('[data-md-start]');
    const article = block?.closest<HTMLElement>('.markdown-body');
    const target = block && this.targetAt(block);
    if (!block || !article || !target) return this.hideAdd();
    if (!this.addBtn.isConnected) this.content.append(this.addBtn);
    // In the article's left padding, level with the block's first line.
    const c = this.content.getBoundingClientRect();
    const b = block.getBoundingClientRect();
    const a = article.getBoundingClientRect();
    this.addBtn.style.top = `${b.top - c.top + this.content.scrollTop + 3}px`;
    this.addBtn.style.left = `${a.left - c.left + 6}px`;
    this.addBtn.hidden = false;
    const info = blockInfo(block);
    this.hoverAnchor = { target, side: info.side, line: info.start };
  }
}

function makeId() {
  const c = globalThis.crypto as Crypto | undefined;
  return c?.randomUUID ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
