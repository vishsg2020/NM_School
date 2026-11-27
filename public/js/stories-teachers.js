// Parents' stories by teacher (/stories/teachers). Public page, no login, no API.
// Deep link: /stories/teachers#minu opens that teacher's page. Content-Security-Policy safe: no inline script or style.
import { TEACHERS } from './stories-teachers-data.js';

const WHATSAPP = '919645209001';
const JOIN_MSG = "Hi, I'd like to join Nalla Malayalam Language Academy. My child is __ years old and lives in __.";
const joinUrl = 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(JOIN_MSG);
document.querySelectorAll('a[href^="https://wa.me/"]').forEach((a) => { a.href = joinUrl; });

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const isML = (s) => /[ഀ-ൿ]/.test(s);
// Text with each hidden child's name shown as a small grey "name hidden" chip.
const withNames = (parent, text) => {
  text.split('{name}').forEach((part, k) => {
    if (k) {
      const chip = el('span', 'nm', 'name hidden');
      chip.lang = 'en';
      parent.append(chip);
    }
    parent.append(part);
  });
  return parent;
};
const plural = (n) => n + (n > 1 ? ' messages' : ' message');

const tabs = document.getElementById('tabs');
const book = document.getElementById('book');
const zoom = document.getElementById('zoom');
book.textContent = '';
const pages = [];

TEACHERS.forEach((t, i) => {
  const tab = el('button', 'tab c-' + t.id);
  tab.type = 'button';
  tab.id = 'tab-' + t.id;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', 'pg-' + t.id);
  const tb = el('b', '', t.ml);
  const ts = el('span', '', t.en + ' · named in ' + plural(t.count));
  ts.lang = 'en';
  tab.append(tb, ts);
  tab.addEventListener('click', () => show(i, true));
  tabs.append(tab);

  const pg = el('section', 'page');
  pg.id = 'pg-' + t.id;
  pg.setAttribute('role', 'tabpanel');
  pg.setAttribute('aria-labelledby', tab.id);
  const to = el('p', 'to', 'To,');
  to.lang = 'en';
  const h = el('h2', 'name', t.ml);
  const sm = el('small', '', t.en);
  sm.lang = 'en';
  h.append(sm);
  const count = el('div', 'count', 'Named in ' + t.count + ' of the 30 messages');
  count.lang = 'en';
  pg.append(to, h, count);

  const pn = t.notes[t.pull];
  const pull = el('p', 'pull');
  pull.lang = isML(pn.q) ? 'ml' : 'en';
  pull.append(withNames(el('mark'), '“' + pn.q + '”'));
  pg.append(pull, el('div', 'pullwho ml', '— ' + pn.who));

  const autos = el('div', 'autos');
  let ink = 0;
  t.notes.forEach((n, k) => {
    if (k === t.pull) return;
    const fig = el('figure', 'auto ink' + (1 + (ink++ % 4)));
    const p = el('p');
    p.lang = isML(n.q) ? 'ml' : 'en';
    withNames(p, '“' + n.q + '”');
    const sig = el('figcaption', 'sig');
    const who = el('span', 'ml', '— ' + n.who);
    const drawing = n.img.includes('drawing');
    const o = el('button', 'orig', drawing ? 'see her drawing' : 'see the message');
    o.type = 'button';
    o.lang = 'en';
    o.addEventListener('click', () => {
      const z = document.getElementById('zimg');
      z.src = n.img;
      z.alt = drawing ? "The child's drawing, names hidden" : 'The original message, names hidden';
      if (typeof zoom.showModal === 'function') zoom.showModal(); else window.open(n.img, '_blank', 'noopener');
    });
    sig.append(who, o);
    fig.append(p, sig);
    autos.append(fig);
  });
  pg.append(autos);

  const nav = el('div', 'nav');
  const next = TEACHERS[(i + 1) % TEACHERS.length];
  const nx = el('button', 'nx', (i < TEACHERS.length - 1 ? 'അടുത്ത പേജ് · ' : 'ആദ്യ പേജ് · ') + next.en + ' →');
  nx.type = 'button';
  nx.addEventListener('click', () => { show((i + 1) % TEACHERS.length, true); tabs.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  nav.append(nx);
  pg.append(nav);
  book.append(pg);
  pages.push({ tab, pg, t });
});

function show(i, updateHash) {
  pages.forEach((p, k) => {
    const on = k === i;
    p.tab.setAttribute('aria-selected', String(on));
    p.tab.tabIndex = on ? 0 : -1;
    p.pg.classList.toggle('on', on);
  });
  book.className = 'book c-' + pages[i].t.id;
  if (updateHash) history.replaceState(null, '', '#' + pages[i].t.id);
}

tabs.addEventListener('keydown', (e) => {
  const i = pages.findIndex((p) => p.tab.getAttribute('aria-selected') === 'true');
  let j = -1;
  if (e.key === 'ArrowRight') j = (i + 1) % pages.length;
  if (e.key === 'ArrowLeft') j = (i - 1 + pages.length) % pages.length;
  if (j >= 0) { e.preventDefault(); show(j, true); pages[j].tab.focus(); }
});
zoom.addEventListener('click', () => zoom.close());

function fromHash() {
  const i = pages.findIndex((p) => p.t.id === location.hash.slice(1));
  show(i >= 0 ? i : 0, false);
}
window.addEventListener('hashchange', fromHash);
fromHash();
