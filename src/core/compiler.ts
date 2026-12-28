import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';

const TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 64 * 1024 * 1024;

/** An error whose message is meant to be shown to the user. */
export class TypstError extends Error {}

export interface Style {
  textSize: number;
  textColor: string;
  preamble: string;
  /** Crop tightly, for use within a line of text. */
  inline?: boolean | undefined;
}

export interface Source {
  source: string;
  /** Number of lines before the preamble. */
  preambleStart: number;
  /** Number of lines before the snippet. */
  snippetStart: number;
}

export function buildSource(snippet: { code: string }, style: Style): Source {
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
  const preamble = String(style.preamble ?? '');
  const preambleLines = preamble.trim() ? preamble.split(/\r\n|\n|\r/) : [];
  return {
    source: [...setup, ...preambleLines, snippet.code].join('\n'),
    preambleStart: setup.length,
    snippetStart: setup.length + preambleLines.length,
  };
}

/** Rewrites the CLI's short diagnostics to refer to lines of the snippet. */
export function formatErrors(stderr: string, source: Source): string {
  const messages: string[] = [];
  for (const line of stderr.split(/\r?\n/)) {
    const m = /<stdin>:(\d+):\d+: (error|warning): (.*)$/.exec(line);
    if (!m) {
      if (line.trim() && !/: warning: |^warning: /.test(line)) messages.push(line.trim());
      continue;
    }
    const [, lineNumber, severity, message] = m;
    if (severity === 'warning') continue;
    const n = Number(lineNumber);
    if (n > source.snippetStart) {
      messages.push(`line ${n - source.snippetStart}: ${message}`);
    } else if (n > source.preambleStart) {
      messages.push(`preamble line ${n - source.preambleStart}: ${message}`);
    } else {
      messages.push(message);
    }
  }
  return messages.join('\n') || 'Typst failed without an error message.';
}

/**
 * Compiles to SVG. `root` is an otherwise empty folder, so that snippets cannot
 * read project files.
 */
export async function compile(typstPath: string, source: Source, root: string): Promise<string> {
  await mkdir(root, { recursive: true });
  const args = ['compile', '--root', root, '--format', 'svg', '--diagnostic-format', 'short', '-', '-'];
  // cwd matters too: Windows looks for executables there first.
  const options = { cwd: root, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true, encoding: 'utf8' } as const;
  return new Promise<string>((resolve, reject) => {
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

export function hash(typstPath: string, source: string): string {
  return createHash('sha256').update(typstPath).update('\0').update(source).digest('hex');
}
