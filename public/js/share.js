// Share with a family: the "Fees & courses" message (from the fee card) and the Parents' stories page, sent on WhatsApp.
// From a candidate or lead, WhatsApp opens their chat with the message typed in; the person presses Send.
import { get, esc, html, raw, drawer, copyText, canView } from './core.js';

/** Share with a family is its own row in Settings → Roles & access. */
export const canShare = () => canView('share');

/** The parent's WhatsApp number in international form (Indian 10-digit numbers get 91 in front). */
export function waNumber(phone) {
  let d = String(phone || '').replace(/\D/g, '').replace(/^00/, '');
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = '91' + d;
  return d;
}
export const waUrl = (phone, text) => `https://wa.me/${phone ? waNumber(phone) : ''}?text=${encodeURIComponent(text)}`;

const fmt = n => Number(n || 0).toLocaleString('en-IN');
/** Same as the server's fees.message (for the Settings preview before saving). */
export function fillMessage(c, storiesLink) {
  const vals = {
    rate_1to1: fmt(c.rate_1to1), rate_batch3: fmt(c.rate_batch3), rate_batch10: fmt(c.rate_batch10), rate_weekend: fmt(c.rate_weekend),
    outside_extra: fmt(c.outside_extra), package: c.package, per_week: c.per_week, weeks: Math.ceil(c.package / c.per_week),
    package_1to1: fmt(c.package * c.rate_1to1), package_batch3: fmt(c.package * c.rate_batch3), package_batch10: fmt(c.package * c.rate_batch10),
    save_batch3: fmt(c.package * (c.rate_1to1 - c.rate_batch3)),
    courses: c.courses.map((x, i) => `${i + 1}. ${x.name}${x.text ? ' – ' + x.text : ''}`).join('\n'),
    stories_link: storiesLink,
  };
  return String(c.message).replace(/\{(\w+)\}/g, (m, k) => (k in vals ? String(vals[k]) : m));
}

// The stories pages staff can send (all public, no login). /stories/simple is the same page as /stories/v2.
export const STORY_PAGES = [
  { key: 'board', path: '/stories', name: 'Chalkboard', note: '30 families · tap a drawing to read', short: '30 families' },
  { key: 'before-now', path: '/stories/before-now', name: 'Before, Now', note: '8 stories · before and after', short: '8 stories' },
  { key: 'v2', path: '/stories/v2', name: 'One at a time', note: '10 stories · Back / Next', short: '10 stories' },
];
export const storiesMessage = link => `നമസ്കാരം! നല്ല മലയാളം ലാംഗ്വേജ് അക്കാദമിയെക്കുറിച്ച് മാതാപിതാക്കൾ പറയുന്നത് ഇവിടെ വായിക്കാം: ${link}\nHello! Here's what parents say about Nalla Malayalam Language Academy: ${link}`;
const storyLink = pg => location.origin + pg.path;

const WA = '<span class="waicon" aria-hidden="true"></span>';

function cards(f, phone, { stacked = false } = {}) {
  const to = phone ? ` to ${esc(phone)}` : '';
  const pg0 = STORY_PAGES[0];
  return html`<div class="share-grid${stacked ? ' stacked' : ''}">
    <section class="panel share-card" id="sh-stories"><h2>Parents' stories</h2>
      <div class="small muted">Real parents' messages to send to new enquiries</div>
      <div class="story-pick" role="radiogroup" aria-label="Which page">
        ${raw(STORY_PAGES.map((pg, i) => `<label class="story-opt"><input type="radio" name="story_page" value="${pg.key}" ${i === 0 ? 'checked' : ''}>
          <img src="img/stories/share-${pg.key}.jpg" alt="" width="64" height="96" loading="lazy">
          <span><b>${esc(pg.name)}</b><span class="small">${esc(stacked ? pg.short : pg.note)}</span><code>${esc(pg.path)}</code></span></label>`).join(''))}
      </div>
      <div class="msg-preview" id="sh-msg">${storiesMessage(storyLink(pg0))}</div>
      <div class="row"><button class="btn" type="button" id="sh-copy-link">Copy link</button>
        <a class="btn primary" id="sh-wa" href="${waUrl(phone, storiesMessage(storyLink(pg0)))}" target="_blank" rel="noopener">${raw(WA)}Send on WhatsApp${raw(to)}</a>
        <a class="btn" id="sh-open" href="${storyLink(pg0)}" target="_blank" rel="noopener">Open the page ↗</a></div>
    </section>
    <section class="panel share-card"><h2>Fees &amp; courses</h2>
      <div class="small muted">Rates, the usual package, the four courses and our links</div>
      <div class="msg-preview">${f.message}</div>
      <div class="row"><button class="btn" type="button" data-copy="fees">Copy</button>
        <a class="btn primary" href="${waUrl(phone, f.message)}" target="_blank" rel="noopener">${raw(WA)}Send on WhatsApp${raw(to)}</a></div>
    </section></div>
    <p class="small muted">${phone ? 'WhatsApp opens their chat with the message typed in. You press Send.' : 'WhatsApp opens and you pick the chat. From a candidate or a lead, it opens their chat directly.'}</p>`;
}
function wire(root, f, phone) {
  const page = () => STORY_PAGES.find(pg => pg.key === root.querySelector('[name=story_page]:checked').value) || STORY_PAGES[0];
  const sync = () => {
    const link = storyLink(page()); const msg = storiesMessage(link);
    root.querySelector('#sh-msg').textContent = msg;
    root.querySelector('#sh-wa').href = waUrl(phone, msg);
    root.querySelector('#sh-open').href = link;
  };
  root.querySelectorAll('[name=story_page]').forEach(r => r.addEventListener('change', sync));
  root.querySelector('#sh-copy-link').addEventListener('click', () => copyText(storyLink(page()), 'Link copied'));
  root.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => copyText(f.message, 'Message copied')));
}

/** Sidebar page "Share with a family". */
export async function renderPage(page) {
  const f = await get('/api/share');
  page.innerHTML = `<div class="page-head"><div><h1>Share with a family</h1>
    <div class="sub">Ready-made WhatsApp messages: parents' stories, and fees and courses. The amounts come from Settings → Payments &amp; receipts → Fees.</div></div></div>
    ${cards(f, '')}`;
  wire(page, f, '');
}

/** From a candidate or lead: the same two messages, to their phone. */
export async function openShare({ phone, name }) {
  const f = await get('/api/share');
  drawer({ title: `Share with ${name || 'the family'}`, body: cards(f, phone, { stacked: true }), onMount: d => wire(d, f, phone) });
}
