// Well-wishers (Students & families, Admin and Manager): our happiest families, with labels for what they are ready to do.
// "To share": events and news to tell them about, one family at a time by WhatsApp (message typed in; the person presses
// Send) or a call. Teachers' "Happy family" notes wait here and on Today. The app sends nothing itself.
import { api, get, esc, html, raw, drawer, onSubmit, toast, confirmBox, isAdmin, fmtStamp, stateBox, options } from '../core.js';
import { waUrl } from '../share.js';

const fill = (text, f) => String(text || '').replace(/\{(\w+)\}/g, (m, k) => (k in f ? String(f[k]) : m));
const DAY = iso => { const d = new Date(String(iso).slice(0, 10) + 'T00:00:00Z'); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };
const WHEN = at => { if (!at) return ''; const d = new Date(at.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  if (at.length <= 10) return d; const [h, m] = at.slice(11, 16).split(':').map(Number); return `${d}, ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const KIND = { event: 'event', news: 'news', other: 'to share' };
const audName = (labels, a) => (a === 'all' || !a ? 'All well-wishers' : `Families labelled ${(labels.find(l => l.key === a) || { name: a }).name}`);
/** Label chips; the colour follows the label's place in the list. */
export const labelChips = (labels, keys) => `<span class="wl">${keys.map(k => { const i = labels.findIndex(l => l.key === k); return i < 0 ? '' : `<span class="wl${i % 6}">${esc(labels[i].name)}</span>`; }).join('')}</span>`;

export async function renderWellWishers(page, ctx) {
  const reload = () => renderWellWishers(page, ctx);
  const d = await get('/api/well-wishers');
  const f = ctx && ctx.query && ctx.query.f || 'all';
  const count = k => d.people.filter(p => (k === 'all' ? true : p.labels.includes(k))).length;
  let list = d.people.filter(p => f === 'all' || p.labels.includes(f));
  page.innerHTML = html`
    <div class="page-head"><div><h1>Well-wishers</h1><div class="sub">Our happiest families. Tell them first about events and news, by WhatsApp or a call.</div></div>
      <div class="actions"><button class="btn primary" type="button" id="ww-new">+ Something to share</button>${raw(isAdmin() ? '<button class="btn" type="button" id="ww-labels">Labels</button>' : '')}</div></div>
    <section class="panel"><h2>To share</h2>
      ${raw(d.shares.length ? d.shares.map(sh => shareRow(sh, d.labels)).join('') : '<p class="muted">Nothing to share right now. Add an event in Settings → Offers & events with "Share with well-wishers", or tap + Something to share.</p>')}
      ${raw(d.closed.length ? `<details class="ww-closed"><summary>Finished (${d.closed.length})</summary>${d.closed.map(sh => shareRow(sh, d.labels, true)).join('')}</details>` : '')}
    </section>
    ${raw(d.suggestions.length ? `<section class="panel ww-sug"><h2>Teachers say these families are very happy</h2>${d.suggestions.map(g => `<div class="ww-sugrow">
      <div><b>${esc(g.student_name)}</b>${g.course ? ` <span class="small muted">· ${esc(g.course)}</span>` : ''}<div class="small muted">${esc(g.teacher_name || 'Teacher')}: “${esc(g.note)}”</div></div>
      <div class="row"><button class="btn small primary" type="button" data-sug-add="${g.id}">Add as well-wisher</button><button class="btn small" type="button" data-sug-no="${g.id}">Not now</button></div></div>`).join('')}</section>` : '')}
    <section class="panel"><div class="ww-head"><h2>${d.people.length} well-wisher${d.people.length === 1 ? '' : 's'}</h2><input type="search" id="ww-q" placeholder="Search" aria-label="Search well-wishers"></div>
      <div class="ftabs" role="group" aria-label="Show">${raw([['all', 'All'], ...d.labels.map(l => [l.key, l.name])].map(([k, n]) => `<a class="ftab ${k === f ? 'on' : ''}" href="#/well-wishers${k === 'all' ? '' : '?f=' + encodeURIComponent(k)}">${esc(n)} <b>${count(k)}</b></a>`).join(''))}</div>
      ${raw(list.length ? `<div class="table-wrap"><table class="wwt"><thead><tr><th>Family</th><th>Ready to</th><th>Photos</th><th>Last reached</th><th></th></tr></thead><tbody>${list.map(p => `<tr data-name="${esc((p.student_name + ' ' + (p.parent_name || '') + ' ' + (p.location || '')).toLowerCase())}">
        <td><a href="#/student/${p.student_id}"><b>${esc(p.student_name)}</b></a><div class="small muted">${esc([p.parent_name && `Parent ${p.parent_name}`, p.location, p.course && `${p.course}${p.course_status && p.course_status !== 'Active' ? ` (${p.course_status.toLowerCase()})` : ''}`].filter(Boolean).join(' · '))}</div>${p.note ? `<div class="small ww-note">“${esc(p.note)}”</div>` : ''}</td>
        <td>${p.labels.length ? labelChips(d.labels, p.labels) : '<span class="small muted">—</span>'}</td>
        <td class="small"><span class="ph-only">Photos: </span>${p.photo_consent === true ? 'Yes' : p.photo_consent === false ? 'No' : '<span class="muted">Not asked</span>'}</td>
        <td class="small">${p.last_at ? `${esc(p.last_outcome)} · ${esc(DAY(p.last_at))}<div class="muted">${esc(p.last_title)}</div>` : '<span class="muted">Not yet</span>'}</td>
        <td><button class="btn small" type="button" data-ww="${p.student_id}" data-wwname="${esc(p.student_name)}">Edit</button></td></tr>`).join('')}</tbody></table></div>`
        : stateBox('empty', d.people.length ? 'No one with this label yet' : 'No well-wishers yet', d.people.length ? '' : ' Open a happy family\'s student page and tap ♥ Well-wisher.'))}
    </section>`;
  const q = page.querySelector('#ww-q');
  q?.addEventListener('input', () => { const v = q.value.trim().toLowerCase(); page.querySelectorAll('.wwt tbody tr').forEach(tr => { tr.hidden = v && !tr.dataset.name.includes(v); }); });
  page.querySelector('#ww-new').addEventListener('click', () => shareForm(null, d.labels, reload));
  page.querySelector('#ww-labels')?.addEventListener('click', () => labelsForm(d.labels, reload));
  page.onclick = e => {
    const w = e.target.closest('[data-ww]'); if (w) { wellWisherForm(w.dataset.ww, w.dataset.wwname, reload); return; }
    const go = e.target.closest('[data-round]'); if (go) { openShareRound(go.dataset.round, reload); return; }
    const ed = e.target.closest('[data-shedit]'); if (ed) { shareForm(d.shares.concat(d.closed).find(x => String(x.id) === ed.dataset.shedit), d.labels, reload); return; }
    const cl = e.target.closest('[data-shclose]'); if (cl) { api('PUT', `/api/ww-shares/${cl.dataset.shclose}`, { close: cl.dataset.on === '1' }).then(reload).catch(x => toast(x.message, 'error')); return; }
    const sa = e.target.closest('[data-sug-add]'); if (sa) { const g = d.suggestions.find(x => String(x.id) === sa.dataset.sugAdd); wellWisherForm(g.student_id, g.student_name, reload, g); return; }
    const sn = e.target.closest('[data-sug-no]'); if (sn) { declineSuggestion(sn.dataset.sugNo, reload); }
  };
}

function shareRow(sh, labels, closed = false) {
  const done = sh.total - sh.left;
  const how = [sh.whatsapp && `${sh.whatsapp} WhatsApp`, sh.called && `${sh.called} called`, sh.skipped && `${sh.skipped} skipped`].filter(Boolean).join(', ');
  return `<div class="ww-share"><div class="ww-sh-main"><b>${esc(sh.title)}</b> <span class="small muted">· ${esc(KIND[sh.kind])}${sh.event_at ? ' · ' + esc(WHEN(sh.event_at)) : ''}${sh.offer_id ? ' · from Offers & events' : sh.created_by_name ? ' · added by ' + esc(sh.created_by_name) : ''}</span>
    <div class="small muted">${esc(audName(labels, sh.audience))}${sh.passed && !closed ? ' · <b>the event has passed</b>' : ''}</div>
    <progress class="ww-bar" max="${sh.total || 1}" value="${done}" aria-label="${done} of ${sh.total} reached"></progress>
    <div class="small">${sh.total ? `${done} of ${sh.total} reached${how ? ' · ' + esc(how) : ''}` : 'No families with this label yet'}</div></div>
    <div class="row ww-sh-btns">${closed ? `<button class="btn small" type="button" data-shclose="${sh.id}" data-on="0">Reopen</button>`
      : `${sh.total && sh.left ? `<button class="btn small primary" type="button" data-round="${sh.id}">${done ? `Continue (${sh.left} left)` : 'Start'}</button>` : sh.total ? `<button class="btn small" type="button" data-round="${sh.id}">See who</button>` : ''}
        <button class="btn small" type="button" data-shedit="${sh.id}">Edit</button><button class="btn small" type="button" data-shclose="${sh.id}" data-on="1">${sh.left && !sh.passed ? 'Close' : 'Done'}</button>`}</div></div>`;
}

/** ♥ Well-wisher drawer (student page, the list, a teacher's suggestion). */
export async function wellWisherForm(studentId, name, after, suggestion) {
  let d; try { d = await get(`/api/students/${studentId}/well-wisher`); } catch (x) { toast(x.message, 'error'); return; }
  const w = d.well_wisher; const sug = suggestion || d.suggestion;
  const note = w ? w.note : sug ? `${sug.teacher_name || 'Teacher'}: ${sug.note}` : '';
  drawer({
    title: `♥ Well-wisher · ${name}`,
    body: html`<form id="ww-form" novalidate>
      <p class="small muted">A happy family we can count on. They are on the Well-wishers list, and we remember to tell them about events and news.</p>
      ${raw(sug && !w ? `<div class="notice">Suggested by ${esc(sug.teacher_name || 'the teacher')}: “${esc(sug.note)}”</div>` : '')}
      <div class="field"><label for="ww-note">Why (for the team)</label><textarea id="ww-note" name="note" rows="2" maxlength="500" placeholder="e.g. Mother sends voice notes after every class; told 3 friends about us">${note || ''}</textarea></div>
      <fieldset><legend>Ready to…</legend><div class="ww-chk">${raw(d.labels.map(l => `<label><input type="checkbox" name="lb_${esc(l.key)}" ${w && w.labels.includes(l.key) ? 'checked' : ''}><span><b>${esc(l.name)}</b>${l.hint ? `<small>${esc(l.hint)}</small>` : ''}</span></label>`).join(''))}</div></fieldset>
      <p class="small">📷 Photos and videos: <b>${d.photo_consent === true ? 'Yes' : d.photo_consent === false ? 'No' : 'Not asked yet'}</b> <span class="muted">(the family's own answer)</span></p>
      ${raw(w ? `<p class="small muted">Added by ${esc(w.added_by_name || '—')}, ${esc(fmtStamp(w.added_at))}.</p>` : '')}
      ${raw(d.history.length ? `<details><summary class="small">Shared with them (${d.history.length})</summary><ul class="small">${d.history.map(h => `<li>${esc(h.title)}: ${esc(h.outcome)} · ${esc(DAY(h.at))}${h.by_name ? ' · ' + esc(h.by_name) : ''}${h.note ? ` · “${esc(h.note)}”` : ''}</li>`).join('')}</ul></details>` : '')}
    </form>`,
    foot: `${w ? '<button class="btn danger" type="button" id="ww-del">Remove from well-wishers</button>' : ''}<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="ww-form">${w ? 'Save' : 'Add as well-wisher'}</button>`,
    onMount: (dlg, close) => {
      onSubmit(dlg.querySelector('#ww-form'), async v => {
        const labels = Object.keys(v).filter(k => k.startsWith('lb_') && v[k]).map(k => k.slice(3));
        await api('PUT', `/api/students/${studentId}/well-wisher`, { labels, note: v.note });
        close(); toast(w ? 'Saved' : `${name} is now a well-wisher ♥`); after && after();
      });
      dlg.querySelector('#ww-del')?.addEventListener('click', async () => {
        if (!(await confirmBox({ title: 'Remove from well-wishers?', message: `${name} leaves the list. What was shared with them is kept.`, confirmLabel: 'Remove', danger: true }))) return;
        await api('DELETE', `/api/students/${studentId}/well-wisher`, {}); close(); toast('Removed'); after && after();
      });
    },
  });
}

export async function declineSuggestion(id, after) {
  if (!(await confirmBox({ title: 'Not now?', message: 'The suggestion is set aside. The teacher can suggest the family again later.', confirmLabel: 'Not now' }))) return;
  try { await api('POST', `/api/ww-suggestions/${id}/decline`, {}); toast('Set aside'); after && after(); } catch (x) { toast(x.message, 'error'); }
}

/** + Something to share, or Edit. */
function shareForm(sh, labels, after) {
  const v = sh || { kind: 'news', audience: 'all' };
  drawer({
    title: sh ? `Edit · ${sh.title}` : 'Something to share',
    body: html`<form id="wsh-form" novalidate>
      <p class="small muted">News, a book launch, a student's achievement or an event: the well-wishers you choose are listed so you can message or call each one.</p>
      <div class="grid2"><div class="field"><label for="wsh-kind">Kind</label><select id="wsh-kind" name="kind">${raw(options([['news', 'News'], ['event', 'Event'], ['other', 'Something else']], v.kind))}</select></div>
        <div class="field"><label for="wsh-at">Date and time (IST)</label><input id="wsh-at" name="event_at" type="datetime-local" value="${v.event_at || ''}"><div class="hint">For an event</div></div></div>
      <div class="field"><label for="wsh-title">What to share *</label><input id="wsh-title" name="title" maxlength="120" value="${v.title || ''}" placeholder="e.g. Nalla Malayalam on Manorama News"></div>
      <div class="field"><label for="wsh-aud">Share with</label><select id="wsh-aud" name="audience">${raw(options([['all', 'All well-wishers'], ...labels.map(l => [l.key, `Families labelled ${l.name}`])], v.audience))}</select></div>
      <div class="field"><label for="wsh-msg">WhatsApp message</label><textarea id="wsh-msg" name="message" rows="5" maxlength="1500" placeholder="Leave empty for a standard message">${v.message || ''}</textarea><div class="hint">Fill-ins: {parent} {child}. You can change it for each family when you send.</div></div>
    </form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="wsh-form">Save</button>',
    onMount: (dlg, close) => onSubmit(dlg.querySelector('#wsh-form'), async val => {
      if (sh) await api('PUT', `/api/ww-shares/${sh.id}`, val); else await api('POST', '/api/ww-shares', val);
      close(); toast('Saved'); after && after();
    }),
  });
}

/** Share round: each family in turn, WhatsApp (typed in), Called (with a note) or Skip. Saved as you go. */
export async function openShareRound(id, after) {
  let sh; try { sh = await get(`/api/ww-shares/${id}`); } catch (x) { toast(x.message, 'error'); return; }
  let changed = false;
  drawer({
    title: `Share · ${sh.title}`,
    body: `<div class="field"><label for="wr-msg">Message</label><textarea id="wr-msg" rows="5" maxlength="1500"></textarea><div class="hint">Fill-ins: {parent} {child}. Changes here are for this round.</div></div>
      <p class="small muted" id="wr-sum" aria-live="polite"></p><div id="wr-list"></div>`,
    foot: '<button class="btn" type="button" data-close>Close</button>',
    onMount: (dlg) => {
      const ta = dlg.querySelector('#wr-msg'); ta.value = sh.message;
      const list = dlg.querySelector('#wr-list');
      const draw = () => {
        const left = sh.people.filter(p => !p.contact).length;
        dlg.querySelector('#wr-sum').textContent = sh.people.length ? `${sh.people.length - left} of ${sh.people.length} reached · ${left} left. WhatsApp opens with the message typed in; you press Send. Or call and tap Called.` : 'No well-wishers in this group yet.';
        list.innerHTML = sh.people.map(p => `<div class="wr-row" data-sid="${p.student_id}"><div><b>${esc(p.name)}</b><div class="small muted">${esc([p.parent, p.phone, p.location].filter(Boolean).join(' · '))}</div></div>
          ${p.contact ? `<div class="wr-done"><span>✓ ${esc(p.contact.outcome)} · ${esc(DAY(p.contact.at))}${p.contact.by_name ? ' · ' + esc(p.contact.by_name) : ''}${p.contact.note ? ` · “${esc(p.contact.note)}”` : ''}</span> <button class="linkish small" type="button" data-undo>Undo</button></div>`
            : `<div class="row"><a class="btn small primary" target="_blank" rel="noopener" data-wa href="${esc(waUrl(p.phone, fill(ta.value, p.fill)))}">WhatsApp</a><a class="btn small" href="tel:${esc(String(p.phone || '').replace(/[^\d+]/g, ''))}" data-tel>Call</a><button class="btn small" type="button" data-called>Called</button><button class="btn small" type="button" data-skip>Skip</button></div>`}</div>`).join('');
      };
      const mark = async (p, outcome, note) => {
        await api('POST', `/api/ww-shares/${id}/contact`, { student_id: p.student_id, outcome, note });
        p.contact = outcome === 'undo' ? null : { outcome, at: new Date().toISOString(), by_name: 'you', note: note || null }; changed = true; draw();
      };
      ta.addEventListener('input', () => list.querySelectorAll('[data-wa]').forEach(a => { const p = sh.people.find(x => String(x.student_id) === a.closest('[data-sid]').dataset.sid); a.href = waUrl(p.phone, fill(ta.value, p.fill)); }));
      list.addEventListener('click', e => {
        const row = e.target.closest('[data-sid]'); if (!row) return;
        const p = sh.people.find(x => String(x.student_id) === row.dataset.sid);
        if (e.target.closest('[data-wa]')) { mark(p, 'WhatsApp').catch(x => toast(x.message, 'error')); return; }
        if (e.target.closest('[data-skip]')) { mark(p, 'Skipped').catch(x => toast(x.message, 'error')); return; }
        if (e.target.closest('[data-undo]')) { mark(p, 'undo').catch(x => toast(x.message, 'error')); return; }
        if (e.target.closest('[data-called]')) {
          const box = row.querySelector('.row'); box.innerHTML = '<input class="wr-note" maxlength="300" placeholder="What did they say? (optional)" aria-label="Note after the call"><button class="btn small primary" type="button" data-save>Save</button>';
          box.querySelector('input').focus();
          box.querySelector('[data-save]').addEventListener('click', ev => { ev.stopPropagation(); mark(p, 'Called', box.querySelector('input').value).catch(x => toast(x.message, 'error')); });
        }
      });
      window.addEventListener('nm:drawer-close', () => { if (changed && after) after(); }, { once: true });
      draw();
    },
  });
}

/** Admin: the labels (name and a short note). */
function labelsForm(labels, after) {
  const row = (l, i) => `<div class="ww-lrow" data-key="${esc(l.key || '')}"><input name="n${i}" maxlength="40" value="${esc(l.name || '')}" aria-label="Label name" placeholder="Label"><input name="h${i}" maxlength="100" value="${esc(l.hint || '')}" aria-label="Short note" placeholder="Short note"><button class="btn small" type="button" data-rm aria-label="Remove label">×</button></div>`;
  drawer({
    title: 'Well-wisher labels',
    body: `<form id="wl-form" novalidate><p class="small muted">What a well-wisher is ready to do. Renaming keeps the families' labels; removing one takes it off everyone.</p>
      <div id="wl-rows">${labels.map(row).join('')}</div><button class="btn small" type="button" id="wl-add">+ Add a label</button></form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="wl-form">Save</button>',
    onMount: (dlg, close) => {
      const rows = dlg.querySelector('#wl-rows'); let n = labels.length;
      dlg.querySelector('#wl-add').addEventListener('click', () => { rows.insertAdjacentHTML('beforeend', row({}, n++)); rows.lastElementChild.querySelector('input').focus(); });
      rows.addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) b.closest('.ww-lrow').remove(); });
      onSubmit(dlg.querySelector('#wl-form'), async () => {
        const list = [...rows.querySelectorAll('.ww-lrow')].map(r => ({ key: r.dataset.key || undefined, name: r.querySelectorAll('input')[0].value, hint: r.querySelectorAll('input')[1].value })).filter(l => l.name.trim());
        await api('PUT', '/api/settings/ww-labels', { labels: list }); close(); toast('Labels saved'); after && after();
      });
    },
  });
}

/** Teacher: ♥ Happy family on the class page. */
export function happyFamilyForm(studentId, name, after) {
  drawer({
    title: `♥ Happy family · ${name}`,
    body: html`<form id="hf-form" novalidate><p class="small muted">Is this family very happy with the classes? Tell the Academy. The Manager may invite them to events or ask for a testimonial.</p>
      <div class="field"><label for="hf-note">What makes you say so? *</label><textarea id="hf-note" name="note" rows="3" maxlength="500" placeholder="e.g. Mother thanks me after every class and shares the videos with relatives"></textarea></div></form>`,
    foot: '<button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit" form="hf-form">Send to the Manager</button>',
    onMount: (dlg, close) => onSubmit(dlg.querySelector('#hf-form'), async v => {
      await api('POST', `/api/students/${studentId}/happy-family`, v); close(); toast('Sent to the Manager. Thank you!'); after && after();
    }),
  });
}
