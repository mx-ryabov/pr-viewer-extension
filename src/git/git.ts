import { execFile } from 'node:child_process';
import type { BranchInfo, ComparisonResult, Selection } from '../shared/protocol';
import { LOG_FORMAT, mergeFileInfo, parseBranches, parseLog, parseNameStatusZ, parseNumStatZ } from './parse';

/** SHA of git's empty tree. Used as the "before" side of a root commit. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export class GitError extends Error {}

export class Git {
  constructor(public readonly root: string) {}

  static async findRoot(cwd: string): Promise<string | undefined> {
    try {
      const out = await run(cwd, ['rev-parse', '--show-toplevel']);
      return out.trim();
    } catch {
      return undefined;
    }
  }

  exec(args: string[]): Promise<string> {
    return run(this.root, args);
  }

  async branches(): Promise<BranchInfo[]> {
    const out = await this.exec(['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(committerdate:unix)', 'refs/heads', 'refs/remotes']);
    return parseBranches(out);
  }

  async currentBranch(): Promise<string> {
    try {
      return (await this.exec(['symbolic-ref', '--short', 'HEAD'])).trim();
    } catch {
      return (await this.exec(['rev-parse', '--short', 'HEAD'])).trim();
    }
  }

  /** Short name of origin/HEAD, for example "origin/main". */
  async originHead(): Promise<string | undefined> {
    try {
      return (await this.exec(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim();
    } catch {
      return undefined;
    }
  }

  async fetchAll(): Promise<void> {
    await this.exec(['fetch', '--all', '--prune']);
  }

  async mergeBase(a: string, b: string): Promise<string> {
    try {
      return (await this.exec(['merge-base', a, b])).trim();
    } catch {
      throw new GitError(`"${a}" and "${b}" have no common ancestor.`);
    }
  }

  async resolve(rev: string): Promise<string> {
    return (await this.exec(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])).trim();
  }

  /** Commits that are in target but not in base, newest first. */
  async commitsBetween(base: string, target: string): Promise<ReturnType<typeof parseLog>> {
    const out = await this.exec(['log', `--format=${LOG_FORMAT}`, `${base}..${target}`]);
    return parseLog(out);
  }

  async compare(selection: Selection, contextLines: number): Promise<ComparisonResult> {
    const { base, target, commit } = selection;
    const mergeBase = await this.mergeBase(base, target);
    const targetSha = await this.resolve(target);
    const commits = await this.commitsBetween(mergeBase, targetSha);

    let fromRev: string;
    let toRev: string;
    if (commit) {
      const info = commits.find((c) => c.sha === commit) ?? parseLog(await this.exec(['log', '-1', `--format=${LOG_FORMAT}`, commit]))[0];
      toRev = info.sha;
      fromRev = info.parents[0] ?? EMPTY_TREE;
    } else {
      fromRev = mergeBase;
      toRev = targetSha;
    }

    const range = [fromRev, toRev];
    const [nameStatus, numStat, patch] = await Promise.all([
      this.exec(['diff', '--name-status', '-z', '-M', ...range]),
      this.exec(['diff', '--numstat', '-z', '-M', ...range]),
      this.exec(['diff', '-M', '--no-color', '--no-ext-diff', `-U${contextLines}`, ...range]),
    ]);

    const headSha = (await this.exec(['rev-parse', 'HEAD'])).trim();
    return {
      selection,
      fromRev,
      toRev,
      targetSha,
      workingCopy: { branch: await this.currentBranch(), matchesTarget: headSha === targetSha },
      files: mergeFileInfo(parseNameStatusZ(nameStatus), parseNumStatZ(numStat)),
      patch,
      commits,
    };
  }

  /**
   * Check out the target branch. For a remote branch ("origin/x"), switch to the local "x"
   * if it exists, otherwise create it as a tracking branch.
   * Returns a warning when the local branch is not at the same commit as the remote one.
   */
  async checkout(target: string, remote: boolean): Promise<string | undefined> {
    if (!remote) {
      await this.exec(['switch', target]);
      return undefined;
    }
    const local = target.slice(target.indexOf('/') + 1);
    const localSha = await this.resolve(local).catch(() => '');
    if (!localSha) {
      await this.exec(['switch', '--track', target]);
      return undefined;
    }
    await this.exec(['switch', local]);
    const remoteSha = await this.resolve(target);
    return localSha === remoteSha ? undefined : `Switched to local "${local}", which is not at the same commit as "${target}". Pull to update it.`;
  }

  /** File contents at a revision, or empty string when the file does not exist there. */
  async show(rev: string, path: string): Promise<string> {
    if (rev === EMPTY_TREE) return '';
    try {
      return await this.exec(['show', `${rev}:${path}`]);
    } catch {
      return '';
    }
  }
}

function run(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args],
      { cwd, maxBuffer: 256 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) reject(new GitError(stderr?.trim() || err.message));
        else resolve(stdout);
      },
    );
  });
}
