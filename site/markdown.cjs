'use strict';

// Implements the Markdown forms used by the bundled Tavi guides. Raw HTML is
// always escaped. Links are resolved by the build's allowlist, never by a reader.
const escape = text => String(text).replace(/[&<>"]/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const slug = text => text.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-');

function inline(text, link) {
  const pattern = /`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*/g;
  let html = '', start = 0;
  for (const match of text.matchAll(pattern)) {
    const [token, code, label, href, bold] = match;
    html += escape(text.slice(start, match.index));
    if (code) html += '<code>' + escape(code) + '</code>';
    if (label) html += '<a href="' + escape(link(href)) + '">' + inline(label, link) + '</a>';
    if (bold) html += '<strong>' + inline(bold, link) + '</strong>';
    start = match.index + token.length;
  }
  return html + escape(text.slice(start));
}

function highlight(raw, language) {
  if (language !== 'tavi' && language !== 'js') return escape(raw);
  const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|#[^\n]*|\/\/[^\n]*|\|>|\b[A-Za-z_]\w*\b|\d+(?:\.\d+)?/g;
  let html = '', pos = 0;
  for (const match of raw.matchAll(tokens)) {
    const word = match[0];
    html += escape(raw.slice(pos, match.index));
    pos = match.index + word.length;
    let color;
    if (/^["'`]/.test(word)) color = 'string';
    else if (/^(#|\/\/)/.test(word)) color = 'comment';
    else if (/^\d/.test(word)) color = 'number';
    else if (/^(let|fn|record|show|if|then|else|true|false|null|and|or|not|const|return|for|throw|function|new|try|catch|\|>)$/.test(word)) color = 'keyword';
    else if (/^(it|index|acc)$/.test(word)) color = 'binding';
    else if (raw[pos] === '(' || raw.slice(0, match.index).endsWith('|> ')) color = 'function';
    html += color ? '<span class="tok-' + color + '">' + escape(word) + '</span>' : escape(word);
  }
  return html + escape(raw.slice(pos));
}

const copy = '<button type="button" class="copy" aria-label="Copy code"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/></svg><span>Copy</span></button>';
function codeBlock(raw, language, title, output = false) {
  const label = title || ({ js: 'JavaScript', tavi: 'Tavi', sh: 'Terminal', text: 'Text' })[language] || language;
  const code = highlight(raw, language);
  return `<div class="snippet${output ? ' output' : ''}"><div class="codebar"><span>${escape(label)}</span>${copy}</div><pre tabindex="0"><code>${code}</code></pre></div>`;
}

function heading(title, id = slug(title), level = 2) {
  return `<h${level} id="${id}"><a href="#${id}">${escape(title)}<span aria-hidden="true">#</span></a></h${level}>`;
}

function markdown(source, link) {
  const lines = source.trim().split(/\r?\n/);
  const title = lines.shift().replace(/^# /, '');
  const contents = [], blocks = [], indices = [];
  let i = 0, afterTavi = false;
  const render = value => inline(value, link);
  const cells = row => row.trim().slice(1, -1).split(/(?<!\\)\|/).map(x => render(x.trim().replace(/\\\|/g, '|')));
  while (i < lines.length) {
    const line = lines[i++];
    if (!line.trim()) continue;
    if (line.startsWith('```')) {
      const language = line.slice(3).trim();
      const code = [];
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++]);
      if (i === lines.length) throw new Error('Unclosed fence in ' + title);
      i++;
      const output = language === 'text' && afterTavi;
      blocks.push(codeBlock(code.join('\n'), language, output ? 'Output' : '', output));
      afterTavi = language === 'tavi';
      continue;
    }
    afterTavi = false;
    const match = /^(##+)\s+(.+)$/.exec(line);
    if (match) {
      const label = match[2].replace(/`/g, '');
      const id = slug(label);
      if (match[1].length === 2) contents.push({ label, id });
      let end = i;
      while (end < lines.length && !/^##+ /.test(lines[end])) end++;
      indices.push({ label, id, text: lines.slice(i, end).join(' ') });
      blocks.push(heading(label, id, match[1].length));
    } else if (line.startsWith('|') && /^\|[\s:-]+-/.test(lines[i] || '')) {
      const headers = cells(line);
      i++;
      let table = '<div class="table-wrap" tabindex="0"><table><thead><tr>' +
        headers.map(s => '<th scope="col">' + s + '</th>').join('') + '</tr></thead><tbody>';
      while (i < lines.length && lines[i].startsWith('|')) {
        const row = cells(lines[i++]);
        if (row.length !== headers.length) throw new Error('Inconsistent table in ' + title);
        table += '<tr>' + row.map(s => '<td>' + s + '</td>').join('') + '</tr>';
      }
      blocks.push(table + '</tbody></table></div>');
    } else if (/^(-|\d+\.) /.test(line)) {
      const list = line.startsWith('-') ? 'ul' : 'ol';
      const items = [line];
      while (i < lines.length && /^(-|\d+\.) /.test(lines[i])) items.push(lines[i++]);
      blocks.push('<' + list + '>' + items.map(s => '<li>' + render(s.replace(/^(-|\d+\.) /, '')) + '</li>').join('') + '</' + list + '>');
    } else {
      const paragraph = [line];
      while (i < lines.length && lines[i].trim() && !/^(?:#|\||```|- |\d+\. )/.test(lines[i])) paragraph.push(lines[i++]);
      blocks.push('<p>' + render(paragraph.join(' ')) + '</p>');
    }
  }
  return { title, html: blocks.join('\n'), contents, indices };
}

module.exports = { markdown, escape, codeBlock, highlight, heading, copy };
