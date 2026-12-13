import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapLine } from '../src/git/lineMap';

const from = 'a\nb\nc\nd\ne\n';

test('identical text maps directly, also across CRLF', () => {
  assert.equal(mapLine(from, from, 3), 3);
  assert.equal(mapLine(from, from.replace(/\n/g, '\r\n'), 4), 4);
});

test('lines after an insertion shift down', () => {
  const to = 'a\nNEW1\nNEW2\nb\nc\nd\ne\n';
  assert.equal(mapLine(from, to, 1), 1);
  assert.equal(mapLine(from, to, 2), 4);
  assert.equal(mapLine(from, to, 5), 7);
});

test('changed or removed lines do not map', () => {
  const to = 'a\nB!\nc\ne\n';
  assert.equal(mapLine(from, to, 2), undefined);
  assert.equal(mapLine(from, to, 4), undefined);
  assert.equal(mapLine(from, to, 3), 3);
  assert.equal(mapLine(from, to, 5), 4);
});

test('file without trailing newline', () => {
  assert.equal(mapLine('a\nb', 'x\na\nb', 2), 3);
});
