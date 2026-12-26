'use strict';

const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const { splitLines, findSnippetAt, extractAll, findDoc, replaceSnippets } = require('./core/parser');
const { TypstError, buildSource, compile, hash } = require('./core/compiler');
const { PromiseCache } = require('./core/cache');
const { getConfig, isEnabled } = require('./config');
const { Intellisense } = require('./intellisense');
const { HoverIntegration } = require('./integration');

/** @typedef {import('./core/parser').Snippet} Snippet */

const CACHE_SIZE = 200;
// VS Code cuts hover Markdown at about 100,000 characters.
const MAX_INLINE_SVG = 20_000;
const MAX_INLINE_TOTAL = 60_000;
const MAX_IMAGE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Turns snippets into hover sections. */
class Renderer {
  /** @param {string} storage */
  constructor(storage) {
    this.root = path.join(storage, 'root');
    this.images = path.join(storage, 'images');
    /** @type {PromiseCache<{ file: string, data?: string }>} */
    this.cache = new PromiseCache(CACHE_SIZE);
  }

  /**
   * A snippet on its own.
   * @param {Snippet} snippet
   * @param {vscode.WorkspaceConfiguration} config
   */
  async render(snippet, config) {
    const markdown = new vscode.MarkdownString();
    try {
      const { data, file } = await this.image(snippet, config);
      markdown.appendMarkdown(`![Typst](${data ?? file})`);
    } catch (error) {
      markdown.appendCodeblock(errorText(error), 'text');
    }
    return markdown;
  }

  /**
   * Markdown with its snippets replaced by images.
   * @param {string[]} lines
   * @param {vscode.WorkspaceConfiguration} config
   */
  async renderDoc(lines, config) {
    const snippets = extractAll(lines);
    const images = await Promise.all(snippets.map((snippet) =>
      this.image(snippet, config, snippet.inline).catch((error) => ({ error }))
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

  /**
   * @param {Snippet} snippet
   * @param {vscode.WorkspaceConfiguration} config
   * @param {boolean} [inline] whether the image goes within a line of text
   */
  image(snippet, config, inline) {
    const typstPath = config.get('typstPath', 'typst').trim() || 'typst';
    const source = buildSource(snippet, {
      textSize: config.get('textSize', 11),
      textColor: textColor(),
      preamble: config.get('preamble', ''),
      inline,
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
  async cleanUp() {
    const names = await fs.readdir(this.images).catch(() => []);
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

/** @param {unknown} error */
function errorText(error) {
  if (!(error instanceof TypstError)) console.error('typst-doc-comments:', error);
  return `Typst: ${error instanceof Error ? error.message : error}`;
}

function textColor() {
  switch (vscode.window.activeColorTheme.kind) {
    case vscode.ColorThemeKind.Light: return '#333333';
    case vscode.ColorThemeKind.HighContrastLight: return '#000000';
    case vscode.ColorThemeKind.HighContrast: return '#ffffff';
    default: return '#cccccc';
  }
}

/** @implements {vscode.HoverProvider} */
class TypstHoverProvider {
  /** @param {Renderer} renderer @param {Intellisense} intellisense @param {HoverIntegration} integration */
  constructor(renderer, intellisense, integration) {
    this.integration = integration;
    this.renderer = renderer;
    this.intellisense = intellisense;
    /** Positions whose hovers are being requested by this provider. @type {Set<string>} */
    this.pending = new Set();
  }

  /**
   * @param {vscode.TextDocument} document
   * @param {vscode.Position} position
   * @param {vscode.CancellationToken} token
   */
  async provideHover(document, position, token) {
    if (!isEnabled(document)) return undefined;
    const config = getConfig(document);

    const snippet = findSnippetAt(splitLines(document.getText()), position);
    if (snippet) {
      const { start, end } = snippet.range;
      const range = new vscode.Range(start.line, start.character, end.line, end.character);
      const context = this.intellisense.available ? this.intellisense.context(document, position) : undefined;
      if (!context) return new vscode.Hover(await this.renderer.render(snippet, config), range);
      const [image, docs] = await Promise.all([this.renderer.render(snippet, config), this.intellisense.hover(context)]);
      // VS Code asks again only outside the range, and each word has its own docs.
      return new vscode.Hover([image, ...docs], document.getWordRangeAtPosition(position));
    }

    const word = document.getWordRangeAtPosition(position);
    if (!word || this.integration.covers(document)) return undefined;
    const docs = await this.symbolDocs(document.uri, position, token);
    if (!docs.length || token.isCancellationRequested) return undefined;
    const rendered = await Promise.all(docs.map((d) => this.renderer.renderDoc(d, config)));
    return new vscode.Hover(rendered.map((r) => new vscode.MarkdownString(r)), word);
  }

  /**
   * Documentation of a symbol, as Markdown, where it contains snippets.
   * @param {vscode.Uri} uri
   * @param {vscode.Position} position
   * @param {vscode.CancellationToken} token
   */
  async symbolDocs(uri, position, token) {
    // Our own request for hovers also reaches this provider.
    const key = `${uri}:${position.line}:${position.character}`;
    if (this.pending.has(key)) return [];

    // The source comes first because language servers may mangle fences:
    // Pylance, for one, turns our fences into a Python block.
    const fromSource = await definitionDocs(uri, position, token);
    if (fromSource.length || token.isCancellationRequested || this.pending.has(key)) return fromSource;

    this.pending.add(key);
    try {
      /** @type {vscode.Hover[]} */
      const hovers = (await vscode.commands.executeCommand('vscode.executeHoverProvider', uri, position)) ?? [];
      const docs = hovers.flatMap((h) => h.contents).map((c) => splitLines(toMarkdown(c)));
      return unique(docs.filter((d) => extractAll(d).length));
    } finally {
      this.pending.delete(key);
    }
  }
}

/**
 * Comments or docstrings containing snippets at a symbol's definitions.
 * @param {vscode.Uri} uri
 * @param {vscode.Position} position
 * @param {vscode.CancellationToken} token
 */
async function definitionDocs(uri, position, token) {
  /** @type {(vscode.Location | vscode.LocationLink)[]} */
  const definitions = (await vscode.commands.executeCommand('vscode.executeDefinitionProvider', uri, position)) ?? [];
  /** @type {string[][]} */
  const found = [];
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

/** @param {vscode.MarkdownString | vscode.MarkedString} content */
function toMarkdown(content) {
  if (typeof content === 'string') return content;
  return 'language' in content ? `\`\`\`${content.language}\n${content.value}\n\`\`\`` : content.value;
}

/** @param {string[][]} docs */
function unique(docs) {
  return [...new Map(docs.map((d) => [d.join('\n'), d])).values()];
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  const renderer = new Renderer(context.globalStorageUri.fsPath);
  void renderer.cleanUp();
  const intellisense = new Intellisense(renderer.root, context.globalState);
  const integration = new HoverIntegration(
    (lines, document) => renderer.renderDoc(lines, getConfig(document)),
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

module.exports = { activate };
