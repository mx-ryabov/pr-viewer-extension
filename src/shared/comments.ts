// Formats review comments as plain text for the clipboard (meant to be pasted into an AI chat).
import type { ReviewComment } from './protocol';

/** Longest quote of a Markdown block, in lines. Longer blocks are cut with "> …". Selected code is never cut. */
const MAX_BLOCK_QUOTE_LINES = 8;

export function sortComments(comments: readonly ReviewComment[]): ReviewComment[] {
  return [...comments].sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line || a.created.localeCompare(b.created),
  );
}

function quote(text: string, max = Infinity): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trimEnd());
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length === 0) return '> (empty line)';
  if (lines.length === 1) return `> ${lines[0].trim()}`;
  const shown = lines.slice(0, max).map((l) => (l ? `> ${l}` : '>'));
  if (lines.length > max) shown.push('> …');
  return shown.join('\n');
}

/**
 * One block per comment, separated by a blank line:
 *
 *   src/utils/math.ts:12
 *   > return a * b;
 *   The comment text (can span lines).
 *
 * Several selected lines give a line range ("src/a.ts:10-14") and quote all of them; when removed and
 * added lines are mixed, each quoted line starts with "-", "+" or a space.
 * A rendered Markdown block gives its line range and quotes its source (at most 8 lines).
 * Removed lines get "(removed line)" / "(removed)" because their numbers refer to the base version.
 * Lines on the new side of an older commit (single-commit view) get "(in commit abc1234)".
 */
export function formatComments(comments: readonly ReviewComment[], targetSha: string): string {
  return sortComments(comments)
    .map((c) => {
      const range = c.endLine && c.endLine > c.line;
      const notes: string[] = [];
      if (c.side === 'old') notes.push(range ? 'removed' : 'removed line');
      else if (targetSha && c.rev !== targetSha) notes.push(`in commit ${c.rev.slice(0, 7)}`);
      const head = `${c.path}:${c.line}${range ? `-${c.endLine}` : ''}${notes.length ? ` (${notes.join(', ')})` : ''}`;
      return `${head}\n${quote(c.lineText, c.block ? MAX_BLOCK_QUOTE_LINES : Infinity)}\n${c.text.trim()}`;
    })
    .join('\n\n');
}
