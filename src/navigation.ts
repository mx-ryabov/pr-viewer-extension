import * as vscode from 'vscode';
import * as path from 'node:path';
import type { Git } from './git/git';
import { mapLine } from './git/lineMap';
import type { CodeLocation, NavigationKind } from './shared/protocol';

const PROVIDERS: Record<NavigationKind, { command: string; label: string }> = {
  definition: { command: 'vscode.executeDefinitionProvider', label: 'definition' },
  implementation: { command: 'vscode.executeImplementationProvider', label: 'implementation' },
};

interface Target {
  uri: vscode.Uri;
  range: vscode.Range;
}

/**
 * Go to definition / implementation from a position in the diff.
 * Language servers only work on files in the workspace, so the position (a line at some git revision)
 * is first mapped to the same line in the working-copy file.
 */
export async function navigateFromDiff(git: Git, kind: NavigationKind, loc: CodeLocation, checkedOutBranch: string): Promise<void> {
  const fileUri = vscode.Uri.file(path.join(git.root, loc.path));
  let doc: vscode.TextDocument;
  try {
    doc = await vscode.workspace.openTextDocument(fileUri);
  } catch {
    void vscode.window.showWarningMessage(`Code Reader: "${loc.path}" does not exist in your working copy (branch "${checkedOutBranch}"). Check out the target branch to navigate from this file.`);
    return;
  }

  const revText = await git.show(loc.rev, loc.path);
  const line = mapLine(revText, doc.getText(), loc.line);
  if (line === undefined || line > doc.lineCount) {
    void vscode.window.showWarningMessage(
      `Code Reader: this line is not in your working copy of "${loc.path}" (branch "${checkedOutBranch}"). Check out the target branch to navigate from changed lines.`,
    );
    return;
  }
  const lineText = doc.lineAt(line - 1).text;
  const position = new vscode.Position(line - 1, Math.min(loc.character, lineText.length));
  const word = doc.getText(doc.getWordRangeAtPosition(position)) || 'symbol';

  const provider = PROVIDERS[kind];
  const query = async () =>
    dedupe(((await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(provider.command, doc.uri, position)) ?? []).map(toTarget));
  const targets = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: `Finding ${provider.label} of ${word}…` },
    async () => {
      let found = await query();
      if (!looksUnresolved(found, doc)) return found;
      // Some language servers (TypeScript) only fully analyze files that are visible in an editor.
      // Before that they return nothing or just the import line. Show the file briefly and ask again.
      const cleanup = await showTemporarily(doc);
      try {
        for (let i = 0; i < 20 && looksUnresolved(found, doc); i++) {
          await sleep(250);
          found = await query();
        }
      } finally {
        await cleanup();
      }
      return found;
    },
  );
  if (targets.length === 0) {
    void vscode.window.showInformationMessage(`Code Reader: no ${provider.label} found for "${word}".`);
    return;
  }
  const target = targets.length === 1 ? targets[0] : await pickTarget(targets, word, provider.label, git.root);
  if (target) await openTarget(target);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const IMPORT_LINE = /^\s*(import\b|export\s.*\bfrom\b|from\s+\S+\s+import\b|using\b|#include\b|.*\brequire\s*\()/;

/** No result, or only results on import lines of the same file: the server has probably not analyzed the file yet. */
function looksUnresolved(targets: Target[], doc: vscode.TextDocument): boolean {
  if (targets.length === 0) return true;
  return targets.every((t) => t.uri.toString() === doc.uri.toString() && IMPORT_LINE.test(doc.lineAt(t.range.start.line).text));
}

/** Show the document in a preview tab if it is not visible. Returns a function that closes the tab again. */
async function showTemporarily(doc: vscode.TextDocument): Promise<() => Promise<void>> {
  const uri = doc.uri.toString();
  if (vscode.window.visibleTextEditors.some((e) => e.document.uri.toString() === uri)) return async () => {};
  const isTab = (t: vscode.Tab) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri;
  const hadTab = vscode.window.tabGroups.all.some((g) => g.tabs.some(isTab));
  await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true, viewColumn: vscode.ViewColumn.Active });
  return async () => {
    if (hadTab) return;
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs.filter(isTab));
    if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
  };
}

function toTarget(l: vscode.Location | vscode.LocationLink): Target {
  if ('targetUri' in l) return { uri: l.targetUri, range: l.targetSelectionRange ?? l.targetRange };
  return { uri: l.uri, range: l.range };
}

function dedupe(targets: Target[]): Target[] {
  const seen = new Set<string>();
  return targets.filter((t) => {
    const key = `${t.uri.toString()}:${t.range.start.line}:${t.range.start.character}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function pickTarget(targets: Target[], word: string, label: string, root: string): Promise<Target | undefined> {
  const items = await Promise.all(
    targets.map(async (t) => {
      let preview = '';
      try {
        preview = (await vscode.workspace.openTextDocument(t.uri)).lineAt(t.range.start.line).text.trim();
      } catch {
        /* preview is optional */
      }
      const rel = t.uri.scheme === 'file' ? path.relative(root, t.uri.fsPath).replace(/\\/g, '/') : t.uri.toString();
      return { label: `${rel}:${t.range.start.line + 1}`, detail: preview, target: t };
    }),
  );
  const picked = await vscode.window.showQuickPick(items, { placeHolder: `${targets.length} ${label}s of "${word}"`, matchOnDetail: true });
  return picked?.target;
}

async function openTarget(t: Target) {
  const where = vscode.workspace.getConfiguration('codeReader').get<string>('openDefinitionIn', 'activeGroup');
  await vscode.window.showTextDocument(t.uri, {
    selection: t.range,
    preview: false,
    viewColumn: where === 'beside' ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
  });
}
