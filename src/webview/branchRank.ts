import type { BranchInfo } from '../shared/protocol';

export const RECENT_BRANCHES = 10;
export const MAX_BRANCH_RESULTS = 50;

/** How well a branch name matches a lower-case query. Lower is better; undefined means no match. */
function score(name: string, q: string): number | undefined {
  const n = name.toLowerCase();
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  const at = n.indexOf(q);
  if (at > 0 && /[/\-_.]/.test(n[at - 1])) return 2;
  // A later occurrence can still start a name segment ("feat/fix-x" for "x").
  if (at > 0 && n.split(/[/\-_.]/).some((part) => part.startsWith(q))) return 2;
  if (at >= 0) return 3;
  // Characters in order, for example "frd" for "feature/reader".
  let i = 0;
  for (const ch of n) if (ch === q[i]) i++;
  return i === q.length ? 4 : undefined;
}

/**
 * Branches for the picker list. An empty query gives the most recently updated branches;
 * otherwise matches ranked by match quality, then by recency.
 */
export function rankBranches(branches: readonly BranchInfo[], query: string, limit?: number): BranchInfo[] {
  const byDate = [...branches].sort((a, b) => (b.date ?? 0) - (a.date ?? 0));
  const q = query.trim().toLowerCase();
  if (!q) return byDate.slice(0, limit ?? RECENT_BRANCHES);
  const scored: { b: BranchInfo; s: number; i: number }[] = [];
  byDate.forEach((b, i) => {
    const s = score(b.name, q);
    if (s !== undefined) scored.push({ b, s, i });
  });
  scored.sort((x, y) => x.s - y.s || x.i - y.i);
  return scored.slice(0, limit ?? MAX_BRANCH_RESULTS).map((x) => x.b);
}

/** "5 min ago", "3 days ago". `date` and `now` are Unix seconds. */
export function relativeTime(date: number, now = Date.now() / 1000): string {
  const s = Math.max(0, now - date);
  const units: [number, string][] = [
    [365 * 86400, 'year'],
    [30 * 86400, 'month'],
    [7 * 86400, 'week'],
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'min'],
  ];
  for (const [size, name] of units) {
    const n = Math.floor(s / size);
    if (n >= 1) return `${n} ${name}${n === 1 || name === 'min' ? '' : 's'} ago`;
  }
  return 'just now';
}
