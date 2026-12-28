import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { splitLines, findSnippetAt, extractAll, findDoc, replaceSnippets, type Snippet } from './core/parser';
import { TypstError, buildSource, compile, hash, typstVersion } from './core/compiler';
import { PromiseCache } from './core/cache';
import { getSettings, isEnabled, type Settings } from './config';
import { Intellisense } from './intellisense';
import { HoverIntegration } from './integration';

/** A rendered snippet: a file URI, and a data URI if the image is small. */
interface Image {
  file: string;
  data?: string | undefined;
}

const CACHE_SIZE = 200;
// VS Code cuts hover Markdown at about 100,000 characters.
const MAX_INLINE_SVG = 20_000;
const MAX_INLINE_TOTAL = 60_000;
const MAX_IMAGE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Turns snippets into hover sections. */
class Renderer {
  readonly root: string;
  readonly images: string;
  readonly cache = new PromiseCache<Image>(CACHE_SIZE);

  constructor(storage: string) {
    this.root = path.join(storage, 'root');
    this.images = path.join(storage, 'images');
  }

  /** A snippet on its own. */
  async render(snippet: Snippet, settings: Settings): Promise<vscode.MarkdownString> {
    const markdown = new vscode.MarkdownString();
    try {
      const { data, file } = await this.image(snippet, settings);
      markdown.appendMarkdown(`![Typst](${data ?? file})`);
    } catch (error) {
      markdown.appendCodeblock(errorText(error), 'text');
    }
    return markdown;
  }

  /** Markdown with its snippets replaced by images. */
  async renderDoc(lines: readonly string[], settings: Settings): Promise<string> {
    const snippets = extractAll(lines);
    const images = await Promise.all(snippets.map((snippet) =>
      this.image(snippet, settings, snippet.inline).catch((error: unknown) => ({ error }))
    ));
    let budget = MAX_INLINE_TOTAL;
    const replacements = images.map((image) => {
      if ('error' in image) return `\`${errorText(image.error).replace(/`/g, "'").replace(/\s+/g, ' ')}\``;
      if (!image.data || image.data.length > budget) return `![Typst](${image.file})`;
      budget -= image.data.length;
      return `![Typst](${image.data})`;
    });
    return replaceSnippets(lines, snippets, replacements);
  }

  /** @param inline whether the image goes within a line of text */
  async image(snippet: Snippet, settings: Settings, inline?: boolean): Promise<Image> {
    const { typstPath } = settings;
    const source = buildSource(snippet, {
      textSize: settings.textSize,
      textColor: textColor(),
      preamble: settings.preamble,
      inline,
      version: await typstVersion(typstPath, this.root),
    });
    const key = hash(typstPath, source.source);
    return this.cache.get(key, async () => {
      const svg = await compile(typstPath, source, this.root);
      const file = path.join(this.images, `${key}.svg`);
      await fs.mkdir(this.images, { recursive: true });
      await fs.writeFile(file, svg);
      return {
        file: vscode.Uri.file(file).toString(),
        data: svg.length <= MAX_INLINE_SVG
          ? `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
          : undefined,
      };
    });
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

function errorText(error: unknown): string {
  if (!(error instanceof TypstError)) console.error('typst-doc-comments:', error);
  return `Typst: ${error instanceof Error ? error.message : error}`;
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
      const context = this.intellisense.available ? this.intellisense.context(document, position) : undefined;
      if (!context) return new vscode.Hover(await this.renderer.render(snippet, settings), range);
      const [image, docs] = await Promise.all([this.renderer.render(snippet, settings), this.intellisense.hover(context)]);
      // VS Code asks again only outside the range, and each word has its own docs.
      return new vscode.Hover([image, ...docs], document.getWordRangeAtPosition(position));
    }

    const word = document.getWordRangeAtPosition(position);
    if (!word || this.integration.covers(document)) return undefined;
    const docs = await this.symbolDocs(document.uri, position, token);
    if (!docs.length || token.isCancellationRequested) return undefined;
    const rendered = await Promise.all(docs.map((d) => this.renderer.renderDoc(d, settings)));
    return new vscode.Hover(rendered.map((r) => new vscode.MarkdownString(r)), word);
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
    (lines, document) => renderer.renderDoc(lines, getSettings(document)),
    (document, position, token) => definitionDocs(document.uri, position, token),
    isEnabled
  );
  const selector = [{ scheme: 'file' }, { scheme: 'untitled' }];
  context.subscriptions.push(
    intellisense,
    integration,
    vscode.languages.registerHoverProvider(selector, new TypstHoverProvider(renderer, intellisense, integration)),
    vscode.languages.registerCompletionItemProvider(selector, intellisense),
    vscode.languages.registerSignatureHelpProvider(selector, intellisense, '(', ','),
    vscode.workspace.onDidChangeTextDocument((event) => void intellisense.onType(event)),
    vscode.window.onDidChangeActiveTextEditor((editor) => intellisense.prepare(editor?.document))
  );
  intellisense.prepare(vscode.window.activeTextEditor?.document);
}
