import test from 'node:test';
import assert from 'node:assert/strict';
import { docs, lines, testSamples } from '../helpers';

testSamples('C++', {
  '/// with attribute': lines('/// ', ['[[nodiscard]]', 'double area(double r);']),
  '//!': lines('//! ', 'double area(double r);'),
  '///< (Doxygen)': lines('///< ', 'double area(double r);'),
});

test('C++: a one-line comment above an attribute', () => {
  assert.deepEqual(docs('/** `$x$` */\n[[nodiscard]]\nint f();', 2), ['$x$']);
});
