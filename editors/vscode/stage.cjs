'use strict';

const fs = require('node:fs');
const path = require('node:path');

if (process.argv.length !== 3) throw new Error('Provide a fresh destination directory for the Tavi extension.');
const dest = path.resolve(process.argv[2]);
const root = path.resolve(__dirname, '../..');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.mkdirSync(dest);
for (const name of ['package.json', 'extension.cjs', 'language-configuration.json', 'tavi.tmLanguage.json', 'snippets.json']) {
  fs.copyFileSync(path.join(__dirname, name), path.join(dest, name));
}
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(dest, 'LICENSE'));
fs.mkdirSync(path.join(dest, 'runtime/tooling'), { recursive: true });
for (const name of ['tavi.cjs', 'bytecode.cjs', 'tooling/check.cjs', 'tooling/format.cjs']) {
  fs.copyFileSync(path.join(root, name), path.join(dest, 'runtime', name));
}
console.log('Tavi extension staged at ' + dest);
