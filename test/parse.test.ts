import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBranches, parseLog, parseNameStatusZ, parseNumStatZ, pickDefaultBase, mergeFileInfo, LOG_FORMAT } from '../src/git/parse';
import { buildTree, flattenTree } from '../src/webview/tree';
import type { ChangedFile } from '../src/shared/protocol';

test('parseNameStatusZ handles renames, spaces and unicode', () => {
  const out = 'M\0src/a.ts\0R087\0old name.txt\0new name.txt\0A\0docs/ünï code.md\0D\0gone.md\0';
  assert.deepEqual(parseNameStatusZ(out), [
    { status: 'M', path: 'src/a.ts' },
    { status: 'R', oldPath: 'old name.txt', path: 'new name.txt' },
    { status: 'A', path: 'docs/ünï code.md' },
    { status: 'D', path: 'gone.md' },
  ]);
});

test('parseNumStatZ handles binary and renames', () => {
  const out = '3\t1\tsrc/a.ts\0-\t-\tlogo.png\0' + '0\t0\t\0old name.txt\0new name.txt\0';
  assert.deepEqual(parseNumStatZ(out), [
    { path: 'src/a.ts', additions: 3, deletions: 1, binary: false },
    { path: 'logo.png', additions: 0, deletions: 0, binary: true },
    { path: 'new name.txt', oldPath: 'old name.txt', additions: 0, deletions: 0, binary: false },
  ]);
});

test('mergeFileInfo joins counts by path', () => {
  const merged = mergeFileInfo(parseNameStatusZ('M\0a\0A\0b.png\0'), parseNumStatZ('2\t0\ta\0-\t-\tb.png\0'));
  assert.equal(merged[0].additions, 2);
  assert.equal(merged[1].binary, true);
});

test('parseLog splits records', () => {
  assert.ok(LOG_FORMAT.includes('%x1e'));
  const out = 'aaa\x1fa\x1fp1 p2\x1fAnn\x1f2026-01-01T00:00:00Z\x1fMerge x\x1e\nbbb\x1fb\x1f\x1fBob\x1f2026-01-02T00:00:00Z\x1fRoot\x1e\n';
  const log = parseLog(out);
  assert.equal(log.length, 2);
  assert.deepEqual(log[0].parents, ['p1', 'p2']);
  assert.deepEqual(log[1].parents, []);
  assert.equal(log[1].subject, 'Root');
});

test('parseBranches skips remote HEAD', () => {
  const b = parseBranches('refs/heads/main\nrefs/heads/feature/x\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/main\n');
  assert.deepEqual(b, [
    { name: 'main', remote: false },
    { name: 'feature/x', remote: false },
    { name: 'origin/main', remote: true },
  ]);
});

test('parseBranches reads the committer date after a tab', () => {
  const b = parseBranches('refs/heads/main\t1700000000\nrefs/remotes/origin/HEAD\t1700000000\nrefs/remotes/origin/x\t1600000000\n');
  assert.deepEqual(b, [
    { name: 'main', remote: false, date: 1700000000 },
    { name: 'origin/x', remote: true, date: 1600000000 },
  ]);
});

test('pickDefaultBase prefers origin HEAD, then main', () => {
  const b = parseBranches('refs/heads/main\nrefs/heads/feat\nrefs/remotes/origin/develop\n');
  assert.equal(pickDefaultBase(b, 'origin/develop', 'feat'), 'origin/develop');
  assert.equal(pickDefaultBase(b, undefined, 'feat'), 'main');
  assert.equal(pickDefaultBase(b, undefined, 'main'), 'origin/develop');
});

test('buildTree compresses single-child folders and sorts folders first', () => {
  const f = (path: string): ChangedFile => ({ path, status: 'M', additions: 0, deletions: 0, binary: false });
  const tree = buildTree([f('src/utils/deep/x.ts'), f('README.md'), f('src/index.ts'), f('a/b/c/d.ts')]);
  assert.deepEqual(
    tree.map((n) => n.name),
    ['a/b/c', 'src', 'README.md'],
  );
  const src = tree[1];
  assert.ok(src.kind === 'folder');
  assert.deepEqual(
    src.children.map((n) => n.name),
    ['utils/deep', 'index.ts'],
  );
  assert.deepEqual(
    flattenTree(tree).map((x) => x.path),
    ['a/b/c/d.ts', 'src/utils/deep/x.ts', 'src/index.ts', 'README.md'],
  );
});
