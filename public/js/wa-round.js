// WhatsApp to many families, one by one (Students lists and Calls lists). Choose the message, then each family in turn:
// Open WhatsApp (the message is typed in; the person presses Send) or Skip. The next family is ready when you come back.
// The app sends nothing itself. Each family is marked Opened or Skipped on their record.
import { api, get, esc, drawer, toast } from './core.js';
import { waUrl } from './share.js';

const fill = (text, f) => String(text || '').replace(/\{(\w+)\}/g, (m, k) => (k in f ? String(f[k]) : m));
const ago = iso => { const d = Math.round((Date.now() - Date.parse(iso)) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };

/** type: 'students' | 'leads'; ids: the people shown; list: which list ('finishing', 'later', …); title: its name. */
export async function openWaRound({ type, ids, list, title, kind: firstKind }) {
  let m;
  try { m = await get('/api/wa-rounds/messages'); } catch (x) { toast(x.message, 'error'); return; }
  const kinds = Object.entries(m.names);
  const start = firstKind || { events: 'event', finishing: 'renewal', graduated: 'after_course', risk: 'own' }[list] || (type === 'leads' ? 'fees' : 'own');
  const textOf = k => (k === 'fees' ? m.fees : k === 'own' ? '' : m.texts[k]);
  drawer({
    title: `WhatsApp · ${title}`,
    body: `<form id="wa-form" novalidate>
      <div class="field"><label for="wa-kind">Message</label><select id="wa-kind" name="kind">${kinds.map(([k, n]) => `<option value="${k}" ${k === start ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
      <div class="wa-two">
        <div class="field"><label for="wa-text">Text</label><textarea id="wa-text" name="text" rows="8" maxlength="3000"></textarea>
          <div class="hint">Fill-ins: ${m.fill_ins.map(x => `{${x}}`).join(', ')}. Wording is kept in Settings → General; changes here are for this round only.</div></div>
        <div class="field"><span class="label">How it will look</span><div class="wa-bubble" id="wa-prev" aria-live="polite"></div></div>
      </div>
      <div id="wa-who" class="small"></div>
    </form>
    <div id="wa-step" hidden></div>`,
    foot: '<button class="btn" type="button" data-close>Close</button><button class="btn primary" type="submit" form="wa-form" id="wa-go">Start</button>',
    onMount: (d, close) => {
      const form = d.querySelector('#wa-form'); const kindSel = d.querySelector('#wa-kind'); const ta = d.querySelector('#wa-text');
      const step = d.querySelector('#wa-step'); const go = d.querySelector('#wa-go');
      let fams = []; let reqNo = 0;
      async function loadFamilies() {
        const my = ++reqNo;
        d.querySelector('#wa-who').innerHTML = '<p class="muted">Getting the families…</p>';
        try { fams = (await api('POST', '/api/wa-rounds/families', { type, ids, kind: kindSel.value })).families; } catch (x) { d.querySelector('#wa-who').innerHTML = `<p class="err-text">${esc(x.message)}</p>`; return; }
        if (my !== reqNo) return;
        const ok = fams.filter(f => !f.excluded); const out = fams.filter(f => f.excluded); const flagged = ok.filter(f => f.last_sent);
        d.querySelector('#wa-who').innerHTML = `<p><b>${ok.length} famil${ok.length === 1 ? 'y' : 'ies'}</b> to go through, one at a time.${flagged.length ? ` <span class="wa-flag">${flagged.length} already got this message in the last 30 days (marked; you can skip them)</span>` : ''}</p>
          ${out.length ? `<details><summary>${out.length} left out</summary><ul>${out.map(f => `<li>${esc(f.name)}: ${esc(f.excluded)}</li>`).join('')}</ul></details>` : ''}`;
        go.disabled = !ok.length;
        preview();
      }
      const preview = () => { const f = fams.find(x => !x.excluded); d.querySelector('#wa-prev').textContent = fill(ta.value, f ? f.fill : {}) || 'Type the message.'; };
      kindSel.addEventListener('change', () => { ta.value = textOf(kindSel.value); loadFamilies(); });
      ta.addEventListener('input', preview);
      ta.value = textOf(start);
      loadFamilies();

      // One family at a time.
      form.addEventListener('submit', ev => {
        ev.preventDefault();
        if (!ta.value.trim()) { toast('Type the message first', 'error'); return; }
        const queue = fams.filter(f => !f.excluded); const text = ta.value; const kind = kindSel.value;
        let i = 0; let opened = 0; let skipped = 0; let waiting = false;
        form.hidden = true; go.remove(); step.hidden = false;
        const mark = (f, outcome) => api('POST', '/api/wa-rounds/mark', { type: f.type, id: f.id, kind, outcome, list }).catch(x => toast(x.message, 'error'));
        function draw() {
          if (i >= queue.length) {
            step.innerHTML = `<div class="wa-done"><h3>Done</h3><p>${opened} opened in WhatsApp, ${skipped} skipped. Each is noted on the family's record.</p></div>`;
            window.dispatchEvent(new CustomEvent('nm:form-saved', { detail: { id: 'wa-form' } }));
            return;
          }
          const f = queue[i]; const msg = fill(text, f.fill);
          step.innerHTML = `<div class="wa-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${queue.length}" aria-valuenow="${i}"><i class="w${Math.round((i / queue.length) * 20) * 5}"></i></div>
            <p class="small">Family ${i + 1} of ${queue.length} · ${opened} opened, ${skipped} skipped</p>
            <section class="panel wa-card"><h3>${esc(f.name)}</h3><div class="small">${esc(f.fill.parent)} · ${esc(f.phone)}</div>
              ${f.last_sent ? `<p class="wa-flag">Already got this message ${esc(ago(f.last_sent))}.</p>` : ''}
              <div class="wa-bubble">${esc(msg)}</div></section>
            <div class="row wa-actions"><button class="btn" type="button" id="wa-skip">Skip</button>
              <a class="btn primary" id="wa-open" href="${esc(waUrl(f.phone, msg))}" target="_blank" rel="noopener">Open WhatsApp</a></div>`;
          step.querySelector('#wa-skip').addEventListener('click', () => { mark(f, 'Skipped'); skipped++; i++; draw(); });
          step.querySelector('#wa-open').addEventListener('click', () => {
            mark(f, 'Opened'); opened++; waiting = true;
            step.querySelector('.wa-actions').innerHTML = '<span class="small muted">Opened in WhatsApp. The next family appears when you come back.</span><button class="btn primary" type="button" id="wa-next">Next family</button>';
            step.querySelector('#wa-next').addEventListener('click', next);
          });
        }
        function next() { if (!waiting) return; waiting = false; i++; draw(); }
        const back = () => { if (document.visibilityState === 'visible' && waiting) setTimeout(next, 300); };
        document.addEventListener('visibilitychange', back);
        window.addEventListener('focus', back);
        window.addEventListener('nm:drawer-close', () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); }, { once: true });
        draw();
      });
      void close;
    },
  });
}
