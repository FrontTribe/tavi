'use strict';

// The browser bundles this factory alongside tavi.cjs. It receives the same
// value operations and error constructors used by the reference interpreter.
function createBytecode({ createRuntime, arities, transforms }) {
  const names = [
    'CONST', 'TEXT', 'LOCAL', 'GLOBAL', 'LIST', 'INDEX', 'NEG', 'NOT', 'BOOL',
    'ADD', 'SUB', 'MUL', 'DIV', 'MOD', 'LT', 'LE', 'GT', 'GE', 'BINARY',
    'JUMP', 'BRANCH_FALSE', 'AND', 'OR', 'BUILTIN', 'CHECK_FN', 'CALL', 'RETURN',
    'CHECK_LIST', 'ITERATE', 'NEXT', 'TRACE_IN', 'TRACE_OUT',
    'HISTORY', 'CAPTURE', 'END_HISTORY', 'DEFINE', 'STORE', 'SHOW', 'RESULT',
    'ERROR', 'HALT', 'RECORD', 'CHECK_TYPE'
  ];
  const op = Object.fromEntries(names.map((name, i) => [name, i]));
  const numericOps = new Map([
    ['+', op.ADD], ['-', op.SUB], ['*', op.MUL], ['/', op.DIV], ['%', op.MOD],
    ['<', op.LT], ['<=', op.LE], ['>', op.GT], ['>=', op.GE]
  ]);
  const depthError = 'Nesting limit reached. Check for runaway recursion.';
  const location = n => ({ line: n.line, column: n.column });

  // One word per instruction. Its low byte is the opcode, the remaining 24
  // bits are a slot, target address, count or index into a constant table.
  function lower(program) {
    const words = [], sites = [], costs = [], depths = [], constants = [];
    const globals = new Map([['pi', 0]]), functions = [], ids = new Map();
    const seen = new Set(['pi', ...arities.keys()]);
    const functionDefs = [];
    const context = params => ({
      locals: new Map(params.map((p,i) => [p,i])), next: params.length, peak: params.length
    });
    let ctx = context([]), pending = [];
    function emit(code, node, arg = 0, extra = {}) {
      const pc = words.length;
      words.push((arg << 8) | code);
      // The tree evaluator charges on entry, before either operand. Coalesce
      // adjacent entries but retain their order for exact limit diagnostics.
      costs.push(pending.length);
      depths.push(pending.length ? pending[pending.length - 1].depth : 0);
      sites.push({ ...location(node), ...extra, entries: pending });
      pending = [];
      return pc;
    }
    function patch(pc) { words[pc] = (words.length << 8) | (words[pc] & 255); }
    function error(node, message) { emit(op.ERROR, node, 0, { message }); }

    // A name can be referenced by an earlier function and resolved later.
    // Assignment and declaration instructions still take effect in source order.
    for (const stmt of program) {
      if (!stmt.name || seen.has(stmt.name)) continue;
      seen.add(stmt.name);
      if (stmt.kind === 'let') globals.set(stmt.name, globals.size);
      else {
        ids.set(stmt.name, functions.length);
        functions.push({ name: stmt.name, arity: stmt.params.length });
        functionDefs.push(stmt);
      }
    }

    const external = !seen.has('input');
    if (external) globals.set('input', globals.size);

    function expression(node, depth, history = false) {
      pending.push({ ...location(node), depth });
      // Bound the compiler's recursion even for long, left-associated chains.
      // The failure is an instruction so unvisited branches are still lazy.
      if (depth > 256) return error(node, depthError);
      const child = n => expression(n, depth + 1);
      switch (node.kind) {
        case 'literal':
          emit(typeof node.value === 'string' ? op.TEXT : op.CONST, node, constants.push(node.value)-1);
          break;
        case 'name': {
          const key = node.name;
          if (ctx.locals.has(key)) emit(op.LOCAL, node, ctx.locals.get(key), { name: key });
          else if (globals.has(key)) emit(op.GLOBAL, node, globals.get(key), { name: key });
          else error(node, 'Unknown name "' + key + '".');
          break;
        }
        case 'list':
          node.items.forEach(child);
          emit(op.LIST, node, node.items.length);
          break;
        case 'record':
          node.items.forEach(child);
          emit(op.RECORD, node, node.items.length, { keys: node.keys });
          break;
        case 'check':
          if (node.checks) {
            for (const { name, type, line, column } of node.checks) {
              emit(op.CHECK_TYPE, { line, column }, ctx.locals.get(name), { name, type, param: true });
            }
            child(node.value);
          } else {
            child(node.value);
            emit(op.CHECK_TYPE, node, 0, { name: node.name, type: node.type });
          }
          break;
        case 'index':
          child(node.target);
          child(node.index);
          emit(op.INDEX, node);
          break;
        case 'unary':
          child(node.value);
          emit(node.op === '-' ? op.NEG : op.NOT, node);
          break;
        case 'binary': {
          child(node.left);
          if (node.op === 'and' || node.op === 'or') {
            const skip = emit(node.op === 'and' ? op.AND : op.OR, node);
            child(node.right);
            emit(op.BOOL, node);
            patch(skip);
          } else {
            child(node.right);
            emit(numericOps.get(node.op) ?? op.BINARY, node, 0, { op: node.op });
          }
          break;
        }
        case 'if': {
          child(node.test);
          const otherwise = emit(op.BRANCH_FALSE, node);
          child(node.yes);
          const done = emit(op.JUMP, node);
          patch(otherwise);
          child(node.no);
          patch(done);
          break;
        }
        case 'call': call(node, depth, false); break;
        case 'pipe':
          expression(node.left, depth + 1, history);
          if (history && node.left.kind !== 'pipe') emit(op.CAPTURE, node);
          emit(op.TRACE_IN, node);
          call(node, depth, true);
          if (history) emit(op.CAPTURE, node);
          emit(op.TRACE_OUT, node, 0, { name: node.name, label: node.label });
          break;
        default: throw new Error('Unrecognized expression ' + node.kind);
      }
    }

    function call(node, depth, piped) {
      const { name, args } = node;
      const id = ids.get(name);
      const count = args.length + Number(piped);
      const expected = id === undefined ? arities.get(name) : functions[id].arity;
      if (expected === undefined) return error(node, 'Unknown function "' + name + '".');
      // A call must check the callee and arity before evaluating explicit arguments.
      if (id !== undefined) emit(op.CHECK_FN, node, id, { name });
      if (expected !== count) {
        return error(node, name + ' expects ' + expected + ' argument' + (expected === 1 ? '' : 's') +
          ', received ' + count + (piped ? ' including the piped value' : '') + '.');
      }
      if (name === 'steps') {
        if (piped || args[0].kind !== 'pipe') {
          return error(node, 'Wrap a pipeline in steps(), for example steps(1..4 |> sum).');
        }
        emit(op.HISTORY, node);
        expression(args[0], depth+1, true);
        emit(op.END_HISTORY, node);
        return;
      }
      if (transforms.has(name)) {
        const reduce = name === 'scan' || name === 'fold';
        const start = piped ? 0 : 1;
        if (!piped) expression(args[0], depth+1);
        emit(op.CHECK_LIST, node);
        if (reduce) expression(args[start], depth+1);
        const body = args[start + Number(reduce)];
        const slot = ctx.next;
        const saved = ctx.locals;
        ctx.locals = new Map(saved);
        ctx.locals.set('it', ctx.next++);
        ctx.locals.set('index', ctx.next++);
        if (reduce) ctx.locals.set('acc', ctx.next++);
        ctx.peak = Math.max(ctx.peak, ctx.next);
        const begin = emit(op.ITERATE, node, 0, { name, slot, reduce });
        expression(body, depth+1);
        emit(op.NEXT, node, begin+1, { name, slot, reduce, body: location(body) });
        patch(begin);
        ctx.locals = saved;
        ctx.next = slot;
        return;
      }
      for (const arg of args) expression(arg, depth+1);
      if (id !== undefined) emit(op.CALL, node, id, { name, depth });
      else emit(op.BUILTIN, node, count, { name });
    }

    const defined = new Set(['pi', ...arities.keys()]);
    for (const stmt of program) {
      const name = stmt.name;
      if (name && defined.has(name)) {
        error(stmt, '"' + name + '" is already defined. Choose a new name.');
        continue;
      }
      if (name) defined.add(name);
      if (stmt.kind === 'fn') emit(op.DEFINE, stmt, ids.get(name), { name });
      else {
        expression(stmt.value, 1);
        if (stmt.kind === 'let') emit(op.STORE, stmt, globals.get(name), { name });
        else emit(stmt.kind === 'show' ? op.SHOW : op.RESULT, stmt);
      }
    }
    const locals = ctx.peak;
    emit(op.HALT, program.at(-1) || { line: 1, column: 1 });
    functionDefs.forEach((stmt,id) => {
      ctx = context(stmt.params);
      functions[id].start = words.length;
      expression(stmt.body, 1);
      emit(op.RETURN, stmt);
      functions[id].locals = ctx.peak;
    });
    return {
      code: Uint32Array.from(words), costs: Uint16Array.from(costs), depths: Uint16Array.from(depths),
      sites, constants, functions, locals, lastKind: program.at(-1)?.kind,
      inputSlot: external ? globals.get('input') : undefined,
      schemas: new Map(program.filter(s => s.schema).map(s => [s.name, s.schema]))
    };
  }

  function disassemble({ code, constants, functions, sites, costs }) {
    const lines = ['; Tavi bytecode · address  source  instruction  operand  cost'];
    const entries = new Map(functions.map(fn => [fn.start, fn]));
    for (let pc = 0; pc < code.length; pc++) {
      const fn = entries.get(pc);
      if (fn) lines.push('\nfn ' + fn.name + '/' + fn.arity + '  locals=' + fn.locals);
      const instruction = code[pc] & 255, arg = code[pc] >>> 8, site = sites[pc];
      let label = site.label || site.name || site.op || site.message || '';
      if (instruction === op.CONST || instruction === op.TEXT) label = JSON.stringify(constants[arg]);
      const location = site.line + ':' + site.column;
      lines.push(String(pc).padStart(5) + '  ' + location.padEnd(8) + names[instruction].padEnd(15) +
        String(arg).padStart(5) + '  +' + costs[pc] + (label ? '  ' + label : ''));
    }
    return lines.join('\n');
  }

  function execute(image, options) {
    const { trace: tracing = false } = options;
    const { code, costs, depths, sites, constants, functions, lastKind } = image;
    const { meter, fail, list, string, number, boolean, array, binaryValue,
      dictionary, check, fromJS, builtin, lookup, show, record, finish } = createRuntime(image.schemas);
    const globals = [Math.PI], defined = [], frames = [], stack = [];
    if (image.inputSlot !== undefined && Object.hasOwn(options, 'input')) {
      globals[image.inputSlot] = fromJS({line:1, column:1}, options.input);
    }
    const histories = [], traced = [];
    let pc = 0, fp = 0, sp = image.locals, baseDepth = 0, value;
    // A frame's argument slots are also its first locals. Iteration variables
    // use fixed offsets above them. Other stack entries hold operands.
    for (;;) {
      const at = pc++, word = code[at], arg = word >>> 8, cost = costs[at];
      if (cost && ((meter.left -= cost) < 0 || baseDepth + depths[at] > 256)) {
        let left = meter.left + cost;
        for (const item of sites[at].entries) {
          if (--left < 0) fail(item, 'Execution limit reached. Try a smaller input.');
          if (baseDepth + item.depth > 256) fail(item, depthError);
        }
      }
      let x, y, site;
      switch (word & 255) {
        case op.CONST: stack[sp++] = constants[arg]; break;
        case op.TEXT: stack[sp++] = string(sites[at], constants[arg]); break;
        case op.LOCAL: stack[sp++] = stack[fp + arg]; break;
        case op.GLOBAL:
          if (globals[arg] === undefined) fail(sites[at], 'Unknown name "' + sites[at].name + '".');
          stack[sp++] = globals[arg];
          break;
        case op.LIST: {
          const items = stack.slice(sp - arg, sp);
          sp -= arg;
          stack[sp++] = list(sites[at], items);
          break;
        }
        case op.RECORD: {
          const items = stack.slice(sp - arg, sp);
          sp -= arg;
          stack[sp++] = dictionary(sites[at], sites[at].keys, items);
          break;
        }
        case op.CHECK_TYPE:
          site = sites[at];
          check(site, stack[site.param ? fp + arg : sp - 1]);
          break;
        case op.INDEX:
          y = stack[--sp];
          stack[sp-1] = lookup(sites[at], stack[sp-1], y);
          break;
        case op.NEG: stack[sp-1] = -number(sites[at], stack[sp-1]); break;
        case op.NOT: stack[sp-1] = !boolean(sites[at], stack[sp-1]); break;
        case op.BOOL: boolean(sites[at], stack[sp-1]); break;
        case op.ADD: case op.SUB: case op.MUL: case op.DIV: case op.MOD:
        case op.LT: case op.LE: case op.GT: case op.GE: case op.BINARY:
          y = stack[--sp]; x = stack[sp-1];
          if (typeof x !== 'number' || typeof y !== 'number' || (word & 255) === op.BINARY) {
            stack[sp-1] = binaryValue(sites[at], x, y);
            break;
          }
          switch (word & 255) {
            case op.ADD: x += y; break;
            case op.SUB: x -= y; break;
            case op.MUL: x *= y; break;
            case op.DIV: case op.MOD:
              if (y === 0) fail(sites[at], 'Cannot divide by zero.');
              x = (word & 255) === op.DIV ? x / y : x % y;
              break;
            case op.LT: stack[sp-1] = x < y; continue;
            case op.LE: stack[sp-1] = x <= y; continue;
            case op.GT: stack[sp-1] = x > y; continue;
            case op.GE: stack[sp-1] = x >= y; continue;
          }
          if (!Number.isFinite(x)) fail(sites[at], 'Result is outside the finite number range.');
          stack[sp-1] = x;
          break;
        case op.JUMP: pc = arg; break;
        case op.BRANCH_FALSE:
          if (!boolean(sites[at], stack[--sp])) pc = arg;
          break;
        case op.AND: case op.OR:
          if (boolean(sites[at], stack[sp-1]) === ((word & 255) === op.OR)) pc = arg;
          else --sp;
          break;
        case op.BUILTIN:
          sp -= arg;
          x = builtin(sites[at], stack[sp], stack[sp+1], stack[sp+2]);
          stack[sp++] = x;
          break;
        case op.CHECK_FN:
          if (!defined[arg]) fail(sites[at], 'Unknown function "' + sites[at].name + '".');
          break;
        case op.CALL: {
          const fn = functions[arg];
          frames.push(pc, fp, baseDepth);
          fp = sp - fn.arity;
          sp = fp + fn.locals;
          baseDepth += sites[at].depth;
          pc = fn.start;
          break;
        }
        case op.RETURN:
          x = stack[sp-1];
          sp = fp;
          stack[sp++] = x;
          baseDepth = frames.pop(); fp = frames.pop(); pc = frames.pop();
          break;
        case op.CHECK_LIST: array(sites[at], stack[sp-1]); break;
        case op.ITERATE: {
          site = sites[at];
          const slot = fp + site.slot;
          const seed = site.reduce ? stack[--sp] : undefined;
          const items = stack[sp-1];
          if (!items.length) {
            stack[sp-1] = site.name === 'fold' ? seed : list(site, []);
            pc = arg;
            break;
          }
          stack[sp-1] = { items, out: [] };
          stack[slot] = items[0];
          stack[slot+1] = 0;
          if (site.reduce) stack[slot+2] = seed;
          break;
        }
        case op.NEXT: {
          site = sites[at];
          const slot = fp + site.slot, next = stack[--sp], loop = stack[sp-1];
          if (site.name === 'keep') {
            if (boolean(site.body, next)) loop.out.push(stack[slot]);
          } else if (site.name !== 'fold') loop.out.push(next);
          const index = ++stack[slot+1];
          if (index < loop.items.length) {
            stack[slot] = loop.items[index];
            if (site.reduce) stack[slot+2] = next;
            pc = arg;
          } else stack[sp-1] = site.name === 'fold' ? next : list(site, loop.out);
          break;
        }
        case op.TRACE_IN: if (tracing) traced.push(stack[sp-1]); break;
        case op.TRACE_OUT: if (tracing) record(sites[at], traced.pop(), stack[sp-1]); break;
        case op.HISTORY: histories.push([]); break;
        case op.CAPTURE: histories[histories.length-1].push(stack[sp-1]); break;
        case op.END_HISTORY: stack[sp-1] = list(sites[at], histories.pop()); break;
        case op.DEFINE: defined[arg] = true; value = undefined; break;
        case op.STORE: value = globals[arg] = stack[--sp]; break;
        case op.SHOW: value = stack[--sp]; show(sites[at], value); break;
        case op.RESULT: value = stack[--sp]; break;
        case op.ERROR: fail(sites[at], sites[at].message); break;
        case op.HALT: return finish(value, lastKind);
        default: throw new Error('Invalid internal opcode at ' + at);
      }
    }
  }

  function bind(image) {
    const entry = (options = {}) => execute(image, options);
    entry.disassemble = () => disassemble(image);
    return entry;
  }
  return program => bind(lower(program));
}

if (typeof module !== 'undefined') module.exports = createBytecode;
