import * as vscode from 'vscode';
import * as path from 'node:path';
import type * as lsp from 'vscode-languageserver-types';
import { splitLines, findFenceBody, embedFence, MAX_LINES, type FenceBody, type Pos } from './core/parser';
import {
  TinymistClient, type CompletionTriggerKind, type PositionMethod, type PositionRequests, type ResultOf,
} from './core/lsp';
import { getSettings, isEnabled } from './config';
import type { Hints } from './hints';
import { describe, log } from './log';

/** A fence as a Typst document of its own, and the position in it. */
interface Context {
  body: FenceBody;
  text: string;
  lineOffset: number;
  position: Pos;
}

/** Values of LSP enumerations, which exist only as types here. */
const INVOKED: CompletionTriggerKind = 1;
const SNIPPET: lsp.InsertTextFormat = 2;

const TINYMIST = 'myriad-dreamin.tinymist';
const RESTART_DELAY_MS = 10_000;
const SETTLE_MS = 5000;
// Typing one of these, or the second letter of a word, may open suggestions.
// Single letters do not, because they are common variables in math.
const TRIGGER = /[#(<,.:/"@]/;

/** Language features inside Typst fences, provided by Tinymist's server. */
export class Intellisense implements vscode.CompletionItemProvider, vscode.SignatureHelpProvider, vscode.Disposable {
  private client: TinymistClient | undefined = undefined;
  private startedAt = 0;
  private starts = 0;

  constructor(private readonly root: string, private readonly hints: Hints) {}

  dispose(): void {
    this.client?.dispose();
  }

  get available(): boolean {
    return vscode.extensions.getExtension(TINYMIST) !== undefined;
  }

  /** Starts the server ahead of time for documents that contain fences. */
  prepare(document: vscode.TextDocument | undefined): void {
    if (!document || !/`{3,}\s*typst_render\b/.test(document.getText()) || !active(document)) return;
    if (this.available) this.getClient();
    else this.hints.tinymistMissing();
  }

  private getClient(): TinymistClient | undefined {
    const extension = vscode.extensions.getExtension(TINYMIST);
    if (!extension) return undefined;
    if (this.client && !this.client.failure) return this.client;
    if (Date.now() - this.startedAt < RESTART_DELAY_MS) return undefined;
    if (this.client) log.warn(`Tinymist stopped (${this.client.failure?.message}). Starting it again.`);
    this.startedAt = Date.now();
    // A restart means that the server failed, perhaps on a slow network.
    const settle = SETTLE_MS * 2 ** Math.min(this.starts++, 2);
    // Only the user's own setting: a workspace must not choose what is run.
    const configured = vscode.workspace.getConfiguration('tinymist').inspect('serverPath')?.globalValue;
    const bundled = path.join(extension.extensionPath, 'out', process.platform === 'win32' ? 'tinymist.exe' : 'tinymist');
    const serverPath = typeof configured === 'string' && configured ? configured : bundled;
    log.info(`Starting Tinymist ${extension.packageJSON?.version ?? ''} for suggestions within fences: ${serverPath}`);
    const client = new TinymistClient(serverPath, this.root, settle);
    client.ready.then(
      () => log.debug('Tinymist is ready.'),
      (error: unknown) => log.error(`Tinymist could not start: ${describe(error)}`)
    );
    this.client = client;
    return client;
  }

  /** The fence around a position, as a Typst document of its own. */
  context(document: vscode.TextDocument, position: vscode.Position): Context | undefined {
    if (!active(document)) return undefined;
    // This runs while typing, so it looks only at lines a fence can span.
    const first = Math.max(0, position.line - MAX_LINES);
    const lines = splitLines(document.getText(new vscode.Range(first, 0, position.line + MAX_LINES + 1, 0)));
    const body = findFenceBody(lines, { line: position.line - first, character: position.character });
    if (!body) return undefined;
    body.line += first;
    const { text, lineOffset } = embedFence(body, getSettings(document).preamble);
    return {
      body,
      text,
      lineOffset,
      position: { line: position.line - body.line + lineOffset, character: position.character - body.prefix.length },
    };
  }

  private async request<M extends PositionMethod>(
    method: M, context: Context, params?: PositionRequests[M]['params']
  ): Promise<ResultOf<M> | undefined> {
    try {
      return await this.getClient()?.request(method, context.text, context.position, params);
    } catch (error) {
      log.debug(`Tinymist did not answer ${method}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  async provideCompletionItems(
    document: vscode.TextDocument, position: vscode.Position
  ): Promise<vscode.CompletionList | undefined> {
    const context = this.context(document, position);
    if (!context) return undefined;
    const result = await this.request('textDocument/completion', context, { context: { triggerKind: INVOKED } });
    if (!result) return undefined;
    const [items, isIncomplete] = Array.isArray(result) ? [result, false] : [result.items, result.isIncomplete];
    return new vscode.CompletionList(items.flatMap((item) => toCompletionItem(item, context) ?? []), isIncomplete);
  }

  async provideSignatureHelp(
    document: vscode.TextDocument, position: vscode.Position
  ): Promise<vscode.SignatureHelp | undefined> {
    const context = this.context(document, position);
    const result = context && await this.request('textDocument/signatureHelp', context);
    if (!result?.signatures.length) return undefined;
    const help = new vscode.SignatureHelp();
    help.activeSignature = result.activeSignature ?? 0;
    help.activeParameter = result.activeParameter ?? result.signatures[help.activeSignature]?.activeParameter ?? 0;
    help.signatures = result.signatures.map((s) => {
      const signature = new vscode.SignatureInformation(s.label, toDocumentation(s.documentation));
      signature.parameters = (s.parameters ?? []).map((p) =>
        new vscode.ParameterInformation(p.label, toDocumentation(p.documentation)));
      return signature;
    });
    return help;
  }

  /** Documentation of the name at a position. */
  async hover(context: Context): Promise<vscode.MarkdownString[]> {
    const contents = (await this.request('textDocument/hover', context))?.contents;
    if (!contents) return [];
    return [contents].flat().map((c) => {
      const markdown = new vscode.MarkdownString(markedToMarkdown(c));
      markdown.supportHtml = true;
      return markdown;
    });
  }

  /**
   * Opens suggestions while typing in a fence. By default VS Code does not do
   * so in comments and strings, and registering trigger characters would
   * affect code outside fences.
   */
  async onType({ document, contentChanges, reason }: vscode.TextDocumentChangeEvent): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const [change] = contentChanges;
    if (reason !== undefined || contentChanges.length !== 1 || !change || editor?.document !== document) return;
    const { text, range } = change;
    // A pair is a bracket or quote closed automatically.
    if (!range.isEmpty || !(text.length === 1 || text === '()' || text === '""')) return;
    const position = range.start.translate(0, 1);
    const before = document.lineAt(position.line).text.slice(0, position.character);
    if (!TRIGGER.test(text.charAt(0)) && !/(?:^|[^\p{L}\p{N}_#-])\p{L}{2}$/u.test(before)) return;

    const context = this.context(document, position);
    if (!context) return;
    if (!this.available) return this.hints.tinymistMissing();
    const result = await this.request('textDocument/completion', context, { context: { triggerKind: INVOKED } });
    if (!(Array.isArray(result) ? result : result?.items)?.length) return;

    // The user may have typed on, but only within the same word.
    const cursor = editor.selection.active;
    if (vscode.window.activeTextEditor !== editor || cursor.line !== position.line || cursor.isBefore(position)) return;
    if (!/^[\p{L}\p{N}_-]*$/u.test(document.getText(new vscode.Range(position, cursor)))) return;
    await vscode.commands.executeCommand('editor.action.triggerSuggest', { auto: true });
  }
}

/** Whether Tinymist may run for a document: not when rendering is manual. */
function active(document: vscode.TextDocument): boolean {
  return isEnabled(document) && getSettings(document).rendering === 'automatic';
}

function toDocumentation(
  documentation: string | lsp.MarkupContent | undefined
): string | vscode.MarkdownString | undefined {
  if (!documentation || typeof documentation === 'string') return documentation || undefined;
  return documentation.kind === 'markdown' ? new vscode.MarkdownString(documentation.value) : documentation.value;
}

function markedToMarkdown(content: lsp.MarkupContent | lsp.MarkedString): string {
  if (typeof content === 'string') return content;
  return 'language' in content ? `\`\`\`${content.language}\n${content.value}\n\`\`\`` : content.value;
}

/**
 * Converts an LSP completion item. Items that edit text outside the fence, such
 * as the preamble, are dropped.
 */
function toCompletionItem(item: lsp.CompletionItem, { body, lineOffset }: Context): vscode.CompletionItem | undefined {
  const lastLine = body.line + body.code.split('\n').length - 1;
  const toRange = ({ start, end }: lsp.Range): vscode.Range | undefined => {
    const [from, to] = [start, end].map((p) => ({ line: p.line - lineOffset + body.line, character: p.character + body.prefix.length }));
    return from.line < body.line || to.line > lastLine
      ? undefined
      : new vscode.Range(from.line, from.character, to.line, to.character);
  };
  // VS Code repeats the line's indentation, but not its comment marker.
  const withPrefix = (text: string): string => text.replace(/\r?\n/g, `\n${body.prefix.trimStart()}`);

  const result = new vscode.CompletionItem(
    item.labelDetails ? { label: item.label, ...item.labelDetails } : item.label,
    // LSP's kinds start at 1, VS Code's at 0, in the same order.
    item.kind === undefined ? undefined : ((item.kind - 1) as vscode.CompletionItemKind)
  );
  const text = withPrefix(item.textEdit?.newText ?? item.insertText ?? item.label);
  result.insertText = item.insertTextFormat === SNIPPET ? new vscode.SnippetString(text) : text;
  if (item.textEdit) {
    const range = toRange('range' in item.textEdit ? item.textEdit.range : item.textEdit.replace);
    if (!range) return undefined;
    result.range = range;
  }
  if (item.additionalTextEdits?.length) {
    result.additionalTextEdits = [];
    for (const edit of item.additionalTextEdits) {
      const range = toRange(edit.range);
      if (!range) return undefined;
      result.additionalTextEdits.push(new vscode.TextEdit(range, withPrefix(edit.newText)));
    }
  }
  result.detail = item.detail;
  result.documentation = toDocumentation(item.documentation);
  result.sortText = item.sortText;
  result.filterText = item.filterText;
  result.preselect = item.preselect;
  result.commitCharacters = item.commitCharacters;
  // Tinymist's own commands exist only once that extension is active.
  if (item.command?.command.startsWith('editor.action.')) result.command = item.command;
  return result;
}
