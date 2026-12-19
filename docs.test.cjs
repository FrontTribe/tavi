'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run, prepare, compile, language } = require('./tavi.cjs');
const read = file => fs.readFileSync(path.resolve(__dirname, file), 'utf8');
const files = [
  'README.md', 'AGENTS.md', 'CONTRIBUTING.md',
  ...fs.readdirSync(path.join(__dirname, 'docs')).filter(f => f.endsWith('.md')).map(f => 'docs/' + f)
];
const root = path.resolve(__dirname);
const node = args => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 10000 });

for (const file of files) {
  const doc = read(file);
  const blocks = [...doc.matchAll(/^```(tavi|js|text)\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm)];
  for (const [i, match] of blocks.entries()) {
    const [, kind, code] = match;
    const label = file + ':' + doc.slice(0, match.index).split('\n').length;
    if (kind === 'tavi') {
      test('Tavi example ' + label, () => {
        const next = blocks[i+1];
        assert(next && next[1] === 'text' && !doc.slice(match.index + match[0].length, next.index).trim(),
          'Include exact printed output in a text block directly after the example.');
        const actual = run(code);
        assert.equal(actual.output.join('\n'), next[2]);
        assert.deepEqual(prepare(code)(), actual);
        assert.deepEqual(compile(code)(), actual);
      });
    } else if (kind === 'js') {
      test('Node example ' + label, () => {
        // JavaScript examples in the maintained docs are executable test files.
        const proc = node(['-e', code]);
        assert.equal(proc.status, 0, proc.stderr);
        const expected = [...code.matchAll(/;\s*\/\/ (.+)$/gm)].map(m => m[1]);
        assert(expected.length, 'Document example output in trailing comments.');
        const output = (proc.stdout + proc.stderr).trimEnd();
        assert.equal(output, expected.join('\n'));
      });
    }
  }

  test('Local links in ' + file, () => {
    const body = doc.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '');
    for (const [, href] of body.matchAll(/\[[^\]\n]+\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:)/.test(href)) continue;
      const [filename, anchor] = href.split('#');
      const target = filename ? path.resolve(root, path.dirname(file), filename) : path.join(root, file);
      assert(target.startsWith(root + path.sep) && fs.existsSync(target), 'Broken link ' + href);
      if (anchor && target.endsWith('.md')) {
        const ids = [...read(target).matchAll(/^#+ (.+)$/gm)].map(m =>
          m[1].toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-'));
        assert(ids.includes(anchor), 'Missing section ' + href);
      }
    }
  });
}

test('Built-in signatures and agent guide cover every runtime built-in', () => {
  const guide = read('docs/agents.md');
  const reference = read('docs/builtins.md');
  for (const [name, { arity }] of Object.entries(language.builtins)) {
    const calls = [...reference.matchAll(/`([a-z]+)\(([a-z]+(?:, [a-z]+)*)\)`/g)];
    assert(calls.some(m => m[1] === name && m[2].split(', ').length === arity),
      'Missing ' + name + ' with ' + arity + ' arguments.');
    assert(new RegExp('\\b' + name + '\\b').test(guide), 'Missing ' + name + ' in the compact guide.');
  }
});

test('Generated files match source and examples', () => {
  const check = node(['build.cjs', '--check']);
  assert.equal(check.status, 0, check.stderr);
  const html = read('playground.html');
  assert(!html.includes('data-template'));
  assert(html.includes('MIT License'));
  for (const item of fs.readdirSync(path.join(root, 'examples')).filter(f => f.endsWith('.tavi'))) {
    assert(html.includes(JSON.stringify(item)), item);
    const script = read('examples/' + item);
    assert.deepEqual(prepare(script)(), run(script));
  }
});
