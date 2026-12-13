import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'diff2html';
import { findInText, findMatches } from '../src/webview/searchModel';
import { rankBranches, relativeTime } from '../src/webview/branchRank';
import type { BranchInfo } from '../src/shared/protocol';

const patch = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,4 @@
 const value = 1;
-let total = value + value;
+let sum = value + value;
 export { value };
diff --git a/b.md b/b.md
index 3333333..4444444 100644
--- a/b.md
+++ b/b.md
@@ -1,2 +1,3 @@
 # Title
+Some Value here
 end
`;

const files = parse(patch).map((d) => ({ path: d.newName, diff: d }));

test('findInText finds non-overlapping occurrences', () => {
  assert.deepEqual(findInText('aaaa', 'aa', true), [0, 2]);
  assert.deepEqual(findInText('Value value', 'value', false), [0, 6]);
  assert.deepEqual(findInText('Value value', 'value', true), [6]);
  assert.deepEqual(findInText('abc', '', false), []);
});

test('findMatches walks files in order and anchors lines on the right side', () => {
  const m = findMatches(files, 'value', false);
  assert.deepEqual(
    m.map((x) => `${x.path}:${x.side}:${x.line}#${x.nth}`),
    [
      'src/a.ts:new:1#0', // context line: counted once, on the new side
      'src/a.ts:old:2#0', // removed line
      'src/a.ts:old:2#1',
      'src/a.ts:new:2#0', // added line
      'src/a.ts:new:2#1',
      'src/a.ts:new:3#0',
      'b.md:new:2#0',
    ],
  );
});

test('findMatches ignores the diff prefix and respects match case', () => {
  assert.equal(findMatches(files, '-let', false).length, 0);
  assert.equal(findMatches(files, '+let', false).length, 0);
  assert.deepEqual(
    findMatches(files, 'Value', true).map((x) => x.path),
    ['b.md'],
  );
  assert.equal(findMatches(files, '', false).length, 0);
});

const day = 86400;
const now = 1_800_000_000;
const branches: BranchInfo[] = [
  { name: 'old-thing', remote: false, date: now - 400 * day },
  { name: 'main', remote: false, date: now - 2 * day },
  { name: 'feature/reader', remote: false, date: now - 3600 },
  { name: 'origin/main', remote: true, date: now - 2 * day },
  { name: 'origin/feature/reader', remote: true, date: now - 7200 },
  { name: 'fix/main-crash', remote: false, date: now - 10 * day },
  ...Array.from({ length: 12 }, (_, i) => ({ name: `topic-${i}`, remote: false, date: now - (20 + i) * day })),
];

test('rankBranches with an empty query gives the 10 most recently updated', () => {
  const r = rankBranches(branches, '');
  assert.equal(r.length, 10);
  assert.deepEqual(
    r.slice(0, 4).map((b) => b.name),
    ['feature/reader', 'origin/feature/reader', 'main', 'origin/main'],
  );
  assert.ok(!r.some((b) => b.name === 'old-thing'));
});

test('rankBranches ranks exact, prefix, segment, substring, then fuzzy matches', () => {
  assert.deepEqual(
    rankBranches(branches, 'main').map((b) => b.name),
    ['main', 'origin/main', 'fix/main-crash'],
  );
  assert.deepEqual(
    rankBranches(branches, 'READER').map((b) => b.name),
    ['feature/reader', 'origin/feature/reader'],
  );
  assert.deepEqual(
    rankBranches(branches, 'frdr').map((b) => b.name),
    ['feature/reader', 'origin/feature/reader'],
  );
  assert.equal(rankBranches(branches, 'topic').length, 12);
  assert.equal(rankBranches(branches, 'zzz').length, 0);
});

test('relativeTime', () => {
  assert.equal(relativeTime(now - 30, now), 'just now');
  assert.equal(relativeTime(now - 5 * 60, now), '5 min ago');
  assert.equal(relativeTime(now - 3600, now), '1 hour ago');
  assert.equal(relativeTime(now - 3 * day, now), '3 days ago');
  assert.equal(relativeTime(now - 400 * day, now), '1 year ago');
});
