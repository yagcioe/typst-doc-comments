// Shared checks for the tests of each language: the same documentation, written
// in the language's doc comment style, above or below a definition.
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitLines, findSnippetAt, extractAll, findDoc, replaceSnippets } from '../../src/core/parser';

export const INLINE = '$pi r^2$';
/** With a blank line and indentation, which the fence must keep. */
export const BLOCK = '$ A = integral_0^r\n\n  2 pi rho dif rho $';
const BODY = [`Area of a circle, \`${INLINE}\`.`, '', '```typst_render', ...BLOCK.split('\n'), '```'];
const RENDERED = `Area of a circle, <${INLINE}>.\n\n\n<${BLOCK}>`;

export interface Sample {
  text: string;
  /** The line of the definition that the comment documents. */
  definition: number;
  /** A docstring rather than a comment: not shown on hover over inline math, and keeps its line breaks. */
  docstring?: boolean;
}

function sample(comment: string[], definition: string[] | string): Sample {
  const code = [definition].flat();
  return { text: [...comment, ...code].join('\n'), definition: comment.length + code.length - 1 };
}

/**
 * Line comments above the definition, which may span several lines, such as
 * attributes and the signature. `first` replaces the prefix on the first line.
 */
export function lines(prefix: string, definition: string[] | string, first = prefix): Sample {
  return sample(BODY.map((line, i) => ((i === 0 ? first : prefix) + line).trimEnd()), definition);
}

/** A block comment above the definition, with `prefix` before each inner line. */
export function block(open: string, prefix: string, close: string, definition: string[] | string): Sample {
  return sample([open, ...BODY.map((line) => (prefix + line).trimEnd()), close], definition);
}

/**
 * A docstring below the definition, which ends with `signature`'s last line.
 * The docstring is indented by `indent`.
 */
export function docstring(signature: string[] | string, open: string, close: string, indent = '    '): Sample {
  const head = [signature].flat();
  const doc = [`${indent}${open}`, ...BODY.map((line) => (indent + line).trimEnd()), `${indent}${close}`];
  return { text: [...head, ...doc].join('\n'), definition: 0, docstring: true };
}

/** Registers the checks for each sample, named after the language and the sample. */
export function testSamples(language: string, samples: Record<string, Sample>): void {
  for (const [name, { text, definition, docstring = false }] of Object.entries(samples)) {
    for (const eol of ['\n', '\r\n']) {
      test(`${language} ${name}, ${eol === '\n' ? 'LF' : 'CRLF'}`, async (t) => {
        await check(t, splitLines(text.replace(/\n/g, eol)), definition, docstring);
      });
    }
  }
}

async function check(t: test.TestContext, source: string[], definition: number, docstring: boolean): Promise<void> {
  const lineOf = (part: string) => source.findIndex((l) => l.includes(part));

  // Docstrings are not comments, so only hovers over the symbol show their inline math.
  if (!docstring) {
    await t.test('hover over inline math', () => {
      const line = lineOf(INLINE);
      const column = source[line].indexOf(INLINE);
      assert.equal(findSnippetAt(source, { line, character: column + 1 })?.code, INLINE);
      assert.equal(findSnippetAt(source, { line, character: column - 3 }), undefined, 'before the math');
    });
  }

  await t.test('hover over each line of the block', () => {
    const open = lineOf('```typst_render');
    const close = source.findIndex((l, i) => i > open && l.trimEnd().endsWith('```'));
    const range = {
      start: { line: open, character: source[open].indexOf('```') },
      end: { line: close, character: source[close].trimEnd().length },
    };
    for (let line = open; line <= close; line++) {
      const snippet = findSnippetAt(source, { line, character: 0 });
      assert.equal(snippet?.code, BLOCK, `line ${line}`);
      assert.deepEqual(snippet.range, range);
    }
    assert.notEqual(findSnippetAt(source, { line: close + 1, character: 0 })?.code, BLOCK, 'after the block');
  });

  await t.test('hover over the symbol', () => {
    const doc = findDoc(source, definition);
    const snippets = extractAll(doc);
    assert.deepEqual(snippets.map((s) => s.code), [INLINE, BLOCK]);
    const rendered = replaceSnippets(doc, snippets, snippets.map((s) => `<${s.code}>`)).trim();
    assert.equal(rendered, docstring ? RENDERED.replace('.\n', '.  \n') : RENDERED);
  });
}

/** The snippets shown when hovering over the symbol defined on `line`. */
export const docs = (text: string, line: number) => extractAll(findDoc(splitLines(text), line)).map((s) => s.code);

/** The documentation of the symbol on `line`, with each snippet replaced by `<code>`. */
export function rendered(text: string, line: number): string {
  const doc = findDoc(splitLines(text), line);
  const snippets = extractAll(doc);
  return replaceSnippets(doc, snippets, snippets.map((s) => `<${s.code}>`));
}
