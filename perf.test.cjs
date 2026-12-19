'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run, format, LanguageError } = require('./tavi.cjs');
const { emitRust } = require('./native.cjs');

const marker = '// Bounded integer and row pipeline';
const entry = '// Compiled Tavi program\n';
const build = source => emitRust('let n = 64\n' + source, { input:'n', library:true });
const chosen = [
  'show 1..n |> keep(it % 9 < 3 and index % 4 != 0) |> join(" / ")',
  'show 1..n |> keep(index % 2 == 0 or it % 5 == 1) |> join("")',
  'fn move(s, x) = [min([30, s[0] + x]), max([-20, s[1] - x])]\n' +
    'let path = 1..n |> map(it % 11 - 3) |> scan([1, 7], move(acc, it))\n' +
    'show path |> keep(index % 3 == 0) |> map(join(it, ":")) |> join("|")',
  'let a = 1..n |> map(if it % 7 == 0 then -it else floor(it * 5 / 4))\n' +
    'let b = a |> scan(101, acc + it)\n' +
    'join(b, ",") + ":" + join([a |> keep(it < 0) |> sum, a |> keep(it >= 0) |> len], "|")',
  'let rows = 1..n |> map([index % 2, it * 5 % 11 - 6])\n' +
    'let ranks = rows |> keep(it[0] == 0) |> map(it[1]) |> sort\n' +
    'show join([ranks[0], ranks[ceil(len(ranks) * 3 / 4) - 1], ranks[len(ranks)-1]], ",")',
  'let xs = 1..n |> map(if index % 4 == 0 then -6 else 3) |> sort\n' +
    'show join([xs[0], xs[len(xs)-1], len(xs)], " ")',
  'let xs = 1..n |> keep(it < 0)\nshow if len(xs) == 0 then "" else join([xs[0]], "")',
  'fn area(w, h) = w * h\nfn label(w) = 0..3 |> map(area(w, it)) |> join(",")\n' +
    'show 1..n |> map(label(index)) |> join("|")',
  'let xs = 1..n |> map(it * 3000)\nlet ys = xs |> sort\n' +
    'show join([ys[0], xs[len(xs)-1]], "\\n")',
  'let xs = 1..n |> map(it % 7 - 5)\nshow join([xs |> fold(12, acc - it)], "")',
  'fn pick(n, index) = n[index]\nlet bag = 1..n |> map(7 - it % 4)\n' +
    'let ranked = bag |> sort\nshow join([pick(ranked, n-1), pick(bag, 0), len(ranked)], ",")',
  'fn combine(it, index) = it * 2 + index\nfn offset(x) = n + x\n' +
    'show 1..n |> map(combine(index, offset(it))) |> join(",")',
  'let scores = 1..n |> map(9000 - it * 3000)\nlet alias = scores\n' +
    'let sorted = alias |> sort\nshow join([scores[0], alias[0], sorted[0]], ",")'
];

test('the integer pass specializes rows, ordered filters and quantiles only with valid proofs', () => {
  for (const source of chosen) assert(build(source).includes(marker), source);
  assert.match(build(chosen[0]), /mask\.trailing_zeros/);
  assert.match(build(chosen[4]), /Count projected values/);
  assert.match(build(chosen[5]), /Cumulative frequencies/);
  for (const source of [
    'show 1..n |> map(it * 30000000) |> join("")',
    'show 1..n |> map(it % 0) |> join("")',
    'show 1..n |> map(it / 3) |> join("")',
    'show 1..n |> map(it) |> join("τ")',
    'show steps(1..n |> map(it) |> join(""))',
    'show 1\nshow 1..n |> map(it) |> join("")',
    'fn f(x) = f(x)\nshow 1..n |> map(f(it)) |> join("")',
    'show 1..n |> map(missing(it)) |> join("")',
    'show 1..n |> map(if it < 9 then 1 else [2]) |> join("")',
    'let xs = 1..n |> map(it % 7) |> sort\nshow xs |> join(",")',
    'let rows = 1..n |> map([it, it % 4])\nshow rows |> keep(it[1] > 0) |> map(it[4]) |> sort |> join(",")'
  ]) assert(!build(source).includes(marker), source);
});

const missing = spawnSync('rustc',['--version']).error?.code === 'ENOENT';
test('optimized execution and guard failures match the interpreter on dynamic inputs', {
  skip:missing && !process.env.TAVI_REQUIRE_RUST
}, t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'tavi-rows-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const chunks = [emitRust('',{library:true}).split(entry)[0]], calls = [], expected = [];
  const programs = chosen.map(source => [source,[1,7,31,32,33,63,64,65,123],true]);
  // Failures must replay ordinary execution with the original error location.
  programs.push(
    [chosen[0], [0,2.5,10001]],
    ['show 1..n |> scan(268435450, acc + it) |> join(" ")',[12]],
    ['let xs = 1..n |> map(it % 3) |> sort\nshow join([xs[n]],",")',[7]],
    ['let xs = 1..n |> map(it * 100000)\nshow join([sum(xs)],",")',[400]],
    ['show 1..n |> map(8888888) |> join(":")',[10000]],
    ['show 1..n |> map("0123456789") |> join("")',[10000]],
    ['show 1..n |> map(1..100 |> map(it * 2) |> join("")) |> join("")',[5000]]
  );
  for (const [i,[source,inputs,requireFast]] of programs.entries()) {
    let rust = build(source).split(entry)[1];
    assert(rust.includes(marker),source);
    if (requireFast) {
      // Make any unexpected return to ordinary evaluation fail this test.
      rust = rust.replace('let rt = &mut Runtime::new();','panic!("fast path declined"); let rt = &mut Runtime::new();');
    }
    chunks.push(`mod case${i} {
      use super::*;
      ${rust}
      pub(super) fn check(n: f64) {
        let line = match tavi_run(n) {
          Ok((v, lines)) => format!("ok {}\\n{}", v.format(), lines.join("\\n")),
          Err(e) => format!("error {}:{} {}", e.line, e.column, e.message),
        };
        let mut quoted = String::new();
        quote(&mut quoted, &line);
        println!("{}", quoted);
      }
    }`);
    for (const n of inputs) {
      calls.push(`case${i}::check(${n}f64);`);
      try {
        const result = run(`let n = ${n}\n${source}`);
        expected.push('ok '+format(result.value)+'\n'+result.output.join('\n'));
      } catch (error) {
        if (!(error instanceof LanguageError)) throw error;
        expected.push(`error ${error.line}:${error.column} ${error.message}`);
      }
    }
  }
  chunks.push('fn main() {',...calls,'}');
  const file = path.join(temp,'cases.rs'), exe = path.join(temp,'cases.exe');
  fs.writeFileSync(file,chunks.join('\n'));
  const compile = spawnSync('rustc',['--edition=2021',file,'-o',exe],{encoding:'utf8',timeout:90000});
  assert.equal(compile.status,0,compile.stderr);
  const output = spawnSync(exe,[],{encoding:'utf8',timeout:90000});
  assert.equal(output.status,0,output.stderr);
  const actual = output.stdout.trimEnd().split(/\r?\n/).map(x=>JSON.parse(x));
  assert.deepEqual(actual,expected);
});

