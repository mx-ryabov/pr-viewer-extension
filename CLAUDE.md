# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Code Reader is a personal VS Code / Cursor extension: a PR-style reader for branch and commit diffs (file tree, unified/split diffs, rendered Markdown diffs, go to definition from diff lines, and local review comments copied to the clipboard for an AI chat). README.md describes the user-facing behavior.

## Commands

```powershell
npm run build        # esbuild: dist/extension.js, dist/webview.js, dist/webview.css
npm run watch
npm run typecheck    # tsc --noEmit (there is no linter)
npm test             # bundles test/*.test.ts to dist-test/*.mjs, then node --test
npm run package      # typecheck + production build + vsce -> code-reader.vsix
code --install-extension code-reader.vsix --force
cursor --install-extension code-reader.vsix --force
```

Run one test file or one test (bundle first):

```powershell
node esbuild.mjs --tests; node --test dist-test/comments.test.mjs
node --test --test-name-pattern "line ranges" dist-test/mdDiff.test.mjs
```

Integration checks need a sample git repo (main + feature/reader, 48 changed files):

```powershell
bash test/make-sample-repo.sh "$env:TEMP/sample-repo"
node test/host-smoke.cjs "$env:TEMP/sample-repo"     # extension host with a stubbed vscode module (needs npm run build)
node test/e2e/run.cjs "$env:TEMP/sample-repo"        # real VS Code (Code.exe), temp profile, test/e2e/suite.cjs
```

Browser harness for webview UI work without VS Code:

```powershell
npx esbuild test/make-fixture.ts --bundle --platform=node --outfile=dist-test/make-fixture.cjs
node dist-test/make-fixture.cjs "$env:TEMP/sample-repo" main feature/reader   # writes test/harness/fixture.js
node test/serve.mjs 5178    # also the "harness" entry in .claude/launch.json
```

Open `http://localhost:5178/test/harness/index.html` (not `/`, whose console errors are expected). The harness uses the mock host in `src/webview/host.ts`: it replies from `window.__MOCK__`, records every webview message in `window.__posted`, does not persist comments, and `?mode=split` forces split view. It does not set `window.__REPO_ROOT__`, so set it by hand before testing context-menu data. A hidden browser pane has a zero-size viewport; set a viewport size before layout checks.

On this Windows machine `python` is the Microsoft Store stub and hangs; use node for scripts.

## Architecture

Two esbuild bundles that talk only through `postMessage`. Every message and shared data shape is typed in `src/shared/protocol.ts` (`WebviewMessage` = webview → host, `HostMessage` = host → webview). Change both sides together.

**Extension host** (`src/extension.ts`, Node, cjs, `vscode` external)
- `ReaderPanel`: one webview panel per git root. It owns the current `Selection` and persists state in `workspaceState`: `selection:<root>`, `viewed:<root>:<base>:<target>`, `comments:<root>:<base>:<target>`.
- `src/git/git.ts` runs the git CLI through `execFile` (no shell). `compare()` diffs from `merge-base(base, target)` to the target, or one commit against its first parent (the empty tree for root commits). The patch comes from `git diff`; `-z` name-status and numstat output is parsed in `src/git/parse.ts`.
- Context-menu commands (`codeReader.goToDefinition`, `goToImplementation`, `addComment`) receive the webview's `data-vscode-context` object as their argument and find the panel by its `root`.
- `src/navigation.ts`: language servers only read files on disk, so a clicked diff line is mapped to the working copy with `src/git/lineMap.ts` (diffLines between `git show rev:path` and the open document). TypeScript only resolves fully for files visible in an editor. When the first answer looks unresolved (only an import line), the file is shown in a temporary preview tab, the query is retried, and the tab is closed.

**Webview** (`src/webview/main.ts`, browser iife; strict CSP with a nonce, so no inline handlers and no other script sources)
- diff2html renders code diffs; `FileSection` renders lazily (IntersectionObserver) and re-renders on the Unified/Split toggle.
- `codeNav.ts` holds the diff2html DOM assumptions: `rowSideLine` (side, line, kind from a `tr`), `anchorFromRow` (unchanged lines always anchor on the new side), `pairedRow` (split view has two tables aligned by row index), `findRow`.
- `mdDiff.ts`: markdown-it splits each side into top-level blocks (list items are separate blocks), diffs the block sequences, pairs similar removed/added blocks into word-level "modified" blocks, and tags every rendered block with `data-md-side/start/end` (1-based source lines).
- Native context menu: capture-phase `contextmenu` listeners write `data-vscode-context` on the clicked `tr` (codeNav.ts) or Markdown block (main.ts) and rewrite or delete it on every right-click, because VS Code merges ancestor data. The `when` clauses in package.json use the keys `webviewSection == 'code'` (identifier under the mouse) and `codeReaderLine` (comment target).

**Review comments** (`src/webview/comments.ts`, formatting in `src/shared/comments.ts`)
- A `ReviewComment` stores `side`, `line`, optional `endLine`, and the `rev` of the commented side. It shows inline only when that rev matches the current view's `fromRev`/`toRev`; Copy includes all comments for the base/target pair.
- Threads are drawn under the last line of the range (`endLine ?? line`). Code view inserts `tr.cr-row`; split view also inserts a `tr.cr-spacer` in the other table, kept the same height by a ResizeObserver so rows stay aligned. Markdown view inserts the thread after the block (inside the list for list items).
- Multi-line comments come from the browser text selection (`selectionRangeFor`). The quote of exactly the selected rows is cached, because `open()` only gets line numbers back after the host round trip.
- `decorate(target)` must run after every render of a section.

**Search, context, branch picker**
- `search.ts` (Ctrl+F): matches come from the parsed diffs (`searchModel.ts`, context lines once on the new side), not the DOM, so unrendered and collapsed files count. Highlights use the CSS Custom Highlight API (`CSS.highlights`) and never change the DOM; `searchCtl.sectionRendered(path)` must run after every section render, next to `decorate`. Ctrl+F is handled in the webview and by the `codeReader.find` keybinding (`activeWebviewPanelId == 'codeReader'`), so `open()` must stay idempotent.
- `expand.ts`: "show more lines" adds context lines from the full new file to diff2html's parsed hunks (merging hunks whose gap closes), then re-renders the section. Buttons go into the hunk header rows (left table in split view) plus a trailing `tr.cr-expand-row`.
- Rendered Markdown hides unchanged blocks farther than `contextLines` source lines from a change (`mdVisibility`); `.md-gap[data-gap]` bars hold the expand buttons.
- Folding must never hide a review comment: Markdown passes commented ranges as `pinned` to `mdVisibility`, and `renderCode` opens every gap that holds a commented line (`gapOfLine`), loading the file contents first.
- `branchPicker.ts` replaces the branch `<select>`s; `branchRank.ts` ranks branches (the host sends them sorted by committer date, with `date`).

## Constraints

- `engines.vscode` is `^1.100.0` and `@types/vscode` is pinned to `1.100.0` so the extension installs in Cursor. Do not use newer VS Code APIs.
- `.vscodeignore` allowlists the packaged files (dist bundles, package.json, README.md). A new runtime file must be added there.
- Git remote: https://github.com/mx-ryabov/pr-viewer-extension (public), branch `main`.
