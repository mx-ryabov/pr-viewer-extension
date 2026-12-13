# Code Reader

A personal VS Code / Cursor extension for reading branch changes like a pull request.

## Features

- **Target → base selection.** Pick any local or remote branch for each side. Click a branch box to see the 10 most recently updated branches (local and remote, so `main` and `origin/main` both count); type to search all branches (↑/↓ and Enter pick one, Esc cancels). Enter on text that matches no branch uses it as a revision, for example a tag or a commit SHA. The reader shows what a PR would show: changes on the target since it split from the base (`git diff $(git merge-base base target) target`).
- **Single commit view.** The commit dropdown lists the commits in `base..target`. Pick one to see only that commit (diffed against its first parent, so merge commits work too).
- **Reader view.** All changed files on one scrolling page, with syntax highlighting and a **Unified / Split** toggle.
- **Rendered Markdown diffs.** `.md` files render as formatted Markdown. Added blocks are green, removed blocks are red with strikethrough, and edited paragraphs, headings, list items and tables show word-level changes. Changed code blocks show a line diff. Like code diffs, only changed blocks and blocks within `codeReader.contextLines` source lines of a change show; the rest is folded into gap bars. Blocks and lines with review comments always show. Use **Raw diff** on a file to see the text diff.
- **Show more lines.** Hunk headers in code diffs and gap bars in rendered Markdown have **↓ 5 lines** (continue below the change above), **↑ 5 lines** (continue above the change below) and **Show all** buttons. Code diffs also have a row after the last hunk when the file goes on. Expanded lines stay expanded when you switch Unified / Split.
- **Search (Ctrl+F / Cmd+F).** Searches the text of all diffs, also collapsed and not yet rendered files; the file filter limits it. Enter / Shift+Enter (or F3 / Shift+F3) go to the next / previous match and open collapsed or large files as needed. **Aa** (Alt+C) matches case. The file tree shows the number of matches per file. Selected text in a diff fills the search box. In code diffs, expanded context lines are searched too. Search does not cover hidden lines, or Markdown blocks revealed from a gap bar.
- **File tree.** The left panel shows changed files as a folder tree with status (A/M/D/R) and +/− counts. Click a file to jump to it; the tree follows your scroll. The filter box narrows both the tree and the page.
- **Viewed checkboxes.** Mark a file as viewed to collapse it. The mark resets when the file's diff changes.
- **Go to definition / implementation.** Ctrl+click (Cmd+click on macOS) an identifier in a diff to open its definition in a new tab. Right-click for **Go to Definition** and **Go to Implementations**. With several results, a quick pick lets you choose. Setting `codeReader.openDefinitionIn`: `activeGroup` (default, new tab next to the reader) or `beside`.
- **Review comments.** Right-click a diff line (or a block in the rendered Markdown view) and pick **Add Comment…**, or click the **+** that appears when you hover a line or block. Write the comment in the popup (Ctrl+Enter saves, Esc cancels). Comments show under their line with **Edit** and **Delete**. **Copy comments (N)** in the toolbar puts all comments for the current target → base on the clipboard, ready to paste into an AI chat. **Clear** deletes them (it asks first).
- Per file: open the file in the editor, or open the native VS Code diff.
- `j` / `k` jump to the next / previous file.

## Use

Run **Code Reader: Open PR Reader** from the Command Palette, or click the pull-request icon in the Source Control title bar.

Settings: `codeReader.contextLines` (default 5) and `codeReader.largeFileLineLimit` (default 1500; larger diffs load on click).

## How go to definition works

Language servers only analyze files on disk, not old git revisions. The reader maps the clicked line to the same line in your working copy and asks the language server there.

- Target branch checked out: every new-side line works.
- Another branch checked out: lines that are the same in both versions still work, but results point to the checked-out code. Changed lines cannot be followed. The summary bar shows a warning with a **Check out target** button (it asks first).
- TypeScript only fully analyzes files that are open in an editor. When the first answer looks unresolved, the reader opens the source file in a preview tab for a moment, asks again, and closes that tab.

## Review comments

Comments are stored only on this machine, in the extension's workspace storage, one list per repository + base + target. The list stays when you switch to a single commit or back.

Copied text has one block per comment, sorted by path and line:

```
src/utils/math.ts:5
> export function multiply(a: number, b: number): number {
Rename to multiplyNumbers?

src/utils/math.ts:6 (removed line)
> return a - b;
Why was subtraction removed?
```

- A comment on an unchanged line uses the new file's line number, in both Unified and Split view.
- `(removed line)` means the number refers to the base version of the file.
- `(in commit abc1234)` marks a comment you wrote in the single-commit view, because the line number refers to that commit's version of the file.
- A comment shows inline only in the view whose file version it was written on, for example "All changes" or one commit. When the target branch gets new commits, older comments stop showing inline. **Copy comments** always includes all of them.
- In the rendered Markdown view you comment on a whole block: a paragraph, heading, list item, table, code block or front matter. Right-click the block or click the **+** in the left margin. The comment gets the block's line range and quotes its Markdown source:

  ```
  README.md:24-27
  > | Option | Default |
  > |--------|---------|
  > | verbose | false |
  Table comment
  ```

  Blocks of more than 8 lines are cut with `> …`. A removed block gets `(removed)`.
- **Several lines at once:** select text across rows (or across Markdown blocks), then right-click inside the selection and pick **Add Comment…**, or click the **+** on one of the selected rows. The comment covers the range and quotes every selected line. The range uses new-file line numbers, unless only removed lines are selected. When removed and added lines are mixed, each quoted line starts with `-`, `+` or a space:

  ```
  src/utils/math.ts:5-7
  > - export function sub(a: number, b: number) {
  > + export function multiply(a: number, b: number): number {
  >   }
  Range comment
  ```

  While you write, the covered rows are highlighted. The comment shows under the last row of the range. A right-click outside the selection gives a normal one-line comment.
- Rendered and Raw views share comments. A comment shows under the rendered block, or the Raw row, that holds the last line of its range.

## Limits

- Only committed refs are compared. Uncommitted working-tree changes are not shown.
- Relative image paths in Markdown do not resolve in the rendered view.
- Pick a remote branch (for example `origin/feature-x`) after **Fetch** to read a PR that you have not checked out.

## Develop

```powershell
npm install
npm run build      # dist/extension.js, dist/webview.js, dist/webview.css
npm test           # unit tests
npm run package    # code-reader.vsix
code --install-extension code-reader.vsix
cursor --install-extension code-reader.vsix
```

Browser harness for UI work without VS Code:

```powershell
bash test/make-sample-repo.sh "$env:TEMP/sample-repo"
npx esbuild test/make-fixture.ts --bundle --platform=node --outfile=dist-test/make-fixture.cjs
node dist-test/make-fixture.cjs "$env:TEMP/sample-repo" main feature/reader
node test/serve.mjs   # then open http://localhost:5178/test/harness/index.html
```

End-to-end test inside VS Code (opens a VS Code window with a temporary profile; uses the built dist/):

```powershell
npm run build
node test/e2e/run.cjs "$env:TEMP/sample-repo"
```
