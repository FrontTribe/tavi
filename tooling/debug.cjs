'use strict';

const readline = require('node:readline');
const { prepare, format, LanguageError } = require('../tavi.cjs');
const { position, diagnostic } = require('./check.cjs');

function preview(value) {
  const text = format(value, true).replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  return text.length > 240 ? text.slice(0, 239) + '…' : text;
}

// Keep bounded snapshots rather than live evaluator references. Single-run
// replay works in either direction and never reevaluates earlier statements.
function capture(source, options = {}) {
  const events = [];
  let consumed = 0, truncated = false, error;
  function add(node, kind, value, name, input) {
    if (events.length === 500) { truncated = true; return; }
    events.push({ ...position(node, options), kind, name,
      ...(value !== undefined ? { value: preview(value) } : {}),
      ...(input !== undefined ? { input: preview(input) } : {}) });
  }
  try {
    const run = prepare(source);
    const result = run({
      ...options.bindings,
      trace: true,
      onStatement(node, value, trace) {
        while (consumed < trace.length) {
          const stage = trace[consumed++];
          add(stage, 'pipe', stage.output, stage.label, stage.input);
        }
        add(node, node.schema ? 'record' : node.kind, value, node.name);
      }
    });
    truncated ||= result.traceTruncated;
  } catch (e) {
    if (!(e instanceof LanguageError)) throw e;
    error = diagnostic('T100', e, options, e.message);
  }
  return { events, truncated, ...(error ? { error } : {}) };
}

function render(event, index) {
  const position = event.file + ':' + event.line + ':' + event.column;
  const name = event.kind + (event.name ? ' ' + event.name : '');
  const value = event.value === undefined ? '' : ' = ' + event.value;
  const result = event.input === undefined ? value : '  ' + event.input + ' → ' + event.value;
  return '[' + (index + 1) + '] ' + position + '  ' + name + result;
}

async function replay({ events, truncated, error }, interactive) {
  const print = (e, i) => console.log(render(e, i));
  if (truncated) console.error('Snapshot limit reached. Some events are omitted.');
  if (error) console.error(error.file + ':' + error.line + ':' + error.column + ': ' + error.message);
  if (!interactive || !events.length) return events.forEach(print);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'debug> ' });
  const commands = 'Enter/next · back · locals · print NAME · break LINE · continue · quit';
  const stops = new Set();
  let at = 0;
  console.log(commands);
  print(events[at], at);
  rl.prompt();
  try {
    for await (const text of rl) {
      const [cmd, arg] = text.trim().split(/\s+/);
      if (cmd === 'q' || cmd === 'quit') break;
      if (cmd === 'locals' || cmd === 'print') {
        const locals = events.slice(0, at + 1).filter(e => e.kind === 'let' && (cmd === 'locals' || e.name === arg));
        console.log(locals.map(e => e.name + ' = ' + e.value).join('\n') || 'No matching binding at this step.');
      } else if (cmd === 'break' && /^[1-9]\d*$/.test(arg)) {
        const line = Number(arg);
        if (stops.has(line)) stops.delete(line); else stops.add(line);
        console.log('Breakpoints: ' + ([...stops].join(', ') || 'none'));
      } else if (['', 'n', 'next', 'b', 'back', 'c', 'continue'].includes(cmd)) {
        if (cmd === 'b' || cmd === 'back') at = Math.max(0, at - 1);
        else if (cmd === 'c' || cmd === 'continue') {
          const next = events.findIndex((e, i) => i > at && stops.has(e.line));
          at = next < 0 ? events.length - 1 : next;
        } else at = Math.min(events.length - 1, at + 1);
        print(events[at], at);
      } else console.log(commands);
      rl.prompt();
    }
  } finally { rl.close(); }
}

module.exports = { capture, replay };
