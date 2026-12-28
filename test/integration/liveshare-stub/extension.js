// Stands in for Live Share in the integration tests: the parts of its API
// that Typst Doc Comments reads. The role is 0 (none), 1 (host) or 2 (guest).
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

/**
 * The package.json of the caller, found as Live Share 1.1.122 does: by the
 * file in the stack frame below getApi, next to it or one folder above.
 */
function callingPackage() {
  const prepare = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, frames) => frames;
  const frames = new Error().stack;
  Error.prepareStackTrace = prepare;
  const index = frames.findIndex((f) => f.getFunctionName() === 'getApi' || f.getMethodName() === 'getApi');
  const file = frames[index + 1]?.getFileName() ?? '';
  const folder = path.dirname(file).replace(/[\\/]node_modules[\\/].*/, '');
  for (const dir of [folder, path.dirname(folder)]) {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    } catch {
      // Not here.
    }
  }
  return undefined;
}

class LiveShareExtensionApi {
  constructor(api) {
    this.api = api;
  }

  getApi() {
    return Promise.resolve(callingPackage() ? this.api : null);
  }
}

exports.activate = (context) => {
  const changed = new vscode.EventEmitter();
  const api = { session: { role: 0 }, onDidChangeSession: changed.event };
  context.subscriptions.push(changed, vscode.commands.registerCommand('liveShareStub.setRole', (role) => {
    api.session = { role };
    changed.fire({ session: api.session });
  }));
  return new LiveShareExtensionApi(api);
};
