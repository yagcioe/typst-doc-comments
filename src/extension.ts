import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { splitLines, findSnippetAt, extractAll, findDoc, replaceSnippets, altText, type Snippet } from './core/parser';
import { TypstError, TypstNotFound, buildSource, compile, hash, knownVersion, typstVersion, type Version } from './core/compiler';
import { PromiseCache } from './core/cache';
import { interfaceFonts, parseFontFamilies } from './core/fonts';
import { centeredImage, htmlSafe, markdownImage } from './core/markdown';
import { cropToInk, minifySvg } from './core/svg';
import { LiveShare } from './liveshare';
import { Cancelled, JobQueue } from './core/queue';
import { getSettings, isEnabled, type Settings } from './config';
import { Intellisense } from './intellisense';
import { HoverIntegration } from './integration';
import { Hints } from './hints';
import { describe, excerpt, log } from './log';

/**
 * A rendered snippet. A small one is kept in memory and written to a file only
 * when a hover has no room left for it; a large one is written at once. Up to
 * a size that fits in a hover, it stays in memory too, for Live Share guests,
 * who cannot read the host's files.
 */
interface Image {
  key: string;
  /** Size of the SVG in bytes. */
  size: number;
  /** Data URI, unless the image is too large for a hover. */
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
/** Images up to this size in bytes are embedded in hovers, the larger ones written to files. */
const MAX_INLINE_SVG = 20_000;
/** Room around the drawing of a block image, in pt, so that its edges are not cut when scaled. */
const CROP_MARGIN = 1;
const MAX_INLINE_TOTAL = 60_000;
/**
 * While hosting a Live Share session, images are embedded up to this many
 * characters in a hover, so that guests can see them. VS Code cuts hover
 * Markdown at 100,000 characters, which leaves room for the text.
 */
const MAX_HOSTED_TOTAL = 90_000;
const MAX_IMAGE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// Typst uses several threads itself.
const MAX_COMPILERS = Math.max(2, Math.min(4, Math.floor(os.availableParallelism() / 2)));

/** Turns snippets into hover sections. */
class Renderer {
  readonly root: string;
  readonly images: string;
  private readonly cache = new PromiseCache<Image>(CACHE_SIZE);
  private readonly queue = new JobQueue(MAX_COMPILERS);
  /** Paths of Typst CLIs whose version has been logged. */
  private readonly logged = new Set<string>();

  constructor(storage: string, private readonly liveShare: LiveShare, private readonly hints: Hints) {
    this.root = path.join(storage, 'root');
    this.images = path.join(storage, 'images');
  }

  /** A snippet on its own. Undefined if it was not rendered because rendering is manual. */
  async render(snippet: Snippet, settings: Settings, options: RenderOptions = {}): Promise<vscode.MarkdownString | undefined> {
    const markdown = new vscode.MarkdownString();
    try {
      const image = await this.image(snippet, settings, false, options);
      const budget = { left: this.liveShare.isHosting ? MAX_HOSTED_TOTAL : MAX_INLINE_TOTAL };
      markdown.appendMarkdown(markdownImage(altText(snippet.code), await this.source(image, budget)));
    } catch (error) {
      if (error instanceof NotRendered) return undefined;
      markdown.appendCodeblock(this.errorText(error, snippet), 'text');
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
    const budget = { left: this.liveShare.isHosting ? MAX_HOSTED_TOTAL : MAX_INLINE_TOTAL };
    let missing = 0;
    let html = false;
    const replacements = await Promise.all(images.map(async (image, i) => {
      if ('error' in image) {
        if (image.error instanceof NotRendered) {
          missing++;
          return source(lines, snippets[i]);
        }
        return `\`${this.errorText(image.error, snippets[i]).replace(/`/g, "'").replace(/\s+/g, ' ')}\``;
      }
      const src = await this.source(image, budget);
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
    const version = compiles ? await this.version(typstPath) : knownVersion(typstPath);
    if (!compiles && !version) throw new NotRendered();
    const hosting = await this.liveShare.hostingNow();
    const source = buildSource(snippet, {
      textSize: settings.textSize,
      textColor: textColor(),
      preamble: settings.preamble,
      inline,
      // Live Share forwards hovers without their HTML, so guests get Markdown images, which sit on the baseline.
      center: !hosting,
      version,
      fonts: fonts(settings),
    });
    const key = hash(typstPath, source.source);
    if (!compiles && !this.cache.has(key)) throw new NotRendered();
    for (let attempt = 0; ; attempt++) {
      const image = this.cache.get(key, () => this.queue.add(key, async () => {
        const started = Date.now();
        const compiled = await compile(typstPath, source, this.root);
        // Inline images keep their page, which centers them on the baseline.
        const svg = minifySvg(inline ? compiled : cropToInk(compiled, CROP_MARGIN));
        const data = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
        log.debug(`Rendered ${inline ? 'inline ' : ''}${excerpt(snippet.code)} in ${Date.now() - started} ms, ${(svg.length / 1024).toFixed(1)} KB.`);
        return {
          key,
          size: svg.length,
          centered: source.centered,
          data: data.length <= MAX_HOSTED_TOTAL ? data : undefined,
          file: svg.length > MAX_INLINE_SVG ? this.write(key, svg) : undefined,
        };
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

  /**
   * The source of an image in a hover: its data while the hover has room,
   * else its file. While hosting Live Share, larger images are embedded too.
   */
  private async source(image: Image, budget: { left: number }): Promise<string> {
    const { data } = image;
    const fits = data !== undefined && data.length <= budget.left && (this.liveShare.isHosting || image.size <= MAX_INLINE_SVG);
    if (!fits) return this.file(image);
    budget.left -= data.length;
    return data;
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

  /** The version of the Typst CLI, logged the first time it is read. */
  private async version(typstPath: string): Promise<Version | undefined> {
    const version = await typstVersion(typstPath, this.root);
    if (version && !this.logged.has(typstPath)) {
      this.logged.add(typstPath);
      log.info(`Typst ${version.join('.')} ("${typstPath}").`);
    }
    return version;
  }

  /** The text of an error in a hover. Logs it, and tells the user if Typst is missing. */
  private errorText(error: unknown, snippet: Snippet): string {
    if (error instanceof TypstNotFound) this.hints.typstMissing(error.typstPath);
    else if (error instanceof TypstError) log.info(`Typst error in ${excerpt(snippet.code)}: ${error.message}`);
    else log.error(`Could not render ${excerpt(snippet.code)}: ${describe(error)}`);
    return `Typst: ${error instanceof Error ? error.message : String(error)}`;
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

/** Fonts like VS Code's: text as in hovers, code as in the editor. */
function fonts(settings: Settings): { text: string[]; code: string[] } {
  const own = parseFontFamilies(settings.fontFamily);
  const editor = vscode.workspace.getConfiguration('editor').get<unknown>('fontFamily');
  return {
    text: own.length ? own : interfaceFonts(process.platform),
    code: typeof editor === 'string' ? parseFontFamilies(editor) : [],
  };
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
  log.info(`Typst Doc Comments ${context.extension.packageJSON?.version ?? ''} in VS Code ${vscode.version}, ${process.platform}.`);
  const hints = new Hints(context.globalState);
  const liveShare = new LiveShare(context.extensionPath);
  const renderer = new Renderer(context.globalStorageUri.fsPath, liveShare, hints);
  void renderer.cleanUp();
  const intellisense = new Intellisense(renderer.root, hints);
  const integration = new HoverIntegration(
    (lines, document, token) => renderer.renderDoc(lines, getSettings(document), { token }),
    renderLink,
    (document, position, token) => definitionDocs(document.uri, position, token),
    isEnabled
  );
  const selector = [{ scheme: 'file' }, { scheme: 'untitled' }];
  const hovers = new TypstHoverProvider(renderer, intellisense, integration);
  context.subscriptions.push(
    log,
    liveShare,
    liveShare.onDidChangeHosting((hosting) => log.info(hosting
      ? 'Hosting a Live Share session: images are embedded up to the hover limit, formulas within a line are Markdown images.'
      : 'No longer hosting a Live Share session.')),
    vscode.commands.registerCommand('typstDocComments.showOutput', () => log.show()),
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
