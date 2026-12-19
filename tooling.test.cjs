'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { check, formatSource } = require('./tooling.cjs');
const { capture } = require('./tooling/debug.cjs');
const { run } = require('./tavi.cjs');

const node = (args, input = '') => spawnSync(process.execPath, args, {
  cwd: __dirname, encoding: 'utf8', input, timeout: 15000
});
const cli = (...args) => node(['cli.cjs', ...args]);
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavi-dev-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return (name, source) => {
    const file = path.join(dir, name);
    if (source !== undefined) fs.writeFileSync(file, source);
    return file;
  };
}

test('check distinguishes delayed function references, local bindings and the global scope', () => {
  assert.deepEqual(check('fn add(n) = n + offset\nlet offset = 2\nshow add(3)'), []);
  assert.deepEqual(check('record Unit(hp: Number)\nlet units: [Unit] = [Unit(8)]\nshow units[0].hp'), []);
  assert.deepEqual(check('let a = {x: 1}\nshow put(a, "x", a.x + 1)'), []);
  assert.deepEqual(check('1..3 |> scan(0, acc + (1..it |> map(it + index) |> sum))'), []);
  assert.deepEqual(check('show if true then 0 else 1 / 0'), []);
  assert.equal(check('show x\nlet x = 1')[0].code, 'T007');
  assert.equal(check('show sum')[0].code, 'T002');
  assert.equal(check('1..3 |> map(acc)')[0].code, 'T002');
  assert.equal(check('1..3 |> fold(acc, acc + it)')[0].code, 'T002');
  assert.equal(check('let pi = 1')[0].code, 'T004');
  assert.equal(check('steps(1)')[0].code, 'T005');
  assert.equal(check('1..3 |> take')[0].code, 'T003');
  assert.equal(check('show 1 +')[0].code, 'T001');
  assert.equal(check('show missing\n'.repeat(500)).length, 100);
  assert.deepEqual(check('show ' + '1+'.repeat(10000) + '1'), []);
});

test('check reports file coordinates, machine-readable hints and no output from the program', t => {
  const write = fixture(t);
  const a = write('good.tavi', 'show 1 / 0');
  const b = write('err.tavi', 'let price = 3\nshow prce');
  const result = cli('check', '--json', a, b);
  assert.equal(result.status, 1, result.stderr);
  const { ok, diagnostics } = JSON.parse(result.stdout);
  assert.equal(ok, false);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].line, 2);
  assert.equal(diagnostics[0].column, 6);
  assert.match(diagnostics[0].hint, /price/);
  const mapped = check('show bad', { locations: [{ file: 'lib.tavi', line: 9 }] });
  assert.equal(mapped[0].file, 'lib.tavi');
  assert.equal(mapped[0].line, 9);
  const input = node(['cli.cjs', 'check', '--json', '--input', '-'], 'show input.name');
  assert.equal(input.status, 0, input.stderr);
  assert.deepEqual(JSON.parse(input.stdout), { ok: true, diagnostics: [] });
});

test('formatter preserves quoted data, precedence, typed records, comments and repeated formatting', () => {
  const sources = [
    'let x=1..-1\nshow x |> map(it* -2)',
    'let a=1e-2+.5--.3;show a',
    'record Player(hp:Number)\nlet team:[Player]=[Player(10)]\nshow team[0].hp',
    'let fields={"odd key":3, hp :2}\nshow fields["odd key"]',
    "let msg='  # a,b  '\r\nshow msg # contains a hash",
    'show "a \\"quoted\\" word" # literal',
    ...fs.readdirSync(path.join(__dirname, 'examples')).filter(f => f.endsWith('.tavi'))
      .map(f => fs.readFileSync(path.join(__dirname, 'examples', f), 'utf8'))
  ];
  for (const source of sources) {
    const formatted = formatSource(source);
    assert.equal(formatSource(formatted), formatted);
    assert.deepEqual(run(formatted), run(source));
  }
  assert.equal(formatSource('show [1,2]|>map(it+1) # keep'), 'show [1, 2] |> map(it + 1)  # keep\n');
  assert.equal(formatSource('import "./extra.tavi"\nshow x+1'), 'import "./extra.tavi"\nshow x + 1\n');
  assert.equal(formatSource('show 1\r\n'), 'show 1\r\n');
  assert.throws(() => formatSource('let bad ='));
});

test('imported record types format locally and checks resolve diagnostics to the defining file', t => {
  const write = fixture(t);
  const code = '# header\nimport "./model.tavi"\nlet p:[Player]=[Player(10)]\nshow p[0].hp';
  write('model.tavi', 'record Player(hp: Number)\nfn bad() = misspelt');
  const file = write('main.tavi', code);
  assert.deepEqual(check(code, { editor: true }), []);
  assert.equal(formatSource(formatSource(code)), formatSource(code));
  assert.equal(cli('fmt', '--write', file).status, 0);
  const { diagnostics } = JSON.parse(cli('check', '--json', file).stdout);
  assert.equal(path.basename(diagnostics[0].file), 'model.tavi');
  assert.equal(diagnostics[0].line, 2);
  write('model.tavi', 'record Player(hp: Number)');
  assert.equal(cli('check', file).status, 0);
});

test('fmt checks, previews and replaces only valid files on an explicit write', t => {
  const write = fixture(t);
  const good = write('messy.tavi', 'show 3*2');
  const bad = write('bad.tavi', 'show (  ');
  assert.equal(cli('fmt', '--check', good).status, 1);
  assert.equal(cli('fmt', good).stdout, 'show 3 * 2\n');
  assert.equal(fs.readFileSync(good, 'utf8'), 'show 3*2');
  assert.equal(cli('fmt', '--write', good).status, 0);
  assert.equal(cli('fmt', '--check', good).status, 0);
  assert.equal(cli('fmt', '--write', bad).status, 1);
  assert.equal(fs.readFileSync(bad, 'utf8'), 'show (  ');
  assert.equal(cli('fmt', '--write', '--check', good).status, 2);
  assert.equal(cli('fmt', '--write', '-').status, 2);
  const hard = write('hard.tavi', 'show  7');
  fs.linkSync(hard, write('alias.tavi'));
  assert.equal(cli('fmt', '--write', hard).status, 1);
  assert.equal(fs.readFileSync(hard, 'utf8'), 'show  7');
});

test('debug captures statement and pipeline values through the first runtime error', () => {
  const session = capture('let xs = 1..3\nshow xs |> map(it * 2) |> sum\nshow 1 / 0');
  assert.deepEqual(session.events.map(e => e.kind), ['let', 'pipe', 'pipe', 'show']);
  assert.equal(session.events[1].input, '[1, 2, 3]');
  assert.equal(session.events[1].value, '[2, 4, 6]');
  assert.equal(session.events[3].value, '12');
  assert.equal(session.error.line, 3);
  assert.equal(capture('1\n'.repeat(501)).truncated, true);
});

test('debug replay supports backward navigation, inspecting bindings and line breakpoints', t => {
  const file = fixture(t)('demo.tavi', 'let x = 1\nlet y = x + 2\nshow 2 * y');
  const script = 'next\nlocals\nback\nprint y\nbreak 3\ncontinue\nquit\n';
  const session = node(['cli.cjs', 'debug', '--interactive', file], script);
  assert.equal(session.status, 0, session.stderr);
  assert.match(session.stdout, /y = 3/);
  assert.match(session.stdout, /No matching binding/);
  assert.match(session.stdout, /show = 6/);
  assert.equal(JSON.parse(cli('debug', '--json', file).stdout).events.length, 3);
});

test('test discovery checks both engines, requires a true expression and fails closed on empty suites', t => {
  const write = fixture(t);
  assert.equal(cli('test', write('.')).status, 1);
  write('ignore.tavi', 'false');
  write('pass.test.tavi', '(1..4 |> sum) == 10');
  write('fail.test.tavi', 'show true');
  const result = cli('test', '--json', write('.'));
  assert.equal(result.status, 1, result.stderr);
  const { passed, total, tests } = JSON.parse(result.stdout);
  assert.equal(passed, 1);
  assert.equal(total, 2);
  assert.match(tests[0].message, /returns true/);
  assert.equal(cli('test', write('pass.test.tavi')).status, 0);
});

test('profile separates preparation and first execution from warmed samples', t => {
  const file = fixture(t)('sample.tavi', 'show 1..4 |> sum');
  const result = cli('profile', '--json', '--engine', 'bytecode', '--runs', '7', file);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.runs, 7);
  assert.equal(data.engine, 'bytecode');
  assert.ok(data.p95Ms >= data.medianMs && data.medianMs >= 0);
  assert.ok(data.prepareMs >= 0 && data.firstMs >= 0);
  assert.equal(cli('profile', '--runs', '0', file).status, 2);
});

test('developer tools accept JSON fixtures and preserve a script-defined input', t => {
  const write = fixture(t);
  const file = write('reward.test.tavi', 'let total = input.points |> sum\ntotal == 6');
  const input = write('data.json', '{"points":[1,2,3]}');
  assert.deepEqual(check('let input = 1\nshow input', { input: true }), []);
  const result = cli('debug', '--json', '--input', input, file);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).events.at(-1).value, 'true');
  assert.equal(cli('test', '--input', input, file).status, 0);
  assert.equal(cli('profile', '--engine', 'bytecode', '--input', input, file).status, 0);
  assert.equal(cli('debug', '--input', '-', file).status, 2);
});

test('the staged VS Code extension checks unsaved text, formats, and offers built-ins offline', t => {
  const write = fixture(t);
  const dest = write('extension');
  const build = node(['editors/vscode/stage.cjs', dest]);
  assert.equal(build.status, 0, build.stderr);
  assert.notEqual(node(['editors/vscode/stage.cjs', dest]).status, 0);
  const manifest = require(path.join(dest, 'package.json'));
  for (const key of ['grammars', 'snippets']) require(path.join(dest, manifest.contributes[key][0].path));
  require(path.join(dest, manifest.contributes.languages[0].configuration));
  // Supply an editor API double in this disposable installation.
  fs.mkdirSync(path.join(dest, 'node_modules'));
  write('extension/node_modules/vscode.js', `
    const doc = { languageId: 'tavi', uri: 'untitled:test', lineCount: 1, getText: () => 'show missing',
      positionAt: n => n, getWordRangeAtPosition() {}, lineAt: () => ({ text: 'show missing' }) };
    const api = module.exports = {
      Position: class {}, Range: class {}, Diagnostic: class {}, DiagnosticSeverity: { Error: 0 },
      CompletionItem: class { constructor(label) { this.label = label; } }, CompletionItemKind: { Function: 1 },
      TextEdit: { replace: (_, source) => source },
      workspace: { textDocuments: [doc], onDidOpenTextDocument() {}, onDidChangeTextDocument() {}, onDidCloseTextDocument() {} },
      languages: {
        createDiagnosticCollection: () => ({ set: (_, data) => { api.diagnostics = data; } }),
        registerDocumentFormattingEditProvider: (_, fmt) => { api.format = fmt; },
        registerCompletionItemProvider: (_, provider) => { api.provider = provider; }
      }
    };
  `);
  const api = require(path.join(dest, 'node_modules/vscode.js'));
  require(path.join(dest, manifest.main)).activate({ subscriptions: [] });
  assert.equal(api.diagnostics[0].code, 'T002');
  assert.ok(api.provider.provideCompletionItems().some(item => item.label === 'map'));
  const document = { getText: () => 'show 1+2', positionAt: n => n };
  assert.deepEqual(api.format.provideDocumentFormattingEdits(document), ['show 1 + 2\n']);
});
