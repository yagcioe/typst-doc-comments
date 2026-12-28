import test from 'node:test';
import assert from 'node:assert/strict';
import { docs, docstring, INLINE, lines, rendered, testSamples } from '../helpers';

testSamples('Python', {
  '# above a decorator': lines('# ', ['@functools.cache', 'def area(r):']),
  'docstring of a function': docstring('def area(r):', 'r"""', '"""'),
  "docstring with '''": docstring('def area(r):', "r'''", "'''"),
  'docstring of a class': docstring('class Circle:', 'r"""', '"""'),
  'docstring of an async method': docstring('    async def area(self) -> float:', 'r"""', '"""', '        '),
});

test('Python: docstring after a signature over several lines', () => {
  const text = `# note\nasync def f(\n    a: int = (1),  # c:\n) -> dict[str, int]:\n    r'''\n    \`\`\`typst_render\n    a\n\n    b\n    \`\`\`\n    '''\n    x = '\`$no$\`'`;
  assert.deepEqual(docs(text, 1), ['a\n\nb']);
  assert.deepEqual(docs(`def f(a):\n    r"""Doc \`${INLINE}\`."""`, 0), [INLINE]);
});

test('Python: strings in the body are not docstrings', () => {
  assert.deepEqual(docs('def f():\n    x = r"""`$x$`"""', 0), []);
});

test('Python: a comment above belongs to the definition directly below it', () => {
  assert.deepEqual(docs('# `$x$`\n@cache\ndef f(): pass', 2), ['$x$']);
  assert.deepEqual(docs('# `$x$`\n@cache\ndef e(): return (1)\ndef f(): pass', 3), []);
});

test('Python: docstring sections keep their line breaks', () => {
  assert.equal(
    rendered('def f():\n    r"""Doc `$x$`.\n\n    Args:\n        a: b\n\n        ```typst_render\n        y\n        ```\n    """', 0).trimEnd(),
    'Doc <$x$>.  \n\nArgs:  \n    a: b  \n\n\n   <y>'
  );
});
