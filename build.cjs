'use strict';
// Generate the standalone playground and the metadata used by editor tools.
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const examples = Object.fromEntries(fs.readdirSync(path.join(__dirname, 'examples'))
  .filter(name => name.endsWith('.tavi')).sort().map(name => [name, read('examples/' + name)]));
const script = [read('bytecode.cjs'), read('tavi.cjs'), 'const examples = ' + JSON.stringify(examples) + ';', read('web/app.js')].join('\n');
const { version } = require('./package.json');
const html = read('web/index.html')
  .replace('{{VERSION}}', version)
  .replace(/  <meta [^>]+ data-template>/, () => '<!--\n' + read('LICENSE') + '-->')
  .replace('/* STYLE */', () => read('web/style.css'))
  .replace('/* SCRIPT */', () => script.replace(/<\/script/gi, '<\\/script'));
const metadata = { version, ...require('./tavi.cjs').language };
const files = { 'playground.html': html, 'docs/language.json': JSON.stringify(metadata, null, 2) + '\n' };
for (const [file, contents] of Object.entries(files)) {
  if (process.argv.includes('--check')) {
    if (read(file) !== contents) throw new Error(file + ' is stale. Run node build.cjs.');
  } else {
    fs.writeFileSync(path.join(__dirname, file), contents);
  }
}
