'use strict';

const { language, syntaxTree, LanguageError } = require('../tavi.cjs');
const primitives = new Set(language.types || ['Number', 'Text', 'Bool', 'List', 'Record', 'Null']);
const builtins = new Map(Object.entries(language.builtins));

function position(node, { file = '<input>', locations = [] }) {
  const local = locations[node.line - 1];
  return { file: local?.file || file, line: local?.line ?? node.line ?? 1, column: node.column ?? 1 };
}

function diagnostic(code, node, options, message, hint) {
  return { ...position(node, options), severity: 'error', code, message, ...(hint ? { hint } : {}) };
}

// Bound typo suggestions independently of the size of the symbol table.
function suggest(name, candidates) {
  if (name.length > 40) return;
  let best, limit = name.length < 5 ? 2 : 3, examined = 0;
  for (const word of candidates) {
    if (++examined > 300) break;
    if (Math.abs(word.length - name.length) >= limit) continue;
    let row = Array.from({ length: name.length + 1 }, (_, i) => i);
    for (let i = 0; i < word.length; i++) {
      const next = [i + 1];
      for (let j = 0; j < name.length; j++) {
        next.push(Math.min(row[j] + Number(word[i] !== name[j]), row[j + 1] + 1, next[j] + 1));
      }
      row = next;
    }
    const distance = row.at(-1);
    if (distance < limit) { best = word; limit = distance; }
  }
  if (best) return 'Did you mean "' + best + '"?';
}

// In the editor, do not read other files to resolve imports. Keep all original
// line numbers and avoid reporting imported symbols as unknown.
const importLine = /^[ \t]*import[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')[ \t]*;?[ \t]*(?:#.*)?$/gm;
function localSource(source) {
  return source.replace(/\r\n?/g, '\n').replace(importLine, '');
}

// A local document can use types from an import. Insert empty schemas on
// the first erased import line so source coordinates remain unchanged. The
// CLI checker uses the fully resolved program and never needs these stubs.
function parseLocal(source) {
  const text = localSource(source);
  try { return syntaxTree(text); }
  catch (error) {
    const header = [...source.replace(/\r\n?/g, '\n').matchAll(importLine)][0];
    if (!header || !/^Unknown type "/.test(error.message)) throw error;
    const code = text.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#.*$/gm, '');
    const reserved = new Set([...primitives, ...language.keywords]);
    for (const match of code.matchAll(/\brecord\s+([A-Za-z_]\w*)\s*\(/g)) reserved.add(match[1]);
    const names = new Set();
    for (const match of code.matchAll(/:\s*(?:\[\s*)*([A-Za-z_]\w*)/g)) {
      if (!reserved.has(match[1])) names.add(match[1]);
    }
    const lines = text.split('\n');
    const row = text.slice(0, header.index).split('\n').length - 1;
    lines[row] = [...names].map(name => 'record ' + name + '()').join(';');
    return syntaxTree(lines.join('\n')).filter(stmt => stmt.line !== row + 1);
  }
}

function check(source, options = {}) {
  const diagnostics = [];
  let program;
  const text = options.editor ? localSource(source) : source;
  const incomplete = options.editor && text !== source.replace(/\r\n?/g, '\n');
  try { program = incomplete ? parseLocal(source) : syntaxTree(text); }
  catch (error) {
    if (!(error instanceof LanguageError)) throw error;
    return [diagnostic(/^Unknown type "/.test(error.message) ? 'T006' : 'T001', error, options, error.message)];
  }
  const names = new Map(Object.keys(language.constants).map(k => [k, -1]));
  const calls = new Map([...builtins].map(([name, meta]) => [name, { ...meta, index: -1 }]));
  const schemas = new Set(primitives);
  const report = (code, node, message, hint) => {
    if (diagnostics.length < 100) diagnostics.push(diagnostic(code, node, options, message, hint));
  };
  if (options.input && !program.some(stmt => stmt.name === 'input')) names.set('input', -1);
  // A function can refer to a name defined after its declaration. The name
  // has to exist when it is called. Direct statement reads are less flexible.
  for (const [index, stmt] of program.entries()) {
    if (!stmt.name) continue;
    if (names.has(stmt.name) || calls.has(stmt.name)) {
      report('T004', stmt, '"' + stmt.name + '" is already defined.', 'Use a distinct global name.');
    } else if (stmt.kind === 'fn') {
      calls.set(stmt.name, { arity: stmt.params.length, index });
      if (stmt.schema) schemas.add(stmt.name);
    } else names.set(stmt.name, index);
  }
  function type(node, site) {
    if (!node?.type || incomplete) return;
    const base = node.type.replace(/[\[\]]/g, '');
    if (!schemas.has(base)) report('T006', node.line ? node : site, 'Unknown type "' + base + '".', suggest(base, schemas));
  }
  for (const [index, stmt] of program.entries()) {
    const until = stmt.kind === 'fn' ? Infinity : index;
    for (const field of stmt.schema || []) type(field, stmt);
    const pending = [[stmt.body || stmt.value, new Set(stmt.params || [])]];
    // Flat chains can be much longer than the JavaScript recursion limit.
    while (pending.length && diagnostics.length < 100) {
      const [node, scope] = pending.pop();
      const push = value => pending.push([value, scope]);
      switch (node.kind) {
        case 'literal': break;
        case 'name':
          if (scope.has(node.name)) break;
          if (!names.has(node.name)) {
            if (!incomplete) report('T002', node, 'Unknown name "' + node.name + '".',
              calls.has(node.name) ? 'Call the function with parentheses.' :
              suggest(node.name, [...scope, ...names.keys()]) || 'Define the name with let before reading it.');
          } else if (names.get(node.name) >= until) {
            report('T007', node, 'Name "' + node.name + '" is read before its definition.');
          }
          break;
        case 'list': case 'record': node.items.forEach(push); break;
        case 'unary': push(node.value); break;
        case 'check':
          type(node, node);
          for (const annotation of node.checks || []) type(annotation, node);
          push(node.value);
          break;
        case 'binary': push(node.right); push(node.left); break;
        case 'index': push(node.index); push(node.target); break;
        case 'if': push(node.no); push(node.yes); push(node.test); break;
        case 'call': case 'pipe': {
          const piped = node.kind === 'pipe';
          const fn = calls.get(node.name);
          const count = node.args.length + Number(piped);
          if (!fn) {
            if (!incomplete) report('T002', node, 'Unknown function "' + node.name + '".', suggest(node.name, calls.keys()));
          } else if (fn.index >= until) {
            report('T007', node, 'Function "' + node.name + '" is called before its definition.');
          } else if (fn.arity !== count) {
            report('T003', node, node.name + ' expects ' + fn.arity + (fn.arity === 1 ? ' argument' : ' arguments') + ', received ' + count + '.',
              piped ? 'The piped value counts as the first argument.' : undefined);
          } else if (node.name === 'steps' && (piped || node.args[0].kind !== 'pipe')) {
            report('T005', node, 'Wrap a pipeline in steps().', 'Try steps(1..4 |> sum).');
          }
          if (piped) push(node.left);
          for (const [i, arg] of node.args.entries()) {
            if (fn?.argumentMode === 'per-item' && i + Number(piped) === fn.arity - 1) {
              const locals = new Set(scope);
              locals.add('it');
              locals.add('index');
              if (node.name === 'scan' || node.name === 'fold') locals.add('acc');
              pending.push([arg, locals]);
            } else push(arg);
          }
          break;
        }
        default: throw new Error('Unsupported syntax in check: ' + node.kind);
      }
    }
  }
  return diagnostics.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column);
}

module.exports = { check, position, diagnostic, parseLocal };
