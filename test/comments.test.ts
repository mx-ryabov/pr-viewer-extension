import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatComments } from '../src/shared/comments';
import type { ReviewComment } from '../src/shared/protocol';

const TIP = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function c(over: Partial<ReviewComment>): ReviewComment {
  return {
    id: 'x',
    filePath: 'src/a.ts',
    path: 'src/a.ts',
    side: 'new',
    line: 1,
    rev: TIP,
    lineText: 'const a = 1;',
    text: 'comment',
    created: '2026-01-01T00:00:00Z',
    ...over,
  };
}

test('formats path:line, quoted code and the comment, sorted by path then line', () => {
  const text = formatComments(
    [
      c({ filePath: 'src/b.ts', path: 'src/b.ts', line: 3, text: 'second file' }),
      c({ line: 20, text: 'later line', lineText: '  return x;  ' }),
      c({ line: 4, text: 'first\nspans two lines\n' }),
    ],
    TIP,
  );
  assert.equal(
    text,
    [
      'src/a.ts:4\n> const a = 1;\nfirst\nspans two lines',
      'src/a.ts:20\n> return x;\nlater line',
      'src/b.ts:3\n> const a = 1;\nsecond file',
    ].join('\n\n'),
  );
});

test('marks removed lines, older commits and empty lines', () => {
  const text = formatComments(
    [
      c({ side: 'old', path: 'src/old-name.ts', line: 7, rev: 'bbbbbbbbbb', text: 'why removed?' }),
      c({ line: 9, rev: 'cccccccccccc', lineText: '', text: 'blank' }),
    ],
    TIP,
  );
  assert.equal(text, 'src/old-name.ts:7 (removed line)\n> const a = 1;\nwhy removed?\n\nsrc/a.ts:9 (in commit ccccccc)\n> (empty line)\nblank');
});

test('Markdown block comments give a line range and quote the block source', () => {
  const text = formatComments(
    [
      c({ filePath: 'README.md', path: 'README.md', line: 10, endLine: 12, lineText: '- item one\n  continued\n\n', text: 'clarify' }),
      c({ filePath: 'README.md', path: 'README.md', line: 3, endLine: 13, lineText: Array.from({ length: 11 }, (_, i) => `l${i}`).join('\n'), text: 'long' }),
      c({ filePath: 'README.md', path: 'README.md', side: 'old', line: 20, endLine: 21, lineText: 'Gone\nparagraph', text: 'why?' }),
    ],
    TIP,
  );
  assert.equal(
    text,
    [
      'README.md:3-13\n> l0\n> l1\n> l2\n> l3\n> l4\n> l5\n> l6\n> l7\n> …\nlong',
      'README.md:10-12\n> - item one\n>   continued\nclarify',
      'README.md:20-21 (removed)\n> Gone\n> paragraph\nwhy?',
    ].join('\n\n'),
  );
});

test('no comments gives an empty string', () => {
  assert.equal(formatComments([], TIP), '');
});
