'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { compile } = require('./tavi.cjs');

function cli(args, input = '') {
  const result = spawnSync(process.execPath, ['cli.cjs', ...args], {
    cwd: __dirname, encoding: 'utf8', input, timeout: 10000
  });
  if (result.error) throw result.error;
  return result;
}

test('CLI help names both engines, the default and disassembly', () => {
  const { status, stdout } = cli(['--help']);
  assert.equal(status, 0);
  assert.match(stdout, /--engine.*bytecode.*default: tree/);
  assert.match(stdout, /--disassemble/);
  assert.equal(cli(['--version']).stdout.trim(), require('./package.json').version);
});

for (const engine of ['tree', 'bytecode']) {
  test(`CLI runs traced files, expressions and stdin with ${engine}`, () => {
    const options = ['--engine', engine];
    const file = cli([...options, '--trace', 'examples/level-up.tavi']);
    assert.equal(file.status, 0, file.stderr);
    assert.equal(file.stdout, '[1, 2, 2, 3]\n');
    assert.match(file.stderr, /\|> scan → \[40, 115, 150, 270\]/);
    assert.match(file.stderr, /\|> map → \[1, 2, 2, 3\]/);
    const expr = cli(['-e', '1..5 |> sum', ...options]);
    assert.equal(expr.status, 0, expr.stderr);
    assert.equal(expr.stdout, '15\n');
    assert.equal(expr.stderr, '');
    const script = cli([...options, '-'], 'show 12\n7');
    assert.equal(script.status, 0, script.stderr);
    assert.equal(script.stdout, '12\n');
  });

  test(`CLI locates runtime errors with ${engine}`, () => {
    const result = cli(['--engine', engine], 'let n = 0\nshow 7 / n');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /<stdin>:2:8: Cannot divide by zero\./);
    assert.match(result.stderr, /show 7 \/ n\n +\^/);
  });
}

test('CLI rejects a missing or unknown engine before reading the script', () => {
  for (const args of [['--engine'], ['--engine', 'unknown', '-e', 'show 7']]) {
    const result = cli(args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /--engine needs tree or bytecode/);
  }
});

test('disassembly lists instructions without executing files, expressions or stdin', () => {
  const file = 'examples/level-up.tavi';
  const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
  const failing = 'show 1 / 0';
  for (const [args, program] of [[[file], source], [['-e', failing], failing], [['-'], failing], [[], failing]]) {
    const result = cli(['--disassemble', '--trace', ...args], program);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.ok(result.stdout.trim());
    assert.equal(result.stdout.trimEnd(), compile(program).disassemble().trimEnd());
  }
});

test('disassembly reports a syntax error with the original location', () => {
  const result = cli(['--disassemble', '-e', 'let = 42']);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /<eval>:1:5:/);
});
