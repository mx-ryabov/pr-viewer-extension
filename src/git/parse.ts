// Pure parsers for git output. No I/O here so they are easy to unit test.

import type { BranchInfo, ChangedFile, CommitInfo, FileStatus } from '../shared/protocol';

/**
 * Parse `git diff --name-status -z -M` output.
 * Format: STATUS\0path\0 or, for R/C, STATUS\0old\0new\0. Status may carry a score (R087).
 */
export function parseNameStatusZ(out: string): Array<Pick<ChangedFile, 'path' | 'oldPath' | 'status'>> {
  const parts = out.split('\0');
  const result: Array<Pick<ChangedFile, 'path' | 'oldPath' | 'status'>> = [];
  let i = 0;
  while (i < parts.length) {
    const code = parts[i++];
    if (!code) continue;
    const status = code[0] as FileStatus;
    if (status === 'R' || status === 'C') {
      const oldPath = parts[i++];
      const path = parts[i++];
      result.push({ status, oldPath, path });
    } else {
      const path = parts[i++];
      result.push({ status, path });
    }
  }
  return result;
}

export interface NumStat {
  path: string;
  oldPath?: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

/**
 * Parse `git diff --numstat -z -M` output.
 * Normal: "add\tdel\tpath\0". Rename: "add\tdel\t\0old\0new\0". Binary uses "-" for counts.
 */
export function parseNumStatZ(out: string): NumStat[] {
  const parts = out.split('\0');
  const result: NumStat[] = [];
  let i = 0;
  while (i < parts.length) {
    const head = parts[i++];
    if (!head) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(head);
    if (!m) continue;
    const binary = m[1] === '-' || m[2] === '-';
    const additions = binary ? 0 : Number(m[1]);
    const deletions = binary ? 0 : Number(m[2]);
    if (m[3] === '') {
      const oldPath = parts[i++];
      const path = parts[i++];
      result.push({ path, oldPath, additions, deletions, binary });
    } else {
      result.push({ path: m[3], additions, deletions, binary });
    }
  }
  return result;
}

export function mergeFileInfo(
  nameStatus: Array<Pick<ChangedFile, 'path' | 'oldPath' | 'status'>>,
  numStat: NumStat[],
): ChangedFile[] {
  const byPath = new Map(numStat.map((n) => [n.path, n]));
  return nameStatus.map((ns) => {
    const n = byPath.get(ns.path);
    return {
      ...ns,
      additions: n?.additions ?? 0,
      deletions: n?.deletions ?? 0,
      binary: n?.binary ?? false,
    };
  });
}

export const LOG_FORMAT = '%H%x1f%h%x1f%P%x1f%an%x1f%aI%x1f%s%x1e';

export function parseLog(out: string): CommitInfo[] {
  return out
    .split('\x1e')
    .map((r) => r.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((r) => {
      const [sha, shortSha, parents, author, date, subject] = r.split('\x1f');
      return { sha, shortSha, parents: parents ? parents.split(' ') : [], author, date, subject };
    });
}

/** Parse `git for-each-ref --format=%(refname)` output into branch infos. Skips symbolic HEAD refs. */
export function parseBranches(out: string): BranchInfo[] {
  const branches: BranchInfo[] = [];
  for (const line of out.split('\n')) {
    // "<refname>\t<committer date, unix seconds>". Ref names cannot contain tabs.
    const [ref, dateText] = line.trim().split('\t');
    if (!ref) continue;
    const date = Number(dateText) || undefined;
    const info = (name: string, remote: boolean): BranchInfo => (date ? { name, remote, date } : { name, remote });
    if (ref.startsWith('refs/heads/')) {
      branches.push(info(ref.slice('refs/heads/'.length), false));
    } else if (ref.startsWith('refs/remotes/')) {
      const name = ref.slice('refs/remotes/'.length);
      if (name.endsWith('/HEAD')) continue;
      branches.push(info(name, true));
    }
  }
  return branches;
}

/** Pick a sensible default base branch. */
export function pickDefaultBase(branches: BranchInfo[], originHead: string | undefined, target: string): string {
  const names = new Set(branches.map((b) => b.name));
  const candidates = [originHead, 'main', 'master', 'develop', 'origin/main', 'origin/master', 'origin/develop'];
  for (const c of candidates) {
    if (c && names.has(c) && c !== target) return c;
  }
  return branches.find((b) => b.name !== target)?.name ?? target;
}
