'use strict';
// Offers & events for families: the Offers tab of the family login (refer a friend, events with "I'm interested",
// the family's own gift coupon, books) and Settings → Offers & events where the team adds them.
const { audit } = require('../audit');
const { bad, notFound, str, oneOf, int, idParam, bool, isValidDate, isValidDateTime, today } = require('../util');
const AC = require('../after-course');
const WW = require('./well-wishers');

const REF_KEY = 'family_referral';
const REF_DEFAULTS = {
  on: true, friend_pct: 5, reward: 500,
  message: "Hi! {child} learns Malayalam online with Nalla Malayalam Language Academy and we really like it. If you join, mention {parent} and you get {friend_pct}% off your first course. https://www.nallamalayalam.in/ · WhatsApp +91 96452 09001",
};
async function referral(db) {
  const r = await db.get('SELECT value FROM app_settings WHERE key = ?', [REF_KEY]);
  return { ...REF_DEFAULTS, ...(r ? JSON.parse(r.value) : {}) };
}
function readReferral(b) {
  return {
    on: bool(b.on),
    friend_pct: int(b.friend_pct, { min: 0, max: 50, required: true, name: 'Friend discount %' }),
    reward: int(b.reward, { min: 0, max: 100000, required: true, name: 'Book coupon ₹' }),
    message: str(b.message, { max: 1000, name: 'Share message' }) || REF_DEFAULTS.message,
  };
}

const httpUrl = (v, name) => {
  const s = str(v, { max: 300, name });
  if (s && !/^https:\/\/[^\s]+$/i.test(s)) throw bad(`${name}: a full https:// link`, { field: name });
  return s || null;
};
function readOffer(b) {
  const o = {
    kind: oneOf(b.kind, ['offer', 'event', 'news'], { required: true, name: 'Kind' }),
    title: str(b.title, { required: true, max: 120, name: 'Title' }),
    body: str(b.body, { max: 600, name: 'Text' }) || null,
    event_at: str(b.event_at, { max: 16, name: 'Event date and time' }) || null,
    starts_on: str(b.starts_on, { max: 10, name: 'Show from' }) || null,
    ends_on: str(b.ends_on, { max: 10, name: 'Show until' }) || null,
    link_url: httpUrl(b.link_url, 'Link'),
    link_label: str(b.link_label, { max: 40, name: 'Button text' }) || null,
    audience: oneOf(b.audience || 'all', ['all', 'active'], { name: 'Who sees it' }),
    active: b.active === undefined ? 1 : (bool(b.active) ? 1 : 0),
  };
  if (o.kind === 'event' && !o.event_at) throw bad('An event needs its date and time', { field: 'Event date and time' });
  if (o.event_at && !isValidDateTime(o.event_at)) throw bad('Event date and time is not valid', { field: 'Event date and time' });
  for (const [k, n] of [['starts_on', 'Show from'], ['ends_on', 'Show until']]) if (o[k] && !isValidDate(o[k])) throw bad(`${n} is not a valid date`, { field: n });
  if (o.starts_on && o.ends_on && o.ends_on < o.starts_on) throw bad('Show until is before Show from', { field: 'Show until' });
  return o;
}

/** What a family sees today: live, in its dates, events not yet past, and "active families only" ones when they have a running course. */
async function forFamily(db, kids) {
  const d = today();
  const ids = kids.map(k => k.id);
  const active = ids.length ? !!(await db.get(`SELECT 1 AS x FROM enrollments WHERE status = 'Active' AND student_id = ANY(?::int[]) LIMIT 1`, [ids])) : false;
  const rows = await db.all(`SELECT id, kind, title, body, event_at, link_url, link_label, audience, created_at FROM family_offers
    WHERE active = 1 AND (starts_on IS NULL OR starts_on <= @d) AND (ends_on IS NULL OR ends_on >= @d)
      AND (event_at IS NULL OR substr(event_at, 1, 10) >= @d) AND (audience = 'all' OR @active)
    ORDER BY CASE WHEN kind = 'event' THEN 0 ELSE 1 END, COALESCE(event_at, created_at)`, { d, active });
  return rows;
}

/** Staff: Settings → Offers & events (Admin and Manager). */
module.exports = (app, { db, access }) => {
  const mgr = access.perm('students', { manager: true });

  app.get('/api/offers', mgr, async (_req, res) => {
    const rows = await db.all(`SELECT o.*, u.name AS created_by_name, (SELECT COUNT(*)::int FROM family_offer_interest i WHERE i.offer_id = o.id) AS interested,
        (SELECT sh.audience FROM ww_shares sh WHERE sh.offer_id = o.id) AS ww_audience
      FROM family_offers o LEFT JOIN users u ON u.id = o.created_by ORDER BY o.active DESC, COALESCE(o.event_at, o.created_at) DESC`);
    res.json({ offers: rows, referral: await referral(db), default_message: REF_DEFAULTS.message, today: today() });
  });
  app.post('/api/offers', mgr, async (req, res) => {
    const o = readOffer(req.body);
    const ww = await WW.readAudience(db, req.body.ww_share);
    const r = await db.get(`INSERT INTO family_offers (kind, title, body, event_at, starts_on, ends_on, link_url, link_label, audience, active, created_by)
      VALUES (@kind, @title, @body, @event_at, @starts_on, @ends_on, @link_url, @link_label, @audience, @active, @by) RETURNING *`, { ...o, by: req.user.id });
    await audit(db, req.user, 'family_offer', r.id, 'created', null, o);
    await WW.syncOffer(db, req.user, r, ww);
    res.status(201).json(r);
  });
  app.put('/api/offers/:id', mgr, async (req, res) => {
    const id = idParam(req.params.id);
    const before = await db.get('SELECT * FROM family_offers WHERE id = ?', [id]);
    if (!before) throw notFound('Offer');
    const o = readOffer(req.body);
    const ww = await WW.readAudience(db, req.body.ww_share);
    const r = await db.get(`UPDATE family_offers SET kind=@kind, title=@title, body=@body, event_at=@event_at, starts_on=@starts_on, ends_on=@ends_on,
      link_url=@link_url, link_label=@link_label, audience=@audience, active=@active, updated_at=now_iso() WHERE id=@id RETURNING *`, { ...o, id });
    await audit(db, req.user, 'family_offer', id, 'updated', before, o);
    await WW.syncOffer(db, req.user, r, ww);
    res.json(r);
  });
  app.delete('/api/offers/:id', mgr, async (req, res) => {
    const id = idParam(req.params.id);
    const before = await db.get('SELECT * FROM family_offers WHERE id = ?', [id]);
    if (!before) throw notFound('Offer');
    await db.run('DELETE FROM family_offers WHERE id = ?', [id]);
    await audit(db, req.user, 'family_offer', id, 'deleted', before, null);
    res.json({ ok: true });
  });
  // Who tapped "I'm interested" (Manager level: holds the families' numbers).
  app.get('/api/offers/:id/interested', mgr, async (req, res) => {
    const id = idParam(req.params.id);
    if (!(await db.get('SELECT 1 AS x FROM family_offers WHERE id = ?', [id]))) throw notFound('Offer');
    res.json(await db.all(`SELECT f.id, f.parent_name, f.phone, i.at FROM family_offer_interest i JOIN families f ON f.id = i.family_id WHERE i.offer_id = ? ORDER BY i.at DESC`, [id]));
  });
  app.put('/api/settings/referral', mgr, async (req, res) => {
    const before = await referral(db);
    const v = readReferral(req.body);
    await db.run(`INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now_iso()`, [REF_KEY, JSON.stringify(v), req.user.id]);
    await audit(db, req.user, 'settings', 0, 'family_referral', before, v);
    res.json(v);
  });
};

/** Family: the Offers tab. `fam` signs the family in; `kidsOf` lists their children. */
module.exports.familyRoutes = (app, db, fam, kidsOf) => {
  app.get('/api/family/offers', fam, async (req, res) => {
    const kids = await kidsOf(db, req.family);
    const rows = await forFamily(db, kids);
    const mine = new Set((await db.all('SELECT offer_id FROM family_offer_interest WHERE family_id = ?', [req.family.id])).map(r => r.offer_id));
    const ref = await referral(db);
    const ac = await AC.settings(db);
    // The family's own gift: the after-course coupon, for each child whose course is finished.
    const gifts = [];
    for (const k of kids) {
      const e = await db.get('SELECT * FROM enrollments WHERE student_id = ? ORDER BY id DESC LIMIT 1', [k.id]);
      const done = e ? await AC.finishedOn(db, e) : null;
      const c = done ? AC.coupon(ac, done) : null;
      if (c && !gifts.some(g => g.code === c.code)) gifts.push({ ...c, child: k.first_name || k.student_name.split(' ')[0] });
    }
    const k0 = kids[0];
    const fill = t => t.replace(/\{(\w+)\}/g, (m, key) => ({ child: k0 ? (k0.first_name || k0.student_name.split(' ')[0]) : 'My child',
      parent: req.family.parent_name || (k0 && k0.parent_name) || `${k0 ? (k0.first_name || k0.student_name.split(' ')[0]) : 'our'}'s family`,
      friend_pct: ref.friend_pct, reward: ref.reward }[key] ?? m));
    res.set('Cache-Control', 'no-store');
    res.json({
      offers: rows.map(o => ({ ...o, interested: mine.has(o.id) })),
      referral: ref.on ? { friend_pct: ref.friend_pct, reward: ref.reward, message: fill(ref.message) } : null,
      gifts, shop_url: ac.shop_url,
    });
  });
  app.post('/api/family/offers/:id/interest', fam, async (req, res) => {
    const kids = await kidsOf(db, req.family);
    const id = idParam(req.params.id);
    const o = (await forFamily(db, kids)).find(x => x.id === id);
    if (!o) throw notFound('Event');
    const on = req.body.interested !== false;
    if (on) await db.run('INSERT INTO family_offer_interest (offer_id, family_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [id, req.family.id]);
    else await db.run('DELETE FROM family_offer_interest WHERE offer_id = ? AND family_id = ?', [id, req.family.id]);
    res.json({ ok: true, interested: on });
  });
};
module.exports.REF_DEFAULTS = REF_DEFAULTS;
