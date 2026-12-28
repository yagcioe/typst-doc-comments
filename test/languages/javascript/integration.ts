// Tests in VS Code with fixture/sample.js, which the TypeScript server reads.
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { log, open, hover, ours, until, shownImages, type Tests } from '../../integration/helpers';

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
    assert.match(result[0] ?? '', /^\s*Matrix, see !\[Typst\]\(data:[^)]*\)\. Plain text costs \$5\.\s+!\[Typst\]\(file:[^)]*\)\s+Text after/);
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
