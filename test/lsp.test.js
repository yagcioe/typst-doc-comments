'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TinymistClient } = require('../src/core/lsp');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-lsp-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

test('a missing server rejects requests', async () => {
  const client = new TinymistClient('no-such-tinymist', root, 0);
  await assert.rejects(client.request('textDocument/completion', '#', { line: 0, character: 1 }), /ENOENT/);
  assert.ok(client.failure);
});

test('an unanswered request stops the server and fails the following ones', async () => {
  const client = Object.create(TinymistClient.prototype);
  let killed = false;
  Object.assign(client, { nextId: 1, waiting: new Map(), version: 0, last: Promise.resolve(), process: { kill: () => { killed = true; } }, write() {}, timeout: 20 });
  const position = { line: 0, character: 0 };
  const results = await Promise.allSettled([client.request('a', '', position), client.request('b', '', position)]);
  assert.deepEqual(results.map((r) => r.reason?.message), Array(2).fill('Tinymist did not answer a.'));
  assert.ok(killed);
});

test('split and joined messages are decoded', () => {
  const client = Object.create(TinymistClient.prototype);
  const received = [];
  Object.assign(client, { buffer: Buffer.alloc(0), handle: (m) => received.push(m) });
  const encode = (m) => { const b = Buffer.from(JSON.stringify(m)); return Buffer.concat([Buffer.from(`Content-Length: ${b.length}\r\n\r\n`), b]); };
  const bytes = Buffer.concat([encode({ id: 1, result: 'α' }), encode({ id: 2, result: 'β' })]);
  for (const byte of bytes) client.receive(Buffer.from([byte]));
  client.receive(bytes);
  assert.deepEqual(received.map((m) => m.result), ['α', 'β', 'α', 'β']);
});

const server = process.env.TINYMIST_PATH;
test('Tinymist completes the latest text of overlapping requests', { skip: server ? false : 'TINYMIST_PATH not set' }, async () => {
  const client = new TinymistClient(server, root, 5000);
  try {
    const complete = async (text, line, character) =>
      (await client.request('textDocument/completion', text, { line, character })).items.map((i) => i.label);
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
