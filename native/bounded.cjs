'use strict';

// A speculative pass for multi-stage integer computations whose only
// observable result is text. Work on i32 scalars and fixed-width rows.
// Every guard returns None to restart the original, checked program from
// scratch. No partial result, side effect or diagnostic escapes this path.
const skip = Symbol('checked lowering');
function need(ok) {
  if (!ok) throw skip;
}

function integer(lo, hi = lo) {
  need(Number.isInteger(lo) && Number.isInteger(hi) && lo >= -2147483647 && hi <= 2147483647 && lo <= hi);
  return { kind: 'int', lo, hi };
}
const bool = { kind: 'bool' };
const text = { kind: 'text' };
const row = fields => ({ kind: 'row', fields });
const isInt = x => x.kind === 'int';
const width = x => x.kind === 'row' ? x.fields.length + 1 : 1;

function merge(a,b) {
  need(a.kind === b.kind);
  if (isInt(a)) return integer(Math.min(a.lo,b.lo), Math.max(a.hi,b.hi));
  if (a.kind === 'row') {
    need(a.fields.length === b.fields.length);
    return row(a.fields.map((x,i) => merge(x,b.fields[i])));
  }
  need(a.kind === 'bool' || a.kind === 'text');
  return a.kind === 'bool' ? bool : text;
}

function plan(program, { declarations, parameter, quote }) {
  const end = program.at(-1);
  need(end && (end.kind === 'show' || end.kind === 'expr'));
  const globals = new Map(), expanding = new Set();
  let until = 0, serial = 0, visits = 0, fixed = 0, loops = 0;
  let lines = [], depth = 0;
  const id = () => 'b' + serial++;
  const emit = s => lines.push('    '.repeat(depth) + s);
  const spend = units => emit(`fuel = fuel.checked_sub(${units})?;`);
  function bind(shape, value) {
    const code = id();
    emit(`let ${code} = ${value};`);
    return { ...shape, code };
  }
  // Constant body costs are prepaid once per stage. Include both arms of
  // a branch and the largest possible filter output. This can only reject
  // a fast path early. Runtime-dependent charges use checked subtraction.
  function body(fn) {
    const outer = lines;
    lines = [];
    depth++;
    const value = fn();
    const statements = lines;
    lines = outer;
    depth--;
    return { value, statements };
  }
  function block(start, section, result, close) {
    emit(start);
    for (const statement of section.statements) lines.push(statement);
    emit('    ' + result);
    emit(close);
  }
  function string(code) {
    const result = bind(text,code);
    emit(`if ${result.code}.len() > 65536 { return None; }`);
    spend(result.code + '.len()');
    return result;
  }

  function binary(op,a,b) {
    const x = a.code, y = b.code;
    if (op === '+' && a.kind === 'text' && b.kind === 'text') {
      return string(`${x}.clone() + &${y}`);
    }
    need(isInt(a) && isInt(b));
    const code = `(${x} ${op} ${y})`;
    switch (op) {
      case '..': {
        const size = id();
        emit(`if ${y} < ${x} || ${y} as i64 - ${x} as i64 >= 10000 { return None; }`);
        emit(`let ${size} = (${y} - ${x} + 1) as usize;`);
        spend(size + ' + 1');
        return { kind:'range', start:x, length:size, item:integer(a.lo,b.hi) };
      }
      case '+': return bind(integer(a.lo+b.lo,a.hi+b.hi),code);
      case '-': return bind(integer(a.lo-b.hi,a.hi-b.lo),code);
      case '*': {
        const bounds = [a.lo*b.lo,a.lo*b.hi,a.hi*b.lo,a.hi*b.hi];
        return bind(integer(Math.min(...bounds),Math.max(...bounds)),code);
      }
      case '%':
        need(b.lo > 0);
        return bind(integer(a.lo < 0 ? 1-b.hi : 0,b.hi-1),
          a.lo >= 0 ? `(${x} as u32 % ${y} as u32) as i32` : code);
      case '==': case '!=': fixed += 2; // The runtime visits both values.
      case '>': case '<': case '>=': case '<=': return bind(bool,code);
      default: throw skip;
    }
  }

  function transform(name, xs, seed, term, scope, nesting, reduction, column) {
    need(xs.kind === 'list' || xs.kind === 'range');
    need(isInt(xs.item) || xs.item.kind === 'row');
    need(++loops <= 32);
    const count = xs.length;
    const pos = id(), item = id(), out = id(), acc = id();
    const inner = new Map(scope);
    inner.set('it',{ ...xs.item, code:item });
    inner.set('index',{ ...integer(0,9999),code:`(${pos} as i32)` });
    // Restrict the accumulator to an inductive interval, checked after
    // every transition. This leaves headroom for deltas within an update.
    const limit = 0x0fffffff;
    const bounded = v => {
      need(isInt(v) && v.lo >= -limit && v.hi <= limit);
      return integer(-limit,limit);
    };
    if (seed) {
      need(isInt(seed) || seed.kind === 'row');
      const shape = isInt(seed) ? bounded(seed) : row(seed.fields.map(bounded));
      inner.set('acc',{ ...shape,code:acc });
      emit(`let mut ${acc} = ${seed.code};`);
    }
    const before = fixed;
    const step = body(() => expr(term,inner,nesting+1));
    const next = step.value;
    const cost = fixed - before;
    need(cost <= 100000); // Count times cost also fits 32-bit usize.
    fixed = before;
    let element = next;
    if (name === 'keep') {
      need(next.kind === 'bool');
      element = xs.item;
    } else if (seed) {
      merge(seed,next);
      element = inner.get('acc');
    }
    need(isInt(element) || element.kind === 'row' || element.kind === 'text');
    const keep = name === 'keep';
    const collect = name !== 'fold';
    spend(`${count} * ${cost + (collect ? width(element) : 0)} + ${collect ? 1 : 0}`);
    const direct = collect && !keep && isInt(element);
    let ranks;
    if (reduction === 'ranks') {
      // A filter followed by projection and sort can count the selected
      // column directly. Reserve three expression visits for it[k], one
      // mapped item and both sort visits for every possible match.
      need(xs.item.kind === 'row' && Number.isInteger(column) && column >= 0 && column < xs.item.fields.length);
      const field = xs.item.fields[column];
      const span = field.hi - field.lo + 1;
      need(span <= 2048);
      spend(`6 * ${count} + 2`);
      const length = id();
      emit('// Count projected values without copying the filtered rows');
      emit(`let mut ${out} = vec![0u16; ${span}];`);
      emit(`let mut ${length} = 0usize;`);
      ranks = { kind:'ranks', item:field, code:out, length };
    } else if (reduction) {
      need(reduction === 'len' || isInt(xs.item));
      spend(count);
      emit(`let mut ${out} = 0i64;`);
    } else if (direct) emit(`let mut ${out} = vec![0i32; ${count}];`);
    else if (collect) emit(`let mut ${out} = Vec::with_capacity(${count});`);
    const load = xs.kind === 'range' ? `${xs.start} + ${pos} as i32` : `${xs.code}[${pos}]`;
    // Independent range predicates can run in parallel lanes. Visit set
    // bits from lowest to highest to keep the original order of matches.
    const blocked = keep && !reduction && xs.kind === 'range' && step.statements.length < 96 &&
      step.statements.every(s => !s.includes('?') && !s.includes('for '));
    if (blocked) {
      emit(`for block in 0..${count} / 32 {`);
      emit('    let mut mask = 0u32;');
      emit('    for lane in 0..32 {');
      emit(`        let ${pos} = block * 32 + lane;`);
      emit(`        let ${item} = ${load};`);
      for (const line of step.statements) lines.push('        ' + line);
      emit(`        mask |= (${next.code} as u32) << lane;`);
      emit('    }');
      emit('    while mask != 0 {');
      emit(`        ${out}.push(${xs.start} + (block * 32 + mask.trailing_zeros() as usize) as i32);`);
      emit('        mask &= mask - 1;');
      emit('    }');
      emit('}');
    }
    emit(`for ${pos} in ${blocked ? count + ' / 32 * 32' : '0'}..${count} {`);
    emit(`    let ${item} = ${load};`);
    for (const line of step.statements) lines.push(line);
    if (seed) {
      emit(`    ${acc} = ${next.code};`);
      const fields = isInt(next) ? [next] : next.fields;
      fields.forEach((v,i) => {
        if (v.lo >= -limit && v.hi <= limit) return;
        const x = isInt(next) ? acc : `${acc}[${i}]`;
        emit(`    if ${x}.unsigned_abs() > ${limit} { return None; }`);
      });
      if (direct) emit(`    ${out}[${pos}] = ${acc};`);
      else if (collect) emit(`    ${out}.push(${acc});`);
    } else if (ranks) {
      emit(`    if ${next.code} {`);
      emit(`        ${out}[(${item}[${column}] - (${ranks.item.lo})) as usize] += 1;`);
      emit(`        ${ranks.length} += 1;`);
      emit('    }');
    } else if (reduction) {
      const addend = reduction === 'len' ? '1i64' : item + ' as i64';
      emit(`    ${out} += if ${next.code} { ${addend} } else { 0 };`);
    } else if (keep) emit(`    if ${next.code} { ${out}.push(${item}); }`);
    else if (direct) emit(`    ${out}[${pos}] = ${next.code};`);
    else emit(`    ${out}.push(${next.code});`);
    emit('}');
    if (ranks) {
      emit(`for i in 1..${out}.len() { ${out}[i] += ${out}[i - 1]; }`);
      return ranks;
    }
    if (reduction === 'len') return bind(integer(0,10000),`${out} as i32`);
    if (reduction) return bind(integer(-2147483647,2147483647),
      `i32::try_from(${out}).ok().filter(|v| *v != i32::MIN)?`);
    if (!collect) return element;
    // At most eight numbers per row and 10,000 rows fit a list's
    // 100,000-unit ceiling. Strings also pay for their contents.
    let size;
    if (element.kind === 'text') {
      size = id();
      emit(`let ${size} = ${out}.iter().map(String::len).sum::<usize>();`);
      emit(`if ${size} + ${out}.len() + 1 > 100000 { return None; }`);
      spend(size);
    }
    return { kind:'list', item:element, code:out, length:out+'.len()', size };
  }


  function builtin(name, args) {
    const [a,b] = args;
    need(args.length === (name === 'join' ? 2 : 1));
    const literal = a.kind === 'row';
    need(literal || a.kind === 'list' || (a.kind === 'ranks' && name === 'len'));
    const xs = a.code;
    const length = literal ? `${a.fields.length}usize` : a.length;
    if (literal) fixed += a.fields.length;
    else spend(length);
    if (name === 'len') return bind(integer(0,10000),`${length} as i32`);
    if (name === 'min' || name === 'max') {
      need(literal);
      const shape = a.fields.reduce(merge);
      return bind(shape,a.fields.slice(1).reduce((x,_,i) => `${x}.${name}(${xs}[${i+1}])`,`${xs}[0]`));
    }
    if (name === 'sum') {
      need(!literal && isInt(a.item));
      // The list bound proves every partial sum is below 2^53.
      return bind(integer(-2147483647,2147483647),
        `i32::try_from(${xs}.iter().map(|&v| v as i64).sum::<i64>()).ok().filter(|v| *v != i32::MIN)?`);
    }
    if (name === 'sort') {
      need(!literal && isInt(a.item));
      spend(length+' + 1');
      const out = id();
      const span = a.item.hi - a.item.lo + 1;
      if (span <= 2048) {
        // A consumer asking only for the length or an order statistic
        // does not need a sorted copy. Prefix counts give the rank of the
        // last copy of each value. The list limit keeps counts below 2^16.
        emit('// Cumulative frequencies for order statistics');
        emit(`let mut ${out} = vec![0u16; ${span}];`);
        emit(`for &v in &${xs} { ${out}[(v - (${a.item.lo})) as usize] += 1; }`);
        emit(`for i in 1..${span} { ${out}[i] += ${out}[i - 1]; }`);
        return { kind:'ranks', item:a.item, code:out, length };
      }
      emit(`let mut ${out} = ${xs}${a.shared ? '.clone()' : ''};`);
      emit(`${out}.sort_unstable();`);
      return { kind:'list', item:a.item, code:out, length:out+'.len()' };
    }
    need(name === 'join' && b.kind === 'text');
    need(literal || isInt(a.item) || a.item.kind === 'text');
    spend(`${length} + 1${a.size ? ' + '+a.size : ''}`);
    const gaps = id();
    emit(`let ${gaps} = ${b.code}.len() * ${length}.saturating_sub(1);`);
    emit(`if ${gaps} > 65536 { return None; }`);
    if (a.size) return string(`${xs}.join(&${b.code})`);
    const out = id();
    emit(`let mut ${out} = String::with_capacity(${gaps} + 4 * ${length});`);
    emit(`for (i, &v) in ${xs}.iter().enumerate() {`);
    emit(`    if i != 0 { ${out}.push_str(&${b.code}); }`);
    emit(`    append_decimal(&mut ${out}, v as i64);`);
    emit('}');
    return string(out);
  }

  function expr(n, scope, nesting) {
    need(++visits <= 1024 && nesting <= 128);
    fixed++;
    const child = arg => expr(arg,scope,nesting+1);
    switch (n.kind) {
      case 'name': {
        const v = scope.get(n.name);
        need(v && v.kind !== 'text');
        return { ...v,shared:true };
      }
      case 'literal':
        if (n === parameter?.value) {
          emit('if !(0.0..=10000.0).contains(&input) || input.trunc() != input { return None; }');
          return bind(integer(0,10000),'input as i32');
        }
        if (typeof n.value === 'string') {
          need(/^[\x00-\x7f]*$/.test(n.value) && n.value.length <= 65536);
          fixed += n.value.length;
          return bind(text,quote(n.value)+'.to_owned()');
        }
        return bind(integer(n.value),n.value+'i32');
      case 'unary': {
        const x = child(n.value);
        need(n.op === '-' && isInt(x));
        return bind(integer(-x.hi,-x.lo),'-'+x.code);
      }
      case 'list': {
        need(n.items.length >= 1 && n.items.length <= 8);
        const fields = n.items.map(child);
        need(fields.every(isInt));
        fixed += 1 + fields.length;
        return bind(row(fields),'['+fields.map(v => v.code).join(', ')+']');
      }
      case 'index': {
        const a = child(n.target), i = child(n.index);
        need(isInt(i));
        if (a.kind === 'row') {
          need(i.lo === i.hi && i.lo >= 0 && i.hi < a.fields.length);
          return bind(a.fields[i.lo],`${a.code}[${i.lo}]`);
        }
        if (a.kind === 'ranks') {
          emit(`if ${i.code} as usize >= ${a.length} { return None; }`);
          return bind(a.item,`(${a.item.lo}i32) + ${a.code}.partition_point(|&n| n <= ${i.code} as u16) as i32`);
        }
        need(a.kind === 'list' && isInt(a.item));
        return bind(a.item,`*${a.code}.get(${i.code} as usize)?`);
      }
      case 'binary': {
        const a = child(n.left);
        if (n.op === 'and' || n.op === 'or') {
          const b = body(() => child(n.right));
          need(a.kind === 'bool' && b.value.kind === 'bool');
          const code = id();
          block(`let ${code} = ${a.code} ${n.op === 'and' ? '&&' : '||'} {`,b,b.value.code,'};');
          return { ...bool,code };
        }
        return binary(n.op,a,child(n.right));
      }
      case 'if': {
        const condition = child(n.test);
        need(condition.kind === 'bool');
        const yes = body(() => child(n.yes)), no = body(() => child(n.no));
        const shape = merge(yes.value,no.value);
        const code = id();
        block(`let ${code} = if ${condition.code} {`,yes,yes.value.code,'}');
        block('else {',no,no.value.code,'};');
        return { ...shape,code };
      }
      case 'pipe':
      case 'call': {
        const {name} = n;
        const args = n.kind === 'pipe' ? [n.left,...n.args] : n.args;
        if (name === 'sort' && args.length === 1 && args[0].kind === 'pipe' &&
            args[0].name === 'map' && args[0].args.length === 1) {
          const filter = args[0].left, projection = args[0].args[0];
          if (filter.kind === 'pipe' && filter.name === 'keep' && filter.args.length === 1 &&
              projection.kind === 'index' && projection.target.kind === 'name' &&
              projection.target.name === 'it' && projection.index.kind === 'literal') {
            fixed += 2; // The keep and map nodes.
            const xs = expr(filter.left,scope,nesting+3);
            return transform('keep',xs,null,filter.args[0],scope,nesting+2,'ranks',projection.index.value);
          }
        }
        if ((name === 'len' || name === 'sum') && args.length === 1 &&
            args[0].kind === 'pipe' && args[0].name === 'keep' && args[0].args.length === 1) {
          fixed++; // The keep node itself still consumes a work unit.
          const xs = expr(args[0].left,scope,nesting+2);
          return transform('keep',xs,null,args[0].args[0],scope,nesting+1,name);
        }
        if (['floor','ceil'].includes(name)) {
          need(args.length === 1 && args[0].kind === 'binary' && args[0].op === '/');
          fixed++;
          const x = expr(args[0].left,scope,nesting+2);
          const y = expr(args[0].right,scope,nesting+2);
          need(isInt(x) && isInt(y) && x.lo >= 0 && y.lo > 0);
          // Both inputs fit in 31 bits. Rounding in binary64 cannot
          // reach the next integer unless the result is already integral.
          const code = name === 'ceil' ? `(${x.code} as u32 + ${y.code} as u32 - 1)` : `(${x.code} as u32)`;
          return bind(integer(0,Math.ceil(x.hi/y.lo)),`(${code} / ${y.code} as u32) as i32`);
        }
        if (['map','keep','fold','scan'].includes(name)) {
          const reduce = name === 'fold' || name === 'scan';
          need(args.length === (reduce ? 3 : 2));
          return transform(name,child(args[0]),reduce && child(args[1]),args.at(-1),scope,nesting);
        }
        const values = args.map(child);
        const def = declarations.get(name);
        if (!def) return builtin(name,values);
        need(def.stmt.kind === 'fn' && def.index < until && !expanding.has(def));
        need(def.stmt.params.length === values.length);
        const bindings = new Map(globals);
        def.stmt.params.forEach((key,i) => bindings.set(key,values[i]));
        expanding.add(def);
        const result = expr(def.stmt.body,bindings,nesting+1);
        expanding.delete(def);
        return result;
      }
      default: throw skip;
    }
  }

  emit('let mut fuel = 2_000_000usize;');
  for (; until < program.length-1; until++) {
    const stmt = program[until];
    need(declarations.get(stmt.name)?.index === until);
    if (stmt.kind === 'fn') continue;
    need(stmt.kind === 'let');
    globals.set(stmt.name,expr(stmt.value,globals,1));
  }
  const result = expr(end.value,globals,1);
  need(result.kind === 'text' && loops);
  emit(`if fuel < ${fixed} { return None; }`);
  emit(`Some(${result.code})`);
  return [
    '// Bounded integer and row pipeline',
    'if let Some(value) = (|| -> Option<String> {',
    ...lines.map(line => '    '+line),
    '})() {',
    '    let units = value.len();',
    end.kind === 'show' ? '    let lines = vec![value.clone()];' : '    let lines = Vec::new();',
    '    return Ok((V::Str(Rc::new(Text { value, units })), lines));',
    '}'
  ];
}

module.exports = function bounded(program, context) {
  try { return plan(program,context); }
  catch (error) {
    if (error === skip) return null;
    throw error;
  }
};

