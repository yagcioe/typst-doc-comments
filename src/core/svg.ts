/**
 * Crops SVGs from Typst to what they draw. Typst's page ends at the edges of
 * lines, which glyphs pass, such as descenders or accents, so a fixed margin
 * either cuts them or leaves a visible gap. The bounds come from the
 * outlines and transforms in the SVG. Control points of curves count, so the
 * bounds may be slightly too large, never too small.
 */

type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];
interface Box { x0: number; y0: number; x1: number; y1: number }

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

/** Thrown for anything this cannot measure, which leaves the SVG as it is. */
class Unknown extends Error {}

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function parseTransform(value: string | undefined): Matrix {
  let result = IDENTITY;
  if (!value) return result;
  for (const [, name, args] of value.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const n = (args.match(NUMBER) ?? []).map(Number);
    let m: Matrix;
    if (name === 'matrix' && n.length === 6) m = n as unknown as Matrix;
    else if (name === 'translate' && n.length >= 1) m = [1, 0, 0, 1, n[0], n[1] ?? 0];
    else if (name === 'scale' && n.length >= 1) m = [n[0], 0, 0, n[1] ?? n[0], 0, 0];
    else throw new Unknown(`transform ${name}`);
    result = multiply(result, m);
  }
  return result;
}

function attributes(tag: string): Map<string, string> {
  return new Map([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
}

/** The points that bound a path: the ends and control points of what it draws. */
function pathPoints(d: string): [number, number][] {
  const points: [number, number][] = [];
  let x = 0, y = 0, startX = 0, startY = 0;
  // A move draws nothing, so its point counts only once something is drawn from it.
  let moved = false;
  const draw = (...drawn: [number, number][]) => {
    if (moved) points.push([x, y]);
    moved = false;
    points.push(...drawn);
  };
  for (const [, command, args] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const n = (args.match(NUMBER) ?? []).map(Number);
    const lower = command.toLowerCase();
    const relative = command === lower;
    const step = { m: 2, l: 2, t: 2, h: 1, v: 1, c: 6, s: 4, q: 4, a: 7, z: 0 }[lower];
    if (step === undefined) throw new Unknown(`path command ${command}`);
    if (step === 0) {
      [x, y] = [startX, startY];
      continue;
    }
    for (let i = 0; i + step <= n.length; i += step) {
      const k = n.slice(i, i + step);
      const point = (px: number, py: number): [number, number] => (relative ? [x + px, y + py] : [px, py]);
      if (lower === 'm' && i === 0) {
        [x, y] = point(k[0], k[1]);
        [startX, startY] = [x, y];
        moved = true;
      } else if (lower === 'h') {
        const end: [number, number] = [relative ? x + k[0] : k[0], y];
        draw(end);
        [x, y] = end;
      } else if (lower === 'v') {
        const end: [number, number] = [x, relative ? y + k[0] : k[0]];
        draw(end);
        [x, y] = end;
      } else if (lower === 'a') {
        // The arc stays within its radii of both ends.
        const [rx, ry] = [Math.abs(k[0]), Math.abs(k[1])];
        const end = point(k[5], k[6]);
        draw(...[[x, y], end].flatMap(([px, py]): [number, number][] => [[px - rx, py - ry], [px + rx, py + ry]]), end);
        [x, y] = end;
      } else {
        // Further pairs after a move are lines.
        const drawn: [number, number][] = [];
        for (let j = 0; j < step; j += 2) drawn.push(point(k[j], k[j + 1]));
        draw(...drawn);
        [x, y] = drawn.at(-1)!;
      }
    }
  }
  return points;
}

function boxOf(points: Iterable<[number, number]>, m: Matrix, grow = 0): Box | undefined {
  let box: Box | undefined;
  for (const [px, py] of points) {
    const tx = m[0] * px + m[2] * py + m[4];
    const ty = m[1] * px + m[3] * py + m[5];
    box = box
      ? { x0: Math.min(box.x0, tx), y0: Math.min(box.y0, ty), x1: Math.max(box.x1, tx), y1: Math.max(box.y1, ty) }
      : { x0: tx, y0: ty, x1: tx, y1: ty };
  }
  return box && { x0: box.x0 - grow, y0: box.y0 - grow, x1: box.x1 + grow, y1: box.y1 + grow };
}

const corners = (b: Box): [number, number][] => [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]];
const union = (a: Box | undefined, b: Box | undefined): Box | undefined => (!a ? b : !b ? a : {
  x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
});
/** How far a transform scales lengths at most, for stroke widths. */
const scaleOf = (m: Matrix) => Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));

/** Bounds of a drawing element in the coordinates of `m`. Undefined if it draws nothing. */
function elementBox(name: string, attrs: Map<string, string>, m: Matrix, symbols: Map<string, Box | undefined>): Box | undefined {
  const own = multiply(m, parseTransform(attrs.get('transform')));
  if (name === 'path') {
    const stroke = attrs.get('stroke');
    // Miter joins of right angles reach √2 · width / 2 beyond the outline: a whole width is enough.
    const width = stroke && stroke !== 'none' ? Number(attrs.get('stroke-width') ?? 1) * scaleOf(own) : 0;
    return boxOf(pathPoints(attrs.get('d') ?? ''), own, width);
  }
  if (name === 'image') {
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((a) => Number(attrs.get(a) ?? 0));
    return boxOf(corners({ x0: x, y0: y, x1: x + w, y1: y + h }), own);
  }
  if (name === 'use') {
    const id = (attrs.get('xlink:href') ?? attrs.get('href') ?? '').replace(/^#/, '');
    if (!symbols.has(id)) throw new Unknown(`use of ${id}`);
    const symbol = symbols.get(id);
    const at = multiply(own, [1, 0, 0, 1, Number(attrs.get('x') ?? 0), Number(attrs.get('y') ?? 0)]);
    return symbol && boxOf(corners(symbol), at);
  }
  throw new Unknown(`element ${name}`);
}

const TAG = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"]|"[^"]*")*?)(\/?)>/g;

/** Bounds of the symbols in the definitions, in their own coordinates. */
function symbolBoxes(svg: string): Map<string, Box | undefined> {
  const symbols = new Map<string, Box | undefined>();
  for (const [, attrs, body] of svg.matchAll(/<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/g)) {
    const id = attributes(attrs).get('id');
    if (!id) continue;
    let box: Box | undefined;
    for (const [, closing, name, rest] of body.matchAll(TAG)) {
      if (closing) continue;
      box = union(box, elementBox(name, attributes(rest), IDENTITY, symbols));
    }
    symbols.set(id, box);
  }
  return symbols;
}

/** The bounds of everything an SVG from Typst draws, apart from a page background. */
export function inkBounds(svg: string): Box | undefined {
  const view = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!view) throw new Unknown('viewBox');
  const [width, height] = [Number(view[1]), Number(view[2])];
  const symbols = symbolBoxes(svg);
  const stack: Matrix[] = [IDENTITY];
  let defs = 0;
  let box: Box | undefined;
  let first = true;
  for (const [, closing, name, rest, selfClosing] of svg.matchAll(TAG)) {
    if (name === 'svg') continue;
    if (name === 'defs') {
      if (!selfClosing) defs += closing ? -1 : 1;
      continue;
    }
    if (defs > 0) continue;
    if (name === 'g') {
      if (closing) stack.pop();
      else if (!selfClosing) stack.push(multiply(stack.at(-1)!, parseTransform(attributes(rest).get('transform'))));
      continue;
    }
    if (closing) continue;
    const attrs = attributes(rest);
    // Typst draws the page's fill first, as a rectangle as large as the page.
    const background = first && name === 'path' && !attrs.has('transform') && !attrs.has('stroke')
      && boxOf(pathPoints(attrs.get('d') ?? ''), IDENTITY);
    first = false;
    if (background && background.x0 === 0 && background.y0 === 0
      && Math.abs(background.x1 - width) < 1e-3 && Math.abs(background.y1 - height) < 1e-3) continue;
    box = union(box, elementBox(name, attrs, stack.at(-1)!, symbols));
  }
  return box;
}

const floor = (n: number) => Math.floor(n * 1000) / 1000;
const ceil = (n: number) => Math.ceil(n * 1000) / 1000;

/**
 * The SVG cropped to what it draws, with `margin` around it, but not beyond
 * the page. Unchanged if it draws nothing or contains what cannot be measured.
 */
export function cropToInk(svg: string, margin: number): string {
  let box: Box | undefined;
  try {
    box = inkBounds(svg);
  } catch (error) {
    if (error instanceof Unknown) return svg;
    throw error;
  }
  const view = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!box || !view) return svg;
  const x0 = Math.max(0, box.x0 - margin);
  const y0 = Math.max(0, box.y0 - margin);
  const x1 = Math.min(Number(view[1]), box.x1 + margin);
  const y1 = Math.min(Number(view[2]), box.y1 + margin);
  if (x1 <= x0 || y1 <= y0) return svg;
  const [x, y] = [floor(x0), floor(y0)];
  const [w, h] = [ceil(x1 - x), ceil(y1 - y)];
  return svg.replace(
    /viewBox="[^"]*" width="[^"]*" height="[^"]*"/,
    `viewBox="${x} ${y} ${w} ${h}" width="${w}pt" height="${h}pt"`
  );
}

/** A short name for the nth id: a, b, …, z, aa, ab, … */
function shortId(n: number): string {
  let id = '';
  do {
    id = String.fromCharCode(97 + (n % 26)) + id;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return id;
}

/**
 * The SVG from Typst, smaller and drawn the same, so that more images fit in
 * a hover: ids are short, the most common glyph color is set once, default
 * attributes are left out and numbers have six significant digits, which
 * at the size of a hover is far below a pixel. Images such as a large
 * matrix are mostly glyphs.
 */
export function minifySvg(svg: string): string {
  const ids = new Map<string, string>();
  for (const [, id] of svg.matchAll(/\bid="([^"]+)"/g)) if (!ids.has(id)) ids.set(id, shortId(ids.size));
  let result = svg
    .replace(/\bid="([^"]+)"/g, (_, id: string) => `id="${ids.get(id)}"`)
    .replace(/(href="#|url\(#)([^")]+)/g, (match, prefix: string, id: string) => (ids.has(id) ? prefix + ids.get(id)! : match))
    .replace(/ fill-rule="nonzero"/g, '')
    .replace(/(<use\b[^>]*?) x="0"/g, '$1')
    .replace(/(<use\b[^>]*?) y="0"/g, '$1')
    // Six significant digits, so that small factors such as a scale stay exact. Data URIs have no dots.
    .replace(/-?\d+\.\d{4,}/g, (n) => String(Number(Number(n).toPrecision(6))));

  // Glyphs inherit the fill of the root, unless they have their own.
  const fills = new Map<string, number>();
  for (const [, fill] of result.matchAll(/<use\b[^>]*? fill="(#[0-9a-fA-F]{3,8})"/g)) fills.set(fill, (fills.get(fill) ?? 0) + 1);
  const common = [...fills].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (common && !/^<svg\b[^>]*\bfill=/.test(result)) {
    result = result
      .replace(new RegExp(`(<use\\b[^>]*?) fill="${common}"`, 'g'), '$1')
      .replace(/^<svg\b/, `<svg fill="${common}"`);
  }
  return result;
}
