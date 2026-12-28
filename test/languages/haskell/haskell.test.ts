import test from 'node:test';
import assert from 'node:assert/strict';
import { block, docs, lines, testSamples } from '../helpers';

testSamples('Haskell', {
  '-- |': lines('-- ', 'area :: Double -> Double', '-- | '),
  '{- |': block('{- |', '  ', '-}', 'area :: Double -> Double'),
});

test('Haskell: math on the line that opens the comment', () => {
  assert.deepEqual(docs('{- | `$x$`\n-}\nf = 1', 2), ['$x$']);
});
