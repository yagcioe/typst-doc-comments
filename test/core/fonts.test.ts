import test from 'node:test';
import assert from 'node:assert/strict';
import { fontRules, interfaceFonts, parseFontFamilies } from '../../src/core/fonts';

test('CSS font lists become families, without quotes and generic names', () => {
  assert.deepEqual(parseFontFamilies("Consolas, 'Courier New', monospace"), ['Consolas', 'Courier New']);
  assert.deepEqual(parseFontFamilies('"Fira Code", -apple-system, BlinkMacSystemFont, system-ui'), ['Fira Code']);
  assert.deepEqual(parseFontFamilies('  '), []);
});

test('the interface font follows the platform, as in VS Code', () => {
  assert.ok(interfaceFonts('win32').includes('Segoe UI'));
  assert.ok(interfaceFonts('darwin').includes('Helvetica Neue'));
  assert.ok(interfaceFonts('linux').includes('Ubuntu'));
});

test('font rules end with Typst\'s own fonts and escape names', () => {
  const rules = fontRules(['Segoe UI', 'Odd "Name\\'], ['Consolas']);
  assert.match(rules, /#set text\(font: \("Segoe UI", "Odd \\"Name\\\\", "Libertinus Serif",\)\)/);
  assert.match(rules, /#show raw: set text\(font: \("Consolas", "DejaVu Sans Mono",\)\)/);
  assert.match(rules, /#show math\.equation: set text\(font: \("New Computer Modern Math",\)\)/);
  assert.match(fontRules([], []), /font: \("Libertinus Serif",\)/);
});
