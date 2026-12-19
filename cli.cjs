#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const readline = require('node:readline');
const { run, compile, format, LanguageError } = require('./tavi.cjs');
const { version } = require('./package.json');
const { load, locate } = require('./modules.cjs');
const host = require('./host.cjs');

const help = `Tavi ${version}

  node cli.cjs [options] file.tavi     Run a script
  node cli.cjs [options] -             Read standard input
  node cli.cjs [options] -e '1..5 |> sum'
  node cli.cjs [options]               Start an interactive prompt
  node cli.cjs build file.tavi -o program
  node cli.cjs build file.tavi --emit-rust -o program.rs
  node cli.cjs --input data.json --json file.tavi
  node cli.cjs build file.tavi --input-json --json -o program
  node cli.cjs serve file.tavi [--port 3000] [--store FILE]
  node cli.cjs check [--json] [--input] file.tavi
  node cli.cjs fmt [--check | --write] file.tavi
  node cli.cjs debug [--all | --interactive | --json] file.tavi
  node cli.cjs test [--json] [file or directory ...]
  node cli.cjs profile [--runs 50] [--engine bytecode] file.tavi
  node cli.cjs pkg init | add DIRECTORY | install | list | remove NAME

  build                     Compile a standalone executable with rustc
  --emit-rust               Write Rust source instead of invoking rustc
  --input FILE              Bind input to a JSON file or - for stdin
  --input-json              Build a command that reads JSON on stdin
  --json                    Print the final value as one JSON document
  --output FILE             Save the result to a new file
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

function evaluate(source, label, settings, echo, previous) {
  const { engine, trace, disassemble, locations, json, output } = settings;
  try {
    if (disassemble) {
      const listing = compile(source).disassemble();
      process.stdout.write(listing.endsWith('\n') ? listing : listing + '\n');
      return true;
    }
    const result = run(source, settings);
    if (trace) {
      for (const step of result.trace.slice(previous?.trace.length ?? 0)) {
        const origin = locations?.[step.line - 1];
        console.error(`${origin?.file || label}:${origin?.line || step.line}  ${preview(step.input)} |> ${step.name} → ${preview(step.output)}`);
      }
      if (result.traceTruncated && !previous?.traceTruncated) {
        console.error('Trace limited to the first ' + result.trace.length + ' stages. Execution continued.');
      }
    }
    const lines = json ? [JSON.stringify(result.value ?? null)] :
      result.output.slice(previous?.output.length ?? 0);
    if (!json && echo && result.lastKind === 'expr') lines.push(format(result.value));
    if (output) fs.writeFileSync(output, lines.length ? lines.join('\n') + '\n' : '', {flag:'wx',mode:0o600});
    else for (const line of lines) console.log(line);
    return result;
  } catch (error) {
    locate(error, locations);
    if (json) console.error(JSON.stringify(host.dataError(error,label)));
    else if (error instanceof LanguageError) diagnostic(error, source, label);
    else console.error('tavi: ' + error.message);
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
  let file, output, emitOnly = false, jsonInput = false, jsonOutput = false;
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (option === '--help' || option === '-h') return console.log(help);
    if (option === '--emit-rust') { emitOnly = true; continue; }
    if (option === '--input-json') { jsonInput = true; continue; }
    if (option === '--json') { jsonOutput = true; continue; }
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
    const options = { label, locations, jsonInput, jsonOutput };
    if (emitOnly) fs.writeFileSync(output, emitRust(source, options), { flag: 'wx' });
    else buildNative(source, output, options);
  } catch (error) {
    if (error instanceof LanguageError) diagnostic(locate(error, locations), source, file);
    else if (error.code === 'EEXIST') console.error('tavi: output already exists: ' + output);
    else console.error('tavi: ' + error.message);
    process.exitCode = 1;
  }
}

async function main(args) {
  if (['check','fmt','debug','test','profile'].includes(args[0])) {
    process.exitCode = await require('./tooling.cjs').main(args);
    return;
  }
  if (args[0] === 'pkg') {
    process.exitCode = require('./packages.cjs').main(args.slice(1));
    return;
  }
  if (args[0] === 'build') return build(args.slice(1));
  if (args[0] === 'serve') return host.serve(args.slice(1));
  const settings = { engine: 'tree', trace: false, disassemble: false };
  let options = true;
  let file, expression;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === '--') { options = false; continue; }
    if (options && arg === '--trace') { settings.trace = true; continue; }
    if (options && arg === '--json') { settings.json = true; continue; }
    if (options && (arg === '--input' || arg === '--output')) {
      const key = arg === '--input' ? 'inputFile' : 'output';
      const value = args[++i];
      if (settings[key] || !value || (value.startsWith('-') && !(key === 'inputFile' && value === '-'))) {
        return usageError(arg + ' needs one file');
      }
      settings[key] = value;
      continue;
    }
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

  if (settings.disassemble && (settings.json || settings.inputFile || settings.output)) {
    return usageError('--disassemble cannot run a data job');
  }
  if (file === undefined && expression === undefined && process.stdin.isTTY) {
    if (settings.json || settings.inputFile || settings.output) return usageError('choose a file or -e for a data job');
    if (settings.disassemble) return usageError('--disassemble needs a file, -e, or standard input');
    return repl(settings);
  }
  const stdin = file === undefined || file === '-';
  if (stdin && expression === undefined && settings.inputFile === '-') {
    return usageError('cannot read both program and input from stdin');
  }
  const label = expression !== undefined ? '<eval>' : stdin ? '<stdin>' : file;
  if (settings.inputFile) {
    try { settings.input = host.readJSON(settings.inputFile); }
    catch(error) {
      console.error(settings.json ? JSON.stringify(host.dataError(error,label)) : 'tavi: '+error.message);
      process.exitCode = 1;
      return;
    }
  }
  let source = expression;
  if (source === undefined) {
    try {
      if (stdin) source = fs.readFileSync(0, 'utf8');
      else ({ source, locations: settings.locations } = load(file));
    } catch (error) {
      if (settings.json) console.error(JSON.stringify(host.dataError(error,label)));
      else if (error instanceof LanguageError) diagnostic(error, source, file);
      else console.error('tavi: ' + error.message);
      process.exitCode = 1;
      return;
    }
  }
  if (!evaluate(source, label, settings, expression !== undefined)) process.exitCode = 1;
}

async function start() {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error('tavi: ' + error.message); process.exitCode = 1; }
}
start();
