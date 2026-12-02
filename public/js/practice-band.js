// Practice links: a link made during Demo time opens the practice copy (its token starts with "p~"; a family sign-in code
// with "0"). The page says so with a yellow band at the top, so nobody mistakes it for the real record.
export const practiceFromUrl = () => /(^|\/|=)p~/.test(decodeURIComponent(location.pathname + location.search)) || /[?&]code=0/i.test(location.search);

export function practiceBand(on = practiceFromUrl()) {
  if (!on || document.getElementById('practice-band')) return;
  const b = document.createElement('div');
  b.id = 'practice-band'; b.className = 'practice-band'; b.setAttribute('role', 'status');
  b.innerHTML = '<b>Practice link</b> · made during Demo time · shows practice data, not real records';
  document.body.prepend(b);
}

/** For pages that fetch: the server marks practice answers with X-NM-Practice. */
export const notePractice = res => { if (res && res.headers && res.headers.get('X-NM-Practice') === '1') practiceBand(true); return res; };
