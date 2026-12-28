import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import * as path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import type { CompletionItem, CompletionList, Hover, Position, SignatureHelp } from 'vscode-languageserver-types';

const REQUEST_TIMEOUT_MS = 10_000;

/** How completion was triggered: invoked, by a trigger character, or to complete an incomplete list. */
export type CompletionTriggerKind = 1 | 2 | 3;

export interface CompletionContext {
  triggerKind: CompletionTriggerKind;
  triggerCharacter?: string;
}

/** Requests about a position in the document, with their extra parameters and results. */
export interface PositionRequests {
  'textDocument/completion': {
    params: { context?: CompletionContext };
    result: CompletionList | CompletionItem[] | null;
  };
  'textDocument/hover': { params: Record<string, never>; result: Hover | null };
  'textDocument/signatureHelp': { params: Record<string, never>; result: SignatureHelp | null };
}

export type PositionMethod = keyof PositionRequests;
export type ResultOf<M extends PositionMethod> = PositionRequests[M]['result'];

type Id = number | string;

interface ResponseError {
  code: number;
  message: string;
}

/** Any JSON-RPC message, as received. */
interface Message {
  id?: Id | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: ResponseError;
}

type OutgoingMessage =
  | { id: Id; method: string; params: unknown }
  | { method: string; params: unknown }
  | { id: Id; result: unknown };

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * A minimal client for `tinymist lsp`. It keeps a single document, which exists
 * only in memory and is replaced before each request.
 *
 * Tinymist 0.15 uses the network during its first seconds, and some requests
 * made in that time block it for long or for good. So the client waits before
 * the first request, and sends requests one at a time.
 */
export class TinymistClient {
  readonly uri: string;
  nextId = 1;
  timeout = REQUEST_TIMEOUT_MS;
  waiting = new Map<Id, Waiting>();
  buffer: Buffer = Buffer.alloc(0);
  text: string | undefined = undefined;
  version = 0;
  failure: Error | undefined = undefined;
  readonly process: ChildProcessByStdio<Writable, Readable, null>;
  /** Resolves with the server's capabilities once requests can be sent. */
  readonly ready: Promise<unknown>;
  /** Settles with the latest request. */
  last: Promise<unknown>;

  /**
   * @param root an otherwise empty folder, so that snippets cannot reach
   *   project files
   * @param settleMs how long to wait before the first request
   */
  constructor(serverPath: string, root: string, settleMs: number) {
    mkdirSync(root, { recursive: true });
    const file = path.join(root, 'snippet.typ');
    // The text is never saved, but while the file is missing, Tinymist compiles
    // over and over and sometimes hangs.
    appendFileSync(file, '');
    this.uri = pathToFileURL(file).href;

    this.process = spawn(serverPath, ['lsp'], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.process.on('error', (error) => this.fail(error));
    this.process.on('exit', (code) => this.fail(new Error(`Tinymist exited with code ${code}.`)));
    this.process.stdin.on('error', () => {});
    this.process.stdout.on('data', (chunk: Buffer) => this.receive(chunk));
    this.ready = this.initialize(root, settleMs);
    this.last = this.ready.catch(() => {});
  }

  /**
   * Performs the handshake. If the server rejects it, the client is unusable:
   * it stops the server, and queued and later requests fail with the server's
   * error, so that the caller starts another client after its restart delay.
   */
  async initialize(root: string, settleMs: number): Promise<unknown> {
    let capabilities: unknown;
    try {
      ({ capabilities } = await this.handshake(root));
    } catch (error) {
      this.dispose(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
    this.notify('initialized', {});
    // Only a warm-up: an error here does not make the client unusable.
    await this.query('textDocument/completion', '#', { line: 0, character: 1 }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    return capabilities;
  }

  private handshake(root: string): Promise<{ capabilities: unknown }> {
    const rootUri = pathToFileURL(root).href;
    return this.send<{ capabilities: unknown }>('initialize', {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: 'snippets' }],
      initializationOptions: { triggerSuggest: true, triggerParameterHints: true, triggerSuggestAndParameterHints: true },
      capabilities: {
        general: { positionEncodings: ['utf-16'] },
        textDocument: {
          completion: {
            contextSupport: true,
            completionItem: { snippetSupport: true, labelDetailsSupport: true, documentationFormat: ['markdown', 'plaintext'] },
          },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          signatureHelp: {
            signatureInformation: {
              documentationFormat: ['markdown', 'plaintext'],
              parameterInformation: { labelOffsetSupport: true },
              activeParameterSupport: true,
            },
          },
        },
      },
    });
  }

  /** Sends a request about a position in `text`, after the previous one. */
  request<M extends PositionMethod>(
    method: M, text: string, position: Position, params?: PositionRequests[M]['params']
  ): Promise<ResultOf<M>> {
    const result = this.last.then(() => this.query(method, text, position, params));
    this.last = result.catch(() => {});
    return result;
  }

  query<M extends PositionMethod>(
    method: M, text: string, position: Position, params?: PositionRequests[M]['params']
  ): Promise<ResultOf<M>> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.text === undefined) {
      this.notify('textDocument/didOpen', {
        textDocument: { uri: this.uri, languageId: 'typst', version: ++this.version, text },
      });
    } else if (this.text !== text) {
      this.notify('textDocument/didChange', {
        textDocument: { uri: this.uri, version: ++this.version },
        contentChanges: [{ text }],
      });
    }
    this.text = text;
    return this.send<ResultOf<M>>(method, { textDocument: { uri: this.uri }, position, ...params });
  }

  /**
   * Sends a request. The type of the result is not checked: it is what the
   * protocol promises for the method.
   */
  send<T>(method: string, params: object): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        // It will not recover, so the caller has to start another one.
        this.dispose(new Error(`Tinymist did not answer ${method}.`));
      }, this.timeout);
      this.waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value as T); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: object): void {
    this.write({ method, params });
  }

  write(message: OutgoingMessage): void {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    this.process.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.process.stdin.write(body);
  }

  receive(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const length = Number(/Content-Length: *(\d+)/i.exec(this.buffer.toString('latin1', 0, headerEnd))?.[1]);
      if (Number.isNaN(length)) {
        this.fail(new Error('Tinymist sent an invalid message.'));
        this.dispose();
        return;
      }
      const end = headerEnd + 4 + length;
      if (this.buffer.length < end) return;
      const message: unknown = JSON.parse(this.buffer.toString('utf8', headerEnd + 4, end));
      this.buffer = this.buffer.subarray(end);
      if (isMessage(message)) this.handle(message);
    }
  }

  handle(message: Message): void {
    if (message.method) {
      // Requests from the server need an answer; notifications do not.
      if (message.id === undefined || message.id === null) return;
      const result = message.method === 'workspace/configuration' ? configurationItems(message.params).map(() => null) : null;
      this.write({ id: message.id, result });
      return;
    }
    if (message.id === undefined || message.id === null) return;
    const waiting = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    if (message.error) waiting?.reject(new Error(message.error.message));
    else waiting?.resolve(message.result);
  }

  fail(error: Error): void {
    this.failure ??= error;
    for (const { reject } of this.waiting.values()) reject(this.failure);
    this.waiting.clear();
  }

  dispose(reason: Error = new Error('Tinymist was stopped.')): void {
    this.fail(reason);
    this.process.kill();
  }
}

function isMessage(value: unknown): value is Message {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The items of a `workspace/configuration` request. */
function configurationItems(params: unknown): unknown[] {
  if (typeof params !== 'object' || params === null || !('items' in params)) return [];
  return Array.isArray(params.items) ? params.items : [];
}
