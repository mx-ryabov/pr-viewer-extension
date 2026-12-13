import { h } from './dom';
import { findRow } from './codeNav';
import type { CommentTarget } from './comments';
import { findInText, findMatches, matchKey, type SearchFile, type SearchMatch } from './searchModel';

export interface SearchSection {
  target: CommentTarget;
  /** Expand the section and render it, including large diffs that are hidden by default. */
  reveal(): Promise<void>;
}

export interface SearchHost {
  scroller: HTMLElement;
  /** Files that can be searched (not hidden by the file filter), in display order. */
  files(): SearchFile[];
  section(path: string): SearchSection | undefined;
  activePath(): string;
  setActive(path: string): void;
  /** Match counts per file changed. */
  changed(): void;
}

/** Comment threads, spacer rows and the hover button are not diff text. */
const SKIP = '.cr-row, .cr-spacer, .cr-md-thread, .cr-md-li, .cr-add-btn';
const ALL = 'cr-search';
const CURRENT = 'cr-search-current';
const highlightsSupported = () => typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

/** Ranges of every occurrence of the query in the text of `container`, across element boundaries. */
function textRanges(container: Element, query: string, matchCase: boolean): Range[] {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    nodes.push(n);
    starts.push(text.length);
    text += n.data;
  }
  const at = (offset: number, end: boolean): [Text, number] => {
    // Last node that starts at or before the offset. For a range end, prefer the earlier node.
    let i = nodes.length - 1;
    while (i > 0 && (starts[i] > offset || (end && starts[i] === offset))) i--;
    return [nodes[i], offset - starts[i]];
  };
  return findInText(text, query, matchCase).map((start) => {
    const r = document.createRange();
    r.setStart(...at(start, false));
    r.setEnd(...at(start + query.length, true));
    return r;
  });
}

/** The rendered Markdown block that shows a source line. */
function mdBlockFor(root: HTMLElement, side: 'old' | 'new', line: number): HTMLElement | undefined {
  for (const b of root.querySelectorAll<HTMLElement>('[data-md-start]')) {
    const d = b.dataset;
    if (d.mdSide === side && Number(d.mdStart) <= line && line <= Number(d.mdEnd)) return b;
    if (side === 'old' && d.mdOldStart && Number(d.mdOldStart) <= line && line <= Number(d.mdOldEnd)) return b;
  }
  return undefined;
}

interface Located {
  /** The text of the match, when it can be found in the rendered DOM. */
  range?: Range;
  /** The row or Markdown block that holds the match. */
  el: HTMLElement;
}

/**
 * Search across all diffs of the comparison (Ctrl+F). Matches come from the parsed diff data, so
 * collapsed and not-yet-rendered files count too. Highlights use the CSS Custom Highlight API,
 * which leaves the DOM unchanged (codeNav and comments read the text nodes of the rows).
 */
export class SearchController {
  readonly el: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly caseBtn: HTMLButtonElement;
  private readonly countEl: HTMLElement;
  private query = '';
  private matchCase = false;
  private matches: SearchMatch[] = [];
  private byPath = new Map<string, SearchMatch[]>();
  private ranges = new Map<string, Range[]>();
  private index = -1;
  private timer?: ReturnType<typeof setTimeout>;
  private revealSeq = 0;
  private outlined?: HTMLElement;

  constructor(private readonly host: SearchHost) {
    this.input = h('input', { class: 'search-input', type: 'text', placeholder: 'Search in diffs', spellcheck: 'false', 'aria-label': 'Search in diffs' });
    this.caseBtn = h('button', { class: 'search-opt', title: 'Match case (Alt+C)', 'aria-pressed': 'false' }, 'Aa');
    this.countEl = h('span', { class: 'search-count', 'aria-live': 'polite' });
    const prev = h('button', { class: 'icon-btn', title: 'Previous match (Shift+Enter)' }, '↑');
    const next = h('button', { class: 'icon-btn', title: 'Next match (Enter)' }, '↓');
    const close = h('button', { class: 'icon-btn', title: 'Close (Escape)' }, '✕');
    this.el = h('div', { class: 'search-bar', role: 'search' }, this.input, this.caseBtn, this.countEl, prev, next, close);
    this.el.hidden = true;

    this.input.addEventListener('input', () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.run(true), 150);
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        // Enter right after typing shows the first match; the next Enter moves on.
        if (this.flush()) return;
        this.step(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if (e.altKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        this.toggleCase();
      }
    });
    this.caseBtn.addEventListener('click', () => this.toggleCase());
    prev.addEventListener('click', () => this.step(-1));
    next.addEventListener('click', () => this.step(1));
    close.addEventListener('click', () => this.close());
  }

  get isOpen() {
    return !this.el.hidden;
  }

  /** Show the bar and focus it. Safe to call twice (the webview and the VS Code keybinding both do). */
  open(prefill?: string) {
    const wasOpen = this.isOpen;
    this.el.hidden = false;
    if (prefill) this.input.value = prefill;
    this.input.focus();
    this.input.select();
    if (!wasOpen || this.input.value !== this.query) this.run(true);
  }

  close() {
    clearTimeout(this.timer);
    this.el.hidden = true;
    this.revealSeq++;
    this.clearHighlights();
    this.host.changed();
  }

  /** Number of matches in a file, for the file tree. 0 while the bar is closed. */
  countFor(path: string): number {
    return this.isOpen && this.query ? (this.byPath.get(path)?.length ?? 0) : 0;
  }

  step(delta: number) {
    if (!this.isOpen) return;
    this.flush();
    if (!this.matches.length) return;
    this.index = (this.index + delta + this.matches.length) % this.matches.length;
    this.updateCount();
    void this.reveal();
  }

  /** The comparison or the file filter changed: search again and keep the current match if it still exists. */
  refresh() {
    if (this.isOpen) this.run(false);
  }

  /** A section was (re)rendered: its old ranges point at removed nodes. */
  sectionRendered(path: string) {
    if (!this.isOpen || !this.byPath.has(path)) return;
    this.ranges.set(path, this.buildRanges(path));
    this.paint();
  }

  private flush(): boolean {
    if (this.timer === undefined) return false;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.input.value === this.query) return false;
    this.run(true);
    return true;
  }

  private toggleCase() {
    this.matchCase = !this.matchCase;
    this.caseBtn.classList.toggle('active', this.matchCase);
    this.caseBtn.setAttribute('aria-pressed', String(this.matchCase));
    this.run(true);
    this.input.focus();
  }

  private run(fromInput: boolean) {
    this.timer = undefined;
    const previous = this.matches[this.index];
    const files = this.host.files();
    this.query = this.input.value;
    this.matches = findMatches(files, this.query, this.matchCase);
    this.byPath = new Map();
    for (const m of this.matches) {
      const list = this.byPath.get(m.path);
      if (list) list.push(m);
      else this.byPath.set(m.path, [m]);
    }

    // Keep the current match; otherwise start at the file shown at the top of the view.
    const key = previous && matchKey(previous);
    this.index = key ? this.matches.findIndex((m) => matchKey(m) === key) : -1;
    if (this.index < 0 && this.matches.length) {
      const order = new Map(files.map((f, i) => [f.path, i]));
      const from = order.get(this.host.activePath()) ?? 0;
      this.index = Math.max(0, this.matches.findIndex((m) => (order.get(m.path) ?? 0) >= from));
    }

    this.ranges = new Map();
    for (const path of this.byPath.keys()) this.ranges.set(path, this.buildRanges(path));
    this.updateCount();
    this.paint();
    this.host.changed();
    if (fromInput && this.index >= 0) void this.reveal();
  }

  private updateCount() {
    const n = this.matches.length;
    this.countEl.textContent = !this.query ? '' : n ? `${this.index + 1} of ${n}` : 'No results';
    this.el.classList.toggle('no-results', !!this.query && !n);
  }

  /** Ranges of all matches of one file in its rendered DOM. Empty while the file is not rendered. */
  private buildRanges(path: string): Range[] {
    const target = this.host.section(path)?.target;
    const list = this.byPath.get(path) ?? [];
    if (!target) return [];
    const md = target.mdRoot();
    const containers = new Set<Element>();
    if (md) {
      for (const m of list) {
        const b = mdBlockFor(md, m.side, m.line);
        if (b) containers.add(b);
      }
    } else {
      const root = target.diffRoot();
      if (!root) return [];
      for (const m of list) {
        const ctn = findRow(root, m.side, m.line)?.querySelector('.d2h-code-line-ctn');
        if (ctn) containers.add(ctn);
      }
    }
    return [...containers].flatMap((c) => textRanges(c, this.query, this.matchCase));
  }

  /** Find the current match in the rendered DOM of its file. */
  private locate(m: SearchMatch): Located | undefined {
    const target = this.host.section(m.path)?.target;
    if (!target) return undefined;
    const md = target.mdRoot();
    if (md) {
      const block = mdBlockFor(md, m.side, m.line);
      if (!block) return undefined;
      // Rendered text differs from the source; pick the k-th occurrence for the k-th match of this block.
      let k = 0;
      for (const o of this.byPath.get(m.path) ?? []) {
        if (o === m) break;
        if (mdBlockFor(md, o.side, o.line) === block) k++;
      }
      const ranges = textRanges(block, this.query, this.matchCase);
      return { range: ranges[k] ?? ranges[0], el: block };
    }
    const root = target.diffRoot();
    const row = root && findRow(root, m.side, m.line);
    if (!row) return undefined;
    const ctn = row.querySelector('.d2h-code-line-ctn');
    const ranges = ctn ? textRanges(ctn, this.query, this.matchCase) : [];
    return { range: ranges[m.nth] ?? ranges[0], el: row };
  }

  private async reveal() {
    const m = this.matches[this.index];
    const section = m && this.host.section(m.path);
    if (!section) return;
    const seq = ++this.revealSeq;
    await section.reveal();
    if (seq !== this.revealSeq || !this.isOpen) return;
    this.ranges.set(m.path, this.buildRanges(m.path));
    this.paint();
    this.host.setActive(m.path);
    this.scrollToCurrent(true);
    // Sections above may render after the jump (lazy rendering, async Markdown) and push the match away.
    for (const delay of [50, 300, 800]) {
      setTimeout(() => {
        if (seq === this.revealSeq && this.isOpen) this.scrollToCurrent(false);
      }, delay);
    }
  }

  private scrollToCurrent(force: boolean) {
    const m = this.matches[this.index];
    const loc = m && this.locate(m);
    if (!loc) return;
    const el = loc.range ? (loc.range.startContainer.parentElement ?? loc.el) : loc.el;
    const r = (loc.range ?? el).getBoundingClientRect();
    const view = this.host.scroller.getBoundingClientRect();
    const visible = r.top >= view.top + 40 && r.bottom <= view.bottom - 20;
    if (force || !visible) el.scrollIntoView({ block: 'center', inline: 'nearest' });
  }

  private paint() {
    if (!highlightsSupported()) return;
    const all = [...this.ranges.values()].flat();
    CSS.highlights.set(ALL, new Highlight(...all));
    this.outlined?.classList.remove('cr-search-block');
    this.outlined = undefined;
    const m = this.matches[this.index];
    const loc = m && this.locate(m);
    if (loc?.range) {
      CSS.highlights.set(CURRENT, new Highlight(loc.range));
    } else {
      CSS.highlights.delete(CURRENT);
      // The match is in Markdown source that the rendered text does not show (a link URL, for example).
      if (loc) {
        loc.el.classList.add('cr-search-block');
        this.outlined = loc.el;
      }
    }
  }

  private clearHighlights() {
    this.outlined?.classList.remove('cr-search-block');
    this.outlined = undefined;
    if (!highlightsSupported()) return;
    CSS.highlights.delete(ALL);
    CSS.highlights.delete(CURRENT);
  }
}
