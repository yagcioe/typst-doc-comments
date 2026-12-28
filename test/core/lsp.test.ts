import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TinymistClient } from '../../src/core/lsp';

/** A client without a server process, for testing parts of it. */
function bareClient(fields: object): TinymistClient {
  return Object.assign(Object.create(TinymistClient.prototype) as TinymistClient, fields);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-lsp-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

test('a missing server rejects requests', async () => {
  const client = new TinymistClient('no-such-tinymist', root, 0);
  await assert.rejects(client.request('textDocument/completion', '#', { line: 0, character: 1 }), /ENOENT/);
  assert.ok(client.failure);
});

test('an unanswered request stops the server and fails the following ones', async () => {
  let killed = false;
  const client = bareClient({ nextId: 1, waiting: new Map(), version: 0, last: Promise.resolve(), process: { kill: () => { killed = true; } }, write() {}, timeout: 20 });
  const position = { line: 0, character: 0 };
  const results = await Promise.allSettled([
    client.request('textDocument/hover', '', position), client.request('textDocument/signatureHelp', '', position),
  ]);
  assert.deepEqual(
    results.map((r) => (r.status === 'rejected' && r.reason instanceof Error ? r.reason.message : undefined)),
    Array(2).fill('Tinymist did not answer textDocument/hover.')
  );
  assert.ok(killed);
});

/**
 * A client whose server answers `initialize` with `reply` and every other
 * request as an uninitialized server would. Records the methods sent.
 */
function fakeServer(reply: { result: unknown } | { error: { code: number; message: string } }) {
  const sent: string[] = [];
  let killed = false;
  const client = bareClient({
    nextId: 1, waiting: new Map(), version: 0, timeout: 1000, uri: 'file:///snippet.typ',
    process: { kill: () => { killed = true; } },
  });
  client.write = (message) => {
    if (!('method' in message)) return;
    sent.push(message.method);
    if (!('id' in message)) return;
    const answer = message.method === 'initialize' ? reply : { error: { code: -32002, message: 'Server not initialized' } };
    setImmediate(() => client.handle({ id: message.id, ...answer }));
  };
  Object.assign(client, { ready: client.initialize('', 0) });
  client.last = client.ready.catch(() => {});
  return { client, sent, killed: () => killed };
}

test('a rejected handshake stops the client and fails queued requests with its error', async () => {
  const { client, sent, killed } = fakeServer({ error: { code: -32603, message: 'Initialization failed' } });
  const queued = client.request('textDocument/completion', '#a', { line: 0, character: 2 });
  await assert.rejects(client.ready, { message: 'Initialization failed' });
  await assert.rejects(queued, { message: 'Initialization failed' });
  assert.equal(client.failure?.message, 'Initialization failed');
  assert.ok(killed());
  assert.deepEqual(sent, ['initialize']);
});

test('a failed request after the handshake leaves the client usable', async () => {
  const { client, sent } = fakeServer({ result: { capabilities: {} } });
  await client.ready;
  await assert.rejects(client.request('textDocument/hover', 'x', { line: 0, character: 0 }), /Server not initialized/);
  assert.equal(client.failure, undefined);
  assert.deepEqual(sent, ['initialize', 'initialized', 'textDocument/didOpen', 'textDocument/completion', 'textDocument/didChange', 'textDocument/hover']);
});

test('split and joined messages are decoded', () => {
  const received: unknown[] = [];
  const client = bareClient({ buffer: Buffer.alloc(0), handle: (m: unknown) => received.push(m) });
  const encode = (m: object) => { const b = Buffer.from(JSON.stringify(m)); return Buffer.concat([Buffer.from(`Content-Length: ${b.length}\r\n\r\n`), b]); };
  const bytes = Buffer.concat([encode({ id: 1, result: 'α' }), encode({ id: 2, result: 'β' })]);
  for (const byte of bytes) client.receive(Buffer.from([byte]));
  client.receive(bytes);
  assert.deepEqual(received, [1, 2, 1, 2].map((id) => ({ id, result: id === 1 ? 'α' : 'β' })));
});

const server = process.env.TINYMIST_PATH;
test('Tinymist completes the latest text of overlapping requests', { skip: server ? false : 'TINYMIST_PATH not set' }, async () => {
  const client = new TinymistClient(server ?? '', root, 5000);
  try {
    const complete = async (text: string, line: number, character: number) => {
      const result = await client.request('textDocument/completion', text, { line, character });
      return (Array.isArray(result) ? result : result?.items ?? []).map((i) => i.label);
    };
    const [a, b, prose] = await Promise.all([
      complete('#let first = 1\n#fi', 1, 3), complete('$\nal\n$', 1, 2), complete('some prose', 0, 10),
    ]);
    assert.ok(a.includes('first'));
    assert.ok(b.includes('alpha'));
    assert.deepEqual(prose, []);
    // Without changes, the server must not keep compiling.
    await new Promise((resolve) => setTimeout(resolve, 500));
    let messages = 0;
    client.handle = () => { messages++; };
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.ok(messages <= 1, `${messages} messages while idle`);
  } finally {
    const exited = new Promise((resolve) => client.process.once('exit', resolve));
    client.dispose();
    await exited;
  }
});
