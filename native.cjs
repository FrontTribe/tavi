'use strict';

// Ahead-of-time compiler. Generated functions and loops operate directly on
// native values. Nothing in the executable parses source or dispatches bytecode.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { syntaxTree, language, LanguageError } = require('./tavi.cjs');
const fuseIntegers = require('./native/fusion.cjs');
const bounded = require('./native/bounded.cjs');
const fuseStrings = require('./native/strings.cjs');
const RUST_FLAGS = Object.freeze(['--edition=2021', '-C', 'opt-level=3', '-C', 'codegen-units=1']);
const types = { number: 'f64', boolean: 'bool', numbers: 'Vec<f64>', value: 'V' };
// Static shapes are internal to code generation. A different branch or
// accumulator shape always falls back to the ordinary dynamic value.
for (let width = 1; width <= 8; width++) {
  types['row' + width] = `[f64; ${width}]`;
  types['rows' + width] = `Vec<[f64; ${width}]>`;
}
const isRow = kind => /^row[1-8]$/.test(kind);
const isRows = kind => /^rows[1-8]$/.test(kind);
const flat = kind => kind === 'numbers' || isRow(kind);
const ownedCode = v => v.borrowed ? `${v.code}.clone()` : v.code;
const vector = v => isRow(v.kind) ? `${v.code}.to_vec()` : ownedCode(v);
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
  if (flat(v.kind)) return `rt.pack(${vector(v)})`;
  if (isRows(v.kind)) return `pack_rows(rt, &${v.code})`;
  return v.code;
}

function condition(v, p) {
  return v.kind === 'boolean' ? v.code : `${box(v)}.boolean(${p})?`;
}

// Small scalar expressions also qualify for inlining inside helper functions.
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

function lower(program, input, jsonInput) {
  const builtins = new Map(Object.entries(language.builtins));
  const declarations = new Map();
  const globalsRead = new Set();
  const scope = new Map();
  const expanding = new Set();
  let expansionBudget = 0;
  // Only materialize a boxed global when a separately emitted function can
  // read it. Local parameters that share a global name are harmless here.
  function inspect(root, readNames) {
    let size = 0;
    const pending = [root];
    while (pending.length) {
      const node = pending.pop();
      if (readNames && node.kind === 'name') globalsRead.add(node.name);
      if (node.kind) size++;
      for (const child of Object.values(node)) {
        if (child && typeof child === 'object') pending.push(child);
      }
    }
    return size;
  }
  let slots = 0;
  program.forEach((stmt, i) => {
    if (!stmt.name || stmt.name === 'pi' || builtins.has(stmt.name) || declarations.has(stmt.name)) return;
    declarations.set(stmt.name, { stmt, index: i, slot: stmt.kind === 'let' ? slots++ : null,
      size: stmt.kind === 'fn' ? inspect(stmt.body, true) : 0 });
  });
  const external = jsonInput && !declarations.has('input');
  if (external) declarations.set('input', { stmt: { kind: 'let' }, slot: slots++ });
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

  const schemas = program.filter(stmt => stmt.schema).sort((a, b) => a.name < b.name ? -1 : 1);
  if (schemas.length) {
    emit('const SCHEMAS: Schemas = &[');
    for (const stmt of schemas) {
      const fields = stmt.schema.map(f => `(${quote(f.name)}, ${quote(f.type)})`).join(', ');
      emit(`    (${quote(stmt.name)}, &[${fields}]),`);
    }
    emit('];');
  }
  function check(n, v) {
    const data = box({ ...v, borrowed: true });
    emit(`rt.check(${loc(n)}, &${data}, ${quote(n.type)}, ${quote(n.name)}, ${schemas.length ? 'SCHEMAS' : '&[]'})?;`);
  }

  function expression(n, env, depth, history) {
    const p = loc(n);
    emit(`enter(rt, ${p}, base + ${depth})?;`);
    if (depth > 256) return fail(n, 'Nesting limit reached. Check for runaway recursion.');
    const child = a => expression(a, env, depth + 1);
    switch (n.kind) {
      case 'literal':
        if (n.value === null) return bind('V::Null');
        if (typeof n.value === 'string') return bind(`rt.string(${p}, ${quote(n.value)}.to_owned())?`);
        if (n === parameter?.value) return bind(`checked(${p}, input)?`, 'number');
        return bind(String(n.value) + (typeof n.value === 'number' ? 'f64' : ''), typeof n.value);
      case 'name': {
        const local = env.get(n.name);
        if (local) {
          // A name can be indexed or iterated many times. Borrow the
          // immutable buffer and copy only for a consuming operation.
          if (local.kind === 'numbers' || isRows(local.kind)) return { ...local, borrowed: true };
          const copy = local.kind === 'number' || local.kind === 'boolean';
          return bind(copy ? local.code : `${local.code}.clone()`, local.kind);
        }
        if (n.name === 'pi') return bind('std::f64::consts::PI', 'number');
        const def = declarations.get(n.name);
        const msg = `Unknown name "${n.name}".`;
        if (def?.stmt.kind !== 'let') return fail(n, msg);
        if (def.index !== undefined) emit(`if until <= ${def.index} { return Err(err(${p}, ${quote(msg)})); }`);
        return bind(`globals[${def.slot}].clone()`);
      }
      case 'record': {
        const fields = n.items.map((item, i) => `(${quote(n.keys[i])}.to_owned(), ${box(child(item))})`);
        return bind(`rt.dictionary(${p}, BTreeMap::from([${fields.join(', ')}]))?`);
      }
      case 'check': {
        if (n.checks) {
          for (const param of n.checks) check(param, env.get(param.name));
          return child(n.value);
        }
        const result = child(n.value);
        check(n, result);
        return result;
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
        if (packed && items.length >= 1 && items.length <= 8) {
          emit(`rt.spend(${p}, ${items.length + 1})?;`);
          return bind(`[${items.map(v => v.code).join(', ')}]`, 'row' + items.length);
        }
        const vec = `vec![${items.map(v => packed ? v.code : box(v)).join(', ')}]`;
        return packed ? bind(`finish_numbers(rt, ${p}, ${vec})?`, 'numbers')
          : bind(`rt.list(${p}, ${vec})?`);
      }
      case 'index': {
        const a = child(n.target), i = child(n.index);
        if ((flat(a.kind) || isRows(a.kind)) && i.kind === 'number') {
          return bind(`numeric_at(${p}, &${a.code}, ${i.code})?`,
            isRows(a.kind) ? 'row' + a.kind.slice(4) : 'number');
        }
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
        emit(kind === 'value' ? box(yes.result) : ownedCode(yes.result));
        close();
        open('else');
        append(no.body);
        emit(kind === 'value' ? box(no.result) : ownedCode(no.result));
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
      // Specialize short, nonrecursive call chains at script scope. Preserve
      // the definition's lexical scope, including any numeric globals. Bound
      // total expansion so a branching call graph cannot grow exponentially.
      if (def.size <= 128 && def.size <= expansionBudget && expanding.size < 8 &&
          !expanding.has(def) && values.every(v => v.kind !== 'value')) {
        expansionBudget -= def.size;
        const bindings = new Map(scope);
        params.forEach((key, i) => bindings.set(key, values[i]));
        expanding.add(def);
        const result = expression(body, bindings, depth + 1);
        expanding.delete(def);
        return result;
      }
      if (values.every(v => v.kind === 'number') && small(body)) {
        const scope = new Map(params.map((key, i) => [key, values[i]]));
        return expression(body, scope, depth + 1);
      }
      const paramsCode = id();
      emit(`let ${paramsCode} = [${values.map(box).join(', ')}];`);
      return bind(`tavi_fn_${def.index}(rt, &globals, until, base + ${depth}, &${paramsCode})?`);
    }

    const [a, b] = values;
    if (name === 'put') return bind(`rt.put(${p}, &${box(a)}, &${box(b)}, ${box(values[2])})?`);
    if (math.has(name) && a.kind === 'number') {
      const code = name === 'round' ? `js_round(${a.code})` : `${a.code}.${name}()`;
      return bind(`checked(${p}, ${code})?`, 'number');
    }
    if (flat(a.kind)) {
      const xs = a.code;
      if (name === 'sum') return bind(`numeric_sum(rt, ${p}, &${xs})?`, 'number');
      if (name === 'min' || name === 'max') {
        return bind(`numeric_extreme(rt, ${p}, &${xs}, ${name === 'min'})?`, 'number');
      }
      if (name === 'join' && b.kind === 'value') return bind(`join_numbers(rt, ${p}, &${xs}, &${b.code})?`);
      if (name === 'len') {
        emit(`rt.spend(${p}, ${xs}.len())?;`);
        return bind(`${xs}.len() as f64`, 'number');
      }
      if (name === 'sort' || name === 'reverse') {
        emit(`rt.spend(${p}, ${xs}.len())?;`);
        const tmp = id();
        emit(`let mut ${tmp} = ${vector(a)};`);
        emit(name === 'sort' ? `${tmp}.sort_by(|a, b| a.partial_cmp(b).unwrap());` : `${tmp}.reverse();`);
        return bind(`finish_numbers(rt, ${p}, ${tmp})?`, 'numbers');
      }
      if ((name === 'take' || name === 'drop') && b.kind === 'number') {
        return bind(`numeric_slice(rt, ${p}, ${vector(a)}, ${b.code}, ${name === 'take'})?`, 'numbers');
      }
    }
    if (isRows(a.kind) && name === 'len') {
      emit(`rt.spend(${p}, ${a.code}.len())?;`);
      return bind(`${a.code}.len() as f64`, 'number');
    }
    return bind(`rt.builtin(${p}, ${quote(name)}, ${box(a)}, ${b ? box(b) : 'V::Void'})?`);
  }

  function transform(n, env, depth, piped) {
    const { name, args } = n;
    const p = loc(n);
    const reducing = name === 'scan' || name === 'fold';
    const child = a => expression(a, env, depth + 1);
    const input = piped || child(args[0]);
    const packed = flat(input.kind) || isRows(input.kind);
    const element = isRows(input.kind) ? 'row' + input.kind.slice(4) : packed ? 'number' : 'value';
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
    scope.set('it', value(it, element));
    scope.set('index', value(`${index} as f64`, 'number'));
    const loopBody = () => block(() => expression(body, scope, depth + 1));
    let accKind = reducing && (seed.kind === 'number' || isRow(seed.kind)) &&
      (small(body) || body.kind === 'call' || body.kind === 'list') ? seed.kind : 'value';
    if (reducing) scope.set('acc', value(acc, accKind));
    let next = loopBody();
    if (accKind !== 'value' && next.result.kind !== accKind) {
      // A fold can change the type of its accumulator between iterations.
      accKind = 'value';
      scope.set('acc', value(acc));
      next = loopBody();
    }
    if (reducing) emit(`let mut ${acc} = ${accKind !== 'value' ? seed.code : box(seed)};`);
    if (name !== 'fold') emit(`let mut ${out} = Vec::with_capacity(${xs}.len());`);
    open(`for (${index}, ${it}) in ${xs}.iter().${packed ? 'copied' : 'cloned'}().enumerate()`);
    append(next.body);
    const result = next.result;
    let outputKind;
    if (reducing) {
      emit(`${acc} = ${accKind !== 'value' ? result.code : box(result)};`);
      if (name === 'scan') emit(`${out}.push(${acc}.clone());`);
      outputKind = accKind;
    } else if (name === 'keep') {
      emit(`if ${condition(result, loc(body))} { ${out}.push(${it}); }`);
      outputKind = element;
    } else {
      outputKind = result.kind === 'number' || isRow(result.kind) ? result.kind : 'value';
      emit(`${out}.push(${outputKind !== 'value' ? result.code : box(result)});`);
    }
    close();
    if (name === 'fold') return value(acc, accKind);
    if (isRow(outputKind)) return bind(`finish_rows(rt, ${p}, ${out})?`, 'rows' + outputKind.slice(3));
    return outputKind === 'number' ? bind(`finish_numbers(rt, ${p}, ${out})?`, 'numbers') : bind(`rt.list(${p}, ${out})?`);
  }

  // Only a statement value or the input to its outer fold/scan qualifies.
  // A pipeline captured by steps() must materialize its intermediate values.
  function statementValue(node, env, until, depth = 1) {
    const context = { env, declarations, until, depth, quote,
      last: depth === 1 && until === program.length - 1 };
    const numbers = fuseIntegers(node, context);
    const fast = numbers || fuseStrings(node, context);
    if (!fast) {
      if (depth === 1 && node.kind === 'pipe' && ['scan','fold'].includes(node.name) &&
          node.left.kind === 'pipe' && node.left.name === 'map') {
        emit(`enter(rt, ${loc(node)}, base + 1)?;`);
        return call(node, env, 1, statementValue(node.left, env, until, 2));
      }
      return expression(node, env, depth);
    }
    const fallback = block(() => expression(node, env, depth));
    const out = id();
    const kind = fallback.result.kind;
    emit(`let ${out} = if let Some(result) = (`);
    for (const line of fast.split('\n')) emit('    ' + line);
    open(')');
    if (numbers && kind === 'value') emit(node.name === 'map' ? 'rt.pack(result)' : 'V::Num(result)');
    else emit('result');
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
  const entry = lines.length;
  expansionBudget = 4096;
  open(`fn tavi_run(${parameter ? 'input: f64' : ''}) -> R<(V, Vec<String>)>`);
  const fast = !jsonInput && bounded(program, { declarations, parameter, quote });
  if (fast) for (const line of fast) emit(line);
  emit('let rt = &mut Runtime::new();');
  // Small scripts can keep globals in the stack frame. Large ones use the
  // heap so a long sequence of bindings cannot exhaust the stack.
  emit(slots <= 32
    ? `let mut globals: [V; ${slots}] = std::array::from_fn(|_| V::Void);`
    : `let mut globals: Vec<V> = vec![V::Void; ${slots}];`);
  if (jsonInput) {
    // Reserve line zero for stdin failures, including value validation.
    // These have no source location in a module, even when it starts at 1.
    const assign = external ? `globals[${declarations.get('input').slot}] = ` : '';
    const convert = external ? '.and_then(|v| v.into_tavi(rt))' : '';
    emit(`${assign}read_json_input()${convert}.map_err(|mut e| { e.line = 0; e })?;`);
  }
  emit('let base = 0usize;');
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
      if (result.kind !== 'value') scope.set(stmt.name, result);
      if (result.kind === 'value' || globalsRead.has(stmt.name)) {
        const owned = result.kind === 'numbers' ? value(result.code + '.clone()', 'numbers') : result;
        emit(`globals[${def.slot}] = ${box(owned)};`);
        last = `globals[${def.slot}].clone()`;
      } else last = box(result);
    } else {
      last = bind(box(result)).code;
      if (stmt.kind === 'show') emit(`rt.show(${loc(stmt)}, &${last})?;`);
    }
  }
  emit(`Ok((${last}, std::mem::take(&mut rt.output)))`);
  close();
  // Keep the short arithmetic path visible to the caller, even when the
  // slower checked fallback makes the entry function too large to inline.
  if (lines.some(line => line.trim() === '// Affine prefix sum')) lines.splice(entry, 0, '#[inline(always)]');
  return lines.join('\n');
}

// Compact the module line map into contiguous runs. Never write the build
// machine's absolute source paths into a distributable executable.
function diagnosticLocation(label, locations) {
  if (locations === undefined) return `(${quote(label)}, e.line)`;
  if (!Array.isArray(locations)) throw new TypeError('Expected an array of source locations.');
  const basename = file => file.split(/[\\/]/).at(-1);
  const intervals = [];
  for (let i = 0; i < locations.length; i++) {
    const loc = locations[i];
    if (loc == null) continue;
    if (typeof loc.file !== 'string' || !Number.isSafeInteger(loc.line) || loc.line < 1) {
      throw new TypeError('Invalid source location at line ' + (i + 1) + '.');
    }
    const prev = intervals.at(-1);
    if (prev && prev.file === loc.file && prev.end === i && prev.original + i + 1 - prev.start === loc.line) {
      prev.end++;
    } else intervals.push({ file: loc.file, original: loc.line, start: i + 1, end: i + 1 });
  }
  const arms = intervals.map(({file, original, start, end}) =>
    `    ${start}..=${end} => (${quote(basename(file))}, e.line - ${start} + ${original}),`);
  return ['match e.line {', ...arms, `    _ => (${quote(basename(label))}, e.line),`, '}'].join('\n            ');
}

// Library mode accepts an optional numeric parameter. Standalone programs
// can independently opt in to JSON input and JSON output.
function emitRust(source, { label = '<tavi>', input, library = false,
  jsonInput = false, jsonOutput = false, locations } = {}) {
  const program = syntaxTree(source);
  if (!library && input !== undefined) throw new TypeError('An input binding requires library mode.');
  if (library && (jsonInput || jsonOutput)) throw new TypeError('JSON streams require a standalone executable.');
  const read = name => fs.readFileSync(path.join(__dirname, 'native', name + '.rs'), 'utf8');
  const header = '// Generated by Tavi. Edit the original .tavi source.\n' +
    '#![forbid(unsafe_code)]\n#![allow(dead_code, unused_variables, unused_mut, unreachable_code, unused_parens)]\n';
  const output = jsonOutput ? `let mut json = String::new();
            if matches!(value, V::Void) { json.push_str("null"); }
            else { value.write_to(&mut json, true); }
            println!("{}", json);` : 'for line in lines { println!("{}", line); }';
  const where = library ? '' : diagnosticLocation(label, locations);
  const location = jsonInput ? `if e.line == 0 { ("<stdin>", 1) } else { ${where} }` : where;
  const report = jsonOutput ? `let mut diagnostic = String::new();
            if e.line == 0 {
                diagnostic.push_str(${quote('{"code":"INPUT","message":')});
            } else {
                diagnostic.push_str(${quote('{"code":"T100","file":')});
                quote(&mut diagnostic, file);
                diagnostic.push_str(&format!(${quote(',"line":{},"column":{},"message":')}, line, e.column));
            }
            quote(&mut diagnostic, &e.message);
            diagnostic.push('}');
            eprintln!("{}", diagnostic);` : 'eprintln!("{}:{}:{}: {}", file, line, e.column, e.message);';
  const main = library ? '' : `
fn main() {
    match tavi_run() {
        Ok((value, lines)) => {
            ${output}
        }
        Err(e) => {
            let (file, line) = ${location};
            ${report}
            std::process::exit(1);
        }
    }
}
`;
  return [header, read('runtime'), read('numeric'), read('strings'), ...(jsonInput ? [read('json')] : []),
    '// Compiled Tavi program', lower(program, input, jsonInput), main].join('\n');
}

function buildNative(source, outputPath, { label, jsonInput, jsonOutput, locations } = {}) {
  const rust = emitRust(source, { label, jsonInput, jsonOutput, locations });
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
