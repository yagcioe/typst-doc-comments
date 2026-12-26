'use strict';
// Runs suite.js in a real VS Code with a temporary profile.
// VSCODE_PATH: the VS Code executable (not the `code` script).
// TEST_FILTER: optional regular expression selecting tests. To run several
// groups at once, give each its own TEST_CDP_PORT.
// VSCODE_EXTENSIONS_DIR: optional, supplies language servers to test against.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const exe = process.env.VSCODE_PATH;
if (!exe) throw new Error('Set VSCODE_PATH to the VS Code executable.');
const repo = path.resolve(__dirname, '../..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-vscode-'));
const workspace = path.join(profile, 'workspace');
fs.cpSync(path.join(repo, 'test/fixtures'), workspace, { recursive: true });
fs.mkdirSync(path.join(profile, 'User'));
fs.writeFileSync(path.join(profile, 'User/settings.json'), JSON.stringify({
  'typstDocComments.typstPath': process.env.TYPST_PATH || 'typst',
  'workbench.startupEditor': 'none',
  // The chat view would take the focus, which closes hovers.
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'chat.disableAIFeatures': true,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.autoUpdate': false,
  'git.enabled': false,
  'rust-analyzer.linkedProjects': [path.join(workspace, 'rust/Cargo.toml')],
}));
const port = Number(process.env.TEST_CDP_PORT || 9333);
const env = { ...process.env, TEST_CDP_PORT: String(port), TEST_LOG: path.join(profile, 'result.txt'), TEST_LAUNCHED: String(Date.now()) };
delete env.ELECTRON_RUN_AS_NODE;
for (const name of Object.keys(env)) if (name.startsWith('VSCODE_') && name !== 'VSCODE_PATH') delete env[name];
const result = spawnSync(exe, [
  workspace,
  `--user-data-dir=${profile}`,
  `--extensions-dir=${process.env.VSCODE_EXTENSIONS_DIR || path.join(profile, 'extensions')}`,
  `--extensionDevelopmentPath=${repo}`,
  `--extensionTestsPath=${path.join(__dirname, 'suite.js')}`,
  `--remote-debugging-port=${port}`,
  '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--new-window',
  // An installed copy under the ID used before publication would run as well.
  '--disable-extension=local.typst-doc-comments',
  '--disable-extension=anthropic.claude-code', '--disable-extension=eamodio.gitlens',
], { env, encoding: 'utf8', timeout: 300_000 });
console.log(fs.existsSync(env.TEST_LOG) ? fs.readFileSync(env.TEST_LOG, 'utf8') : result.stdout + result.stderr);
try {
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
} catch (error) {
  console.warn(`Could not remove ${profile}: ${error.message}`);
}
process.exit(result.status ?? 1);
