'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { run, prepare, compile, LanguageError } = require('./tavi.cjs');

const tree = { engine: 'tree' };
const bytecode = { engine: 'bytecode' };

// Compare the entire public result, including each trace label and source position.
function agrees(source, trace = true) {
  const options = { trace };
  const expected = run(source, { ...tree, trace });
  const label = source.slice(0, 250);
  assert.deepEqual(run(source, { ...bytecode, trace }), expected, 'run: ' + label);
  assert.deepEqual(prepare(source, bytecode)(options), expected, 'prepare: ' + label);
  assert.deepEqual(compile(source)(options), expected, 'compile: ' + label);
  return expected;
}

function diagnostic(action) {
  try {
    action();
  } catch (error) {
    if (!(error instanceof LanguageError)) throw error;
    const { name, message, line, column } = error;
    return { name, message, line, column };
  }
  assert.fail('Expected a Tavi error');
}

function rejects(source, syntax = false) {
  const expected = diagnostic(() => run(source, { ...tree, trace: true }));
  const label = source.slice(0, 250);
  assert.deepEqual(diagnostic(() => run(source, { ...bytecode, trace: true })), expected, label);
  for (const build of [() => prepare(source, bytecode), () => compile(source)]) {
    if (syntax) {
      assert.deepEqual(diagnostic(build), expected, label);
    } else {
      const execute = build(); // Runtime errors must not move to compilation.
      assert.deepEqual(diagnostic(execute), expected, label);
      assert.deepEqual(diagnostic(() => execute({ trace: true })), expected, label);
    }
  }
  return expected;
}

test('every bundled example agrees across engines and tracing modes', () => {
  const directory = path.join(__dirname, 'examples');
  const files = fs.readdirSync(directory).filter(file => file.endsWith('.tavi'));
  assert.ok(files.length > 0);
  for (const file of files) {
    const source = fs.readFileSync(path.join(directory, file), 'utf8');
    assert.deepEqual(agrees(source, false), run(source));
    assert.deepEqual(agrees(source), prepare(source, tree)({ trace: true }));
  }
});

test('compiled code can be inspected and rerun after host mutations', () => {
  const source = 'let xs = [[3], [4]]\nshow xs |> map(it + [index])';
  const execute = compile(source);
  const listing = execute.disassemble();
  assert.equal(typeof listing, 'string');
  assert.ok(listing.trim().length > 0);
  assert.notEqual(listing.trim(), source);
  const first = execute({ trace: true });
  first.value[0][0] = 900;
  first.trace[0].input[1].push(901);
  first.output.push('changed');
  assert.deepEqual(execute(), run(source, tree));
  assert.deepEqual(execute({ trace: true }), run(source, { ...tree, trace: true }));
  assert.equal(execute.disassemble(), listing);
});

test('empty programs, last statement kinds, primitive types and operators', () => {
  for (const source of [
    '', '# only a comment', 'show 12; let n = 3', 'show true; fn f() = 0',
    'let s = "A🌕é"; show [len(s), s[1], lower(upper(s)), text([s, false])]',
    'show [0, -0, -2.5e2, .5, -7 % 3, 5 / 2, 1 + 2 * 3, 1 - -2]',
    'show [3..1, -2..2, 2..2, [1] + [true, "z"], "a" + "b"]',
    '[[1, [2]] == [1, [2]], 1 != "1", 1 < 2, 2 <= 2, 4 > 3, 4 >= 5, not true]',
    'show [abs(-7), sqrt(9), round(-1.5), ceil(.4), floor(-.4), cos(pi), sin(pi)]',
    'let xs = [9, 2, 9, -5]; show [min(xs), max(xs), sum(xs), xs |> sort |> reverse |> drop(1) |> take(2), xs]',
    'show join([1, true, "ok", [1, 2]], " | "); show join([], "")',
  ]) agrees(source);
});

test('branches, empty transforms and unused functions skip invalid work', () => {
  agrees(`fn never(x) = unknown(x)
show [false and missing, true or (1 / 0), true and false, false or true]
show if true then 7 else (1..3 |> missing)
show if false then wrong() else 9
show [map([], missing), keep([], 1 / 0), scan([], 0, missing), fold([], 4, missing)]`);
});

test('function calls use parameters and globals, never caller locals', () => {
  agrees(`let it = 40
fn read() = it
fn add(it, offset) = it + offset + read()
fn nested(a) = a |> add(3)
show 1..3 |> map(nested(it))
show it`);
  agrees(`fn even(n) = if n == 0 then true else odd(n - 1)
fn odd(n) = if n == 0 then false else even(n - 1)
show 0..10 |> keep(even(it))`);
  agrees('fn f(x) = x + later; let later = 3; f(4)');
  rejects('fn f() = it\n1..3 |> map(f())');
  rejects('fn f(x) = g(x)\nf(1)\nfn g(x) = x');
});

test('nested transforms shadow and restore it, index and acc', () => {
  agrees(`let rows = [[1, 2], [], [4]]
show rows |> map((it |> map(it + index)) + [index, len(it)])
show rows |> scan(2, (it |> fold(acc, acc + it + index)) + index)
show rows |> fold(0, acc + sum(map(it, it + acc)))`);
  agrees('fn combine(it, index, acc) = map(it, index + it + acc) + [index, acc]\ncombine(2..4, 20, 7)');
});

test('steps and traces distinguish outer stages from nested pipelines', () => {
  const source = 'fn subtotal(row) = row |> sum\r\n' +
    'show steps([[1, 2], [4]]\r\n  |> map(steps(it |> subtotal |> text))\r\n  |> map(it[2]) |> join("#|>"))';
  agrees(source);
  agrees(source, false);
  assert.equal(agrees('1..199 |> map([it] |> sum)').traceTruncated, false);
  assert.equal(agrees('1..200 |> map([it] |> sum)').traceTruncated, true);
});

test('both compilers reject malformed syntax at the same location', () => {
  for (const source of [
    'show 1\r\nlet = 2', 'fn f(x, x) = x', 'show [1, 2', '1 | map(it)',
    'if true then 1', '1..3 |> ', '1e999', ' '.repeat(100001),
  ]) rejects(source, true);
});

test('runtime diagnostics preserve evaluation order, types and locations', () => {
  for (const source of [
    'show 1\nshow missing', 'fn f(x) = x\nf(1 / 0, 2)', 'missing(1 / 0)',
    '1 / 0 |> missing', '1..3 |> map(missing, 1)', 'let x = 1; let x = 1 / 0',
    'fn sum(x) = x', 'let pi = 4', 'let a = a', 'let x = 1; x()',
    '1 and false', 'false or 0', 'true and "x"', 'not 0', 'if 1 then 2 else 3',
    '3 + "x"', '"x" + 2', '[] + 2', 'false < true', '-"x"', '1 / 0', '2 % 0',
    'sqrt(-1)', '1e308 * 100', 'min([])', 'max([])', 'sort([1, "x"])',
    'join([1], 0)', 'upper(4)', 'take([1], -1)', '1.5..3', '3[0]', '[1][.5]',
    '"🌕"[1]', '[][0]', '1..3\n  |> keep(\n    it + 1\n  )',
    'map(1, missing)', 'fold(1, missing, it)', 'scan([], 1 / 0, it)',
    'steps(1 / 0)', '[1] |> steps', 'steps(1..3 |> map(1 / (it - 2)))',
  ]) rejects(source);
});

test('resource limits agree for nested values, calls, output, text and ranges', () => {
  rejects('fn loop(x) = loop(x + 1)\nloop(0)');
  rejects('1..10001');
  rejects('(1..10000) + [1]');
  rejects('1..100 |> map(1..1000)');
  rejects('1..65 |> fold(0, [acc])');
  rejects('"' + 'x'.repeat(65537) + '"');
  rejects('let s = "' + 'x'.repeat(50000) + '"\n' + 'show s\n'.repeat(4));
  rejects('1' + ' + 1'.repeat(300));
});

test('the last affordable batch succeeds on repeated runs and the next fails', () => {
  // 198 full batches of orders put this workload near the execution limit.
  const source = size => `let orders = 1..10000
let totals = 1..198 |> map(sum(orders))
let last = 1..${size}
sum(totals) + sum(last)`;
  const expected = agrees(source(4495), false);
  const execute = compile(source(4495));
  assert.deepEqual(execute(), expected);
  assert.deepEqual(execute(), expected);
  assert.match(rejects(source(4496)).message, /Execution limit/);
});

test('seeded combinations of arithmetic, branching, transforms and indexing agree', () => {
  let state = 0x7a71;
  function pick(xs) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return xs[Math.floor(state / 0x100000000 * xs.length)];
  }
  const terms = ['it', 'index', '-it', 'it + 3', 'it % 3', 'abs(it)', '[it, index][1]'];
  for (let i = 0; i < 80; i++) {
    const xs = pick(['-3..5', '4..0', '[]', '[0, 3, -2, 8]', '1..1']);
    const op = pick(['+', '-', '*']);
    const test = pick(['it > 1', 'index % 2 == 0', 'it < 3 and it != 0']);
    const body = `if ${test} then (${pick(terms)}) ${op} (${pick(terms)}) else ${pick(terms)}`;
    const tail = pick(['sum', 'scan(1, acc + it)', 'fold(4, acc - it)', 'sort |> reverse', 'keep(it >= 0)']);
    agrees(`show steps(${xs} |> map(${body}) |> ${tail})`, i % 2 === 0);
  }
});

test('bytecode exposes actual instruction addresses and positioned operations', () => {
  const listing = compile('show 1..3 |> map(it * 2) |> sum').disassemble();
  assert.match(listing, /1:11\s+ITERATE\s+10/);
  assert.match(listing, /1:21\s+MUL/);
  assert.match(listing, /1:11\s+NEXT\s+6/);
  assert.match(listing, /HALT/);
  assert.throws(() => prepare('1', { engine: 'jit' }), TypeError);
});

test('excessive static depth in an unvisited branch stays lazy', () => {
  agrees('if false then ' + '1 + '.repeat(4000) + '1 else 42');
  rejects('show ' + '1 + '.repeat(4000) + '1');
  rejects('fn grow(n) = if n == 0 then 1 else 1 + grow(n - 1)\ngrow(500)');
});
