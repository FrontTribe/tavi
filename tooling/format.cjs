'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { language } = require('../tavi.cjs');
const { parseLocal } = require('./check.cjs');

// Retain spelling, quote choice, comments, and newline-sensitive grouping.
// Reparse the result and independently verify the full expression tree.
const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#.*|[A-Za-z_]\w*|(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?|\.\.|\|>|==|!=|<=|>=|\S/g;
const operators = new Set([...Object.keys(language.binaryPrecedence), '=', 'not', 'then', 'else', 'if', 'show', ':', ',']);
const opens = new Set(['(', '[', '{']);
const closes = new Set([')', ']', '}']);
const end = word => word && !opens.has(word) && !operators.has(word) && word !== ';';
const skip = new Set(['line', 'column', 'label']);

function equivalent(left, right) {
  const stack = [[left, right]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (Object.is(a, b)) continue;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    const keys = Object.keys(a);
    if (Array.isArray(a) !== Array.isArray(b) || keys.length !== Object.keys(b).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(b, key)) return false;
      if (!skip.has(key)) stack.push([a[key], b[key]]);
    }
  }
  return true;
}

function formatSource(source) {
  const before = parseLocal(source);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = [];
  let depth = 0, continuation = false;
  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    const words = line.match(tokens) || [];
    if (!words.length) {
      if (lines.at(-1)) lines.push('');
      continue;
    }
    const first = words[0];
    const indent = Math.max(0, depth - Number(closes.has(first))) +
      Number(first === '|>' || (depth === 0 && (continuation || first === 'then' || first === 'else')));
    let prev, unary = false, result = '';
    for (const word of words) {
      if (word.startsWith('#')) {
        result += (prev ? '  ' : '') + word.trimEnd();
        break;
      }
      const attach = !prev || opens.has(prev) || closes.has(word) || unary ||
        [':', ',', ';', '..', '.'].includes(word) || prev === '..' || prev === '.' ||
        ((word === '[' || word === '(') && end(prev));
      if (!attach) result += ' ';
      result += word;
      unary = word === '-' && !end(prev);
      if (opens.has(word)) depth++;
      if (closes.has(word)) depth--;
      prev = word;
    }
    if (prev) continuation = operators.has(prev);
    lines.push('  '.repeat(indent) + result);
  }
  while (lines.at(-1) === '') lines.pop();
  const output = lines.length ? lines.join(newline) + newline : '';
  if (!equivalent(before, parseLocal(output))) {
    throw new Error('Formatting would change the program. The original source was kept.');
  }
  return output;
}

// Do not follow symbolic links or split hard links. Stage the complete file
// beside its destination and check the original immediately before rename.
function replaceFile(file, original, formatted) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Use a regular file with one link for --write.');
  const temp = fs.mkdtempSync(path.join(path.dirname(file), '.tavi-format-'));
  const output = path.join(temp, 'source');
  try {
    fs.writeFileSync(output, formatted, { mode: stat.mode & 0o777, flag: 'wx' });
    const current = fs.lstatSync(file);
    if (current.ino !== stat.ino || current.dev !== stat.dev || !current.isFile() ||
      !fs.readFileSync(file).equals(Buffer.from(original))) {
      throw new Error('The file changed during formatting. Try again.');
    }
    fs.renameSync(output, file);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

module.exports = { formatSource, replaceFile };
