import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSource, formatErrors, compile, hash, type Style } from '../src/core/compiler';
import { PromiseCache } from '../src/core/cache';

// Compiled to out/test.
const repo = path.resolve(__dirname, '../..');

const typst = process.env.TYPST_PATH || 'typst';
const skip = spawnSync(typst, ['--version']).status === 0 ? false : 'typst CLI not found';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-doc-'));
const root = path.join(tmp, 'root');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const style: Style = { textSize: 11, textColor: '#cccccc', preamble: '' };
const render = (code: string, over: Partial<Style> = {}) => compile(typst, buildSource({ code }, { ...style, ...over }), root);

for (const textColor of ['#333333', '#cccccc']) {
  test(`renders math and markup with ${textColor}`, { skip }, async () => {
    for (const code of ['$ sum_(i=0)^n i // comment\n$', '= Title\n- a', '$x^2$']) {
      const svg = await render(code, { textColor });
      assert.match(svg, /^<svg/);
      assert.ok(svg.includes(textColor));
    }
  });
}

test('inline images are tight but tall enough for subscripts', { skip }, async () => {
  const height = async (code: string, inline: boolean) => Number(/height="([\d.]+)pt"/.exec(await render(code, { inline }))?.[1]);
  assert.ok(await height('$x$', true) < await height('$x$', false));
  assert.ok(await height('$x_(y_j)$', true) > await height('$x$', true) + 2);
});

test('preamble definitions are available', { skip }, async () => {
  assert.match(await render('$RR2$', { preamble: '#let RR2 = $RR^2$ // end' }), /^<svg/);
});

test('errors name the snippet line, with and without preamble', { skip }, async () => {
  for (const preamble of ['', '#let a = 1', '#let a = 1\r\n#let b = 2\r\n']) {
    await assert.rejects(render('$ x\n+ nope $', { preamble }), { message: 'line 2: unknown variable: nope' });
    await assert.rejects(render('x\n\n#nope', { preamble }), { message: 'line 3: unknown variable: nope' });
  }
  await assert.rejects(render('x', { preamble: '#let a = 1\n#nope' }), { message: 'preamble line 2: unknown variable: nope' });
});

test('snippets cannot read files outside the root', { skip }, async () => {
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');
  await assert.rejects(render('#read("../secret.txt")'), /line 1: /);
});

test('missing CLI gives a helpful message', async () => {
  await assert.rejects(compile('no-such-typst', buildSource({ code: 'x' }, style), root), /not found.*typstPath/);
});

test('formatErrors drops warnings', () => {
  const source = buildSource({ code: 'x' }, style);
  assert.equal(formatErrors('/r/<stdin>:3:1: warning: w\n/r/<stdin>:3:1: error: e\n', source), 'line 1: e');
});

test('cache shares promises, evicts the oldest and drops failures', async () => {
  const cache = new PromiseCache<number>(2);
  let calls = 0;
  const make = async () => ++calls;
  assert.equal(cache.get('a', make), cache.get('a', make));
  cache.get('b', make);
  cache.get('a', make);
  cache.get('c', make);
  assert.deepEqual([...cache.entries.keys()], ['a', 'c']);
  await assert.rejects(cache.get('x', async () => { throw new Error('no'); }));
  assert.equal(cache.entries.has('x'), false);
  assert.notEqual(hash('a', 's'), hash('b', 's'));
});

const cargo = spawnSync('cargo', ['--version']).status === 0;
test('cargo test --doc ignores Typst fences', { skip: cargo ? false : 'cargo not found' }, () => {
  const result = spawnSync('cargo', ['test', '--doc', '--offline'], {
    cwd: path.join(repo, 'test', 'fixtures', 'rust'),
    env: { ...process.env, CARGO_TARGET_DIR: path.join(tmp, 'target') },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /running 0 tests/);
});

test('leaves room for glyphs that reach beyond their line', () => {
  const style: Style = { textSize: 40, textColor: '#000000', preamble: '' };
  // The margin has to grow with the text, and inline images have to fit descenders.
  assert.match(buildSource({ code: 'g' }, style).source, /margin: \(x: 6pt, y: 2pt \+ 0\.6em\)/);
  assert.match(buildSource({ code: '$g$' }, { ...style, inline: true }).source, /bottom-edge: "bounds"/);
});
