import test from 'node:test';
import assert from 'node:assert/strict';
import { altText, splitLines, findSnippetAt, findFenceBody, embedFence, extractAll, findDoc, replaceSnippets } from '../../src/core/parser';

const at = (text: string, line: number, character = 0) => findSnippetAt(splitLines(text), { line, character });
const rendered = (text: string, line: number) => {
  const doc = findDoc(splitLines(text), line);
  const snippets = extractAll(doc);
  return replaceSnippets(doc, snippets, snippets.map((s) => `<${s.code}>`));
};

const F = '```';
test('only typst_render fences are snippets', () => {
  assert.equal(at(`// ${F}typst_render\n// = A\n// ${F}`, 1)?.code, '= A');
  for (const lang of ['typst', 'typ', 'typm']) assert.equal(at(`// ${F}${lang}\n// = A\n// ${F}`, 1), undefined);
});

test('ignores other, unclosed, empty and interrupted fences', () => {
  assert.equal(at(`/// ${F}rust\n/// x\n/// ${F}`, 1), undefined);
  assert.equal(at(`/// ${F}\n/// x\n/// ${F}`, 1), undefined);
  assert.equal(at(`/// ${F}typst_render\n/// x`, 1), undefined);
  assert.equal(at(`/// ${F}typst_render\n///\n/// ${F}`, 1), undefined);
  assert.equal(at(`/// ${F}typst_render\n/// x\nfn a() {}\n/// ${F}`, 1), undefined);
  assert.equal(at(`let a = ${F}typst_render\nx\n${F}`, 1), undefined);
});

test('code in other fences is not a snippet, also when it looks like Typst', () => {
  const text = [
    '/**', ' * ```js', ' * const example = `$x^2$`;', ' * ```', ' * After `$y$`.',
    ' * ````md', ' * ```typst_render', ' * $z$', ' * ```', ' * ````', ' */',
  ].join('\n');
  assert.equal(at(text, 2, 20), undefined, 'inline math in a JavaScript fence');
  for (let line = 5; line <= 9; line++) assert.equal(at(text, line, 4), undefined, `line ${line} of the Markdown fence`);
  assert.equal(at(text, 4, 12)?.code, '$y$', 'inline math after the fence');
  assert.equal(findFenceBody(splitLines(text), { line: 7, character: 4 }), undefined, 'no completion in the example');
});

test('text between two fences is not a snippet', () => {
  const text = `/// ${F}typst_render\n/// a\n/// ${F}\n/// text\n/// ${F}typst_render\n/// b\n/// ${F}`;
  assert.equal(at(text, 3), undefined);
  assert.equal(at(text, 5)?.code, 'b');
});

test('a longer fence may contain shorter ones', () => {
  assert.equal(at(`// ${F}\`typst_render\n// ${F}rust\n// x\n// ${F}\n// y\n// ${F}\``, 4)?.code, `${F}rust\nx\n${F}\ny`);
});

test('inline math in comments, only under the cursor', () => {
  const line = '/// Area `$ pi r^2 $` and `$x$`.';
  assert.equal(at(line, 0, 12)?.code, '$ pi r^2 $');
  assert.equal(at(line, 0, 28)?.code, '$x$');
  assert.equal(at(line, 0, 5), undefined);
  for (const p of ['# ', '-- | ', ' * ', '/** ', '; ', '% ', "' ", '//', '! ']) {
    assert.equal(at(`${p}\`$x$\``, 0, p.length + 2)?.code, '$x$', p);
  }
});

test('normal text and JS template strings are not snippets', () => {
  for (const line of [
    'const s = `$ ${a} $`;', '`$${price}$`', '  `$x$`', ';`$x$`.trim()', "'a' + `$x$`", '--i, `$x$`',
    '#f = `$x$`;', '/// costs $5 or $6', '/// `$HOME` and `$$` and `$ $`', '/// ``$x$``',
  ]) {
    for (let c = 0; c <= line.length; c++) assert.equal(at(line, 0, c), undefined, line);
  }
});

test('extractAll finds fences and inline math, skipping other fences', () => {
  const md = `Text \`$a$\`\n${F}rust\n/// \`$no$\`\n${F}\n${F}typst_render\nb\n${F}\n---\n\`$c$\``;
  assert.deepEqual(extractAll(splitLines(md)).map((s) => s.code), ['$a$', 'b', '$c$']);
});

test('snippets are replaced in place, without comment markers', () => {
  const expected = 'A <$a$> b <$c$>.\n\n\n<x>\n\nEnd';
  const body = ['A `$a$` b `$c$`.', '', `${F}typst_render`, 'x', F, 'End'];
  const prefixed = (p: string) => body.map((l) => (p + l).trimEnd()).join('\n');
  assert.equal(rendered(`${prefixed('/// ')}\nfn f() {}`, 6), expected);
  assert.equal(rendered(`${prefixed('-- ')}\nf = 1`, 6), expected);
  assert.equal(rendered(`/**\n${prefixed(' * ')}\n */\nf()`, 8).trim(), expected);
  assert.equal(rendered(`/*\n${prefixed('  ')}\n*/\nf()`, 8).trim(), expected);
});

test('inline math in block comments whose lines have no marker', () => {
  for (const [open, close] of [['/*', '*/'], ['{-', '-}'], ['--[[', ']]']]) {
    const source = splitLines(`${open} a\n  \`$x$\` ${close} \`$y$\`\n  \`$z$\`\n${open}\n\n  \`$w$\``);
    const at = (line: number, character: number) => findSnippetAt(source, { line, character })?.code;
    assert.equal(at(1, 4), '$x$', open);
    assert.equal(at(1, 8 + close.length), undefined, `${open}: after the comment`);
    assert.equal(at(2, 4), undefined, `${open}: after a closed comment`);
    assert.equal(at(5, 4), '$w$', `${open}: in an unclosed comment`);
  }
  // Only comments opened at the start of a line count.
  assert.equal(findSnippetAt(splitLines('x = "/*"\n  `$x$`'), { line: 1, character: 4 }), undefined);
});

test('inline math in code next to a definition is not documentation', () => {
  for (const text of ['x = `$pi$`\ndef area(r):', 'let s = "`$pi$`";\nfn area() {}', 'int a; // `$pi$`\nint area();']) {
    assert.deepEqual(findDoc(splitLines(text), 1), [], text);
  }
});

test('fence body under the cursor, also when empty', () => {
  const body = (text: string, line: number, character: number) => findFenceBody(splitLines(text), { line, character });
  const text = `x\n  /// ${F}typst_render\n  /// a\n  /// b\n  /// ${F}\n  /// c\n  /// ${F}typst_render\n  /// \n  /// ${F}`;
  assert.deepEqual(body(text, 3, 7), { code: 'a\nb', prefix: '  /// ', line: 2 });
  assert.deepEqual(body(text, 7, 6), { code: '', prefix: '  /// ', line: 7 });
  for (const [line, character] of [[0, 0], [1, 8], [2, 3], [4, 8], [5, 7], [6, 8], [8, 8]]) {
    assert.equal(body(text, line, character), undefined, `${line}:${character}`);
  }
  assert.equal(body(`/// ${F}typst\n/// a\n/// ${F}`, 1, 5), undefined);
});

test('embedded fences keep columns and count added lines', () => {
  const body = { code: 'a\nb', prefix: '', line: 0 };
  assert.deepEqual(embedFence(body, '#let c = 1\r\n#let d = 2'),
    { text: '#let c = 1\n#let d = 2\na\nb', lineOffset: 2 });
  assert.deepEqual(embedFence(body, ' '), { text: 'a\nb', lineOffset: 0 });
});

test('alt text is the source on one line, escaped and shortened', () => {
  assert.equal(altText('$ a_[i]\n  + b $'), 'Typst: $ a_\\[i\\] + b $');
  const long = altText(`$ ${'x + '.repeat(100)}y $`);
  assert.equal(long.length, 'Typst: '.length + 200);
  assert.ok(long.endsWith('…'));
});
