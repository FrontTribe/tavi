'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run, format, LanguageError } = require('./tavi.cjs');
const { buildNative, emitRust } = require('./native.cjs');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const execute = (file, args, options = {}) => {
  const proc = spawnSync(file, args, { encoding: 'utf8', cwd: __dirname, timeout: 90000, ...options });
  if (proc.error) throw proc.error;
  return proc;
};
const cli = (args, opts) => execute(process.execPath, ['cli.cjs', ...args], opts);
const rustc = spawnSync('rustc', ['--version']);
const native = rustc.error?.code === 'ENOENT' && !process.env.TAVI_REQUIRE_RUST ? test.skip : test;
function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavi-tests-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('native emitter uses the shared parser and emits real loops and functions', () => {
  const source = 'fn rec(x) = if x == 0 then 1 else rec(x - 1)\nshow 1..3 |> map(rec(it))';
  const rust = emitRust(source);
  assert.match(rust, /fn tavi_fn_/);
  assert.match(rust, /for .*\.enumerate\(\)/);
  assert.match(rust, /fn main\(\)/);
  assert.equal(emitRust(source), rust);
  assert.throws(() => emitRust('show 1\nlet = 0'), e => e instanceof LanguageError && e.line === 2 && e.column === 5);
  assert.throws(() => emitRust('x'.repeat(100001)), LanguageError);
  assert.throws(() => emitRust('let x = false', { input: 'x', library: true }), TypeError);
});

test('native CLI checks options, protects outputs and diagnoses a missing compiler', t => {
  const dir = scratch(t);
  const out = path.join(dir, 'output file');
  const build = ['build', 'examples/hello.tavi'];
  for (const args of [build, [...build, '-o'], [...build, '--trace', '-o', out], [...build, 'extra.tavi', '-o', out]]) {
    assert.equal(cli(args).status, 2);
  }
  const opts = { env: { ...process.env, PATH: dir } };
  const missing = cli([...build, '-o', out], opts);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /requires rustc/);
  assert.deepEqual(fs.readdirSync(dir), []);
  const emit = [...build, '--emit-rust', '-o', out];
  assert.equal(cli(emit, opts).status, 0);
  assert.match(fs.readFileSync(out, 'utf8'), /fn main/);
  fs.writeFileSync(out, 'keep');
  for (const args of [emit, [...build, '-o', out]]) {
    const proc = cli(args);
    assert.equal(proc.status, 1);
    assert.match(proc.stderr, /already exists/);
    assert.equal(fs.readFileSync(out, 'utf8'), 'keep');
  }
  const bad = path.join(dir, 'bad.tavi');
  fs.writeFileSync(bad, 'show true\nlet = 3');
  assert.match(cli(['build', bad, '-o', out]).stderr, /bad\.tavi:2:5:/);
});

native('compiled CLI output runs with no Node or Rust on PATH', t => {
  const dir = scratch(t);
  const file = path.join(dir, 'level up.exe');
  const proc = cli(['build', 'examples/level-up.tavi', '-o', file]);
  assert.equal(proc.status, 0, proc.stderr);
  const result = execute(file, [], { env: { ...process.env, PATH: dir } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '[1, 2, 2, 3]\n');
  const bad = path.join(dir, 'error.exe');
  buildNative('show 1\nshow 7 / 0', bad, { label: 'error.tavi' });
  const failure = execute(bad, []);
  assert.equal(failure.status, 1);
  assert.equal(failure.stdout, '');
  assert.equal(failure.stderr, 'error.tavi:2:8: Cannot divide by zero.\n');
});

// One rustc invocation exercises all the programs. Each has a fresh runtime
// and private function namespace, sharing only the compiler's support code.
function compare(t, cases) {
  const dir = scratch(t);
  const binary = path.join(dir, 'compare.exe');
  const file = path.join(dir, 'compare.rs');
  const marker = '// Compiled Tavi program\n';
  const chunks = [emitRust('', { library: true }).split(marker)[0]];
  for (const [i, source] of cases.entries()) {
    const program = emitRust(source, { library: true }).split(marker)[1];
    chunks.push(`mod example${i} {
      use super::*;
      ${program}
      pub(super) fn check() {
        let text = match tavi_run() {
          Ok((v, lines)) => format!("ok {}\\n{}", v.format(), lines.join("\\n")),
          Err(e) => format!("error {}:{} {}", e.line, e.column, e.message),
        };
        let mut line = String::new();
        quote(&mut line, &text);
        println!("{}", line);
      }
    }`);
  }
  chunks.push('fn main() {', ...cases.map((_, i) => `example${i}::check();`), '}');
  fs.writeFileSync(file, chunks.join('\n'));
  const build = execute('rustc', ['--edition=2021', file, '-o', binary]);
  assert.equal(build.status, 0, build.stderr);
  const result = execute(binary, []);
  assert.equal(result.status, 0, result.stderr);
  const actual = result.stdout.trimEnd().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(actual.length, cases.length);
  for (const [i, source] of cases.entries()) {
    let expected;
    try {
      const { value, output } = run(source);
      expected = 'ok ' + format(value) + '\n' + output.join('\n');
    } catch (e) {
      if (!(e instanceof LanguageError)) throw e;
      expected = `error ${e.line}:${e.column} ${e.message}`;
    }
    assert.equal(actual[i], expected, source.slice(0, 250));
  }
}

native('native programs match all bundled scripts and documented Tavi examples', t => {
  const examples = fs.readdirSync(path.join(__dirname, 'examples')).filter(f => f.endsWith('.tavi'));
  const docs = ['README.md', 'AGENTS.md', 'CONTRIBUTING.md',
    ...fs.readdirSync(path.join(__dirname, 'docs')).filter(f => f.endsWith('.md')).map(f => 'docs/' + f)];
  const programs = docs.flatMap(file => Array.from(read(file).matchAll(/^```tavi\r?\n([\s\S]*?)\r?\n```/gm), m => m[1]));
  assert(programs.length && examples.length);
  t.diagnostic(`${examples.length} files and ${programs.length} documentation examples`);
  compare(t, [...examples.map(f => read('examples/' + f)), ...programs]);
});

native('native calls, branches, Unicode and numeric fast paths preserve results and errors', t => {
  const programs = [
    '', 'show false; 42', 'fn f(x) = bad(x)', 'show [[], [true, "hi"], [], "x" + "y"]',
    'let it = 12; fn f() = it; show 1..3 |> map(f() + it)',
    'fn f(x) = x + value; let value = 2; f(8)',
    'fn even(n) = if n == 0 then true else odd(n - 1)\nfn odd(n) = if n == 0 then false else even(n - 1)\nshow 0..10 |> keep(even(it))',
    'fn eq(x) = x == x; show eq([1, 2])',
    'fn f(it, index, acc) = map(it, index + it + acc) + [index, acc]; f(2..4, 20, 7)',
    'show 1..5 |> map(if it < 3 then [it] else [true, it])',
    'show [true or missing, false and unknown(1), if true then 7 else (1 / 0)]',
    'show [map([], missing), keep([], 1 / 0), scan([], 0, missing), fold([], 4, missing)]',
    'show steps([[1, 2], [4]] |> map(steps(it |> sum |> text)) |> map(it[2]) |> join("#"))',
    'let rows = [[1,2], [], [4]]; show rows |> scan(2, (it |> fold(acc, acc + it + index)) + index)',
    'show 1..4 |> scan(0, if it == 1 then "a" else acc + "b")',
    'show [2..4, [1] + [true, "x"], min([1,2]), max([1,3]), len(3..1), sum([])]',
    'show steps(8..1 |> keep(it % 2 == 0) |> sort |> reverse |> drop(1) |> take(2) |> sum)',
    'show [1e-7, 1e-6, -0, 1e21, 1e20, 5e-324, .5, -7 % 3, 5.5 % 1.5, 1e20 % 3, 8 % -3]',
    'show [round(-1.5), round(-.1), floor(-.4), abs(-3), sqrt(9), ceil(.4), cos(0), sin(0)]',
    'let a = "A🌕é"; show [a[1], len(a), lower(a), upper("Straße"), a, join([1, true, [3, "q"]], ", ")]',
    'show ["a\\nb\\tc\\\\d", "\0", "é🌕", "{}", "\\"; panic!(\\"unexpected\\"); //"]',
    'fn f(x) = g(x)\nf(1)\nfn g(x) = x', 'fn f() = it\n1..3 |> map(f())',
    'fn f(x) = x\nf(1/0, 2)', 'show 1\nshow missing', 'missing(1/0)', '1/0 |> missing',
    'let a = a', 'let x = 1; let x = 1/0', 'let pi = 7', 'fn sum(x) = x', 'let x = 1; x()',
    '1 and false', 'false or 0', 'not 0', 'if 1 then 2 else 3', '3 + "a"', '[] + 2', '"a" + 2',
    'false < true', '-"s"', '1 / 0', '2 % 0', 'sqrt(-1)', '1e308 * 100', 'min([])', 'max([])',
    'sort([1, "x"])', 'join([1], 0)', 'upper(4)', 'take([1], -1)', '1.5..3', '3[0]', '[1][.5]',
    '"🌕"[1]', '[][0]', '1..3 |> keep(it + 1)', 'fold(1, missing, it)', 'scan([], 1/0, it)',
    'steps(1/0)', '[1] |> steps', 'steps(1..3 |> map(1/(it-2)))',
  ];
  t.diagnostic(`${programs.length} language cases`);
  compare(t, programs);
});

native('native runtime enforces budgets, nesting, output limits and lazy error order', t => {
  const budget = n => `let orders = 1..10000
let totals = 1..198 |> map(sum(orders))
let last = 1..${n}
sum(totals) + sum(last)`;
  compare(t, [
    'fn loop(x) = loop(x+1)\nloop(0)', '1..10001', '(1..10000) + [1]', '1..100 |> map(1..1000)',
    '1..65 |> fold(0, [acc])', '"' + 'x'.repeat(65537) + '"',
    'let s = "' + 'x'.repeat(50000) + '"\n' + 'show s\n'.repeat(4),
    '[' + '0,'.repeat(10001) + ']', 'show ' + '1 + '.repeat(400) + '1',
    'if false then ' + '1 + '.repeat(400) + '1 else 42', budget(4495), budget(4496)
  ]);
});
