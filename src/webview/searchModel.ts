import type { DiffFile } from 'diff2html/lib/types';

export type SearchSide = 'old' | 'new';

/** One occurrence of the query in a diff line. */
export interface SearchMatch {
  path: string;
  side: SearchSide;
  line: number;
  /** Index of this occurrence within its line (0 = first). */
  nth: number;
}

export interface SearchFile {
  path: string;
  diff?: DiffFile;
}

/** Start offsets of the non-overlapping occurrences of `query` in `text`. */
export function findInText(text: string, query: string, matchCase: boolean): number[] {
  if (!query) return [];
  const hay = matchCase ? text : text.toLowerCase();
  const needle = matchCase ? query : query.toLowerCase();
  const out: number[] = [];
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) out.push(at);
  return out;
}

/**
 * Every occurrence of the query in the parsed diffs, in file order and then line order.
 * Works on the diff data, so files that are collapsed or not rendered yet still count.
 * A context line is counted once, on the new side (split view shows it on both sides).
 */
export function findMatches(files: readonly SearchFile[], query: string, matchCase: boolean): SearchMatch[] {
  const out: SearchMatch[] = [];
  if (!query) return out;
  for (const f of files) {
    for (const block of f.diff?.blocks ?? []) {
      for (const l of block.lines) {
        // diff2html keeps the "+", "-" or " " prefix in content.
        const hits = findInText(l.content.slice(1), query, matchCase);
        if (!hits.length) continue;
        const side: SearchSide = l.type === 'delete' ? 'old' : 'new';
        const line = side === 'old' ? l.oldNumber : l.newNumber;
        if (!line) continue;
        hits.forEach((_, nth) => out.push({ path: f.path, side, line, nth }));
      }
    }
  }
  return out;
}

export const matchKey = (m: SearchMatch) => `${m.path}\u0000${m.side}\u0000${m.line}\u0000${m.nth}`;
