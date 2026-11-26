// Parents' stories page (/stories). Public, no login, no API calls.
// One story per screen with Back / Next, a progress bar, swipe and arrow keys.
// The address keeps the place: /stories#3 opens the third story.
import { STORIES, WHATSAPP, WHATSAPP_LABEL } from './stories-data.js';

const $ = (id) => document.getElementById(id);
const card = $('st-card');
const progress = $('st-progress');
const backBtn = $('st-back');
const nextBtn = $('st-next');
const countEl = $('st-count');
const total = STORIES.length + 1; // the stories, then the "book a pre-assessment" screen

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

function fromHash() {
  const n = parseInt(location.hash.slice(1), 10);
  return Number.isFinite(n) && n >= 1 && n <= total ? n - 1 : 0;
}

let index = fromHash();

function quoteNode(text, lang) {
  const q = el('blockquote', 'st-quote');
  q.lang = lang;
  q.append('“');
  text.split('{name}').forEach((part, k) => {
    if (k > 0) {
      const m = el('span', 'st-mask');
      m.setAttribute('role', 'img');
      m.setAttribute('aria-label', 'name hidden');
      q.append(m);
    }
    q.append(part);
  });
  q.append('”');
  return q;
}

function storyView(s) {
  const frag = document.createDocumentFragment();
  frag.append(el('div', 'st-kicker', s.kicker));
  const h = el('h1', 'st-q', s.question);
  h.lang = /[ഀ-ൿ]/.test(s.question) ? 'ml' : 'en';
  frag.append(h);
  frag.append(quoteNode(s.quote, s.lang));
  frag.append(el('div', 'st-who', '— ' + s.who));
  const shots = el('div', 'st-shots');
  s.images.forEach((im) => {
    const b = el('button', 'st-shot');
    b.type = 'button';
    b.setAttribute('aria-label', 'Enlarge: ' + im.alt);
    const img = el('img');
    img.src = im.src;
    img.alt = im.alt;
    img.loading = 'lazy';
    b.append(img);
    b.addEventListener('click', () => openZoom(im));
    shots.append(b);
  });
  frag.append(shots);
  frag.append(el('p', 'st-shot-note', 'The original message. Tap to enlarge.'));
  return frag;
}

function ctaView() {
  const frag = document.createDocumentFragment();
  const logo = el('img', 'st-cta-logo');
  logo.src = '/img/logo-green.png';
  logo.alt = '';
  frag.append(logo);
  const h = el('h1', 'st-cta-title');
  const g = el('span', 'st-grad', 'ഓരോ കുട്ടിക്കും');
  h.append(g, ' ഒരു പഠനയാത്ര.');
  frag.append(h);
  frag.append(el('p', 'st-cta-text', 'കുട്ടിയുടെ മലയാളം നില അറിയാൻ ഒരു ചെറിയ പ്രീ-അസസ്മെന്റ്. WhatsApp ചെയ്യൂ.'));
  frag.append(el('p', 'st-cta-en', 'Book a short pre-assessment for your child. Message us on WhatsApp.'));
  const actions = el('div', 'st-cta-actions');
  const wa = el('a', 'st-btn st-btn-dark', 'WhatsApp ' + WHATSAPP_LABEL);
  const msg = "Hi, I saw the parents' stories. My child is __ years old and lives in __. I'd like to know about the Malayalam classes.";
  wa.href = 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(msg);
  wa.target = '_blank';
  wa.rel = 'noopener';
  const again = el('button', 'st-btn st-btn-outline', 'Read again');
  again.type = 'button';
  again.addEventListener('click', () => go(0));
  actions.append(wa, again);
  frag.append(actions);
  return frag;
}

function renderProgress() {
  progress.replaceChildren(...Array.from({ length: total }, (_, k) => {
    const li = el('li');
    const b = el('button');
    b.type = 'button';
    b.setAttribute('aria-label', k < STORIES.length ? 'Story ' + (k + 1) : 'Book a pre-assessment');
    if (k === index) { b.className = 'is-current'; b.setAttribute('aria-current', 'step'); }
    else if (k < index) b.className = 'is-done';
    b.addEventListener('click', () => go(k));
    li.append(b);
    return li;
  }));
}

function render(focus) {
  const isCta = index === STORIES.length;
  card.className = 'st-card' + (isCta ? ' is-cta' : '');
  card.replaceChildren(isCta ? ctaView() : storyView(STORIES[index]));
  card.style.animation = 'none'; void card.offsetWidth; card.style.animation = '';
  renderProgress();
  countEl.textContent = (index + 1) + ' / ' + total;
  backBtn.disabled = index === 0;
  nextBtn.textContent = isCta ? 'Start again' : 'Next →';
  if (focus) card.focus({ preventScroll: true });
}

function go(k, focus = true) {
  index = (k + total) % total;
  history.replaceState(null, '', '#' + (index + 1));
  render(focus);
}

backBtn.addEventListener('click', () => { if (index > 0) go(index - 1); });
nextBtn.addEventListener('click', () => go(index + 1));
window.addEventListener('hashchange', () => { index = fromHash(); render(false); });
document.addEventListener('keydown', (e) => {
  if ($('st-zoom').open || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'ArrowRight') go(index + 1);
  if (e.key === 'ArrowLeft' && index > 0) go(index - 1);
});

// Swipe left / right on phones.
let sx = null, sy = null;
card.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
card.addEventListener('touchend', (e) => {
  if (sx == null) return;
  const dx = e.changedTouches[0].clientX - sx;
  const dy = e.changedTouches[0].clientY - sy;
  sx = null;
  if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  if (dx < 0) go(index + 1); else if (index > 0) go(index - 1);
});

function openZoom(im) {
  const d = $('st-zoom');
  const img = $('st-zoom-img');
  img.src = im.src;
  img.alt = im.alt;
  if (typeof d.showModal === 'function') d.showModal(); else window.open(im.src, '_blank', 'noopener');
}
$('st-zoom').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

function toast(text) {
  const t = $('st-toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
}

$('st-share').addEventListener('click', async () => {
  const url = location.origin + '/stories';
  const data = { title: "Parents' stories · Nalla Malayalam", text: 'Real messages from Nalla Malayalam parents.', url };
  try {
    if (navigator.share) { await navigator.share(data); return; }
    await navigator.clipboard.writeText(url);
    toast('Link copied');
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    toast(url);
  }
});

render(false);
