import { diffLines } from 'diff';

const normalize = (s: string) => s.replace(/\r\n/g, '\n');

/**
 * Map a 1-based line number in `fromText` to the matching line in `toText`.
 * Returns undefined when the line was changed or removed in `toText`.
 */
export function mapLine(fromText: string, toText: string, line: number): number | undefined {
  const a = normalize(fromText);
  const b = normalize(toText);
  if (a === b) return line;
  let fromLine = 1;
  let toLine = 1;
  for (const ch of diffLines(a, b)) {
    const count = ch.count ?? ch.value.split('\n').length - (ch.value.endsWith('\n') ? 1 : 0);
    if (ch.added) {
      toLine += count;
    } else if (ch.removed) {
      if (line >= fromLine && line < fromLine + count) return undefined;
      fromLine += count;
    } else {
      if (line >= fromLine && line < fromLine + count) return toLine + (line - fromLine);
      fromLine += count;
      toLine += count;
    }
  }
  return undefined;
}
