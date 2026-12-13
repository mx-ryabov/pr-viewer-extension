import type { BranchInfo } from '../shared/protocol';
import { h } from './dom';
import { rankBranches, relativeTime } from './branchRank';

let pickerSeq = 0;

/**
 * Text input with a branch list. Focus shows the most recently updated branches; typing filters
 * all branches. Enter picks the highlighted branch, or the typed text when nothing matches
 * (a tag or a commit SHA). Leaving the input without picking restores the current value.
 */
export class BranchPicker {
  readonly el: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly list: HTMLElement;
  private items: BranchInfo[] = [];
  private active = -1;
  private current = '';
  private readonly listId = `branch-list-${++pickerSeq}`;

  constructor(
    title: string,
    private readonly getBranches: () => readonly BranchInfo[],
    private readonly onPick: (name: string) => void,
  ) {
    this.input = h('input', {
      class: 'branch-input',
      type: 'text',
      title,
      spellcheck: 'false',
      autocomplete: 'off',
      role: 'combobox',
      'aria-autocomplete': 'list',
      'aria-expanded': 'false',
      'aria-controls': this.listId,
    });
    this.list = h('div', { class: 'branch-list', role: 'listbox', id: this.listId });
    this.list.hidden = true;
    this.el = h('div', { class: 'branch-picker' }, this.input, this.list);

    let selectOnMouseUp = false;
    this.input.addEventListener('focus', () => {
      this.input.select();
      selectOnMouseUp = true;
      this.open('');
    });
    // The mouseup of the click that focused the input would clear the selection.
    this.input.addEventListener('mouseup', (e) => {
      if (selectOnMouseUp) e.preventDefault();
      selectOnMouseUp = false;
    });
    // A click on an already focused input reopens a list closed with Escape.
    this.input.addEventListener('mousedown', () => {
      if (document.activeElement === this.input && this.list.hidden) this.open('');
    });
    this.input.addEventListener('input', () => this.open(this.input.value));
    this.input.addEventListener('blur', () => {
      this.close();
      this.input.value = this.current;
    });
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    // Keep focus in the input while clicking the list, so blur does not close it first.
    this.list.addEventListener('mousedown', (e) => e.preventDefault());
  }

  get value(): string {
    return this.current;
  }

  /** Set the shown branch. Does not call onPick. */
  set value(v: string) {
    this.current = v;
    if (document.activeElement !== this.input) this.input.value = v;
  }

  /** Re-draw an open list, for example after the branch list changed. */
  refresh() {
    if (!this.list.hidden) this.open(this.input === document.activeElement && this.input.value !== this.current ? this.input.value : '');
  }

  private open(query: string) {
    const typed = query !== '' && query !== this.current;
    this.items = rankBranches(this.getBranches(), typed ? query : '');
    this.active = typed ? (this.items.length ? 0 : -1) : this.items.findIndex((b) => b.name === this.current);
    this.render(typed ? query : '');
    this.list.hidden = false;
    this.input.setAttribute('aria-expanded', 'true');
  }

  private close() {
    this.list.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }

  private render(query: string) {
    const rows: HTMLElement[] = [];
    rows.push(h('div', { class: 'branch-list-head' }, query ? `Branches matching “${query}”` : 'Recently updated'));
    this.items.forEach((b, i) => {
      const row = h(
        'div',
        {
          class: `branch-option${i === this.active ? ' active' : ''}${b.name === this.current ? ' current' : ''}`,
          role: 'option',
          id: `${this.listId}-${i}`,
          'aria-selected': String(i === this.active),
          title: b.name,
        },
        h('span', { class: 'branch-name' }, ...highlight(b.name, query)),
        b.remote ? h('span', { class: 'branch-tag' }, 'remote') : null,
        h('span', { class: 'branch-date' }, b.date ? relativeTime(b.date) : ''),
      );
      row.addEventListener('mousemove', () => this.setActive(i, false));
      row.addEventListener('click', () => this.pick(b.name));
      rows.push(row);
    });
    if (!this.items.length) {
      rows.push(h('div', { class: 'branch-empty' }, query ? `No branch matches. Press Enter to use “${query}” as a revision.` : 'No branches.'));
    }
    this.list.replaceChildren(...rows);
    this.syncActive(true);
  }

  private setActive(i: number, scroll: boolean) {
    if (i === this.active) return;
    this.active = i;
    this.list.querySelectorAll('.branch-option').forEach((el, j) => {
      el.classList.toggle('active', j === i);
      el.setAttribute('aria-selected', String(j === i));
    });
    this.syncActive(scroll);
  }

  private syncActive(scroll: boolean) {
    const el = this.active >= 0 ? this.list.querySelector<HTMLElement>(`#${this.listId}-${this.active}`) : null;
    if (el) {
      this.input.setAttribute('aria-activedescendant', el.id);
      if (scroll) el.scrollIntoView({ block: 'nearest' });
    } else {
      this.input.removeAttribute('aria-activedescendant');
    }
  }

  private onKey(e: KeyboardEvent) {
    const n = this.items.length;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        if (this.list.hidden) {
          this.open('');
          return;
        }
        if (!n) return;
        const step = e.key === 'ArrowDown' ? 1 : -1;
        this.setActive(this.active < 0 ? (step > 0 ? 0 : n - 1) : (this.active + step + n) % n, true);
        return;
      }
      case 'Enter': {
        e.preventDefault();
        const text = this.input.value.trim();
        if (!this.list.hidden && this.active >= 0) this.pick(this.items[this.active].name);
        else if (text) this.pick(text);
        return;
      }
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        if (!this.list.hidden) {
          this.close();
          this.input.value = this.current;
          this.input.select();
        } else {
          this.input.blur();
        }
        return;
    }
  }

  private pick(name: string) {
    const changed = name !== this.current;
    this.current = name;
    this.input.value = name;
    this.close();
    this.input.blur();
    if (changed) this.onPick(name);
  }
}

/** Split a name into text and <b> parts for a plain substring match. */
function highlight(name: string, query: string): (string | HTMLElement)[] {
  const q = query.trim().toLowerCase();
  const at = q ? name.toLowerCase().indexOf(q) : -1;
  if (at < 0) return [name];
  return [name.slice(0, at), h('b', {}, name.slice(at, at + q.length)), name.slice(at + q.length)];
}
