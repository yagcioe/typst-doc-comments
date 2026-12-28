import * as vscode from 'vscode';

/**
 * The output channel "Typst Doc Comments". Its level is set with the command
 * "Developer: Set Log Level", or with the gear in the Output panel; debug
 * shows every compile.
 */
export const log = vscode.window.createOutputChannel('Typst Doc Comments', { log: true });

/** A message for the log: an error's message, or its stack if it is unexpected. */
export function describe(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}

/** The first line of a snippet, shortened, to say which one a message is about. */
export function excerpt(code: string): string {
  const line = code.trim().split(/\r?\n/)[0] ?? '';
  return JSON.stringify(line.length > 60 ? `${line.slice(0, 59)}…` : line);
}
