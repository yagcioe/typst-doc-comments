import test from 'node:test';
import assert from 'node:assert/strict';
import { splitLines, findSnippetAt } from '../../../src/core/parser';
import { block, docs, rendered, testSamples } from '../helpers';

testSamples('C', {
  '/**': block('/**', ' * ', ' */', 'double area(double r);'),
  '/*! (Qt)': block('/*!', ' * ', ' */', 'double area(double r);'),
  '/* without stars': block('/*', '   ', '*/', 'double area(double r);'),
});

test('C: a comment after code does not document the next line', () => {
  assert.deepEqual(docs('int a; /* `$x$` */\nint f();', 1), []);
});

test('C: without a star on every line, stars are list bullets', () => {
  assert.equal(rendered('/*\n  `$x$`\n  * a\n*/\nf()', 4).trim(), '<$x$>\n* a');
});

test('C: inline math in a comment without markers ends with the comment', () => {
  const source = splitLines('/* a\n   `$x$` */ `$y$`\nint `$z$`;');
  assert.equal(findSnippetAt(source, { line: 1, character: 5 })?.code, '$x$');
  assert.equal(findSnippetAt(source, { line: 1, character: 14 }), undefined);
  assert.equal(findSnippetAt(source, { line: 2, character: 6 }), undefined);
});
