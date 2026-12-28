import test from 'node:test';
import assert from 'node:assert/strict';
import { splitLines, findSnippetAt, findFenceBody, embedFence, extractAll, findDoc, replaceSnippets } from '../src/core/parser';

const at = (text: string, line: number, character = 0) => findSnippetAt(splitLines(text), { line, character });
const docs = (text: string, line: number) => extractAll(findDoc(splitLines(text), line)).map((s) => s.code);

const F = '```';
const styles: Record<string, [prefix: string, before: string, after?: string]> = {
  'Rust ///': ['/// ', ''],
  'Rust //!': ['//! ', ''],
  'JSDoc': [' * ', '/**\n', '\n */'],
  'Python docstring': ['    ', 'def f():\n    r"""Doc.\n', '\n    """'],
  'Go //': ['// ', ''],
  'Lua/Haskell --': ['-- ', ''],
  'indented ///': ['    /// ', ''],
};
for (const [name, [p, before, after = '']] of Object.entries(styles)) {
  for (const eol of ['\n', '\r\n']) {
    test(`${name}, ${eol === '\n' ? 'LF' : 'CRLF'}`, () => {
      const body = [`${p}${F}typst_render`, `${p}x^2`, p.trimEnd(), `${p}  + y`, `${p}${F}`].join('\n');
      const text = (before + body + after).replace(/\n/g, eol);
      const first = before.split('\n').length - 1;
      for (let i = 0; i < 5; i++) {
        const s = at(text, first + i);
        assert.equal(s?.code, 'x^2\n\n  + y');
        assert.deepEqual(s?.range, {
          start: { line: first, character: p.length },
          end: { line: first + 4, character: p.length + 3 },
        });
      }
      assert.equal(at(text, first + 5), undefined);
    });
  }
}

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

test('comment above, skipping attributes and decorators', () => {
  assert.deepEqual(docs('/// `$x$`\n#[inline]\nfn f() {}', 2), ['$x$']);
  assert.deepEqual(docs('/// `$x$`\n#[cfg(any(\n    test,\n    feature = "a)"\n))]\n#[inline]\nfn f() {}', 6), ['$x$']);
  assert.deepEqual(docs('/**\n * `$x$`\n */\n@Component({\n  a: [1],\n})\nclass A {}', 6), ['$x$']);
  assert.deepEqual(docs('/** `$x$` */\n[[nodiscard]]\nint f();', 2), ['$x$']);
  assert.deepEqual(docs('# `$x$`\n@cache\ndef f(): pass', 2), ['$x$']);
  assert.deepEqual(docs('{- | `$x$`\n-}\nf = 1', 2), ['$x$']);
});

test('comment must be directly above and belong to the definition', () => {
  assert.deepEqual(docs('/// `$x$`\n\nfn f() {}', 2), []);
  assert.deepEqual(docs('/// `$x$`\nfn e() {}\nfn f() {}', 2), []);
  assert.deepEqual(docs('int a; /* `$x$` */\nint f();', 1), []);
  assert.deepEqual(docs('# `$x$`\n@cache\ndef e(): return (1)\ndef f(): pass', 3), []);
  assert.deepEqual(docs('fn f() {}', 0), []);
});

test('Python docstring below', () => {
  assert.deepEqual(docs('def f(a):\n    r"""Doc `$x$`."""', 0), ['$x$']);
  assert.deepEqual(
    docs(`# note\nasync def f(\n    a: int = (1),  # c:\n) -> dict[str, int]:\n    r'''\n    ${F}typst_render\n    a\n\n    b\n    ${F}\n    '''\n    x = '\`$no$\`'`, 1),
    ['a\n\nb']
  );
  assert.deepEqual(docs('def f():\n    x = r"""`$x$`"""', 0), []);
});

const rendered = (text: string, line: number) => {
  const doc = findDoc(splitLines(text), line);
  const snippets = extractAll(doc);
  return replaceSnippets(doc, snippets, snippets.map((s) => `<${s.code}>`));
};

test('snippets are replaced in place, without comment markers', () => {
  const expected = 'A <$a$> b <$c$>.\n\n\n<x>\n\nEnd';
  const body = ['A `$a$` b `$c$`.', '', `${F}typst_render`, 'x', F, 'End'];
  const prefixed = (p: string) => body.map((l) => (p + l).trimEnd()).join('\n');
  assert.equal(rendered(`${prefixed('/// ')}\nfn f() {}`, 6), expected);
  assert.equal(rendered(`${prefixed('-- ')}\nf = 1`, 6), expected);
  assert.equal(rendered(`/**\n${prefixed(' * ')}\n */\nf()`, 8).trim(), expected);
  assert.equal(rendered(`/*\n${prefixed('  ')}\n*/\nf()`, 8).trim(), expected);
});

test('list bullets, tags and docstring lines keep their structure', () => {
  assert.equal(rendered('/*\n  `$x$`\n  * a\n*/\nf()', 4).trim(), '<$x$>\n* a');
  assert.equal(rendered('/**\n * `$x$`\n * @param a\n */\nf()', 4).trim(), '<$x$>  \n@param a');
  assert.equal(
    rendered(`def f():\n    r"""Doc \`$x$\`.\n\n    Args:\n        a: b\n\n        ${F}typst_render\n        y\n        ${F}\n    """`, 0).trimEnd(),
    'Doc <$x$>.  \n\nArgs:  \n    a: b  \n\n\n   <y>'
  );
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
