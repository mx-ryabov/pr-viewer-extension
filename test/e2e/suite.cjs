// Runs inside VS Code (extension host). Started by test/e2e/run.cjs against the sample repo.
const vscode = require('vscode');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

exports.run = async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const git = (...a) => cp.execFileSync('git', a, { cwd: folder, encoding: 'utf8' }).trim();
  const root = git('rev-parse', '--show-toplevel');
  const toRev = git('rev-parse', 'feature/reader');
  const fromRev = git('merge-base', 'main', 'feature/reader');
  const log = [];
  const record = (name, ok, detail = '') => log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);

  const activeFile = () => {
    const e = vscode.window.activeTextEditor;
    return e ? { file: path.relative(folder, e.document.uri.fsPath).replace(/\\/g, '/'), line: e.selection.start.line } : undefined;
  };
  const closeTextEditors = async () => {
    for (const g of vscode.window.tabGroups.all) {
      const text = g.tabs.filter((t) => t.input instanceof vscode.TabInputText);
      if (text.length) await vscode.window.tabGroups.close(text);
    }
  };
  /** Run a navigation command, retrying while the TS server is still loading. */
  // Run a navigation command once and wait for an editor to appear.
  const navigate = async (cmd, loc, expectChange = true) => {
    await vscode.commands.executeCommand(cmd, { root, ...loc });
    for (let i = 0; i < (expectChange ? 120 : 6); i++) {
      await sleep(250);
      const a = activeFile();
      // Ignore the temporary preview of the source file.
      if (a && !(a.file === loc.path && vscode.window.tabGroups.activeTabGroup.activeTab?.isPreview)) return a;
    }
    return activeFile();
  };
  const lineOf = (text, needle) => text.split('\n').findIndex((l) => l.includes(needle));

  try {
    await vscode.commands.executeCommand('codeReader.open');
    await sleep(2000);
    const indexText = git('show', `${toRev}:src/index.ts`);
    const l = lineOf(indexText, 'add(a, b)');
    const ch = indexText.split('\n')[l].indexOf('add(a, b)') + 1;

    // 1. Definition from a diff position, target checked out.
    await closeTextEditors();
    let r = await navigate('codeReader.goToDefinition', { path: 'src/index.ts', rev: toRev, line: l + 1, character: ch });
    record('definition opens math.ts at add()', r?.file === 'src/utils/math.ts' && r.line === 0, JSON.stringify(r));

    // 2. Opens as a real tab (not preview) in the reader's group.
    const group = vscode.window.tabGroups.activeTabGroup;
    const mathTab = group.tabs.find((t) => t.input instanceof vscode.TabInputText && t.input.uri.fsPath.endsWith('math.ts'));
    const readerTab = group.tabs.find((t) => t.input instanceof vscode.TabInputWebview);
    record('definition tab is not a preview', !!mathTab && !mathTab.isPreview);
    record('definition tab is in the reader group', !!readerTab, group.tabs.map((t) => t.label).join(', '));
    record('temporary source tab was closed', !group.tabs.some((t) => t.label === 'index.ts'), group.tabs.map((t) => t.label).join(', '));

    // 3. Implementation of an interface method.
    await closeTextEditors();
    const shapes = git('show', `${toRev}:src/shapes.ts`);
    const sl = lineOf(shapes, 's.area()');
    const sch = shapes.split('\n')[sl].indexOf('area()') + 1;
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(folder, 'src/shapes.ts')));
    const impls = await vscode.commands.executeCommand('vscode.executeImplementationProvider', doc.uri, new vscode.Position(sl, sch));
    await closeTextEditors();
    if ((impls ?? []).length === 1) {
      r = await navigate('codeReader.goToImplementation', { path: 'src/shapes.ts', rev: toRev, line: sl + 1, character: sch });
      record('implementation opens Circle.area', r?.file === 'src/shapes.ts' && r.line === lineOf(shapes, 'area(): number {'), JSON.stringify(r));
    } else {
      record('implementation provider returned one result', false, `got ${(impls ?? []).length}`);
    }

    // 4. Working copy differs (2 lines added on top): unchanged lines still map.
    await closeTextEditors();
    const indexPath = path.join(folder, 'src/index.ts');
    const original = fs.readFileSync(indexPath, 'utf8');
    fs.writeFileSync(indexPath, '// local edit 1\n// local edit 2\n' + original);
    await sleep(1500);
    r = await navigate('codeReader.goToDefinition', { path: 'src/index.ts', rev: toRev, line: l + 1, character: ch });
    record('definition still works when working copy has extra lines', r?.file === 'src/utils/math.ts', JSON.stringify(r));
    fs.writeFileSync(indexPath, original);
    await sleep(1000);

    // 5. A removed line (old side) cannot be mapped: nothing opens.
    await closeTextEditors();
    const oldMath = git('show', `${fromRev}:src/utils/math.ts`);
    const ol = lineOf(oldMath, 'function sub');
    r = await navigate('codeReader.goToDefinition', { path: 'src/utils/math.ts', rev: fromRev, line: ol + 1, character: oldMath.split('\n')[ol].indexOf('sub') + 1 }, false);
    record('removed line does not navigate', r === undefined, JSON.stringify(r));

    // 6. Old-side context line maps to the working copy.
    const cl = lineOf(oldMath, 'return a + b');
    r = await navigate('codeReader.goToDefinition', { path: 'src/utils/math.ts', rev: fromRev, line: cl + 1, character: oldMath.split('\n')[cl].indexOf(' a') + 1 });
    record('old-side unchanged line navigates', r?.file === 'src/utils/math.ts', JSON.stringify(r));
  } catch (e) {
    record('suite crashed', false, String(e && e.stack));
  }

  fs.writeFileSync(process.env.CODE_READER_E2E_OUT, log.join('\n') + '\n');
  if (log.some((x) => x.startsWith('FAIL'))) throw new Error(log.join('\n'));
};
