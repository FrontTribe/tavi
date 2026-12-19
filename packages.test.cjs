'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolvePackage } = require('./packages.cjs');
const { load } = require('./modules.cjs');
const { run } = require('./tavi.cjs');
const write = (file, value) => fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const cli = (cwd, ...args) => spawnSync(process.execPath, [path.join(__dirname, 'cli.cjs'), ...args],
  { cwd, encoding: 'utf8', timeout: 15000 });

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tavi package ')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'demo'), lib = path.join(root, 'math');
  fs.mkdirSync(app);
  fs.mkdirSync(path.join(lib, 'nested'), { recursive: true });
  const manifest = { name: 'math', version: '2.0.0', main: 'nested/index.tavi', dependencies: {} };
  write(path.join(lib, 'tavi.json'), manifest);
  write(path.join(lib, 'extra.tavi'), 'show "this file is never imported"');
  write(path.join(lib, 'base.tavi'), 'let factor = 3\r\n');
  write(path.join(lib, manifest.main), 'import "../base.tavi"\nfn scale(x) = x * factor');
  write(path.join(app, 'main.tavi'), 'import "math"\nshow scale(7)');
  const pkg = (...args) => cli(app, 'pkg', ...args);
  const init = pkg('init');
  assert.equal(init.status, 0, init.stderr);
  const add = () => pkg('add', '../math');
  return { app, lib, manifest, pkg, add, lock: path.join(app, 'tavi.lock.json'), entry: path.join(app, 'main.tavi') };
}

test('packages store reachable sources, work offline, and resolve on both engines and the CLI', t => {
  const { app, lib, add, lock, entry, pkg } = setup(t);
  assert.equal(pkg('init').status, 1);
  const result = add();
  assert.equal(result.status, 0, result.stderr);
  const pin = read(lock).packages.math;
  assert.match(pin.sha256, /^[a-f0-9]{64}$/);
  assert.equal(pin.source, '../math');
  assert.equal(pin.version, '2.0.0');
  assert.equal(pin.main, 'nested/index.tavi');
  assert.match(pkg('list').stdout, /math 2\.0\.0/);
  const dir = resolvePackage(app, 'math').root;
  assert.deepEqual(fs.readdirSync(dir).sort(), ['base.tavi', 'nested']);
  fs.renameSync(lib, lib + '-offline');
  assert.equal(pkg('install').status, 0);
  const program = load(entry).source;
  for (const engine of ['tree', 'bytecode']) assert.deepEqual(run(program, { engine }).output, ['21']);
  assert.equal(cli(app, 'main.tavi').stdout, '21\n');
  assert.equal(cli(app, 'check', 'main.tavi').status, 0);
  assert.equal(pkg('remove', 'math').status, 0);
  assert.deepEqual(read(lock).packages, {});
  assert.ok(fs.existsSync(dir));
  assert.throws(() => load(entry));
});

test('install restores a missing cache at the pinned content and rejects source drift', t => {
  const { app, lib, add, lock, pkg } = setup(t);
  assert.equal(add().status, 0);
  const original = read(lock);
  const { root } = resolvePackage(app, 'math');
  fs.renameSync(root, root + '-old');
  assert.equal(pkg('install').status, 0);
  assert.ok(fs.existsSync(root));
  fs.renameSync(root, root + '-saved');
  write(path.join(lib, 'base.tavi'), 'let factor = 4');
  assert.equal(pkg('install').status, 1);
  assert.deepEqual(read(lock), original);
  assert.equal(add().status, 0);
  assert.notEqual(read(lock).packages.math.sha256, original.packages.math.sha256);
});

test('imports and installs verify copied files and validate lock paths before use', t => {
  const { app, add, lock, entry, pkg } = setup(t);
  assert.equal(add().status, 0);
  const { root } = resolvePackage(app, 'math');
  write(path.join(root, 'base.tavi'), 'let factor = 42');
  assert.throws(() => load(entry), /differ from the lock/);
  assert.equal(pkg('install').status, 1);
  const original = read(lock);
  for (const [field, value] of [['sha256', '../escape'], ['main', '../../oops.tavi'], ['source', '../changed']]) {
    const invalid = structuredClone(original);
    invalid.packages.math[field] = value;
    write(lock, invalid);
    assert.throws(() => resolvePackage(app, 'math'));
  }
  assert.throws(() => resolvePackage(app, '../anything'));
});

test('packages reject escaping imports, cycles, nested dependencies, executable statements and remote URLs', t => {
  const { lib, add, manifest, lock, pkg } = setup(t);
  write(path.join(lib, '..', 'outside.tavi'), 'let leaked = 1');
  for (const text of ['import "../../outside.tavi"', 'import "./index.tavi"', 'import "remote"',
    'show 42', 'fn broken(x) = missing', 'fn bad( = ']) {
    write(path.join(lib, manifest.main), text);
    assert.equal(add().status, 1, text);
  }
  write(path.join(lib, manifest.main), 'fn twice(x) = 2 * x');
  write(path.join(lib, 'tavi.json'), { ...manifest, dependencies: { child: '../child' } });
  assert.equal(add().status, 1);
  assert.equal(pkg('add', 'https://example.invalid/module').status, 1);
  assert.deepEqual(read(lock).packages, {});
});

test('symbolic links cannot redirect package input or cached output', { skip: process.platform === 'win32' }, t => {
  const { lib, app, add } = setup(t);
  fs.renameSync(path.join(lib, 'base.tavi'), path.join(lib, 'real.tavi'));
  fs.symlinkSync('real.tavi', path.join(lib, 'base.tavi'));
  assert.equal(add().status, 1);
  fs.unlinkSync(path.join(lib, 'base.tavi'));
  fs.renameSync(path.join(lib, 'real.tavi'), path.join(lib, 'base.tavi'));
  fs.symlinkSync('../math', path.join(app, 'tavi_modules'));
  assert.equal(add().status, 1);
  assert.ok(!fs.existsSync(path.join(lib, 'math')));
});
