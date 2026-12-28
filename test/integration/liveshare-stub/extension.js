// Stands in for Live Share in the integration tests: the parts of its API
// that Typst Doc Comments reads. The role is 0 (none), 1 (host) or 2 (guest).
const vscode = require('vscode');

exports.activate = (context) => {
  const changed = new vscode.EventEmitter();
  const api = { session: { role: 0 }, onDidChangeSession: changed.event };
  context.subscriptions.push(changed, vscode.commands.registerCommand('liveShareStub.setRole', (role) => {
    api.session = { role };
    changed.fire({ session: api.session });
  }));
  return { getApi: async () => api };
};
