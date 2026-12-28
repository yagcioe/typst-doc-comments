import * as vscode from 'vscode';
import { splitLines, extractAll } from './core/parser';
import { htmlSafe } from './core/markdown';
import { describe, log } from './log';

/*
 * VS Code does not let extensions change each other's hovers. Some language
 * extensions export their language client, though, whose middleware can be
 * extended. None of this is a stable API: if anything is missing, the caller
 * shows a hover section of its own instead. So everything taken from other
 * extensions is `unknown` until checked.
 */

type ProvideHoverSignature = (
  document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken
) => vscode.ProviderResult<vscode.Hover>;

/** The part of vscode-languageclient's middleware that is used here. */
interface Middleware {
  provideHover?: ((
    this: Middleware,
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
    next: ProvideHoverSignature
  ) => vscode.ProviderResult<vscode.Hover>) | undefined;
}

type ProvideHover = NonNullable<Middleware['provideHover']>;

/** The part of vscode-languageclient's LanguageClient that is used here. */
interface LanguageClient {
  clientOptions: { middleware?: Middleware };
}

interface Server {
  extension: string;
  language: string;
  schemes: string[];
  /**
   * Whether the hover differs from the comment in the source, so that fences
   * can no longer be found in it.
   */
  rewritesDocs: boolean;
  /** Finds the language client in the extension's exports. */
  getClient: (exports: unknown) => unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isLanguageClient(value: unknown): value is LanguageClient {
  return isObject(value) && isObject(value['clientOptions']);
}

const SERVERS: readonly Server[] = [
  {
    extension: 'rust-lang.rust-analyzer',
    language: 'rust',
    schemes: ['file'],
    rewritesDocs: false,
    getClient: (exports) => (isObject(exports) ? exports['client'] : undefined),
  },
  {
    extension: 'ms-python.vscode-pylance',
    language: 'python',
    schemes: ['file', 'untitled'],
    rewritesDocs: true,
    getClient: (exports) => {
      const client = isObject(exports) ? exports['client'] : undefined;
      const getClient = isObject(client) ? client['getClient'] : undefined;
      return typeof getClient === 'function' ? getClient.call(client) : undefined;
    },
  },
];

const CHECK_INTERVAL_MS = 3000;
const SEPARATOR = /\r?\n---\r?\n/;

/** Puts rendered snippets into the hovers of language servers. */
export class HoverIntegration implements vscode.Disposable {
  private readonly patched = new Map<Middleware, { original: Middleware['provideHover']; replacement: ProvideHover }>();
  /** Servers whose current client includes our images. */
  private readonly connected = new Set<Server>();
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly render: (
      lines: string[], document: vscode.TextDocument, token: vscode.CancellationToken
    ) => Promise<{ markdown: string; html: boolean; missing: number; rendered: number }>,
    /** A link that renders the snippets at a position, for when rendering is manual. */
    private readonly renderLink: (uri: vscode.Uri, position: vscode.Position) => vscode.MarkdownString,
    private readonly findDocs: (
      document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken
    ) => Promise<string[][]>,
    private readonly isEnabled: (document: vscode.TextDocument) => boolean
  ) {
    // Servers start late and get a new client when restarted.
    this.timer = setInterval(() => SERVERS.forEach((s) => void this.connect(s)), CHECK_INTERVAL_MS);
  }

  dispose(): void {
    clearInterval(this.timer);
    for (const [middleware, { original, replacement }] of this.patched) {
      if (middleware.provideHover === replacement) middleware.provideHover = original;
    }
    this.patched.clear();
  }

  /** Whether the language server's hover for a document includes our images. */
  covers(document: vscode.TextDocument): boolean {
    const server = SERVERS.find((s) => s.language === document.languageId && s.schemes.includes(document.uri.scheme));
    return server !== undefined && this.connected.has(server);
  }

  private async connect(server: Server): Promise<void> {
    try {
      const extension = vscode.extensions.getExtension<unknown>(server.extension);
      const client: unknown = extension?.isActive ? await server.getClient(extension.exports) : undefined;
      if (!isLanguageClient(client)) {
        this.connected.delete(server);
        return;
      }
      const middleware = (client.clientOptions.middleware ??= {});
      this.connected.add(server);
      if (this.patched.has(middleware)) return;
      const original = middleware.provideHover;
      const replacement: ProvideHover = async (document, position, token, next) => {
        const hover = await (original ? original.call(middleware, document, position, token, next) : next(document, position, token));
        try {
          if (hover && this.isEnabled(document)) await this.extend(hover, server, document, position, token);
        } catch (error) {
          log.error(`Could not add Typst images to the hover of ${server.extension}: ${describe(error)}`);
        }
        return hover;
      };
      middleware.provideHover = replacement;
      this.patched.set(middleware, { original, replacement });
      log.info(`Adding Typst images to the hovers of ${server.extension}.`);
    } catch (error) {
      this.connected.delete(server);
      log.error(`Could not connect to the language client of ${server.extension}: ${describe(error)}`);
    }
  }

  private async extend(
    hover: vscode.Hover,
    server: Server,
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): Promise<void> {
    const contents = hover.contents.filter((c) => c instanceof vscode.MarkdownString);
    let missing = false;
    if (!server.rewritesDocs) {
      await Promise.all(contents.map(async (content) => {
        const lines = splitLines(content.value);
        if (!extractAll(lines).length) return;
        const result = await this.render(lines, document, token);
        if (result.rendered > 0) {
          content.value = result.markdown;
          // Without HTML images the server's choice stays.
          if (result.html) content.supportHtml = true;
        }
        missing ||= result.missing > 0;
      }));
    } else {
      const docs = await this.findDocs(document, position, token);
      const results = await Promise.all(docs.map((d) => this.render(d, document, token)));
      missing = results.some((r) => r.missing > 0);
      if (results.some((r) => r.rendered > 0)) {
        const rendered = results.map((r) => r.markdown).join('\n\n---\n\n');
        const html = results.some((r) => r.html);
        // The signature comes first, then a rule, then the documentation.
        const content = contents.find((c) => SEPARATOR.test(c.value));
        if (content) {
          const signature = content.value.split(SEPARATOR, 1)[0];
          content.value = `${html ? htmlSafe(signature) : signature}\n\n---\n\n${rendered}`;
          if (html) content.supportHtml = true;
        } else {
          const markdown = new vscode.MarkdownString(rendered);
          markdown.supportHtml = html;
          hover.contents.push(markdown);
        }
      }
    }
    if (missing) hover.contents.push(this.renderLink(document.uri, position));
  }
}
