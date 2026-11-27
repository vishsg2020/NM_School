// Share with a family: the "Fees & courses" message (from the fee card) and the Parents' stories page, sent on WhatsApp.
// From a candidate or lead, WhatsApp opens their chat with the message typed in; the person presses Send.
import { get, esc, html, raw, drawer, copyText } from './core.js';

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

export const storiesMessage = link => `നമസ്കാരം! നല്ല മലയാളം ഓൺലൈൻ ക്ലാസ്സിനെക്കുറിച്ച് മാതാപിതാക്കൾ പറയുന്നത് ഇവിടെ വായിക്കാം: ${link}\nHello! Here's what parents say about Nalla Malayalam's online classes: ${link}`;

const WA = '<span class="waicon" aria-hidden="true"></span>';

function cards(f, phone) {
  const stories = storiesMessage(f.stories_link);
  const to = phone ? ` to ${esc(phone)}` : '';
  return html`<div class="share-grid">
    <section class="panel share-card"><h2>Fees &amp; courses</h2>
      <div class="small muted">Rates, the usual package, the four courses and our links</div>
      <div class="msg-preview">${f.message}</div>
      <div class="row"><button class="btn" type="button" data-copy="fees">Copy</button>
        <a class="btn primary" href="${waUrl(phone, f.message)}" target="_blank" rel="noopener">${raw(WA)}Send on WhatsApp${raw(to)}</a></div>
    </section>
    <section class="panel share-card"><h2>Parents' stories</h2>
      <div class="small muted">A page of real parents' messages to send to new enquiries</div>
      <div class="msg-preview">${stories}</div>
      <div class="row"><button class="btn" type="button" data-copy="stories">Copy</button>
        <a class="btn primary" href="${waUrl(phone, stories)}" target="_blank" rel="noopener">${raw(WA)}Send on WhatsApp${raw(to)}</a>
        <a class="btn" href="${f.stories_link}" target="_blank" rel="noopener">Open the page ↗</a></div>
    </section></div>
    <p class="small muted">${phone ? 'WhatsApp opens their chat with the message typed in. You press Send.' : 'WhatsApp opens and you pick the chat. From a candidate or a lead, it opens their chat directly.'}</p>`;
}
function wire(root, f) {
  root.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () =>
    copyText(b.dataset.copy === 'fees' ? f.message : storiesMessage(f.stories_link), 'Message copied')));
}

/** Sidebar page "Share with a family". */
export async function renderPage(page) {
  const f = await get('/api/fees');
  page.innerHTML = `<div class="page-head"><div><h1>Share with a family</h1>
    <div class="sub">Ready-made WhatsApp messages: fees and courses, and parents' stories. The amounts come from Settings → Payments &amp; receipts → Fees.</div></div></div>
    ${cards(f, '')}`;
  wire(page, f);
}

/** From a candidate or lead: the same two messages, to their phone. */
export async function openShare({ phone, name }) {
  const f = await get('/api/fees');
  drawer({ title: `Share with ${name || 'the family'}`, body: cards(f, phone), onMount: d => wire(d, f) });
}
