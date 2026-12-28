import * as vscode from 'vscode';

/** The settings under `typstDocComments`, as declared in package.json. */
export interface Settings {
  typstPath: string;
  preamble: string;
  textSize: number;
  excludeLanguages: string[];
}

/**
 * The extension's configuration. Values come from the user's settings files,
 * so they may still have the wrong type at runtime.
 */
export interface Config {
  get<K extends keyof Settings>(section: K, defaultValue: Settings[K]): Settings[K];
}

export function getConfig(document: vscode.TextDocument): Config {
  return vscode.workspace.getConfiguration('typstDocComments', document);
}

export function isEnabled(document: vscode.TextDocument): boolean {
  const excluded = getConfig(document).get('excludeLanguages', ['markdown', 'typst']);
  return !(Array.isArray(excluded) && excluded.includes(document.languageId));
}
