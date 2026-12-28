import * as vscode from 'vscode';
import { validateSettings, type Settings } from './core/settings';
import { log } from './log';

export type { Settings } from './core/settings';

/** Messages already shown, so that each invalid value is reported once. */
const reported = new Set<string>();

/** The settings for a document, validated. Reports invalid values once. */
export function getSettings(document: vscode.TextDocument): Settings {
  const config = vscode.workspace.getConfiguration('typstDocComments', document);
  const { settings, problems } = validateSettings((key) => config.get<unknown>(key));
  for (const problem of problems) {
    if (reported.has(problem)) continue;
    reported.add(problem);
    log.warn(problem);
    void vscode.window.showWarningMessage(`Typst Doc Comments: ${problem}`, 'Open Settings').then((choice) => {
      if (choice) void vscode.commands.executeCommand('workbench.action.openSettings', 'typstDocComments');
    });
  }
  return settings;
}

export function isEnabled(document: vscode.TextDocument): boolean {
  return !getSettings(document).excludeLanguages.includes(document.languageId);
}
