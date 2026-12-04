'use strict';
// Family sign-in from a link: the page shows the number with only its country code and the family types its last 4
// digits; tapping the same link again on a signed-in phone just opens the family page; a signed-in family can make a
// link for another phone; up to 3 phones (the one used longest ago is signed out); sign out the other phones.
const h = require('./harness');
const { assert, ctx, M, client } = h;
const test = h.sharedTest(() => {}, () => {});

test('Family phones: last 4 digits, the same link again, a link for another phone, at most 3 phones', async () => {
  const { db } = ctx;
  const e = await db.get(`SELECT e.student_id, c.phone, c.phone_norm FROM enrollments e JOIN students s ON s.id = e.student_id JOIN candidates c ON c.id = s.candidate_id
    WHERE e.status = 'Active' AND s.archived_at IS NULL AND c.phone IS NOT NULL ORDER BY e.id DESC LIMIT 1`);
  const digits = String(e.phone_norm).replace(/\D/g, '');
  const last4 = digits.slice(-4); const wrong = String((Number(last4) + 1) % 10000).padStart(4, '0');
  const link = (await M.post(`/api/students/${e.student_id}/family-link`, {})).data;

  // What the page shows: the country code and dots only, never the last digits.
  const A = client();
  let r = await A.get(`/api/family/link?code=${link.code}`);
  assert.equal(r.data.state, 'ok'); assert.ok(r.data.children.length >= 1);
  assert.match(r.data.number, /^(\+\d{1,3} )?[•\s]+$/); assert.ok(!r.data.number.includes(last4));
  assert.equal((await A.get('/api/family/link?code=NOPE1234')).data.state, 'unknown');

  // Last 4 digits: wrong ones fail, the right ones sign in.
  assert.equal((await A.post('/api/family/signin', { code: link.code, last4: '12' })).status, 400);
  r = await A.post('/api/family/signin', { code: link.code, last4: wrong });
  assert.equal(r.status, 400); assert.match(r.data.error, /last 4 digits/);
  r = await A.post('/api/family/signin', { code: link.code, last4 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await A.get('/api/family/me')).status, 200);

  // The same link again on this phone: already signed in, nothing breaks.
  assert.equal((await A.get(`/api/family/link?code=${link.code}`)).data.state, 'signed_in');
  r = await A.post('/api/family/signin', { code: link.code, last4 });
  assert.equal(r.status, 200); assert.equal(r.data.already, true);
  // …and on another phone: the link was used.
  const B = client();
  assert.equal((await B.get(`/api/family/link?code=${link.code}`)).data.state, 'used');
  assert.equal((await B.post('/api/family/signin', { code: link.code, last4 })).status, 400);

  // A link for another phone, made in the family app.
  assert.equal((await B.post('/api/family/phones/link', {})).status, 401);
  r = await A.post('/api/family/phones/link', {});
  assert.equal(r.status, 200); assert.equal(r.data.days, 2); assert.match(r.data.message, /last 4 digits/);
  const code2 = new URL(r.data.url).searchParams.get('code');
  r = await B.post('/api/family/signin', { code: code2, last4 });
  assert.equal(r.status, 200);
  let ph = (await A.get('/api/family/phones')).data;
  assert.equal(ph.phones.length, 2); assert.equal(ph.max, 3); assert.equal(ph.last4, last4);
  assert.equal(ph.phones.filter(p => p.this_phone).length, 1);

  // At most 3 phones: a fourth signs out the one used longest ago.
  const C = client(); const D = client();
  for (const X of [C, D]) {
    const l = (await A.post('/api/family/phones/link', {})).data;
    assert.equal((await X.post('/api/family/signin', { code: new URL(l.url).searchParams.get('code'), last4 })).status, 200);
  }
  ph = (await D.get('/api/family/phones')).data;
  assert.equal(ph.phones.length, 3);
  const still = await Promise.all([A, B, C, D].map(async X => (await X.get('/api/family/me')).status));
  assert.equal(still.filter(s => s === 200).length, 3, JSON.stringify(still));

  // Sign out the other phones: only this one stays.
  r = await D.post('/api/family/phones/sign-out-others', {});
  assert.equal(r.status, 200); assert.equal(r.data.signed_out, 2);
  assert.equal((await D.get('/api/family/phones')).data.phones.length, 1);

  // The whole number (no link page) still works.
  const l3 = (await M.post(`/api/students/${e.student_id}/family-link`, {})).data;
  assert.equal((await client().post('/api/family/signin', { code: l3.code, phone: e.phone })).status, 200);
});
