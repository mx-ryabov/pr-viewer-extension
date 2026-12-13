import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'diff2html';
import { expandDiff, splitLines } from '../src/webview/expand';
import { createMarkdown, diffBlocks, expandGap, mdVisibility, MdDiffRenderer, splitBlocks, type GapExpansion } from '../src/webview/mdDiff';

// 30-line file; line 10 and line 25 changed, 2 context lines per hunk.
const oldLines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
const newLines = oldLines.map((l, i) => (i === 9 ? 'line 10 changed' : i === 24 ? 'line 25 changed' : l));
const patch = `diff --git a/f.ts b/f.ts
index 1111111..2222222 100644
--- a/f.ts
+++ b/f.ts
@@ -8,5 +8,5 @@ function top
 line 8
 line 9
-line 10
+line 10 changed
 line 11
 line 12
@@ -23,5 +23,5 @@
 line 23
 line 24
-line 25
+line 25 changed
 line 26
 line 27
`;
const df = parse(patch)[0];
const nums = (d: ReturnType<typeof expandDiff>) => d.diff.blocks.map((b) => b.lines.map((l) => l.newNumber ?? `-${l.oldNumber}`).join(','));

test('splitLines drops the empty line after a trailing newline', () => {
  assert.deepEqual(splitLines('a\r\nb\n'), ['a', 'b']);
  assert.deepEqual(splitLines(''), []);
});

test('expandDiff without contents keeps the hunks and knows the inner gap sizes', () => {
  const r = expandDiff(df, undefined, new Map());
  assert.equal(r.diff.blocks.length, 2);
  assert.deepEqual(
    r.gaps.map((g) => [g.index, g.remaining, g.canDown, g.canUp]),
    [
      [0, 7, false, true],
      [1, 10, true, true],
    ],
  );
  assert.equal(r.trailing.remaining, undefined);
});

test('expandDiff adds lines below and above, with matching old and new numbers', () => {
  const x = new Map<number, GapExpansion>([
    [0, { down: 0, up: 3 }],
    [1, { down: 2, up: 1 }],
    [2, { down: 5, up: 0 }],
  ]);
  const r = expandDiff(df, newLines, x);
  assert.deepEqual(nums(r), ['5,6,7,8,9,-10,10,11,12,13,14', '22,23,24,-25,25,26,27,28,29,30']);
  assert.equal(r.diff.blocks[0].header, '@@ -5,10 +5,10 @@');
  assert.equal(r.diff.blocks[0].lines[0].content, ' line 5');
  assert.deepEqual(
    r.gaps.map((g) => g.remaining),
    [4, 7],
  );
  assert.equal(r.trailing.remaining, 0);
});

test('expandDiff merges hunks when the gap between them is fully shown', () => {
  const r = expandDiff(df, newLines, new Map([[1, { down: Infinity, up: Infinity }]]));
  assert.equal(r.diff.blocks.length, 1);
  assert.equal(r.diff.blocks[0].lines.length, 22);
  assert.equal(r.diff.blocks[0].header, '@@ -8,20 +8,20 @@ function top');
  assert.deepEqual(
    r.gaps.map((g) => g.index),
    [0],
  );
});

const md = createMarkdown();
const para = (n: number) => Array.from({ length: n }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n') + '\n';
const oldMd = para(12);
const newMd = oldMd.replace('Paragraph 6.', 'Paragraph six.');
const entries = diffBlocks(splitBlocks(md, oldMd), splitBlocks(md, newMd));

test('mdVisibility shows unchanged blocks within the context lines of a change', () => {
  // Paragraph k sits on line 2k-1; the change is on line 11.
  const { visible, gaps } = mdVisibility(entries, { lines: 5, expand: new Map() });
  const shown = entries.filter((_, i) => visible[i]).map((e) => e.block.start);
  assert.deepEqual(shown, [7, 9, 11, 13, 15]);
  assert.deepEqual(
    gaps.map((g) => [g.key, g.lines, g.canDown, g.canUp]),
    [
      ['top', 5, false, true],
      [String(entries.findIndex((e) => e.op !== 'equal')), 7, true, false],
    ],
  );
});

test('expandGap reveals at least one more block per click', () => {
  const ctx = { lines: 1, expand: new Map<string, GapExpansion>() };
  assert.equal(mdVisibility(entries, ctx).visible.filter(Boolean).length, 1);
  const up = expandGap(entries, ctx, 'top', 'up');
  assert.deepEqual(up, { down: 0, up: 5 });
  const after = mdVisibility(entries, { ...ctx, expand: new Map([['top', up]]) });
  assert.equal(after.visible.filter(Boolean).length, 4);
});

test('render with context replaces far unchanged blocks with gap bars', () => {
  const r = new MdDiffRenderer(md).render(oldMd, newMd, { lines: 2, expand: new Map() });
  assert.equal((r.html.match(/class="md-gap"/g) ?? []).length, 2);
  assert.match(r.html, /data-gap="top"/);
  assert.doesNotMatch(r.html, /Paragraph 1\./);
  assert.match(r.html, /Paragraph 5\./);
  const all = new MdDiffRenderer(md).render(oldMd, newMd);
  assert.match(all.html, /Paragraph 1\./);
  assert.doesNotMatch(all.html, /md-gap/);
});

test('mdVisibility keeps pinned (commented) blocks visible', () => {
  const ctx = { lines: 1, expand: new Map<string, GapExpansion>(), pinned: [[3, 3]] as [number, number][] };
  const { visible, gaps } = mdVisibility(entries, ctx);
  assert.deepEqual(
    entries.filter((_, i) => visible[i]).map((e) => e.block.start),
    [3, 11],
  );
  assert.equal(gaps.length, 3);
});
