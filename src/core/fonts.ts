/**
 * Fonts of rendered snippets, chosen to match VS Code: text in the font of
 * the user interface, in which hovers show their text, and code in the
 * editor's font. Math keeps Typst's math font, as VS Code has none.
 */

/** Families that Typst always has, used when none of the others is installed. */
export const TYPST_TEXT_FONT = 'Libertinus Serif';
export const TYPST_CODE_FONT = 'DejaVu Sans Mono';
export const TYPST_MATH_FONT = 'New Computer Modern Math';

/** The font of VS Code's user interface on each platform, as in its style sheets. */
export function interfaceFonts(platform: NodeJS.Platform): string[] {
  switch (platform) {
    case 'win32': return ['Segoe WPC', 'Segoe UI'];
    case 'darwin': return ['SF Pro Text', 'Helvetica Neue'];
    default: return ['Ubuntu', 'Droid Sans', 'Noto Sans', 'DejaVu Sans'];
  }
}

/** Generic CSS families and system aliases, which Typst does not know. */
const GENERIC = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'math', 'emoji', 'fangsong',
  'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', '-apple-system', 'blinkmacsystemfont',
]);

/** The families of a CSS font-family list, such as VS Code's `editor.fontFamily`. */
export function parseFontFamilies(css: string): string[] {
  return css
    .split(',')
    .map((family) => family.trim().replace(/^(['"])(.*)\1$/, '$2').trim())
    .filter((family) => family && !GENERIC.has(family.toLowerCase()));
}

/** A Typst array of strings. */
function typstStrings(values: readonly string[]): string {
  return `(${values.map((v) => `"${v.replace(/[\\"]/g, '\\$&')}"`).join(', ')},)`;
}

/**
 * The Typst rules that set the fonts. Unknown families only cause warnings,
 * and Typst falls back to the next one.
 */
export function fontRules(text: readonly string[], code: readonly string[]): string {
  return [
    `#set text(font: ${typstStrings([...text, TYPST_TEXT_FONT])})`,
    `#show raw: set text(font: ${typstStrings([...code, TYPST_CODE_FONT])})`,
    `#show math.equation: set text(font: ${typstStrings([TYPST_MATH_FONT])})`,
  ].join('; ');
}
