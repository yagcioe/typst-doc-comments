// Tests in VS Code with rust-analyzer, on the crate in fixture/.
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { evaluate, requires, log, sleep, open, hover, ours, until, screenshot, shownImages, type Tests } from '../../integration/helpers';

export const tests: Tests = {
  async 'rust-analyzer: its own hover contains the images'() {
    requires('rust-lang.rust-analyzer');
    const { uri, editor, find } = await open('rust/src/lib.rs');
    const position = find('square(square');
    // The first hovers may come before the integration, with a separate section.
    const all = await until(async () => {
      const r = await hover(uri, position);
      return r.some((v) => v.includes('pub fn square') && v.includes('![Typst](')) && ours(r).length === 1 && r;
    });
    assert.ok(all, 'not integrated');
    assert.equal((ours(all)[0] ?? '').split('![Typst](').length - 1, 3);
    assert.ok(!all.join().includes('```typst_render'));
    assert.equal((await shownImages(editor, position, 3, 'rust')).length, 3);
    // Symbols without snippets are untouched.
    assert.ok((await hover(uri, find('fourth('))).some((v) => v.includes('pub fn fourth')));
  },
  async 'rust-analyzer: its semantic tokens keep our highlighting'() {
    requires('rust-lang.rust-analyzer', 'myriad-dreamin.tinymist');
    const { uri, editor } = await open('rust/src/lib.rs');
    editor.revealRange(new vscode.Range(0, 0, 0, 0), vscode.TextEditorRevealType.AtTop);
    const tokens = () => vscode.commands.executeCommand<vscode.SemanticTokens | undefined>('vscode.provideDocumentSemanticTokens', uri);
    assert.ok(await until(async () => (await tokens())?.data.length));
    await sleep(3000); // for the editor to apply them
    const expression = `JSON.stringify([...document.querySelectorAll('.editor-instance .view-line')]
      .filter((l) => /integral_0|Squares a|= Heading/.test(l.textContent.replace(/\\u00a0/g, ' ')))
      .map((l) => new Set([...l.querySelectorAll('span[class*=mtk]')].map((s) => getComputedStyle(s).color)).size))`;
    const colors = await evaluate<number[]>(expression);
    log(`  ${JSON.stringify(colors)}`);
    await screenshot('semantic-rust');
    assert.equal(colors.length, 3);
    assert.ok(colors.every((n) => n > 1));
  },
};
