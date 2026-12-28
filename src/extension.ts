import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { splitLines, findSnippetAt, extractAll, findDoc, replaceSnippets, altText, type Snippet } from './core/parser';
import { TypstError, buildSource, compile, hash, knownVersion, typstVersion } from './core/compiler';
import { PromiseCache } from './core/cache';
import { interfaceFonts, parseFontFamilies } from './core/fonts';
import { centeredImage, htmlSafe, markdownImage } from './core/markdown';
import { cropToInk } from './core/svg';
import { Cancelled, JobQueue } from './core/queue';
import { getSettings, isEnabled, type Settings } from './config';
import { Intellisense } from './intellisense';
import { HoverIntegration } from './integration';

/**
 * A rendered snippet. A small one is kept in memory and written to a file only
 * when a hover has no room left for it; a large one is written at once.
 */
interface Image {
  key: string;
  /** Data URI of a small image. */
  data?: string | undefined;
  /** URI of the image file, once it has been written. */
  file?: Promise<string> | undefined;
  /** Whether the image reaches as far below the baseline as above it. */
  centered?: boolean | undefined;
}

/** How to render. */
interface RenderOptions {
  token?: vscode.CancellationToken | undefined;
  /** Requested with the command, so it compiles even when rendering is manual. */
  explicit?: boolean | undefined;
}

/** Documentation with its snippets replaced by images. */
interface RenderedDoc {
  /** Safe to show with `supportHtml`, which it needs if `html` is true. */
  markdown: string;
  /** Whether it contains HTML images. */
  html: boolean;
  /** Number of snippets left as source because rendering is manual. */
  missing: number;
  /** Number of snippets replaced by an image or an error. */
  rendered: number;
}

/** Thrown for a snippet that was not rendered before, when rendering is manual. */
class NotRendered extends Error {}

const CACHE_SIZE = 200;
// VS Code cuts hover Markdown at about 100,000 characters.
const MAX_INLINE_SVG = 20_000;
/** Room around the drawing of a block image, in pt, so that its edges are not cut when scaled. */
const CROP_MARGIN = 1;
const MAX_INLINE_TOTAL = 60_000;
const MAX_IMAGE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// Typst uses several threads itself.
const MAX_COMPILERS = Math.max(2, Math.min(4, Math.floor(os.availableParallelism() / 2)));

/** Turns snippets into hover sections. */
class Renderer {
  readonly root: string;
  readonly images: string;
  private readonly cache = new PromiseCache<Image>(CACHE_SIZE);
  private readonly queue = new JobQueue(MAX_COMPILERS);

  constructor(storage: string) {
    this.root = path.join(storage, 'root');
    this.images = path.join(storage, 'images');
  }

  /** A snippet on its own. Undefined if it was not rendered because rendering is manual. */
  async render(snippet: Snippet, settings: Settings, options: RenderOptions = {}): Promise<vscode.MarkdownString | undefined> {
    const markdown = new vscode.MarkdownString();
    try {
      const image = await this.image(snippet, settings, false, options);
      markdown.appendMarkdown(markdownImage(altText(snippet.code), image.data ?? await this.file(image)));
    } catch (error) {
      if (error instanceof NotRendered) return undefined;
      markdown.appendCodeblock(errorText(error), 'text');
    }
    return markdown;
  }

  /**
   * Markdown with its snippets replaced by images. When rendering is manual,
   * snippets not rendered before stay as they are.
   */
  async renderDoc(lines: readonly string[], settings: Settings, options: RenderOptions = {}): Promise<RenderedDoc> {
    const snippets = extractAll(lines);
    const images = await Promise.all(snippets.map((snippet) =>
      this.image(snippet, settings, snippet.inline, options).catch((error: unknown) => ({ error }))
    ));
    let budget = MAX_INLINE_TOTAL;
    let missing = 0;
    let html = false;
    const replacements = await Promise.all(images.map(async (image, i) => {
      if ('error' in image) {
        if (image.error instanceof NotRendered) {
          missing++;
          return source(lines, snippets[i]);
        }
        return `\`${errorText(image.error).replace(/`/g, "'").replace(/\s+/g, ' ')}\``;
      }
      let src = image.data;
      if (src && src.length <= budget) budget -= src.length;
      else src = await this.file(image);
      const alt = altText(snippets[i].code);
      if (!image.centered) return markdownImage(alt, src);
      html = true;
      return centeredImage(alt, src);
    }));
    const markdown = replaceSnippets(lines, snippets, replacements);
    return { markdown: html ? htmlSafe(markdown) : markdown, html, missing, rendered: snippets.length - missing };
  }

  /**
   * Compiles a snippet, or returns it from the cache. Compiles wait in a
   * queue, from which they are dropped if every hover that needs them has been
   * cancelled.
   * @param inline whether the image goes within a line of text
   */
  async image(snippet: Snippet, settings: Settings, inline: boolean | undefined, options: RenderOptions): Promise<Image> {
    const { typstPath } = settings;
    const { token } = options;
    const compiles = settings.rendering === 'automatic' || options.explicit === true;
    // When rendering is manual, not even `typst --version` runs before the command.
    const version = compiles ? await typstVersion(typstPath, this.root) : knownVersion(typstPath);
    if (!compiles && !version) throw new NotRendered();
    const source = buildSource(snippet, {
      textSize: settings.textSize,
      textColor: textColor(),
      background: settings.background === 'opaque' ? backgroundColor() : undefined,
      preamble: settings.preamble,
      inline,
      version,
      fonts: fonts(settings),
    });
    const key = hash(typstPath, source.source);
    if (!compiles && !this.cache.has(key)) throw new NotRendered();
    for (let attempt = 0; ; attempt++) {
      const image = this.cache.get(key, () => this.queue.add(key, async () => {
        const compiled = await compile(typstPath, source, this.root);
        // Inline images keep their page, which centers them on the baseline.
        const svg = inline ? compiled : cropToInk(compiled, CROP_MARGIN);
        const { centered } = source;
        if (svg.length <= MAX_INLINE_SVG) return { key, centered, data: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` };
        return { key, centered, file: this.write(key, svg) };
      }));
      this.queue.hold(key, token);
      try {
        return await image;
      } catch (error) {
        // Dropped for another hover that was cancelled just before: try again.
        if (!(error instanceof Cancelled) || token?.isCancellationRequested || attempt > 0) throw error;
      }
    }
  }

  /** The file URI of an image, writing the file if needed. */
  private file(image: Image): Promise<string> {
    if (!image.file) {
      const data = image.data ?? '';
      image.file = this.write(image.key, Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
      image.file.catch(() => { image.file = undefined; });
    }
    return image.file;
  }

  private async write(key: string, svg: string | Buffer): Promise<string> {
    const file = path.join(this.images, `${key}.svg`);
    await fs.mkdir(this.images, { recursive: true });
    await fs.writeFile(file, svg);
    return vscode.Uri.file(file).toString();
  }

  /** Deletes all image files and forgets the rendered images. */
  async clear(): Promise<void> {
    this.cache.clear();
    await fs.rm(this.images, { recursive: true, force: true });
  }

  /** Deletes images left behind by earlier sessions. */
  async cleanUp(): Promise<void> {
    const names = await fs.readdir(this.images).catch((): string[] => []);
    for (const name of names) {
      const file = path.join(this.images, name);
      try {
        if (Date.now() - (await fs.stat(file)).mtimeMs > MAX_IMAGE_AGE_MS) await fs.unlink(file);
      } catch {
        // Another window may have deleted it already.
      }
    }
  }
}

/** The Markdown of a snippet as written. */
function source(lines: readonly string[], { inline, code, range: { start, end } }: Snippet): string {
  if (inline) return `\`${code}\``;
  return [(lines[start.line] ?? '').trimStart(), ...lines.slice(start.line + 1, end.line), (lines[end.line] ?? '').trimStart()].join('\n');
}

/** A link in a hover that renders the snippets at a position. */
function renderLink(uri: vscode.Uri, position: vscode.Position): vscode.MarkdownString {
  const args = encodeURIComponent(JSON.stringify([{ uri: uri.toString(), line: position.line, character: position.character }]));
  const markdown = new vscode.MarkdownString(
    `Typst is rendered on request. [Render Typst](command:typstDocComments.render?${args} "May download Typst packages")`
  );
  markdown.isTrusted = { enabledCommands: ['typstDocComments.render'] };
  return markdown;
}

function errorText(error: unknown): string {
  if (!(error instanceof TypstError)) console.error('typst-doc-comments:', error);
  return `Typst: ${error instanceof Error ? error.message : error}`;
}

/** Fonts like VS Code's: text as in hovers, code as in the editor. */
function fonts(settings: Settings): { text: string[]; code: string[] } {
  const own = parseFontFamilies(settings.fontFamily);
  const editor = vscode.workspace.getConfiguration('editor').get<unknown>('fontFamily');
  return {
    text: own.length ? own : interfaceFonts(process.platform),
    code: typeof editor === 'string' ? parseFontFamilies(editor) : [],
  };
}

/** The background of hovers in the current theme. */
function backgroundColor(): string {
  switch (vscode.window.activeColorTheme.kind) {
    case vscode.ColorThemeKind.Light: return '#ffffff';
    case vscode.ColorThemeKind.HighContrastLight: return '#ffffff';
    case vscode.ColorThemeKind.HighContrast: return '#000000';
    default: return '#1f1f1f';
  }
}

function textColor(): string {
  switch (vscode.window.activeColorTheme.kind) {
    case vscode.ColorThemeKind.Light: return '#333333';
    case vscode.ColorThemeKind.HighContrastLight: return '#000000';
    case vscode.ColorThemeKind.HighContrast: return '#ffffff';
    default: return '#cccccc';
  }
}

class TypstHoverProvider implements vscode.HoverProvider {
  /** Positions whose hovers are being requested by this provider. */
  private readonly pending = new Set<string>();

  constructor(
    private readonly renderer: Renderer,
    private readonly intellisense: Intellisense,
    private readonly integration: HoverIntegration
  ) {}

  async provideHover(
    document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken
  ): Promise<vscode.Hover | undefined> {
    if (!isEnabled(document)) return undefined;
    const settings = getSettings(document);

    const snippet = findSnippetAt(splitLines(document.getText()), position);
    if (snippet) {
      const { start, end } = snippet.range;
      const range = new vscode.Range(start.line, start.character, end.line, end.character);
      const image = this.renderer.render(snippet, settings, { token }).then((r) => r ?? renderLink(document.uri, position));
      const context = this.intellisense.available ? this.intellisense.context(document, position) : undefined;
      if (!context) return new vscode.Hover(await image, range);
      const [shown, docs] = await Promise.all([image, this.intellisense.hover(context)]);
      // VS Code asks again only outside the range, and each word has its own docs.
      return new vscode.Hover([shown, ...docs], document.getWordRangeAtPosition(position));
    }

    const word = document.getWordRangeAtPosition(position);
    if (!word || this.integration.covers(document)) return undefined;
    const docs = await this.symbolDocs(document.uri, position, token);
    if (!docs.length || token.isCancellationRequested) return undefined;
    const rendered = await Promise.all(docs.map((d) => this.renderer.renderDoc(d, settings, { token })));
    // Unrendered documentation is already in the language server's hover.
    const contents = rendered.filter((r) => r.rendered > 0).map((r) => {
      const markdown = new vscode.MarkdownString(r.markdown);
      markdown.supportHtml = r.html;
      return markdown;
    });
    if (rendered.some((r) => r.missing > 0)) contents.push(renderLink(document.uri, position));
    return new vscode.Hover(contents, word);
  }

  /**
   * Renders the snippet or the symbol's documentation at a position, also when
   * rendering is manual, so that the next hover there shows the images.
   */
  async renderAt(document: vscode.TextDocument, position: vscode.Position): Promise<void> {
    const settings = getSettings(document);
    const options = { explicit: true };
    const snippet = findSnippetAt(splitLines(document.getText()), position);
    if (snippet) {
      await this.renderer.render(snippet, settings, options);
      return;
    }
    const cancellation = new vscode.CancellationTokenSource();
    try {
      const docs = await this.symbolDocs(document.uri, position, cancellation.token);
      await Promise.all(docs.map((d) => this.renderer.renderDoc(d, settings, options)));
    } finally {
      cancellation.dispose();
    }
  }

  /** Documentation of a symbol, as Markdown, where it contains snippets. */
  private async symbolDocs(
    uri: vscode.Uri, position: vscode.Position, token: vscode.CancellationToken
  ): Promise<string[][]> {
    // Our own request for hovers also reaches this provider.
    const key = `${uri}:${position.line}:${position.character}`;
    if (this.pending.has(key)) return [];

    // The source comes first because language servers may mangle fences:
    // Pylance, for one, turns our fences into a Python block.
    const fromSource = await definitionDocs(uri, position, token);
    if (fromSource.length || token.isCancellationRequested || this.pending.has(key)) return fromSource;

    this.pending.add(key);
    try {
      const hovers =
        (await vscode.commands.executeCommand<vscode.Hover[] | undefined>('vscode.executeHoverProvider', uri, position)) ?? [];
      const docs = hovers.flatMap((h) => h.contents).map((c) => splitLines(toMarkdown(c)));
      return unique(docs.filter((d) => extractAll(d).length));
    } finally {
      this.pending.delete(key);
    }
  }
}

/** Comments or docstrings containing snippets at a symbol's definitions. */
async function definitionDocs(
  uri: vscode.Uri, position: vscode.Position, token: vscode.CancellationToken
): Promise<string[][]> {
  const definitions = (await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[] | undefined>(
    'vscode.executeDefinitionProvider', uri, position
  )) ?? [];
  const found: string[][] = [];
  for (const definition of definitions) {
    if (token.isCancellationRequested) break;
    const [target, range] = 'targetUri' in definition
      ? [definition.targetUri, definition.targetSelectionRange ?? definition.targetRange]
      : [definition.uri, definition.range];
    try {
      const document = await vscode.workspace.openTextDocument(target);
      const doc = findDoc(splitLines(document.getText()), range.start.line);
      if (doc.length) found.push(doc);
    } catch {
      // Binary, too large or not readable: nothing to show.
    }
  }
  return unique(found);
}

function toMarkdown(content: vscode.MarkdownString | vscode.MarkedString): string {
  if (typeof content === 'string') return content;
  return 'language' in content ? `\`\`\`${content.language}\n${content.value}\n\`\`\`` : content.value;
}

function unique(docs: string[][]): string[][] {
  return [...new Map(docs.map((d) => [d.join('\n'), d])).values()];
}

export function activate(context: vscode.ExtensionContext): void {
  const renderer = new Renderer(context.globalStorageUri.fsPath);
  void renderer.cleanUp();
  const intellisense = new Intellisense(renderer.root, context.globalState);
  const integration = new HoverIntegration(
    (lines, document, token) => renderer.renderDoc(lines, getSettings(document), { token }),
    renderLink,
    (document, position, token) => definitionDocs(document.uri, position, token),
    isEnabled
  );
  const selector = [{ scheme: 'file' }, { scheme: 'untitled' }];
  const hovers = new TypstHoverProvider(renderer, intellisense, integration);
  context.subscriptions.push(
    intellisense,
    integration,
    vscode.languages.registerHoverProvider(selector, hovers),
    vscode.languages.registerCompletionItemProvider(selector, intellisense),
    vscode.languages.registerSignatureHelpProvider(selector, intellisense, '(', ','),
    vscode.workspace.onDidChangeTextDocument((event) => void intellisense.onType(event)),
    vscode.window.onDidChangeActiveTextEditor((editor) => intellisense.prepare(editor?.document)),
    // Images are rendered in the theme's colors, and VS Code cannot update an
    // open hover. So it is closed, and the next hover is rendered anew.
    vscode.window.onDidChangeActiveColorTheme(() => void vscode.commands.executeCommand('editor.action.hideHover')),
    vscode.commands.registerCommand('typstDocComments.render', async (target?: { uri: string; line: number; character: number }) => {
      let editor = vscode.window.activeTextEditor;
      if (target) {
        const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(target.uri));
        editor = await vscode.window.showTextDocument(document);
        const position = new vscode.Position(target.line, target.character);
        editor.selection = new vscode.Selection(position, position);
      }
      if (!editor) return;
      const { document, selection } = editor;
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'Rendering Typst' },
        () => hovers.renderAt(document, selection.active)
      );
      await vscode.commands.executeCommand('editor.action.showHover');
    }),
    vscode.commands.registerCommand('typstDocComments.clearImageCache', async () => {
      await renderer.clear();
      void vscode.window.showInformationMessage('Typst Doc Comments: Deleted the rendered images.');
    })
  );
  intellisense.prepare(vscode.window.activeTextEditor?.document);
}
