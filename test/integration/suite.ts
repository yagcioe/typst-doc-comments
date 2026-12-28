// Runs in VS Code, started by run.ts. The tests of each language are in its folder.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { IMAGE, Skipped, env, evaluate, hover, log, open, ours, requires, screenshot, sleep, until, type Tests } from './helpers';
import { tests as javascript } from '../languages/javascript/integration';
import { tests as lua } from '../languages/lua/integration';
import { tests as rust } from '../languages/rust/integration';
import { tests as python } from '../languages/python/integration';

// Compiled to out/test/integration.
const repo = path.resolve(__dirname, '../../..');
const { publisher, name } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { publisher: string; name: string };

/** Tests that need no particular language server. */
const general: Tests = {
  async 'text in Typst blocks and in content within math has the normal text color, the comment prefix stays a comment'() {
    const document = await vscode.workspace.openTextDocument({
      language: 'javascript',
      content: '/**\n * ```typst_render\n * plainword here\n * ```\n * commentword here `$mathvar + #[inlineword]$`\n */\nlet a = 1;',
    });
    await vscode.window.showTextDocument(document);
    // Colors of the comment prefix and of the first word on each line.
    const expression = `JSON.stringify(Object.fromEntries(['plainword', 'commentword', 'mathvar', 'inlineword'].map((word) => {
      const line = [...document.querySelectorAll('.editor-instance .view-line')].find((l) => l.textContent.includes(word));
      const spans = [...line.querySelectorAll('span[class*=mtk]')];
      const color = (s) => s && getComputedStyle(s).color;
      return [word, { prefix: color(spans.find((s) => s.textContent.includes('*'))), text: color(spans.findLast((s) => s.textContent.includes(word))) }];
    })))`;
    type Colors = Record<'plainword' | 'commentword' | 'mathvar' | 'inlineword', { prefix: string; text: string }>;
    const colors = await until(async () => {
      const c = await evaluate<Colors>(expression).catch(() => undefined);
      return c?.plainword.text && c.plainword.text !== c.commentword.text ? c : undefined;
    }, 15_000);
    assert.ok(colors, 'text in the block has the color of the comment');
    log(`  ${JSON.stringify(colors)}`);
    assert.equal(colors.plainword.prefix, colors.commentword.prefix, 'the prefix in the block is not a comment');
    assert.equal(colors.commentword.text, colors.commentword.prefix);
    // Content within math is text, unlike the variables around it.
    assert.equal(colors.inlineword.text, colors.plainword.text);
    assert.notEqual(colors.mathvar.text, colors.inlineword.text);
  },
  async 'while hosting Live Share, images are embedded up to the hover limit, as Markdown images'() {
    // A matrix of about 40 KB, larger than images embedded otherwise, and an inline formula.
    const document = await vscode.workspace.openTextDocument({
      language: 'javascript',
      content: '/**\n * Inline `$x^2$`.\n * ```typst_render\n * #let n = 6\n * $ #math.mat(..range(n).map(i => range(n).map(j => $a_(#i #j) + sqrt(#str(i * j))$))) $\n * ```\n */\nlet a = 1;',
    });
    await vscode.window.showTextDocument(document);
    const block = new vscode.Position(4, 5);
    // The documentation of `a`, with the inline formula first.
    const symbol = new vscode.Position(7, 4);
    const shown = async (position: vscode.Position) => (await until(async () => {
      const r = ours(await hover(document.uri, position));
      return r.length && r.join();
    })) || '';
    try {
      await vscode.commands.executeCommand('liveShareStub.setRole', 0);
      const local = await shown(block);
      assert.match(local, new RegExp(`${IMAGE}file:`), 'a larger image is a file when not hosting');
      assert.match(await shown(symbol), /<img src="data:/, 'within a line, an HTML image centered on the baseline');

      await vscode.commands.executeCommand('liveShareStub.setRole', 1);
      const hosted = await shown(block);
      assert.match(hosted, new RegExp(`${IMAGE}data:`), 'guests cannot read files on the host');
      const hostedInline = await shown(symbol);
      // Live Share forwards hovers without their HTML.
      assert.match(hostedInline, /!\[Typst: [^\]]*\]\(data:/);
      assert.doesNotMatch(hostedInline, /<img/);
    } finally {
      await vscode.commands.executeCommand('liveShareStub.setRole', 0);
    }
  },
  async 'without the Typst CLI, the hover shows why, and the output channel logs it'() {
    const config = vscode.workspace.getConfiguration('typstDocComments');
    const typstPath = `no-such-typst-${Date.now()}`;
    await config.update('typstPath', typstPath, vscode.ConfigurationTarget.Global);
    try {
      const document = await vscode.workspace.openTextDocument({ language: 'javascript', content: '// `$m^3$`' });
      const shown = await until(async () => ours(await hover(document.uri, new vscode.Position(0, 5))).join());
      assert.match(shown || '', /Typst CLI not found/);
      // The channel writes to a file in the window's logs.
      const files = fs.globSync('logs/**/*Typst Doc Comments.log', { cwd: env('TEST_PROFILE') });
      assert.ok(files.length, 'no log file of the output channel');
      const logged = await until(() => files.map((f) => fs.readFileSync(path.join(env('TEST_PROFILE'), f), 'utf8')).join('').includes(typstPath));
      const text = files.map((f) => fs.readFileSync(path.join(env('TEST_PROFILE'), f), 'utf8')).join('');
      assert.ok(logged, text);
      assert.match(text, /\[info\] Typst Doc Comments \d+\.\d+\.\d+ in VS Code/);
      assert.match(text, new RegExp(`\\[warning\\] Typst CLI not found \\("${typstPath}"\\)`));
      assert.ok((await vscode.commands.getCommands(true)).includes('typstDocComments.showOutput'));
      await vscode.commands.executeCommand('typstDocComments.showOutput');
      if (process.env.TEST_SCREENSHOTS) {
        await sleep(1500);
        await screenshot('typst-missing');
      }
    } finally {
      await config.update('typstPath', undefined, vscode.ConfigurationTarget.Global);
    }
  },
  async 'manual rendering: hovers offer a link, the command renders'() {
    const config = vscode.workspace.getConfiguration('typstDocComments');
    await config.update('rendering', 'manual', vscode.ConfigurationTarget.Global);
    try {
      const n = Date.now();
      const document = await vscode.workspace.openTextDocument({
        language: 'javascript',
        content: `/** Doc \`$q_(${n})$\`. */\nfunction manual() {}\nmanual();\n// \`$r_(${n})$\``,
      });
      const all = async (line: number, character: number) =>
        hover(document.uri, new vscode.Position(line, character));
      const link = (contents: string[]) => contents.some((v) => v.includes('command:typstDocComments.render'));

      // A snippet: only the link, and an image after the command.
      const snippet = await all(3, 6);
      assert.ok(link(snippet), JSON.stringify(snippet));
      assert.deepEqual(ours(snippet), []);
      await vscode.commands.executeCommand('typstDocComments.render', { uri: document.uri.toString(), line: 3, character: 6 });
      assert.match(ours(await all(3, 6))[0] ?? '', new RegExp(`${IMAGE}data:`));

      // A symbol: the language server's hover and the link, then the image.
      const symbol = await until(async () => { const r = await all(2, 2); return link(r) && r; }, 30_000);
      assert.ok(symbol, 'no link over the call');
      assert.deepEqual(ours(symbol), []);
      await vscode.commands.executeCommand('typstDocComments.render', { uri: document.uri.toString(), line: 2, character: 2 });
      const rendered = await all(2, 2);
      assert.match(ours(rendered).join(), new RegExp(`Doc ${IMAGE}data:`));
      assert.ok(!link(rendered));
    } finally {
      await config.update('rendering', undefined, vscode.ConfigurationTarget.Global);
    }
  },
  async 'small images stay in memory, large ones are written, the cache can be cleared'() {
    const images = path.join(env('TEST_PROFILE'), 'User', 'globalStorage', `${publisher}.${name}`.toLowerCase(), 'images');
    const files = () => (fs.existsSync(images) ? fs.readdirSync(images).length : 0);
    const before = files();
    // A formula no other test renders, so that it is not cached yet.
    const small = await vscode.workspace.openTextDocument({ language: 'lua', content: `-- \`$x_(${Date.now()})$\`` });
    const shown = ours(await hover(small.uri, new vscode.Position(0, 6)));
    assert.match(shown[0] ?? '', /data:image\/svg\+xml/);
    assert.equal(files(), before, 'a small image was written to a file');

    const large = await vscode.workspace.openTextDocument({
      language: 'lua',
      content: `-- \`\`\`typst_render\n-- $ #math.mat(..range(${20 + (Date.now() % 5)}).map(i => range(20).map(j => $a_(#i #j)$))) $\n-- \`\`\``,
    });
    assert.match(ours(await hover(large.uri, new vscode.Position(1, 5)))[0] ?? '', /\(file:.*\.svg\)/);
    assert.equal(files(), before + 1);

    await vscode.commands.executeCommand('typstDocComments.clearImageCache');
    assert.equal(files(), 0);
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
    const { uri } = await open('javascript/sample.js');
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
};

const tests: Tests = { ...javascript, ...lua, ...general, ...rust, ...python };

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
