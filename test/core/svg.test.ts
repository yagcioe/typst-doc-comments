import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cropToInk, inkBounds, minifySvg } from '../../src/core/svg';
import { buildSource, compile } from '../../src/core/compiler';

const svg = (width: number, height: number, body: string) =>
  `<svg viewBox="0 0 ${width} ${height}" width="${width}pt" height="${height}pt" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
const viewBox = (s: string) => /viewBox="([^"]*)"/.exec(s)?.[1];

test('bounds follow groups, symbols, paths, strokes and images', () => {
  const body = '<path fill="#fff" d="M 0 0v 50h 100v -50Z "/>'
    + '<g transform="matrix(1 0 0 -1 10 30)"><use xlink:href="#g1" x="5" y="0"/></g>'
    + '<g transform="translate(40 20)"><path fill="none" stroke="#000" stroke-width="2" d="M 0 0h 10"/></g>'
    + '<g transform="translate(60 10)"><image width="4" height="4"/></g>'
    + '<defs><symbol id="g1" overflow="visible"><path d="M 0 0m 1 -2l 3 0c 0 4 1 8 2 8Z"/></symbol></defs>';
  // The glyph spans x 16–18 and, flipped, y 22–32; the stroke 38–52 and 18–22; the image 60–64 and 10–14.
  assert.deepEqual(inkBounds(svg(100, 50, body)), { x0: 16, y0: 10, x1: 64, y1: 32 });
  assert.equal(viewBox(cropToInk(svg(100, 50, body), 1)), '15 9 50 24');
  assert.match(cropToInk(svg(100, 50, body), 1), /width="50pt" height="24pt"/);
});

test('the crop stays within the page, and unknown content leaves the SVG as it is', () => {
  const near = svg(10, 10, '<path d="M 0.5 0.5H 9.5V 9.5Z"/>');
  assert.equal(viewBox(cropToInk(near, 2)), '0 0 10 10');
  for (const body of ['<text>a</text>', '<path transform="rotate(45)" d="M 0 0h 1"/>', '<use xlink:href="#missing"/>']) {
    const unknown = svg(10, 10, body);
    assert.equal(cropToInk(unknown, 1), unknown);
  }
  const empty = svg(10, 10, '<g transform="translate(1 1)"/>');
  assert.equal(cropToInk(empty, 1), empty);
});

const typst = process.env.TYPST_PATH || 'typst';
const skip = spawnSync(typst, ['--version']).status === 0 ? false : 'typst CLI not found';

test('Typst output is cropped to its glyphs, with nothing cut', { skip }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-doc-'));
  try {
    const style = { textSize: 11, textColor: '#cccccc', background: '#1f1f1f', preamble: '' };
    for (const code of ['$ A = integral_0^r 2 pi rho dif rho \\ = pi r^2 $', 'Äg *bold* gjpqy', '#line(length: 2cm)\n#rect[a]']) {
      const original = await compile(typst, buildSource({ code }, style), path.join(tmp, 'root'));
      const cropped = cropToInk(original, 1);
      const [x, y, w, h] = viewBox(cropped)!.split(' ').map(Number);
      const [, , pageW, pageH] = viewBox(original)!.split(' ').map(Number);
      assert.ok(w < pageW && h < pageH - 8, `${code}: ${viewBox(cropped)} of ${viewBox(original)}`);
      // The drawing is inside, with the margin.
      const ink = inkBounds(original)!;
      assert.ok(ink.x0 - x >= 0.999 && ink.y0 - y >= 0.999 && x + w - ink.x1 >= 0.999 && y + h - ink.y1 >= 0.999);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('minified SVGs have short ids, one glyph color and rounded numbers', () => {
  const original = '<svg viewBox="0 0 10.123456789 5" width="10.123456789pt" height="5pt" xmlns="http://www.w3.org/2000/svg">'
    + '<g transform="matrix(1 0 0 -1 1.000004 2)"><use xlink:href="#gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" x="0" y="0" fill="#cccccc" fill-rule="nonzero"/>'
    + '<use xlink:href="#gBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" x="3.5" y="0" fill="#cccccc" fill-rule="nonzero"/>'
    + '<use xlink:href="#gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" x="6" y="0" fill="#ff0000" fill-rule="nonzero"/></g>'
    + '<g transform="scale(0.005371094)" clip-path="url(#c123)"><path fill="url(#r9)" d="M 0 0h 1"/></g>'
    + '<defs><symbol id="gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" overflow="visible"><path d="M 0 0l 1 1"/></symbol>'
    + '<symbol id="gBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" overflow="visible"><path d="M 0 0l 1 1"/></symbol>'
    + '<clipPath id="c123"><path d="M 0 0h 1"/></clipPath><linearGradient id="r9" href="#f1" xlink:href="#f1"/><linearGradient id="f1"/></defs></svg>';
  assert.equal(minifySvg(original),
    '<svg fill="#cccccc" viewBox="0 0 10.1235 5" width="10.1235pt" height="5pt" xmlns="http://www.w3.org/2000/svg">'
    + '<g transform="matrix(1 0 0 -1 1 2)"><use xlink:href="#a"/><use xlink:href="#b" x="3.5"/><use xlink:href="#a" x="6" fill="#ff0000"/></g>'
    + '<g transform="scale(0.00537109)" clip-path="url(#c)"><path fill="url(#d)" d="M 0 0h 1"/></g>'
    + '<defs><symbol id="a" overflow="visible"><path d="M 0 0l 1 1"/></symbol>'
    + '<symbol id="b" overflow="visible"><path d="M 0 0l 1 1"/></symbol>'
    + '<clipPath id="c"><path d="M 0 0h 1"/></clipPath><linearGradient id="d" href="#e" xlink:href="#e"/><linearGradient id="e"/></defs></svg>');
});

test('a minified Typst SVG is smaller and has the same bounds', { skip }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-doc-'));
  try {
    const style = { textSize: 11, textColor: '#cccccc', preamble: '' };
    const code = '#let n = 6\n$ #math.mat(..range(n).map(i => range(n).map(j => $a_(#i #j)$))) $ #text(red)[red]';
    const original = await compile(typst, buildSource({ code }, style), path.join(tmp, 'root'));
    const minified = minifySvg(original);
    assert.ok(minified.length < original.length * 0.7, `${minified.length} of ${original.length}`);
    const [a, b] = [inkBounds(original)!, inkBounds(minified)!];
    for (const k of ['x0', 'y0', 'x1', 'y1'] as const) assert.ok(Math.abs(a[k] - b[k]) < 0.01, `${k}: ${a[k]} ${b[k]}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
