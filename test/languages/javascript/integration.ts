// Tests in VS Code with fixture/sample.js, which the TypeScript server reads.
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { IMAGE, IMAGE_END, evaluate, log, open, hover, ours, until, shownImages, type Tests } from '../../integration/helpers';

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
    // Within the line an HTML image, whose middle sits on the baseline. Text that looks like a tag stays text.
    assert.match(result[0] ?? '', new RegExp(String.raw`^\s*Matrix, see <img src="data:[^"]*" alt="Typst: \$ a_\(i j\) \$" align="middle">\. `
      + String.raw`Plain text costs \$5\. Keys are Map&lt;K, V>\.\s+!\[Typst: [^\]]*\]\(file:[^)]*\)\s+Text after`));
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
      // VS Code keeps the alignment of the image within the line, and text that looks like a tag.
      assert.equal(images[0]?.verticalAlign, '-webkit-baseline-middle');
      assert.match(images[0]?.text ?? '', /Keys are Map<K, V>\./);
    }
  },
  async 'an open hover closes when the theme changes, the next one has its colors'() {
    const { uri, editor, find } = await open('javascript/sample.js');
    const theme = vscode.workspace.getConfiguration('workbench');
    const setTheme = async (name: string, kind: vscode.ColorThemeKind) => {
      await theme.update('colorTheme', name, vscode.ConfigurationTarget.Global);
      await until(() => vscode.window.activeColorTheme.kind === kind, 10_000);
    };
    // The text color of the first image in the hover over a position.
    const color = async (position: vscode.Position) => {
      const data = new RegExp(`${IMAGE}data:image/svg\\+xml;base64,([^)"]*)${IMAGE_END}`).exec(ours(await hover(uri, position)).join())?.[1];
      return /fill="(#[0-9a-f]{6})"/.exec(Buffer.from(data ?? '', 'base64').toString())?.[1];
    };
    const visible = `JSON.stringify([...document.querySelectorAll('.monaco-hover img')]
      .filter((i) => i.getBoundingClientRect().width > 0).length)`;
    const position = find('$ a_(i j)');

    await setTheme('Default Dark Modern', vscode.ColorThemeKind.Dark);
    assert.ok((await shownImages(editor, position, 1, 'theme-before')).length > 0);
    await setTheme('Default Light Modern', vscode.ColorThemeKind.Light);
    assert.equal(await until(async () => (await evaluate<number>(visible)) === 0, 5000), true, 'the hover stayed open');
    assert.equal(await color(position), '#333333');
    await setTheme('Default Dark Modern', vscode.ColorThemeKind.Dark);
    assert.equal(await color(position), '#cccccc');
  },
};
