import * as vscode from 'vscode';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { log } from './log';

const EXTENSION_ID = 'ms-vsliveshare.vsliveshare';
/** The version of the API, as in the `vsls` package. */
const API_VERSION = '1.0.4753';
const ROLE_HOST = 1;

/** The part of the Live Share API used here, which needs no permission. */
interface LiveShareApi {
  readonly session: { readonly role: number };
  readonly onDidChangeSession: vscode.Event<{ readonly session: { readonly role: number } }>;
}
interface LiveShareExports {
  getApi(version: string): Promise<LiveShareApi | null>;
}
type GetApi = (exports: LiveShareExports, version: string) => Promise<LiveShareApi | null>;

/**
 * Calls getApi from a script that counts as a file in the extension's root.
 * Live Share finds the calling extension by the file in the stack frame
 * below getApi: the package.json next to that file or one folder above. It
 * ignores the extension ID passed along, and the compiled files are in
 * out/src, two folders below.
 */
function apiCaller(extensionPath: string): GetApi {
  return vm.runInThisContext('(function getLiveShareApi(exports, version) { return exports.getApi(version); })', {
    filename: path.join(extensionPath, 'liveshare-api.js'),
  }) as GetApi;
}

/** Whether this window hosts a Live Share session, whose guests cannot read the host's files. */
export class LiveShare implements vscode.Disposable {
  private api: Promise<LiveShareApi | null> | undefined;
  private hosting = false;
  private subscription: vscode.Disposable | undefined;
  private readonly getApi: GetApi;

  /** @param extensionPath the folder of this extension, with its package.json */
  constructor(extensionPath: string) {
    this.getApi = apiCaller(extensionPath);
  }

  /**
   * Whether a session is hosted. Live Share is not activated for this: it is
   * active once a session starts, and until then this is false.
   */
  async isHosting(): Promise<boolean> {
    const extension = vscode.extensions.getExtension<LiveShareExports>(EXTENSION_ID);
    if (!this.api && extension?.isActive) {
      this.api = Promise.resolve(this.getApi(extension.exports, API_VERSION)).catch(() => null);
      void this.api.then((api) => {
        if (!api) return;
        this.update(api.session.role);
        this.subscription = api.onDidChangeSession((e) => this.update(e.session.role));
      });
    }
    await this.api;
    return this.hosting;
  }

  private update(role: number): void {
    const hosting = role === ROLE_HOST;
    if (hosting === this.hosting) return;
    this.hosting = hosting;
    log.info(hosting
      ? 'Hosting a Live Share session: images are embedded up to the hover limit, formulas within a line are Markdown images.'
      : 'No longer hosting a Live Share session.');
  }

  dispose(): void {
    this.subscription?.dispose();
  }
}
