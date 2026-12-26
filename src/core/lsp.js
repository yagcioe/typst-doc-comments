'use strict';

const { spawn } = require('node:child_process');
const { appendFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REQUEST_TIMEOUT_MS = 10_000;

/**
 * A minimal client for `tinymist lsp`. It keeps a single document, which exists
 * only in memory and is replaced before each request.
 *
 * Tinymist 0.15 uses the network during its first seconds, and some requests
 * made in that time block it for long or for good. So the client waits before
 * the first request, and sends requests one at a time.
 */
class TinymistClient {
  /**
   * @param {string} serverPath
   * @param {string} root an otherwise empty folder, so that snippets cannot
   *   reach project files
   * @param {number} settleMs how long to wait before the first request
   */
  constructor(serverPath, root, settleMs) {
    mkdirSync(root, { recursive: true });
    const file = path.join(root, 'snippet.typ');
    // The text is never saved, but while the file is missing, Tinymist compiles
    // over and over and sometimes hangs.
    appendFileSync(file, '');
    this.uri = pathToFileURL(file).href;
    this.nextId = 1;
    this.timeout = REQUEST_TIMEOUT_MS;
    /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void }>} */
    this.waiting = new Map();
    this.buffer = Buffer.alloc(0);
    /** @type {string | undefined} */
    this.text = undefined;
    this.version = 0;
    /** @type {Error | undefined} */
    this.failure = undefined;

    this.process = spawn(serverPath, ['lsp'], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.process.on('error', (error) => this.fail(error));
    this.process.on('exit', (code) => this.fail(new Error(`Tinymist exited with code ${code}.`)));
    this.process.stdin.on('error', () => {});
    this.process.stdout.on('data', (chunk) => this.receive(chunk));
    this.ready = this.initialize(root, settleMs);
    /** Settles with the latest request. @type {Promise<unknown>} */
    this.last = this.ready.catch(() => {});
  }

  /** @param {string} root @param {number} settleMs */
  async initialize(root, settleMs) {
    const rootUri = pathToFileURL(root).href;
    const { capabilities } = await this.send('initialize', {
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
    this.notify('initialized', {});
    await this.query('textDocument/completion', '#', { line: 0, character: 1 });
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    return capabilities;
  }

  /**
   * Sends a request about a position in `text`.
   * @param {string} method
   * @param {string} text
   * @param {{ line: number, character: number }} position
   * @param {object} [params]
   */
  request(method, text, position, params) {
    const result = this.last.then(() => this.query(method, text, position, params));
    this.last = result.catch(() => {});
    return result;
  }

  /**
   * @param {string} method
   * @param {string} text
   * @param {{ line: number, character: number }} position
   * @param {object} [params]
   */
  query(method, text, position, params) {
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
    return this.send(method, { textDocument: { uri: this.uri }, position, ...params });
  }

  /** @param {string} method @param {object} params @returns {Promise<any>} */
  send(method, params) {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // It will not recover, so the caller has to start another one.
        this.dispose(new Error(`Tinymist did not answer ${method}.`));
      }, this.timeout);
      this.waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.write({ id, method, params });
    });
  }

  /** @param {string} method @param {object} params */
  notify(method, params) {
    this.write({ method, params });
  }

  /** @param {object} message */
  write(message) {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    this.process.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.process.stdin.write(body);
  }

  /** @param {Buffer} chunk */
  receive(chunk) {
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
      const message = JSON.parse(this.buffer.toString('utf8', headerEnd + 4, end));
      this.buffer = this.buffer.subarray(end);
      this.handle(message);
    }
  }

  /** @param {any} message */
  handle(message) {
    if (message.method) {
      // Requests from the server need an answer; notifications do not.
      if (message.id === undefined) return;
      const result = message.method === 'workspace/configuration' ? message.params.items.map(() => null) : null;
      this.write({ id: message.id, result });
      return;
    }
    const waiting = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    if (message.error) waiting?.reject(new Error(message.error.message));
    else waiting?.resolve(message.result);
  }

  /** @param {Error} error */
  fail(error) {
    this.failure ??= error;
    for (const { reject } of this.waiting.values()) reject(this.failure);
    this.waiting.clear();
  }

  dispose(reason = new Error('Tinymist was stopped.')) {
    this.fail(reason);
    this.process.kill();
  }
}

module.exports = { TinymistClient };
