'use strict';

// Track a straight-line prefix of an integer stream. For 0 <= i < size
// the value is exactly first + i * step. A shorter prefix is still useful
// when the end of the range is supplied by the host at run time.
function line(first, step, size = 10000) {
  if (Number.isSafeInteger(first) && Number.isSafeInteger(step) && size >= 1) {
    return { first, step, size };
  }
}

function combine(op, a, b) {
  if (!a || !b) return;
  const n = Math.min(a.size, b.size);
  const x = a.first, y = b.first, dx = a.step, dy = b.step;
  switch (op) {
    case '+': return line(x + y, dx + dy, n);
    case '-': return line(x - y, dx - dy, n);
    case '*':
      if (!dy) return line(x * y, dx * y, n);
      if (!dx) return line(x * y, x * dy, n);
      break;
    case '%':
      if (x >= 0 && dx >= 0 && !dy && y > 0) {
        const first = x % y, step = dx % y;
        const size = step ? Math.floor((y - 1 - first) / step) + 1 : n;
        return line(first, step, Math.min(n, size));
      }
      break;
    case '/':
      if (!dy && y > 0 && dx % y === 0) return line(Math.floor(x / y), dx / y, n);
      break;
    case '>': case '>=': return combine(op === '>' ? '<' : '<=', b, a);
    case '<': case '<=': {
      // The difference is monotone. Binary search for the first item
      // whose branch differs. Both operands were proved safe by fusion.
      const test = op === '<' ? (u,v) => u < v : (u,v) => u <= v;
      const truth = test(x, y);
      if (![x,y,dx,dy].every(v => Math.abs(v) <= 0x7fffffff)) return;
      let lo = 1, hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (test(x + mid * dx, y + mid * dy) === truth) lo = mid + 1;
        else hi = mid;
      }
      return { truth, size: lo };
    }
  }
}

function branch(test, yes, no) {
  if (!test) return;
  const chosen = test.truth ? yes : no;
  if (chosen) return line(chosen.first, chosen.step, Math.min(chosen.size, test.size));
}

// For nonnegative x, replace floor(x*p/q) by (x*m) >> shift only
// when the upward rounding error is strictly less than 1/q for every
// input, and the multiplication fits one 32-bit lane. An exact quotient
// is unchanged, and the nearest possible next boundary is at least 1/q.
function scaledQuotient(x, y) {
  if (!x.product || y.lo !== y.hi || y.lo <= 1) return;
  const { operand, factor } = x.product;
  if (operand.lo < 0 || operand.hi > 0xffffffff || factor <= 0) return;
  const p = BigInt(factor), q = BigInt(y.lo), high = BigInt(operand.hi);
  for (let shift = 0; shift <= 31; shift++) {
    const scale = 1n << BigInt(shift);
    const m = (p * scale + q - 1n) / q;
    if (m > 0xffffffffn || high * m > 0xffffffffn) return;
    if (high * (q * m - p * scale) < scale) {
      return `(((${operand.code} as u32 * ${m}u32) >> ${shift}) as Int)`;
    }
  }
}

// When every map stays affine, the sum is count times the midpoint.
// Restrict coefficients to i32 so the half-integer and product are exact
// in binary64, even for the longest Tavi range. Leave the final item
// budget check to the caller, which has proved an upper bound on cost.
function shortcut(term, r) {
  if (!term || term.size < 2 || !r.end || r.step !== '+') return;
  if (Math.max(Math.abs(term.first), Math.abs(term.step), Math.abs(r.start)) > 0x7fffffff) return;
  const n = term.size;
  if ((Math.abs(term.first) + (n - 1) * Math.abs(term.step)) * n > Number.MAX_SAFE_INTEGER) return;
  return {
    limit: n,
    count: `(${r.end} - (${r.start - 1}f64))`,
    code: `size * (${term.first}f64 + (size - 1.0) * (${term.step / 2}f64))`
  };
}

// A uniformly advancing residue can be updated by addition and one
// conditional subtraction. Track independent lanes for a whole block.
// Seed each lane from the induction variable, never from a runtime result.
function blockLoop(phases, body, item) {
  const width = 32;
  const init = [`let mut sums = [0i32; ${width}];`];
  const parallel = body.slice();
  // The range proof also bounds each lane's partial sum. Keep them
  // independent until the end of the last complete block.
  parallel[parallel.length - 1] = parallel.at(-1).replace('total +=', 'sums[lane] +=');
  for (const [k, phase] of phases.entries()) {
    const {at, name, first, step, modulus} = phase;
    const values = Array.from({length:width}, (_, i) => (first + i * step) % modulus);
    const delta = width * step % modulus;
    const state = 'phase' + k;
    const storage = modulus <= 65536 ? 'u16' : 'Int';
    init.push(`let mut ${state}: [${storage}; ${width}] = [${values.join(', ')}];`);
    parallel[at] = `let ${name} = ${state}[lane] as Int; ${state}[lane] = { let s = ${name} + ${delta}; if s >= ${modulus} { s - ${modulus} } else { s } } as ${storage};`;
  }
  return [
    '// Modular induction variables', ...init, 'let mut start: Int = 0;',
    `while start + ${width} <= n as Int {`, `for lane in 0..${width} {`,
    'let pos = start + lane as Int;', item, ...parallel, '}',
    `start += ${width};`, '}',
    'total += sums.into_iter().sum::<Int>();',
    'for pos in start..n as Int {', item, ...body, '}'
  ];
}

// Adding the stride cycles through modulus/gcd(stride, modulus) residues.
function period(step, modulus) {
  let a = step, b = modulus;
  while (b) [a, b] = [b, a % b];
  return modulus / a;
}

// For periodic increments, compute one period of prefix sums from zero.
// The true accumulator at every position is the offset plus the value at
// the start of its period. Post-scan maps still see the original index.
function scanLoop({ width, acc, split }, iteration) {
  const prefix = iteration.slice(0, split + 1);
  const suffix = iteration.slice(split + 1);
  return [
    '// Periodic scan offsets',
    'let mut start: Int = 0;',
    `if n >= ${width} {`,
    `let mut offsets: [Int; ${width}] = [0; ${width}];`,
    '{', `let mut ${acc}: Int = 0;`, `for pos in 0..${width} as Int {`,
    ...prefix, `offsets[pos as usize] = ${acc};`, '}', '}',
    `while start + ${width} <= n as Int {`,
    'for (lane, &offset) in offsets.iter().enumerate() {',
    'let pos = start + lane as Int;', `let ${acc} = ${acc} + offset;`,
    ...suffix, '}',
    `${acc} += offsets[${width - 1}];`, `start += ${width};`, '}', '}',
    'for pos in start..n as Int {', ...iteration, '}'
  ];
}

module.exports = { line, combine, branch, shortcut, blockLoop, scaledQuotient, period, scanLoop };
