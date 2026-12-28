import test from 'node:test';
import assert from 'node:assert/strict';
import { centeredImage, htmlSafe, markdownImage } from '../../src/core/markdown';

test('images: Markdown escapes brackets, HTML escapes attributes', () => {
  assert.equal(markdownImage('Typst: $a_[i]$', 'data:x'), '![Typst: $a_\\[i\\]$](data:x)');
  assert.equal(centeredImage('Typst: a < b & "c"', 'file:///a.svg'),
    '<img src="file:///a.svg" alt="Typst: a &lt; b &amp; &quot;c&quot;" align="middle">');
});

test('htmlSafe masks tags in text and keeps own images, code and autolinks', () => {
  const image = centeredImage('Typst: $x < y$', 'data:image/svg+xml;base64,AB+/=');
  assert.equal(htmlSafe(`A Vec<T> and ${image}.`), `A Vec&lt;T> and ${image}.`);
  assert.equal(htmlSafe('Code `Vec<T>` and ``a ` <b>`` and <c>'), 'Code `Vec<T>` and ``a ` <b>`` and &lt;c>');
  assert.equal(htmlSafe('An unclosed ` <b>'), 'An unclosed ` &lt;b>');
  assert.equal(htmlSafe('See <https://typst.app> or <me@example.com>, not <br>'), 'See <https://typst.app> or <me@example.com>, not &lt;br>');
  assert.equal(htmlSafe('Escaped \\<b> stays'), 'Escaped \\<b> stays');
  // An image someone wrote by hand is text, as before.
  assert.equal(htmlSafe('<img src="x" onerror="y">'), '&lt;img src="x" onerror="y">');
});

test('htmlSafe leaves code blocks alone', () => {
  const check = (lines: string[], expected: string[]) => assert.equal(htmlSafe(lines.join('\n')), expected.join('\n'));
  // A longer fence of the same kind closes, a shorter one or another kind does not.
  check(['<a>', '````rust', 'Vec<T>', '```', '~~~~', '````', '<b>'], ['&lt;a>', '````rust', 'Vec<T>', '```', '~~~~', '````', '&lt;b>']);
  check(['~~~', '<c>', '~~~~ ', '<d>'], ['~~~', '<c>', '~~~~ ', '&lt;d>']);
  // Text after a fence does not close it.
  check(['```', '``` <e>', '<f>', '```', '<g>'], ['```', '``` <e>', '<f>', '```', '&lt;g>']);
  // Backticks in the info string make it text with a code span.
  check(['``` not `a` fence <h>'], ['``` not `a` fence &lt;h>']);
  check(['    <i> indented', '\t<j>'], ['    <i> indented', '\t<j>']);
});
