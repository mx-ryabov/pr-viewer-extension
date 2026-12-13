import type { DiffBlock, DiffFile, DiffLine } from 'diff2html/lib/types';
import type { GapExpansion } from './mdDiff';

/** The unchanged lines between two hunks (or before the first / after the last one). */
export interface CodeGap {
  /** 0 = before the first hunk of the patch, k = before hunk k, hunks.length = after the last hunk. */
  index: number;
  /** Hidden lines left. Undefined for the gap after the last hunk until the file contents are known. */
  remaining: number | undefined;
  /** A hunk above can grow down / a hunk below can grow up. */
  canDown: boolean;
  canUp: boolean;
}

export interface ExpandedDiff {
  diff: DiffFile;
  /** For each block of `diff`: the gap shown in its header row. */
  gaps: CodeGap[];
  trailing: CodeGap;
}

interface Bounds {
  oldFirst: number;
  oldLast: number;
  newFirst: number;
  newLast: number;
}

function bounds(b: DiffBlock): Bounds {
  const oldCount = b.lines.filter((l) => l.type !== 'insert').length;
  const newCount = b.lines.filter((l) => l.type !== 'delete').length;
  // A side with 0 lines is positioned after its start line ("@@ -5,0 +6,2 @@").
  const oldFirst = oldCount ? b.oldStartLine : b.oldStartLine + 1;
  const newFirst = newCount ? b.newStartLine : b.newStartLine + 1;
  return { oldFirst, oldLast: oldFirst + oldCount - 1, newFirst, newLast: newFirst + newCount - 1 };
}

function contextLines(newLines: readonly string[], oldFirst: number, newFirst: number, count: number): DiffLine[] {
  const out: DiffLine[] = [];
  for (let k = 0; k < count; k++) {
    out.push({ type: 'context' as DiffLine['type'], oldNumber: oldFirst + k, newNumber: newFirst + k, content: ` ${newLines[newFirst + k - 1] ?? ''}` } as DiffLine);
  }
  return out;
}

/** The gap (see CodeGap.index) that hides a new-side line, or undefined when a hunk shows it. */
export function gapOfLine(df: DiffFile, line: number): number | undefined {
  const b = df.blocks.map(bounds);
  for (let i = 0; i < b.length; i++) {
    if (line < b[i].newFirst) return i;
    if (line <= b[i].newLast) return undefined;
  }
  return b.length;
}

/** Split file contents into lines like git does (no empty last line for a trailing newline). */
export function splitLines(text: string): string[] {
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Add unchanged lines from the new file to the hunks of a parsed diff, for "expand" buttons.
 * Unchanged lines are the same in both versions, so the text comes from the new file and the old
 * line numbers follow from the hunk positions. Hunks whose gap is fully shown are merged.
 * Without `newLines` the diff comes back unchanged, with the gap sizes the patch alone gives.
 */
export function expandDiff(df: DiffFile, newLines: readonly string[] | undefined, expand: ReadonlyMap<number, GapExpansion>): ExpandedDiff {
  const blocks = df.blocks;
  const n = blocks.length;
  const b = blocks.map(bounds);
  const size = (i: number): number | undefined => {
    const prevNew = i > 0 ? b[i - 1].newLast : 0;
    if (i < n) return b[i].newFirst - prevNew - 1;
    return newLines ? Math.max(0, newLines.length - prevNew) : undefined;
  };
  const take = (i: number) => {
    const total = size(i);
    const x = expand.get(i) ?? { down: 0, up: 0 };
    if (!newLines || total === undefined) return { down: 0, up: 0, total };
    const down = i > 0 ? Math.min(x.down, total) : 0;
    const up = i < n ? Math.min(x.up, total - down) : 0;
    return { down, up, total };
  };
  const gapInfo = (i: number): CodeGap => {
    const t = take(i);
    return { index: i, remaining: t.total === undefined ? undefined : t.total - t.down - t.up, canDown: i > 0, canUp: i < n };
  };

  const out: DiffBlock[] = [];
  const gaps: CodeGap[] = [];
  let cur: { lines: DiffLine[]; header: string } | undefined;
  for (let i = 0; i < n; i++) {
    const t = take(i);
    const prev = i > 0 ? b[i - 1] : { oldLast: 0, newLast: 0 };
    const below = contextLines(newLines ?? [], prev.oldLast + 1, prev.newLast + 1, t.down);
    const above = contextLines(newLines ?? [], b[i].oldFirst - t.up, b[i].newFirst - t.up, t.up);
    if (cur && t.total !== undefined && t.down + t.up >= t.total) {
      cur.lines.push(...below, ...above, ...blocks[i].lines);
      continue;
    }
    if (cur) {
      cur.lines.push(...below);
      out.push(finish(cur));
    }
    // Keep the function name of the hunk header only when the hunk did not grow upwards.
    const suffix = t.up ? '' : (/^@@[^@]*@@(.*)$/.exec(blocks[i].header)?.[1] ?? '');
    cur = { lines: [...above, ...blocks[i].lines], header: suffix };
    gaps.push(gapInfo(i));
  }
  if (cur) {
    const t = take(n);
    const prev = b[n - 1];
    cur.lines.push(...contextLines(newLines ?? [], prev.oldLast + 1, prev.newLast + 1, t.down));
    out.push(finish(cur));
  }
  return { diff: { ...df, blocks: out }, gaps, trailing: gapInfo(n) };
}

function finish(c: { lines: DiffLine[]; header: string }): DiffBlock {
  const first = c.lines.find((l) => l.type !== 'insert')?.oldNumber;
  const firstNew = c.lines.find((l) => l.type !== 'delete')?.newNumber;
  const oldCount = c.lines.filter((l) => l.type !== 'insert').length;
  const newCount = c.lines.filter((l) => l.type !== 'delete').length;
  const oldStartLine = first ?? Math.max(0, (c.lines.find((l) => l.oldNumber)?.oldNumber ?? 1) - 1);
  const newStartLine = firstNew ?? 0;
  return {
    oldStartLine,
    newStartLine,
    header: `@@ -${oldStartLine},${oldCount} +${newStartLine},${newCount} @@${c.header}`,
    lines: c.lines,
  };
}
