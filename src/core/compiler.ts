import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { MATH_TEXT_RULE, fontRules } from './fonts';

const TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 64 * 1024 * 1024;

/** An error whose message is meant to be shown to the user. */
export class TypstError extends Error {}

/** The Typst CLI could not be found. */
export class TypstNotFound extends TypstError {
  constructor(readonly typstPath: string) {
    super(
      `Typst CLI not found ("${typstPath}"). Install it from https://typst.app/open-source/ ` +
      'or set "typstDocComments.typstPath". Restart VS Code after changing the PATH.'
    );
  }
}

export interface Style {
  textSize: number;
  textColor: string;
  /** Color of the page, or none for a transparent one. */
  preamble: string;
  /** Crop tightly, for use within a line of text. */
  inline?: boolean | undefined;
  /**
   * Whether an inline image reaches as far below its baseline as above it, for
   * an HTML image whose middle sits on the baseline. Default true.
   */
  center?: boolean | undefined;
  /** The version of the Typst CLI, if known. Newer versions support more elements. */
  version?: Version | undefined;
  /** Font families for text and for code, most preferred first. Typst's own fonts follow. */
  fonts?: { text: readonly string[]; code: readonly string[] } | undefined;
}

/** Major and minor version. */
export type Version = readonly [major: number, minor: number];

const atLeast = (version: Version | undefined, major: number, minor: number) =>
  version !== undefined && (version[0] > major || (version[0] === major && version[1] >= minor));

/**
 * Rules that draw default strokes in the text color, which Typst draws in
 * black. Strokes chosen in the snippet or preamble stay as they are, and
 * filled shapes, which have no default stroke, keep having none.
 */
function strokeRules(color: string, version: Version | undefined): string[] {
  const shapes = ['rect', 'square', 'circle', 'ellipse', 'polygon', ...(atLeast(version, 0, 13) ? ['curve'] : [])];
  return [
    `#set line(stroke: ${color}); #set table(stroke: ${color})`,
    shapes.map((shape) => `#show ${shape}.where(fill: none, stroke: auto): set ${shape}(stroke: ${color})`).join('; '),
  ];
}

export interface Source {
  source: string;
  /** Whether the image has as much room below the baseline as above it, so that its middle can sit on the baseline. */
  centered: boolean;
  /** Number of lines before the preamble. */
  preambleStart: number;
  /** Number of lines before the snippet. */
  snippetStart: number;
}

/**
 * Pads the content so that it reaches as far below its baseline as above it.
 * Measuring with text edges is not exact for math, so markers find the top,
 * the baseline and the bottom; the padding is right from the second layout
 * on. The box gives block equations, such as `$ x $`, the baseline of their
 * first line, which the marker beside it shares. One line, for line numbers.
 */
const CENTER = '#show: body => context { '
  + 'let at(name) = query(label(name)).map(m => m.location().position().y); '
  + 'let (top, base, bottom) = ("typst-doc-comments-top", "typst-doc-comments-baseline", "typst-doc-comments-bottom").map(at); '
  + 'let (above, below) = if top.len() == 1 and base.len() == 1 and bottom.len() == 1 '
  + '{ (base.first() - top.first(), bottom.first() - base.first()) } else { (0pt, 0pt) }; '
  + 'pad(top: calc.max(0pt, below - above), bottom: calc.max(0pt, above - below))['
  + '#block(above: 0pt, below: 0pt)[#metadata(none)<typst-doc-comments-top>]'
  + '#box(width: 0pt, height: 0pt)[#metadata(none)<typst-doc-comments-baseline>]'
  + '#box(body)'
  + '#block(above: 0pt, below: 0pt)[#metadata(none)<typst-doc-comments-bottom>]] }';

export function buildSource(snippet: { code: string }, style: Style): Source {
  // Glyphs may reach beyond their line, by an amount that grows with the text
  // size. Blocks get a margin in em, which also follows a size set at the start
  // of the snippet. Inline images are cropped tightly, so lines must fit glyphs.
  // Measuring needs context, from Typst 0.11.
  const centered = style.inline === true && style.center !== false && atLeast(style.version, 0, 11);
  const page = centered
    ? 'margin: (x: 1pt, y: 1pt)'
    : style.inline
      ? 'margin: (x: 1pt, top: 2pt, bottom: 0.5pt)'
      : 'margin: (x: 6pt, y: 2pt + 0.6em)';
  const edges = style.inline ? ', top-edge: "bounds", bottom-edge: "bounds"' : '';
  const color = `rgb("${style.textColor}")`;
  const setup = [
    `#set page(width: auto, height: auto, ${page}, fill: none)${style.inline && !centered ? '; #set par(leading: 0pt)' : ''}`,
    `#set text(size: ${Number(style.textSize) || 11}pt, fill: ${color}${edges})`,
    ...(style.fonts ? [fontRules(style.fonts.text, style.fonts.code)] : []),
    ...strokeRules(color, style.version),
  ];
  const preambleLines = style.preamble.trim() ? style.preamble.split(/\r\n|\n|\r/) : [];
  // After the preamble, whose fonts count and whose page rules are not allowed within the padding.
  const wrapper = [
    ...(style.fonts && atLeast(style.version, 0, 11) ? [MATH_TEXT_RULE] : []),
    ...(centered ? [CENTER] : []),
  ];
  return {
    source: [...setup, ...preambleLines, ...wrapper, snippet.code].join('\n'),
    centered,
    preambleStart: setup.length,
    snippetStart: setup.length + preambleLines.length + wrapper.length,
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
        reject(new TypstNotFound(typstPath));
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

const versions = new Map<string, Promise<Version | undefined>>();
const known = new Map<string, Version>();

/** The version of the Typst CLI if it has been read already, without running it. */
export function knownVersion(typstPath: string): Version | undefined {
  return known.get(typstPath);
}

/** Reads the version from the output of `typst --version`. */
export function parseVersion(output: string): Version | undefined {
  const m = /^typst (\d+)\.(\d+)/m.exec(output);
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}

/**
 * The version of the Typst CLI, run in `root` as compile does. Undefined if it
 * cannot be run, in which case it is asked again next time.
 */
export function typstVersion(typstPath: string, root: string): Promise<Version | undefined> {
  let version = versions.get(typstPath);
  if (!version) {
    version = mkdir(root, { recursive: true }).then(() => new Promise<Version | undefined>((resolve) => {
      execFile(typstPath, ['--version'], { cwd: root, timeout: TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
        (error, stdout) => resolve(error ? undefined : parseVersion(stdout)));
    }));
    versions.set(typstPath, version);
    void version.then((v) => {
      if (v) known.set(typstPath, v);
      else versions.delete(typstPath);
    });
  }
  return version;
}

export function hash(typstPath: string, source: string): string {
  return createHash('sha256').update(typstPath).update('\0').update(source).digest('hex');
}
