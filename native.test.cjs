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

test('native fusion requires an exact reduction with unobservable intermediates', () => {
  const marker = '// Fused integer pipeline';
  for (const program of [
    read('examples/squares.tavi'),
    'fn adjustment(x) = if x >= 9 then floor(x / 2) else x\nshow 1..9 |> map(adjustment(it)) |> sum',
    'let high = 8; 1..high |> keep(index < 4) |> len',
    'show 4..-1 |> map(it - 2) |> scan(3, acc + it) |> sum',
    'show 0..8 |> sort |> reverse |> take(2) |> sum'
  ]) assert(emitRust(program).includes(marker), program);
  for (const program of [
    'steps(1..10 |> keep(it > 4) |> sum)', '1..3 |> map(it / 3) |> sum',
    '1..5 |> map(it * 9007199254740991) |> sum',
    '1..2 |> map(9007199254740991) |> sum',
    '1..3 |> map(it % index) |> sum', '1..3 |> map(unknown(it)) |> sum',
    '1..3 |> map(early(it)) |> sum; fn early(x) = x',
    'fn rec(x) = rec(x)\n1..3 |> map(rec(it)) |> sum',
    '1..2 |> map(it * .5) |> sum', '1..4 |> keep(1) |> sum',
    '1..7 |> map(true) |> len', '0..9 |> sort |> take(-1) |> sum'
  ]) assert(!emitRust(program).includes(marker), program);
});

test('constant-time series and bounded selection require the right proofs', () => {
  const series = source => emitRust(source).includes('// Exact polynomial series');
  assert(series('let n = 6; 2..n |> keep(it % 3 == 0) |> map(it * index + 4) |> sum'));
  assert(!series('1..20 |> map(it * it * it) |> sum'));
  assert(!series('1..20 |> keep(it % 3 == 1) |> sum'));
  assert(!series('1..20 |> keep(index % 3 == 0) |> sum'));
  assert(!series('1..20 |> map(it % 3) |> sum'));
  assert(!series('1..20 |> map(it + 1) |> keep(it % 3 == 0) |> sum'));
  const sorted = ' |> sort |> take(2) |> sum';
  assert.match(emitRust('1..40 |> map(it % 7 - 2)' + sorted), /bins\[/);
  assert.match(emitRust('1..40 |> map(it * 300)' + sorted), /select_nth_unstable/);
});

native('exact series and bounded selection handle empty, signed and repeated values', t => {
  const cases = [
    'let high = 10000; show 1..high |> keep(it % 2 == 0) |> map(it * it) |> sum',
    'show 7..-37 |> keep(it % 5 == 0) |> map((it + index) * (index - 4)) |> sum',
    'show -19..-3 |> keep(it % 4 == 0) |> map(-it * it + 2 * index) |> sum',
    'show -4..19 |> keep(it % 3 == 0) |> len',
    'show -9007199254740991..-9007199254740991 |> map(-it) |> sum',
    'show 1..10000 |> map(-5) |> sort |> reverse |> take(9999) |> sum',
    'show 1..12 |> keep(it > 19) |> map(it % 6) |> sort |> drop(3) |> sum',
    'show 1..7 |> map(it * 300) |> sort |> reverse |> drop(2) |> sum'
  ];
  for (const end of [1, 3, 6, 9, 41]) {
    cases.push(`let end = ${end}; show 1..end |> keep(it % 3 == 0) |> map(index * it - 3) |> sum`);
  }
  compare(t, cases);
});

native('integer reductions preserve order, indices, calls, precision and checked fallbacks', t => {
  const cases = [
    'show 16..-4 |> keep(it % 3 != 0) |> map(it * index) |> sum',
    'show 1..24 |> keep(index % 3 == 0) |> keep(index >= 2) |> len',
    'show 1..11 |> keep(it > 20) |> scan(1, acc + it) |> sum',
    'show 15..1 |> keep(it >= 3) |> scan(-1, it + acc) |> sum',
    'show -6..3 |> scan(5, it + acc) |> scan(42, acc + it) |> sum',
    'show 0..16 |> keep(it % 2 == 0) |> scan(13, acc + it) |> keep(index > 2) |> sum',
    'show 1..19 |> scan(0, acc + it) |> map(floor(it / 3)) |> sum',
    'show -2147483648..-2147483646 |> map(it % -1) |> sum',
    'show 2147483646..2147483647 |> map(it + 1) |> sum',
    'fn half(n) = floor(n / 2)\nfn adjust(x) = if x > 3 then half(x + 2) else 7\nshow 2..12 |> map(adjust(it)) |> sum',
    'fn cost(x,y) = x * x + y * y < 200\nshow 1..18 |> keep(cost(it, index)) |> len',
    'show 0..10 |> map(4294967296 + it) |> map(it % 4294967297) |> sum',
    'show 4294967294..4294967295 |> map(it % 41) |> sum',
    'show 9007199254740991..9007199254740989 |> map(it % 11) |> sum',
    'show -9007199254740991..-9007199254740989 |> map(it % 3) |> sum',
    'let hi = 3; show 6..hi |> map(it * it) |> sum',
    'let hi = 20000; show 0..hi |> map(it) |> sum',
    'let hi = 4.5; show 0..hi |> map(it) |> sum',
    'show 1..4 |> map(1/(it-4)) |> map(1/(it-1)) |> sum',
    'show 1..3 |> map(it % index) |> sum', 'show 1..10 |> keep(false) |> sum',
    '1..3 |> map(early(it)) |> sum; fn early(x) = x',
    'show 1..3 |> map(9007199254740991 + it) |> sum',
    'show 1..3 |> map(it * .5) |> sum', 'show 1..6 |> map(1e308 * it) |> len',
    'show steps(1..4 |> map(it + index) |> sum)',
    'let total = 0..5 |> map(it + 1) |> sum; show total + total'
  ];
  for (const order of ['sort', 'sort |> reverse']) {
    for (const slice of ['take','drop']) {
      for (const n of [0, 5, 50]) {
        cases.push(`show 1..19 |> map(it * 3 % 8 - 1) |> ${order} |> ${slice}(${n}) |> sum`);
      }
    }
  }
  compare(t, cases);
});

const cycle = end => `let end = ${end}
show 1..end |> map(it * 5 % 23) |> sum`;

test('native range shortcuts require an independent, exact sequence', () => {
  const rust = emitRust(cycle(65));
  assert.match(rust, /\/\/ Affine prefix sum/);
  assert.match(rust, /\/\/ Modular induction variables/);
  for (const source of [
    'let end = 65; 1..end |> map(if it < 9 then it % 7 else 0) |> sum',
    'let end = 65; 1..end |> scan(1, acc + it) |> map(it % 7) |> sum',
    'let end = 65; 1..end |> map(it % index) |> sum'
  ]) assert(!emitRust(source).includes('// Modular induction variables'), source);
});

native('native range sums cross branch, remainder and block boundaries', t => {
  const programs = [
    ...[0, 3, 4, 5, 31, 32, 33, 63, 64, 65, 2.5, 10001].map(cycle),
    ...[5, 6, 9].map(n => `fn rate(x) = if x <= 8 then (if x < 6 then 4 * x else 24) else 0
let end = ${n}
show 1..end |> map(rate(it)) |> sum`),
    'show -80..-10 |> map(it * 5 % 23) |> sum',
    'show 99..1 |> map(it % 11 - index % 7) |> sum',
    'show 1..65 |> map((it * 65003 + 97001) % 100003) |> sum',
    'show 1..99 |> map(if it % 5 < 3 then it % 11 else it % 7) |> sum',
    'show 1..10000 |> keep(it * 5 % 23 >= 0) |> len',
    'show 1..97 |> keep(it * 5 % 23 > 22) |> len',
    'let end = 9007199254740991; show 9007199254740958..end |> map(it % 17) |> sum',
    'show 1..65 |> map(it % (33 - it)) |> map(1 / (it - 1)) |> sum'
  ];
  // The first two statements leave 9,198 units. The padding range costs
  // 4 + its length and cycle costs 8 + 8 per item. Check one unit short too.
  for (const n of [4, 33]) {
    const fill = extra => `let batch = 1..10000
1..198 |> map(sum(batch))
1..${9186 - 8 * n + extra}
${cycle(n)}`;
    assert.doesNotThrow(() => run(fill(0)));
    assert.throws(() => run(fill(1)), /Execution limit reached/);
    programs.push(fill(0), fill(1));
  }
  compare(t, programs);
});

native('short numeric rows preserve order, scope, shape changes and errors', t => {
  const programs = [
    'show 5..1 |> map([index, it]) |> keep(it[1] % 2 == 1) |> join(" / ")',
    'show 1..4 |> map([it, 9 - it, -it]) |> map([min(it), max(it), it[index % 3]])',
    'show steps(3..1 |> scan([1, 2], [acc[1], acc[0] + it]) |> map(it[1]))',
    'show [] |> scan([0], [acc[0] + it]) |> map(it[1])',
    'show 1..3 |> scan([0], [acc[0] + it, index]) |> map(it[1])',
    'show 1..3 |> scan([0, 1], if index == 1 then it else [it, acc])',
    'show 1..3 |> scan([1, 2], [acc[1]]) |> map(it[0])',
    'let it = 20; fn base() = it; fn add(it) = base() + it; show 1..4 |> map([add(index), it])',
    'fn f(x) = g(x + 1); fn g(x) = 2 * x; show 1..3 |> map([f(it), g(index)])',
    'fn f(x) = g(x); show 1..3 |> map([f(it)]); fn g(x) = x',
    'show 1..3 |> map([it, 1 / (it - 3)]) |> map(it[2])',
    'show 1..3 |> map([1 / (it - 3), 1 / (it - 1)])',
    'show 1..3 |> map([it, index]) |> map(it[1.5])'
  ];
  // Exercise every supported row width and the first wider list.
  for (let width = 1; width <= 9; width++) {
    const columns = Array.from({ length: width }, (_, i) => i);
    const next = columns.map(i => `acc[${i}] + it * ${i + 1}`);
    programs.push(`show 1..4 |> scan([${columns}], [${next}]) |> map(it[${width - 1}] + index)`);
  }
  compare(t, programs);
});

native('periodic reductions handle nonzero seeds, partial cycles and shared factors', t => {
  const ramp = '1..end |> map((it + 1) * 5 % 13)';
  const scores = ramp + ' |> sort |> reverse |> take(8) |> sum';
  const running = ramp + ' |> map(1 + it) |> scan(12, acc + it) |> map(floor(it / 5) + index) |> sum';
  assert.match(emitRust('let end = 78; ' + running), /Periodic scan offsets/);
  assert.match(emitRust('let end = 78; ' + scores), /Uniform score cycles/);
  for (const pipeline of [
    '1..104 |> map(it * 6 % 12)', '1..101 |> keep(it != 3) |> map(it % 13)',
    '1..119 |> map(it * it % 13)'
  ]) assert(!emitRust(pipeline + ' |> sort |> drop(5) |> sum').includes('Uniform score cycles'));
  const cases = [];
  for (const n of [1, 12, 13, 14, 26, 40, 1000]) {
    for (const expr of [scores, running]) cases.push(`let end = ${n}; show ${expr}`);
  }
  compare(t, cases.concat([
    'show 1..131 |> map(it * 6 % 12 - 2) |> scan(5, it + acc) |> sum',
    'show 1..79 |> map(it * 12 % 6) |> scan(1, acc + it) |> sum',
    'show 1..57 |> map(7 - it % 11) |> scan(4000000000, it + acc) |> sum',
    'show 1..104 |> map(it * 6 % 12) |> sort |> drop(5) |> sum',
    'show 78..1 |> map(index * 3 % 8) |> sort |> reverse |> drop(19) |> sum',
    'show 1..99 |> map(it * 3 % 13) |> scan(1, acc + it) |> map(it + index) |> sum'
  ]));
});

native('numeric buffers remain immutable across aliases, calls and scans', t => {
  const formula = '1..97 |> map(floor(it * 7 / 11))';
  assert.match(emitRust(formula), /u32\) >> \d+\) as Int/);
  assert(!emitRust('1..3 |> map(-(it - 1))').includes('Some(values)'));
  compare(t, [
    'let xs = 1..11; let alias = xs; show reverse(alias); show xs; show xs[8]',
    'let rows = 1..17 |> map([index, it]); let xs = if true then rows else rows; show xs[9]; show rows[0]',
    'fn order(xs) = [sort(xs), xs]; let a = 14..3; show order(a); show a',
    'let ys = 1..100 |> map(it + index); show 1..100 |> map(ys[100-it]) |> sum',
    'fn lookup(i) = points[i]; let points = 1..15 |> map(it * 5); show lookup(8)',
    'fn pick(xs, i) = xs[i]; let points = 1..15 |> map([index, it]); show pick(points, 10)',
    'let xs = ' + formula + '; show xs |> scan(0, acc + it); show xs |> join("🚀")',
    'show ' + formula + ' |> scan([1, 0], [acc[0] + it, index])',
    'show ' + formula + ' |> fold(0, acc + it)',
    'show 1..4 |> map(it * 2) |> fold(0, acc + it, 1)',
    'show 1..10 |> map(it * 7) |> map(floor(it * 4000001 / 7000003))',
    'show steps(1..10 |> map(it * 5) |> scan(1, acc + it))'
  ]);
});

native('fused and checked stages charge identical work, even at the last available unit', t => {
  const cases = [
    '1..65 |> map(it * 17 % 31) |> map(if it < 7 then -3 else floor(it * 7 / 15))',
    '1..17 |> keep(it % 3 != 0) |> map(index * it) |> sum',
    '1..17 |> keep(it % 3 == 0) |> map(index * it) |> sum',
    '1..2 |> keep(it % 3 == 0) |> len',
    '1..15 |> keep(it % 3 == 0) |> len',
    '1..17 |> map(index * it - 4) |> sum',
    '1..17 |> keep(it != 9) |> map(it % 4 - 3) |> sort |> drop(2) |> sum',
    '1..20 |> map(if it < 5 then 2 else floor(it / 2)) |> sum',
    '0..11 |> scan(7, acc + it) |> map(it % 7) |> sum',
    '0..23 |> keep(it > 2) |> keep(index % 2 == 1) |> len',
    '6..1 |> sort |> reverse |> take(3) |> sum',
    '1..17 |> sort |> drop(99) |> len'
  ];
  const marker = '// Compiled Tavi program\n';
  const support = emitRust('', { library: true }).split(marker)[0];
  const parts = [support];
  for (const [i, source] of cases.entries()) {
    // Wrapping a pipeline in a selected branch forces checked execution.
    // The if expression and its test account for two additional entries.
    for (const [mode, program] of [['fast',source],['slow','if true then (' + source + ') else 0']]) {
      const rust = emitRust('let x = ' + program + '\nx', { library: true }).split(marker)[1];
      assert.equal(rust.includes('// Fused integer pipeline'), mode === 'fast');
      const instrumented = rust.replace('fn tavi_run()', 'pub(super) fn check(budget: usize)')
        .replace('let rt = &mut Runtime::new();','let rt = &mut Runtime::new(); rt.left = budget;')
        .replace('std::mem::take(&mut rt.output)', 'vec![rt.left.to_string()]');
      parts.push(`mod ${mode}${i} { use super::*; ${instrumented} }`);
    }
  }
  parts.push('fn main() {');
  for (const i of cases.keys()) {
    parts.push(`let expected = slow${i}::check(2_000_002).unwrap();
      assert_eq!(fast${i}::check(2_000_000).unwrap(), expected);
      let cost = 2_000_000 - expected.1[0].parse::<usize>().unwrap();
      assert_eq!(fast${i}::check(cost).unwrap().1[0], "0");
      assert!(fast${i}::check(cost - 1).is_err());`);
  }
  parts.push('}');
  const dir = scratch(t);
  const src = path.join(dir,'budget.rs'), exe = path.join(dir,'budget.exe');
  fs.writeFileSync(src,parts.join('\n'));
  const build = execute('rustc',['--edition=2021',src,'-o',exe]);
  assert.equal(build.status,0,build.stderr);
  const result = execute(exe,[]);
  assert.equal(result.status,0,result.stderr);
});

const dataCases = [
  'show {z: "last", a: 1, empty: {}, b: [true, null]}',
  'show {x: 2, y: {x: -1}}.y.x',
  'show {"": true, "if": false}[""]',
  'show {ifx: 1, "two words": 2}["two words"]',
  'show {a: 1, b: [null, {x: 2}]} == {b: [null, {x: 2}], a: 1}',
  'show {a: 1} == {b: 1}',
  'show {} != []; show {} != null; show null == null',
  'show [null, false, 0, "null"] |> join(",")',
  'let original = {"__proto__": 17, constructor: "C"}; let next = original |> put("__proto__", 18); show [original, next, next.__proto__]',
  'let d = {} |> put("toString", true) |> put("owner", null); show [d, has(d, "constructor"), has(d, "owner"), len(d)]',
  'let d = {"🌕": 1, "\ue001": 2, "10": 3, "2": 4, "": 5}; show keys(d); show d',
  'let inventory = ["pear", "lime", "pear"] |> fold({}, put(acc, it, if has(acc, it) then acc[it] + 1 else 1)); show inventory',
  'record Empty(); let blanks: [Empty] = [Empty(), {}]; show blanks',
  'record Player(hp: Number, name: Text); let team: [Player] = [Player(10, "Ada"), {name: "Bob", hp: 51}]; fn hit(p: Player, amt: Number) = put(p, "hp", p.hp - amt); show team |> map(hit(it, 5))',
  'record Z(x: Number); record A(items: [Z], loaded: Bool); let r: A = A([Z(1), Z(2)], true); show r.items |> map(it.x)',
  'record X(n: Null); let xs: [[X]] = [[X(null)], []]; show xs',
  'fn length(a: List) = len(a); show [length([1, 2, 3]), length(1..10)]',
  'fn valid(a, b: Number) = a + b; show 1..5 |> map(valid(index, it)) |> sum',
  'let xs: [Number] = 1..20; let ys: List = xs; show [xs[2], ys[3]]',
  'let xs: List = 1..3 |> map([it, it]); let ys: List = xs; show [xs[0], ys[2]]',
  'let r: Record = {x: null}; let a: Null = r.x; show a',
  'record Vec(x: Number, y: Number); show steps(1..3 |> map(Vec(it, index)) |> map(it.y))',
  'fn record(a) = a + 1; show record(4)',
  'fn reject(a: Bool) = 1 / 0; show reject(1)',
  'fn typed(x: Text) = 1; show 1..4 |> map(typed(it)) |> sum',
  'record P(x: Number); let p: P = {x: 1, y: 1}',
  'record P(x: Number); let bad: [P] = [{x: 1}, {y: 2}]',
  'record P(x: Number); show P("oops")',
  'record P(x: Number); let bad: P = put(P(1), "x", false)',
  'let xs: [[Number]] = [[1], [true]]',
  'let a: Record = null',
  'show if null then "ok" else "no"',
  'show null + 1',
  'show 1..12 |> map(it * null) |> sum',
  'show {x: 1}.missing',
  'show {}["quoted \\"key\\""]',
  'show {}[0]',
  'show put([], "key", true)',
  'show has(3, 0)',
  'show {x: 1 / 0, y: missing}',
  'show {x: 1} |> put("y")',
  'show 1..65 |> fold({}, {nested: acc})',
  'show 1..65 |> fold(null, if it % 2 == 0 then {v: acc} else [acc])',
  'show 1..20 |> fold({n: 1}, {a: acc, b: acc})',
  'let xs = 1..2000; fn read(items: [Number]) = 1; show 1..1100 |> map(read(xs))',
  'show 1..100 |> map({x: it, y: it * it}) |> keep(it.y < 20) |> map(it.x)',
];

test('records, typed fields, collections and null agree across JavaScript engines', () => {
  const snapshot = (source, engine) => {
    try { return run(source, { engine, trace: true }); }
    catch (e) {
      assert(e instanceof LanguageError);
      return { message: e.message, line: e.line, column: e.column };
    }
  };
  for (const source of dataCases) {
    assert.deepEqual(snapshot(source, 'bytecode'), snapshot(source, 'tree'), source);
  }
  assert.deepEqual(run(dataCases[0]).output, ['{"a": 1, "b": [true, null], "empty": {}, "z": "last"}']);
  assert.deepEqual(run(dataCases[9]).output, ['[{"owner": null, "toString": true}, false, true, 2]']);
  assert.deepEqual(run(dataCases[11]).output, ['{"lime": 1, "pear": 2}']);
  assert.throws(() => run('record Part(cost: Number); Part(false)'), /Expected Number for "cost"/);
  assert.throws(() => run('let xs: [Text] = ["Tavi", 1]'), /Expected \[Text\]/);
  assert.throws(() => run('let v: User = {}'), /Unknown type "User"/);
  assert.throws(() => run('show {x: 2, "x": 1}'), /Duplicate field/);
  assert.throws(() => run('record A(x: Text, x: Bool)'), /Duplicate parameter/);
  assert.throws(() => run('record B(noType)'), /Expected a type annotation/);
  assert.throws(() => run('record Text(x: Number)'), /already defined/);
  assert.throws(() => run('show {"a": 2}["no"]'), /Missing field "no"/);
  assert.throws(() => run('show {word: 2}[0]'), /Expected text/);
  assert.throws(() => run('show if null then 1 else 0'), /Expected true or false/);
  assert.throws(() => run('let x: ' + '['.repeat(65) + 'Text' + ']'.repeat(65) + ' = []'), /nested too deeply/);
});

test('host data is copied, bounded and safe for arbitrary record keys', () => {
  const { createRuntime } = require('./tavi.cjs');
  const rt = createRuntime();
  const loc = { line: 7, column: 8 };
  const host = JSON.parse('{"__proto__":null,"children":[{"name":"Kai"}]}');
  const data = rt.fromJS(loc, host);
  host.children[0].name = 'New';
  assert.equal(Object.getPrototypeOf(data), null);
  assert(Object.isFrozen(data));
  assert.equal(data.__proto__, null);
  assert.equal(data.children[0].name, 'Kai');
  assert.equal(JSON.stringify(data), '{"__proto__":null,"children":[{"name":"Kai"}]}');
  const cyclic = {}; cyclic.v = cyclic;
  for (const value of [cyclic, new Date(), new Array(1), undefined, Infinity, 123n, 'a'.repeat(65537),
    { get invalid() { throw new Error('Should never run.'); } }, Array(10001).fill(1)]) {
    assert.throws(() => rt.fromJS(loc, value), e => e instanceof LanguageError && e.line === 7 && e.column === 8);
  }
});

native('records, checks, null, dynamic keys and nested limits match native execution', t => {
  compare(t, dataCases);
});
