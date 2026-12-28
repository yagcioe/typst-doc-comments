/**
 * Finds Typst snippets in source text. Knows no particular language: a fence's
 * comment prefix is whatever precedes its opening backticks.
 */

/** A zero-based position. */
export interface Pos {
  line: number;
  character: number;
}

export interface Range {
  start: Pos;
  end: Pos;
}

export interface Snippet {
  code: string;
  range: Range;
  inline?: boolean;
}

export interface FenceBody {
  code: string;
  prefix: string;
  /** The line of the first line of code. */
  line: number;
}

interface Fence {
  prefix: string;
  ticks: number;
  typst: boolean;
}

interface ReadFence extends Snippet {
  typst: boolean;
}

export const MAX_LINES = 200;

// The prefix may contain the markers of LINE_MARKER, such as Doxygen's `!>` and `///<`.
const FENCE = /^([\s/!*#\-;%'<>]*)(`{3,})([^`]*)$/;
const INLINE = /(?<!`)`(\$[^`]*[^`\s$][^`]*\$)`(?!`)/g;

// Markers that also occur as operators or string quotes only count when
// followed by whitespace, a repeated marker or the end of the line.
const LINE_COMMENT = /^\s*(?:\/\/|--(?=[\s\-|^[]|$)|#(?=[\s#!:|]|$)|;(?=[\s;]|$)|%(?=[\s%!]|$)|'(?=[\s']|$)|!(?=[\s!<>]|$))/;
const BLOCK_COMMENT = /^\s*(?:\/\*|\*(?=[\s*/]|$))/;

const BLOCK_DELIMITERS: readonly (readonly [open: string, close: string])[] = [['/*', '*/'], ['{-', '-}'], ['--[[', ']]']];

export function splitLines(text: string): string[] {
  return text.split(/\r\n|\n|\r/);
}

function parseFence(line: string | undefined): Fence | undefined {
  const m = line === undefined ? null : FENCE.exec(line);
  if (!m) return undefined;
  const lang = m[3].trim().split(/[\s,{]/)[0].toLowerCase();
  return { prefix: m[1], ticks: m[2].length, typst: lang === 'typst_render' };
}

/**
 * Reads the fence opened on line `open`. Returns undefined if it is not closed
 * within MAX_LINES or a non-blank line lacks the prefix.
 */
function readFence(lines: readonly string[], open: number): ReadFence | undefined {
  const fence = parseFence(lines[open]);
  if (!fence) return undefined;
  const { prefix, ticks, typst } = fence;
  const barePrefix = prefix.trimEnd();
  const body: string[] = [];
  const last = Math.min(lines.length - 1, open + MAX_LINES);
  for (let i = open + 1; i <= last; i++) {
    const line = lines[i];
    if (line.startsWith(prefix)) {
      const rest = line.slice(prefix.length);
      const close = /^\s*(`{3,})\s*$/.exec(rest);
      if (close && close[1].length >= ticks) {
        return {
          typst,
          code: body.join('\n'),
          range: {
            start: { line: open, character: prefix.length },
            end: { line: i, character: line.trimEnd().length },
          },
        };
      }
      body.push(rest);
    } else if (line.trim() === '' || line.trimEnd() === barePrefix) {
      body.push('');
    } else {
      return undefined;
    }
  }
  return undefined;
}

function inlineSnippets(line: string, lineNumber: number): Snippet[] {
  return Array.from(line.matchAll(INLINE), (m) => ({
    code: m[1],
    inline: true,
    range: {
      start: { line: lineNumber, character: m.index },
      end: { line: lineNumber, character: m.index + m[0].length },
    },
  }));
}

/** The snippet at a cursor position in a source file. */
export function findSnippetAt(lines: readonly string[], pos: Pos): Snippet | undefined {
  const fence = fenceAt(lines, pos.line);
  // Other fences are source code, also when they contain Typst examples.
  if (fence) return fence.typst && fence.code.trim() ? fence : undefined;
  const line = lines[pos.line] ?? '';
  const end = LINE_COMMENT.test(line) || BLOCK_COMMENT.test(line) ? line.length : blockCommentEnd(lines, pos.line);
  if (end === undefined) return undefined;
  return inlineSnippets(line, pos.line).find(({ range }) =>
    range.end.character <= end && pos.character >= range.start.character && pos.character <= range.end.character
  );
}

/**
 * If line `n` lies in a block comment that was opened at the start of a line,
 * returns the column where the comment ends on line `n`, or the length of the
 * line if it continues. Covers comments whose lines have no marker, such as
 * `{- ... -}` or `/* ... *\/` without stars.
 */
function blockCommentEnd(lines: readonly string[], n: number): number | undefined {
  const current = lines[n] ?? '';
  for (let i = n; i >= Math.max(0, n - MAX_LINES); i--) {
    const line = lines[i] ?? '';
    const delimiters = BLOCK_DELIMITERS.find(([open]) => line.trimStart().startsWith(open));
    if (!delimiters) continue;
    // Only the nearest opening counts: if it was closed, line n is code.
    const [open, close] = delimiters;
    const afterOpen = line.indexOf(open) + open.length;
    for (let j = i; j < n; j++) {
      if ((lines[j] ?? '').indexOf(close, j === i ? afterOpen : 0) >= 0) return undefined;
    }
    const end = current.indexOf(close, i === n ? afterOpen : 0);
    return end < 0 ? current.length : end;
  }
  return undefined;
}

/**
 * The code of the Typst fence around a cursor position. Unlike findSnippetAt,
 * this includes empty fences and excludes the fence lines and comment prefix.
 */
export function findFenceBody(lines: readonly string[], pos: Pos): FenceBody | undefined {
  const fence = fenceAt(lines, pos.line);
  if (!fence?.typst || fence.range.start.line === pos.line || fence.range.end.line === pos.line) return undefined;
  const open = fence.range.start.line;
  const prefix = (lines[open] ?? '').slice(0, fence.range.start.character);
  if (pos.character < prefix.length) return undefined;
  return { code: fence.code, prefix, line: open + 1 };
}

/**
 * The fence of any language that contains line `n`, including its fence
 * lines. Fences are read from the top, as in extractAll, so that a fence
 * inside another one, such as a Typst example in a Markdown block, is part
 * of the outer one.
 */
function fenceAt(lines: readonly string[], n: number): ReadFence | undefined {
  for (let i = Math.max(0, n - MAX_LINES); i <= n; i++) {
    const fence = readFence(lines, i);
    if (!fence) continue;
    if (fence.range.end.line >= n) return fence;
    i = fence.range.end.line;
  }
  return undefined;
}

/**
 * The code of a fence as a complete Typst document. Columns stay the same,
 * lines move down by lineOffset.
 */
export function embedFence({ code }: FenceBody, preamble: string): { text: string; lineOffset: number } {
  const before = preamble.trim() ? splitLines(preamble) : [];
  return {
    text: [...before, code].join('\n'),
    lineOffset: before.length,
  };
}

/**
 * All snippets in text already known to be documentation: Markdown from a
 * language server, a comment block or a docstring.
 */
export function extractAll(lines: readonly string[]): Snippet[] {
  const snippets: Snippet[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = readFence(lines, i);
    if (fence) {
      if (fence.typst && fence.code.trim()) snippets.push(fence);
      i = fence.range.end.line;
    } else {
      snippets.push(...inlineSnippets(lines[i] ?? '', i));
    }
  }
  return snippets;
}

/** Net bracket depth of a line, ignoring simple string literals. */
function bracketDelta(line: string): number {
  const code = line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  let depth = 0;
  for (const c of code) {
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
  }
  return depth;
}

const LINE_MARKER = /^\s*(?:\/{2,}[!<]?|-{2,}(?:\s*[|^](?=\s|$))?|#+[!:|]?|;+|%+!?|'+|!+[<>]?)/;

/** Removes the indentation shared by all non-blank lines. */
function dedent(lines: readonly string[]): string[] {
  const indents = lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
  const indent = Math.min(...indents);
  return lines.map((l) => l.slice(indent));
}

/** Dedents text whose first line follows an opening delimiter. */
function dedentAfterFirst(lines: readonly string[]): string[] {
  return [(lines[0] ?? '').trimStart(), ...dedent(lines.slice(1))];
}

/** The text inside a block comment. Expects at least one line. */
function stripBlock(lines: readonly string[], open: string, close: string): string[] {
  const text = [...lines] as [string, ...string[]];
  text[0] = text[0].trimStart().slice(open.length);
  const last = text.length - 1;
  text[last] = text[last].trimEnd().slice(0, -close.length);
  text[0] = text[0].replace(open === '/*' ? /^\*+!?|^!/ : /^\s*[|^](?=\s|$)/, '');
  if (open === '/*') {
    text[last] = text[last].replace(/\*+$/, '');
    // Without a star on every line, stars are list bullets.
    const starred = text.slice(1).every((l) => l.trim() === '' || /^\s*\*(?:\s|$)/.test(l));
    if (starred) for (let i = 1; i <= last; i++) text[i] = text[i].replace(/^\s*\*/, '');
  }
  return dedentAfterFirst(text);
}

const ATTRIBUTE = /^\s*(?:#!?\[|@[\w:]|\[)/;

/**
 * If line `end` is the last line of an attribute or decorator, returns its
 * first line.
 */
function attributeStart(lines: readonly string[], end: number): number | undefined {
  for (let start = end; start >= Math.max(0, end - 50); start--) {
    if (!ATTRIBUTE.test(lines[start])) continue;
    let depth = 0;
    let i = start;
    do depth += bracketDelta(lines[i]);
    while (depth > 0 && ++i <= end);
    if (i === end && depth === 0) return start;
  }
  return undefined;
}

/**
 * The text of the comment block directly above a definition, skipping
 * attributes.
 */
function commentAbove(lines: readonly string[], definition: number): string[] {
  let i = definition - 1;
  while (i >= 0) {
    // `#` lines and `//` lines are comments even if they contain brackets,
    // but `#[...]` is an attribute.
    if (LINE_COMMENT.test(lines[i])) break;
    const start = attributeStart(lines, i);
    if (start === undefined) break;
    i = start - 1;
  }
  if (i < 0) return [];

  const last = lines[i].trimEnd();
  for (const [open, close] of BLOCK_DELIMITERS) {
    if (!last.endsWith(close)) continue;
    for (let j = i; j >= Math.max(0, i - MAX_LINES); j--) {
      if (lines[j].trimStart().startsWith(open)) return stripBlock(lines.slice(j, i + 1), open, close);
      // The block was opened after some code: not a doc comment.
      if (lines[j].includes(open)) break;
    }
  }

  let first = i + 1;
  while (first > 0 && LINE_COMMENT.test(lines[first - 1])) first--;
  return dedent(lines.slice(first, i + 1).map((line) => line.replace(LINE_MARKER, '')));
}

/** The Python docstring directly below a definition. */
function docstringBelow(lines: readonly string[], definition: number): string[] {
  if (!/^\s*(?:async\s+def|def|class)\s/.test(lines[definition] ?? '')) return [];
  let i = definition;
  let depth = 0;
  for (; i < Math.min(lines.length, definition + 100); i++) {
    const code = lines[i].replace(/\s#.*$/, '');
    depth += bracketDelta(code);
    if (depth <= 0 && code.trimEnd().endsWith(':')) break;
  }
  do i++;
  while (i < lines.length && lines[i].trim() === '');

  const open = /^(\s*)([rRuU]?)("""|''')/.exec(lines[i] ?? '');
  if (!open) return [];
  const doc: string[] = [];
  let rest = open[1] + lines[i].slice(open[0].length);
  for (let n = 0; n <= 1000; n++) {
    const end = rest.indexOf(open[3]);
    if (end >= 0) return dedentAfterFirst([...doc, rest.slice(0, end)]);
    doc.push(rest);
    if (++i >= lines.length) break;
    rest = lines[i];
  }
  return [];
}

const TAG = /^\s*[@\\:][a-zA-Z]/;

/**
 * Adds Markdown line breaks outside fences: before tags such as `@param`, or
 * after every line.
 */
function keepLineBreaks(lines: readonly string[], everywhere: boolean): string[] {
  const result = [...lines];
  for (let i = 0; i < lines.length - 1; i++) {
    const fence = readFence(lines, i);
    if (fence) i = fence.range.end.line;
    else if (lines[i].trim() && (everywhere || TAG.test(lines[i + 1]))) result[i] = `${lines[i].trimEnd()}  `;
  }
  return result;
}

/**
 * The documentation of the definition on the given line, as Markdown without
 * comment markers. Empty if it contains no snippets.
 */
export function findDoc(lines: readonly string[], definition: number): string[] {
  const above = commentAbove(lines, definition);
  if (extractAll(above).length) return keepLineBreaks(above, false);
  // Docstring sections such as "Args:" rely on their line breaks.
  const below = docstringBelow(lines, definition);
  return extractAll(below).length ? keepLineBreaks(below, true) : [];
}

const MAX_ALT_TEXT = 200;

/**
 * The alt text of a snippet's image: its source on one line. Shown where the
 * image cannot be loaded, such as on another machine, and read by screen
 * readers.
 */
export function altText(code: string): string {
  const text = code.replace(/\s+/g, ' ').trim();
  const short = text.length > MAX_ALT_TEXT ? `${text.slice(0, MAX_ALT_TEXT - 1)}…` : text;
  return `Typst: ${short.replace(/[\\[\]]/g, '\\$&')}`;
}

/**
 * Replaces snippets in Markdown. Fenced ones become paragraphs of their own.
 * @param snippets as returned by extractAll(lines)
 * @param replacements one for each snippet
 */
export function replaceSnippets(
  lines: readonly string[], snippets: readonly Snippet[], replacements: readonly string[]
): string {
  const result = [...lines];
  // Backwards, so that earlier positions stay valid.
  for (let i = snippets.length - 1; i >= 0; i--) {
    const { inline, range: { start, end } } = snippets[i];
    if (inline) {
      const line = result[start.line];
      result[start.line] = line.slice(0, start.character) + replacements[i] + line.slice(end.character);
    } else {
      // Four spaces would make it a code block.
      const indent = ' '.repeat(Math.min(start.character, 3));
      result.splice(start.line, end.line - start.line + 1, '', indent + replacements[i], '');
    }
  }
  return result.join('\n');
}
