// The same documentation in the doc comment style of many languages, each with
// a definition below it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitLines, findSnippetAt, extractAll, findDoc, replaceSnippets } from '../src/core/parser';

const INLINE = '$pi r^2$';
const BLOCK = '$ A = integral_0^r 2 pi rho dif rho $';
const BODY = [`Area of a circle, \`${INLINE}\`.`, '', '```typst_render', BLOCK, '```'];
const RENDERED = `Area of a circle, <${INLINE}>.\n\n\n<${BLOCK}>`;

interface Sample {
  text: string;
  /** The line of the definition that the comment documents. */
  definition: number;
  /** A docstring rather than a comment: not shown on hover over inline math, and keeps its line breaks. */
  docstring?: boolean;
  /** Known gaps: why hovering over the inline math or the block itself does not work yet. */
  todo?: { inline?: string; block?: string };
}

const NO_LINE_MARKER = 'only lines that start with a comment marker are searched for inline math';

/** Line comments above the definition. `first` replaces the prefix on the first line. */
function lines(prefix: string, definition: string[] | string, first = prefix): Sample {
  const comment = BODY.map((line, i) => ((i === 0 ? first : prefix) + line).trimEnd());
  return { text: [...comment, ...[definition].flat()].join('\n'), definition: comment.length + [definition].flat().length - 1 };
}

/** A block comment above the definition, with `prefix` before each inner line. */
function block(open: string, prefix: string, close: string, definition: string[] | string): Sample {
  const comment = [open, ...BODY.map((line) => (prefix + line).trimEnd()), close];
  return { text: [...comment, ...[definition].flat()].join('\n'), definition: comment.length + [definition].flat().length - 1 };
}

const samples: Record<string, Sample> = {
  'C# ///': lines('/// ', 'public static double Area(double r) => Math.PI * r * r;'),
  'C# /// with attribute': lines('/// ', ['[Pure]', 'public static double Area(double r) => Math.PI * r * r;']),
  'F# ///': lines('/// ', 'let area r = Math.PI * r * r'),
  'Swift ///': lines('/// ', ['@inlinable', 'func area(r: Double) -> Double {']),
  'Dart ///': lines('/// ', 'double area(double r) => pi * r * r;'),
  'Zig ///': lines('/// ', 'pub fn area(r: f64) f64 {'),
  'Solidity ///': lines('/// ', 'function area(uint r) public pure returns (uint) {'),
  'C++ ///': lines('/// ', ['[[nodiscard]]', 'double area(double r);']),
  'C++ //!': lines('//! ', 'double area(double r);'),
  'Java /**': block('/**', ' * ', ' */', ['@Override', '@SuppressWarnings({"unchecked", "rawtypes"})', 'public double area(double r) {']),
  'Kotlin /**': block('/**', ' * ', ' */', ['@JvmStatic', 'fun area(r: Double): Double = PI * r * r']),
  'Scala /**': block('/**', '  * ', '  */', 'def area(r: Double): Double = math.Pi * r * r'),
  'PHP /** with attribute': block('/**', ' * ', ' */', ['#[Pure]', 'function area(float $r): float {']),
  'C /*!': block('/*!', ' * ', ' */', 'double area(double r);'),
  'C /* without stars': { ...block('/*', '   ', '*/', 'double area(double r);'), todo: { inline: NO_LINE_MARKER } },
  'Objective-C /**': block('/**', ' * ', ' */', '- (double)area:(double)r;'),
  'CSS /**': block('/**', ' * ', ' */', '.circle {'),
  'Rust /**': block('/**', ' * ', ' */', ['#[inline]', 'pub fn area(r: f64) -> f64 {']),
  'Ruby #': lines('# ', 'def area(r)'),
  'Elixir #': lines('# ', 'def area(r), do: :math.pi() * r * r'),
  'Shell #': lines('# ', 'area() {'),
  'Perl #': lines('# ', 'sub area {'),
  'Julia #': lines('# ', 'function area(r)'),
  'Nix #': lines('# ', 'area = r: 3.14 * r * r;'),
  'PowerShell #': lines('# ', 'function Get-Area {'),
  'GDScript ##': lines('## ', 'func area(r: float) -> float:'),
  'Python # above decorator': lines('# ', ['@functools.cache', 'def area(r):']),
  'Python docstring of a class': {
    text: ['class Circle:', '    r"""', ...BODY.map((l) => `    ${l}`.trimEnd()), '    """'].join('\n'),
    definition: 0,
    docstring: true,
  },
  'Python docstring after a long signature': {
    text: ['def area(', '    r: float,', ') -> float:', `    r"""${BODY[0]}`, ...BODY.slice(1).map((l) => `    ${l}`.trimEnd()), '    """'].join('\n'),
    definition: 0,
    docstring: true,
  },
  'Haskell -- |': lines('-- ', 'area :: Double -> Double', '-- | '),
  'Haskell {- |': { ...block('{- |', '  ', '-}', 'area :: Double -> Double'), todo: { inline: NO_LINE_MARKER } },
  'Elm {-|': { ...block('{-|', '', '-}', 'area : Float -> Float'), todo: { inline: NO_LINE_MARKER } },
  'Lua ---': lines('--- ', 'local function area(r)'),
  'Lua --[[': { ...block('--[[', '  ', ']]', 'function area(r)'), todo: { inline: NO_LINE_MARKER } },
  'SQL --': lines('-- ', 'CREATE FUNCTION area(r float) RETURNS float'),
  'Clojure ;;': lines(';; ', '(defn area [r]'),
  'Common Lisp ;;;': lines(';;; ', '(defun area (r)'),
  'Assembly ;': lines('; ', 'area:'),
  'Erlang %%': lines('%% ', 'area(R) ->'),
  'MATLAB %': lines('% ', 'function a = area(r)'),
  "VB.NET '''": lines("''' ", 'Function Area(r As Double) As Double'),
  'Fortran !>': { ...lines('!> ', 'function area(r)'), todo: { block: 'a fence prefix may not contain ">"' } },
  'Fortran !': lines('! ', 'function area(r)'),
};

for (const [name, { text, definition, docstring, todo }] of Object.entries(samples)) {
  test(name, async (t) => {
    const source = splitLines(text);
    const lineOf = (part: string) => source.findIndex((l) => l.includes(part));

    // Docstrings are not comments, so only hovers over the symbol show their inline math.
    if (!docstring) {
      await t.test('hover over inline math', { todo: todo?.inline ?? false }, () => {
        const line = lineOf(INLINE);
        assert.equal(findSnippetAt(source, { line, character: source[line].indexOf(INLINE) + 1 })?.code, INLINE);
      });
    }

    await t.test('hover over the block', { todo: todo?.block ?? false }, () => {
      const line = lineOf('integral');
      assert.equal(findSnippetAt(source, { line, character: source[line].length })?.code, BLOCK);
    });

    await t.test('hover over the symbol', () => {
      const doc = findDoc(source, definition);
      const snippets = extractAll(doc);
      assert.deepEqual(snippets.map((s) => s.code), [INLINE, BLOCK]);
      const expected = docstring ? RENDERED.replace('.\n', '.  \n') : RENDERED;
      assert.equal(replaceSnippets(doc, snippets, snippets.map((s) => `<${s.code}>`)).trim(), expected);
    });
  });
}

test('inline math in code next to a definition is not documentation', () => {
  for (const text of [
    'x = `$pi$`\ndef area(r):',
    'let s = "`$pi$`";\nfn area() {}',
    'int a; // `$pi$`\nint area();',
  ]) {
    assert.deepEqual(findDoc(splitLines(text), 1), [], text);
  }
});
