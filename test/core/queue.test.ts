import test from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled, JobQueue, type CancellationToken } from '../../src/core/queue';

/** A cancellation token that the test cancels. */
function token(): CancellationToken & { cancel(): void } {
  const listeners = new Set<() => void>();
  return {
    isCancellationRequested: false,
    onCancellationRequested(listener) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    cancel() {
      (this as { isCancellationRequested: boolean }).isCancellationRequested = true;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** A job that finishes when the test says so, and records when it starts. */
function controlled(log: string[], name: string) {
  let finish = () => {};
  const done = new Promise<void>((resolve) => { finish = resolve; });
  return {
    task: async () => { log.push(name); await done; return name; },
    finish: () => finish(),
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('at most `limit` jobs run at once, in the order they were added', async () => {
  const queue = new JobQueue(2);
  const started: string[] = [];
  let most = 0;
  const jobs = 'abcdefgh'.split('').map((name) => controlled(started, name));
  const results = jobs.map((job, i) => {
    const promise = queue.add(String(i), job.task);
    queue.hold(String(i));
    return promise;
  });
  for (const job of jobs) {
    await tick();
    most = Math.max(most, queue.running);
    job.finish();
  }
  assert.deepEqual(await Promise.all(results), 'abcdefgh'.split(''));
  assert.deepEqual(started, 'abcdefgh'.split(''));
  assert.equal(most, 2);
  assert.equal(queue.running, 0);
});

test('a waiting job is dropped when everyone waiting for it cancels', async () => {
  const queue = new JobQueue(1);
  const started: string[] = [];
  const first = controlled(started, 'first');
  const second = controlled(started, 'second');
  const third = controlled(started, 'third');
  const a = token();
  const b = token();
  void queue.add('1', first.task);
  queue.hold('1', a);
  const dropped = queue.add('2', second.task);
  queue.hold('2', a);
  const shared = queue.add('3', third.task);
  queue.hold('3', a);
  queue.hold('3', b);

  a.cancel();
  await assert.rejects(dropped, Cancelled);
  // The running job goes on, and the third is still wanted by b.
  first.finish();
  await tick();
  third.finish();
  assert.equal(await shared, 'third');
  assert.deepEqual(started, ['first', 'third']);
});

test('a job held without a token is never dropped', async () => {
  const queue = new JobQueue(1);
  const started: string[] = [];
  const first = controlled(started, 'first');
  const second = controlled(started, 'second');
  const t = token();
  void queue.add('1', first.task);
  const kept = queue.add('2', second.task);
  queue.hold('2', t);
  queue.hold('2');
  t.cancel();
  first.finish();
  await tick();
  second.finish();
  assert.equal(await kept, 'second');
});

test('holding a job that already finished does nothing', async () => {
  const queue = new JobQueue(1);
  assert.equal(await queue.add('1', async () => 1), 1);
  const t = token();
  queue.hold('1', t);
  t.cancel();
  assert.equal(queue.running, 0);
});

test('a task that throws at once frees its slot', async () => {
  const queue = new JobQueue(1);
  await assert.rejects(queue.add('1', () => { throw new Error('no'); }), /no/);
  assert.equal(await queue.add('2', async () => 2), 2);
});
