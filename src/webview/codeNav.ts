// Ctrl/Cmd+click, hover underline and context-menu data for code lines rendered by diff2html.

export type Side = 'old' | 'new';

export interface LinePosition {
  /** The diff2html code container (`.d2h-code-line-ctn`). */
  ctn: HTMLElement;
  side: Side;
  /** 1-based line number on that side. */
  line: number;
  /** 0-based character offset in the line. */
  character: number;
  /** Range of the identifier under the point, if any. */
  word?: Range;
}

const WORD_CHAR = /[\p{L}\p{N}_$]/u;

function caretAt(x: number, y: number): { node: Node; offset: number } | undefined {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y);
    return p ? { node: p.offsetNode, offset: p.offset } : undefined;
  }
  const r = doc.caretRangeFromPoint?.(x, y);
  return r ? { node: r.startContainer, offset: r.startOffset } : undefined;
}

/** Find the code line, side, line number and character offset under a screen point. */
export function positionFromPoint(x: number, y: number): LinePosition | undefined {
  const caret = caretAt(x, y);
  if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return undefined;
  const textNode = caret.node as Text;
  const ctn = textNode.parentElement?.closest<HTMLElement>('.d2h-code-line-ctn');
  if (!ctn) return undefined;

  // The caret lands on the nearest gap between characters. Make sure the point is really over the text.
  const probe = document.createRange();
  probe.selectNodeContents(textNode);
  const rects = [...probe.getClientRects()];
  if (!rects.some((r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top && y <= r.bottom)) return undefined;

  // Character offset within the whole line = text before this node + offset in the node.
  let character = 0;
  const walker = document.createTreeWalker(ctn, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n && n !== textNode; n = walker.nextNode()) character += n.textContent?.length ?? 0;
  character += caret.offset;

  const tr = ctn.closest('tr');
  const info = tr && rowSideLine(tr);
  if (!info) return undefined;
  return { ctn, side: info.side, line: info.line, character, word: wordRange(textNode, caret.offset) };
}

export type LineKind = 'ins' | 'del' | 'ctx';

/** Side, line number and kind of a diff2html code row (unified or split), or undefined for other rows. */
export function rowSideLine(tr: HTMLTableRowElement): { side: Side; line: number; kind: LineKind } | undefined {
  if (tr.cells.length < 2) return undefined;
  const [numTd, codeTd] = [tr.cells[0], tr.cells[1]];
  const cls = codeTd.classList;
  const kind: LineKind | undefined = cls.contains('d2h-del') ? 'del' : cls.contains('d2h-ins') ? 'ins' : cls.contains('d2h-cntx') ? 'ctx' : undefined;
  if (!kind) return undefined;
  let side: Side;
  let lineText: string | null | undefined;
  const sideDiff = tr.closest('.d2h-file-side-diff');
  if (sideDiff) {
    side = sideDiff.previousElementSibling?.classList.contains('d2h-file-side-diff') ? 'new' : 'old';
    lineText = numTd.textContent;
  } else {
    side = kind === 'del' ? 'old' : 'new';
    lineText = numTd.querySelector(side === 'old' ? '.line-num1' : '.line-num2')?.textContent;
  }
  const line = Number(lineText?.trim());
  return line ? { side, line, kind } : undefined;
}

export interface LineAnchor {
  /** The row the comment belongs under. In split view this is a row of the commented side's table. */
  row: HTMLTableRowElement;
  side: Side;
  line: number;
  kind: LineKind;
}

/**
 * The comment anchor for a code row. Removed lines stay on the old side; unchanged lines are always
 * anchored on the new side (in split view, the right-hand row at the same index).
 */
export function anchorFromRow(tr: HTMLTableRowElement): LineAnchor | undefined {
  const info = rowSideLine(tr);
  if (!info) return undefined;
  if (info.side === 'old' && info.kind === 'ctx') {
    const other = pairedRow(tr);
    const o = other && rowSideLine(other);
    return other && o?.side === 'new' ? { row: other, ...o } : undefined;
  }
  return { row: tr, ...info };
}

/** In split view: the row at the same index in the other side's table. */
export function pairedRow(tr: HTMLTableRowElement): HTMLTableRowElement | undefined {
  const sideDiff = tr.closest('.d2h-file-side-diff');
  if (!sideDiff) return undefined;
  const other = sideDiff.previousElementSibling?.classList.contains('d2h-file-side-diff')
    ? sideDiff.previousElementSibling
    : sideDiff.nextElementSibling;
  const idx = Array.prototype.indexOf.call(tr.parentElement?.children ?? [], tr);
  const row = other?.querySelector('tbody')?.children[idx];
  return row instanceof HTMLTableRowElement ? row : undefined;
}

/** Find the row for a comment anchor inside a rendered diff. Old side matches removed lines only. */
export function findRow(root: HTMLElement, side: Side, line: number): HTMLTableRowElement | undefined {
  const sides = root.querySelectorAll<HTMLElement>('.d2h-file-side-diff');
  const scope = sides.length === 2 ? sides[side === 'old' ? 0 : 1] : root;
  for (const tr of scope.querySelectorAll<HTMLTableRowElement>('tbody tr')) {
    const info = rowSideLine(tr);
    if (info && info.side === side && info.line === line && (side === 'new' || info.kind === 'del')) return tr;
  }
  return undefined;
}

function wordRange(node: Text, offset: number): Range | undefined {
  const text = node.data;
  let start = offset;
  let end = offset;
  while (start > 0 && WORD_CHAR.test(text[start - 1])) start--;
  while (end < text.length && WORD_CHAR.test(text[end])) end++;
  if (start === end) return undefined;
  const r = document.createRange();
  r.setStart(node, start);
  r.setEnd(node, end);
  return r;
}

export interface CodeNavHandlers {
  /** Ctrl/Cmd+click on a code position. */
  onNavigate(pos: LinePosition): void;
  /** Data for VS Code's native webview context menu, or undefined to hide the code commands. */
  contextFor(pos: LinePosition): Record<string, string | number> | undefined;
  /** Context-menu data for a whole line ("Add Comment"), or undefined to hide it. `clicked` is the row under the mouse. */
  lineContextFor(anchor: LineAnchor, clicked: HTMLTableRowElement): Record<string, string | number> | undefined;
}

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };

export function installCodeNav(root: HTMLElement, handlers: CodeNavHandlers) {
  const highlights = (CSS as unknown as { highlights?: HighlightRegistry }).highlights;
  const HighlightCtor = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  const isMod = (e: MouseEvent | KeyboardEvent) => e.ctrlKey || e.metaKey;
  let lastPoint: { x: number; y: number } | undefined;

  const clearHover = () => highlights?.delete('code-reader-link');
  const updateHover = (x: number, y: number) => {
    const pos = positionFromPoint(x, y);
    if (pos?.word && highlights && HighlightCtor) highlights.set('code-reader-link', new HighlightCtor(pos.word));
    else clearHover();
    document.body.classList.toggle('nav-link', !!pos?.word);
  };

  root.addEventListener('mousemove', (e) => {
    lastPoint = { x: e.clientX, y: e.clientY };
    if (isMod(e)) updateHover(e.clientX, e.clientY);
    else if (document.body.classList.contains('nav-link')) {
      clearHover();
      document.body.classList.remove('nav-link');
    }
  });
  root.addEventListener('mouseleave', () => {
    lastPoint = undefined;
    clearHover();
    document.body.classList.remove('nav-link');
  });
  window.addEventListener('keydown', (e) => {
    if ((e.key === 'Control' || e.key === 'Meta') && lastPoint) updateHover(lastPoint.x, lastPoint.y);
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Control' || e.key === 'Meta') {
      clearHover();
      document.body.classList.remove('nav-link');
    }
  });
  window.addEventListener('blur', () => {
    clearHover();
    document.body.classList.remove('nav-link');
  });

  // Stop Ctrl+click from starting a text selection.
  root.addEventListener('mousedown', (e) => {
    if (isMod(e) && e.button === 0 && positionFromPoint(e.clientX, e.clientY)?.word) e.preventDefault();
  });
  root.addEventListener('click', (e) => {
    if (!isMod(e) || e.button !== 0) return;
    const pos = positionFromPoint(e.clientX, e.clientY);
    if (!pos?.word) return;
    e.preventDefault();
    e.stopPropagation();
    handlers.onNavigate(pos);
  });

  // VS Code builds the native webview context menu from data-vscode-context on the clicked element
  // and its ancestors. Fill it in just before VS Code reads it (capture phase runs first).
  document.addEventListener(
    'contextmenu',
    (e) => {
      // The data goes on the row and is rewritten on every right-click: VS Code merges ancestor
      // data, so a value left from an earlier click must never survive.
      const target = e.target as HTMLElement | null;
      const tr = target?.closest('tr');
      if (!tr) return;
      delete tr.dataset.vscodeContext;
      const ctx: Record<string, string | number | boolean> = {};
      const pos = positionFromPoint(e.clientX, e.clientY);
      const nav = pos?.word ? handlers.contextFor(pos) : undefined;
      if (nav) Object.assign(ctx, { webviewSection: 'code' }, nav);
      const anchor = anchorFromRow(tr);
      const line = anchor && handlers.lineContextFor(anchor, tr);
      if (line) Object.assign(ctx, { codeReaderLine: true }, line);
      if (Object.keys(ctx).length) tr.dataset.vscodeContext = JSON.stringify(ctx);
    },
    true,
  );
}
