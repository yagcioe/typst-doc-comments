// Runs suite.ts in a real VS Code with a temporary profile.
// VSCODE_PATH: the VS Code executable (not the `code` script).
// TEST_FILTER: optional regular expression selecting tests. To run several
// groups at once, give each its own TEST_CDP_PORT.
// VSCODE_EXTENSIONS_DIR: optional, supplies language servers to test against.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

const exe = process.env.VSCODE_PATH;
if (!exe) throw new Error('Set VSCODE_PATH to the VS Code executable.');
// Compiled to out/test/integration.
const repo = path.resolve(__dirname, '../../..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-vscode-'));
const workspace = path.join(profile, 'workspace');
// The workspace has a folder per language, with the fixture of its tests.
const languages = path.join(repo, 'test/languages');
for (const language of fs.readdirSync(languages)) {
  const fixture = path.join(languages, language, 'fixture');
  if (fs.existsSync(fixture)) fs.cpSync(fixture, path.join(workspace, language), { recursive: true });
}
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
const log = path.join(profile, 'result.txt');
const env: NodeJS.ProcessEnv = {
  ...process.env, TEST_CDP_PORT: String(port), TEST_LOG: log, TEST_LAUNCHED: String(Date.now()), TEST_PROFILE: profile,
};
delete env.ELECTRON_RUN_AS_NODE;
for (const name of Object.keys(env)) if (name.startsWith('VSCODE_') && name !== 'VSCODE_PATH') delete env[name];
const result = spawnSync(exe, [
  workspace,
  `--user-data-dir=${profile}`,
  `--extensions-dir=${process.env.VSCODE_EXTENSIONS_DIR || path.join(profile, 'extensions')}`,
  `--extensionDevelopmentPath=${repo}`,
  // Stands in for Live Share, so that tests can host a session.
  `--extensionDevelopmentPath=${path.join(repo, 'test/integration/liveshare-stub')}`,
  `--extensionTestsPath=${path.join(__dirname, 'suite.js')}`,
  `--remote-debugging-port=${port}`,
  '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--new-window',
  // An installed copy under the ID used before publication would run as well.
  '--disable-extension=local.typst-doc-comments',
  '--disable-extension=anthropic.claude-code', '--disable-extension=eamodio.gitlens',
], { env, encoding: 'utf8', timeout: 300_000 });
console.log(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : result.stdout + result.stderr);
try {
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
} catch (error) {
  console.warn(`Could not remove ${profile}: ${error instanceof Error ? error.message : error}`);
}
process.exit(result.status ?? 1);
