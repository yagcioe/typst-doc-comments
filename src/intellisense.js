'use strict';

const vscode = require('vscode');
const path = require('node:path');
const { splitLines, findFenceBody, embedFence, MAX_LINES } = require('./core/parser');
const { TinymistClient } = require('./core/lsp');
const { getConfig, isEnabled } = require('./config');

/** @typedef {import('./core/parser').FenceBody} FenceBody */
/** @typedef {{ body: FenceBody, text: string, lineOffset: number, position: { line: number, character: number } }} Context */

const TINYMIST = 'myriad-dreamin.tinymist';
const RESTART_DELAY_MS = 10_000;
const SETTLE_MS = 5000;
const HINT_SHOWN = 'tinymistHintShown';
// Typing one of these, or the second letter of a word, may open suggestions.
// Single letters do not, because they are common variables in math.
const TRIGGER = /[#(<,.:/"@]/;

/** Language features inside Typst fences, provided by Tinymist's server. */
class Intellisense {
  /** @param {string} root @param {vscode.Memento} state */
  constructor(root, state) {
    this.root = root;
    this.state = state;
    /** @type {TinymistClient | undefined} */
    this.client = undefined;
    this.startedAt = 0;
    this.starts = 0;
  }

  dispose() {
    this.client?.dispose();
  }

  get available() {
    return vscode.extensions.getExtension(TINYMIST) !== undefined;
  }

  /**
   * Starts the server ahead of time for documents that contain fences.
   * @param {vscode.TextDocument | undefined} document
   */
  prepare(document) {
    if (document && /`{3,}\s*typst_render\b/.test(document.getText()) && isEnabled(document)) this.getClient();
  }

  getClient() {
    const extension = vscode.extensions.getExtension(TINYMIST);
    if (!extension) return undefined;
    if (this.client && !this.client.failure) return this.client;
    if (Date.now() - this.startedAt < RESTART_DELAY_MS) return undefined;
    this.startedAt = Date.now();
    // A restart means that the server failed, perhaps on a slow network.
    const settle = SETTLE_MS * 2 ** Math.min(this.starts++, 2);
    // Only the user's own setting: a workspace must not choose what is run.
    const configured = vscode.workspace.getConfiguration('tinymist').inspect('serverPath')?.globalValue;
    const bundled = path.join(extension.extensionPath, 'out', process.platform === 'win32' ? 'tinymist.exe' : 'tinymist');
    this.client = new TinymistClient(typeof configured === 'string' && configured ? configured : bundled, this.root, settle);
    return this.client;
  }

  /**
   * The fence around a position, as a Typst document of its own.
   * @param {vscode.TextDocument} document
   * @param {vscode.Position} position
   * @returns {Context | undefined}
   */
  context(document, position) {
    if (!isEnabled(document)) return undefined;
    // This runs while typing, so it looks only at lines a fence can span.
    const first = Math.max(0, position.line - MAX_LINES);
    const lines = splitLines(document.getText(new vscode.Range(first, 0, position.line + MAX_LINES + 1, 0)));
    const body = findFenceBody(lines, { line: position.line - first, character: position.character });
    if (!body) return undefined;
    body.line += first;
    const { text, lineOffset } = embedFence(body, getConfig(document).get('preamble', ''));
    return {
      body,
      text,
      lineOffset,
      position: { line: position.line - body.line + lineOffset, character: position.character - body.prefix.length },
    };
  }

  /**
   * @param {string} method
   * @param {Context} context
   * @param {object} [params]
   */
  async request(method, context, params) {
    try {
      return await this.getClient()?.request(method, context.text, context.position, params);
    } catch (error) {
      console.error('typst-doc-comments:', error);
      return undefined;
    }
  }

  /** @param {vscode.TextDocument} document @param {vscode.Position} position */
  async provideCompletionItems(document, position) {
    const context = this.context(document, position);
    if (!context) return undefined;
    const result = await this.request('textDocument/completion', context, { context: { triggerKind: 1 } });
    if (!result) return undefined;
    const items = Array.isArray(result) ? result : result.items;
    return new vscode.CompletionList(
      items.flatMap((/** @type {any} */ item) => toCompletionItem(item, context) ?? []),
      result.isIncomplete
    );
  }

  /** @param {vscode.TextDocument} document @param {vscode.Position} position */
  async provideSignatureHelp(document, position) {
    const context = this.context(document, position);
    const result = context && await this.request('textDocument/signatureHelp', context);
    if (!result?.signatures.length) return undefined;
    const help = new vscode.SignatureHelp();
    help.activeSignature = result.activeSignature ?? 0;
    help.activeParameter = result.activeParameter ?? result.signatures[help.activeSignature]?.activeParameter ?? 0;
    help.signatures = result.signatures.map((/** @type {any} */ s) => {
      const signature = new vscode.SignatureInformation(s.label, toDocumentation(s.documentation));
      signature.parameters = (s.parameters ?? []).map((/** @type {any} */ p) =>
        new vscode.ParameterInformation(p.label, toDocumentation(p.documentation)));
      return signature;
    });
    return help;
  }

  /**
   * Documentation of the name at a position.
   * @param {Context} context
   */
  async hover(context) {
    const contents = (await this.request('textDocument/hover', context))?.contents;
    if (!contents) return [];
    return [contents].flat().map((c) => {
      const value = c.language ? `\`\`\`${c.language}\n${c.value}\n\`\`\`` : c.value ?? c;
      const markdown = new vscode.MarkdownString(value);
      markdown.supportHtml = true;
      return markdown;
    });
  }

  /**
   * Opens suggestions while typing in a fence. By default VS Code does not do
   * so in comments and strings, and registering trigger characters would
   * affect code outside fences.
   * @param {vscode.TextDocumentChangeEvent} event
   */
  async onType({ document, contentChanges, reason }) {
    const editor = vscode.window.activeTextEditor;
    if (reason !== undefined || contentChanges.length !== 1 || editor?.document !== document) return;
    const [{ text, range }] = contentChanges;
    // A pair is a bracket or quote closed automatically.
    if (!range.isEmpty || !(text.length === 1 || text === '()' || text === '""')) return;
    const position = range.start.translate(0, 1);
    const before = document.lineAt(position.line).text.slice(0, position.character);
    if (!TRIGGER.test(text[0]) && !/(?:^|[^\p{L}\p{N}_#-])\p{L}{2}$/u.test(before)) return;

    const context = this.context(document, position);
    if (!context) return;
    if (!this.available) return this.suggestInstalling();
    const result = await this.request('textDocument/completion', context, { context: { triggerKind: 1 } });
    if (!(result?.items ?? result)?.length) return;

    // The user may have typed on, but only within the same word.
    const cursor = editor.selection.active;
    if (vscode.window.activeTextEditor !== editor || cursor.line !== position.line || cursor.isBefore(position)) return;
    if (!/^[\p{L}\p{N}_-]*$/u.test(document.getText(new vscode.Range(position, cursor)))) return;
    await vscode.commands.executeCommand('editor.action.triggerSuggest', { auto: true });
  }

  async suggestInstalling() {
    if (this.state.get(HINT_SHOWN)) return;
    await this.state.update(HINT_SHOWN, true);
    const install = 'Install Tinymist';
    const choice = await vscode.window.showInformationMessage(
      'Suggestions in Typst doc comments need the Tinymist extension.', install
    );
    if (choice === install) await vscode.commands.executeCommand('workbench.extensions.installExtension', TINYMIST);
  }
}

/** @param {any} documentation */
function toDocumentation(documentation) {
  if (!documentation || typeof documentation === 'string') return documentation || undefined;
  return documentation.kind === 'markdown' ? new vscode.MarkdownString(documentation.value) : documentation.value;
}

/**
 * Converts an LSP completion item. Items that edit text outside the fence, such
 * as the preamble, are dropped.
 * @param {any} item
 * @param {Context} context
 */
function toCompletionItem(item, { body, lineOffset }) {
  const lastLine = body.line + body.code.split('\n').length - 1;
  /** @param {any} range */
  const toRange = ({ start, end }) => {
    const [from, to] = [start, end].map((p) => ({ line: p.line - lineOffset + body.line, character: p.character + body.prefix.length }));
    return from.line < body.line || to.line > lastLine
      ? undefined
      : new vscode.Range(from.line, from.character, to.line, to.character);
  };
  // VS Code repeats the line's indentation, but not its comment marker.
  /** @param {string} text */
  const withPrefix = (text) => text.replace(/\r?\n/g, `\n${body.prefix.trimStart()}`);

  const result = new vscode.CompletionItem(
    item.labelDetails ? { label: item.label, ...item.labelDetails } : item.label,
    item.kind === undefined ? undefined : item.kind - 1
  );
  const text = withPrefix(item.textEdit?.newText ?? item.insertText ?? item.label);
  result.insertText = item.insertTextFormat === 2 ? new vscode.SnippetString(text) : text;
  if (item.textEdit) {
    result.range = toRange(item.textEdit.range ?? item.textEdit.replace);
    if (!result.range) return undefined;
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

module.exports = { Intellisense };
