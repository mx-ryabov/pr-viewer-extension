// Launches VS Code with a temporary profile, loads this extension from source and runs test/e2e/suite.cjs.
// Usage: node test/e2e/run.cjs <sample-repo> [path-to-Code.exe]
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.resolve(process.argv[2]);
const exe = process.argv[3] ?? path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'code-reader-e2e-'));
const out = path.join(tmp, 'results.txt');
const env = { ...process.env, CODE_READER_E2E_OUT: out };
delete env.ELECTRON_RUN_AS_NODE;

// Fresh profile: turn off typings download, which delays the TypeScript project load by a minute or more.
fs.mkdirSync(path.join(tmp, 'user', 'User'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'user', 'User', 'settings.json'), JSON.stringify({ 'typescript.disableAutomaticTypeAcquisition': true }));

const args = [
  repo,
  `--extensionDevelopmentPath=${path.resolve(__dirname, '../..')}`,
  `--extensionTestsPath=${path.resolve(__dirname, 'suite.cjs')}`,
  `--user-data-dir=${path.join(tmp, 'user')}`,
  `--extensions-dir=${path.join(tmp, 'ext')}`,
  '--disable-workspace-trust',
  '--skip-welcome',
  '--skip-release-notes',
  '--new-window',
];
const child = spawn(exe, args, { env, stdio: 'inherit' });
child.on('exit', (code) => {
  console.log(fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : 'no results file');
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch {
    console.log(`(could not delete ${tmp}; VS Code may still hold files)`);
  }
  process.exit(code ?? 1);
});
