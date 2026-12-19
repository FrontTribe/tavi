'use strict';

const vscode = require('vscode');
// The installer bundles a trusted copy of the checker. Never resolve a
// compiler, run user scripts, or open imported files from the workspace.
const { check } = require('./runtime/tooling/check.cjs');
const { formatSource } = require('./runtime/tooling/format.cjs');
const { language } = require('./runtime/tavi.cjs');

function activate(context) {
  const selector = { language: 'tavi' };
  const diagnostics = vscode.languages.createDiagnosticCollection('tavi');
  const timers = new Map();
  function inspect(document) {
    if (document.languageId !== 'tavi' || document.isClosed) return;
    const items = check(document.getText(), { editor: true, input: true }).map(problem => {
      const row = Math.min(problem.line - 1, document.lineCount - 1);
      const start = new vscode.Position(row, Math.min(problem.column - 1, document.lineAt(row).text.length));
      const range = document.getWordRangeAtPosition(start) || new vscode.Range(start, start);
      const message = problem.message + (problem.hint ? ' ' + problem.hint : '');
      const item = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Error);
      item.code = problem.code;
      item.source = 'Tavi';
      return item;
    });
    diagnostics.set(document.uri, items);
  }
  function cancel(document) {
    clearTimeout(timers.get(document));
    timers.delete(document);
  }
  function changed({ document }) {
    if (document.languageId !== 'tavi') return;
    cancel(document);
    timers.set(document, setTimeout(() => { cancel(document); inspect(document); }, 200));
  }
  context.subscriptions.push(
    diagnostics,
    vscode.workspace.onDidOpenTextDocument(inspect),
    vscode.workspace.onDidChangeTextDocument(changed),
    vscode.workspace.onDidCloseTextDocument(doc => { cancel(doc); diagnostics.delete(doc.uri); }),
    { dispose() { for (const doc of timers.keys()) cancel(doc); } },
    vscode.languages.registerDocumentFormattingEditProvider(selector, {
      provideDocumentFormattingEdits(document) {
        const original = document.getText();
        let formatted;
        try { formatted = formatSource(original); }
        catch (e) { vscode.window.showWarningMessage('Tavi formatting skipped. ' + e.message); return []; }
        if (original === formatted) return [];
        const all = new vscode.Range(document.positionAt(0), document.positionAt(original.length));
        return [vscode.TextEdit.replace(all, formatted)];
      }
    }),
    vscode.languages.registerCompletionItemProvider(selector, {
      provideCompletionItems() {
        return Object.entries(language.builtins).map(([name, meta]) => {
          const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Function);
          item.detail = 'Tavi · ' + meta.arity + (meta.arity === 1 ? ' argument' : ' arguments') +
            (meta.argumentMode === 'per-item' ? ' · per-item expression' : '');
          return item;
        });
      }
    })
  );
  for (const document of vscode.workspace.textDocuments) inspect(document);
}

module.exports = { activate };
