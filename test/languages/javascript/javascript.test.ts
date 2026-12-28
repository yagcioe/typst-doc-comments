import test from 'node:test';
import assert from 'node:assert/strict';
import { splitLines, findSnippetAt } from '../../../src/core/parser';
import { block, lines, rendered, testSamples } from '../helpers';

testSamples('JavaScript', {
  '/** (JSDoc)': block('/**', ' * ', ' */', 'function area(r) {'),
  '/** of a method': block('  /**', '   * ', '   */', '  area() {'),
  '//': lines('// ', 'const area = (r) => Math.PI * r * r;'),
  '/** without stars': block('/**', '  ', ' */', 'function area(r) {'),
});

test('JavaScript: tags such as @param start a new line', () => {
  assert.equal(rendered('/**\n * `$x$`\n * @param a\n */\nf()', 4).trim(), '<$x$>  \n@param a');
});

test('JavaScript: template strings after a comment are not snippets', () => {
  const source = splitLines('/*\n  `$x$`\n*/\nconst s = `$x$`;\n`$y$`');
  assert.equal(findSnippetAt(source, { line: 1, character: 4 })?.code, '$x$');
  assert.equal(findSnippetAt(source, { line: 3, character: 12 }), undefined);
  assert.equal(findSnippetAt(source, { line: 4, character: 2 }), undefined);
});

test('JavaScript: a leading star is optional in a doc comment', () => {
  const text = '/**\n  Formula: `$x^2$`.\n */\nfunction unstarred() {}\nunstarred();\n\n/**\n * Formula: `$x^2$`.\n */\nfunction starred() {}';
  const source = splitLines(text);
  assert.equal(findSnippetAt(source, { line: 1, character: 13 })?.code, '$x^2$');
  assert.equal(findSnippetAt(source, { line: 7, character: 13 })?.code, '$x^2$');
  // The same text outside a comment stays untouched.
  assert.equal(findSnippetAt(splitLines('/** a */\n  Formula: `$x^2$`.'), { line: 1, character: 13 }), undefined);
});
