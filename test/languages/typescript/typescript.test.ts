import test from 'node:test';
import assert from 'node:assert/strict';
import { block, docs, testSamples } from '../helpers';

testSamples('TypeScript', {
  '/** of an export': block('/**', ' * ', ' */', 'export function area(r: number): number {'),
  '/** with decorator': block('/**', ' * ', ' */', ["@Component({ selector: 'app-circle' })", 'export class Circle {']),
});

test('TypeScript: decorators over several lines are skipped', () => {
  assert.deepEqual(docs('/**\n * `$x$`\n */\n@Component({\n  a: [1],\n})\nclass A {}', 6), ['$x$']);
});
