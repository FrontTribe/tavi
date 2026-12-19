#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const readline = require('node:readline');
const { run, compile, format, LanguageError } = require('./tavi.cjs');
const { version } = require('./package.json');
const { load, locate } = require('./modules.cjs');

const help = `Tavi ${version}

  node cli.cjs [options] file.tavi     Run a script
  node cli.cjs [options] -             Read standard input
  node cli.cjs [options] -e '1..5 |> sum'
  node cli.cjs [options]               Start an interactive prompt
  node cli.cjs build file.tavi -o program
  node cli.cjs build file.tavi --emit-rust -o program.rs

  build                     Compile a standalone executable with rustc
  --emit-rust               Write Rust source instead of invoking rustc
  -o PATH                   Choose a new output file for build
  --engine tree|bytecode    Choose an execution engine (default: tree)
  --trace                   Print pipeline stages to standard error
  --disassemble             List bytecode without running the program
  --version                 Print the version number
  --help, -h                Show this help

Scripts print only what you show. The prompt and -e also print a final
expression. For --disassemble, supply a file, -e, or standard input.`;

function preview(value) {
  const text = format(value).replace(/\n/g, '\\n');
  return text.length > 100 ? text.slice(0, 99) + '…' : text;
}

function evaluate(source, label, { engine, trace, disassemble, locations }, echo, previous) {
  try {
    if (disassemble) {
      const listing = compile(source).disassemble();
      process.stdout.write(listing.endsWith('\n') ? listing : listing + '\n');
      return true;
    }
    const result = run(source, { engine, trace });
    if (trace) {
      for (const step of result.trace.slice(previous?.trace.length ?? 0)) {
        const origin = locations?.[step.line - 1];
        console.error(`${origin?.file || label}:${origin?.line || step.line}  ${preview(step.input)} |> ${step.name} → ${preview(step.output)}`);
      }
      if (result.traceTruncated && !previous?.traceTruncated) {
        console.error('Trace limited to the first ' + result.trace.length + ' stages. Execution continued.');
      }
    }
    for (const line of result.output.slice(previous?.output.length ?? 0)) console.log(line);
    if (echo && result.lastKind === 'expr') console.log(format(result.value));
    return result;
  } catch (error) {
    if (!(error instanceof LanguageError)) throw error;
    diagnostic(locate(error, locations), source, label);
  }
}

function diagnostic({ line, column, message, file }, source, label) {
  if (file) {
    label = file;
    try { source = fs.readFileSync(file, 'utf8'); } catch { source = ''; }
  }
  console.error(`${label}:${line}:${column}: ${message}`);
  const row = source?.split(/\r\n?|\n/)[line - 1];
  if (row !== undefined) {
    console.error('  ' + row);
    console.error('  ' + row.slice(0, column - 1).replace(/[^\t]/g, ' ') + '^');
  }
}

function repl(settings) {
  console.log(`Tavi ${version} (${settings.engine}) · Enter one statement per line. .clear resets the session. .exit quits.`);
  const input = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'tavi> ' });
  let history = '';
  let previous;
  input.on('line', line => {
    const command = line.trim();
    if (command === '.exit') return input.close();
    if (command === '.clear') {
      history = '';
      previous = undefined;
    } else if (command && !command.startsWith('#')) {
      // Replaying the pure program retains bindings without repeating its output.
      const source = history + line + '\n';
      const result = evaluate(source, '<prompt>', settings, true, previous);
      if (result) {
        history = source;
        previous = result;
      }
    }
    input.prompt();
  });
  input.prompt();
}

function usageError(message) {
  console.error(`tavi: ${message}. Try --help.`);
  process.exitCode = 2;
}

function build(args) {
  let file, output, emitOnly = false;
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (option === '--help' || option === '-h') return console.log(help);
    if (option === '--emit-rust') { emitOnly = true; continue; }
    if (option === '-o') {
      if (output || !args[i + 1] || args[i + 1].startsWith('-')) return usageError('build requires one -o PATH');
      output = args[++i];
    } else if (option.startsWith('-')) {
      return usageError('unknown build option ' + option);
    } else if (file) return usageError('build takes one source file');
    else file = option;
  }
  if (!file || !output) return usageError('build requires a file and -o PATH');
  let source, locations;
  try {
    ({source, locations} = load(file));
    const { buildNative, emitRust } = require('./native.cjs');
    const label = require('node:path').basename(file);
    if (emitOnly) fs.writeFileSync(output, emitRust(source, { label, locations }), { flag: 'wx' });
    else buildNative(source, output, { label, locations });
  } catch (error) {
    if (error instanceof LanguageError) diagnostic(locate(error, locations), source, file);
    else if (error.code === 'EEXIST') console.error('tavi: output already exists: ' + output);
    else console.error('tavi: ' + error.message);
    process.exitCode = 1;
  }
}

function main(args) {
  if (args[0] === 'build') return build(args.slice(1));
  const settings = { engine: 'tree', trace: false, disassemble: false };
  let options = true;
  let file, expression;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === '--') { options = false; continue; }
    if (options && arg === '--trace') { settings.trace = true; continue; }
    if (options && arg === '--disassemble') { settings.disassemble = true; continue; }
    if (options && arg === '--engine') {
      const engine = args[++i];
      if (engine !== 'tree' && engine !== 'bytecode') return usageError('--engine needs tree or bytecode');
      settings.engine = engine;
      continue;
    }
    if (options && (arg === '--help' || arg === '-h')) return console.log(help);
    if (options && arg === '--version') return console.log(version);
    if (file !== undefined || expression !== undefined) return usageError('choose one file or -e');
    if (options && arg === '-e') {
      expression = args[++i];
      if (expression === undefined) return usageError('-e needs a program');
    } else if (options && arg.startsWith('-') && arg !== '-') {
      return usageError(`unknown option ${arg}`);
    } else {
      file = arg;
    }
  }

  if (file === undefined && expression === undefined && process.stdin.isTTY) {
    if (settings.disassemble) return usageError('--disassemble needs a file, -e, or standard input');
    return repl(settings);
  }
  const stdin = file === undefined || file === '-';
  let source = expression;
  if (source === undefined) {
    try {
      if (stdin) source = fs.readFileSync(0, 'utf8');
      else ({ source, locations: settings.locations } = load(file));
    } catch (error) {
      if (error instanceof LanguageError) diagnostic(error, source, file);
      else console.error('tavi: ' + error.message);
      process.exitCode = 1;
      return;
    }
  }
  const label = expression !== undefined ? '<eval>' : stdin ? '<stdin>' : file;
  if (!evaluate(source, label, settings, expression !== undefined)) process.exitCode = 1;
}

main(process.argv.slice(2));
