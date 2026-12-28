import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

// Compiled to out/test/integration.
const repo = path.resolve(__dirname, '../../..');
const { publisher, name } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { publisher: string; name: string };

/** Thrown by tests whose extensions are not installed. */
class Skipped extends Error {}

/** Skips the test unless all of the extensions are installed. */
function requires(...ids: string[]): void {
  const missing = ids.filter((id) => !vscode.extensions.getExtension(id));
  if (missing.length) throw new Skipped(missing.join(', '));
}

/** An image in the hover, as seen in the window. */
interface ShownImage {
  src: string;
  width: number;
}

const env = (key: string): string => {
  const value = process.env[key];
  assert.ok(value, `${key} is not set`);
  return value;
};
const log = (line: string) => fs.appendFileSync(env('TEST_LOG'), line + '\n');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function open(file: string) {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'no workspace folder');
  const uri = vscode.Uri.joinPath(folder.uri, file);
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document);
  /** Position of the nth occurrence of `text`. */
  const find = (text: string, nth = 0): vscode.Position => {
    let index = -1;
    for (let i = 0; i <= nth; i++) index = document.getText().indexOf(text, index + 1);
    assert.notEqual(index, -1, text);
    return document.positionAt(index + 1);
  };
  return { uri, editor, find };
}

const values = (hovers: vscode.Hover[]) =>
  hovers.flatMap((h) => h.contents).map((c) => (typeof c === 'string' ? c : c.value));
const hover = async (uri: vscode.Uri, position: vscode.Position) =>
  values(await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', uri, position));
const ours = (contents: string[]) => contents.filter((v) => v.includes('![Typst](') || v.includes('Typst: '));

/** Repeats `check` until it returns a truthy value or the time is up, and returns its last result. */
async function until<T>(check: () => T | Promise<T>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result || Date.now() > end) return result;
    await sleep(1000);
  }
}

interface CdpPage {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

/** Results of the Chrome DevTools Protocol methods used here. */
interface CdpResults {
  'Runtime.evaluate': { result: { value: string } };
  'Page.captureScreenshot': { data: string };
}

/** Sends a Chrome DevTools Protocol command to the VS Code window. */
async function cdp<M extends keyof CdpResults>(method: M, params: object): Promise<CdpResults[M]> {
  const pages = (await (await fetch(`http://127.0.0.1:${env('TEST_CDP_PORT')}/json`)).json()) as CdpPage[];
  const page = pages.find((p) => p.type === 'page' && p.url.includes('workbench'));
  assert.ok(page, 'no workbench page');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const reply = new Promise<{ result: CdpResults[M] }>((resolve) => {
    socket.onmessage = (m) => resolve(JSON.parse(String(m.data)));
  });
  socket.send(JSON.stringify({ id: 1, method, params }));
  const { result } = await reply;
  socket.close();
  return result;
}

/** Evaluates an expression that returns JSON in the VS Code window. */
async function evaluate<T>(expression: string): Promise<T> {
  return JSON.parse((await cdp('Runtime.evaluate', { expression })).result.value) as T;
}

/** Saves a screenshot of the window if TEST_SCREENSHOTS names a folder. */
async function screenshot(name: string): Promise<void> {
  const folder = process.env.TEST_SCREENSHOTS;
  if (!folder) return;
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, 'base64'));
}

/** Shows the hover in the editor and returns its images. */
async function shownImages(
  editor: vscode.TextEditor, position: vscode.Position, count: number, name: string
): Promise<ShownImage[]> {
  await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(editor.selection, vscode.TextEditorRevealType.InCenter);
  // Language servers may still be starting; an open hover does not refresh.
  await until(async () => ours(await hover(editor.document.uri, position)).join().split('![Typst](').length > count, 40_000);
  const expression = `JSON.stringify([...document.querySelectorAll('.monaco-hover img')]
    .map((i) => ({ src: i.src.slice(0, 30), width: i.naturalWidth })))`;
  let images: ShownImage[] = [];
  await until(async () => {
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(500);
    images = await evaluate<ShownImage[]>(expression);
    return images.filter((i) => i.width > 0).length >= count;
  }, 20_000);
  await screenshot(name);
  return images;
}

const tests: Record<string, () => Promise<void>> = {
  async 'snippet hover: inline math, large file image, error line'() {
    const { uri, find } = await open('js/sample.js');
    assert.match(ours(await hover(uri, find('$ a_(i j)')))[0], /data:image\/svg\+xml;base64,/);
    assert.match(ours(await hover(uri, find('#let n')))[0], /\(file:.*\.svg\)/);
    assert.match(ours(await hover(uri, find('undefinedName')))[0], /line 2: unknown variable: undefinedName/);
  },
  async 'no hover on plain text and template strings'() {
    const { uri, find } = await open('js/sample.js');
    assert.deepEqual(ours(await hover(uri, find('costs $5'))), []);
    assert.deepEqual(ours(await hover(uri, find('`$ ${price}'))), []);
  },
  async 'TypeScript server: symbol hover renders snippets in place'() {
    const { uri, find } = await open('js/sample.js');
    const result = await until(async () => {
      const r = ours(await hover(uri, find('matrix(broken')));
      return r.length && r;
    });
    assert.ok(result);
    assert.equal(result.length, 1);
    assert.match(result[0] ?? '', /^\s*Matrix, see !\[Typst\]\(data:[^)]*\)\. Plain text costs \$5\.\s+!\[Typst\]\(file:[^)]*\)\s+Text after/);
  },
  async 'untitled documents'() {
    const document = await vscode.workspace.openTextDocument({ language: 'lua', content: '-- `$x^2$`' });
    assert.equal(ours(await hover(document.uri, new vscode.Position(0, 6))).length, 1);
  },
  async 'excluded languages'() {
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: '# `$x^2$`' });
    assert.deepEqual(ours(await hover(document.uri, new vscode.Position(0, 5))), []);
  },
  async 'hover fallback without a definition, no recursion'() {
    const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: 'one' });
    let calls = 0;
    const registration = vscode.languages.registerHoverProvider({ language: 'plaintext' }, {
      provideHover(): vscode.Hover {
        calls++;
        return new vscode.Hover(['Doc `$x$`', { language: 'typst_render', value: '$y$' }]);
      },
    });
    try {
      assert.equal(ours(await hover(document.uri, new vscode.Position(0, 1))).length, 2);
      assert.equal(calls, 2); // this test's request and the extension's own
    } finally {
      registration.dispose();
    }
  },
  async 'definition, both result types'() {
    const { uri } = await open('js/sample.js');
    const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: 'one two' });
    const line = 11;
    const registration = vscode.languages.registerDefinitionProvider({ language: 'plaintext' }, {
      provideDefinition: (_, p): vscode.Definition | vscode.LocationLink[] => p.character < 3
        ? new vscode.Location(uri, new vscode.Position(line, 9))
        : [{ targetUri: uri, targetRange: new vscode.Range(0, 0, line, 20), targetSelectionRange: new vscode.Range(line, 9, line, 15) }],
    });
    try {
      assert.equal(ours(await hover(document.uri, new vscode.Position(0, 1))).length, 1);
      assert.equal(ours(await hover(document.uri, new vscode.Position(0, 5))).length, 1);
    } finally {
      registration.dispose();
    }
  },
  async 'images load in light and dark theme'() {
    const { editor, find } = await open('js/sample.js');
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
  async 'Tinymist: completion, signature and hover in fences'() {
    requires('myriad-dreamin.tinymist');
    const content = '/// ```typst_render\n/// #let foo = 1\n/// #tab\n/// #text(fill: red, )[a]\n/// ```\n/// ```typst_render\n/// $al$\n/// ```\n/// #tab\n';
    const document = await vscode.workspace.openTextDocument({ language: 'rust', content });
    const complete = async (line: number, character: number) =>
      (await vscode.commands.executeCommand<vscode.CompletionList>(
        'vscode.executeCompletionItemProvider', document.uri, new vscode.Position(line, character)
      )).items;
    const name = (item: vscode.CompletionItem) => (typeof item.label === 'string' ? item.label : item.label.label);
    const items = await until(async () => { const r = await complete(2, 8); return r.length && r; });
    assert.ok(items);
    const table = items.find((i) => name(i) === 'table');
    assert.deepEqual(JSON.parse(JSON.stringify(table?.range)), [{ line: 2, character: 5 }, { line: 2, character: 8 }]);
    const all = await complete(2, 5);
    assert.ok(all.some((i) => name(i) === 'foo'));
    const loop = all.find((i) => name(i) === 'for loop');
    assert.ok(loop?.insertText instanceof vscode.SnippetString);
    assert.match(loop.insertText.value, /\n\/\/\/ \t.*\n\/\/\/ \}/);
    assert.ok((await complete(6, 7)).some((i) => name(i) === 'alpha'));
    assert.ok(!(await complete(8, 8)).some((i) => name(i) === 'table'));
    const help = await vscode.commands.executeCommand<vscode.SignatureHelp>(
      'vscode.executeSignatureHelpProvider', document.uri, new vscode.Position(3, 21)
    );
    assert.match(help.signatures[0]?.label ?? '', /^text\(/);
    const shown = await hover(document.uri, new vscode.Position(3, 7));
    assert.ok(shown.some((v) => v.startsWith('![Typst]') || v.includes('Typst: ')));
    assert.ok(shown.some((v) => v.includes('let text(')));
  },
  async 'Tinymist: highlighting in fences and inline math only'() {
    requires('myriad-dreamin.tinymist');
    const block = (p: string) => ['```typst_render', '= Title', '', '#let f(x) = "a"', '- *b* $alpha + 1$', '```', 'plain #let', 'Inline `$integral_0^1 "txt" + #text(fill: red)[a]$` end', 'plain #let']
      .map((l) => (p + l).trimEnd()).join('\n');
    const cases: Record<string, string> = {
      rust: `${block('/// ')}\nfn a() { let x = 1; }`,
      javascript: `/**\n${block(' * ')}\n */\nlet a = 1;`,
      typescript: `/**\n${block(" * ")}\n */\nlet a = 1;`,
      python: `def f():\n    r"""\n${block('    ')}\n    """\n    return 1`,
      go: `${block('// ')}\nfunc a() {}`,
      lua: `${block('-- ')}\nlocal a = 1`,
      java: `${block('// ')}\nint a;\n/** \`$integral_0 "txt"$\` */\nint b;`,
      ruby: `${block('# ')}\na = 1`,
      c: `/*\n${block('')}\n*/\nint a;`,
    };
    // Distinct style classes of each visible line containing `text`.
    const expression = (text: string) => `JSON.stringify([...document.querySelectorAll('.editor-instance .view-line')]
      .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
      .filter((l) => l.textContent.replace(/\\u00a0/g, ' ').includes(${JSON.stringify(text)}))
      .map((l) => new Set([...l.querySelectorAll('span[class*=mtk]')].map((s) => s.className)).size))`;
    const failures: string[] = [];
    for (const [language, content] of Object.entries(cases)) {
      const document = await vscode.workspace.openTextDocument({ language, content });
      await vscode.window.showTextDocument(document);
      const styles = (text: string) => evaluate<number[]>(expression(text));
      await until(async () => ((await styles('#let f'))[0] ?? 0) > 2 && (await styles('integral_0')).every((n) => n > 2), 15_000);
      await sleep(500); // the last lines may still be in progress
      const [code, math, plain, fences] = [await styles('#let f'), await styles('integral_0'), await styles('plain #let'), await styles('= Title')];
      // Text after inline math looks like other plain comment text.
      const end = await evaluate<boolean>(`(() => {
        const last = (text) => [...[...document.querySelectorAll('.editor-instance .view-line')].find((l) => l.textContent.includes(text)).querySelectorAll('span[class*=mtk]')].at(-1).className;
        return JSON.stringify(last('Inline') === last('plain'));
      })()`);
      log(`  ${language}: ${JSON.stringify({ code, math, plain, fences, end })}`);
      if (!((code[0] ?? 0) > 2 && math.every((n) => n > 2) && plain.length === 2 && plain.every((n) => n === plain[0] && n <= 2) && end)) failures.push(language);
      await screenshot(`highlight-${language}`);
    }
    assert.deepEqual(failures, []);
  },
  async 'Tinymist: suggestions open while typing, only in fences'() {
    requires('myriad-dreamin.tinymist');
    const content = '/// ```typst_render\n/// $ \n/// $\n/// ```\n/// \n/// ```typst_render\n/// \n/// ```\nfn a() {}\n';
    const document = await vscode.workspace.openTextDocument({ language: 'rust', content });
    const editor = await vscode.window.showTextDocument(document);
    const expression = `JSON.stringify([...document.querySelectorAll('.suggest-widget.visible .monaco-list-row .label-name')].map((e) => e.textContent))`;
    const type = async (line: number, text: string, expected?: string) => {
      await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
      await vscode.commands.executeCommand('hideSuggestWidget');
      const end = document.lineAt(line).range.end;
      editor.selection = new vscode.Selection(end, end);
      for (const c of text) { await vscode.commands.executeCommand('type', { text: c }); await sleep(60); }
      let labels: string[] = [];
      await until(async () => {
        labels = await evaluate<string[]>(expression);
        return expected && labels.includes(expected);
      }, expected ? 15_000 : 1500);
      return labels;
    };
    assert.ok((await type(1, 'alp', 'alpha')).includes('alpha'));
    await screenshot('suggest');
    assert.deepEqual(await type(4, 'alp'), []);
    assert.deepEqual(await type(6, 'some prose'), []);
    assert.ok((await type(6, ' #tabl', 'table')).includes('table'));
    await vscode.commands.executeCommand('acceptSelectedSuggestion');
    await until(() => document.lineAt(6).text.endsWith('#table'), 3000);
    assert.match(document.lineAt(6).text, /^\/\/\/ some prose #table$/);
  },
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
  async 'Pylance: its own hover contains the images'() {
    requires('ms-python.vscode-pylance');
    const { uri, editor, find } = await open('python/sample.py');
    const position = find('area(2.0');
    const all = await until(async () => {
      const r = await hover(uri, position);
      return r.some((v) => v.includes('def area') && v.includes('![Typst](')) && ours(r).length === 1 && r;
    });
    assert.ok(all, `not integrated: ${JSON.stringify((await hover(uri, position)).map((v) => v.slice(0, 200)))}`);
    assert.equal((ours(all)[0] ?? '').split('![Typst](').length - 1, 2);
    assert.ok(!all.join().includes('integral_0'));
    await shownImages(editor, position, 2, 'python');
    assert.ok((await hover(uri, find('print('))).some((v) => v.includes('print')));
  },
};

export async function run(): Promise<void> {
  const started = Date.now();
  const extension = vscode.extensions.getExtension(`${publisher}.${name}`);
  assert.ok(extension, 'the extension is not loaded');
  await extension.activate();
  let failed = 0;
  const filter = new RegExp(process.env.TEST_FILTER || '');
  for (const [name, run] of Object.entries(tests)) {
    if (!filter.test(name)) continue;
    try {
      await run();
      log(`ok - ${name}`);
    } catch (error) {
      if (error instanceof Skipped) {
        log(`skip - ${name}`);
        continue;
      }
      failed++;
      log(`FAIL - ${name}\n  ${(error instanceof Error ? error.stack ?? error.message : String(error)).slice(0, 1500)}`);
    }
  }
  log(`suite: ${Date.now() - started} ms, started ${Math.round((started - Number(env('TEST_LAUNCHED'))) / 1000)} s after launch`);
  if (failed) throw new Error(`${failed} failed`);
}
