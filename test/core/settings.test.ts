import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, validateSettings, type Settings } from '../../src/core/settings';

/** Validates settings as VS Code would pass them from settings.json. */
const validate = (values: Partial<Record<keyof Settings, unknown>>) => validateSettings((key) => values[key]);

test('unset settings get their defaults', () => {
  assert.deepEqual(validate({}), { settings: DEFAULTS, problems: [] });
});

test('valid settings are kept', () => {
  const settings = { typstPath: ' /opt/typst ', preamble: '#let a = 1\n#let b = 2', textSize: 14, excludeLanguages: ['javascriptreact'], rendering: 'manual', background: 'opaque', fontFamily: 'Arial' };
  assert.deepEqual(validate(settings), { settings: { ...settings, typstPath: '/opt/typst' }, problems: [] });
  assert.equal(validate({ typstPath: '  ' }).settings.typstPath, 'typst');
});

test('a preamble given as a list is replaced by none, with a message', () => {
  const { settings, problems } = validate({ preamble: ['#let a = 1', '#let b = 2'] });
  assert.equal(settings.preamble, '');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /"typstDocComments\.preamble" must be a string, not a list\. .*line breaks/);
});

test('a language given as a string does not exclude languages that contain it', () => {
  const { settings, problems } = validate({ excludeLanguages: 'javascriptreact' });
  assert.deepEqual(settings.excludeLanguages, DEFAULTS.excludeLanguages);
  assert.ok(!settings.excludeLanguages.includes('javascript'));
  assert.match(problems[0], /must be a list .*not a string\. Write \["javascriptreact"\]/);
});

test('other invalid values fall back and are reported', () => {
  const { settings, problems } = validate({ typstPath: 42, textSize: '12', excludeLanguages: ['rust', 7, null] });
  assert.deepEqual(settings, { ...DEFAULTS, excludeLanguages: ['rust'] });
  assert.equal(problems.length, 3);
  assert.match(problems.join('\n'), /typstPath" must be a string, not a number/);
  assert.match(problems.join('\n'), /textSize" must be a number, not a string/);
  assert.match(problems.join('\n'), /excludeLanguages" must contain only strings/);
});

test('text sizes are kept within the declared range', () => {
  assert.equal(validate({ textSize: 1000 }).settings.textSize, 72);
  assert.equal(validate({ textSize: 1 }).settings.textSize, 4);
  assert.equal(validate({ textSize: Number.NaN }).settings.textSize, 11);
  assert.match(validate({ textSize: 1000 }).problems[0], /between 4 and 72\. Using 72/);
});

test('rendering is automatic unless set to manual', () => {
  assert.equal(validate({ rendering: 'manual' }).settings.rendering, 'manual');
  const { settings, problems } = validate({ rendering: 'never' });
  assert.equal(settings.rendering, 'automatic');
  assert.match(problems[0], /"typstDocComments\.rendering" must be "automatic" or "manual", not "never"/);
});

test('a font family that is not a string falls back to VS Code\'s font', () => {
  const { settings, problems } = validate({ fontFamily: ['Arial'] });
  assert.equal(settings.fontFamily, '');
  assert.match(problems[0], /"typstDocComments\.fontFamily" must be a string/);
});

test('the background is auto by default, and auto is valid', () => {
  assert.equal(validate({}).settings.background, 'auto');
  assert.equal(validate({ background: 'auto' }).settings.background, 'auto');
  const { settings, problems } = validate({ background: 'dark' });
  assert.equal(settings.background, 'auto');
  assert.match(problems[0], /"auto", "transparent" or "opaque"/);
});
