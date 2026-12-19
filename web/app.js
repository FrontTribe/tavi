const $ = id => document.getElementById(id);
const source = $('source');
const docs = new Map(Object.entries(examples).map(([name, code]) => [name, { original: code, code }]));
const hints = {
  'party.tavi': 'Change the recovery amount and see which players reach full health.',
  'ridgeline.tavi': 'Change <code>x / 3</code> to <code>x / 2</code> and run again to add more peaks.',
  'hello.tavi': 'Try replacing <code>world</code> with your name.',
  'level-up.tavi': 'Change <code>xpPerLevel</code> to <code>75</code>. Select <code>scan</code> to inspect total XP.',
  'load-times.tavi': 'Change <code>&gt;</code> to <code>&gt;=</code> and check what happens at exactly 300 ms.',
  'squares.tavi': 'Change <code>== 0</code> to <code>!= 0</code> to select odd numbers.',
  'history.tavi': 'Remove the last stage. Which index now holds the final value?',
  'words.tavi': 'Replace <code>upper</code> with <code>lower</code> to change the case.',
  'factorial.tavi': 'Try <code>factorial(0)</code>. Which branch returns the answer?',
  'balance.tavi': 'Replace <code>scan</code> with <code>fold</code> to see only the final balance.'
};
const order = [...Object.keys(hints).filter(k => docs.has(k)), ...[...docs.keys()].filter(k => !Object.hasOwn(hints,k))];
let current, lastCode, lastResult, selected = -1, activeLine = 0, timer;
const standardHint = 'Start with <code>show 1..5 |&gt; sum</code> or open the quick guide.';
const svgNS = 'http://www.w3.org/2000/svg';
function el(tag, cls, content) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (content !== undefined) e.textContent = content;
  return e;
}
function notice(text) {
  $('notice').textContent = text;
  $('notice').hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { $('notice').hidden = true; }, 2300);
}
function setMenu(open) {
  $('menu').hidden = !open;
  $('pick').setAttribute('aria-expanded', String(open));
  if (!open) return;
  $('choices').replaceChildren();
  for (const name of order) {
    const doc = docs.get(name);
    const button = el('button', name === current ? 'selected' : '', name + (doc.code !== doc.original ? ' •' : ''));
    button.onclick = () => load(name);
    $('choices').append(button);
  }
}
function load(name) {
  setMenu(false);
  current = name;
  $('filename').textContent = name;
  source.value = docs.get(name).code;
  source.setSelectionRange(0, 0);
  source.scrollTop = source.scrollLeft = 0;
  paint();
  execute();
}
function createDoc(name, code) {
  const base = name.replace(/\.(txt|tavi)$/i, '') || 'untitled';
  let n = 1;
  name = base + '.tavi';
  while (docs.has(name)) name = base + '-' + ++n + '.tavi';
  docs.set(name, { original: code, code });
  order.push(name);
  load(name);
  source.focus();
}
$('pick').onclick = () => setMenu($('menu').hidden);
document.addEventListener('click', e => { if (!e.target.closest('.picker')) setMenu(false); });
$('blank').onclick = () => createDoc('untitled.tavi', '');
$('open').onclick = () => $('uploadFile').click();
$('uploadFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > 400000) return notice('Choose a script under 100,000 characters.');
  try {
    const code = (await file.text()).replace(/\r\n?/g, '\n');
    if (code.length > 100000) return notice('Choose a script under 100,000 characters.');
    createDoc(file.name, code);
  } catch { notice('Could not read the file.'); }
};
$('revert').onclick = () => {
  const doc = docs.get(current);
  if (doc.code !== doc.original && confirm('Discard changes to ' + current + ' and restore its original contents?')) {
    doc.code = doc.original;
    load(current);
  }
};
function download() {
  const url = URL.createObjectURL(new Blob([source.value], { type: 'text/plain;charset=utf-8' }));
  const anchor = el('a');
  anchor.href = url;
  anchor.download = current;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('download').onclick = download;
$('guideBtn').onclick = () => $('guide').showModal();
$('closeGuide').onclick = () => $('guide').close();
$('guide').onclick = e => { if (e.target === $('guide')) $('guide').close(); };
$('copyBtn').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('result').textContent);
    notice('Output copied');
  } catch {
    const selection = window.getSelection();
    selection.selectAllChildren($('result'));
    notice('Output selected. Use your copy shortcut.');
  }
};

// The textarea owns editing and selection. Its noninteractive mirror adds color.
const tokens = /#[^\n]*|"(?:\\[^\n]|[^"\\\n])*"?|'(?:\\[^\n]|[^'\\\n])*'?|\|>|\.\.|(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_]\w*/g;
const reserved = new Set('let fn record show if then else true false null and or not'.split(' '));
const scopeNames = new Set(['acc','it','index','pi']);
function paint() {
  const code = source.value;
  const lines = code.split('\n').length;
  $('numbers').textContent = Array.from({length:lines}, (_,i) => i+1).join('\n');
  const fragment = document.createDocumentFragment();
  let end = 0, afterPipe = false;
  if (code.length < 40000) for (const match of code.matchAll(tokens)) {
    const t = match[0], pos = match.index;
    const cls = t[0] === '#' ? 'comment' : /^['"]/.test(t) ? 'string'
      : t === '|>' ? 'pipe' : t === '..' ? '' : /^[\d.]/.test(t) ? 'number'
      : reserved.has(t) ? 'word' : afterPipe || code[pos+t.length] === '(' ? 'func'
      : scopeNames.has(t) ? 'special' : '';
    afterPipe = t === '|>';
    if (!cls) continue;
    fragment.append(code.slice(end, pos), el('span', cls, t));
    end = pos + t.length;
  }
  fragment.append(code.slice(end) + '\n');
  $('paint').replaceChildren(fragment);
  $('revert').disabled = code === docs.get(current).original;
  $('tip').innerHTML = !$('revert').disabled
    ? 'Your edits stay in this tab until you reload or close it. Use <strong>Save script</strong> to keep them.'
    : Object.hasOwn(hints, current) ? hints[current] : standardHint;
  sync();
  cursor();
}
function sync() {
  $('paint').style.transform = 'translate(' + -source.scrollLeft + 'px,' + -source.scrollTop + 'px)';
  $('numbers').style.transform = 'translateY(' + -source.scrollTop + 'px)';
  $('activeLine').style.top = 'calc(' + (activeLine-1) + ' * var(--lh) - ' + source.scrollTop + 'px)';
}
function mark(line, isError = false) {
  activeLine = line;
  $('activeLine').hidden = !line;
  $('activeLine').classList.toggle('error', isError);
  if (line) {
    const height = parseFloat(getComputedStyle(source).lineHeight);
    const y = (line - 1) * height;
    if (y < source.scrollTop || y + height > source.scrollTop + source.clientHeight) {
      source.scrollTop = Math.max(0, y - 2*height);
    }
  }
  sync();
}
function cursor() {
  const start = source.value.slice(0, source.selectionStart);
  $('cursor').textContent = 'Ln ' + start.split('\n').length + ', Col ' + (start.length - start.lastIndexOf('\n'));
}
source.onscroll = sync;
source.oninput = () => {
  docs.get(current).code = source.value;
  paint();
  mark(0);
  const dirty = lastCode !== source.value;
  $('status').textContent = dirty ? 'Run to update' : 'Ready';
  $('status').classList.toggle('dirty', dirty);
  if (dirty) {
    $('timing').textContent = 'Previous run';
    $('timing').className = 'dirty';
    $('errorLink').hidden = true;
    for (const button of $('steps').children) button.disabled = true;
  } else execute();
};
document.addEventListener('selectionchange', () => { if (document.activeElement === source) cursor(); });
source.onkeyup = source.onclick = cursor;
source.onkeydown = e => {
  if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    source.setRangeText('  ', source.selectionStart, source.selectionEnd, 'end');
    source.dispatchEvent(new Event('input'));
  }
};
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('shortcut').textContent = 'Ctrl ↵';
document.addEventListener('keydown', e => {
  if ($('guide').open) return;
  if (e.key === 'Escape' && !$('menu').hidden) { setMenu(false); $('pick').focus(); }
  if (e.ctrlKey || e.metaKey) {
    if (e.key === 'Enter') { e.preventDefault(); execute(); }
    if (e.key.toLowerCase() === 's') { e.preventDefault(); download(); }
  }
});

const numericList = v => Array.isArray(v) && v.length > 0 && v.every(Number.isFinite);
function short(n) {
  if (Math.abs(n) < 0.001 && n !== 0 || Math.abs(n) >= 1e5) return n.toExponential(1);
  return String(Number(n.toFixed(3)));
}
function draw(values) {
  $('chart').replaceChildren();
  const low = Math.min(...values), high = Math.max(...values);
  const scale = Math.max(Math.abs(low), Math.abs(high)) || 1;
  const bottom = Math.min(0, low / scale), top = (high === 0 && low === 0) ? 1 : Math.max(0, high / scale);
  const percent = n => (n - bottom)/(top - bottom) * 100;
  const zero = percent(0);
  $('count').textContent = values.length + (values.length === 1 ? ' number' : ' numbers');
  const range = short(low) + ' to ' + short(high);
  $('readout').textContent = range;
  const ticks = bottom < 0 && top > 0 ? [bottom, 0, top] : [bottom, (bottom+top)/2, top];
  const labels = ticks.map(t => short(t * scale));
  $('chart').style.marginLeft = (12 + 6.7 * Math.max(...labels.map(x => x.length))) + 'px';
  ticks.forEach((v, i) => {
    const rule = el('div', v === 0 ? 'rule zero' : 'rule');
    rule.style.bottom = percent(v) + '%';
    const nearZero = v !== 0 && Math.abs(percent(v) - zero) < 10;
    if (!nearZero) rule.append(el('span', '', labels[i]));
    $('chart').append(rule);
  });
  const bars = el('div', 'bars');
  bars.setAttribute('aria-hidden', 'true');
  bars.onmouseleave = () => { $('readout').textContent = range; };
  values.forEach((v, i) => {
    const slot = el('div','bar-slot');
    const bar = el('div', 'column' + (v < 0 ? ' negative' : ''));
    const y = percent(v/scale);
    bar.style.bottom = Math.min(y, zero) + '%';
    bar.style.height = Math.abs(y - zero) + '%';
    slot.onmouseenter = () => { $('readout').textContent = '[' + i + ']  ' + short(v); };
    slot.append(bar);
    bars.append(slot);
  });
  $('chart').append(bars);
}
function present(text, values, empty = false) {
  $('display').scrollTop = 0;
  $('plot').hidden = !numericList(values) || values.length > 100;
  if (!$('plot').hidden) draw(values);
  $('result').textContent = text;
  $('result').className = empty ? 'muted' : '';
  $('copyBtn').disabled = empty;
}
function micro(v) {
  const svg = document.createElementNS(svgNS,'svg');
  if (!numericList(v) || v.length < 2) {
    svg.setAttribute('class','no-micro');
    const use = document.createElementNS(svgNS,'use');
    use.setAttribute('href','#arrow');
    svg.append(use);
    return svg;
  }
  svg.setAttribute('class','micro');
  svg.setAttribute('viewBox','0 0 62 22');
  const line = document.createElementNS(svgNS,'polyline');
  const min = Math.min(...v), max = Math.max(...v);
  const count = Math.min(60,v.length);
  const points = Array.from({length:count}, (_,i) => {
    const y = v[Math.round(i * (v.length - 1) / (count - 1))];
    const normalized = max === min ? .5 : (y/2 - min/2) / (max/2 - min/2);
    return (1 + 60 * i / (count - 1)) + ',' + (20 - 18 * (Number.isFinite(normalized) ? normalized : .5));
  });
  line.setAttribute('points', points.join(' '));
  line.setAttribute('stroke-width', '1.6');
  svg.append(line);
  return svg;
}
function showOutput() {
  selected = -1;
  mark(0);
  $('back').hidden = true;
  $('timing').hidden = false;
  $('outputTitle').textContent = 'Output';
  for (const row of $('steps').children) { row.classList.remove('active'); row.setAttribute('aria-pressed','false'); }
  const lines = [...lastResult.output];
  const shown = [...lastResult.shown];
  if (lastResult.lastKind === 'expr') {
    lines.push(format(lastResult.value));
    shown.push(lastResult.value);
  }
  if (!lines.length) return present('Use show to print a value.', null, true);
  present(lines.join('\n'), shown.length === 1 ? shown[0] : null);
}
function renderTrace(result) {
  const panel = $('steps');
  panel.replaceChildren();
  panel.scrollTop = 0;
  $('traceHint').textContent = result.traceTruncated ? 'First 200 steps shown' : result.trace.length ? 'Select a step to inspect it' : '';
  if (!result.trace.length) {
    panel.append(el('p', '', 'Use |> to pass a value from one function to the next.'));
    return;
  }
  result.trace.forEach((step, i) => {
    const button = el('button','step');
    button.setAttribute('aria-pressed','false');
    const v = step.output;
    const desc = Array.isArray(v) ? v.length + (v.length === 1 ? ' item' : ' items') :
      typeof v === 'string' ? JSON.stringify(v.slice(0, 30)) : format(v);
    button.append(el('span','location','L' + step.line), el('code','',step.label), el('span','summary',desc), micro(v));
    button.onclick = () => {
      if (selected === i) return showOutput();
      selected = i;
      for (const row of panel.children) {
        row.classList.toggle('active', row === button);
        row.setAttribute('aria-pressed',String(row === button));
      }
      $('back').hidden = false;
      $('timing').hidden = true;
      $('outputTitle').textContent = 'Step ' + (i + 1) + ' · ' + step.name;
      mark(step.line);
      present(format(v), v);
    };
    panel.append(button);
  });
}
function execute() {
  setMenu(false);
  const start = performance.now();
  lastCode = source.value;
  $('status').className = '';
  $('errorLink').hidden = true;
  $('back').hidden = true;
  $('timing').hidden = false;
  $('timing').className = '';
  $('outputTitle').textContent = 'Output';
  try {
    lastResult = run(lastCode, { engine: $('engine').value, trace: true });
    const elapsed = performance.now() - start;
    $('timing').textContent = elapsed < .1 ? '<0.1 ms' : elapsed.toFixed(1) + ' ms';
    $('status').textContent = 'Ready';
    renderTrace(lastResult);
    showOutput();
  } catch (e) {
    const line = e.line || 1, col = e.column || 1;
    $('status').textContent = 'Check line ' + line;
    $('timing').className = 'failed';
    $('timing').textContent = 'Error';
    $('traceHint').textContent = '';
    $('steps').replaceChildren(el('p','','Fix the error and run again to see the steps.'));
    mark(line,true);
    present('Line ' + line + ', column ' + col + '\n' + e.message, null);
    $('result').className = 'error';
    $('errorLink').hidden = false;
    $('errorLink').textContent = 'Go to line ' + line;
    $('errorLink').onclick = () => {
      const offset = lastCode.split('\n').slice(0, line-1).reduce((n,s) => n+s.length+1, 0) + col-1;
      source.focus();
      source.setSelectionRange(offset, offset);
      mark(line,true);
      cursor();
    };
  }
}
$('back').onclick = showOutput;
$('run').onclick = execute;
$('engine').onchange = execute;
load('ridgeline.tavi');
