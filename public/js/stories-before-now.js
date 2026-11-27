// Parents' stories, "Before, Now" (/stories/before-now). Public page, no login, no API.
// Content-Security-Policy safe: no inline script or style. Text goes in with textContent, never as HTML.
import { PAIRS, WALL } from './stories-before-now-data.js';

const WHATSAPP = '919645209001';
const JOIN_MSG = "Hi, I'd like to join Nalla Malayalam Language Academy. My child is __ years old and lives in __.";
const joinUrl = 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(JOIN_MSG);
document.querySelectorAll('a[href^="https://wa.me/"]').forEach((a) => { a.href = joinUrl; });

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// Text with each hidden name ({name} or [name]) shown as a small grey "name hidden" chip.
function withNames(parent, text) {
  text.split(/\{name\}|\[name\]/).forEach((part, k) => {
    if (k) {
      const chip = el('span', 'nm', 'name hidden');
      chip.lang = 'en';
      parent.append(chip);
    }
    parent.append(part);
  });
  return parent;
}

const pad = (n) => String(n).padStart(2, '0');
const main = document.getElementById('stories');
main.textContent = '';
PAIRS.forEach((p, i) => {
  const sec = el('section', 'story');
  sec.setAttribute('aria-label', 'Story ' + (i + 1) + ' of ' + PAIRS.length);
  const num = el('div', 'num', pad(i + 1));
  num.setAttribute('aria-hidden', 'true');
  const wrap = el('div', 'wrap');
  const txt = el('div');
  const ml = /[ഀ-ൿ]/;
  const lab1 = el('p', 'lab', 'മുമ്പ് · Before');
  const b = el('p', 'b ml');
  b.lang = ml.test(p.before) ? 'ml' : 'en';
  b.append(withNames(el('span'), p.before));
  const lab2 = el('p', 'lab now', 'ഇപ്പോൾ · Now');
  const a = el('p', 'a ml');
  a.lang = ml.test(p.after) ? 'ml' : 'en';
  a.append(withNames(el('span'), p.after));
  const who = el('div', 'who ml', '— ' + p.who);
  txt.append(lab1, b, lab2, a, who);
  const fig = el('figure', 'shot');
  const img = el('img');
  img.src = p.img;
  img.alt = 'The original message, names hidden';
  img.loading = 'lazy';
  img.decoding = 'async';
  const cap = el('figcaption', '', 'the original message');
  cap.lang = 'en';
  fig.append(img, cap);
  wrap.append(txt, fig);
  sec.append(num, wrap);
  main.append(sec);
});

// The wall: three columns that scroll on their own; each column is doubled so the loop is seamless.
const wall = document.getElementById('wall');
const third = Math.ceil(WALL.length / 3);
[0, 1, 2].forEach((k) => {
  const col = el('div', 'col');
  const items = WALL.slice(k * third, (k + 1) * third);
  [false, true].forEach((copy) => {
    items.forEach((w) => {
      const q = el('div', 'q');
      if (copy) q.setAttribute('aria-hidden', 'true');
      const t = el('b', '', w.t);
      t.lang = 'en';
      const para = el('p', 'ml');
      para.lang = w.l;
      para.append('“');
      withNames(para, w.q);
      para.append('”');
      q.append(t, para);
      col.append(q);
    });
  });
  wall.append(col);
});

// Mark each story as it scrolls into view: red pen through "before", green highlighter on "now".
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }), { threshold: 0.35 });
  document.querySelectorAll('.story').forEach((s) => io.observe(s));
} else {
  document.querySelectorAll('.story').forEach((s) => s.classList.add('in'));
}
