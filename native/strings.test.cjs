'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run, syntaxTree } = require('../tavi.cjs');
const { emitRust } = require('../native.cjs');
const strings = require('./strings.cjs');

const rustc = spawnSync('rustc', ['--version']);
const native = rustc.error?.code === 'ENOENT' && !process.env.TAVI_REQUIRE_RUST ? test.skip : test;
const plan = source => strings(syntaxTree(source)[0].value, { env: new Map(), depth: 1, quote: JSON.stringify });

function compiled(t, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavi-text-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'template.rs');
  const exe = path.join(dir, 'template.exe');
  fs.writeFileSync(file, source);
  const build = spawnSync('rustc', ['--edition=2021', file, '-o', exe], { encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  const result = spawnSync(exe, [], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('text fusion accepts literal templates and rejects unknown widths or observable history', () => {
  for (const source of [
    '1..3 |> map(upper("entry-" + text(it))) |> join(" / ")',
    'join(map(-8..9, "🌕" + text(index) + text(it)), "")',
    'join(map(1..10, (it |> text) + " ok" |> lower), ",")',
  ]) assert.match(plan(source), /join_range_text/);
  for (const source of [
    'steps(1..4 |> map(text(it)) |> join(""))',
    '1..4 |> map(upper("straße" + text(it))) |> join("")',
    '1..4 |> map(text(1 / it)) |> join("")',
    '[1, 2] |> map(text(it)) |> join("")',
    '1..3 |> map(text(it)) |> join(missing)',
    '1..3 |> map(text(it), 4) |> join("")',
    '1..3 |> map(text(it)) |> join("", "")',
  ]) assert.equal(plan(source), null, source);
});

native('joined ranges preserve signs, index widths, Unicode, escaping and case semantics', t => {
  const source = [
    'let high = 105',
    'show high..-12 |> map(lower("A/" + text(index) + ":" + upper(text(it) + "Z"))) |> join("🌗")',
    'show join(map(-102..-98, "é🌕" + text(it) + text(it)), "")',
    'show 9007199254740991..9007199254740989 |> map(text(it)) |> join(" / ")',
    'show -9007199254740989..-9007199254740991 |> map(text(it)) |> join(",")',
    'show 0..0 |> map("") |> join("ignored")',
    'show 2..12 |> map("{}\\n\\t" + text(index) + "\\\\\\"") |> join(",")',
    'show 1..2 |> map(upper("Straße" + text(it))) |> join(" ")',
    'show steps(1..2 |> map("A" + text(it)) |> join("|"))',
  ].join('\n');
  const rust = emitRust(source);
  assert.match(rust.split('// Compiled Tavi program')[1], /join_range_text\(/);
  assert.equal(compiled(t, rust), run(source).output.join('\n') + '\n');
});

native('the join guard charges exactly or leaves the meter untouched for normal execution', t => {
  // 8 units for the range, 48 for map and 29 for join. The separator is
  // two UTF-16 units. The deepest expression is the it binding at depth 6.
  const source = '-1..1 |> map(upper("a" + text(it))) |> join("🚀")';
  const expr = plan(source);
  const invalid = ['1..10001', '1.5..3', '9007199254740992..9007199254740992', '1..10000']
    .map(range => plan(range + ' |> map("data row" + text(it)) |> join("")'));
  assert(expr && invalid.every(Boolean));
  const runtime = emitRust('', { library: true }).split('// Compiled Tavi program')[0];
  const rust = runtime + `
    fn main() {
        // Check all digit pairs, leading zeros in the low pair, negative
        // values, and the transition to full-width integer formatting.
        let mut decimal = String::new();
        for n in -10_001i64..=10_001 {
            decimal.clear();
            append_decimal(&mut decimal, n);
            assert_eq!(decimal, n.to_string());
        }
        let rt = &mut Runtime::new();
        let base = 250usize;
        rt.left = 84;
        assert!(${expr}.is_none());
        assert_eq!(rt.left, 84);
        rt.left = 85;
        assert_eq!(${expr}.unwrap().format(), "A-1🚀A0🚀A1");
        assert_eq!(rt.left, 0);
        let base = 251usize;
        rt.left = 2_000_000;
        assert!(${expr}.is_none());
        let base = 0usize;
        ${invalid.map(g => `assert!(${g}.is_none());`).join('\n')}
        assert_eq!(rt.left, 2_000_000);
    }`;
  compiled(t, rust);
});
