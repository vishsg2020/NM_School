// Parents' stories board (/stories). Public page, no login, no API.
// 30 chalk doodles; tapping one opens the family's real message on a taped note.
// Deep link: /stories#s20 opens that story. Content-Security-Policy safe: no inline script or style.
import { STORIES, WHATSAPP } from './stories-board-data.js';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const n = STORIES.length;
const JOIN_MSG = "Hi, I'd like to join Nalla Malayalam Language Academy. My child is __ years old and lives in __.";
const joinUrl = 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(JOIN_MSG);
document.querySelectorAll('a[href^="https://wa.me/"]').forEach((a) => { a.href = joinUrl; });

// Which stories this visitor has opened, kept for this browser tab only.
let read = new Set();
try { read = new Set(JSON.parse(sessionStorage.getItem('nm-stories-read') || '[]')); } catch { /* storage unavailable */ }
function saveRead() { try { sessionStorage.setItem('nm-stories-read', JSON.stringify([...read])); } catch { /* ignore */ } }

let open = -1;
const tiles = [];

function doodle(d, size) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  if (size) { svg.setAttribute('width', size); svg.setAttribute('height', size); }
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '2.8');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  p.setAttribute('filter', 'url(#chalk)');
  svg.append(p);
  return svg;
}

function buildBoard() {
  const grid = $('cb-grid');
  grid.textContent = '';
  STORIES.forEach((s, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cb-tile';
    b.lang = 'en';
    b.append(doodle(s.icon, 58));
    const t = document.createElement('span');
    t.className = 'cb-tile-t';
    t.textContent = s.title;
    b.append(t);
    b.addEventListener('click', () => show(i));
    li.append(b);
    grid.append(li);
    tiles.push(b);
  });
  paintTiles();
}

function paintTiles() {
  STORIES.forEach((s, i) => {
    const isRead = read.has(s.id);
    tiles[i].classList.toggle('is-read', isRead);
    tiles[i].setAttribute('aria-label', s.title + (isRead ? ' (read)' : ''));
  });
  const k = STORIES.filter((s) => read.has(s.id)).length;
  $('cb-count').textContent = k ? k + ' of ' + n + ' stories read' : n + ' drawings · ' + n + ' families';
}

// Quote text with each hidden name shown as a small grey chip.
function fillQuote(el, s) {
  el.textContent = '';
  el.lang = s.lang;
  el.append('“');
  s.quote.split('{name}').forEach((part, k) => {
    if (k) {
      const chip = document.createElement('span');
      chip.className = 'cb-name';
      chip.lang = 'en';
      chip.textContent = 'name hidden';
      el.append(chip);
    }
    el.append(part);
  });
  el.append('”');
}

function show(i, fromHash) {
  open = (i + n) % n;
  const s = STORIES[open];
  read.add(s.id);
  saveRead();
  paintTiles();
  $('cb-note-icon').setAttribute('d', s.icon);
  $('cb-note-title').textContent = s.title;
  fillQuote($('cb-quote'), s);
  $('cb-who').textContent = '— ' + s.who;
  $('cb-pos').textContent = (open + 1) + ' / ' + n;
  const box = $('cb-photos');
  box.textContent = '';
  s.images.forEach((im) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cb-photo';
    btn.setAttribute('aria-label', 'Show the original message larger');
    const img = document.createElement('img');
    img.src = im.src;
    img.width = im.w;
    img.height = im.h;
    img.alt = 'The original message, names hidden';
    img.decoding = 'async';
    btn.append(img);
    btn.addEventListener('click', () => zoom(im.src));
    box.append(btn);
  });
  const note = $('cb-note');
  note.scrollTop = 0;
  if (!note.open) {
    if (typeof note.showModal === 'function') note.showModal(); else note.setAttribute('open', '');
  }
  if (!fromHash) history.replaceState(null, '', '#' + s.id);
  // Fetch the next story's picture so Next feels instant.
  const nx = STORIES[(open + 1) % n].images[0];
  if (nx) { const pre = new Image(); pre.src = nx.src; }
}

function closeNote() {
  const note = $('cb-note');
  if (note.open) note.close();
}

$('cb-note').addEventListener('close', () => {
  const back = tiles[open];
  open = -1;
  history.replaceState(null, '', location.pathname + location.search);
  if (back) back.focus();
});
$('cb-note').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeNote(); });
$('cb-x').addEventListener('click', closeNote);
$('cb-prev').addEventListener('click', () => show(open - 1));
$('cb-next').addEventListener('click', () => show(open + 1));
$('cb-note').addEventListener('keydown', (e) => {
  if (e.target.closest && e.target.closest('a')) return;
  if (e.key === 'ArrowRight') { e.preventDefault(); show(open + 1); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); show(open - 1); }
});

// Swipe left or right on the note to move between stories.
let x0 = null;
$('cb-note').addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
$('cb-note').addEventListener('touchend', (e) => {
  if (x0 === null) return;
  const dx = e.changedTouches[0].clientX - x0;
  x0 = null;
  if (Math.abs(dx) > 60) show(open + (dx < 0 ? 1 : -1));
});

function zoom(src) {
  const z = $('cb-zoom');
  $('cb-zoom-img').src = src;
  $('cb-zoom-img').alt = 'The original message, names hidden';
  if (typeof z.showModal === 'function') z.showModal(); else window.open(src, '_blank', 'noopener');
}
$('cb-zoom').addEventListener('click', (e) => { if (e.target === e.currentTarget || e.target.id === 'cb-zoom-img') e.currentTarget.close(); });
$('cb-zoom-x').addEventListener('click', () => $('cb-zoom').close());

function toast(text) {
  const t = $('cb-toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
}

$('cb-share').addEventListener('click', async () => {
  const url = location.origin + '/stories';
  const data = { title: "Parents' stories · Nalla Malayalam Language Academy", text: '30 drawings, 30 families. Real messages from Nalla Malayalam Language Academy families.', url };
  try {
    if (navigator.share) { await navigator.share(data); return; }
    await navigator.clipboard.writeText(url);
    toast('Link copied');
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    toast(url);
  }
});

function fromHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  const i = STORIES.findIndex((s) => s.id === id);
  if (i >= 0) show(i, true);
}
window.addEventListener('hashchange', () => { if (!location.hash) { closeNote(); return; } fromHash(); });

buildBoard();
fromHash();
