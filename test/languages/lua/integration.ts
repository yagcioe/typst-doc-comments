// Tests in VS Code with untitled Lua documents, which no language server reads.
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { hover, ours, type Tests } from '../../integration/helpers';

export const tests: Tests = {
  async 'Lua: untitled documents'() {
    const document = await vscode.workspace.openTextDocument({ language: 'lua', content: '-- `$x^2$`' });
    assert.equal(ours(await hover(document.uri, new vscode.Position(0, 6))).length, 1);
  },
};
