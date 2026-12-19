'use strict';

// Fuse an integer range and a chain of total scalar operations into one
// reduction. If we cannot prove that every item succeeds, the regular
// lowerer preserves eager stage order and the location of the first error.
const skip = Symbol('use checked lowering');
const linear = require('./linear.cjs');
function requireProof(condition) {
  if (!condition) throw skip;
}

function integer(code, lo, hi = lo) {
  requireProof(Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && lo <= hi);
  return { code, lo, hi, kind: 'int' };
}
const bool = code => ({ code, kind: 'bool' });
const constant = x => ({ ...integer(`(${x}i64 as Int)`, x), line: linear.line(x, 0) });

// Narrow only when both operands fit. This makes division and remainder by
// constants cheap on targets with a widening 32-bit multiply.
function quotientOp(op, a, b) {
  if (a.lo < 0 || b.lo < 1) return `(${a.code} ${op} ${b.code})`;
  const width = Math.max(a.hi, b.hi) <= 0xffffffff ? 'u32' : 'u64';
  return `((${a.code} as ${width} ${op} ${b.code} as ${width}) as Int)`;
}

function binary(op, a, b) {
  requireProof(a.kind === 'int' && b.kind === 'int');
  const code = `(${a.code} ${op} ${b.code})`;
  switch (op) {
    case '+': return integer(code, a.lo + b.lo, a.hi + b.hi);
    case '-': return integer(code, a.lo - b.hi, a.hi - b.lo);
    case '*': {
      const corners = [a.lo*b.lo, a.lo*b.hi, a.hi*b.lo, a.hi*b.hi];
      return integer(code, Math.min(...corners), Math.max(...corners));
    }
    case '%': {
      requireProof(b.lo > 0 || b.hi < 0);
      const max = Math.max(Math.abs(b.lo), Math.abs(b.hi)) - 1;
      return integer(quotientOp(op, a, b), a.lo >= 0 ? 0 : -max, a.hi <= 0 ? 0 : max);
    }
    case '<': case '<=': case '>': case '>=': case '==': case '!=': return bool(code);
    default: throw skip;
  }
}

// A fixed endpoint bounds the other one by the language's range limit.
// Only integer-valued locals enter this path. Less common endpoint shapes
// and out-of-bounds inputs use the original checked code.
function range(n, env) {
  requireProof(n.kind === 'binary' && n.op === '..');
  function end(node) {
    if (node.kind === 'literal' && Number.isSafeInteger(node.value)) return { fixed: node.value, cost: 1 };
    if (node.kind === 'unary' && node.op === '-' && node.value.kind === 'literal' &&
        Number.isSafeInteger(node.value.value)) return { fixed: -node.value.value, cost: 2 };
    const v = node.kind === 'name' && env.get(node.name);
    requireProof(v && v.kind === 'number');
    return { variable: v.code, cost: 1 };
  }
  const a = end(n.left), b = end(n.right);
  const cost = a.cost + b.cost + 1;
  if (a.fixed !== undefined && b.fixed !== undefined) {
    const length = Math.abs(b.fixed - a.fixed) + 1;
    requireProof(length <= 10000);
    return {
      start: a.fixed, step: b.fixed >= a.fixed ? '+' : '-', length, cost,
      lo: Math.min(a.fixed,b.fixed), hi: Math.max(a.fixed,b.fixed),
      guard: 'true', count: `${length}usize`
    };
  }
  requireProof(a.fixed !== undefined && b.variable);
  const lo = a.fixed, hi = Math.min(Number.MAX_SAFE_INTEGER, lo + 9999);
  return {
    start: lo, end: b.variable, step: '+', length: hi - lo + 1, cost, lo, hi,
    guard: `${b.variable} >= ${lo}f64 && ${b.variable} <= ${hi}f64 && ${b.variable}.trunc() == ${b.variable}`,
    count: `(${b.variable} as i64 - (${lo}i64) + 1) as usize`
  };
}

// A map built from +, - and * on a regular sequence can itself be
// a polynomial in the output index. Only recognize degrees zero to two.
// The ordinary planner has already proved all intermediates safe.
function polynomial(node) {
  if (node.kind === 'literal') return { degree: 0, code: `(${node.value}i128)` };
  if (node.kind === 'name') return { degree: 1, code: node.name };
  if (node.kind === 'unary' && node.op === '-') {
    const a = polynomial(node.value);
    if (a) return { degree: a.degree, code: `(-${a.code})` };
  }
  if (node.kind !== 'binary' || !['+', '-', '*'].includes(node.op)) return null;
  const a = polynomial(node.left), b = polynomial(node.right);
  if (!a || !b) return null;
  const degree = node.op === '*' ? a.degree + b.degree : Math.max(a.degree, b.degree);
  return degree > 2 ? null : { degree, code: `(${a.code} ${node.op} ${b.code})` };
}

function series(r, stages, count, last, fixed, perItem, beforeFilter) {
  let stride = 1, offset = 0;
  if (stages[0]?.name === 'keep') {
    const test = stages[0].args[0];
    if (test.kind !== 'binary' || test.op !== '==' ||
        test.right.kind !== 'literal' || test.right.value !== 0) return null;
    const mod = test.left;
    if (mod.kind !== 'binary' || mod.op !== '%' ||
        mod.left.kind !== 'name' || mod.left.name !== 'it' ||
        mod.right.kind !== 'literal' || mod.right.value < 1 || mod.right.value > 10000) return null;
    stride = mod.right.value;
    const rem = r.start % stride;
    offset = (stride + (r.step === '+' ? -rem : rem)) % stride;
    stages = stages.slice(1);
  } else beforeFilter = 1; // Only the source range is charged before the map.
  if (stages.length > 1 || (stages.length && stages[0].name !== 'map')) return null;
  const term = stages.length ? polynomial(stages[0].args[0]) : { code: 'it' };
  if (!term) return null;
  return [
    '// Exact polynomial series',
    `let size = (n + ${stride - 1 - offset}) / ${stride};`,
    ...(last ? [] : [`rt.left -= ${fixed} + n * ${beforeFilter} + size * ${perItem - beforeFilter};`]),
    count ? 'let total = size;' :
      `let total = series_sum(size, |index| { let it = ${r.start}i128 ${r.step} (${offset} + ${stride} * index); ${term.code} });`
  ];
}

function plan(root, { env, declarations, until, last, depth }) {
  // Stage arities and the terminal operation must match exactly. Restrict
  // fusion to a complete statement value so steps() can always see its lists.
  const stages = [];
  let source = root;
  while (source.kind === 'pipe') {
    requireProof(stages.length < 24);
    stages.push(source);
    source = source.left;
  }
  const terminal = stages[0];
  const collect = terminal?.name === 'map';
  if (collect) requireProof(stages.every(stage => stage.name === 'map'));
  else {
    requireProof(terminal && !terminal.args.length && ['sum','len'].includes(terminal.name));
    stages.shift();
  }
  stages.reverse();
  const r = range(source, env);
  if (collect) requireProof(r.lo > 0);
  const init = [], body = [], finish = [];
  const phases = [];
  let branchDepth = 0;
  let cycle;
  const suffix = stages.findIndex(n => n.name === 'sort');
  const ordered = suffix < 0 ? [] : stages.splice(suffix);
  const count = terminal.name === 'len';
  let serial = 0, counted = false, narrow = true;
  // Use 32-bit lanes only if every operand, intermediate and reduction
  // fits. Exclude i32::MIN to avoid the MIN % -1 overflow case in Rust.
  function observe(x) {
    if (x.kind === 'int' && (x.lo < -2147483647 || x.hi > 2147483647)) narrow = false;
    return x;
  }
  let fixed = r.cost + 1 + stages.length + ordered.length + (collect ? 0 : 1);
  let perItem = 1, beforeFilter; // Each element in the source range.
  let visits = 0;
  const temp = () => 'f' + serial++;
  function charge(units) {
    perItem += units;
    // The preflight check proves the entire pipeline fits. A final statement
    // has no subsequent budget reader, so its remaining balance is dead.
    if (last) return;
    const previous = body.at(-1)?.match(/^used \+= (\d+);$/);
    if (previous) body.pop();
    body.push(`used += ${units + Number(previous?.[1] || 0)};`);
  }
  function bind(x) {
    observe(x);
    const code = temp();
    body.push(`let ${code} = ${x.code};`);
    return { ...x, code };
  }

  // No speculative arithmetic outside the safe integer interval. Every
  // integer operation and every partial sum must be exact in binary64.
  function scalar(node, scope) {
    requireProof(++visits <= 128);
    charge(1);
    const child = arg => scalar(arg, scope);
    switch (node.kind) {
      case 'literal': return observe(constant(node.value));
      case 'name':
        requireProof(scope.has(node.name));
        return scope.get(node.name);
      case 'unary': {
        const a = child(node.value);
        requireProof(node.op === '-' && a.kind === 'int');
        if (collect) requireProof(a.lo > 0 || a.hi < 0);
        return bind({ ...integer(`(-${a.code})`, -a.hi, -a.lo),
          line: a.line && linear.line(-a.line.first, -a.line.step, a.line.size) });
      }
      case 'binary': {
        const a = child(node.left), b = child(node.right);
        if (node.op === '==' || node.op === '!=') charge(2);
        const result = bind({ ...binary(node.op, a, b), line: linear.combine(node.op, a.line, b.line) });
        if (a.period && b.lo === b.hi) result.period = a.period;
        if (b.period && a.lo === a.hi) result.period = b.period;
        if (node.op === '*') {
          if (a.lo === a.hi) result.product = { operand: b, factor: a.lo };
          else if (b.lo === b.hi) result.product = { operand: a, factor: b.lo };
        }
        // A returned list can expose signed zero to its caller. Avoid
        // integer materialization if a negative zero could be produced.
        if (collect && node.op === '%') requireProof(a.lo >= 0);
        if (collect && node.op === '*' && (a.lo < 0 || b.lo < 0)) {
          requireProof(result.lo > 0 || result.hi < 0);
        }
        if (node.op === '%' && !branchDepth && a.lo >= 0 && a.line?.size >= r.length &&
            a.line.step > 0 && b.lo === b.hi && b.lo > 1 && b.hi <= 0x40000000) {
          phases.push({ at: body.length - 1, name: result.code,
            first: a.line.first % b.lo, step: a.line.step % b.lo, modulus: b.lo });
          result.period = linear.period(a.line.step % b.lo, b.lo);
        }
        return result;
      }
      case 'if': {
        const test = child(node.test);
        requireProof(test.kind === 'bool');
        const result = temp();
        body.push(`let ${result} = if ${test.code} {`);
        branchDepth++;
        const yes = child(node.yes);
        body.push(yes.code, '} else {');
        const no = child(node.no);
        branchDepth--;
        body.push(no.code, '};');
        requireProof(yes.kind === 'int' && no.kind === 'int');
        return { ...integer(result, Math.min(yes.lo,no.lo), Math.max(yes.hi,no.hi)),
          line: linear.branch(test.line, yes.line, no.line) };
      }
      case 'call': {
        const arg = node.args[0];
        if (node.name === 'floor' && node.args.length === 1 && arg.kind === 'binary' && arg.op === '/') {
          // A safe integer numerator divided by a positive integer cannot
          // round across the next integer boundary. Truncation equals floor
          // for nonnegative values. The division itself costs one entry.
          charge(1);
          const x = child(arg.left), y = child(arg.right);
          requireProof(x.lo >= 0 && y.lo > 0);
          const code = linear.scaledQuotient(x, y) || quotientOp('/', x, y);
          return bind({ ...integer(code, Math.floor(x.lo/y.hi), Math.floor(x.hi/y.lo)),
            line: linear.combine('/', x.line, y.line) });
        }
        const fn = declarations.get(node.name);
        requireProof(fn?.stmt.kind === 'fn' && fn.index < until && fn.stmt.params.length === node.args.length);
        const inputs = node.args.map(child);
        return scalar(fn.stmt.body, new Map(fn.stmt.params.map((p,i)=>[p,inputs[i]])));
      }
      default: throw skip;
    }
  }

  let item = observe({ ...integer('item', r.lo, r.hi),
    line: linear.line(r.start, r.step === '+' ? 1 : -1, r.length) });
  let index = { ...integer('pos', 0, r.length - 1), line: linear.line(0, 1, r.length) };
  for (const stage of stages) {
    const {name,args} = stage;
    fixed++; // The output list container, even if a filter removes every item.
    if (name === 'scan') {
      const [seed, step] = args;
      requireProof(args.length === 2 && seed.kind === 'literal' && Number.isSafeInteger(seed.value));
      requireProof(step.kind === 'binary' && step.op === '+' && step.left.kind === 'name' &&
        step.right.kind === 'name' && [step.left.name,step.right.name].sort().join() === 'acc,it');
      fixed++; // Seed expression.
      charge(3);
      const acc = temp();
      init.push(`let mut ${acc} = ${seed.value}i64 as Int;`);
      body.push(`${acc} += ${item.code};`);
      const span = binary('*', item, integer('', 0, r.length));
      if (last && !count && !ordered.length && item.period <= 256 && item.period * 2 <= r.length &&
          stages.filter(s => s.name !== 'map').length === 1) {
        observe(span);
        observe(constant(seed.value));
        cycle = { width: item.period, acc, split: body.length };
      }
      item = observe({ ...binary('+', constant(seed.value), span), code: acc });
    } else {
      requireProof((name === 'keep' || name === 'map') && args.length === 1);
      const result = scalar(args[0], new Map([['it',item],['index',index]]));
      if (name === 'map') {
        requireProof(result.kind === 'int');
        item = result;
      } else {
        requireProof(result.kind === 'bool');
        if (stage === stages[0]) beforeFilter = perItem;
        if (count && !ordered.length && stage === stages.at(-1)) {
          // A terminal filter followed by len needs only a count. Each
          // retained item pays for both list creation and consumption.
          body.push(`total += ${result.code} as Int;`);
          if (!last) finish.push('used += 2 * total as usize;');
          perItem += 2;
          counted = true;
          break;
        }
        const kept = temp(), next = temp();
        init.push(`let mut ${kept}: Int = 0;`);
        body.push(`if !${result.code} { continue; }`, `let ${next} = ${kept};`, `${kept} += 1;`);
        index = integer(next,0,r.length-1);
      }
    }
    charge(1);
  }
  if (!count && !collect) observe(binary('*', item, integer('', 0, r.length)));
  if (collect) {
    init.push('let mut values = Vec::with_capacity(n);');
    body.push(`values.push(${item.code} as f64);`);
  } else if (ordered.length) {
    // When only a sum survives, equal integers are interchangeable and the
    // selected slice can be accumulated in any order without rounding.
    let at = 0;
    requireProof(!ordered[at++].args.length);
    const descending = ordered[at]?.name === 'reverse';
    if (descending) requireProof(!ordered[at++].args.length);
    const slice = ordered[at++];
    requireProof(at === ordered.length && ['take','drop'].includes(slice?.name) && slice.args.length === 1);
    const k = slice.args[0];
    requireProof(k.kind === 'literal' && Number.isSafeInteger(k.value) && k.value >= 0);
    fixed += ordered.length + 1; // Output containers and the slice argument.
    // For dense, bounded scores, count occurrences instead of allocating
    // one slot per input item. A range never has more than 10,000 items.
    const width = item.hi - item.lo + 1;
    const dense = width <= 2048 && width <= r.length;
    if (count || dense) {
      // When the stride visits every bin once, full cycles contribute
      // equally to all counts. Only the incomplete tail needs individual
      // visits. Never skip charges for a later statement or a filter.
      const uniform = !count && last && item.period === width &&
        stages.every(s => s.name === 'map') && phases.some(p => p.name === item.code);
      if (uniform) {
        init.push('// Uniform score cycles', 'let length = n;', `let n = n % ${width};`);
      } else {
        init.push('let mut length = 0usize;');
        body.push('length += 1;');
      }
      if (!count) {
        const initial = uniform ? `(length / ${width}) as u16` : '0u16';
        init.push(`let mut bins = vec![${initial}; ${width}];`, `let low = ${item.lo}i64 as Int;`);
        body.push(`bins[(${item.code} - low) as usize] += 1;`);
      }
    } else {
      init.push('let mut values = Vec::with_capacity(n);');
      body.push(`values.push(${item.code});`);
      finish.push('let length = values.len();');
    }
    charge(descending ? 5 : 3); // Reads/writes for sort, optional reverse and slice input.
    perItem += 2;
    const take = slice.name === 'take';
    const high = descending === take;
    finish.push(`let k = length.min(${Math.min(k.value,10000)}usize);`,
      `let size = ${take ? 'k' : 'length - k'};`);
    if (!last) finish.push('used += 2 * size;'); // Slice output and terminal input.
    if (count) finish.push('let total = size as Int;');
    else if (dense) finish.push(
      'let mut left = size;', 'let mut total: Int = 0;',
      `for (offset, freq) in bins.iter().enumerate()${high ? '.rev()' : ''} {`,
      'let used = left.min(*freq as usize);',
      'total += (low + offset as Int) * used as Int;',
      'left -= used;', 'if left == 0 { break; }', '}');
    else finish.push(`let cut = ${high ? 'values.len() - size' : 'size'};`,
      'if cut > 0 && cut < values.len() { values.select_nth_unstable(cut); }',
      `let total: Int = values[${high ? 'cut..' : '..cut'}].iter().sum();`);
  } else {
    init.push('let mut total: Int = 0;');
    if (!counted) {
      charge(1); // The terminal reads one item.
      body.push(`total += ${count ? '1' : item.code};`);
    }
  }
  // The maximum charge includes both branches and assumes no item is
  // filtered out. A low budget forces exact source-ordered diagnostics.
  // Visits plus fixed entries also bound the maximum active depth.
  requireProof(visits + fixed + stages.length * 3 + depth - 1 <= 256);
  // Keep the dependent scan accumulator wide. A short inner loop lets
  // independent work from adjacent items overlap, in original item order.
  const scan = stages.some(stage => stage.name === 'scan');
  const unroll = scan && !ordered.length && r.length >= 4 && body.length <= 48;
  const iteration = [`let item = (${r.start}i64 as Int) ${r.step} pos;`, ...body];
  const loop = unroll ? [
    'let mut start: Int = 0;',
    'while start + 4 <= n as Int {',
    'for lane in 0..4 {', 'let pos = start + lane;', ...iteration, '}',
    'start += 4;', '}',
    'for pos in start..n as Int {', ...iteration, '}'
  ] : ['for pos in 0..n as Int {', ...iteration, '}'];
  const closed = !collect && !ordered.length && series(r, stages, count, last, fixed, perItem, beforeFilter);
  const independent = !collect && !ordered.length && !scan && stages.every((stage,i) =>
    stage.name === 'map' || (i === stages.length - 1 && counted));
  const blocks = independent && narrow && last && r.length >= 32 && body.length <= 48 &&
    phases.length > 0 && phases.length <= 4;
  const prefix = independent && !closed && !count && last && linear.shortcut(item.line, r);
  let selectedLoop = loop;
  if (blocks) selectedLoop = linear.blockLoop(phases, body, iteration[0]);
  if (cycle) selectedLoop = linear.scanLoop(cycle, iteration);
  const reduction = closed || [
    `type Int = ${narrow && (!scan || cycle) ? 'i32' : 'i64'};`,
    ...(last ? [] : [`let mut used = ${fixed}usize + n;`]),
    ...init, ...selectedLoop, ...finish,
    ...(last ? [] : ['rt.left -= used;'])
  ];
  const lines = [
    '{', '// Fused integer pipeline',
    `if ${r.guard} {`,
    ...(prefix ? ['// Affine prefix sum', `let size = ${prefix.count};`,
      `if size <= ${prefix.limit}f64 && rt.left >= ${fixed + prefix.limit * perItem} {`,
      `Some(${prefix.code})`, '} else {'] : []),
    `let n = ${r.count};`,
    `if rt.left >= ${fixed} + n * ${perItem} {`,
    ...reduction,
    collect ? 'Some(values)' : 'Some(total as f64)',
    '} else { None }', ...(prefix ? ['}'] : []), '} else { None }', '}'
  ];
  let indent = 0;
  return lines.map(line => {
    if (line.startsWith('}')) indent--;
    const result = '    '.repeat(indent) + line;
    if (line.endsWith('{')) indent++;
    return result;
  }).join('\n');
}

module.exports = function fuse(root, context) {
  try { return plan(root, context); }
  catch (error) {
    if (error === skip) return null;
    throw error;
  }
};
