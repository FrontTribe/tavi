'use strict';

const $ = query => document.querySelector(query);
const all = query => [...document.querySelectorAll(query)];
const menu = $('.menu');
const drawer = $('#mobile-nav');
function toggleMenu(open) {
  drawer.hidden = !open;
  menu.setAttribute('aria-expanded', String(open));
}
menu.addEventListener('click', () => toggleMenu(drawer.hidden));
document.addEventListener('click', e => {
  if (!menu.contains(e.target) && (!drawer.contains(e.target) || e.target.closest('a'))) toggleMenu(false);
});

for (const button of all('.copy')) {
  button.addEventListener('click', async () => {
    const code = button.closest('.snippet, .demo').querySelector('pre code');
    const label = button.querySelector('span');
    try {
      await navigator.clipboard.writeText(code.textContent);
      label.textContent = 'Copied';
      $('#announcement').textContent = 'Code copied to clipboard';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      label.textContent = 'Selected';
      $('#announcement').textContent = 'Code selected. Use your keyboard to copy.';
    }
    setTimeout(() => { label.textContent = 'Copy'; }, 1800);
  });
}

for (const choice of all('[data-choice]')) {
  choice.addEventListener('click', () => {
    const stage = choice.dataset.choice;
    for (const control of all('[data-choice]')) control.setAttribute('aria-pressed', String(control === choice));
    for (const line of all('[data-stage]')) line.classList.toggle('lit', line.dataset.stage === stage);
    for (const row of all('[data-output]')) row.hidden = row.dataset.output !== stage;
  });
}

const sections = all('aside nav a').map(link => [link, document.getElementById(link.hash.slice(1))]);
if (sections.length) {
  function markSection() {
    const nearEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 3;
    const current = nearEnd ? sections.at(-1) : sections.filter(([, el]) => el.getBoundingClientRect().top <= 122).at(-1);
    for (const entry of sections) entry[0].classList.toggle('active', entry === current);
  }
  window.addEventListener('scroll', markSection, { passive: true });
  markSection();
}
$('.compact-toc')?.addEventListener('click', e => {
  if (e.target.closest('a')) $('.compact-toc').open = false;
});

const dialog = $('#finder');
const input = $('.searchbox input');
const matches = $('.matches');
let pages, selected = 0;
async function openSearch() {
  toggleMenu(false);
  if (!dialog.open) dialog.showModal();
  input.select();
  if (!pages) {
    matches.textContent = 'Loading documentation…';
    try {
      const result = await fetch('/search.json');
      if (!result.ok) throw new Error('Search unavailable');
      pages = await result.json();
    } catch {
      matches.textContent = 'Search could not load. Use the documentation menu to browse guides.';
      return;
    }
  }
  showMatches();
}
function selectResult(index) {
  const links = all('.matches a');
  if (!links.length) return;
  selected = (index + links.length) % links.length;
  for (const [i, link] of links.entries()) link.classList.toggle('selected', i === selected);
  links[selected].scrollIntoView({ block: 'nearest' });
}
function showMatches() {
  if (!pages) return;
  const terms = input.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const hits = [];
  for (const item of pages) {
    const fields = [item.title, item.section, item.text].map(s => s.toLowerCase());
    const weights = terms.map(term => [5, 2, 1][fields.findIndex(s => s.includes(term))]);
    if (weights.every(Boolean)) hits.push({ ...item, score: weights.reduce((sum, n) => sum + n, 0) });
  }
  matches.replaceChildren();
  for (const hit of hits.sort((a, b) => b.score - a.score).slice(0, 12)) {
    const link = document.createElement('a');
    link.href = hit.url;
    const section = document.createElement('span');
    section.textContent = hit.section;
    link.append(section, hit.title);
    link.addEventListener('click', () => dialog.close());
    matches.append(link);
  }
  if (!hits.length) matches.textContent = 'No results. Try a function name or a shorter phrase.';
  selectResult(0);
}
$('.search').addEventListener('click', openSearch);
$('.searchbox button').addEventListener('click', () => dialog.close());
input.addEventListener('input', showMatches);
input.addEventListener('keydown', e => {
  if (e.key === 'Enter') matches.querySelector('.selected')?.click();
  if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    selectResult(selected + (e.key === 'ArrowDown' ? 1 : -1));
  }
});
dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !drawer.hidden) { toggleMenu(false); menu.focus(); }
  if ((e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key === 'k')) && !dialog.open) {
    e.preventDefault();
    openSearch();
  }
});
