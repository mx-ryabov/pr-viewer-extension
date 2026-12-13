import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMarkdown, diffBlocks, htmlWordDiff, MdDiffRenderer, splitBlocks } from '../src/webview/mdDiff';

const md = createMarkdown();

test('splitBlocks splits list items and keeps front matter separate', () => {
  const src = '---\ntitle: x\n---\n# Title\n\nPara one.\n\n- a\n- b\n\n1. one\n2. two\n\n```js\nlet x = 1;\n```\n';
  const blocks = splitBlocks(md, src);
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ['frontmatter', 'h1', 'paragraph', 'li-ul', 'li-ul', 'li-ol', 'li-ol', 'code'],
  );
  assert.equal(blocks[0].code, 'title: x');
  assert.equal(blocks[6].order, 2);
  assert.equal(blocks[7].lang, 'js');
  assert.equal(blocks[7].code, 'let x = 1;');
});

test('splitBlocks handles CRLF', () => {
  const blocks = splitBlocks(md, '# A\r\n\r\ntext\r\n');
  assert.deepEqual(
    blocks.map((b) => b.src),
    ['# A', 'text'],
  );
});

test('diffBlocks marks modified, added and removed blocks', () => {
  const oldB = splitBlocks(md, '# Title\n\nThe quick brown fox jumps.\n\nGone paragraph here.\n\n- a\n- b\n');
  const newB = splitBlocks(md, '# Title\n\nThe quick red fox jumps.\n\n- a\n- b\n- c\n');
  const ops = diffBlocks(oldB, newB).map((e) => `${e.op}:${e.block.kind}`);
  assert.deepEqual(ops, ['equal:h1', 'modified:paragraph', 'removed:paragraph', 'equal:li-ul', 'equal:li-ul', 'added:li-ul']);
});

test('htmlWordDiff keeps new tags and marks words', () => {
  const out = htmlWordDiff('<p>The <strong>quick</strong> brown fox</p>', '<p>The <strong>quick</strong> red fox</p>');
  assert.equal(out, '<p>The <strong>quick</strong> <del>brown</del><ins>red</ins> fox</p>');
});

test('htmlWordDiff does not split entities', () => {
  const out = htmlWordDiff('<p>a &lt; b</p>', '<p>a &gt; b</p>');
  assert.equal(out, '<p>a <del>&lt;</del><ins>&gt;</ins> b</p>');
});

test('renderer groups list items and numbers ordered items', () => {
  const r = new MdDiffRenderer(md);
  const { html, changes } = r.render('1. one\n2. two\n3. three\n', '1. one\n2. two\n3. extra\n4. three\n');
  assert.equal(changes, 1);
  assert.match(html, /^<ol class="md-list">/);
  assert.equal((html.match(/<ol/g) ?? []).length, 1);
  assert.match(html, /<li class="md-block md-change md-added" data-md-side="new" data-md-start="3" data-md-end="3" value="3">extra<\/li>/);
  assert.match(html, /<li class="md-block" data-md-side="new" data-md-start="4" data-md-end="4" value="4">three<\/li>/);
});

test('blocks carry 1-based source line ranges; removed blocks use the old side', () => {
  const r = new MdDiffRenderer(md);
  const oldSrc = '---\ntitle: x\n---\n# Title\n\nGone para\nsecond line\n\n- a\n- b\n';
  const newSrc = '---\ntitle: x\n---\n# Title\n\n- a\n- b\n  continued\n\n```js\nx\n```\n';
  assert.deepEqual(
    splitBlocks(md, newSrc).map((b) => [b.kind, b.start, b.end]),
    [['frontmatter', 1, 3], ['h1', 4, 4], ['li-ul', 6, 6], ['li-ul', 7, 8], ['code', 10, 12]],
  );
  const { html } = r.render(oldSrc, newSrc);
  assert.match(html, /<div class="md-block md-change md-removed" data-md-side="old" data-md-start="6" data-md-end="7">/);
  assert.match(html, /<div class="md-block" data-md-side="new" data-md-start="4" data-md-end="4"><h1>/);
  assert.match(html, /data-md-side="new" data-md-start="7" data-md-end="8"/);
});

test('renderer shows a line diff for changed code blocks', () => {
  const r = new MdDiffRenderer(md);
  const { html } = r.render('```js\nlet a = 1;\nlet b = 2;\n```\n', '```js\nlet a = 1;\nlet b = 3;\n```\n');
  assert.match(html, /md-modified/);
  assert.match(html, /code-del"><span class="code-sign">-<\/span>let b = 2;/);
  assert.match(html, /code-ins"><span class="code-sign">\+<\/span>let b = 3;/);
});

test('renderer resolves reference links defined elsewhere in the document', () => {
  const r = new MdDiffRenderer(md);
  const { html } = r.render('See [docs][d].\n\n[d]: https://example.com\n', 'See the [docs][d].\n\n[d]: https://example.com\n');
  assert.match(html, /<a href="https:\/\/example.com">docs<\/a>/);
});

test('renderer escapes raw HTML in markdown', () => {
  const r = new MdDiffRenderer(md);
  const { html } = r.render('', '<script>alert(1)</script>\n');
  assert.ok(!html.includes('<script>'));
});
