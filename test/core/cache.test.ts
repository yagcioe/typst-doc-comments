import test from 'node:test';
import assert from 'node:assert/strict';
import { PromiseCache } from '../../src/core/cache';

test('cache shares promises, evicts the oldest and drops failures', async () => {
  const cache = new PromiseCache<number>(2);
  let calls = 0;
  const make = async () => ++calls;
  assert.equal(cache.get('a', make), cache.get('a', make));
  cache.get('b', make);
  cache.get('a', make);
  cache.get('c', make);
  assert.deepEqual([...cache.entries.keys()], ['a', 'c']);
  await assert.rejects(cache.get('x', async () => { throw new Error('no'); }));
  assert.equal(cache.entries.has('x'), false);
});
