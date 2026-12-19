'use strict';

// Ahead-of-time compiler. Generated functions and loops operate directly on
// native values. Nothing in the executable parses source or dispatches bytecode.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { syntaxTree, language, LanguageError } = require('./tavi.cjs');
const fuseIntegers = require('./native/fusion.cjs');
const fuseStrings = require('./native/strings.cjs');
const RUST_FLAGS = Object.freeze(['--edition=2021', '-C', 'opt-level=3', '-C', 'codegen-units=1']);
const types = { number: 'f64', boolean: 'bool', numbers: 'Vec<f64>', value: 'V' };
const loc = n => `(${n.line}, ${n.column})`;
const arithmetic = new Set(['+', '-', '*', '/', '%']);
const math = new Set(['sqrt', 'abs', 'floor', 'ceil', 'round', 'sin', 'cos']);
const value = (code, kind = 'value') => ({ code, kind });

// Never interpolate source text as a Rust identifier, comment or format string.
// Escapes also keep embedded NUL, bidi controls and line separators unambiguous.
function quote(text) {
  return '"' + text.replace(/["\\]|[^\x20-\x7e]/gu, c => {
    if (c === '"' || c === '\\') return '\\' + c;
    const cp = c.codePointAt(0);
    if (cp >= 0xd800 && cp <= 0xdfff) throw new TypeError('Native source must contain valid Unicode.');
    return '\\u{' + cp.toString(16) + '}';
  }) + '"';
}

function box(v) {
  if (v.kind === 'number') return `V::Num(${v.code})`;
  if (v.kind === 'boolean') return `V::Bool(${v.code})`;
  if (v.kind === 'numbers') return `rt.pack(${v.code})`;
  return v.code;
}

function condition(v, p) {
  return v.kind === 'boolean' ? v.code : `${box(v)}.boolean(${p})?`;
}

// Cap automatic inlining to one small function per call site. Recursion and
// other calls go through ordinary generated Rust functions.
function small(node, budget = { left: 24 }) {
  if (!--budget.left) return false;
  switch (node.kind) {
    case 'literal': return typeof node.value !== 'string';
    case 'name': return true;
    case 'unary': return small(node.value, budget);
    case 'binary': return small(node.left, budget) && small(node.right, budget);
    case 'if': return [node.test, node.yes, node.no].every(n => small(n, budget));
    case 'call': return math.has(node.name) && node.args.every(n => small(n, budget));
    default: return false;
  }
}

function lower(program, input) {
  const builtins = new Map(Object.entries(language.builtins));
  const declarations = new Map();
  let slots = 0;
  program.forEach((stmt, i) => {
    if (!stmt.name || stmt.name === 'pi' || builtins.has(stmt.name) || declarations.has(stmt.name)) return;
    declarations.set(stmt.name, { stmt, index: i, slot: stmt.kind === 'let' ? slots++ : null });
  });
  const parameter = input === undefined ? null : declarations.get(input)?.stmt;
  if (input !== undefined && !(parameter?.kind === 'let' && parameter.value.kind === 'literal' &&
    typeof parameter.value.value === 'number')) {
    throw new TypeError('The runtime input must name a numeric literal binding.');
  }

  let serial = 0, lines = [], indent = 0;
  const id = () => 'v' + serial++;
  const emit = s => lines.push('    '.repeat(indent) + s);
  const open = s => { emit(s + ' {'); indent++; };
  const close = (suffix = '') => { indent--; emit('}' + suffix); };
  function bind(code, kind = 'value') {
    const name = id();
    emit(`let ${name}: ${types[kind]} = ${code};`);
    return value(name, kind);
  }
  // Delay writing a branch until its result type is known. A mixed pair
  // needs boxing, while two numeric branches stay as f64.
  function block(fn) {
    const outer = lines;
    lines = [];
    indent++;
    const result = fn();
    const body = lines;
    indent--;
    lines = outer;
    return { result, body };
  }
  function append(body) { for (const line of body) lines.push(line); }
  const fail = (n, msg) => bind(`Err::<V, _>(err(${loc(n)}, ${quote(msg)}))?`);

  function expression(n, env, depth, history) {
    const p = loc(n);
    emit(`enter(rt, ${p}, base + ${depth})?;`);
    if (depth > 256) return fail(n, 'Nesting limit reached. Check for runaway recursion.');
    const child = a => expression(a, env, depth + 1);
    switch (n.kind) {
      case 'literal':
        if (typeof n.value === 'string') return bind(`rt.string(${p}, ${quote(n.value)}.to_owned())?`);
        if (n === parameter?.value) return bind(`checked(${p}, input)?`, 'number');
        return bind(String(n.value) + (typeof n.value === 'number' ? 'f64' : ''), typeof n.value);
      case 'name': {
        const local = env.get(n.name);
        if (local) {
          const copy = local.kind === 'number' || local.kind === 'boolean';
          return bind(copy ? local.code : `${local.code}.clone()`, local.kind);
        }
        if (n.name === 'pi') return bind('std::f64::consts::PI', 'number');
        const def = declarations.get(n.name);
        const msg = `Unknown name "${n.name}".`;
        if (def?.stmt.kind !== 'let') return fail(n, msg);
        emit(`if until <= ${def.index} { return Err(err(${p}, ${quote(msg)})); }`);
        return bind(`globals[${def.slot}].clone()`);
      }
      case 'list': {
        // Keep large literal arrays in read-only data. Expanding one Rust
        // statement per item can otherwise overwhelm the host compiler.
        if (n.items.length > 32 && n.items.every(x => x.kind === 'literal' && typeof x.value === 'number')) {
          const items = n.items.map(x => `(${x.value}f64, ${loc(x)})`).join(', ');
          return bind(`numeric_literals(rt, ${p}, base + ${depth + 1}, &[${items}])?`, 'numbers');
        }
        const items = n.items.map(child);
        const packed = items.every(v => v.kind === 'number');
        const vec = `vec![${items.map(v => packed ? v.code : box(v)).join(', ')}]`;
        return packed ? bind(`finish_numbers(rt, ${p}, ${vec})?`, 'numbers')
          : bind(`rt.list(${p}, ${vec})?`);
      }
      case 'index': {
        const a = child(n.target), i = child(n.index);
        return bind(`rt.lookup(${p}, &${box(a)}, &${box(i)})?`);
      }
      case 'unary': {
        const a = child(n.value);
        if (n.op === 'not') return bind(`!${condition(a, p)}`, 'boolean');
        return bind(a.kind === 'number' ? `-${a.code}` : `-${box(a)}.num(${p})?`, 'number');
      }
      case 'binary': {
        const a = child(n.left);
        if (n.op === 'and' || n.op === 'or') {
          const out = id();
          open(`let ${out} = ${condition(a, p)} ${n.op === 'and' ? '&&' : '||'}`);
          emit(condition(child(n.right), p));
          close(';');
          return value(out, 'boolean');
        }
        const b = child(n.right);
        if (a.kind === 'number' && b.kind === 'number') {
          const op = n.op;
          if (op === '..') return bind(`number_range(rt, ${p}, ${a.code}, ${b.code})?`, 'numbers');
          if (op === '==' || op === '!=') emit(`rt.spend(${p}, 2)?;`);
          if (op === '/' || op === '%') {
            emit(`if ${b.code} == 0.0 { return Err(err(${p}, "Cannot divide by zero.")); }`);
          }
          const code = op === '%' ? `remainder(${a.code}, ${b.code})` : `${a.code} ${op} ${b.code}`;
          return arithmetic.has(op) ? bind(`checked(${p}, ${code})?`, 'number') : bind(code, 'boolean');
        }
        return bind(`rt.binary(${p}, ${quote(n.op)}, ${box(a)}, ${box(b)})?`);
      }
      case 'if': {
        const test = child(n.test);
        const yes = block(() => child(n.yes)), no = block(() => child(n.no));
        const kind = yes.result.kind === no.result.kind ? yes.result.kind : 'value';
        const out = id();
        open(`let ${out} = if ${condition(test, p)}`);
        append(yes.body);
        emit(kind === 'value' ? box(yes.result) : yes.result.code);
        close();
        open('else');
        append(no.body);
        emit(kind === 'value' ? box(no.result) : no.result.code);
        close(';');
        return value(out, kind);
      }
      case 'call': return call(n, env, depth);
      case 'pipe': {
        const a = expression(n.left, env, depth + 1, history);
        const capture = v => emit(`${history}.push(${box(value(v.code + '.clone()', v.kind))});`);
        if (history && n.left.kind !== 'pipe') capture(a);
        const result = call(n, env, depth, a);
        if (history) capture(result);
        return result;
      }
      default: throw new Error('Unknown expression ' + n.kind);
    }
  }

  function call(n, env, depth, piped) {
    const { name, args } = n;
    const builtin = builtins.get(name);
    const def = declarations.get(name);
    const p = loc(n);
    const unknown = `Unknown function "${name}".`;
    if (!builtin) {
      if (def?.stmt.kind !== 'fn') return fail(n, unknown);
      emit(`if until <= ${def.index} { return Err(err(${p}, ${quote(unknown)})); }`);
    }
    const arity = builtin ? builtin.arity : def.stmt.params.length;
    const count = args.length + (piped ? 1 : 0);
    if (arity !== count) {
      return fail(n, `${name} expects ${arity} argument${arity === 1 ? '' : 's'}, received ${count}` +
        (piped ? ' including the piped value.' : '.'));
    }
    if (name === 'steps') {
      if (piped || args[0].kind !== 'pipe') return fail(n, 'Wrap a pipeline in steps(), for example steps(1..4 |> sum).');
      const history = id();
      emit(`let mut ${history} = Vec::new();`);
      expression(args[0], env, depth + 1, history);
      return bind(`rt.list(${p}, ${history})?`);
    }
    if (builtin?.argumentMode === 'per-item') return transform(n, env, depth, piped);

    const values = piped ? [piped] : [];
    for (const arg of args) values.push(expression(arg, env, depth + 1));
    if (!builtin) {
      const { params, body } = def.stmt;
      if (values.every(v => v.kind === 'number') && small(body)) {
        const scope = new Map(params.map((key, i) => [key, values[i]]));
        return expression(body, scope, depth + 1);
      }
      const paramsCode = id();
      emit(`let ${paramsCode} = [${values.map(box).join(', ')}];`);
      return bind(`tavi_fn_${def.index}(rt, &globals, until, base + ${depth}, &${paramsCode})?`);
    }

    const [a, b] = values;
    if (math.has(name) && a.kind === 'number') {
      const code = name === 'round' ? `js_round(${a.code})` : `${a.code}.${name}()`;
      return bind(`checked(${p}, ${code})?`, 'number');
    }
    if (a.kind === 'numbers') {
      const xs = a.code;
      if (name === 'sum') return bind(`numeric_sum(rt, ${p}, &${xs})?`, 'number');
      if (name === 'len') {
        emit(`rt.spend(${p}, ${xs}.len())?;`);
        return bind(`${xs}.len() as f64`, 'number');
      }
      if (name === 'sort' || name === 'reverse') {
        emit(`rt.spend(${p}, ${xs}.len())?;`);
        const tmp = id();
        emit(`let mut ${tmp} = ${xs};`);
        emit(name === 'sort' ? `${tmp}.sort_by(|a, b| a.partial_cmp(b).unwrap());` : `${tmp}.reverse();`);
        return bind(`finish_numbers(rt, ${p}, ${tmp})?`, 'numbers');
      }
      if ((name === 'take' || name === 'drop') && b.kind === 'number') {
        return bind(`numeric_slice(rt, ${p}, ${xs}, ${b.code}, ${name === 'take'})?`, 'numbers');
      }
    }
    return bind(`rt.builtin(${p}, ${quote(name)}, ${box(a)}, ${b ? box(b) : 'V::Void'})?`);
  }

  function transform(n, env, depth, piped) {
    const { name, args } = n;
    const p = loc(n);
    const reducing = name === 'scan' || name === 'fold';
    const child = a => expression(a, env, depth + 1);
    const input = piped || child(args[0]);
    const packed = input.kind === 'numbers';
    let xs = input.code;
    if (!packed) {
      const source = bind(box(input));
      xs = id();
      emit(`let ${xs} = ${source.code}.items(${p})?;`);
    }
    // A non-list fails before the seed is evaluated, even for empty bodies.
    const seed = reducing && child(args[piped ? 0 : 1]);
    const body = args.at(-1);
    const it = id(), index = id(), acc = id(), out = id();
    const scope = new Map(env);
    scope.set('it', value(it, packed ? 'number' : 'value'));
    scope.set('index', value(`${index} as f64`, 'number'));
    const loopBody = () => block(() => expression(body, scope, depth + 1));
    let numericAcc = seed.kind === 'number' && small(body);
    if (reducing) scope.set('acc', value(acc, numericAcc ? 'number' : 'value'));
    let next = loopBody();
    if (numericAcc && next.result.kind !== 'number') {
      // A fold can change the type of its accumulator between iterations.
      numericAcc = false;
      scope.set('acc', value(acc));
      next = loopBody();
    }
    if (reducing) emit(`let mut ${acc} = ${numericAcc ? seed.code : box(seed)};`);
    if (name !== 'fold') emit(`let mut ${out} = Vec::with_capacity(${xs}.len());`);
    open(`for (${index}, ${it}) in ${xs}.iter().${packed ? 'copied' : 'cloned'}().enumerate()`);
    append(next.body);
    const result = next.result;
    let numbers;
    if (reducing) {
      emit(`${acc} = ${numericAcc ? result.code : box(result)};`);
      if (name === 'scan') emit(`${out}.push(${acc}.clone());`);
      numbers = numericAcc;
    } else if (name === 'keep') {
      emit(`if ${condition(result, loc(body))} { ${out}.push(${it}); }`);
      numbers = packed;
    } else {
      numbers = result.kind === 'number';
      emit(`${out}.push(${numbers ? result.code : box(result)});`);
    }
    close();
    if (name === 'fold') return value(acc, numericAcc ? 'number' : 'value');
    return numbers ? bind(`finish_numbers(rt, ${p}, ${out})?`, 'numbers') : bind(`rt.list(${p}, ${out})?`);
  }

  // Only the complete expression of a statement is considered. In particular,
  // a pipeline captured by steps() must materialize its intermediate values.
  function statementValue(node, env, until) {
    const context = { env, declarations, until, depth: 1, quote, last: until === program.length - 1 };
    const numbers = fuseIntegers(node, context);
    const fast = numbers || fuseStrings(node, context);
    if (!fast) return expression(node, env, 1);
    const fallback = block(() => expression(node, env, 1));
    const out = id();
    const kind = fallback.result.kind;
    emit(`let ${out} = if let Some(result) = (`);
    for (const line of fast.split('\n')) emit('    ' + line);
    open(')');
    emit(numbers && kind === 'value' ? 'V::Num(result)' : 'result');
    close();
    open('else');
    append(fallback.body);
    emit(fallback.result.code);
    close(';');
    return value(out, kind);
  }

  for (const { stmt, index } of declarations.values()) {
    if (stmt.kind !== 'fn') continue;
    open(`fn tavi_fn_${index}(rt: &mut Runtime, globals: &[V], until: usize, base: usize, args: &[V]) -> R<V>`);
    const scope = new Map(stmt.params.map((key, i) => [key, value(`args[${i}]`)]));
    const result = expression(stmt.body, scope, 1);
    emit(`Ok(${box(result)})`);
    close();
  }
  open(`fn tavi_run(${parameter ? 'input: f64' : ''}) -> R<(V, Vec<String>)>`);
  emit('let rt = &mut Runtime::new();');
  // Small scripts can keep globals in the stack frame. Large ones use the
  // heap so a long sequence of bindings cannot exhaust the stack.
  emit(slots <= 32
    ? `let mut globals: [V; ${slots}] = std::array::from_fn(|_| V::Void);`
    : `let mut globals: Vec<V> = vec![V::Void; ${slots}];`);
  emit('let base = 0usize;');
  const scope = new Map();
  let last = 'V::Void';
  for (const [i, stmt] of program.entries()) {
    const def = declarations.get(stmt.name);
    if (stmt.name && def?.index !== i) {
      fail(stmt, `"${stmt.name}" is already defined. Choose a new name.`);
      break;
    }
    if (stmt.kind === 'fn') { last = 'V::Void'; continue; }
    // The visibility boundary travels through calls, including recursion.
    emit(`let until = ${i}usize;`);
    const result = statementValue(stmt.value, scope, i);
    if (stmt.kind === 'let') {
      if (result.kind === 'number' || result.kind === 'boolean') scope.set(stmt.name, result);
      emit(`globals[${def.slot}] = ${box(result)};`);
      last = `globals[${def.slot}].clone()`;
    } else {
      last = bind(box(result)).code;
      if (stmt.kind === 'show') emit(`rt.show(${loc(stmt)}, &${last})?;`);
    }
  }
  emit(`Ok((${last}, std::mem::take(&mut rt.output)))`);
  close();
  return lines.join('\n');
}

// The library form lets a Rust host embed a fresh run and supply a number
// without recompilation. The standalone command always uses the script as-is.
function emitRust(source, { label = '<tavi>', input, library = false } = {}) {
  const program = syntaxTree(source);
  if (!library && input !== undefined) throw new TypeError('An input binding requires library mode.');
  const read = name => fs.readFileSync(path.join(__dirname, 'native', name + '.rs'), 'utf8');
  const header = '// Generated by Tavi. Edit the original .tavi source.\n' +
    '#![forbid(unsafe_code)]\n#![allow(dead_code, unused_variables, unused_mut, unreachable_code, unused_parens)]\n';
  const main = library ? '' : `
fn main() {
    match tavi_run() {
        Ok((_, lines)) => {
            for line in lines { println!("{}", line); }
        }
        Err(e) => {
            eprintln!("{}:{}:{}: {}", ${quote(label)}, e.line, e.column, e.message);
            std::process::exit(1);
        }
    }
}
`;
  return [header, read('runtime'), read('numeric'), read('strings'), '// Compiled Tavi program', lower(program, input), main].join('\n');
}

function buildNative(source, outputPath, { label } = {}) {
  const rust = emitRust(source, { label });
  const output = path.resolve(outputPath);
  if (fs.existsSync(output)) {
    throw Object.assign(new Error('Output already exists: ' + output), { code: 'EEXIST' });
  }
  // Build next to the destination and atomically publish a complete file.
  // linkSync refuses an existing path even if it appeared during compilation.
  const temp = fs.mkdtempSync(path.join(path.dirname(output), '.tavi-build-'));
  try {
    const src = path.join(temp, 'program.rs');
    const exe = path.join(temp, process.platform === 'win32' ? 'program.exe' : 'program');
    fs.writeFileSync(src, rust);
    const proc = spawnSync('rustc', [...RUST_FLAGS, src, '-o', exe], { encoding: 'utf8' });
    if (proc.error?.code === 'ENOENT') throw new Error('Native compilation requires rustc on PATH.');
    if (proc.error) throw proc.error;
    if (proc.status !== 0) throw new Error('rustc failed to build the program.\n' + proc.stderr.trim());
    fs.linkSync(exe, output);
    return output;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

module.exports = { emitRust, buildNative, RUST_FLAGS };
