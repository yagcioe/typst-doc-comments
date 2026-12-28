import * as vscode from 'vscode';

/**
 * Whether this window hosts a Live Share session. Guests receive the host's
 * hovers, rendered in the host's theme, and cannot read files on the host's
 * machine. Uses the part of the Live Share API that needs no permission.
 */

const EXTENSION_ID = 'ms-vsliveshare.vsliveshare';
/** The version of the API, as in the `vsls` package. */
const API_VERSION = '1.0.4753';
const ROLE_HOST = 1;

/** The part of the Live Share API used here. */
interface LiveShareApi {
  readonly session: { readonly role: number };
  readonly onDidChangeSession: vscode.Event<{ readonly session: { readonly role: number } }>;
}
interface LiveShareExports {
  getApi(version: string, callingExtensionId?: string): Promise<LiveShareApi | null>;
}

export class LiveShare implements vscode.Disposable {
  private api: Promise<LiveShareApi | null> | undefined;
  private hosting = false;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<boolean>();
  /** Fires with the new value when the window starts or stops hosting. */
  readonly onDidChangeHosting = this.changed.event;

  constructor(private readonly callingExtensionId: string) {}

  /**
   * Whether a session is hosted. Live Share is not activated for this; until
   * it is active, which it is once a session starts, this is false.
   */
  get isHosting(): boolean {
    this.connect();
    return this.hosting;
  }

  /** Like isHosting, but waits for the API if Live Share is active. */
  async hostingNow(): Promise<boolean> {
    this.connect();
    await this.api;
    return this.hosting;
  }

  private connect(): void {
    if (this.api) return;
    const extension = vscode.extensions.getExtension<LiveShareExports>(EXTENSION_ID);
    if (!extension?.isActive) return;
    this.api = Promise.resolve(extension.exports.getApi(API_VERSION, this.callingExtensionId)).catch(() => null);
    void this.api.then((api) => {
      if (!api) return;
      this.update(api.session.role);
      this.disposables.push(api.onDidChangeSession((e) => this.update(e.session.role)));
    });
  }

  private update(role: number): void {
    const hosting = role === ROLE_HOST;
    if (hosting === this.hosting) return;
    this.hosting = hosting;
    this.changed.fire(hosting);
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.changed.dispose();
  }
}
