'use strict';

// Local, leaf-only packages. Never execute hooks or fetch dependencies.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { syntaxTree } = require('./tavi.cjs');
const { check } = require('./tooling/check.cjs');
const manifestName = 'tavi.json', lockName = 'tavi.lock.json', vendor = 'tavi_modules';
const usage = 'tavi pkg init | add DIRECTORY | install | list | remove NAME';
const reserved = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const sorted = obj => Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]]));
const checkOk = (ok, message) => { if (!ok) throw new Error(message); };

function packageName(name) {
  checkOk(typeof name === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(name) && !reserved.test(name),
    'Package names must be portable lowercase names of up to 63 characters.');
  return name;
}

function sourcePath(name) {
  checkOk(typeof name === 'string' && name.endsWith('.tavi') && name.length <= 512 &&
    name.split('/').every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part) &&
      !reserved.test(part) && !part.endsWith('.') && part.toLowerCase() !== vendor),
  'Unsafe package file path. Use a relative .tavi path inside the package.');
  return name;
}

function metadata(value) {
  checkOk(object(value), 'Expected a package object.');
  packageName(value.name);
  checkOk(typeof value.version === 'string' && /^\d+\.\d+\.\d+$/.test(value.version),
    'Expected a numeric major.minor.patch version.');
  if (typeof value.main === 'string') value.main = value.main.replace(/^\.\//, '');
  sourcePath(value.main);
  return value;
}

function read(file, limit) {
  const info = stat(file);
  checkOk(info?.isFile() && info.nlink === 1 && info.size <= limit, 'Expected a bounded regular file with one link at ' + file);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file));
}

function manifest(root) {
  const result = metadata(JSON.parse(read(path.join(root, manifestName), 65536)));
  if (result.dependencies === undefined) result.dependencies = {};
  checkOk(object(result.dependencies), 'Expected a dependencies object.');
  for (const [name, dir] of Object.entries(result.dependencies)) {
    packageName(name);
    checkOk(typeof dir === 'string' && /^\.\.?\//.test(dir) && !/[\\:\x00-\x1f]/.test(dir) &&
      dir === path.posix.normalize(dir).replace(/^(?!\.\.\/)/, './'), 'Invalid dependency directory for ' + name);
  }
  return result;
}

function project(root) {
  const config = manifest(root);
  const file = path.join(root, lockName);
  const lock = stat(file) ? JSON.parse(read(file, 131072)) : { schema: 1, packages: {} };
  checkOk(lock?.schema === 1 && object(lock.packages), 'Invalid package lock.');
  const locked = lock.packages;
  const keys = Object.keys(config.dependencies);
  checkOk(Object.keys(locked).length === keys.length, 'Manifest and lock disagree. Restore both files together.');
  for (const name of keys) {
    checkOk(Object.hasOwn(locked, name), 'Missing locked dependency ' + name);
    const pin = metadata(locked[name]);
    checkOk(pin.name === name && pin.source === config.dependencies[name] &&
      typeof pin.sha256 === 'string' && /^[a-f0-9]{64}$/.test(pin.sha256), 'Invalid lock entry for ' + name);
  }
  return { config, locked };
}

// The project and explicitly selected source directory are trust roots.
// Below either root, reject symbolic links before opening files or creating
// directories. Never use a package-supplied path as a cache key.
function directory(root, parts, create = false) {
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    if (!stat(current) && create) fs.mkdirSync(current);
    checkOk(stat(current)?.isDirectory(), 'Expected a directory without symbolic links at ' + current);
  }
  return current;
}

function snapshot(root, meta) {
  const files = new Map(), visiting = new Set(), modules = [];
  let size = 0;
  function collect(name) {
    sourcePath(name);
    checkOk(!visiting.has(name), 'Package import cycle at ' + name);
    if (files.has(name)) return;
    checkOk(visiting.size < 32 && files.size < 128, 'Too many package modules.');
    visiting.add(name);
    const parts = name.split('/');
    const file = parts.pop();
    const parent = directory(root, parts);
    const text = read(path.join(parent, file), 400000).replace(/\r\n?/g, '\n');
    size += text.length + Number(files.size > 0);
    checkOk(size <= 100000, 'Package exceeds 100,000 characters.');
    files.set(name, text);
    let header = true;
    const body = text.split('\n');
    for (const [index, line] of body.entries()) {
      if (/^\s*(#.*)?$/.test(line)) continue;
      const match = /^\s*import\s+(["'])([^"'\\\x00-\x1f]+)\1\s*;?\s*(?:#.*)?$/.exec(line);
      if (!match) { header = false; continue; }
      checkOk(header && /^\.\.?\//.test(match[2]), 'Leaf packages may only import relative files in their header.');
      // Resolve lexical ".." segments exactly as the module loader does,
      // rejecting any attempt to move above the dependency root.
      const relative = parts.slice();
      for (const part of match[2].split('/')) {
        if (part === '.') continue;
        if (part === '..') {
          checkOk(relative.length, 'Package import outside its root.');
          relative.pop();
        } else {
          checkOk(part.length > 0, 'Invalid package import path.');
          relative.push(part);
        }
      }
      collect(relative.join('/'));
      body[index] = '';
    }
    modules.push(body.join('\n'));
    visiting.delete(name);
  }
  collect(meta.main);
  const source = modules.join('\n');
  checkOk(syntaxTree(source).every(s => s.kind === 'fn' || s.kind === 'let'), 'Packages can only declare names.');
  const diagnostics = check(source);
  if (diagnostics.length) throw new Error('Invalid package. ' + diagnostics[0].message);
  const names = [...files.keys()].sort();
  checkOk(new Set(names.map(n => n.toLowerCase())).size === names.length, 'Nonportable package file collision.');
  const payload = [meta.name, meta.version, meta.main, names.map(n => [n, files.get(n)])];
  return { files, sha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex') };
}

function gather(root, source) {
  checkOk(source && !/^(?:[/\\]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(source), 'Use a local directory.');
  const relative = path.relative(root, path.resolve(root, source));
  checkOk(relative && !path.isAbsolute(relative), 'Select a separate local package on this filesystem.');
  const parts = relative.split(path.sep);
  const dir = directory(root, parts);
  const meta = manifest(dir);
  checkOk(!Object.keys(meta.dependencies).length, 'Local packages must have no dependencies.');
  const { files, sha256 } = snapshot(dir, meta);
  const local = parts.join('/');
  const origin = local.startsWith('../') ? local : './' + local;
  checkOk(!/[\\:\x00-\x1f]/.test(origin) && origin !== './..', 'Use a portable local package directory.');
  const pin = { name: meta.name, version: meta.version, main: meta.main, source: origin, sha256 };
  return { files, pin };
}

function verify(root, pin) {
  const dir = directory(root, [vendor, pin.name, pin.sha256]);
  const { sha256 } = snapshot(dir, pin);
  checkOk(sha256 === pin.sha256, 'Installed package contents differ from the lock for ' + pin.name);
  return { file: path.join(dir, pin.main), root: dir };
}

function resolvePackage(projectRoot, name) {
  packageName(name);
  const root = fs.realpathSync(projectRoot);
  const { locked } = project(root);
  checkOk(Object.hasOwn(locked, name), 'Package "' + name + '" is not installed.');
  return verify(root, locked[name]);
}

function install(root, pin, supplied) {
  const parent = directory(root, [vendor, pin.name], true);
  const destination = path.join(parent, pin.sha256);
  if (!stat(destination)) {
    const src = supplied || gather(root, pin.source);
    checkOk(src.pin.sha256 === pin.sha256, 'Source changed for ' + pin.name + '. Review it before using pkg add again.');
    const staging = fs.mkdtempSync(path.join(parent, '.copy-'));
    try {
      for (const [name, text] of src.files) {
        const file = path.join(staging, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, { flag: 'wx' });
      }
      fs.renameSync(staging, destination);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  verify(root, pin);
}

function save(root, config, locked) {
  config.dependencies = sorted(config.dependencies);
  const temp = fs.mkdtempSync(path.join(root, '.tavi-pkg-'));
  const docs = [[manifestName, config, 65536], [lockName, { schema: 1, packages: sorted(locked) }, 131072]];
  try {
    for (const [name, value, limit] of docs) {
      const body = JSON.stringify(value, null, 2) + '\n';
      checkOk(Buffer.byteLength(body) <= limit, 'Package metadata is too large.');
      fs.writeFileSync(path.join(temp, name), body, { flag: 'wx' });
    }
    // A partial update fails the manifest/lock consistency check on load.
    for (const [name] of docs) fs.renameSync(path.join(temp, name), path.join(root, name));
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

function main(args) {
  const [action, arg] = args;
  if (action === '--help' || action === '-h') { console.log(usage); return 0; }
  if (!['init', 'add', 'install', 'list', 'remove'].includes(action) ||
      args.length !== (action === 'add' || action === 'remove' ? 2 : 1)) {
    console.error('Usage: ' + usage);
    return 2;
  }
  try {
    const root = fs.realpathSync('.');
    if (action === 'init') {
      checkOk(!stat(path.join(root, manifestName)) && !stat(path.join(root, lockName)), 'This folder already has Tavi metadata.');
      const base = path.basename(root).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 63);
      const name = /^[a-z]/.test(base) && !reserved.test(base) ? base : 'app';
      save(root, { name, version: '0.1.0', main: 'main.tavi', dependencies: {} }, {});
      console.log('Created ' + manifestName + ' and ' + lockName);
      return 0;
    }
    const { config, locked } = project(root);
    if (action === 'add') {
      const src = gather(root, arg);
      const pin = src.pin;
      checkOk(pin.name !== config.name, 'Choose a different name for the dependency.');
      install(root, pin, src);
      config.dependencies[pin.name] = pin.source;
      locked[pin.name] = pin;
      save(root, config, locked);
      console.log('Added ' + pin.name + ' ' + pin.version + ' ' + pin.sha256);
    } else if (action === 'remove') {
      const name = packageName(arg);
      checkOk(Object.hasOwn(locked, name), 'No such dependency: ' + name);
      delete config.dependencies[name];
      delete locked[name];
      save(root, config, locked);
      console.log('Removed ' + name + ' from project metadata. The cached copy was kept.');
    } else {
      for (const name of Object.keys(locked).sort()) {
        const pin = locked[name];
        if (action === 'install') install(root, pin);
        console.log(name + ' ' + pin.version + ' ' + pin.sha256);
      }
      if (!Object.keys(locked).length) console.log('No dependencies.');
    }
    return 0;
  } catch (e) {
    console.error('tavi pkg: ' + e.message);
    return 1;
  }
}

module.exports = { main, resolvePackage };
