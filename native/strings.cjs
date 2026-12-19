'use strict';

// Recognize join(map(range, template), separator) in either spelling. Only
// expressions whose complete cost and output size can be calculated before
// building any item are eligible. No user expressions run during planning.
function argumentsOf(node, name, count) {
  if (node.name !== name || !['call', 'pipe'].includes(node.kind)) return null;
  const args = node.kind === 'pipe' ? [node.left, ...node.args] : node.args;
  return args.length === count ? args : null;
}

function endpoint(node, env) {
  let sign = false, entries = 1;
  while (node.kind === 'unary' && node.op === '-') {
    node = node.value;
    sign = !sign;
    entries++;
  }
  let code;
  if (node.kind === 'literal' && typeof node.value === 'number') code = String(node.value) + 'f64';
  else if (node.kind === 'name' && env.get(node.name)?.kind === 'number') code = env.get(node.name).code;
  else return null;
  return { code: sign ? `-(${code})` : code, entries };
}

// A width is a linear combination of UTF-16 literal units, the width of
// the current number and the width of its index. Every intermediate string
// contributes its own width to the execution budget, including case changes.
const add = (a, b) => a.map((n, i) => n + b[i]);

function planTemplate(root) {
  const parts = [];
  let work = [0, 0, 0], entries = 0, depth = 0, bytes = 0;
  function walk(node, level, casing) {
    if (++entries > 64) return null;
    depth = Math.max(depth, level);
    let width;
    if (node.kind === 'literal' && typeof node.value === 'string') {
      let text = node.value;
      if (casing) {
        if (/[^\x00-\x7f]/.test(text)) return null;
        text = casing === 'upper' ? text.toUpperCase() : text.toLowerCase();
      }
      bytes += Buffer.byteLength(text);
      if (text) parts.push({ text });
      width = [text.length, 0, 0];
    } else if (node.kind === 'binary' && node.op === '+') {
      const left = walk(node.left, level + 1, casing);
      if (!left) return null;
      const right = walk(node.right, level + 1, casing);
      if (!right) return null;
      width = add(left, right);
    } else if (node.name === 'upper' || node.name === 'lower') {
      const args = argumentsOf(node, node.name, 1);
      if (!args) return null;
      // The outermost ASCII conversion determines each literal's final case.
      width = walk(args[0], level + 1, casing || node.name);
      if (!width) return null;
    } else {
      const input = argumentsOf(node, 'text', 1)?.[0];
      if (input?.kind !== 'name' || !['it', 'index'].includes(input.name)) return null;
      entries++;
      depth = Math.max(depth, level + 1);
      parts.push({ number: input.name });
      width = input.name === 'it' ? [0, 1, 0] : [0, 0, 1];
    }
    work = add(work, width);
    return width;
  }
  const width = walk(root, 1, null);
  if (!width) return null;
  work[0] += entries;
  return { parts, width, work, bytes, depth };
}

module.exports = function strings(node, { env, depth, quote }) {
  const join = argumentsOf(node, 'join', 2);
  if (!join || join[1].kind !== 'literal' || typeof join[1].value !== 'string') return null;
  const map = argumentsOf(join[0], 'map', 2);
  if (!map || map[0].kind !== 'binary' || map[0].op !== '..') return null;
  const from = endpoint(map[0].left, env), to = endpoint(map[0].right, env);
  if (!from || !to) return null;
  const plan = planTemplate(map[1]);
  if (!plan) return null;
  // Join and map enclose the body. The endpoints have one more parent, the range.
  const peak = depth + Math.max(1 + plan.depth, 2 + from.entries, 2 + to.entries);
  if (peak > 256) return null;
  const append = plan.parts.map(({ text, number }) => number
    ? `append_decimal(out, ${number});` : `out.push_str(${quote(text)});`).join(' ');
  return `join_range_text(rt, base + ${peak}, ${from.code}, ${to.code}, ${quote(join[1].value)},
        TextPlan { endpoints: ${from.entries + to.entries}, literal_bytes: ${plan.bytes},
            width: [${plan.width.join(', ')}], work: [${plan.work.join(', ')}] },
        |out, it, index| { ${append} })`;
};
