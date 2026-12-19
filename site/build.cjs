'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../tavi.cjs');
const { version } = require('../package.json');
const { markdown, escape, codeBlock, highlight, heading, copy } = require('./markdown.cjs');

const repo = 'https://github.com/FrontTribe/tavi';
const source = path.resolve(__dirname, '..');
const published = new Set();
const out = path.join(source, 'dist');
const read = file => fs.readFileSync(path.join(source, file), 'utf8');
function write(file, contents) {
  const dest = path.join(out, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, contents);
  published.add(file);
}
const url = id => '/docs/' + id + '.html';
const groups = [
  ['Start here', [['getting-started', 'Your first program'], ['examples', 'Examples']]],
  ['Language', [['reference', 'Language reference'], ['builtins', 'Built-in functions'], ['modules', 'Modules'], ['bytecode', 'Bytecode'], ['native', 'Native compiler']]],
  ['Integration', [['embedding', 'Embed in Node.js'], ['applications', 'Build an application'], ['agents', 'Coding agents']]],
  ['Tools', [['tooling', 'Developer tools'], ['packages', 'Local packages']]],
  ['Project', [['roadmap', 'Roadmap'], ['contributing', 'Contributing']]],
];
const guides = groups.flatMap(([section, items]) => items.map(([id, label]) => ({
  id, label, section, file: id === 'contributing' ? 'CONTRIBUTING.md' : 'docs/' + id + '.md'
})));
const examples = {
  'hello': 'Hello, world', 'level-up': 'Quest levels', 'load-times': 'Slow screen loads',
  'balance': 'Account balance', 'squares': 'Sum of even squares', 'words': 'Guest list',
  'party': 'Heal a party', 'history': 'Pipeline history', 'factorial': 'Recursion', 'ridgeline': 'Draw a ridgeline',
};
const extras = ['docs/grammar.ebnf', 'docs/language.json', 'playground.html', 'game/flight.tavi', ...Object.keys(examples).map(name => 'examples/' + name + '.tavi')];
for (const file of extras) write(file, read(file));
const gameScript = [read('bytecode.cjs'), read('tavi.cjs'),
  'const flightSource = ' + JSON.stringify(read('game/flight.tavi')) + ';', read('game/render.js')].join('\n');
write('game.html', read('game/index.html').replace('/* TAVI_GAME */', () => gameScript.replace(/<\/script/gi,'<\\/script')));
for (const file of ['site.css', 'site.js', 'mark.svg']) write(file, read('site/' + file));

function resolveLink(file, href) {
  if (/^(https:\/\/|#)/.test(href)) return href;
  const [target, fragment] = href.split('#');
  const name = path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
  const guide = guides.find(page => page.file === name);
  const suffix = fragment ? '#' + fragment : '';
  if (guide) return url(guide.id) + suffix;
  if (name === 'README.md') return '/' + suffix;
  if (/^examples\/?$/.test(name)) return url('examples') + suffix;
  if (extras.includes(name)) return '/' + name + suffix;
  if (name.startsWith('../') || !fs.existsSync(path.join(source, name))) throw new Error('Unresolved link in ' + file + ': ' + href);
  return repo + (name.endsWith('/') ? '/tree/main/' : '/blob/main/') + name + suffix;
}

const arrow = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>';
const external = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 18 18 6M6 6h12v12"/></svg>';
const play = '<svg aria-hidden="true" viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M5 4Q5 2 7 3L21 11Q23 12 21 13L7 21Q5 22 5 20Z"/></svg>';
const searchIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></svg>';
const brand = '<a class="brand" href="/" aria-label="Tavi home"><img src="/mark.svg" width="36" height="36" alt="">Tavi</a>';
const playground = `<a class="button orange" href="/playground.html">${play}Playground</a>`;
const github = `<a class="github" href="${repo}">GitHub ${external}</a>`;
const searchButton = `<button type="button" class="search" aria-label="Search documentation">${searchIcon}<span>Search docs</span><kbd>/</kbd></button>`;

function sideLinks(current) {
  return groups.map(([section, items]) => `<div class="nav-group"><strong>${section}</strong>${items.map(([id, label]) =>
    `<a href="${url(id)}"${current === id ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</div>`).join('') +
    `<div class="nav-group"><strong>Downloads</strong><a href="/docs/grammar.ebnf" download>Grammar ${external}</a>
    <a href="/docs/language.json">Language JSON ${external}</a>
    <a href="/docs/agents.md" download>Agent guide ${external}</a></div>`;
}

function frame({ id, title, description, body }) {
  const isHome = id === 'home';
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · Tavi</title>
<meta name="description" content="${escape(description)}">
<meta name="theme-color" content="#faf9f4">
<link rel="icon" href="/mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="/site.css"><script defer src="/site.js"></script>
</head>
<body class="${isHome ? 'home' : 'docs'}">
<a href="#main" class="skip">Skip to content</a>
<header><div class="wrap mast">
  ${brand}<span class="version">v${escape(version)}</span>
  <nav class="primary" aria-label="Main"><a href="${url('getting-started')}"${!isHome && id !== 'examples' ? ' class="current"' : ''}>Docs</a>
    <a href="${url('examples')}"${id === 'examples' ? ' class="current"' : ''}>Examples</a></nav>
  <div class="tools">${searchButton}${github}${playground}
    <button class="menu" aria-label="Toggle navigation" aria-expanded="false" aria-controls="mobile-nav"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg></button>
  </div>
</div>
<nav id="mobile-nav" aria-label="All guides" hidden>${sideLinks(id)}${github}</nav></header>
${body}
<footer><div class="wrap">${brand}<span>v${escape(version)}</span><a href="${repo}/blob/main/LICENSE">MIT License</a>${github}</div></footer>
<dialog id="finder" aria-label="Search the Tavi documentation">
  <div class="searchbox">${searchIcon}<input type="search" autocomplete="off" placeholder="Search guides, functions, and examples…" aria-label="Search terms">
  <button type="button" aria-label="Close search">Esc</button></div>
  <div class="matches"></div>
</dialog><div class="sr" role="status" id="announcement"></div>
</body></html>`;
}

function examplePage() {
  const contents = [], indices = [];
  let html = '<p>Copy a script into the <a href="/playground.html">playground</a> or save it and run <code>node cli.cjs file.tavi</code>. Each output below comes from the interpreter.</p>';
  for (const [id, label] of Object.entries(examples)) {
    const file = 'examples/' + id + '.tavi';
    const raw = read(file).trimEnd();
    const result = run(raw).output.join('\n');
    contents.push({ id, label });
    indices.push({ id, label, text: raw });
    html += heading(label, id) + codeBlock(raw, 'tavi', id + '.tavi') + codeBlock(result, 'text', 'Output', true) +
      `<p class="download"><a href="/${file}" download>Download ${id}.tavi</a></p>`;
  }
  return { title: 'Example programs', html, contents, indices };
}

const searchIndex = [];
for (const [n, guide] of guides.entries()) {
  const { id, file, section, label } = guide;
  const raw = id === 'examples' ? '' : read(file);
  const { title, html, contents, indices } = id === 'examples' ? examplePage() : markdown(raw, href => resolveLink(file, href));
  const description = raw.split('\n\n')[1]?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '') || 'Browse Tavi examples, source code and results.';
  searchIndex.push({ title: label, section, url: url(id), text: description });
  for (const entry of indices) searchIndex.push({ title: entry.label, section: label, url: url(id) + '#' + entry.id, text: entry.text });
  if (id === 'agents') write(file, raw);
  const sourceURL = id === 'examples' ? repo + '/tree/main/examples' : repo + '/blob/main/' + file;
  const tools = id === 'agents' ? '<a href="/docs/agents.md" download>Download Markdown</a>' : '';
  const toc = contents.map(item => `<a href="#${item.id}">${escape(item.label)}</a>`).join('');
  const prev = guides[n - 1], next = guides[n + 1];
  const body = `<div class="wrap shell">
    <nav class="rail" aria-label="Documentation">${sideLinks(id)}</nav>
    <main id="main"><article><div class="kicker">${section}</div><h1>${escape(title)}</h1>
    <details class="compact-toc"><summary>On this page</summary>${toc}</details>
    ${html}</article>
    <div class="sources"><a href="${sourceURL}">View source ${external}</a>${tools}</div>
    <nav class="pager" aria-label="Previous and next pages">
    ${prev ? `<a href="${url(prev.id)}"><small>Previous</small>${prev.label}</a>` : '<span></span>'}
    ${next ? `<a href="${url(next.id)}"><small>Next</small>${next.label} ${arrow}</a>` : ''}
    </nav></main>
    <aside><nav aria-label="On this page"><strong>On this page</strong>${toc}</nav>
    <div class="sources"><a href="${sourceURL}">View source ${external}</a>${tools}</div></aside>
    </div>`;
  write('docs/' + id + '.html', frame({ id, title, description, body }));
}

function walkthrough() {
  const raw = read('examples/level-up.tavi').trimEnd();
  const result = run(raw, { trace: true });
  const stages = result.trace;
  if (stages.map(step => step.name).join() !== 'scan,map') throw new Error('Update the walkthrough to match level-up.tavi');
  const values = [stages[0].input, ...stages.map(stage => stage.output)];
  const lines = [raw.split('\n').findIndex(line => line.startsWith('let rewards')) + 1, ...stages.map(stage => stage.line)];
  const sourceHTML = raw.split('\n').map((line, i) => {
    const stage = lines.indexOf(i + 1);
    return `<span class="code-line${stage === 2 ? ' lit' : ''}" data-n="${i + 1}" data-stage="${stage}">${highlight(line, 'tavi')}</span>`;
  }).join('\n');
  const controls = ['Rewards', 'Total XP', 'Level'].map((label, index) =>
    `<button type="button" data-choice="${index}" aria-pressed="${index === 2}">${label}</button>`).join(arrow);
  const rows = values.map((items, i) => `<div class="bars" data-output="${i}" ${i === 2 ? '' : 'hidden'}>${items.map((value, j) =>
    `<div><span>Quest ${j + 1}</span><b>${value}</b><i style="height:${Math.round(42 * value / Math.max(...items))}px"></i></div>`
  ).join('')}</div>`).join('');
  return `<section class="demo" aria-label="Explore the level-up example">
    <div class="codebar"><span><span class="prompt-icon">&gt;_</span> level-up.tavi</span>${copy}</div>
    <pre tabindex="0"><code>${sourceHTML}</code></pre>
    <div class="inspect"><div role="group" aria-label="Select a pipeline stage">${controls}</div>
    <div aria-live="polite">${rows}</div></div></section>`;
}

const install = 'git clone ' + repo + '.git\ncd tavi\nnode cli.cjs examples/level-up.tavi';
const explore = [
  ['getting-started', 'Your first program', 'Build a game rule and check it one step at a time.'],
  ['reference', 'Language reference', 'Look up syntax, values, functions and limits.'],
  ['bytecode', 'Bytecode', 'Compile once and reuse the instructions in JavaScript.'],
  ['native', 'Native compiler', 'Build a standalone executable with Rust.'],
  ['embedding', 'Embed in Node.js', 'Run a Tavi script from your application.'],
  ['agents', 'Coding agents', 'Get a compact guide for an AI coding assistant.'],
];
const description = 'Tavi is a small programming language for rules and calculations. Follow each value as it moves through a pipeline.';
write('index.html', frame({ id: 'home', title: 'The Tavi programming language', description, body: `
<main id="main">
<div class="wrap hero">
  <section><div class="kicker">The Tavi programming language</div>
  <h1>Write a rule.<br><em>See every step.</em></h1>
  <p>Tavi lets you inspect each step of a calculation. Follow a player’s progress, check a discount, or find out which numbers changed a result.</p>
  <div class="cta"><a class="button dark" href="${url('getting-started')}">Get started ${arrow}</a>
  <a class="plain" href="/game.html">Play Dusk Runner →</a></div></section>
  ${walkthrough()}
</div>
<section class="band" id="install"><div class="wrap setup">
  <div><h2>Run Tavi locally</h2><p>Use Node.js 18 or later. Clone the repository and run the first script with no dependencies to install.</p>
  <a class="plain" href="/playground.html" download>Download the offline playground ↓</a></div>
  <div>${codeBlock(install, 'sh')}${codeBlock(run(read('examples/level-up.tavi')).output.join('\n'), 'text', 'Output', true)}</div>
</div></section>
<section class="wrap explore"><h2>Explore the docs</h2><div>${explore.map(([id, label, summary]) =>
  `<a href="${url(id)}"><span>${label}</span>${arrow}<p>${summary}</p></a>`).join('')}</div></section>
</main>` }));
searchIndex.unshift({ title: 'Run Tavi locally', section: 'Install', url: '/#install', text: install });
write('search.json', JSON.stringify(searchIndex));
// Fail before deployment if a generated route or heading link is broken.
function checkLink(href, from) {
  if (href.startsWith('https://')) return;
  const [route, anchor] = href.split('#');
  const file = route === '/' ? 'index.html' : route.slice(1) || from;
  if (!published.has(file)) throw new Error('Missing target ' + href + ' from ' + from);
  if (anchor && !fs.readFileSync(path.join(out, file), 'utf8').includes('id="' + anchor + '"')) {
    throw new Error('Missing anchor ' + href + ' from ' + from);
  }
}
for (const file of published) {
  if (!file.endsWith('.html') || file === 'playground.html') continue;
  const html = fs.readFileSync(path.join(out, file), 'utf8');
  for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) checkLink(match[1], file);
}
for (const item of searchIndex) checkLink(item.url, 'search.json');

console.log('Built Tavi ' + version + ' docs, ' + guides.length + ' guides and ' + Object.keys(examples).length + ' examples in dist/');
