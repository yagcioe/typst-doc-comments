'use strict';

const vscode = require('vscode');

/** @param {vscode.TextDocument} document */
function getConfig(document) {
  return vscode.workspace.getConfiguration('typstDocComments', document);
}

/** @param {vscode.TextDocument} document */
function isEnabled(document) {
  return !getConfig(document).get('excludeLanguages', ['markdown', 'typst']).includes(document.languageId);
}

module.exports = { getConfig, isEnabled };
