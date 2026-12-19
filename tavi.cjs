'use strict';

// Tavi 0.9.0 — shared front end, runtime and reference evaluator.
class LanguageError extends Error {
  constructor(message, line = 1, column = 1) {
    super(message);
    this.name = 'LanguageError';
    this.line = line;
    this.column = column;
  }
}

// Shared language tables are never mutated by a program.
const keywords = new Set(["let", "fn", "show", "if", "then", "else", "true", "false", "null", "and", "or", "not"]);
const valueTypes = new Set(['Number', 'Text', 'Bool', 'Null', 'Record', 'List']);
const precedence = {
  "|>": 1, or: 2, and: 3,
  "==": 4, "!=": 4, "<": 4, "<=": 4, ">": 4, ">=": 4,
  "..": 5, "+": 6, "-": 6, "*": 7, "/": 7, "%": 7
};
const math = new Map(['abs', 'round', 'floor', 'ceil', 'sin', 'cos', 'sqrt'].map(k => [k, Math[k]]));
const arities = new Map([
  ['len', 1], ['sum', 1], ['min', 1], ['max', 1], ['reverse', 1], ['sort', 1],
  ['join', 2], ['take', 2], ['drop', 2], ['text', 1], ['upper', 1], ['lower', 1],
  ['map', 2], ['keep', 2], ['fold', 3], ['scan', 3], ['steps', 1],
  ['keys', 1], ['has', 2], ['put', 3],
  ...Array.from(math.keys(), k => [k, 1])
]);
const transforms = new Set(['map', 'keep', 'fold', 'scan']);

// Newlines end statements except inside delimiters or when a statement continues.
function lex(text) {
  const tokens = [];
  const number = /(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y;
  const word = /[A-Za-z_]\w*/y;
  const pairs = new Set(["|>", "..", "==", "!=", "<=", ">="]);
  const escapes = { n: "\n", t: "\t", r: "\r", "\\": "\\", '"': '"', "'": "'" };
  let pos = 0, line = 1, start = 0, depth = 0;

  function emit(type, value, offset) {
    tokens.push({ type, value, offset, line, column: offset - start + 1 });
  }
  function fail(message, offset) {
    throw new LanguageError(message, line, offset - start + 1);
  }
  while (pos < text.length) {
    const offset = pos;
    const c = text[pos++];
    if (c === "\n") {
      if (!depth && tokens.at(-1)?.type !== "newline") emit("newline", c, offset);
      line++;
      start = pos;
    } else if (c === "#") {
      while (pos < text.length && text[pos] !== "\n") pos++;
    } else if (/\s/.test(c)) {
      continue;
    } else if (c === '"' || c === "'") {
      let value = "";
      while (pos < text.length && text[pos] !== c) {
        let next = text[pos++];
        if (next === "\n") fail("Unclosed string. Add the matching quote.", offset);
        if (next === "\\") {
          const esc = text[pos++];
          if (esc === undefined || esc === "\n") fail("Missing escape character.", pos - 2);
          if (!(esc in escapes)) fail("Unknown escape sequence: \\" + esc, pos - 2);
          next = escapes[esc];
        }
        value += next;
      }
      if (pos >= text.length) fail("Unclosed string. Add the matching quote.", offset);
      pos++;
      emit("literal", value, offset);
    } else if (/\d/.test(c) || (c === "." && /\d/.test(text[pos]))) {
      number.lastIndex = offset;
      const value = Number(number.exec(text)[0]);
      if (!Number.isFinite(value)) fail("Number is too large.", offset);
      pos = number.lastIndex;
      emit("literal", value, offset);
    } else if (/[A-Za-z_]/.test(c)) {
      word.lastIndex = offset;
      const value = word.exec(text)[0];
      pos = word.lastIndex;
      emit(keywords.has(value) ? value : "name", value, offset);
    } else if (pairs.has(c + text[pos])) {
      const op = c + text[pos++];
      emit(op, op, offset);
    } else if ("()[]{},;=+-*/%<>:.".includes(c)) {
      if ("([{".includes(c)) depth++;
      if (")]}".includes(c)) depth = Math.max(0, depth - 1);
      emit(c, c, offset);
    } else {
      fail(c === "|" ? "Use |> to start a pipeline stage." : "Unexpected character " + JSON.stringify(c) + ".", offset);
    }
  }
  emit("eof", "", pos);
  return tokens;
}

function parse(source) {
  source = source.replace(/\r\n?/g, "\n");
  const tokens = lex(source);
  const knownTypes = new Set(valueTypes);
  let pos = 0, nesting = 0;
  const peek = () => tokens[pos];
  const at = type => peek().type === type;
  const match = type => at(type) ? tokens[pos++] : null;
  const node = (kind, token, fields) => ({ kind, line: token.line, column: token.column, ...fields });
  function fail(message, token = peek()) {
    throw new LanguageError(message, token.line, token.column);
  }
  function expect(type, message = "Expected '" + type + "'.") {
    return match(type) || fail(message);
  }
  function commaList(end, readItem) {
    const items = [];
    if (!at(end)) {
      do {
        items.push(readItem());
      } while (match(",") && !at(end));
    }
    expect(end, "Expected ',' or '" + end + "'.");
    return items;
  }
  function primary() {
    const start = peek();
    if (match("literal")) return node("literal", start, { value: start.value });
    if (match("null")) return node("literal", start, { value: null });
    if (match("true") || match("false")) return node("literal", start, { value: start.type === "true" });
    if (match("name")) {
      const name = start.value;
      if (match("(")) return node("call", start, { name, args: commaList(")", expression) });
      return node("name", start, { name });
    }
    if (match("[")) return node("list", start, { items: commaList("]", expression) });
    if (match("{")) {
      const seen = new Set();
      const items = commaList("}", () => {
        const key = peek();
        if (!match("name") && !(typeof key.value === "string" && match("literal"))) {
          fail("Expected a field name or quoted key.");
        }
        if (seen.has(key.value)) fail("Duplicate field " + JSON.stringify(key.value) + ".", key);
        seen.add(key.value);
        expect(":");
        return expression();
      });
      return node("record", start, { keys: [...seen], items });
    }
    if (match("(")) {
      const result = expression();
      expect(")");
      return result;
    }
    if (match("-") || match("not")) return node("unary", start, { op: start.type, value: expression(8) });
    if (match("if")) {
      const test = expression();
      match("newline");
      expect("then", "Expected 'then' after the condition.");
      const yes = expression();
      match("newline");
      expect("else", "Expected 'else' and a fallback value.");
      return node("if", start, { test, yes, no: expression() });
    }
    fail("Expected an expression.");
  }
  function expression(min = 1) {
    match("newline");
    if (++nesting > 256) fail("Expression is nested too deeply.");
    let left = primary();
    while (true) {
      if (at("newline") && tokens[pos + 1].type === "|>") pos++;
      const op = peek();
      if (match(".")) {
        const field = expect("name", "Expected a field name after '.'.");
        left = node("index", op, { target: left, index: node("literal", field, { value: field.value }) });
        continue;
      }
      if (match("[")) {
        const index = expression();
        expect("]");
        left = node("index", op, { target: left, index });
        continue;
      }
      const rank = precedence[op.type];
      if (!rank || rank < min) break;
      pos++;
      if (op.type === "|>") {
        match("newline");
        const stage = expect("name", "Expected a stage name after '|>'.");
        const args = match("(") ? commaList(")", expression) : [];
        const last = tokens[pos - 1];
        const label = last.line === stage.line && last.offset - stage.offset < 180
          ? source.slice(stage.offset, last.offset + last.value.length) : stage.value;
        left = node("pipe", op, { left, name: stage.value, label, args });
      } else {
        left = node("binary", op, { op: op.type, left, right: expression(rank + 1) });
      }
    }
    nesting--;
    return left;
  }
  function annotation(depth = 0) {
    if (match("[")) {
      if (depth >= 64) fail("Type annotation is nested too deeply.");
      const type = annotation(depth + 1);
      expect("]");
      return "[" + type + "]";
    }
    const type = expect("name", "Expected a type name.");
    if (!knownTypes.has(type.value)) fail('Unknown type "' + type.value + '".', type);
    return type.value;
  }
  function statement() {
    const start = peek();
    if (match("let")) {
      const binding = expect("name", "Expected a variable name after 'let'.");
      const name = binding.value;
      const type = match(":") && annotation();
      expect("=", "Expected '=' after the variable name.");
      const value = expression();
      return node("let", start, { name, value: type ? node("check", binding, { name, type, value }) : value });
    }
    // Keep 'record' usable as an identifier in existing source.
    const shape = at("name") && start.value === "record" && tokens[pos + 1].type === "name";
    if (shape || match("fn")) {
      if (shape) pos++;
      const symbol = expect("name", "Expected a function name after 'fn'.");
      const name = symbol.value;
      if (shape && knownTypes.has(name)) fail('Type "' + name + '" is already defined.', symbol);
      expect("(");
      const seen = new Set(), checks = [], fields = [];
      const params = commaList(")", () => {
        const param = expect("name", "Expected a parameter name.");
        if (seen.has(param.value)) fail("Duplicate parameter '" + param.value + "'.", param);
        seen.add(param.value);
        if (shape) fields.push(node("name", param, { name: param.value }));
        if (match(":")) checks.push({
          line: param.line, column: param.column, name: param.value, type: annotation()
        });
        else if (shape) fail("Expected a type annotation for the field.");
        return param.value;
      });
      let value;
      if (shape) {
        knownTypes.add(name);
        value = node("record", start, { keys: params, items: fields });
      } else {
        expect("=", "Expected '=' before the function body.");
        value = expression();
      }
      const body = checks.length ? node("check", start, { checks, value }) : value;
      const stmt = node("fn", start, { name, params, body });
      if (shape) stmt.schema = checks.map(({ name, type }) => ({ name, type }));
      return stmt;
    }
    if (match("show")) return node("show", start, { value: expression() });
    return node("expr", start, { value: expression() });
  }
  const statements = [];
  while (!at("eof")) {
    if (match("newline") || match(";")) continue;
    statements.push(statement());
    if (!at("eof") && !at("newline") && !at(";")) {
      fail(at("=") ? "Use 'let' to define a name or '==' to compare values." : "Expected a new line or ';' between statements.");
    }
  }
  return statements;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const sortedKeys = value => Object.keys(value).sort();

// Sort record keys in UTF-16 order, including keys that look like integers.
function format(value, nested = false) {
  if (Array.isArray(value)) return '[' + value.map(v => format(v, true)).join(', ') + ']';
  if (isRecord(value)) return '{' + sortedKeys(value).map(k =>
    JSON.stringify(k) + ': ' + format(value[k], true)).join(', ') + '}';
  if (nested && typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

// Both engines accept exactly the same source and start each execution fresh.
function syntaxTree(source) {
  if (typeof source !== 'string') throw new TypeError('Expected source text.');
  if (source.length > 100000) throw new LanguageError('Source exceeds 100,000 characters.');
  return parse(source);
}

const compileTree = (typeof createBytecode === 'function' ? createBytecode : require('./bytecode.cjs'))({
  createRuntime, arities, transforms
});

function compile(source) {
  return compileTree(syntaxTree(source));
}

function prepare(source, { engine = 'tree' } = {}) {
  if (engine === 'bytecode') return compile(source);
  if (engine !== 'tree') throw new TypeError('Expected engine "tree" or "bytecode".');
  const program = syntaxTree(source);
  return function execute(options = {}) {
    return evaluateProgram(program, options);
  };
}

function run(source, options) {
  return prepare(source, options)(options);
}

function createRuntime(schemas = new Map()) {
  const fail = (node, message) => { throw new LanguageError(message, node.line, node.column); };
  const output = [], shown = [], trace = [];
  let traceTruncated = false, outputSize = 0;
  const meter = { left: 2000000 };
  function show(node, value) {
    const line = format(value);
    outputSize += line.length + 1;
    if (outputSize > 200000) fail(node, 'Output exceeds 200,000 characters.');
    output.push(line);
    shown.push(value);
  }
  function record(node, input, result) {
    if (trace.length < 200) trace.push({
      name: node.name, label: node.label, line: node.line, column: node.column, input, output: result
    });
    else traceTruncated = true;
  }
  function finish(value, lastKind) {
    return { output, shown, value, lastKind, trace, traceTruncated };
  }
  function lookup(node, target, key) {
    if (isRecord(target)) {
      text(node, key);
      if (!Object.hasOwn(target, key)) fail(node, 'Missing field ' + JSON.stringify(key) + '.');
      return target[key];
    }
    const index = integer(node, key);
    if (typeof target === 'string') {
      spend(node, target.length);
      target = Array.from(target);
    } else array(node, target);
    if (index < 0 || index >= target.length) fail(node, 'Index ' + index + ' is out of bounds.');
    return target[index];
  }

  // Bound both evaluation and expanded data. A small tree of shared lists can
  // otherwise represent an exponentially large display value.
  const sizes = new WeakMap();
  function spend(node, units = 1) {
    meter.left -= units;
    if (meter.left < 0) fail(node, 'Execution limit reached. Try a smaller input.');
  }
  function size(v) {
    return sizes.has(v) ? sizes.get(v).size : typeof v === 'string' ? v.length + 1 : 1;
  }
  function list(node, items) {
    if (items.length > 10000) fail(node, 'A list can have at most 10,000 items.');
    let total = 1, height = 1;
    for (const item of items) {
      total += size(item);
      if (sizes.has(item)) height = Math.max(height, sizes.get(item).height + 1);
    }
    if (total > 100000 || height > 64) fail(node, 'This list is too large or deeply nested.');
    spend(node, total);
    sizes.set(items, { size: total, height });
    return items;
  }
  function dictionary(node, keys, values) {
    if (keys.length > 10000) fail(node, 'A record can have at most 10,000 fields.');
    const result = Object.create(null);
    let total = 1, height = 1;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i], item = values[i];
      if (key.length > 65536) fail(node, 'Text exceeds 65,536 characters.');
      total += key.length + 1 + size(item);
      if (sizes.has(item)) height = Math.max(height, sizes.get(item).height + 1);
      result[key] = item;
    }
    if (total > 100000 || height > 64) fail(node, 'This record is too large or deeply nested.');
    spend(node, total);
    sizes.set(result, { size: total, height });
    return Object.freeze(result);
  }
  function matches(value, type) {
    if (type[0] === '[') return Array.isArray(value) && value.every(v => matches(v, type.slice(1, -1)));
    switch (type) {
      case 'Number': return typeof value === 'number';
      case 'Text': return typeof value === 'string';
      case 'Bool': return typeof value === 'boolean';
      case 'Null': return value === null;
      case 'List': return Array.isArray(value);
      case 'Record': return isRecord(value);
    }
    const fields = schemas.get(type);
    return isRecord(value) && fields && Object.keys(value).length === fields.length &&
      fields.every(field => Object.hasOwn(value, field.name) && matches(value[field.name], field.type));
  }
  function check(node, value) {
    spend(node, size(value));
    if (!matches(value, node.type)) fail(node, 'Expected ' + node.type + ' for "' + node.name + '".');
    return value;
  }
  // Copy host data into this runtime. Reject getters, custom instances,
  // undefined and array holes. Cycles encounter the depth limit.
  function fromJS(node, value, depth = 0) {
    spend(node);
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return number(node, value);
    if (typeof value === 'string') return string(node, value);
    const invalid = () => fail(node, 'Expected plain JSON data.');
    if (typeof value !== 'object') return invalid();
    if (depth >= 64) fail(node, 'Input data is nested too deeply.');
    const read = key => {
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (!field || !Object.hasOwn(field, 'value')) return invalid();
      return fromJS(node, field.value, depth + 1);
    };
    if (Array.isArray(value)) {
      if (value.length > 10000) fail(node, 'A list can have at most 10,000 items.');
      return Object.freeze(list(node, Array.from({ length: value.length }, (_, i) => read(i))));
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) return invalid();
    const keys = Object.keys(value);
    if (keys.length > 10000) fail(node, 'A record can have at most 10,000 fields.');
    return dictionary(node, keys, keys.map(read));
  }
  function string(node, s) {
    if (s.length > 65536) fail(node, 'Text exceeds 65,536 characters.');
    spend(node, s.length);
    return s;
  }
  function number(node, n) {
    if (typeof n !== 'number') fail(node, 'Expected a number.');
    if (!Number.isFinite(n)) fail(node, 'Result is outside the finite number range.');
    return n;
  }
  function integer(node, v) {
    if (!Number.isSafeInteger(v)) fail(node, 'Expected a safe integer.');
    return v;
  }
  function boolean(node, b) {
    if (typeof b !== 'boolean') fail(node, 'Expected true or false.');
    return b;
  }
  function text(node, s) {
    if (typeof s !== 'string') fail(node, 'Expected text.');
    return s;
  }
  function array(node, a) {
    if (!Array.isArray(a)) fail(node, 'Expected a list.');
    return a;
  }
  function equal(a, b) {
    if (a === b) return true;
    if (isRecord(a) && isRecord(b)) {
      const keys = Object.keys(a);
      return keys.length === Object.keys(b).length &&
        keys.every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
    }
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
      a.every((v, i) => equal(v, b[i]));
  }
  function binaryValue(node, a, b) {
    const { op } = node;
    if (op === '==' || op === '!=') {
      spend(node, size(a) + size(b));
      return equal(a, b) === (op === '==');
    }
    if (op === '+' && typeof a === 'string') return string(node, a + text(node, b));
    if (op === '+' && Array.isArray(a)) return list(node, a.concat(array(node, b)));
    if (op === '..') {
      const length = Math.abs(integer(node, b) - integer(node, a)) + 1;
      if (length > 10000) fail(node, 'A range can have at most 10,000 items.');
      return list(node, Array.from({ length }, (_, i) => a + (b < a ? -i : i)));
    }
    number(node, a);
    number(node, b);
    if ((op === '/' || op === '%') && b === 0) fail(node, 'Cannot divide by zero.');
    switch (op) {
      case '+': return number(node, a + b);
      case '-': return number(node, a - b);
      case '*': return number(node, a * b);
      case '/': return number(node, a / b);
      case '%': return number(node, a % b);
      case '<': return a < b;
      case '>': return a > b;
      case '<=': return a <= b;
      case '>=': return a >= b;
      default: fail(node, 'Unknown operator ' + op + '.');
    }
  }

  function builtin(node, a, b, c) {
    const { name } = node;
    if (math.has(name)) return number(node, math.get(name)(number(node, a)));
    if (name === 'text') return string(node, format(a));
    if (name === 'upper') return string(node, text(node, a).toUpperCase());
    if (name === 'lower') return string(node, text(node, a).toLowerCase());
    if (name === 'keys' || name === 'has' || name === 'put' || (name === 'len' && isRecord(a))) {
      if (!isRecord(a)) fail(node, 'Expected a record.');
      if (name === 'has') return Object.hasOwn(a, text(node, b));
      if (name === 'keys') return list(node, sortedKeys(a));
      const keys = Object.keys(a);
      if (name === 'len') { spend(node, keys.length); return keys.length; }
      text(node, b);
      if (!Object.hasOwn(a, b)) keys.push(b);
      return dictionary(node, keys, keys.map(k => k === b ? c : a[k]));
    }
    if (name === 'len' && typeof a === 'string') {
      spend(node, a.length);
      return Array.from(a).length;
    }
    const items = array(node, a);
    spend(node, items.length);
    switch (name) {
      case 'len': return items.length;
      case 'reverse': return list(node, items.slice().reverse());
      case 'take':
      case 'drop':
        if (integer(node, b) < 0) fail(node, 'Count must be nonnegative.');
        return list(node, name === 'take' ? items.slice(0, b) : items.slice(b));
      case 'join': {
        const separator = text(node, b);
        spend(node, size(items));
        if (separator.length * (items.length - 1) > 65536) fail(node, 'Joined text is too long.');
        return string(node, items.map(v => format(v)).join(separator));
      }
      case 'sum': return items.reduce((x, y) => number(node, x + number(node, y)), 0);
      case 'min':
      case 'max':
        if (!items.length) fail(node, name + ' needs at least one number.');
        return items.reduce((x, y) => Math[name](x, number(node, y)), number(node, items[0]));
      case 'sort':
        for (const item of items) number(node, item);
        return list(node, items.slice().sort((x, y) => x - y));
      default: fail(node, 'Unknown function ' + name + '.');
    }
  }

  return {
    meter, fail, spend, list, dictionary, check, fromJS, string, number, boolean, array,
    binaryValue, builtin, lookup, show, record, finish
  };
}

function evaluateProgram(program, options) {
  const { trace: tracing = false } = options;
  const {
    fail, spend, list, dictionary, check, fromJS, string, number, boolean, array,
    binaryValue, builtin, lookup, show, record, finish
  } = createRuntime(new Map(program.filter(s => s.schema).map(s => [s.name, s.schema])));
  const globals = new Map([['pi', Math.PI]]);
  if (Object.hasOwn(options, 'input') && !program.some(s => s.name === 'input')) {
    globals.set('input', fromJS({line:1, column:1}, options.input));
  }
  const functions = new Map();
  let value, lastKind, depth = 0;

  function binary(node, env) {
    const { op } = node;
    const a = evaluate(node.left, env);
    if (op === 'and') return boolean(node, a) && boolean(node, evaluate(node.right, env));
    if (op === 'or') return boolean(node, a) || boolean(node, evaluate(node.right, env));
    const b = evaluate(node.right, env);
    return binaryValue(node, a, b);
  }

  function transform(node, input, args, env) {
    const items = array(node, input);
    const reducing = node.name === 'fold' || node.name === 'scan';
    const body = args[reducing ? 1 : 0];
    let acc = reducing ? evaluate(args[0], env) : undefined;
    const result = [];
    const scope = new Map(env);
    for (let i = 0; i < items.length; i++) {
      scope.set('it', items[i]);
      scope.set('index', i);
      if (reducing) scope.set('acc', acc);
      const next = evaluate(body, scope);
      if (reducing) acc = next;
      if (node.name === 'keep') {
        if (boolean(body, next)) result.push(items[i]);
      } else if (node.name !== 'fold') result.push(next);
    }
    return node.name === 'fold' ? acc : list(node, result);
  }

  function call(node, env, input) {
    const piped = node.kind === 'pipe';
    const fn = functions.get(node.name);
    const expected = fn ? fn.params.length : arities.get(node.name);
    const count = node.args.length + Number(piped);
    if (expected === undefined) fail(node, 'Unknown function "' + node.name + '".');
    if (expected !== count) {
      fail(node, node.name + ' expects ' + expected + ' argument' + (expected === 1 ? '' : 's') +
        ', received ' + count + (piped ? ' including the piped value' : '') + '.');
    }
    // steps captures the outer pipeline as data, excluding nested pipelines
    // inside a stage. Evaluate each stage exactly once, even with tracing on.
    if (node.name === 'steps') {
      if (piped || node.args[0].kind !== 'pipe') {
        fail(node, 'Wrap a pipeline in steps(), for example steps(1..4 |> sum).');
      }
      const history = [];
      evaluate(node.args[0], env, history);
      return list(node, history);
    }
    if (transforms.has(node.name)) {
      return piped ? transform(node, input, node.args, env)
        : transform(node, evaluate(node.args[0], env), node.args.slice(1), env);
    }
    const args = node.args.map(arg => evaluate(arg, env));
    if (piped) args.unshift(input);
    if (!fn) return builtin(node, ...args);
    const scope = new Map(fn.params.map((p, i) => [p, args[i]]));
    return evaluate(fn.body, scope);
  }

  function evaluate(node, env, history) {
    spend(node);
    if (++depth > 256) fail(node, 'Nesting limit reached. Check for runaway recursion.');
    try {
      switch (node.kind) {
        case 'literal':
          if (typeof node.value === 'number') return number(node, node.value);
          if (typeof node.value === 'string') return string(node, node.value);
          return node.value;
        case 'name':
          if (env.has(node.name)) return env.get(node.name);
          if (globals.has(node.name)) return globals.get(node.name);
          fail(node, 'Unknown name "' + node.name + '".');
          break;
        case 'list': return list(node, node.items.map(item => evaluate(item, env)));
        case 'record': return dictionary(node, node.keys, node.items.map(item => evaluate(item, env)));
        case 'check': {
          if (!node.checks) return check(node, evaluate(node.value, env));
          for (const param of node.checks) check(param, env.get(param.name));
          return evaluate(node.value, env);
        }
        case 'index': {
          return lookup(node, evaluate(node.target, env), evaluate(node.index, env));
        }
        case 'unary': {
          const v = evaluate(node.value, env);
          return node.op === '-' ? -number(node, v) : !boolean(node, v);
        }
        case 'binary': return binary(node, env);
        case 'if': return evaluate(boolean(node, evaluate(node.test, env)) ? node.yes : node.no, env);
        case 'call': return call(node, env);
        case 'pipe': {
          const input = evaluate(node.left, env, history);
          if (history && !history.length) history.push(input);
          const result = call(node, env, input);
          if (history) history.push(result);
          if (tracing) record(node, input, result);
          return result;
        }
        default: fail(node, 'Unknown expression.');
      }
    } finally {
      depth--;
    }
  }

  for (const stmt of program) {
    lastKind = stmt.kind;
    if (stmt.kind === 'let' || stmt.kind === 'fn') {
      if (globals.has(stmt.name) || functions.has(stmt.name) || arities.has(stmt.name)) {
        fail(stmt, '"' + stmt.name + '" is already defined. Choose a new name.');
      }
    }
    if (stmt.kind === 'fn') {
      functions.set(stmt.name, stmt);
      value = undefined;
    } else {
      value = evaluate(stmt.value, new Map());
      if (stmt.kind === 'let') globals.set(stmt.name, value);
      if (stmt.kind === 'show') show(stmt, value);
    }
    if (options.onStatement) options.onStatement(stmt,value,finish(value,lastKind).trace);
  }
  return finish(value, lastKind);
}

if (typeof module !== 'undefined') {
  // Plain data for editors, language tools and the generated reference.
  const language = {
    extension: '.tavi', keywords: [...keywords], types: [...valueTypes], constants: { pi: Math.PI },
    binaryPrecedence: { ...precedence }, unaryPrecedence: { '-': 8, not: 8 },
    builtins: Object.fromEntries([...arities].map(([name, arity]) => [name, {
      arity, argumentMode: transforms.has(name) ? 'per-item' : name === 'steps' ? 'pipeline' : 'values'
    }]))
  };
  module.exports = { run, prepare, compile, format, LanguageError, language, syntaxTree, createRuntime };
}
