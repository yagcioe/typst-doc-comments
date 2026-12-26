'use strict';

const vscode = require('vscode');
const { splitLines, extractAll } = require('./core/parser');

/**
 * VS Code does not let extensions change each other's hovers. Some language
 * extensions export their language client, though, whose middleware can be
 * extended. None of this is a stable API: if anything is missing, the caller
 * shows a hover section of its own instead.
 *
 * @typedef {{ provideHover?: (document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken, next: Function) => any }} Middleware
 * @typedef {{ extension: string, language: string, schemes: string[], rewritesDocs: boolean, getClient: (exports: any) => any }} Server
 *   rewritesDocs: whether the hover differs from the comment in the source, so
 *   that fences can no longer be found in it. getClient may return a promise.
 */

/** @type {Server[]} */
const SERVERS = [
  {
    extension: 'rust-lang.rust-analyzer',
    language: 'rust',
    schemes: ['file'],
    rewritesDocs: false,
    getClient: (exports) => exports?.client,
  },
  {
    extension: 'ms-python.vscode-pylance',
    language: 'python',
    schemes: ['file', 'untitled'],
    rewritesDocs: true,
    getClient: (exports) => exports?.client?.getClient?.(),
  },
];

const CHECK_INTERVAL_MS = 3000;
const SEPARATOR = /\r?\n---\r?\n/;

/** Puts rendered snippets into the hovers of language servers. */
class HoverIntegration {
  /**
   * @param {(lines: string[], document: vscode.TextDocument) => Promise<string>} render
   * @param {(document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken) => Promise<string[][]>} findDocs
   * @param {(document: vscode.TextDocument) => boolean} isEnabled
   */
  constructor(render, findDocs, isEnabled) {
    this.render = render;
    this.findDocs = findDocs;
    this.isEnabled = isEnabled;
    /** @type {Map<Middleware, { original: Middleware['provideHover'], replacement: Middleware['provideHover'] }>} */
    this.patched = new Map();
    /** Servers whose current client includes our images. @type {Set<Server>} */
    this.connected = new Set();
    // Servers start late and get a new client when restarted.
    this.timer = setInterval(() => SERVERS.forEach((s) => void this.connect(s)), CHECK_INTERVAL_MS);
  }

  dispose() {
    clearInterval(this.timer);
    for (const [middleware, { original, replacement }] of this.patched) {
      if (middleware.provideHover === replacement) middleware.provideHover = original;
    }
    this.patched.clear();
  }

  /**
   * Whether the language server's hover for a document includes our images.
   * @param {vscode.TextDocument} document
   */
  covers(document) {
    const server = SERVERS.find((s) => s.language === document.languageId && s.schemes.includes(document.uri.scheme));
    return server !== undefined && this.connected.has(server);
  }

  /** @param {Server} server */
  async connect(server) {
    try {
      const extension = vscode.extensions.getExtension(server.extension);
      const client = extension?.isActive ? await server.getClient(extension.exports) : undefined;
      if (!client?.clientOptions) {
        this.connected.delete(server);
        return;
      }
      /** @type {Middleware} */
      const middleware = (client.clientOptions.middleware ??= {});
      this.connected.add(server);
      if (this.patched.has(middleware)) return;
      const original = middleware.provideHover;
      /** @type {Middleware['provideHover']} */
      const replacement = async (document, position, token, next) => {
        const hover = await (original ? original.call(middleware, document, position, token, next) : next(document, position, token));
        try {
          if (hover && this.isEnabled(document)) await this.extend(hover, server, document, position, token);
        } catch (error) {
          console.error('typst-doc-comments:', error);
        }
        return hover;
      };
      middleware.provideHover = replacement;
      this.patched.set(middleware, { original, replacement });
    } catch (error) {
      this.connected.delete(server);
      console.error('typst-doc-comments:', error);
    }
  }

  /**
   * @param {vscode.Hover} hover
   * @param {Server} server
   * @param {vscode.TextDocument} document
   * @param {vscode.Position} position
   * @param {vscode.CancellationToken} token
   */
  async extend(hover, server, document, position, token) {
    const contents = hover.contents.filter((c) => c instanceof vscode.MarkdownString);
    if (!server.rewritesDocs) {
      await Promise.all(contents.map(async (content) => {
        const lines = splitLines(content.value);
        if (extractAll(lines).length) content.value = await this.render(lines, document);
      }));
      return;
    }
    const docs = await this.findDocs(document, position, token);
    if (!docs.length) return;
    const rendered = (await Promise.all(docs.map((d) => this.render(d, document)))).join('\n\n---\n\n');
    // The signature comes first, then a rule, then the documentation.
    const content = contents.find((c) => SEPARATOR.test(c.value));
    if (content) content.value = `${content.value.split(SEPARATOR, 1)[0]}\n\n---\n\n${rendered}`;
    else hover.contents.push(new vscode.MarkdownString(rendered));
  }
}

module.exports = { HoverIntegration };
