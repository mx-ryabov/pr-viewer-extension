// Messages and data shapes shared by the extension host and the webview.

export type FileStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U';

export interface ChangedFile {
  path: string;
  /** Previous path for renames and copies. */
  oldPath?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface CommitInfo {
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  /** ISO 8601 author date. */
  date: string;
  parents: string[];
}

export interface BranchInfo {
  name: string;
  remote: boolean;
  /** Committer date of the branch tip, in Unix seconds. */
  date?: number;
}

export interface Selection {
  base: string;
  target: string;
  /** Empty string means "all changes" (PR view). */
  commit: string;
}

export interface WorkingCopyInfo {
  /** Checked-out branch name, or short SHA when HEAD is detached. */
  branch: string;
  /** True when HEAD points at the same commit as the target branch. */
  matchesTarget: boolean;
}

export type NavigationKind = 'definition' | 'implementation';

/** A position in a file at a given revision, as shown in the diff. */
export interface CodeLocation {
  path: string;
  rev: string;
  /** 1-based line number at that revision. */
  line: number;
  /** 0-based character offset in the line. */
  character: number;
}

export interface ComparisonResult {
  selection: Selection;
  /** Revision of the old side ("before"). */
  fromRev: string;
  /** Revision of the new side ("after"). */
  toRev: string;
  /** Commit the target branch points at (equals toRev in the all-changes view). */
  targetSha: string;
  files: ChangedFile[];
  /** Unified patch for all non-binary files. */
  patch: string;
  commits: CommitInfo[];
  workingCopy: WorkingCopyInfo;
}

/** A personal review comment on one diff line, stored locally per repo + base + target. */
export interface ReviewComment {
  id: string;
  /** Path of the file section (the new path for renames). */
  filePath: string;
  /** Path on the commented side (the old path for removed lines of a renamed file). */
  path: string;
  /** 'old' only for removed lines. Comments on unchanged lines always use the new side. */
  side: 'old' | 'new';
  /** 1-based line number at `rev`. For a rendered Markdown block, its first line. */
  line: number;
  /** Last line, when the comment covers several lines (selected rows or a Markdown block). */
  endLine?: number;
  /** The comment is on rendered Markdown blocks; the quote is block source and may be cut short. */
  block?: boolean;
  /** Revision of the commented side when the comment was written. */
  rev: string;
  /** Code on that line without the +/- prefix, or the Markdown source of the block. */
  lineText: string;
  text: string;
  /** ISO 8601. */
  created: string;
}

export interface ReaderSettings {
  contextLines: number;
  largeFileLineLimit: number;
}

// ---- webview -> extension ----
export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'select'; selection: Selection }
  | { type: 'fetch' }
  | { type: 'refresh' }
  | { type: 'fileContents'; requestId: number; fromRev: string; toRev: string; path: string; oldPath?: string }
  | { type: 'openFile'; path: string; rev: string }
  | { type: 'openNativeDiff'; fromRev: string; toRev: string; path: string; oldPath?: string }
  | { type: 'setViewed'; key: string; path: string; viewed: boolean }
  | { type: 'navigate'; kind: NavigationKind; location: CodeLocation }
  | { type: 'checkoutTarget' }
  | { type: 'saveComment'; comment: ReviewComment }
  | { type: 'deleteComment'; id: string }
  | { type: 'clearComments' }
  | { type: 'copyComments'; text: string; count: number };

// ---- extension -> webview ----
export type HostMessage =
  | {
      type: 'init';
      repoName: string;
      branches: BranchInfo[];
      currentBranch: string;
      selection: Selection;
      settings: ReaderSettings;
    }
  | { type: 'loading'; text: string }
  | { type: 'comparison'; result: ComparisonResult; viewed: string[]; comments: ReviewComment[] }
  | { type: 'comments'; comments: ReviewComment[] }
  | { type: 'startComment'; filePath: string; side: 'old' | 'new'; line: number; endLine?: number }
  | { type: 'branches'; branches: BranchInfo[] }
  | { type: 'openSearch' }
  | { type: 'error'; text: string }
  | { type: 'fileContents'; requestId: number; oldText: string; newText: string };
