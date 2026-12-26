'use strict';

const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdir } = require('node:fs/promises');

const TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 64 * 1024 * 1024;

/** An error whose message is meant to be shown to the user. */
class TypstError extends Error {}

/**
 * @typedef {{ textSize: number, textColor: string, preamble: string, inline?: boolean }} Style
 *   inline: crop tightly, for use within a line of text.
 * @typedef {{ source: string, preambleStart: number, snippetStart: number }} Source
 *   preambleStart and snippetStart count the lines before each part.
 */

/**
 * @param {{ code: string }} snippet
 * @param {Style} style
 * @returns {Source}
 */
function buildSource(snippet, style) {
  // Glyphs may reach beyond their line, by an amount that grows with the text
  // size. Blocks get a margin in em, which also follows a size set at the start
  // of the snippet. Inline images are cropped tightly, so lines must fit glyphs.
  const page = style.inline
    ? 'margin: (x: 1pt, top: 2pt, bottom: 0.5pt)'
    : 'margin: (x: 6pt, y: 2pt + 0.6em)';
  const edges = style.inline ? ', top-edge: "bounds", bottom-edge: "bounds"' : '';
  const setup = [
    `#set page(width: auto, height: auto, ${page}, fill: none)${style.inline ? '; #set par(leading: 0pt)' : ''}`,
    `#set text(size: ${Number(style.textSize) || 11}pt, fill: rgb("${style.textColor}")${edges})`,
  ];
  const preamble = style.preamble.trim() ? style.preamble.split(/\r\n|\n|\r/) : [];
  return {
    source: [...setup, ...preamble, snippet.code].join('\n'),
    preambleStart: setup.length,
    snippetStart: setup.length + preamble.length,
  };
}

/**
 * Rewrites the CLI's short diagnostics to refer to lines of the snippet.
 * @param {string} stderr
 * @param {Source} source
 */
function formatErrors(stderr, source) {
  const messages = [];
  for (const line of stderr.split(/\r?\n/)) {
    const m = /<stdin>:(\d+):\d+: (error|warning): (.*)$/.exec(line);
    if (!m) {
      if (line.trim() && !/: warning: |^warning: /.test(line)) messages.push(line.trim());
      continue;
    }
    if (m[2] === 'warning') continue;
    const n = Number(m[1]);
    if (n > source.snippetStart) {
      messages.push(`line ${n - source.snippetStart}: ${m[3]}`);
    } else if (n > source.preambleStart) {
      messages.push(`preamble line ${n - source.preambleStart}: ${m[3]}`);
    } else {
      messages.push(m[3]);
    }
  }
  return messages.join('\n') || 'Typst failed without an error message.';
}

/**
 * Compiles to SVG. `root` is an otherwise empty folder, so that snippets cannot
 * read project files.
 * @param {string} typstPath
 * @param {Source} source
 * @param {string} root
 * @returns {Promise<string>}
 */
async function compile(typstPath, source, root) {
  await mkdir(root, { recursive: true });
  const args = ['compile', '--root', root, '--format', 'svg', '--diagnostic-format', 'short', '-', '-'];
  // cwd matters too: Windows looks for executables there first.
  const options = { cwd: root, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true };
  return new Promise((resolve, reject) => {
    const child = execFile(typstPath, args, options, (error, stdout, stderr) => {
      if (!error) resolve(stdout);
      else if (error.code === 'ENOENT') {
        reject(new TypstError(
          `Typst CLI not found ("${typstPath}"). Install it from https://typst.app/open-source/ ` +
          'or set "typstDocComments.typstPath". Restart VS Code after changing the PATH.'
        ));
      } else if (typeof error.code === 'string') {
        reject(new TypstError(`Could not run "${typstPath}": ${error.message}`));
      } else if (error.killed) {
        reject(new TypstError(`Typst did not finish within ${TIMEOUT_MS / 1000} seconds.`));
      } else reject(new TypstError(formatErrors(stderr, source)));
    });
    // The process may exit without reading its input; the callback reports why.
    child.stdin?.on('error', () => {});
    child.stdin?.end(source.source);
  });
}

/** @param {string} typstPath @param {string} source */
function hash(typstPath, source) {
  return createHash('sha256').update(typstPath).update('\0').update(source).digest('hex');
}

module.exports = { TypstError, buildSource, formatErrors, compile, hash };
