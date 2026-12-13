import * as vscode from 'vscode';
import * as path from 'node:path';
import { Git, EMPTY_TREE } from './git/git';
import { pickDefaultBase } from './git/parse';
import { navigateFromDiff } from './navigation';
import type { CodeLocation, HostMessage, NavigationKind, ReaderSettings, ReviewComment, Selection, WebviewMessage } from './shared/protocol';

const GIT_SCHEME = 'code-reader-git';

export function activate(context: vscode.ExtensionContext) {
  const contentProvider = new GitContentProvider();
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(GIT_SCHEME, contentProvider),
    vscode.commands.registerCommand('codeReader.open', async () => {
      const root = await pickRepo();
      if (!root) return;
      ReaderPanel.show(context, new Git(root), contentProvider);
    }),
    // Context-menu commands. The webview puts the clicked code position into data-vscode-context.
    vscode.commands.registerCommand('codeReader.goToDefinition', (ctx: CodeMenuContext) => ReaderPanel.navigate(ctx, 'definition')),
    vscode.commands.registerCommand('codeReader.goToImplementation', (ctx: CodeMenuContext) => ReaderPanel.navigate(ctx, 'implementation')),
    vscode.commands.registerCommand('codeReader.addComment', (ctx: LineMenuContext) => ReaderPanel.startComment(ctx)),
    vscode.commands.registerCommand('codeReader.find', () => ReaderPanel.openSearch()),
  );
}

export function deactivate() {}

async function pickRepo(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const roots = new Set<string>();
  for (const f of folders) {
    const r = await Git.findRoot(f.uri.fsPath);
    if (r) roots.add(r);
  }
  const editorFile = vscode.window.activeTextEditor?.document.uri;
  if (editorFile?.scheme === 'file') {
    const r = await Git.findRoot(path.dirname(editorFile.fsPath));
    if (r) roots.add(r);
  }
  const list = [...roots];
  if (list.length === 0) {
    vscode.window.showErrorMessage('Code Reader: no git repository found in this workspace.');
    return undefined;
  }
  if (list.length === 1) return list[0];
  const picked = await vscode.window.showQuickPick(
    list.map((r) => ({ label: path.basename(r), description: r, root: r })),
    { placeHolder: 'Select a repository' },
  );
  return picked?.root;
}

interface CodeMenuContext extends CodeLocation {
  root: string;
}

/** data-vscode-context of a diff row, used by "Add Comment". */
interface LineMenuContext {
  root: string;
  commentFile: string;
  commentSide: 'old' | 'new';
  commentLine: number;
  /** Set when the right-click was inside a selection of several lines. */
  commentEndLine?: number;
}

class GitContentProvider implements vscode.TextDocumentContentProvider {
  private gits = new Map<string, Git>();
  register(git: Git) {
    this.gits.set(git.root, git);
  }
  static uri(root: string, rev: string, filePath: string): vscode.Uri {
    const query = new URLSearchParams({ root, rev, path: filePath }).toString();
    return vscode.Uri.from({ scheme: GIT_SCHEME, path: '/' + filePath, query });
  }
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const q = new URLSearchParams(uri.query);
    const root = q.get('root') ?? '';
    const git = this.gits.get(root) ?? new Git(root);
    return git.show(q.get('rev') ?? '', q.get('path') ?? '');
  }
}

class ReaderPanel {
  private static panels = new Map<string, ReaderPanel>();
  private readonly disposables: vscode.Disposable[] = [];
  private checkedOutBranch = '';
  private selection?: Selection;

  static navigate(ctx: CodeMenuContext | undefined, kind: NavigationKind) {
    const panel = ctx && ReaderPanel.panels.get(ctx.root);
    if (!panel || !ctx) return;
    void panel.navigateTo(kind, { path: ctx.path, rev: ctx.rev, line: Number(ctx.line), character: Number(ctx.character) });
  }

  /** Ctrl+F in the active reader panel. The webview also handles the key itself; opening twice is harmless. */
  static openSearch() {
    for (const p of ReaderPanel.panels.values()) if (p.panel.active) p.post({ type: 'openSearch' });
  }

  static startComment(ctx: LineMenuContext | undefined) {
    const panel = ctx && ReaderPanel.panels.get(ctx.root);
    if (!panel || !ctx) return;
    const endLine = ctx.commentEndLine ? Number(ctx.commentEndLine) : undefined;
    panel.post({ type: 'startComment', filePath: ctx.commentFile, side: ctx.commentSide, line: Number(ctx.commentLine), ...(endLine ? { endLine } : {}) });
  }

  private commentsKey(s: Selection) {
    return `comments:${this.git.root}:${s.base}:${s.target}`;
  }

  private comments(): ReviewComment[] {
    return this.selection ? (this.context.workspaceState.get<ReviewComment[]>(this.commentsKey(this.selection)) ?? []) : [];
  }

  private async setComments(list: ReviewComment[]) {
    if (!this.selection) return;
    await this.context.workspaceState.update(this.commentsKey(this.selection), list);
  }

  private async clearComments() {
    const n = this.comments().length;
    if (n === 0) return;
    const answer = await vscode.window.showWarningMessage(
      `Delete all ${n} review comment${n === 1 ? '' : 's'} for ${this.selection?.target} → ${this.selection?.base}?`,
      { modal: true, detail: 'This cannot be undone. Copy them first if you still need them.' },
      'Delete',
    );
    if (answer !== 'Delete') return;
    await this.setComments([]);
    this.post({ type: 'comments', comments: [] });
  }

  private async navigateTo(kind: NavigationKind, location: CodeLocation) {
    try {
      await navigateFromDiff(this.git, kind, location, this.checkedOutBranch);
    } catch (e) {
      void vscode.window.showErrorMessage(`Code Reader: ${errorText(e)}`);
    }
  }

  private async checkoutTarget() {
    const target = this.selection?.target;
    if (!target) return;
    const remote = (await this.git.branches()).some((b) => b.remote && b.name === target);
    const answer = await vscode.window.showWarningMessage(
      `Check out "${target}"?`,
      { modal: true, detail: 'This switches the branch of your working copy. Uncommitted changes stay; git refuses the switch if they conflict.' },
      'Check out',
    );
    if (answer !== 'Check out') return;
    try {
      const warning = await this.git.checkout(target, remote);
      if (warning) void vscode.window.showWarningMessage(`Code Reader: ${warning}`);
    } catch (e) {
      void vscode.window.showErrorMessage(`Code Reader: checkout failed: ${errorText(e)}`);
    }
    if (this.selection) await this.compare(this.selection);
  }

  static show(context: vscode.ExtensionContext, git: Git, contentProvider: GitContentProvider) {
    const existing = ReaderPanel.panels.get(git.root);
    if (existing) {
      existing.panel.reveal();
      return;
    }
    contentProvider.register(git);
    const panel = vscode.window.createWebviewPanel('codeReader', `PR Reader: ${path.basename(git.root)}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
    });
    ReaderPanel.panels.set(git.root, new ReaderPanel(context, panel, git));
  }

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private readonly git: Git,
  ) {
    panel.webview.html = this.html();
    panel.onDidDispose(() => this.dispose(), null, this.disposables);
    panel.webview.onDidReceiveMessage((m: WebviewMessage) => this.onMessage(m), null, this.disposables);
    vscode.workspace.onDidChangeConfiguration(
      (e) => {
        if (e.affectsConfiguration('codeReader')) void this.init();
      },
      null,
      this.disposables,
    );
  }

  private dispose() {
    ReaderPanel.panels.delete(this.git.root);
    this.disposables.forEach((d) => d.dispose());
  }

  private post(msg: HostMessage) {
    void this.panel.webview.postMessage(msg);
  }

  private settings(): ReaderSettings {
    const c = vscode.workspace.getConfiguration('codeReader');
    return {
      contextLines: c.get<number>('contextLines', 5),
      largeFileLineLimit: c.get<number>('largeFileLineLimit', 1500),
    };
  }

  private get selectionKey() {
    return `selection:${this.git.root}`;
  }

  private async init() {
    try {
      const [branches, currentBranch, originHead] = await Promise.all([
        this.git.branches(),
        this.git.currentBranch(),
        this.git.originHead(),
      ]);
      const saved = this.context.workspaceState.get<Selection>(this.selectionKey);
      const names = new Set(branches.map((b) => b.name));
      let selection: Selection;
      if (saved && names.has(saved.base) && names.has(saved.target)) {
        selection = saved;
      } else {
        const target = currentBranch;
        selection = { target, base: pickDefaultBase(branches, originHead, target), commit: '' };
      }
      this.post({
        type: 'init',
        repoName: path.basename(this.git.root),
        branches,
        currentBranch,
        selection,
        settings: this.settings(),
      });
      await this.compare(selection);
    } catch (e) {
      this.post({ type: 'error', text: errorText(e) });
    }
  }

  private async compare(selection: Selection) {
    this.post({ type: 'loading', text: `Comparing ${selection.target} → ${selection.base}…` });
    try {
      await this.context.workspaceState.update(this.selectionKey, selection);
      const result = await this.git.compare(selection, this.settings().contextLines);
      this.selection = selection;
      this.checkedOutBranch = result.workingCopy.branch;
      const viewed = this.context.workspaceState.get<string[]>(this.viewedKey(selection)) ?? [];
      this.post({ type: 'comparison', result, viewed, comments: this.comments() });
    } catch (e) {
      this.post({ type: 'error', text: errorText(e) });
    }
  }

  private viewedKey(s: Selection) {
    return `viewed:${this.git.root}:${s.base}:${s.target}`;
  }

  private async onMessage(m: WebviewMessage) {
    switch (m.type) {
      case 'ready':
        await this.init();
        break;
      case 'select':
        await this.compare(m.selection);
        break;
      case 'refresh':
        await this.init();
        break;
      case 'fetch':
        this.post({ type: 'loading', text: 'Fetching from remotes…' });
        try {
          await this.git.fetchAll();
        } catch (e) {
          vscode.window.showWarningMessage(`Code Reader: fetch failed: ${errorText(e)}`);
        }
        await this.init();
        break;
      case 'fileContents': {
        const [oldText, newText] = await Promise.all([
          this.git.show(m.fromRev, m.oldPath ?? m.path),
          this.git.show(m.toRev, m.path),
        ]);
        this.post({ type: 'fileContents', requestId: m.requestId, oldText, newText });
        break;
      }
      case 'openFile': {
        const uri = vscode.Uri.file(path.join(this.git.root, m.path));
        try {
          await vscode.workspace.fs.stat(uri);
          await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.Beside, preview: true });
        } catch {
          const doc = await vscode.workspace.openTextDocument(GitContentProvider.uri(this.git.root, m.rev, m.path));
          await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
        }
        break;
      }
      case 'openNativeDiff': {
        const left = GitContentProvider.uri(this.git.root, m.fromRev === EMPTY_TREE ? EMPTY_TREE : m.fromRev, m.oldPath ?? m.path);
        const right = GitContentProvider.uri(this.git.root, m.toRev, m.path);
        await vscode.commands.executeCommand('vscode.diff', left, right, `${path.basename(m.path)} (${m.fromRev.slice(0, 7)} ↔ ${m.toRev.slice(0, 7)})`, {
          viewColumn: vscode.ViewColumn.Beside,
          preview: true,
        });
        break;
      }
      case 'navigate':
        await this.navigateTo(m.kind, m.location);
        break;
      case 'checkoutTarget':
        await this.checkoutTarget();
        break;
      case 'saveComment': {
        const list = this.comments().filter((c) => c.id !== m.comment.id);
        list.push(m.comment);
        await this.setComments(list);
        break;
      }
      case 'deleteComment':
        await this.setComments(this.comments().filter((c) => c.id !== m.id));
        break;
      case 'clearComments':
        await this.clearComments();
        break;
      case 'copyComments':
        await vscode.env.clipboard.writeText(m.text);
        void vscode.window.showInformationMessage(`Code Reader: copied ${m.count} review comment${m.count === 1 ? '' : 's'} to the clipboard.`);
        break;
      case 'setViewed': {
        const key = m.key;
        const list = new Set(this.context.workspaceState.get<string[]>(key) ?? []);
        if (m.viewed) list.add(m.path);
        else list.delete(m.path);
        await this.context.workspaceState.update(key, [...list]);
        break;
      }
    }
  }

  private html(): string {
    const webview = this.panel.webview;
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'webview.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'webview.css'));
    const nonce = makeNonce();
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} https: data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>PR Reader</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}">window.__VIEWED_KEY_PREFIX__ = ${JSON.stringify(`viewed:${this.git.root}:`)}; window.__REPO_ROOT__ = ${JSON.stringify(this.git.root)};</script>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

function makeNonce() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
