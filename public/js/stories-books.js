// Book reviews (/stories/books). Public page, no login, no API.
// Content-Security-Policy safe: no inline script or style; text goes in with textContent.
import { REVIEWS } from './stories-books-data.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const isML = (s) => /[ഀ-ൿ]/.test(s);
const site = (r) => r.src.replace(' review', '');

// Featured review: its pull line, highlighted.
const [first, ...rest] = REVIEWS;
const feat = document.getElementById('feat');
feat.textContent = '';
feat.lang = first.lang;
feat.append('“', el('mark', '', first.pull), '”');
document.getElementById('featwho').textContent = '★★★★★ ' + first.who + ' · ' + first.src + (first.verified ? ' · Verified Purchase' : '');

const grid = document.getElementById('grid');
rest.forEach((r) => {
  const card = el('article', 'rc');
  const meta = el('div', 'meta');
  meta.lang = 'en';
  const stars = el('span', 'stars', '★★★★★');
  stars.setAttribute('aria-label', '5 stars');
  meta.append(stars);
  if (r.verified) meta.append(el('span', 'vchip', 'Verified Purchase'));
  meta.append(el('span', '', site(r)));
  card.append(meta);
  if (r.title) {
    const h = el('h2', '', r.title);
    h.lang = isML(r.title) ? 'ml' : 'en';
    card.append(h);
  }
  const short = el('p', 'short', '“' + r.short + '”');
  short.lang = r.lang;
  card.append(short);
  const hasMore = r.full.replace(/\s+/g, ' ').trim() !== r.short.replace(/\s+/g, ' ').trim();
  if (hasMore) {
    const full = el('p', 'full', '“' + r.full + '”');
    full.lang = r.lang;
    card.append(full);
  }
  const who = el('div', 'who', '— ' + r.who + ' · ' + r.tag);
  who.lang = isML(r.tag) ? 'ml' : 'en';
  card.append(who);
  if (hasMore) {
    const b = el('button', 'more', 'Read the whole review');
    b.type = 'button';
    b.lang = 'en';
    b.setAttribute('aria-expanded', 'false');
    b.addEventListener('click', () => {
      const open = card.classList.toggle('open');
      b.textContent = open ? 'Show less' : 'Read the whole review';
      b.setAttribute('aria-expanded', String(open));
    });
    card.append(b);
  }
  grid.append(card);
});
