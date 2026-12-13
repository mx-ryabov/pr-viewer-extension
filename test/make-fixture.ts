// Runs the real git layer against a repo and writes test/harness/fixture.js for the browser harness.
// It also checks a few PR-view facts. Usage:
//   npx esbuild test/make-fixture.ts --bundle --platform=node --outfile=dist-test/make-fixture.cjs
//   node dist-test/make-fixture.cjs <repo> <base> <target>
import { writeFileSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Git } from '../src/git/git';
import { pickDefaultBase } from '../src/git/parse';

async function main() {
  const [repo, baseArg, targetArg] = process.argv.slice(2);
  const git = new Git(repo);
  const branches = await git.branches();
  const target = targetArg ?? (await git.currentBranch());
  const base = baseArg ?? pickDefaultBase(branches, await git.originHead(), target);
  const selection = { base, target, commit: '' };
  const settings = { contextLines: 5, largeFileLineLimit: 1500 };

  const all = await git.compare(selection, settings.contextLines);
  const comparisons: Record<string, unknown> = { '': { type: 'comparison', result: all, viewed: [], comments: [] } };
  const contents: Record<string, string> = {};
  const addContents = async (fromRev: string, toRev: string, files: typeof all.files) => {
    for (const f of files) {
      if (!/\.(md|markdown)$/i.test(f.path)) continue;
      contents[`${fromRev}:${f.oldPath ?? f.path}`] = await git.show(fromRev, f.oldPath ?? f.path);
      contents[`${toRev}:${f.path}`] = await git.show(toRev, f.path);
    }
  };
  await addContents(all.fromRev, all.toRev, all.files);
  for (const c of all.commits) {
    const r = await git.compare({ ...selection, commit: c.sha }, settings.contextLines);
    comparisons[c.sha] = { type: 'comparison', result: r, viewed: [], comments: [] };
    await addContents(r.fromRev, r.toRev, r.files);
  }

  console.log(`base=${base} target=${target} files=${all.files.length} commits=${all.commits.length}`);
  for (const f of all.files) console.log(`  ${f.status} ${f.oldPath ? f.oldPath + ' -> ' : ''}${f.path} +${f.additions} -${f.deletions}${f.binary ? ' (binary)' : ''}`);

  if (repo.includes('sample-repo')) {
    const paths = all.files.map((f) => f.path);
    assert.ok(!paths.includes('main-only.txt'), 'PR view must not include changes made on base after the split');
    assert.ok(paths.includes('docs/user guide/intro.txt'), 'path with a space');
    assert.equal(all.files.find((f) => f.path === 'NOTES.txt')?.status, 'R');
    assert.equal(all.files.find((f) => f.path === 'logo.png')?.binary, true);
    assert.equal(all.files.find((f) => f.path === 'obsolete.md')?.status, 'D');
    assert.equal(all.commits.length, 4);
    assert.equal(all.files.length, 48);
    console.log('fixture assertions passed');
  }

  const fixture = {
    init: { type: 'init', repoName: repo.split(/[\\/]/).pop(), branches, currentBranch: target, selection, settings },
    comparisons,
    contents,
  };
  mkdirSync('test/harness', { recursive: true });
  writeFileSync('test/harness/fixture.js', `window.__MOCK__ = ${JSON.stringify(fixture)};\n`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
