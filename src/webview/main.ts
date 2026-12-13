import { parse as parseDiff } from 'diff2html';
import type { DiffFile } from 'diff2html/lib/types';
import { Diff2HtmlUI } from 'diff2html/lib/ui/js/diff2html-ui-base';
import hljs from 'highlight.js/lib/common';
import type {
  BranchInfo,
  ChangedFile,
  CodeLocation,
  ComparisonResult,
  HostMessage,
  ReaderSettings,
  ReviewComment,
  Selection,
  WebviewMessage,
} from '../shared/protocol';
import { h, icons, svg } from './dom';
import { createMarkdown, EXPAND_STEP, expandGap, MdDiffRenderer, type GapExpansion, type PreparedDiff } from './mdDiff';
import { expandDiff, gapOfLine, splitLines, type CodeGap, type ExpandedDiff } from './expand';
import { buildTree, flattenTree, type TreeNode } from './tree';
import { createHost } from './host';
import { installCodeNav, type LinePosition, type Side } from './codeNav';
import { CommentsController, type CommentTarget } from './comments';
import { formatComments } from '../shared/comments';
import { BranchPicker } from './branchPicker';
import { SearchController } from './search';

type ViewMode = 'line-by-line' | 'side-by-side';

interface PersistedState {
  viewMode: ViewMode;
  sidebarWidth: number;
  rawMd: string[];
}

const host = createHost();
const persisted: PersistedState = {
  viewMode: 'line-by-line',
  sidebarWidth: 300,
  rawMd: [],
  ...(host.getState() as Partial<PersistedState> | undefined),
};
const saveState = () => host.setState(persisted);

const highlight = (code: string, lang: string) => {
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      /* fall through */
    }
  }
  return '';
};
const mdRenderer = new MdDiffRenderer(createMarkdown(highlight), highlight);

// ---------------------------------------------------------------- state

let repoName = '';
let branches: BranchInfo[] = [];
let settings: ReaderSettings = { contextLines: 5, largeFileLineLimit: 1500 };
let selection: Selection = { base: '', target: '', commit: '' };
let comparison: ComparisonResult | undefined;
let diffFiles = new Map<string, DiffFile>();
let orderedFiles: ChangedFile[] = [];
let viewed = new Set<string>();
let filterText = '';
let activePath = '';
const collapsedFolders = new Set<string>();
const sections = new Map<string, FileSection>();
let requestSeq = 0;
const pending = new Map<number, (r: { oldText: string; newText: string }) => void>();

const isMarkdown = (p: string) => /\.(md|markdown|mdx)$/i.test(p);
const post = (m: WebviewMessage) => host.postMessage(m);

// ---------------------------------------------------------------- layout

const app = document.getElementById('app')!;
const basePicker = new BranchPicker('Base branch (destination). Type to search; Enter also accepts a tag or commit SHA.', () => branches, () => onSelectionChange(true));
const targetPicker = new BranchPicker('Target branch (source). Type to search; Enter also accepts a tag or commit SHA.', () => branches, () => onSelectionChange(true));
const commitSelect = h('select', { class: 'commit-select', title: 'Show all changes or a single commit' });
const unifiedBtn = h('button', { class: 'seg-btn', title: 'Unified (inline) diff' }, 'Unified');
const splitBtn = h('button', { class: 'seg-btn', title: 'Side-by-side diff' }, 'Split');
const modeToggle = h('div', { class: 'segmented', role: 'group' }, unifiedBtn, splitBtn);
const repoLabel = h('span', { class: 'repo-name' });
const summary = h('div', { class: 'summary' });
const filterInput = h('input', { class: 'filter', type: 'search', placeholder: 'Filter files…' });
const treeEl = h('div', { class: 'tree', role: 'tree' });
const content = h('div', { class: 'content' });
const statusEl = h('div', { class: 'status' });
const sidebar = h('aside', { class: 'sidebar' }, h('div', { class: 'sidebar-head' }, filterInput), treeEl);
const resizer = h('div', { class: 'resizer', title: 'Drag to resize' });
const copyCommentsBtn = h('button', {
  class: 'btn',
  title: 'Copy all review comments for this target → base to the clipboard (file:line, the code line and your comment)',
  onclick: () => copyComments(),
});
const clearCommentsBtn = h('button', {
  class: 'btn',
  title: 'Delete all review comments for this target → base',
  onclick: () => post({ type: 'clearComments' }),
}, 'Clear');

app.append(
  h(
    'header',
    { class: 'toolbar' },
    repoLabel,
    h('div', { class: 'field' }, h('span', {}, 'Target'), targetPicker.el),
    h('span', { class: 'arrow' }, '→'),
    h('div', { class: 'field' }, h('span', {}, 'Base'), basePicker.el),
    h('label', { class: 'field grow' }, h('span', {}, 'Commit'), commitSelect),
    h('div', { class: 'spacer' }),
    h('button', { class: 'btn', title: 'Search in all diffs (Ctrl+F)', onclick: () => searchCtl.open(selectedText()) }, 'Search'),
    copyCommentsBtn,
    clearCommentsBtn,
    modeToggle,
    h('button', { class: 'btn', title: 'Collapse all files', onclick: () => setAllCollapsed(true) }, 'Collapse all'),
    h('button', { class: 'btn', title: 'Expand all files', onclick: () => setAllCollapsed(false) }, 'Expand all'),
    h('button', { class: 'btn', title: 'git fetch --all --prune', onclick: () => post({ type: 'fetch' }) }, 'Fetch'),
    h('button', { class: 'btn', title: 'Reload branches and diff', onclick: () => post({ type: 'refresh' }) }, 'Refresh'),
  ),
  summary,
  h('div', { class: 'main' }, sidebar, resizer, h('div', { class: 'content-wrap' }, statusEl, content)),
);
document.documentElement.style.setProperty('--sidebar-width', `${persisted.sidebarWidth}px`);

const updateModeButton = () => {
  unifiedBtn.classList.toggle('active', persisted.viewMode === 'line-by-line');
  splitBtn.classList.toggle('active', persisted.viewMode === 'side-by-side');
};
updateModeButton();

const setViewMode = (mode: ViewMode) => {
  if (persisted.viewMode === mode) return;
  persisted.viewMode = mode;
  saveState();
  updateModeButton();
  for (const s of sections.values()) s.rerender();
};
unifiedBtn.addEventListener('click', () => setViewMode('line-by-line'));
splitBtn.addEventListener('click', () => setViewMode('side-by-side'));

const onSelectionChange = (resetCommit: boolean) => {
  selection = { base: basePicker.value, target: targetPicker.value, commit: resetCommit ? '' : commitSelect.value };
  post({ type: 'select', selection });
};
commitSelect.addEventListener('change', () => onSelectionChange(false));

filterInput.addEventListener('input', () => {
  filterText = filterInput.value.trim().toLowerCase();
  renderTree();
  for (const [p, s] of sections) s.el.hidden = !matchesFilter(p);
  searchCtl.refresh();
});

// Sidebar resize
resizer.addEventListener('pointerdown', (e) => {
  resizer.setPointerCapture(e.pointerId);
  const move = (ev: PointerEvent) => {
    persisted.sidebarWidth = Math.max(160, Math.min(700, ev.clientX));
    document.documentElement.style.setProperty('--sidebar-width', `${persisted.sidebarWidth}px`);
  };
  const up = () => {
    resizer.removeEventListener('pointermove', move);
    resizer.removeEventListener('pointerup', up);
    saveState();
  };
  resizer.addEventListener('pointermove', move);
  resizer.addEventListener('pointerup', up);
});

// Keyboard: Ctrl+F = search, F3 / Shift+F3 = next / previous match. The reader panel also has a
// VS Code keybinding for Ctrl+F (codeReader.find), so the workbench does not handle it too.
document.addEventListener(
  'keydown',
  (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchCtl.open(selectedText());
    } else if (e.key === 'F3' && searchCtl.isOpen) {
      e.preventDefault();
      searchCtl.step(e.shiftKey ? -1 : 1);
    }
  },
  true,
);

/** Selected text to start a search with: one line of text inside the diffs. */
function selectedText(): string | undefined {
  const sel = window.getSelection();
  const text = sel?.toString().trim() ?? '';
  if (!text || text.length > 200 || text.includes('\n') || !sel?.anchorNode || !content.contains(sel.anchorNode)) return undefined;
  return text;
}

// Keyboard: j / k = next / previous file
document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
  const visible = orderedFiles.filter((f) => matchesFilter(f.path));
  const idx = visible.findIndex((f) => f.path === activePath);
  if (e.key === 'j') scrollToFile(visible[Math.min(visible.length - 1, idx + 1)]?.path);
  if (e.key === 'k') scrollToFile(visible[Math.max(0, idx - 1)]?.path);
});

// ---------------------------------------------------------------- host messages

window.addEventListener('message', (event) => {
  const msg = event.data as HostMessage;
  switch (msg.type) {
    case 'init':
      repoName = msg.repoName;
      branches = msg.branches;
      settings = msg.settings;
      selection = msg.selection;
      repoLabel.textContent = repoName;
      fillBranchSelects();
      break;
    case 'branches':
      branches = msg.branches;
      fillBranchSelects();
      break;
    case 'loading':
      showStatus(msg.text, 'loading');
      break;
    case 'error':
      showStatus(msg.text, 'error');
      break;
    case 'comparison':
      showStatus('');
      viewed = new Set(msg.viewed);
      commentsCtl.reset(msg.comments ?? []);
      setComparison(msg.result);
      break;
    case 'comments':
      commentsCtl.setAll(msg.comments);
      for (const s of sections.values()) commentsCtl.decorate(s.commentTarget);
      break;
    case 'openSearch':
      searchCtl.open(selectedText());
      break;
    case 'startComment':
      commentsCtl.openFromHost(msg.filePath, { side: msg.side, line: msg.line, endLine: msg.endLine });
      break;
    case 'fileContents':
      pending.get(msg.requestId)?.(msg);
      pending.delete(msg.requestId);
      break;
  }
});

function showStatus(text: string, kind: 'loading' | 'error' | '' = '') {
  statusEl.textContent = text;
  statusEl.className = `status ${kind}`;
  statusEl.hidden = !text;
}

function fillBranchSelects() {
  basePicker.value = selection.base;
  targetPicker.value = selection.target;
  basePicker.refresh();
  targetPicker.refresh();
}

function fillCommitSelect(result: ComparisonResult) {
  commitSelect.replaceChildren(h('option', { value: '' }, `All changes (${result.commits.length} commit${result.commits.length === 1 ? '' : 's'})`));
  for (const c of result.commits) {
    const date = new Date(c.date).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    const merge = c.parents.length > 1 ? ' [merge]' : '';
    commitSelect.append(h('option', { value: c.sha, title: c.sha }, `${c.shortSha} · ${c.subject}${merge} · ${c.author} · ${date}`));
  }
  commitSelect.value = result.selection.commit;
}

// ---------------------------------------------------------------- comparison

function setComparison(result: ComparisonResult) {
  comparison = result;
  selection = result.selection;
  basePicker.value = selection.base;
  targetPicker.value = selection.target;
  fillCommitSelect(result);

  diffFiles = new Map();
  for (const df of parseDiff(result.patch, { matching: 'lines' })) {
    const name = df.newName === '/dev/null' ? df.oldName : df.newName;
    diffFiles.set(name, df);
  }
  orderedFiles = flattenTree(buildTree(result.files));

  const adds = result.files.reduce((n, f) => n + f.additions, 0);
  const dels = result.files.reduce((n, f) => n + f.deletions, 0);
  const commit = result.commits.find((c) => c.sha === selection.commit);
  summary.replaceChildren(
    h(
      'span',
      { class: 'summary-text' },
      h('span', {}, commit ? `Commit ${commit.shortSha}: ${commit.subject}` : `${selection.target} → ${selection.base}`),
      h('span', { class: 'muted' }, ` · ${result.files.length} file${result.files.length === 1 ? '' : 's'} changed`),
      h('span', { class: 'adds' }, ` +${adds}`),
      h('span', { class: 'dels' }, ` −${dels}`),
      h('span', { class: 'muted viewed-count' }),
    ),
    h('span', { class: 'spacer' }),
    workingCopyNotice(result),
  );

  for (const s of sections.values()) s.dispose();
  sections.clear();
  content.replaceChildren();
  content.scrollTop = 0;
  if (result.files.length === 0) {
    content.append(h('div', { class: 'empty' }, 'No changes.'));
  }
  for (const file of orderedFiles) {
    const s = new FileSection(file, result);
    sections.set(file.path, s);
    content.append(s.el);
    s.el.hidden = !matchesFilter(file.path);
  }
  activePath = orderedFiles[0]?.path ?? '';
  searchCtl.refresh();
  renderTree();
  updateViewedCount();
}

function workingCopyNotice(result: ComparisonResult): HTMLElement {
  const wc = result.workingCopy;
  if (wc.matchesTarget) {
    return h('span', { class: 'wc ok', title: 'Ctrl+click code to go to its definition. Right-click for implementations.' }, `Go to definition: on ${wc.branch}`);
  }
  return h(
    'span',
    { class: 'wc warn', title: 'Definitions come from your working copy. Lines that differ from it cannot be followed, and results point to the checked-out code.' },
    `⚠ Go to definition uses "${wc.branch}", not "${selection.target}" `,
    h('button', { class: 'btn small', onclick: () => post({ type: 'checkoutTarget' }) }, 'Check out target'),
  );
}

function sectionAt(pos: LinePosition): FileSection | undefined {
  return (pos.ctn.closest('.file-section') as (HTMLElement & { __section?: FileSection }) | null)?.__section;
}

const commentsCtl = new CommentsController(
  content,
  post,
  (filePath) => sections.get(filePath)?.commentTarget,
  (el) => (el.closest('.file-section') as (HTMLElement & { __section?: FileSection }) | null)?.__section?.commentTarget,
  () => {
    updateCommentsButtons();
    renderTree();
  },
);

const searchCtl = new SearchController({
  scroller: content,
  files: () => orderedFiles.filter((f) => matchesFilter(f.path)).map((f) => ({ path: f.path, diff: sections.get(f.path)?.diff })),
  section: (path) => {
    const s = sections.get(path);
    return s && { target: s.commentTarget, reveal: () => s.reveal() };
  },
  activePath: () => activePath,
  setActive: (path) => setActive(path),
  changed: () => renderTree(),
});
app.querySelector('.content-wrap')!.append(searchCtl.el);

function updateCommentsButtons() {
  const n = commentsCtl.all().length;
  copyCommentsBtn.textContent = n ? `Copy comments (${n})` : 'Copy comments';
  copyCommentsBtn.disabled = n === 0;
  clearCommentsBtn.hidden = n === 0;
}
updateCommentsButtons();

function copyComments() {
  const list: readonly ReviewComment[] = commentsCtl.all();
  if (!list.length) return;
  post({ type: 'copyComments', text: formatComments(list, comparison?.targetSha ?? ''), count: list.length });
}

installCodeNav(content, {
  onNavigate(pos) {
    const loc = sectionAt(pos)?.location(pos.side, pos.line, pos.character);
    if (loc) post({ type: 'navigate', kind: 'definition', location: loc });
  },
  contextFor(pos) {
    const loc = sectionAt(pos)?.location(pos.side, pos.line, pos.character);
    const root = (window as unknown as { __REPO_ROOT__?: string }).__REPO_ROOT__;
    return loc && root ? { root, ...loc } : undefined;
  },
  lineContextFor(anchor, clicked) {
    const section = sectionOfRow(anchor.row);
    const root = (window as unknown as { __REPO_ROOT__?: string }).__REPO_ROOT__;
    if (!section || !root) return undefined;
    return { root, commentFile: section.commentTarget.filePath, ...lineContext(commentsCtl.selectionRangeFor(clicked) ?? { side: anchor.side, line: anchor.line }) };
  },
});

/** Context-menu fields for "Add Comment…": one line, or a selected range. */
function lineContext(r: { side: Side; line: number; endLine?: number }): Record<string, string | number> {
  return { commentSide: r.side, commentLine: r.line, ...(r.endLine ? { commentEndLine: r.endLine } : {}) };
}

function sectionOfRow(el: Element): FileSection | undefined {
  return (el.closest('.file-section') as (HTMLElement & { __section?: FileSection }) | null)?.__section;
}

// Rendered Markdown view: "Add Comment…" on any block. The data is rewritten on every right-click,
// like the code rows in codeNav.ts, so nothing stale from an earlier click survives.
document.addEventListener(
  'contextmenu',
  (e) => {
    const block = (e.target as Element | null)?.closest<HTMLElement>('.markdown-body [data-md-start]');
    if (!block) return;
    delete block.dataset.vscodeContext;
    const section = sectionOfRow(block);
    const root = (window as unknown as { __REPO_ROOT__?: string }).__REPO_ROOT__;
    if (!section || !root) return;
    const single = { side: (block.dataset.mdSide === 'old' ? 'old' : 'new') as Side, line: Number(block.dataset.mdStart) };
    block.dataset.vscodeContext = JSON.stringify({
      codeReaderLine: true,
      root,
      commentFile: section.commentTarget.filePath,
      ...lineContext(commentsCtl.selectionRangeFor(block) ?? single),
    });
  },
  true,
);

const viewedKey = () => `${(window as unknown as { __VIEWED_KEY_PREFIX__?: string }).__VIEWED_KEY_PREFIX__ ?? ''}${selection.base}:${selection.target}`;

function updateViewedCount() {
  const el = summary.querySelector('.viewed-count');
  if (!el) return;
  const n = [...sections.values()].filter((s) => s.isViewed()).length;
  el.textContent = ` · ${n}/${sections.size} viewed`;
}

function matchesFilter(path: string) {
  return !filterText || path.toLowerCase().includes(filterText);
}

// ---------------------------------------------------------------- file tree

function renderTree() {
  if (!comparison) return;
  const files = comparison.files.filter((f) => matchesFilter(f.path));
  const nodes = buildTree(files);
  treeEl.replaceChildren(renderNodes(nodes, 0));
}

function renderNodes(nodes: TreeNode[], depth: number): HTMLElement {
  const ul = h('ul', { class: 'tree-list' });
  for (const n of nodes) {
    if (n.kind === 'folder') {
      const collapsed = collapsedFolders.has(n.path) && !filterText;
      const row = h(
        'div',
        { class: `tree-row folder${collapsed ? ' collapsed' : ''}`, style: `padding-left:${depth * 12 + 4}px`, title: n.path },
        svg(icons.chevron),
        svg(icons.folder),
        h('span', { class: 'name' }, n.name),
      );
      row.addEventListener('click', () => {
        if (collapsedFolders.has(n.path)) collapsedFolders.delete(n.path);
        else collapsedFolders.add(n.path);
        renderTree();
      });
      const li = h('li', {}, row);
      if (!collapsed) li.append(renderNodes(n.children, depth + 1));
      ul.append(li);
    } else {
      const f = n.file;
      const isViewed = sections.get(f.path)?.isViewed() ?? false;
      const row = h(
        'div',
        {
          class: `tree-row file${f.path === activePath ? ' active' : ''}${isViewed ? ' viewed' : ''}`,
          style: `padding-left:${depth * 12 + 20}px`,
          title: f.oldPath ? `${f.oldPath} → ${f.path}` : f.path,
          'data-path': f.path,
        },
        h('span', { class: `badge s-${f.status}` }, f.status),
        h('span', { class: 'name' }, n.name),
        commentsCtl.countFor(f.path) ? h('span', { class: 'comment-count', title: 'Review comments' }, `💬${commentsCtl.countFor(f.path)}`) : null,
        searchCtl.countFor(f.path) ? h('span', { class: 'search-hits', title: 'Search matches' }, String(searchCtl.countFor(f.path))) : null,
        h('span', { class: 'counts' }, f.binary ? 'bin' : `+${f.additions} −${f.deletions}`),
        isViewed ? h('span', { class: 'check', title: 'Viewed' }, '✓') : null,
      );
      row.addEventListener('click', () => scrollToFile(f.path));
      ul.append(h('li', {}, row));
    }
  }
  return ul;
}

function setActive(path: string) {
  if (path === activePath) return;
  activePath = path;
  treeEl.querySelectorAll('.tree-row.active').forEach((el) => el.classList.remove('active'));
  const row = treeEl.querySelector(`.tree-row[data-path="${CSS.escape(path)}"]`);
  row?.classList.add('active');
  row?.scrollIntoView({ block: 'nearest' });
}

function scrollToFile(path: string | undefined) {
  if (!path) return;
  const s = sections.get(path);
  if (!s) return;
  if (s.collapsed) s.setCollapsed(false);
  s.ensureRendered();
  content.scrollTo({ top: s.el.offsetTop, behavior: 'auto' });
  setActive(path);
}

// Track which file is at the top of the content area.
let scrollQueued = false;
content.addEventListener('scroll', () => {
  if (scrollQueued) return;
  scrollQueued = true;
  requestAnimationFrame(() => {
    scrollQueued = false;
    const top = content.scrollTop + 8;
    let current = '';
    for (const [p, s] of sections) {
      if (s.el.hidden) continue;
      const elTop = s.el.offsetTop;
      if (elTop <= top) current = p;
      else break;
    }
    if (current) setActive(current);
  });
});

function setAllCollapsed(collapsed: boolean) {
  for (const s of sections.values()) s.setCollapsed(collapsed);
}

// ---------------------------------------------------------------- file section

const lazyObserver = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (e.isIntersecting) (e.target as HTMLElement & { __section?: FileSection }).__section?.ensureRendered();
    }
  },
  { root: content, rootMargin: '1200px 0px' },
);

/** Buttons for one hidden gap of a code diff. */
function expandButtons(g: CodeGap): HTMLElement {
  const wrap = h('span', { class: 'cr-expand', 'data-gap': String(g.index) });
  const btn = (dir: string, label: string, title: string) => h('button', { class: 'cr-exp-btn', 'data-expand': dir, title }, label);
  const r = g.remaining;
  const lines = (n: number) => `${n} line${n === 1 ? '' : 's'}`;
  if (r !== undefined && r <= EXPAND_STEP) {
    wrap.append(btn('all', `↕ Show ${lines(r)}`, `Show the ${lines(r)} hidden here`));
    return wrap;
  }
  if (g.canDown) wrap.append(btn('down', `↓ ${EXPAND_STEP} lines`, `Show ${EXPAND_STEP} more lines below the change above`));
  if (r !== undefined) wrap.append(btn('all', `Show all ${r}`, `Show all ${lines(r)} hidden here`));
  if (g.canUp) wrap.append(btn('up', `↑ ${EXPAND_STEP} lines`, `Show ${EXPAND_STEP} more lines above the change below`));
  return wrap;
}

function hashString(s: string): string {
  let h1 = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h1 ^= s.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(36);
}

class FileSection {
  readonly el: HTMLElement & { __section?: FileSection };
  private readonly body: HTMLElement;
  private readonly viewedBox: HTMLInputElement;
  private readonly mdToggle?: HTMLButtonElement;
  private rendered = false;
  private forceLarge = false;
  collapsed = false;
  /** The file's diff from the patch. */
  private readonly baseDiff?: DiffFile;
  /** The rendered code diff, with expanded context lines. */
  private viewDiff?: DiffFile;
  private readonly hash: string;
  /** Full old and new file text: rendered Markdown, comment quotes and expanding code context. */
  private contents?: { oldText: string; newText: string };
  private contentsPromise?: Promise<{ oldText: string; newText: string }>;
  private mdPrepared?: PreparedDiff;
  /** Expanded context per gap, kept while the comparison is shown (also across Unified/Split). */
  private readonly codeExpand = new Map<number, GapExpansion>();
  private readonly mdExpand = new Map<string, GapExpansion>();

  /** The diff search runs on: the rendered one, so expanded lines are searchable too. */
  get diff(): DiffFile | undefined {
    return this.viewDiff ?? this.baseDiff;
  }

  constructor(
    private readonly file: ChangedFile,
    private readonly result: ComparisonResult,
  ) {
    this.baseDiff = diffFiles.get(file.path) ?? (file.oldPath ? diffFiles.get(file.oldPath) : undefined);
    this.hash = hashString(JSON.stringify(this.baseDiff?.blocks.map((b) => b.lines.map((l) => l.content)) ?? file.status));

    this.viewedBox = h('input', { type: 'checkbox', title: 'Mark as viewed' });
    this.viewedBox.checked = this.isViewed();
    this.viewedBox.addEventListener('change', () => this.setViewed(this.viewedBox.checked));

    if (isMarkdown(file.path) && !file.binary) {
      this.mdToggle = h('button', { class: 'btn small', title: 'Toggle rendered / raw diff' });
      this.mdToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const raw = new Set(persisted.rawMd);
        if (raw.has(file.path)) raw.delete(file.path);
        else raw.add(file.path);
        persisted.rawMd = [...raw];
        saveState();
        this.rerender();
      });
    }

    const pathLabel = file.oldPath
      ? h('span', { class: 'path' }, h('span', { class: 'old-path' }, file.oldPath), ' → ', file.path)
      : h('span', { class: 'path' }, file.path);

    const header = h(
      'div',
      { class: 'file-header' },
      h('span', { class: 'chevron' }, svg(icons.chevron)),
      h('span', { class: `badge s-${file.status}` }, file.status),
      pathLabel,
      h('span', { class: 'counts' }, file.binary ? 'binary' : h('span', {}, h('span', { class: 'adds' }, `+${file.additions}`), ' ', h('span', { class: 'dels' }, `−${file.deletions}`))),
      h('span', { class: 'spacer' }),
      this.mdToggle ?? null,
      h(
        'button',
        {
          class: 'icon-btn',
          title: 'Open diff in editor',
          onclick: (e: Event) => {
            e.stopPropagation();
            post({ type: 'openNativeDiff', fromRev: result.fromRev, toRev: result.toRev, path: file.path, oldPath: file.oldPath });
          },
        },
        svg(icons.diff),
      ),
      h(
        'button',
        {
          class: 'icon-btn',
          title: 'Open file',
          onclick: (e: Event) => {
            e.stopPropagation();
            post({ type: 'openFile', path: file.path, rev: result.toRev });
          },
        },
        svg(icons.openFile),
      ),
      h('label', { class: 'viewed', onclick: (e: Event) => e.stopPropagation() }, this.viewedBox, 'Viewed'),
    );
    header.addEventListener('click', () => this.setCollapsed(!this.collapsed));

    this.body = h('div', { class: 'file-body' }, h('div', { class: 'placeholder' }, 'Loading…'));
    // "Show more lines" buttons in code hunk headers and Markdown gaps.
    this.body.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLElement>('[data-expand]');
      const key = btn?.closest<HTMLElement>('[data-gap]')?.dataset.gap;
      if (!btn || key === undefined) return;
      e.stopPropagation();
      void this.expand(key, btn.dataset.expand as 'down' | 'up' | 'all');
    });
    this.el = h('section', { class: 'file-section', id: `file-${hashString(file.path)}` }, header, this.body);
    this.el.__section = this;
    this.updateMdToggle();
    if (this.isViewed()) this.setCollapsed(true);
    lazyObserver.observe(this.el);
  }

  private target?: CommentTarget;
  get commentTarget(): CommentTarget {
    return (this.target ??= {
      filePath: this.file.path,
      oldPath: this.file.oldPath,
      fromRev: this.result.fromRev,
      toRev: this.result.toRev,
      diffRoot: () => this.body.querySelector<HTMLElement>('.d2h-target'),
      mdRoot: () => this.body.querySelector<HTMLElement>('article.markdown-body'),
      sourceText: (side) => (side === 'old' ? this.contents?.oldText : this.contents?.newText),
    });
  }

  /** Map a clicked diff position to a file path and revision. */
  location(side: Side, line: number, character: number): CodeLocation {
    return side === 'new'
      ? { path: this.file.path, rev: this.result.toRev, line, character }
      : { path: this.file.oldPath ?? this.file.path, rev: this.result.fromRev, line, character };
  }

  isViewed() {
    return viewed.has(`${this.file.path}@${this.hash}`);
  }

  private setViewed(v: boolean) {
    const entry = `${this.file.path}@${this.hash}`;
    if (v) viewed.add(entry);
    else viewed.delete(entry);
    post({ type: 'setViewed', key: viewedKey(), path: entry, viewed: v });
    this.setCollapsed(v);
    renderTree();
    updateViewedCount();
  }

  setCollapsed(c: boolean) {
    this.collapsed = c;
    this.el.classList.toggle('collapsed', c);
    if (!c) this.ensureRendered();
  }

  dispose() {
    lazyObserver.unobserve(this.el);
  }

  private get showRich() {
    return isMarkdown(this.file.path) && !this.file.binary && !persisted.rawMd.includes(this.file.path);
  }

  private updateMdToggle() {
    if (this.mdToggle) this.mdToggle.textContent = this.showRich ? 'Raw diff' : 'Rendered';
  }

  rerender() {
    this.rendered = false;
    this.updateMdToggle();
    if (!this.collapsed && this.isNearViewport()) this.ensureRendered();
    else this.body.replaceChildren(h('div', { class: 'placeholder' }, 'Loading…'));
  }

  private isNearViewport() {
    const r = this.el.getBoundingClientRect();
    return r.bottom > -1500 && r.top < window.innerHeight + 1500;
  }

  /** Expand and render, also a large diff that is hidden by default. Used by search. */
  reveal(): Promise<void> {
    if (this.collapsed) this.setCollapsed(false);
    if (!this.forceLarge && this.file.additions + this.file.deletions > settings.largeFileLineLimit && !this.showRich) {
      this.forceLarge = true;
      this.rendered = false;
    }
    return this.ensureRendered();
  }

  private renderPromise: Promise<void> = Promise.resolve();

  /** Render once. The promise settles when the content is in the DOM (Markdown loads file contents first). */
  ensureRendered(): Promise<void> {
    if (this.rendered || this.collapsed) return this.renderPromise;
    this.rendered = true;
    this.renderPromise = Promise.resolve();
    const f = this.file;
    if (f.binary) {
      this.body.replaceChildren(h('div', { class: 'placeholder' }, 'Binary file changed.'));
      return this.renderPromise;
    }
    if (this.showRich) {
      this.renderPromise = this.renderMarkdown();
      return this.renderPromise;
    }
    const lines = f.additions + f.deletions;
    if (lines > settings.largeFileLineLimit && !this.forceLarge) {
      const btn = h('button', { class: 'btn' }, `Load diff (${lines} changed lines)`);
      btn.addEventListener('click', () => {
        this.forceLarge = true;
        this.rendered = false;
        this.ensureRendered();
      });
      this.body.replaceChildren(h('div', { class: 'placeholder' }, 'Large diff hidden. ', btn));
      return this.renderPromise;
    }
    this.renderCode();
    return this.renderPromise;
  }

  private loadContents(): Promise<{ oldText: string; newText: string }> {
    this.contentsPromise ??= new Promise<{ oldText: string; newText: string }>((resolve) => {
      const requestId = ++requestSeq;
      pending.set(requestId, resolve);
      post({ type: 'fileContents', requestId, fromRev: this.result.fromRev, toRev: this.result.toRev, path: this.file.path, oldPath: this.file.oldPath });
    }).then((c) => (this.contents = c));
    return this.contentsPromise;
  }

  private async expand(key: string, dir: 'down' | 'up' | 'all') {
    if (this.showRich) {
      if (!this.mdPrepared) return;
      this.mdExpand.set(key, expandGap(this.mdPrepared.entries, this.mdContext(), key, dir));
      this.drawMarkdown();
    } else {
      await this.loadContents();
      const i = Number(key);
      const x = this.codeExpand.get(i) ?? { down: 0, up: 0 };
      this.codeExpand.set(i, dir === 'all' ? { down: Infinity, up: Infinity } : dir === 'down' ? { ...x, down: x.down + EXPAND_STEP } : { ...x, up: x.up + EXPAND_STEP });
      this.renderCode();
    }
    searchCtl.refresh();
  }

  /** Added and deleted files show the whole file already. */
  private get canExpand() {
    return this.file.status !== 'A' && this.file.status !== 'D';
  }

  /** New-side line ranges of this view's comments. Folding never hides them. */
  private commentedRanges(): [number, number][] {
    return commentsCtl
      .all()
      .filter((c) => c.filePath === this.file.path && c.side === 'new' && c.rev === this.result.toRev)
      .map((c) => [c.line, c.endLine ?? c.line]);
  }

  private renderCode() {
    const base = this.baseDiff;
    // Open the gaps that hold commented lines (lines expanded earlier are folded again after a reload).
    if (base?.blocks.length && this.canExpand) {
      const hidden = new Set(this.commentedRanges().flatMap(([a, b]) => [gapOfLine(base, a), gapOfLine(base, b)]).filter((g): g is number => g !== undefined));
      const open = [...hidden].filter((g) => (this.codeExpand.get(g)?.down ?? 0) !== Infinity);
      if (open.length && this.contents) open.forEach((g) => this.codeExpand.set(g, { down: Infinity, up: Infinity }));
      else if (open.length) {
        void this.loadContents().then(() => {
          if (this.rendered && !this.showRich && this.body.isConnected) this.renderCode();
        });
      }
    }
    const exp = base && base.blocks.length ? expandDiff(base, this.contents && splitLines(this.contents.newText), this.codeExpand) : undefined;
    this.viewDiff = exp?.diff;
    const df = this.viewDiff;
    if (!df || df.blocks.length === 0) {
      const text =
        this.file.status === 'R' ? 'File renamed without changes.' : this.file.status === 'A' ? 'Empty file added.' : this.file.status === 'D' ? 'Empty file deleted.' : 'No content changes (mode change only).';
      this.body.replaceChildren(h('div', { class: 'placeholder' }, text));
      return;
    }
    const target = h('div', { class: 'd2h-target' });
    this.body.replaceChildren(target);
    const ui = new Diff2HtmlUI(
      target,
      [df],
      {
        outputFormat: persisted.viewMode,
        drawFileList: false,
        matching: 'lines',
        diffStyle: 'word',
        highlight: true,
        synchronisedScroll: true,
        fileContentToggle: false,
        stickyFileHeaders: false,
        smartSelection: true,
        colorScheme: 'light' as never,
      },
      hljs,
    );
    ui.draw();
    if (exp && this.canExpand) {
      this.addExpandControls(target, exp);
      // The gap after the last hunk needs the file length.
      if (exp.trailing.remaining === undefined) {
        void this.loadContents().then((c) => {
          if (target.isConnected) this.addTrailingRow(target, expandDiff(base!, splitLines(c.newText), this.codeExpand).trailing);
        });
      }
    }
    commentsCtl.decorate(this.commentTarget);
    searchCtl.sectionRendered(this.file.path);
  }

  private addExpandControls(target: HTMLElement, exp: ExpandedDiff) {
    const tbody = target.querySelector('tbody');
    if (!tbody) return;
    // One header row per hunk. In split view the buttons go into the left table only.
    const headers = [...tbody.rows].filter((r) => r.cells[1]?.classList.contains('d2h-info'));
    headers.forEach((row, j) => {
      const g = exp.gaps[j];
      if (g && g.remaining !== 0) (row.cells[1].firstElementChild ?? row.cells[1]).prepend(expandButtons(g));
    });
    this.addTrailingRow(target, exp.trailing);
  }

  private addTrailingRow(target: HTMLElement, g: CodeGap) {
    if (!g.remaining || target.querySelector('.cr-expand-row')) return;
    const sample = target.querySelector('tbody tr td.d2h-info')?.parentElement as HTMLTableRowElement | undefined;
    const numCls = sample?.cells[0]?.className ?? 'd2h-code-linenumber d2h-info';
    const lineCls = sample?.cells[1]?.firstElementChild?.className ?? 'd2h-code-line';
    target.querySelectorAll('tbody').forEach((tb, k) => {
      const line = h('div', { class: lineCls }, k === 0 ? expandButtons(g) : '\u00a0');
      tb.append(h('tr', { class: 'cr-expand-row' }, h('td', { class: numCls }), h('td', { class: 'd2h-info' }, line)));
    });
  }

  private mdContext() {
    return { lines: settings.contextLines, expand: this.mdExpand, pinned: this.commentedRanges() };
  }

  private async renderMarkdown() {
    this.body.replaceChildren(h('div', { class: 'placeholder' }, 'Rendering…'));
    const { oldText, newText } = await this.loadContents();
    if (!this.showRich) return; // toggled while loading
    this.viewDiff = undefined;
    try {
      this.mdPrepared ??= mdRenderer.prepare(oldText, newText);
    } catch (e) {
      this.body.replaceChildren(h('div', { class: 'placeholder error' }, `Markdown render failed: ${String(e)}`));
      return;
    }
    this.drawMarkdown();
  }

  private drawMarkdown() {
    try {
      const { html, changes } = mdRenderer.renderPrepared(this.mdPrepared!, this.mdContext());
      const note =
        changes === 0 && this.file.status !== 'A'
          ? h('div', { class: 'md-note' }, 'No rendered changes (only whitespace or formatting). Use "Raw diff" to see the text diff.')
          : null;
      const article = h('article', { class: `markdown-body${this.file.status === 'A' ? ' md-all-added' : ''}${this.file.status === 'D' ? ' md-all-removed' : ''}` });
      article.innerHTML = html;
      this.body.replaceChildren(...[note, article].filter((x): x is HTMLElement => !!x));
      commentsCtl.decorate(this.commentTarget);
      searchCtl.sectionRendered(this.file.path);
    } catch (e) {
      this.body.replaceChildren(h('div', { class: 'placeholder error' }, `Markdown render failed: ${String(e)}`));
    }
  }
}

post({ type: 'ready' });
