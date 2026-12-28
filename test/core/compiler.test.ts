import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSource, formatErrors, compile, hash, parseVersion, typstVersion, type Style } from '../../src/core/compiler';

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
  const n = source.snippetStart + 1;
  assert.equal(formatErrors(`/r/<stdin>:${n}:1: warning: w\n/r/<stdin>:${n}:1: error: e\n`, source), 'line 1: e');
});

test('hashes depend on the Typst path', () => {
  assert.notEqual(hash('a', 's'), hash('b', 's'));
});

test('leaves room for glyphs that reach beyond their line', () => {
  const style: Style = { textSize: 40, textColor: '#000000', preamble: '' };
  // The margin has to grow with the text, and inline images have to fit descenders.
  assert.match(buildSource({ code: 'g' }, style).source, /margin: \(x: 6pt, y: 2pt \+ 0\.6em\)/);
  assert.match(buildSource({ code: '$g$' }, { ...style, inline: true }).source, /bottom-edge: "bounds"/);
});

/** The fill and stroke of each path in an SVG, in order. */
const paints = (svg: string) =>
  Array.from(svg.matchAll(/<path ([^>]*)>/g), ([, attributes]) => {
    const value = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(attributes ?? '')?.[1];
    return { fill: value('fill'), stroke: value('stroke') };
  }).filter((p) => p.fill || p.stroke);

test('default strokes follow the text color, chosen ones stay', { skip }, async () => {
  const version = await typstVersion(typst, root);
  const draw = (code: string, preamble = '') => render(code, { textColor: '#cccccc', preamble, version });
  const curve = version && (version[0] > 0 || version[1] >= 13)
    ? 'curve(curve.move((0pt, 0pt)), curve.quad((40pt, 80pt), (80pt, 0pt)))'
    : 'polygon((0pt, 0pt), (40pt, 80pt), (80pt, 0pt))';
  assert.deepEqual(paints(await draw(`#${curve}`)), [{ fill: 'none', stroke: '#cccccc' }]);
  assert.deepEqual(paints(await draw('#line(length: 9pt) #line(length: 9pt, stroke: 2pt + red)')), [
    { fill: 'none', stroke: '#cccccc' }, { fill: 'none', stroke: '#ff4136' },
  ]);
  // Filled shapes have no default stroke.
  assert.deepEqual(paints(await draw('#rect(width: 9pt, height: 9pt, fill: blue)')), [{ fill: '#0074d9', stroke: undefined }]);
  // Set rules of the preamble win.
  assert.deepEqual(paints(await draw('#circle(radius: 4pt)', '#set circle(stroke: green)')), [{ fill: 'none', stroke: '#2ecc40' }]);
});

test('curve rules only for Typst versions that have curve', () => {
  const source = (version?: readonly [number, number]) => buildSource({ code: 'x' }, { ...style, version }).source;
  assert.match(source([0, 13]), /#show curve\.where/);
  assert.doesNotMatch(source([0, 12]), /curve/);
  assert.doesNotMatch(source(), /curve/);
  assert.match(source(), /#show rect\.where\(fill: none, stroke: auto\)/);
});

test('versions are read from typst --version', () => {
  assert.deepEqual(parseVersion('typst 0.15.1 (unknown commit)'), [0, 15]);
  assert.deepEqual(parseVersion('typst 1.2.0'), [1, 2]);
  assert.equal(parseVersion('something else'), undefined);
});

test('an opaque background fills the page, a transparent one does not', () => {
  assert.match(buildSource({ code: 'x' }, style).source, /fill: none\)/);
  assert.match(buildSource({ code: 'x' }, { ...style, background: '#1f1f1f' }).source, /fill: rgb\("#1f1f1f"\)\)/);
});

test('an opaque background is drawn', { skip }, async () => {
  assert.match(await render('$x$', { background: '#1f1f1f' }), /fill="#1f1f1f"/);
});

test('fonts change the text, unknown ones are skipped, the preamble wins', { skip }, async () => {
  const plain = await render('Text and `code` and $x$');
  const fonts = { text: ['No Such Font', 'New Computer Modern'], code: ['No Such Mono'] };
  const withFonts = await render('Text and `code` and $x$', { fonts });
  assert.notEqual(withFonts, plain);
  // A font set in the preamble applies instead.
  assert.equal(await render('Text', { fonts, preamble: '#set text(font: "Libertinus Serif")' }), await render('Text'));
});
