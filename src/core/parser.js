'use strict';

/**
 * Finds Typst snippets in source text. Knows no particular language: a fence's
 * comment prefix is whatever precedes its opening backticks.
 *
 * @typedef {{ line: number, character: number }} Pos zero-based
 * @typedef {{ start: Pos, end: Pos }} Range
 * @typedef {{ code: string, range: Range, inline?: boolean }} Snippet
 * @typedef {{ code: string, prefix: string, line: number }} FenceBody
 *   line is that of the first line of code.
 */

const MAX_LINES = 200;

const FENCE = /^([\s/!*#\-;%']*)(`{3,})([^`]*)$/;
const INLINE = /(?<!`)`(\$[^`]*[^`\s$][^`]*\$)`(?!`)/g;

// Markers that also occur as operators or string quotes only count when
// followed by whitespace, a repeated marker or the end of the line.
const LINE_COMMENT = /^\s*(?:\/\/|--(?=[\s\-|^[]|$)|#(?=[\s#!:|]|$)|;(?=[\s;]|$)|%(?=[\s%!]|$)|'(?=[\s']|$)|!(?=[\s!<>]|$))/;
const BLOCK_COMMENT = /^\s*(?:\/\*|\*(?=[\s*/]|$))/;

const BLOCK_DELIMITERS = [['/*', '*/'], ['{-', '-}'], ['--[[', ']]']];

/** @param {string} text */
function splitLines(text) {
  return text.split(/\r\n|\n|\r/);
}

/** @param {string} line */
function parseFence(line) {
  const m = FENCE.exec(line);
  if (!m) return undefined;
  const lang = m[3].trim().split(/[\s,{]/)[0].toLowerCase();
  return { prefix: m[1], ticks: m[2].length, typst: lang === 'typst_render' };
}

/**
 * Reads the fence opened on line `open`. Returns undefined if it is not closed
 * within MAX_LINES or a non-blank line lacks the prefix.
 * @param {string[]} lines
 * @param {number} open
 */
function readFence(lines, open) {
  const fence = parseFence(lines[open]);
  if (!fence) return undefined;
  const { prefix, ticks, typst } = fence;
  const barePrefix = prefix.trimEnd();
  const body = [];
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

/**
 * @param {string} line
 * @param {number} lineNumber
 * @returns {Snippet[]}
 */
function inlineSnippets(line, lineNumber) {
  return Array.from(line.matchAll(INLINE), (m) => ({
    code: m[1],
    inline: true,
    range: {
      start: { line: lineNumber, character: m.index },
      end: { line: lineNumber, character: m.index + m[0].length },
    },
  }));
}

/**
 * The snippet at a cursor position in a source file.
 * @param {string[]} lines
 * @param {Pos} pos
 * @returns {Snippet | undefined}
 */
function findSnippetAt(lines, pos) {
  for (let i = pos.line; i >= Math.max(0, pos.line - MAX_LINES); i--) {
    if (!parseFence(lines[i])?.typst) continue;
    const found = readFence(lines, i);
    if (found && found.range.end.line >= pos.line) {
      return found.code.trim() ? found : undefined;
    }
  }
  const line = lines[pos.line] ?? '';
  if (!LINE_COMMENT.test(line) && !BLOCK_COMMENT.test(line)) return undefined;
  return inlineSnippets(line, pos.line).find(
    ({ range }) => pos.character >= range.start.character && pos.character <= range.end.character
  );
}

/**
 * The code of the Typst fence around a cursor position. Unlike findSnippetAt,
 * this includes empty fences and excludes the fence lines and comment prefix.
 * @param {string[]} lines
 * @param {Pos} pos
 * @returns {FenceBody | undefined}
 */
function findFenceBody(lines, pos) {
  for (let i = pos.line - 1; i >= Math.max(0, pos.line - MAX_LINES); i--) {
    if (!parseFence(lines[i])?.typst) continue;
    const found = readFence(lines, i);
    if (!found || found.range.end.line <= pos.line) continue;
    const prefix = lines[i].slice(0, found.range.start.character);
    if (pos.character < prefix.length) return undefined;
    return { code: found.code, prefix, line: i + 1 };
  }
  return undefined;
}

/**
 * The code of a fence as a complete Typst document. Columns stay the same,
 * lines move down by lineOffset.
 * @param {FenceBody} body
 * @param {string} preamble
 */
function embedFence({ code }, preamble) {
  const before = preamble.trim() ? splitLines(preamble) : [];
  return {
    text: [...before, code].join('\n'),
    lineOffset: before.length,
  };
}

/**
 * All snippets in text already known to be documentation: Markdown from a
 * language server, a comment block or a docstring.
 * @param {string[]} lines
 * @returns {Snippet[]}
 */
function extractAll(lines) {
  /** @type {Snippet[]} */
  const snippets = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = readFence(lines, i);
    if (fence) {
      if (fence.typst && fence.code.trim()) snippets.push(fence);
      i = fence.range.end.line;
    } else {
      snippets.push(...inlineSnippets(lines[i], i));
    }
  }
  return snippets;
}

/** Net bracket depth of a line, ignoring simple string literals. @param {string} line */
function bracketDelta(line) {
  const code = line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  let depth = 0;
  for (const c of code) {
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
  }
  return depth;
}

const LINE_MARKER = /^\s*(?:\/{2,}[!<]?|-{2,}(?:\s*[|^](?=\s|$))?|#+[!:|]?|;+|%+!?|'+|!+[<>]?)/;

/** Removes the indentation shared by all non-blank lines. @param {string[]} lines */
function dedent(lines) {
  const indents = lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
  const indent = Math.min(...indents);
  return lines.map((l) => l.slice(indent));
}

/** Dedents text whose first line follows an opening delimiter. @param {string[]} lines */
function dedentAfterFirst(lines) {
  return [lines[0].trimStart(), ...dedent(lines.slice(1))];
}

/**
 * The text inside a block comment.
 * @param {string[]} lines
 * @param {string} open
 * @param {string} close
 */
function stripBlock(lines, open, close) {
  const text = [...lines];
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
 * @param {string[]} lines
 * @param {number} end
 */
function attributeStart(lines, end) {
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
 * @param {string[]} lines
 * @param {number} definition
 * @returns {string[]}
 */
function commentAbove(lines, definition) {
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

/**
 * The Python docstring directly below a definition.
 * @param {string[]} lines
 * @param {number} definition
 * @returns {string[]}
 */
function docstringBelow(lines, definition) {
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
  const doc = [];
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
 * @param {string[]} lines
 * @param {boolean} everywhere
 */
function keepLineBreaks(lines, everywhere) {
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
 * @param {string[]} lines
 * @param {number} definition
 * @returns {string[]}
 */
function findDoc(lines, definition) {
  const above = commentAbove(lines, definition);
  if (extractAll(above).length) return keepLineBreaks(above, false);
  // Docstring sections such as "Args:" rely on their line breaks.
  const below = docstringBelow(lines, definition);
  return extractAll(below).length ? keepLineBreaks(below, true) : [];
}

/**
 * Replaces snippets in Markdown. Fenced ones become paragraphs of their own.
 * @param {string[]} lines
 * @param {Snippet[]} snippets as returned by extractAll(lines)
 * @param {string[]} replacements one for each snippet
 */
function replaceSnippets(lines, snippets, replacements) {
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

module.exports = {
  MAX_LINES, splitLines, findSnippetAt, findFenceBody, embedFence, extractAll, findDoc, replaceSnippets,
};
