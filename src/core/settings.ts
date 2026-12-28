/**
 * Validation of the extension's settings. VS Code flags values of the wrong
 * type in settings.json, but still passes them on, so each value is checked
 * here and replaced by a safe one, with a message for the user.
 */

/** The settings under `typstDocComments`, as declared in package.json. */
export interface Settings {
  typstPath: string;
  preamble: string;
  textSize: number;
  excludeLanguages: string[];
  /** Whether hovers compile snippets, or only the command "Render Typst at Cursor" does. */
  rendering: Rendering;
  /** Font families for text, as a CSS list. Empty for the font of VS Code's user interface. */
  fontFamily: string;
  /**
   * Whether images have the theme's background, which keeps them readable on
   * any other background. `auto` gives it to them while hosting a Live Share
   * session, whose guests may use another theme.
   */
  background: Background;
}

export type Background = 'auto' | 'transparent' | 'opaque';
const BACKGROUNDS: readonly Background[] = ['auto', 'transparent', 'opaque'];

export type Rendering = 'automatic' | 'manual';
const RENDERINGS: readonly Rendering[] = ['automatic', 'manual'];

export const DEFAULTS: Readonly<Settings> = {
  typstPath: 'typst',
  preamble: '',
  textSize: 11,
  excludeLanguages: ['markdown', 'typst'],
  rendering: 'automatic',
  fontFamily: '',
  background: 'auto',
};

export const MIN_TEXT_SIZE = 4;
export const MAX_TEXT_SIZE = 72;

export interface Validated {
  settings: Settings;
  /** One message for each setting with an invalid value. */
  problems: string[];
}

/** Describes the type of a JSON value, for messages. */
function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  return `a ${typeof value}`;
}

const name = (key: keyof Settings) => `"typstDocComments.${key}"`;

/** Reads and validates every setting. `read` returns undefined for unset ones. */
export function validateSettings(read: (key: keyof Settings) => unknown): Validated {
  const problems: string[] = [];

  const typstPath = read('typstPath') ?? DEFAULTS.typstPath;
  const validPath = typeof typstPath === 'string';
  if (!validPath) problems.push(`${name('typstPath')} must be a string, not ${typeOf(typstPath)}. Using "typst".`);

  const preamble = read('preamble') ?? DEFAULTS.preamble;
  const validPreamble = typeof preamble === 'string';
  if (!validPreamble) {
    problems.push(
      `${name('preamble')} must be a string, not ${typeOf(preamble)}. Write several lines as one string with line breaks. ` +
      'Using no preamble.'
    );
  }

  const size = read('textSize') ?? DEFAULTS.textSize;
  let textSize: number = DEFAULTS.textSize;
  if (typeof size !== 'number' || !Number.isFinite(size)) {
    problems.push(`${name('textSize')} must be a number, not ${typeOf(size)}. Using ${DEFAULTS.textSize}.`);
  } else if (size < MIN_TEXT_SIZE || size > MAX_TEXT_SIZE) {
    textSize = Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, size));
    problems.push(`${name('textSize')} must be between ${MIN_TEXT_SIZE} and ${MAX_TEXT_SIZE}. Using ${textSize}.`);
  } else {
    textSize = size;
  }

  const excluded = read('excludeLanguages') ?? DEFAULTS.excludeLanguages;
  let excludeLanguages: string[];
  if (!Array.isArray(excluded)) {
    const hint = typeof excluded === 'string' ? ` Write ["${excluded}"] to exclude one language.` : '';
    problems.push(
      `${name('excludeLanguages')} must be a list of language identifiers, not ${typeOf(excluded)}.${hint} ` +
      `Using the default, ${JSON.stringify(DEFAULTS.excludeLanguages)}.`
    );
    excludeLanguages = [...DEFAULTS.excludeLanguages];
  } else {
    excludeLanguages = excluded.filter((item): item is string => typeof item === 'string');
    if (excludeLanguages.length < excluded.length) {
      problems.push(`${name('excludeLanguages')} must contain only strings. Ignoring the other entries.`);
    }
  }

  const rendering = read('rendering') ?? DEFAULTS.rendering;
  const validRendering = RENDERINGS.includes(rendering as Rendering);
  if (!validRendering) {
    problems.push(`${name('rendering')} must be "automatic" or "manual", not ${JSON.stringify(rendering)}. Using "automatic".`);
  }

  const background = read('background') ?? DEFAULTS.background;
  const validBackground = BACKGROUNDS.includes(background as Background);
  if (!validBackground) {
    problems.push(`${name('background')} must be "auto", "transparent" or "opaque", not ${JSON.stringify(background)}. Using "auto".`);
  }

  const fontFamily = read('fontFamily') ?? DEFAULTS.fontFamily;
  const validFont = typeof fontFamily === 'string';
  if (!validFont) {
    problems.push(`${name('fontFamily')} must be a string such as "Arial, Noto Sans", not ${typeOf(fontFamily)}. Using the font of VS Code.`);
  }

  return {
    settings: {
      typstPath: (validPath ? typstPath.trim() : '') || DEFAULTS.typstPath,
      preamble: validPreamble ? preamble : DEFAULTS.preamble,
      textSize,
      excludeLanguages,
      rendering: validRendering ? (rendering as Rendering) : DEFAULTS.rendering,
      background: validBackground ? (background as Background) : DEFAULTS.background,
      fontFamily: validFont ? fontFamily : DEFAULTS.fontFamily,
    },
    problems,
  };
}
