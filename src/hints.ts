import * as vscode from 'vscode';
import { log } from './log';

const TINYMIST = 'myriad-dreamin.tinymist';
const TYPST_INSTALL = 'https://github.com/typst/typst#installation';
/** Set when the user asked not to be told about Tinymist again. */
const TINYMIST_HINT_OFF = 'tinymistHintOff';

/**
 * Tells the user what is missing. Each hint is shown at most once per window,
 * so that hovers that fail one after another do not pile up messages.
 */
export class Hints {
  private readonly shown = new Set<string>();

  constructor(private readonly state: vscode.Memento) {}

  /** The Typst CLI, which renders every snippet, could not be run. */
  typstMissing(typstPath: string): void {
    if (!this.once(`typst:${typstPath}`)) return;
    log.warn(`Typst CLI not found ("${typstPath}"). Snippets are shown as errors until it is installed.`);
    const [install, setPath, output] = ['Install Typst', 'Set Path', 'Show Output'];
    void vscode.window.showWarningMessage(
      `Typst Doc Comments needs the Typst CLI to render snippets, and "${typstPath}" was not found. ` +
        'After installing it, restart VS Code so that it finds the new PATH.',
      install, setPath, output
    ).then((choice) => {
      if (choice === install) void vscode.env.openExternal(vscode.Uri.parse(TYPST_INSTALL));
      else if (choice === setPath) void vscode.commands.executeCommand('workbench.action.openSettings', 'typstDocComments.typstPath');
      else if (choice === output) log.show();
    });
  }

  /** Tinymist, which offers suggestions within fences, is not installed. */
  tinymistMissing(): void {
    if (vscode.extensions.getExtension(TINYMIST) || this.state.get(TINYMIST_HINT_OFF) || !this.once('tinymist')) return;
    log.info('Tinymist is not installed, so there are no suggestions, signatures or hovers within Typst fences.');
    const [show, never] = ['Show Tinymist', "Don't Show Again"];
    void vscode.window.showInformationMessage(
      'Typst Doc Comments offers suggestions and documentation within Typst fences with the Tinymist extension.',
      show, never
    ).then((choice) => {
      // The extension's page, where the user decides whether to install it.
      if (choice === show) void vscode.commands.executeCommand('extension.open', TINYMIST);
      else if (choice === never) void this.state.update(TINYMIST_HINT_OFF, true);
    });
  }

  private once(key: string): boolean {
    if (this.shown.has(key)) return false;
    this.shown.add(key);
    return true;
  }
}
