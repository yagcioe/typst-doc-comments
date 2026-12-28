/**
 * Markup for images in hovers. Markdown images sit on the baseline of the
 * text, so the lowest part of a formula, such as a subscript, would sit there
 * too. Images within a line of text are therefore HTML images whose middle
 * sits on the baseline, and are rendered with as much room below their
 * baseline as above it. HTML needs the hover's `supportHtml`, under which
 * VS Code would read text such as `Vec<T>` as a tag: htmlSafe masks it.
 */

/** A Markdown image. */
export function markdownImage(alt: string, src: string): string {
  return `![${alt.replace(/[\\[\]]/g, '\\$&')}](${src})`;
}

const escapeAttribute = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An image whose middle sits on the baseline of the text around it. */
export function centeredImage(alt: string, src: string): string {
  return `<img src="${escapeAttribute(src)}" alt="${escapeAttribute(alt)}" align="middle">`;
}

/** Tags made by centeredImage, which htmlSafe keeps. */
const OWN_TAG = /^<img src="[^"<>]*" alt="[^"<>]*" align="middle">/;
/** Autolinks such as <https://typst.app> and <me@example.com>, which are Markdown, not HTML. */
const AUTOLINK = /^<(?:[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*|[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)>/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Markdown that shows the same with `supportHtml` as without, except for the
 * images made by centeredImage: every other `<` outside of code becomes
 * `&lt;`. Lines indented as a code block are left as they are.
 */
export function htmlSafe(markdown: string): string {
  let fence: string | undefined;
  return markdown.split('\n').map((line) => {
    const marker = FENCE.exec(line)?.[1];
    const rest = marker ? line.slice(line.indexOf(marker) + marker.length) : '';
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !rest.trim()) fence = undefined;
      return line;
    }
    // The info string of a backtick fence has no backticks.
    if (marker && !(marker[0] === '`' && rest.includes('`'))) {
      fence = marker;
      return line;
    }
    if (/^(?: {4}|\t)/.test(line)) return line;
    return safeLine(line);
  }).join('\n');
}

function safeLine(line: string): string {
  let result = '';
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === '\\') {
      result += line.slice(i, i + 2);
      i += 2;
    } else if (c === '`') {
      // A code span ends with a run of as many backticks, or the run is text.
      const run = /^`+/.exec(line.slice(i))![0];
      const end = line.slice(i + run.length).search(new RegExp(`(?<!\`)${run}(?!\`)`));
      const length = end < 0 ? run.length : run.length + end + run.length;
      result += line.slice(i, i + length);
      i += length;
    } else if (c === '<') {
      const kept = OWN_TAG.exec(line.slice(i)) ?? AUTOLINK.exec(line.slice(i));
      result += kept ? kept[0] : '&lt;';
      i += kept ? kept[0].length : 1;
    } else {
      result += c;
      i++;
    }
  }
  return result;
}
