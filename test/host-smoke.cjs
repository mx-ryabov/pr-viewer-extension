// Smoke test for dist/extension.js with a stubbed "vscode" module.
// Usage: node test/host-smoke.cjs <repo>
const Module = require('node:module');
const assert = require('node:assert/strict');
const repo = process.argv[2];

const commands = {};
const posted = [];
let onMessage;
let clipboard = '';
let warningAnswer;
const state = new Map();
const vscode = {
  Uri: {
    file: (p) => ({ fsPath: p, scheme: 'file', toString: () => p }),
    joinPath: (u, ...p) => ({ fsPath: [u.fsPath, ...p].join('/'), scheme: 'file' }),
    from: (x) => x,
  },
  ViewColumn: { Active: -1, Beside: -2 },
  ThemeIcon: class {},
  workspace: {
    workspaceFolders: [{ uri: { fsPath: repo } }],
    registerTextDocumentContentProvider: () => ({ dispose() {} }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
    getConfiguration: () => ({ get: (_k, d) => d }),
  },
  window: {
    activeTextEditor: undefined,
    showErrorMessage: (m) => console.error('error:', m),
    showWarningMessage: async (m) => (console.warn('warn:', m), warningAnswer),
    showInformationMessage: async () => undefined,
    createWebviewPanel: () => ({
      webview: {
        cspSource: 'vscode-resource:',
        asWebviewUri: (u) => u.fsPath,
        postMessage: async (m) => posted.push(m),
        onDidReceiveMessage: (fn) => {
          onMessage = fn;
          return { dispose() {} };
        },
        set html(v) {
          this._html = v;
        },
      },
      active: true,
      onDidDispose: () => ({ dispose() {} }),
      reveal() {},
    }),
  },
  env: { clipboard: { writeText: async (t) => void (clipboard = t) } },
  commands: { registerCommand: (id, fn) => ((commands[id] = fn), { dispose() {} }) },
};

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return vscode;
  return origLoad.call(this, request, ...rest);
};

(async () => {
  const ext = require('../dist/extension.js');
  const ctx = {
    subscriptions: [],
    extensionUri: { fsPath: __dirname + '/..' },
    workspaceState: { get: (k) => state.get(k), update: async (k, v) => state.set(k, v) },
  };
  ext.activate(ctx);
  await commands['codeReader.open']();
  assert.ok(onMessage, 'webview message handler registered');
  await onMessage({ type: 'ready' });
  const init = posted.find((m) => m.type === 'init');
  const cmp = posted.find((m) => m.type === 'comparison');
  assert.ok(init, 'init posted');
  assert.equal(init.selection.target, 'feature/reader');
  assert.equal(init.selection.base, 'main');
  assert.ok(cmp, `comparison posted (got ${posted.map((m) => m.type)})`);
  assert.equal(cmp.result.files.length, 48);

  const commit = cmp.result.commits.find((c) => c.subject === 'Update README');
  posted.length = 0;
  await onMessage({ type: 'select', selection: { ...init.selection, commit: commit.sha } });
  const one = posted.find((m) => m.type === 'comparison');
  assert.deepEqual(one.result.files.map((f) => f.path), ['README.md']);

  posted.length = 0;
  await onMessage({ type: 'fileContents', requestId: 7, fromRev: one.result.fromRev, toRev: one.result.toRev, path: 'README.md' });
  const fc = posted.find((m) => m.type === 'fileContents');
  assert.equal(fc.requestId, 7);
  assert.match(fc.oldText, /works with Markdown diffs/);
  assert.match(fc.newText, /renders Markdown diffs nicely/);

  await onMessage({ type: 'setViewed', key: 'k', path: 'README.md@x', viewed: true });
  assert.deepEqual(state.get('k'), ['README.md@x']);

  // Review comments: save, survive a re-compare, delete, copy, clear.
  const key = `comments:${repo}:main:feature/reader`;
  const comment = { id: 'c1', filePath: 'src/utils/math.ts', path: 'src/utils/math.ts', side: 'new', line: 5, rev: cmp.result.toRev, lineText: 'x', text: 'first', created: '2026-01-01T00:00:00Z' };
  await onMessage({ type: 'select', selection: init.selection });
  await onMessage({ type: 'saveComment', comment });
  await onMessage({ type: 'saveComment', comment: { ...comment, text: 'edited' } });
  await onMessage({ type: 'saveComment', comment: { ...comment, id: 'c2', line: 6 } });
  assert.deepEqual(state.get(key).map((c) => [c.id, c.text]), [['c1', 'edited'], ['c2', 'first']]);
  posted.length = 0;
  await onMessage({ type: 'select', selection: init.selection });
  assert.equal(posted.find((m) => m.type === 'comparison').comments.length, 2, 'comments sent with the comparison');
  await onMessage({ type: 'deleteComment', id: 'c2' });
  assert.deepEqual(state.get(key).map((c) => c.id), ['c1']);
  await onMessage({ type: 'copyComments', text: 'src/utils/math.ts:5\n> x\nedited', count: 1 });
  assert.equal(clipboard, 'src/utils/math.ts:5\n> x\nedited');
  warningAnswer = undefined; // user cancels the modal
  await onMessage({ type: 'clearComments' });
  assert.equal(state.get(key).length, 1);
  warningAnswer = 'Delete';
  posted.length = 0;
  await onMessage({ type: 'clearComments' });
  assert.equal(state.get(key).length, 0);
  assert.deepEqual(posted.find((m) => m.type === 'comments'), { type: 'comments', comments: [] });
  await commands['codeReader.addComment']({ root: repo, commentFile: 'src/utils/math.ts', commentSide: 'new', commentLine: '5' });
  assert.deepEqual(posted.at(-1), { type: 'startComment', filePath: 'src/utils/math.ts', side: 'new', line: 5 });
  await commands['codeReader.addComment']({ root: repo, commentFile: 'src/utils/math.ts', commentSide: 'new', commentLine: '5', commentEndLine: '7' });
  assert.deepEqual(posted.at(-1), { type: 'startComment', filePath: 'src/utils/math.ts', side: 'new', line: 5, endLine: 7 });
  // Ctrl+F keybinding: the command opens the search bar in the active reader panel.
  posted.length = 0;
  await commands['codeReader.find']();
  assert.ok(posted.some((m) => m.type === 'openSearch'), 'openSearch posted');

  console.log('host smoke test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
