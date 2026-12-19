'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { run, prepare, LanguageError } = require('./tavi.cjs');

test('prepared scripts reuse syntax with independent data, output, and tracing', () => {
  const source = 'let xs = 1..4 |> map(it * 2)\nshow xs';
  const execute = prepare(source);
  const first = execute({ trace: true });
  assert.deepEqual(first, run(source, { trace: true }));
  first.shown[0][0] = 9000;
  first.trace[0].input[0] = 2000;
  first.output.push('external');
  assert.deepEqual(execute(), run(source));
  assert.deepEqual(execute({ trace: true }), run(source, { trace: true }));
});

test('prepare separates syntax errors from repeatable execution errors', () => {
  assert.throws(() => prepare('show [1'), LanguageError);
  assert.throws(() => prepare(' '.repeat(100001)), LanguageError);
  const fail = prepare('let x = 0\nshow 1 / x');
  for (let i = 0; i < 2; i++) {
    assert.throws(fail, e => e instanceof LanguageError && e.line === 2 && /zero/.test(e.message));
  }
});

function rejects(source, line = 1) {
  assert.throws(() => run(source), error => {
    assert.equal(error.name, 'LanguageError');
    assert.equal(error.line, line);
    assert.ok(Number.isInteger(error.column) && error.column >= 1);
    assert.ok(error.message.trim());
    return true;
  }, source);
}

test('only show prints, and the final expression returns a value', () => {
  const result = run(`# A comment
let cost = 2.5; show "Total #1"  # Inline comment
show cost * 4
3 + 2 * (cost - 1)`);
  assert.deepEqual(result.output, ['Total #1', '10']);
  assert.equal(result.value, 6);
});

test('bindings are immutable and each run starts fresh', () => {
  rejects('let x = 1\nlet x = 2', 2);
  run('let x = 3');
  rejects('show x');
});

test('lists support zero-based indexing and structural equality', () => {
  assert.deepEqual(run(`let xs = [[1, 2], [3, 4]]
show xs[1]
show xs[0][1]
show xs == [[1, 2], [3, 4]]
show xs != [[1, 2], [4, 3]]`).output, ['[3, 4]', '2', 'true', 'true']);
});

test('and, or, and if skip unused expressions', () => {
  assert.deepEqual(run(`show false and (1 / 0 == 0)
show true or (1 / 0 == 0)
show if not false then 'yes' else 1 / 0`).output, ['false', 'true', 'yes']);
});

test('functions can call themselves and other functions', () => {
  assert.equal(run(`fn twice(n) = n * 2
fn fact(n) = if n <= 1 then 1 else n * fact(n - 1)
twice(fact(5))`).value, 240);
});

test('ranges include both endpoints in either direction', () => {
  assert.deepEqual(run('1..3').value, [1, 2, 3]);
  assert.deepEqual(run('3..1').value, [3, 2, 1]);
  assert.deepEqual(run('3..3').value, [3]);
});

test('a multiline pipeline traces each stage only when requested', () => {
  const source = `1..4
  |> keep(it % 2 == 0)
  |> map(it * 2)
  |> sum`;
  const result = run(source, { trace: true });
  assert.equal(result.value, 12);
  assert.deepEqual(result.trace.map(({ line, name, input, output }) =>
    [line, name, input, output]), [
    [2, 'keep', [1, 2, 3, 4], [2, 4]],
    [3, 'map', [2, 4], [4, 8]],
    [4, 'sum', [4, 8], 12],
  ]);
  assert.deepEqual(run(source).trace, []);
});

test('map exposes zero-based index and fold starts with the seed', () => {
  assert.deepEqual(run('3..1 |> map(index)').value, [0, 1, 2]);
  assert.equal(run('1..4 |> fold(0, acc + it)').value, 10);
  assert.equal(run('[] |> fold(7, acc + it)').value, 7);
});

test('pipes insert the incoming value before explicit arguments', () => {
  assert.equal(run('fn sub(a, b) = a - b\n10 |> sub(3)').value, 7);
  assert.equal(run('["one", "two"] |> join(", ")').value, 'one, two');
});

test('invalid syntax and unknown names report source positions', () => {
  rejects('show 1\nlet = 2', 2);
  rejects('show "unfinished');
  rejects('show [1, 2');
  rejects('let x = 2\nshow missing', 2);
});

test('invalid types, bounds, arithmetic, and arity are errors', () => {
  rejects('3 - "1"');
  rejects('[1, 2][2]');
  rejects('1 / 0');
  rejects('fn twice(n) = n * 2\ntwice()', 2);
});

test('oversized ranges and runaway recursion produce language errors', () => {
  rejects('1..1000000');
  rejects('fn loop(n) = loop(n + 1)\nloop(0)');
});

test('steps captures only the outer pipeline, even with tracing enabled', () => {
  const source = 'steps([[1, 2], [3, 4]] |> map(it |> sum) |> sum)';
  const expected = [[[1, 2], [3, 4]], [3, 7], 10];
  assert.deepEqual(run(source).value, expected);
  const result = run(source, { trace: true });
  assert.deepEqual(result.value, expected);
  assert.deepEqual(result.trace.map(s => s.name), ['sum', 'sum', 'map', 'sum']);
  rejects('steps(42)');
});

test('scan emits each updated accumulator and excludes the seed', () => {
  assert.deepEqual(run('[4, -7, 2] |> scan(10, acc + it)').value, [14, 7, 9]);
  assert.deepEqual(run('scan([], 10, acc + it)').value, []);
});

test('inner transforms do not overwrite outer item and index bindings', () => {
  const source = '[[1, 2], [4, 5]] |> map((it |> map(it + index)) + [it[0], index])';
  assert.deepEqual(run(source).value, [[1, 3, 1, 0], [4, 6, 4, 1]]);
});

test('text indexing and length count Unicode code points', () => {
  assert.deepEqual(run('let s = "A🌕é"\n[len(s), s[1], upper(s[2])]').value, [3, '🌕', 'É']);
  rejects('"🌕"[1]');
});

test('math respects precedence and rejects nonfinite results', () => {
  assert.equal(run('sqrt(81) + -2 * 1.5e1 / 3').value, -1);
  assert.equal(run('round(cos(pi))').value, -1);
  for (const source of ['1 % 0', 'sqrt(-1)', '1e308 * 100', 'min([])']) rejects(source);
});

test('a truncated trace does not truncate execution', () => {
  const result = run('1..205 |> map([it] |> sum) |> sum', { trace: true });
  assert.equal(result.traceTruncated, true);
  assert.equal(result.trace.length, 200);
  assert.equal(result.value, 21115);
  const command = cli(['--trace', '-e', '1..205 |> map([it] |> sum) |> sum']);
  assert.match(command.stderr, /first 200 stages/);
  assert.equal(command.stdout.trim(), '21115');
});

test('stage labels preserve nested calls and quoted punctuation', () => {
  const source = 'show steps(\r\n  1..3 |> map(it |> text) |> join("#|>")\r\n)';
  const result = run(source, { trace: true });
  assert.deepEqual(result.trace.map(s => s.label), ['text', 'text', 'text', 'map(it |> text)', 'join("#|>")']);
  assert.equal(result.value.at(-1), '1#|>2#|>3');
});

function cli(args, input = '') {
  const result = spawnSync(process.execPath, ['cli.cjs', ...args], {
    cwd: __dirname, encoding: 'utf8', input,
  });
  if (result.error) throw result.error;
  return result;
}

test('CLI separates results, traces, and located errors', () => {
  const expression = cli(['--trace', '-e', '1..3 |> sum']);
  assert.equal(expression.status, 0);
  assert.equal(expression.stdout.trim(), '6');
  assert.match(expression.stderr, /\|> sum/);
  const script = cli(['-'], 'show "Printed"\n42');
  assert.equal(script.status, 0);
  assert.equal(script.stdout.trim(), 'Printed');
  const invalid = cli(['-'], 'let n = 1\nshow missing');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /<stdin>:2:6:/);
  assert.match(invalid.stderr, /\^/);
});

test('the bundled examples run as scripts', () => {
  const expected = {
    balance: '[20, 35, 23, -7, -17, -5, 30, 25]',
    factorial: '720',
    hello: 'Hello, world!',
    history: '[1, 2, 3, 4, 5, 6]\n[4, 5, 6]\n[8, 10, 12]\n30',
    squares: '220',
    words: 'Welcome, KAI + MIA + NOA!',
    'level-up': '[1, 2, 2, 3]',
    'load-times': '[330, 410]\nSlow loads: 2',
    ridgeline: null,
  };
  for (const [name, output] of Object.entries(expected)) {
    const result = cli(['examples/' + name + '.tavi']);
    assert.equal(result.status, 0, name + ': ' + result.stderr);
    if (name === 'ridgeline') {
      const heights = JSON.parse(result.stdout);
      assert.equal(heights.length, 40);
      assert.ok(heights.every(Number.isInteger));
    } else assert.equal(result.stdout.trim(), output, name);
  }
});
