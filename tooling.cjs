'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { run, prepare, LanguageError } = require('./tavi.cjs');
const { check, diagnostic } = require('./tooling/check.cjs');
const { formatSource, replaceFile } = require('./tooling/format.cjs');
const { capture, replay } = require('./tooling/debug.cjs');

const usage = {
  check: 'check [--json] [--input] file.tavi [more.tavi ...]',
  fmt: 'fmt [--check | --write] file.tavi',
  debug: 'debug [--json | --interactive | --all] [--input FILE] file.tavi',
  test: 'test [--json] [--input FILE] [file.tavi | directory ...]',
  profile: 'profile [--json] [--input FILE] [--runs 50] [--engine tree|bytecode] file.tavi'
};
const flags = {
  check: ['json', 'input'], fmt: ['check', 'write'], debug: ['json', 'interactive', 'all', 'input'],
  test: ['json', 'input'], profile: ['json', 'runs', 'engine', 'input']
};

function parse(args) {
  const [command, ...rest] = args;
  const options = { command, files: [], runs: 50, engine: 'tree' };
  let positional = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!positional && arg === '--') { positional = true; continue; }
    if (!positional && arg.startsWith('-') && arg !== '-') {
      if (!arg.startsWith('--') || !flags[command].includes(arg.slice(2))) return;
      const key = arg.slice(2);
      if (key === 'input' && command !== 'check') {
        const file = rest[++i];
        if (options.inputFile || !file || file.startsWith('-')) return;
        options.inputFile = file;
      } else if (key === 'runs') {
        if (!/^[1-9]\d{0,3}$/.test(rest[++i]) || +rest[i] > 1000) return;
        options.runs = +rest[i];
      } else if (key === 'engine') {
        if (!['tree', 'bytecode'].includes(rest[++i])) return;
        options.engine = rest[i];
      } else options[key] = true;
    } else options.files.push(arg);
  }
  if (options.check && options.write) return;
  if (command === 'debug' && [options.json, options.interactive, options.all].filter(Boolean).length > 1) return;
  if (options.files.includes('-') && (options.files.length !== 1 || options.write ||
      !['fmt', 'check'].includes(command))) return;
  if (command === 'check' ? !options.files.length : command !== 'test' && options.files.length !== 1) return;
  return options;
}

function read(file) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file === '-' ? 0 : file));
}

function load(file) {
  if (file === '-') return { file: '<stdin>', source: read(file) };
  return { file, ...require('./modules.cjs').load(file) };
}

function problem(error, info) {
  const code = error instanceof LanguageError ? 'T100' : 'T200';
  return diagnostic(code, error, { ...info, file: error.file || info.file }, error.message);
}

function show(d) {
  console.error(d.file + ':' + d.line + ':' + d.column + ' ' + d.code + ' ' + d.message + (d.hint ? ' ' + d.hint : ''));
}

function discover(files) {
  const matches = new Set();
  function walk(file, explicit) {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) {
      if (explicit) throw new Error('Tests cannot be symbolic links: ' + file);
      return;
    }
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) {
        if (name.startsWith('.') || ['node_modules', 'tavi_modules', 'dist', 'target'].includes(name)) continue;
        walk(path.join(file, name), false);
      }
    } else if (stat.isFile() && (explicit || file.endsWith('.test.tavi'))) matches.add(path.resolve(file));
  }
  for (const file of files.length ? files : ['.']) walk(file, true);
  if (!matches.size) throw new Error('No tests found. Supply a file or add a *.test.tavi program.');
  return [...matches];
}

function runTests(files, bindings) {
  return discover(files).map(file => {
    let info = { file };
    try {
      info = load(file);
      const tree = run(info.source, bindings);
      const vm = run(info.source, { ...bindings, engine: 'bytecode' });
      assert.deepEqual(vm, tree, 'The tree and bytecode engines disagree.');
      if (tree.lastKind !== 'expr' || tree.value !== true) {
        return { file, ok: false, message: 'A test must end with an expression that returns true.', output: tree.output };
      }
      return { file, ok: true };
    } catch (e) {
      return { file, ok: false, ...problem(e, info) };
    }
  });
}

function profile(source, { engine, runs }, bindings) {
  const t0 = performance.now();
  const execute = prepare(source, { engine });
  const t1 = performance.now();
  const result = execute(bindings);
  const t2 = performance.now();
  for (let i = 0; i < 5; i++) execute(bindings);
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    const actual = execute(bindings);
    samples.push(performance.now() - start);
    assert.deepEqual(actual, result, 'Program result changed during profiling.');
  }
  samples.sort((a, b) => a - b);
  const mid = Math.floor(runs / 2);
  return { engine, runs, warmups: 5, prepareMs: t1 - t0, firstMs: t2 - t1,
    medianMs: (samples[mid] + samples[Math.floor((runs - 1) / 2)]) / 2,
    p95Ms: samples[Math.ceil(runs * 0.95) - 1] };
}

const json = value => console.log(JSON.stringify(value));
async function main(args) {
  const command = args[0];
  if (!Object.hasOwn(usage, command)) return 2;
  if (args[1] === '--help' || args[1] === '-h') { console.log('tavi ' + usage[command]); return 0; }
  const opts = parse(args);
  if (!opts) { console.error('Usage: tavi ' + usage[command]); return 2; }
  const [file] = opts.files;
  let info = { file: file || '.' };
  try {
    if (command === 'fmt') {
      const original = read(file);
      const output = formatSource(original);
      if (opts.check) {
        if (output === original) return 0;
        console.error(file + ' needs formatting.');
        return 1;
      }
      if (!opts.write) process.stdout.write(output);
      else if (output !== original) replaceFile(file, original, output);
      return 0;
    }
    if (command === 'check') {
      const diagnostics = opts.files.flatMap(file => {
        try {
          const info = load(file);
          return check(info.source, { ...info, input: opts.input });
        } catch (e) { return [problem(e, { file })]; }
      });
      if (opts.json) json({ ok: !diagnostics.length, diagnostics });
      else if (diagnostics.length) diagnostics.forEach(show);
      else console.log('No diagnostics.');
      return Number(diagnostics.length > 0);
    }
    const bindings = {};
    if (opts.inputFile) {
      info = { file: opts.inputFile };
      bindings.input = require('./host.cjs').readJSON(opts.inputFile);
      info = { file: file || '.' };
    }
    if (command === 'test') {
      const tests = runTests(opts.files, bindings);
      const passed = tests.filter(t => t.ok).length;
      if (opts.json) json({ ok: passed === tests.length, passed, total: tests.length, tests });
      else {
        for (const t of tests) {
          console.log((t.ok ? 'PASS ' : 'FAIL ') + t.file);
          if (!t.ok && t.code) show(t);
          else if (!t.ok) console.error(t.message, ...t.output);
        }
        console.log(passed + '/' + tests.length + ' passed');
      }
      return Number(passed !== tests.length);
    }
    info = load(file);
    if (command === 'debug') {
      const session = capture(info.source, { ...info, bindings });
      if (opts.json) json({ ok: !session.error, ...session });
      else await replay(session, opts.interactive || (!opts.all && process.stdin.isTTY));
      return Number(!!session.error);
    }
    const result = profile(info.source, opts, bindings);
    if (opts.json) json({ ok: true, ...result });
    else {
      console.log(opts.engine + ' · ' + opts.runs + ' runs after five warm-ups');
      for (const key of ['prepare', 'first', 'median', 'p95']) console.log(key + ' ' + result[key + 'Ms'].toFixed(4) + ' ms');
    }
    return 0;
  } catch (e) {
    const error = problem(e, info);
    if (opts.json) json({ ok: false, error });
    else show(error);
    return 1;
  }
}

module.exports = { main, check, formatSource };
