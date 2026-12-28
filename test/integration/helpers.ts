// Helpers for tests that run in VS Code, see run.ts.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

/** Thrown by tests whose extensions are not installed. */
export class Skipped extends Error {}

/** Skips the test unless all of the extensions are installed. */
export function requires(...ids: string[]): void {
  const missing = ids.filter((id) => !vscode.extensions.getExtension(id));
  if (missing.length) throw new Skipped(missing.join(', '));
}

/** An image in the hover, as seen in the window. */
export interface ShownImage {
  src: string;
  width: number;
  /** The computed vertical-align, which shows whether the align attribute was kept. */
  verticalAlign: string;
  /** Text of the element that contains the image. */
  text: string;
}

export const env = (key: string): string => {
  const value = process.env[key];
  assert.ok(value, `${key} is not set`);
  return value;
};
export const log = (line: string) => fs.appendFileSync(env('TEST_LOG'), line + '\n');
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function open(file: string) {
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

export const values = (hovers: vscode.Hover[]) =>
  hovers.flatMap((h) => h.contents).map((c) => (typeof c === 'string' ? c : c.value));
export const hover = async (uri: vscode.Uri, position: vscode.Position) =>
  values(await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', uri, position));
/**
 * The start of a rendered image in hover Markdown, up to its source: a
 * Markdown image, or an HTML image within a line. Its alt text is "Typst: "
 * and the source.
 */
export const IMAGE = String.raw`(?:!\[Typst(?::(?:\\.|[^\]\\])*)?\]\(|<img src=")`;
/** The end of a rendered image, after its source, which has no ) or ". */
export const IMAGE_END = String.raw`(?:\)|" alt="Typst[^"]*" align="middle">)`;
/** Number of rendered images in hover Markdown. */
export const countImages = (markdown: string) => markdown.match(new RegExp(IMAGE, 'g'))?.length ?? 0;
export const ours = (contents: string[]) => contents.filter((v) => countImages(v) > 0 || v.includes('Typst: '));

/** Repeats `check` until it returns a truthy value or the time is up, and returns its last result. */
export async function until<T>(check: () => T | Promise<T>, ms = 60_000): Promise<T> {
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
export async function cdp<M extends keyof CdpResults>(method: M, params: object): Promise<CdpResults[M]> {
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
export async function evaluate<T>(expression: string): Promise<T> {
  return JSON.parse((await cdp('Runtime.evaluate', { expression })).result.value) as T;
}

/** Saves a screenshot of the window if TEST_SCREENSHOTS names a folder. */
export async function screenshot(name: string): Promise<void> {
  const folder = process.env.TEST_SCREENSHOTS;
  if (!folder) return;
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, 'base64'));
}

/** Shows the hover in the editor and returns its images. */
export async function shownImages(
  editor: vscode.TextEditor, position: vscode.Position, count: number, name: string
): Promise<ShownImage[]> {
  await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(editor.selection, vscode.TextEditorRevealType.InCenter);
  // Language servers may still be starting; an open hover does not refresh.
  await until(async () => countImages(ours(await hover(editor.document.uri, position)).join()) >= count, 40_000);
  const expression = `JSON.stringify([...document.querySelectorAll('.monaco-hover img')]
    .map((i) => ({ src: i.src.slice(0, 30), width: i.naturalWidth, verticalAlign: getComputedStyle(i).verticalAlign,
      text: i.parentElement.textContent })))`;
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

/** Tests by name. A test fails by throwing, and is skipped by calling `requires`. */
export type Tests = Record<string, () => Promise<void>>;
