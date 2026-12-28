import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { block, docs, lines, testSamples } from '../helpers';

testSamples('Rust', {
  '///': lines('/// ', 'pub fn area(r: f64) -> f64 {'),
  '//! of a module': lines('//! ', 'pub mod geometry {'),
  '/// in an impl': lines('    /// ', '    pub fn area(&self) -> f64 {'),
  '/** with attribute': block('/**', ' * ', ' */', ['#[inline]', 'pub fn area(r: f64) -> f64 {']),
});

test('Rust: attributes between the comment and the definition are skipped', () => {
  assert.deepEqual(docs('/// `$x$`\n#[inline]\nfn f() {}', 2), ['$x$']);
  assert.deepEqual(docs('/// `$x$`\n#[cfg(any(\n    test,\n    feature = "a)"\n))]\n#[inline]\nfn f() {}', 6), ['$x$']);
});

test('Rust: the comment must be directly above its definition', () => {
  assert.deepEqual(docs('/// `$x$`\n\nfn f() {}', 2), []);
  assert.deepEqual(docs('/// `$x$`\nfn e() {}\nfn f() {}', 2), []);
  assert.deepEqual(docs('fn f() {}', 0), []);
});

// Compiled to out/test/languages/rust.
const fixture = path.resolve(__dirname, '../../../../test/languages/rust/fixture');
const cargo = spawnSync('cargo', ['--version']).status === 0;
test('Rust: cargo test --doc ignores Typst fences', { skip: cargo ? false : 'cargo not found' }, (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'typst-cargo-'));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  const result = spawnSync('cargo', ['test', '--doc', '--offline'], {
    cwd: fixture,
    env: { ...process.env, CARGO_TARGET_DIR: target },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /running 0 tests/);
});
