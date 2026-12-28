// Tests in VS Code with fixture/sample.js, which the TypeScript server reads.
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { IMAGE, log, open, hover, ours, until, shownImages, type Tests } from '../../integration/helpers';

export const tests: Tests = {
  async 'snippet hover: inline math, large file image, error line'() {
    const { uri, find } = await open('javascript/sample.js');
    assert.match(ours(await hover(uri, find('$ a_(i j)')))[0], /data:image\/svg\+xml;base64,/);
    assert.match(ours(await hover(uri, find('#let n')))[0], /\(file:.*\.svg\)/);
    assert.match(ours(await hover(uri, find('undefinedName')))[0], /line 2: unknown variable: undefinedName/);
  },
  async 'no hover on plain text and template strings'() {
    const { uri, find } = await open('javascript/sample.js');
    assert.deepEqual(ours(await hover(uri, find('costs $5'))), []);
    assert.deepEqual(ours(await hover(uri, find('`$ ${price}'))), []);
  },
  async 'TypeScript server: symbol hover renders snippets in place'() {
    const { uri, find } = await open('javascript/sample.js');
    const result = await until(async () => {
      const r = ours(await hover(uri, find('matrix(broken')));
      return r.length && r;
    });
    assert.ok(result);
    assert.equal(result.length, 1);
    assert.match(result[0] ?? '', new RegExp(String.raw`^\s*Matrix, see ${IMAGE}data:[^)]*\)\. Plain text costs \$5\.\s+${IMAGE}file:[^)]*\)\s+Text after`));
    // The alt text shows the source where the image cannot be loaded.
    assert.match(result[0] ?? '', /!\[Typst: \$ a_\(i j\) \$\]/);
  },
  async 'invalid workspace settings fall back instead of breaking hovers'() {
    const { uri, find } = await open('javascript/sample.js');
    const config = vscode.workspace.getConfiguration('typstDocComments', uri);
    const target = vscode.ConfigurationTarget.Workspace;
    try {
      await config.update('preamble', ['#let a = 1', '#let b = 2'], target);
      await config.update('excludeLanguages', 'javascriptreact', target);
      const inline = ours(await hover(uri, find('$ a_(i j)')));
      assert.equal(inline.length, 1);
      assert.match(inline[0] ?? '', new RegExp(`${IMAGE}data:image/svg\\+xml`));
      const symbol = await until(async () => {
        const r = ours(await hover(uri, find('matrix(broken')));
        return r.length && r;
      });
      assert.ok(symbol, 'no hover over the call');
      assert.doesNotMatch(symbol.join(), /is not a function/);
    } finally {
      await config.update('preamble', undefined, target);
      await config.update('excludeLanguages', undefined, target);
    }
  },
  async 'images load in light and dark theme'() {
    const { editor, find } = await open('javascript/sample.js');
    const theme = vscode.workspace.getConfiguration('workbench');
    const themes: [string, vscode.ColorThemeKind][] = [
      ['Default Light Modern', vscode.ColorThemeKind.Light], ['Default Dark Modern', vscode.ColorThemeKind.Dark],
    ];
    for (const [name, kind] of themes) {
      await theme.update('colorTheme', name, vscode.ConfigurationTarget.Global);
      await until(() => vscode.window.activeColorTheme.kind === kind, 10_000);
      assert.equal(vscode.window.activeColorTheme.kind, kind);
      const images = await shownImages(editor, find('matrix(broken'), 2, `js-${kind}`);
      log(`  ${JSON.stringify(images)}`);
      assert.equal(images.length, 2);
      assert.ok(images.every((i) => i.width > 0));
    }
  },
};
