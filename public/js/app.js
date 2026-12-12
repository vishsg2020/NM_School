import { navIcon } from './nav-icons.js';
import { state, api, get, esc, html, raw, roleName, parseHash, can, canView, access, isAdmin, loadLookups, toast, onSubmit, stateBox, closeDrawer, confirmBox, isDemo } from './core.js';
import { turnOff } from './push.js';
import * as dashboard from './pages/dashboard.js';
import * as pretests from './pages/pretests.js';
import * as admissions from './pages/admissions.js';
import * as students from './pages/students.js';
import * as classes from './pages/classes.js';
import { renderClassPage } from './pages/class-page.js';
import { renderParents } from './pages/parents.js';
import * as teachers from './pages/teachers.js';
import * as reports from './pages/reports.js';
import * as awardsPage from './pages/awards.js';
import { renderMyHours, renderSuggestions, renderTeacherSuggestions } from './pages/teacher-self.js';
import { renderMyProfile } from './pages/my-profile.js';
import { renderWellWishers } from './pages/well-wishers.js';
import { renderKit } from './pages/kit.js';
import { renderBusiness } from './pages/business.js';
import { renderFeeRequests } from './fee-change.js';
import * as users from './pages/users.js';
import * as settings from './pages/settings.js';
import * as pay from './pages/pay.js';
import * as calls from './pages/calls.js';
import * as slots from './pages/slots.js';
import * as share from './share.js';
import * as todayPage from './pages/today.js';
import * as leave from './pages/leave.js';
import { openNotifications, refreshBell } from './pages/notifications.js';
import * as usagePage from './pages/usage.js';
import * as journeyPage from './pages/journey.js';
import * as setupCheckPage from './pages/setup-check.js';
import { createTracker } from './usage.js';

// Feature use (Reports → Feature use): counted by role, never by person. Form ids here are the timed tasks.
const tracker = createTracker({ url: '/api/usage', tasks: ['call-form', 'lead-form', 'cand-form', 'res-form', 'adm-form', 'pay-form', 'pl-form', 'sch-form', 'act-form', 'rk-form', 'fl-form', 't-form', 'wa-form'] });

const app = document.getElementById('app');

// Each menu item belongs to an access area (Settings → Roles & access); admin: true = Admin only.
// A fixed order that follows the day: today's work, a lead → demo → admission, students and families, classes, the team, admin.
const SHARE = { path: 'share', label: 'Share with a family', area: 'share', icon: 'share' };
const NAV = [
  { group: null, items: [{ path: 'today', label: 'Today', area: 'dashboard', badge: 'today_total', icon: 'today' }, { path: 'dashboard', label: 'Dashboard', area: 'dashboard', icon: 'dashboard' }] },
  { group: 'Sales & onboarding', items: [
    { path: 'calls', label: 'Calls', area: 'calls', icon: 'calls' },
    { path: 'pretests', label: 'Student Onboarding', area: 'pretests', badge: 'onboarding_attention', icon: 'onboarding', short: 'Onboarding' },
    { path: 'slots', label: 'Free class times', area: 'slots', icon: 'slots' },
    { path: 'admissions', label: 'Admissions', area: 'admissions', badge: 'awaiting_setup', icon: 'admissions' },
  ] },
  { group: 'Students & families', items: [
    { path: 'students', label: 'Students', area: 'students', icon: 'students', salesLabel: 'My students' },
    { path: 'parents', label: 'Parents', area: 'students', manager: true, icon: 'profile' },
    { path: 'well-wishers', label: 'Well-wishers', area: 'students', manager: true, icon: 'parents' },
    { path: 'payments', label: 'Payments', area: ['payments', 'chase'], badge: 'reminders_today', icon: 'payments', salesLabel: 'Fees to chase' },
    SHARE,
  ] },
  { group: 'Classes', items: [
    { path: 'calendar', label: 'Calendar', area: 'classes', icon: 'calendar' },
    { path: 'classes', label: 'Class Activity', area: 'classes', icon: 'classes' },
    { path: 'past-classes', label: 'Past classes to update', area: 'classes', manager: true, icon: 'past' },
    { path: 'leave', label: 'Leave & holidays', area: 'leave', icon: 'leave' },
  ] },
  { group: 'Team', items: [
    { path: 'teachers', label: 'Teachers', area: 'teachers', badge: 'hour_requests', icon: 'teachers' },
    { path: 'teacher-suggestions', label: 'Teacher suggestions', area: 'teachers', manager: true, badge: 'teacher_suggestions', icon: 'idea' },
    { path: 'awards', label: 'Awards', area: 'teachers', manager: true, icon: 'award' },
    // Teacher pay is hidden from the menu (Dec 2026): pay will move to NM Office. The page still opens at #/pay.
  ] },
  { group: 'Admin', items: [
    { path: 'business', label: 'Business', admin: true, icon: 'business' },
    { path: 'reports', label: 'Reports', area: 'reports', icon: 'reports' },
    { path: 'settings', label: 'Settings', admin: true, icon: 'settings' },
  ] },
];
// Teachers get a short menu of their own.
const TEACHER_NAV = [
  { group: null, items: [{ path: 'today', label: 'Today', area: 'dashboard', badge: 'today_total', icon: 'today' }] },
  { group: 'Classes', items: [
    { path: 'calendar', label: 'Calendar', area: 'classes', icon: 'calendar' },
    { path: 'classes', label: 'Class Activity', area: 'classes', icon: 'classes' },
    { path: 'leave', label: 'Leave & holidays', area: 'leave', icon: 'leave' },
  ] },
  { group: 'Me', items: [{ path: 'my-profile', label: 'My profile', teacher: true, icon: 'profile' }, { path: 'kit', label: 'Teacher kit', teacher: true, kit: true, icon: 'kit' }, { path: 'my-hours', label: 'My hours', teacher: true, icon: 'hours' }, { path: 'suggestions', label: 'Suggestions', teacher: true, icon: 'idea' }, SHARE] },
];
// Area of each page, for view-only mode (pages a role may only view hide their change buttons).
const PAGE_AREA = { dashboard: 'dashboard', today: 'dashboard', pretests: 'pretests', candidate: 'pretests', calls: 'calls', lead: 'calls', slots: 'slots', share: 'share', leave: 'leave', admissions: 'admissions',
  payments: ['payments', 'chase'], 'fee-requests': ['payments', 'chase'], parents: 'students', students: 'students', student: 'students', calendar: 'classes', classes: 'classes', class: 'classes', 'past-classes': 'classes', teachers: 'teachers', pay: 'teachers', reports: 'reports', awards: 'teachers', 'teacher-suggestions': 'teachers', usage: 'reports', journey: 'dashboard', 'setup-check': 'classes' };
const READ_ONLY_PAGES = new Set(['dashboard', 'reports']); // nothing to change there anyway
const isTeacher = () => !!(state.me && state.me.access_role === 'teacher');
const isSales = () => !!(state.me && state.me.access_role === 'sales');
const showItem = i => (i.kit ? isTeacher() && state.me && state.me.kit !== false : i.teacher ? isTeacher() : i.admin ? isAdmin() : i.manager ? can('manager') && canView(i.area) : canView(i.area));

const ROUTES = {
  dashboard: dashboard.render,
  pretests: pretests.renderQueue,
  candidate: pretests.renderCandidate,
  admissions: admissions.renderPending,
  payments: admissions.renderPayments,
  students: students.renderList,
  parents: renderParents,
  student: students.renderProfile,
  calendar: classes.renderCalendar,
  classes: classes.renderActivity,
  'past-classes': classes.renderPastClasses,
  class: async (view, { id }) => { const c = await get(`/api/classes/${encodeURIComponent(id)}`); return renderClassPage(view, { id: c.student_id, classId: c.id }); },
  teachers: teachers.render,
  reports: reports.render,
  awards: awardsPage.render,
  'my-profile': renderMyProfile,
  'well-wishers': renderWellWishers,
  business: renderBusiness,
  pages: renderAllPages,
  'fee-requests': renderFeeRequests,
  kit: renderKit,
  'my-hours': renderMyHours,
  suggestions: renderSuggestions,
  'teacher-suggestions': renderTeacherSuggestions,
  users: (page) => { location.replace('#/settings?tab=users'); },
  settings: settings.render,
  pay: pay.render,
  calls: calls.render,
  slots: slots.render,
  share: share.renderPage,
  today: todayPage.render,
  leave: leave.render,
  lead: calls.renderLead,
  account: users.renderAccount,
  usage: usagePage.render,
  journey: journeyPage.render,
  'setup-check': setupCheckPage.render,
};

// Single sign-in with NM Office (on when the server has NM_OFFICE_URL and NM_OFFICE_SSO_KEY). Not signed in → NM Office,
// which sends the browser back to /sso and then to the page they were on. /#/sign-in keeps this app's own sign-in.
const ssoCfg = { on: false, office_url: null, loaded: false };
async function loadSso() {
  if (ssoCfg.loaded) return ssoCfg;
  try { Object.assign(ssoCfg, await get('/api/sso/config'), { loaded: true }); } catch { /* off */ }
  return ssoCfg;
}
const onSignInPage = () => /^#\/sign-in\b/.test(location.hash);
const officeStart = () => {
  const h = location.hash.replace(/^#/, '');
  const back = h && h !== '/' && !onSignInPage() ? h : '/';
  return `${ssoCfg.office_url}/sso/start?app=school&back=${encodeURIComponent(back)}`;
};
function toOffice() {
  tracker.page(null);
  document.title = 'Signing in · Nalla Malayalam Language Academy';
  app.innerHTML = `<div class="login-wrap">${loginBrand()}
    <main class="login-form"><div class="sso-box" role="status"><h2>Signing you in</h2><p class="muted">Taking you to NM Office to sign in…</p>
    <p class="small muted sso-alt">NM Office not opening? <a href="#/sign-in">Sign in with this app's own login</a></p></div></main>${loginTag()}</div>`;
  location.assign(officeStart());
}
/** Not signed in: straight to NM Office when single sign-in is on (auto), otherwise this app's sign-in page. */
async function needSignIn(message, auto) {
  await loadSso();
  if (ssoCfg.on && auto && !onSignInPage()) return toOffice();
  renderLogin(message);
}

// Sign-in layout: the academy name first (with the form right after it on a phone), then the tagline.
const loginBrand = () => `<header class="login-brand"><img class="login-logo" src="img/logo-white.png" alt="" width="640" height="784">
  <h1>Nalla Malayalam <span>Language Academy</span></h1></header>`;
const loginTag = () => `<aside class="login-tag"><p class="login-ml" lang="ml">ലോകത്ത് എവിടെയിരുന്നും <em>മലയാളം</em> പഠിക്കാം.</p>
  <p class="login-en">Classes, students, teachers and fees, in one place.</p>
  <ul class="login-chips"><li>Teachers</li><li>Families</li><li>Staff</li></ul>
  <p class="login-foot">online.nallamalayalam.in · WhatsApp <a href="https://wa.me/919645209001">+91 96452 09001</a></p></aside>`;

/** After Sign out: the address becomes the sign-in page (the last page is not left in the address bar or history). */
function signedOut() {
  state.me = null;
  history.replaceState(null, '', '#/sign-in');
  renderLogin('You have signed out.');
}

function renderLogin(message) {
  tracker.page(null); tracker.flush();
  document.title = 'Sign in · Nalla Malayalam Language Academy';
  app.innerHTML = html`<div class="login-wrap">
    ${raw(loginBrand())}
    <main class="login-form">
      <form id="login" novalidate>
        <h2>Welcome back</h2>
        ${raw(message ? `<div class="notice info">${esc(message)}</div>` : '')}
        ${raw(ssoCfg.on ? `<a class="btn primary sso-btn" href="${esc(officeStart())}" id="sso-go">Sign in with NM Office</a>
          <div class="notice warn">Use the form below only when NM Office is down. You stay signed in for 30 days of use.</div>
          <p class="muted small sso-or">or with this app's own login</p>` : '<p class="login-sub">Teachers, staff and families: sign in with the email and password the Academy gave you.</p>')}
        <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" placeholder="you@example.com" required></div>
        <div class="field"><label for="password">Password</label><div class="pw-wrap"><input id="password" name="password" type="password" autocomplete="current-password" required>
          <button class="pw-show" type="button" id="pw-show" aria-controls="password" aria-pressed="false">Show</button></div></div>
        <button class="btn login-go ${ssoCfg.on ? '' : 'primary'}" type="submit">Sign in</button>
        <p class="login-help">Forgot your password? Message us on WhatsApp: <a href="https://wa.me/919645209001">+91 96452 09001</a>. New teacher? Use the registration link the team sent you.</p>
      </form>
    </main>
    ${raw(loginTag())}</div>`;
  document.getElementById('pw-show').addEventListener('click', e => {
    const pw = document.getElementById('password'); const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password'; e.currentTarget.textContent = show ? 'Hide' : 'Show'; e.currentTarget.setAttribute('aria-pressed', String(show));
  });
  const form = document.getElementById('login');
  onSubmit(form, async d => {
    if (!d.email || !d.password) throw new Error('Enter your email and password');
    const r = await api('POST', '/api/login', d);
    state.me = r.user;
    await boot();
  });
}

// ---------- Side menu (Dec 2026): icons, "Most used" (this person, on this device), then "All pages" ----------
const MOST_N = 6;
const MOST_DEFAULT = {
  manager: ['today', 'students', 'payments', 'calendar', 'admissions', 'pretests'],
  sales: ['today', 'calls', 'pretests', 'admissions', 'students', 'payments'],
  viewer: ['dashboard', 'reports'],
};
const useKey = () => `nm:nav-use:${state.me ? state.me.id : 0}`;
function readUse() { try { return JSON.parse(localStorage.getItem(useKey()) || '{}') || {}; } catch { return {}; } }
/** Each opened page counts once per day, so a page opened often on many days rises to the top. */
function countUse(path) {
  if (!state.me || isTeacher()) return;
  try {
    const u = readUse(); const d = new Date().toISOString().slice(0, 10); const x = u[path] || { n: 0, d: '' };
    if (x.d !== d) { x.n += 1; x.d = d; u[path] = x; localStorage.setItem(useKey(), JSON.stringify(u)); }
  } catch { /* private window */ }
}
const navLink = (i, me) => `<li><a href="#/${i.path}" data-nav="${i.path}">${navIcon(i.icon)}<span class="nav-l">${esc(me.access_role === 'sales' && i.salesLabel ? i.salesLabel : i.label)}</span>${i.badge ? `<span class="count hidden" data-badge="${i.badge}"></span>` : ''}</a></li>`;
function navHtml(me) {
  const groups = (isTeacher() ? TEACHER_NAV : NAV).map(g => ({ ...g, items: g.items.filter(showItem) })).filter(g => g.items.length);
  const all = groups.flatMap(g => g.items);
  // Teachers and short menus: everything, as before (now with icons).
  if (isTeacher() || all.length <= 8) return groups.map(g => (g.group ? `<li class="nav-group" aria-hidden="true">${esc(g.group)}</li>` : '') + g.items.map(i => navLink(i, me)).join('')).join('');
  const use = readUse();
  const def = MOST_DEFAULT[me.access_role] || MOST_DEFAULT[me.role] || MOST_DEFAULT.manager;
  const score = i => ((use[i.path] && use[i.path].n) || 0) * 10 + (def.includes(i.path) ? MOST_N - def.indexOf(i.path) : 0);
  const most = all.filter(i => i.path !== 'today').sort((a, b) => score(b) - score(a)).slice(0, MOST_N - 1);
  const today = all.find(i => i.path === 'today');
  const top = [today, ...most].filter(Boolean);
  return `<li class="nav-group" aria-hidden="true">Most used</li>${top.map(i => navLink(i, me)).join('')}
    <li><a href="#/pages" data-nav="pages">${navIcon('all')}<span class="nav-l">All pages</span></a></li>`;
}

// What each page is for, on the All pages tiles.
const HINT = {
  today: 'What needs doing now', dashboard: 'Figures at a glance', calls: 'Leads to call and follow up', pretests: 'Demos and getting started',
  slots: 'Free class times by teacher', admissions: 'New admissions to set up', students: 'Students and their courses', parents: 'Families and the family app',
  'well-wishers': 'Our happiest families', payments: 'Fees, reminders and receipts', share: 'Send a link to a family', calendar: 'Classes by day and week',
  classes: 'Every class and its status', 'past-classes': 'Classes still to update', leave: 'Leave and holidays', teachers: 'Teachers and their hours',
  'teacher-suggestions': 'Ideas from teachers', awards: 'Teacher awards', business: 'Money, marketing and the Advisor', reports: 'Reports and downloads', settings: 'Fees, users, access, offers',
};
/** All pages: every page this person can open, as tiles in the menu's groups. */
function renderAllPages(page) {
  const me = state.me;
  const groups = (isTeacher() ? TEACHER_NAV : NAV).map(g => ({ ...g, items: g.items.filter(showItem) })).filter(g => g.items.length);
  page.innerHTML = `<div class="page-head"><div><h1>All pages</h1><div class="sub">Everything you can open. The pages you use most are at the top of the menu.</div></div></div>
    ${groups.map(g => `<section class="ap-group">${g.group ? `<h2>${esc(g.group)}</h2>` : ''}<div class="ap-tiles">${g.items.map(i => {
      const n = i.badge ? (document.querySelector(`.side [data-badge="${i.badge}"]`) || {}).textContent : '';
      return `<a class="ap-tile" href="#/${i.path}">${navIcon(i.icon)}<span class="ap-t"><b>${esc(me.access_role === 'sales' && i.salesLabel ? i.salesLabel : i.label)}</b>${HINT[i.path] ? `<span>${esc(HINT[i.path])}</span>` : ''}</span>${n && n !== '0' ? `<span class="count">${esc(n)}</span>` : ''}</a>`;
    }).join('')}</div></section>`).join('')}`;
}

function renderShell() {
  const me = state.me;
  const nav = navHtml(me);
  app.innerHTML = `
    <div class="topbar"><button type="button" id="menu-btn" aria-expanded="false" aria-controls="side">Menu</button>
      <img class="brand-mark" src="img/mark-green.png" alt="" width="160" height="164"><strong>Nalla Malayalam Language Academy</strong>
      <span class="spacer"></span><button type="button" class="bell" data-bell aria-label="Notifications"><span aria-hidden="true">🔔</span><span class="bell-label">Notifications</span><span class="bell-n hidden" data-bell-count></span></button></div>
    <div class="shell">
      <nav class="side" id="side" aria-label="Main">
        <a class="brand" href="#/dashboard" aria-label="Nalla Malayalam Language Academy, go to dashboard">
          <img class="brand-logo" src="img/logo-green.png" alt="" width="480" height="588">
          <span class="brand-sub">Nalla Malayalam Language Academy</span></a>
        <div class="side-bell"><button type="button" class="bell" data-bell aria-label="Notifications"><span aria-hidden="true">🔔</span><span class="bell-label">Notifications</span><span class="bell-n hidden" data-bell-count></span></button></div>
        <ul class="nav">${nav}</ul>
        <div class="side-foot">
          <button type="button" class="btn small nav-hide" id="nav-hide" aria-controls="side">« Hide menu</button>
          <div class="who">${esc(me.name)}</div><div class="role">${esc(roleName(me.access_role))}</div>
          <a href="#/account">My account</a> · <button class="linkbtn" type="button" id="logout">Sign out</button>
        </div>
      </nav>
      <button type="button" class="nav-show" id="nav-show" aria-controls="side">☰ Menu</button>
      <main class="main" id="page" tabindex="-1"></main>
    </div>`;
  document.querySelectorAll('[data-bell]').forEach(b => b.addEventListener('click', openNotifications));
  refreshBell();
  document.getElementById('logout').addEventListener('click', async () => {
    await turnOff(api, '/api/push').catch(() => {}); // no pushes for this person on a shared computer after signing out
    await api('POST', '/api/logout').catch(() => {});
    signedOut();
  });
  const side = document.getElementById('side'); const mb = document.getElementById('menu-btn');
  // Hide the side menu (wide screens): remembered on this computer, per person.
  const navKey = `nm:nav-hidden:${me.id}`; const shell = app.querySelector('.shell');
  const setNav = off => { shell.classList.toggle('nav-off', off); try { off ? localStorage.setItem(navKey, '1') : localStorage.removeItem(navKey); } catch { /* private window */ } };
  try { shell.classList.toggle('nav-off', localStorage.getItem(navKey) === '1'); } catch { /* private window */ }
  document.getElementById('nav-hide').addEventListener('click', () => setNav(true));
  document.getElementById('nav-show').addEventListener('click', () => setNav(false));
  mb.addEventListener('click', () => { const o = side.classList.toggle('open'); mb.setAttribute('aria-expanded', o); });
  side.addEventListener('click', e => { if (e.target.closest('a')) { side.classList.remove('open'); mb.setAttribute('aria-expanded', 'false'); } });
}

let badgesAt = 0;
/** Menu badges come from the counts on Today and the Dashboard: refreshed when something changes, and on moving
 *  between pages at most once a minute (each refresh asks the server for the full counts). */
export async function refreshBadges() {
  badgesAt = Date.now();
  if (canView('dashboard')) {
    get('/api/today?count=1').then(r => document.querySelectorAll('[data-badge="today_total"]').forEach(b => {
      b.textContent = r.count; b.classList.toggle('hidden', !r.count); b.setAttribute('aria-label', `${r.count} things to do today`);
    })).catch(() => {});
  }
  if (can('manager') && canView('teachers')) {
    get('/api/teacher-attention').then(r => {
      for (const [key, words] of [['teacher_suggestions', 'new suggestions'], ['hour_requests', 'hour changes to approve']]) {
        const n = r[key === 'teacher_suggestions' ? 'suggestions' : 'hour_requests'] || 0;
        document.querySelectorAll(`[data-badge="${key}"]`).forEach(b => { b.textContent = n; b.classList.toggle('hidden', !n); b.setAttribute('aria-label', `${n} ${words}`); });
      }
    }).catch(() => {});
  }
  if (!canView('admissions') || !canView('dashboard')) return;
  try {
    const d = await get('/api/dashboard');
    for (const [key, words] of [['awaiting_setup', 'awaiting setup'], ['onboarding_attention', 'need attention'], ['reminders_today', 'fee reminders to send today']]) {
      const n = d.metrics[key] || 0;
      document.querySelectorAll(`[data-badge="${key}"]`).forEach(b => { b.textContent = n; b.classList.toggle('hidden', !n); b.setAttribute('aria-label', `${n} ${words}`); });
    }
  } catch { /* badge is optional */ }
}

let renderSeq = 0;
async function route() {
  if (!state.me) { if (onSignInPage() && !document.getElementById('login')) renderLogin(); return; }
  if (onSignInPage()) { history.replaceState(null, '', '#/dashboard'); }
  closeDrawer();
  const { parts, query } = parseHash();
  const name = parts[0] || 'dashboard';
  const page = document.getElementById('page');
  document.querySelectorAll('[data-nav]').forEach(a => a.toggleAttribute('aria-current', false));
  const navName = { 'fee-requests': 'payments', class: 'classes', candidate: 'pretests', student: 'students', journey: 'dashboard', usage: 'reports', 'setup-check': 'today' }[name] || name;
  document.querySelectorAll(`[data-nav="${navName}"]`).forEach(a => a.setAttribute('aria-current', 'page'));
  countUse(navName);
  const fn = ROUTES[name];
  const seq = ++renderSeq;
  const area = PAGE_AREA[name];
  // View-only access: change buttons are hidden (the server refuses changes anyway). Teachers and Sales keep their own
  // screens, which already show only what their role does (e.g. a teacher schedules classes from a student page).
  // Sales: their own students' pages are view-only; Payments shows the chasing buttons (Chase fees).
  const lvl = a => Math.max(...[].concat(a).map(x => ['none', 'view', 'edit'].indexOf(access(x))));
  document.body.toggleAttribute('data-ro', Boolean(area && (can('manager') || isSales()) && lvl(area) === 1 && !READ_ONLY_PAGES.has(area)));
  if (!fn) { page.innerHTML = stateBox('error', 'Page not found', 'Use the menu to find what you need.'); return; }
  if ((area && !canView(area)) || ((name === 'settings' || name === 'business') && !isAdmin())) { page.innerHTML = stateBox('error', 'You do not have access to this page', 'Ask the Admin if you need it (Settings → Roles & access).'); return; }
  if (ROUTES[name]) tracker.page(name);
  const t0 = performance.now();
  page.innerHTML = stateBox('loading');
  // Render into a detached container and swap it in only if this is still the latest navigation,
  // so a slow page can never overwrite the page the user moved on to.
  const view = document.createElement('div');
  try {
    await fn(view, { id: parts[1], query, isCurrent: () => seq === renderSeq });
    if (seq !== renderSeq) return;
    if (document.body.hasAttribute('data-ro')) view.insertAdjacentHTML('afterbegin', '<div class="notice info ro-note" role="status">You have view-only access to this page.</div>');
    page.replaceChildren(view);
    page.focus({ preventScroll: true });
    tracker.load(name, performance.now() - t0); tracker.seen(view);
    if (Date.now() - badgesAt > 60000) refreshBadges();
    refreshBell();
  } catch (err) {
    if (seq !== renderSeq) return;
    if (err.status === 403) page.innerHTML = stateBox('error', 'You do not have access to this page', 'Ask the Admin if you need it (Settings → Roles & access).');
    else if (err.status === 404) page.innerHTML = stateBox('error', 'Not found', err.message);
    else page.innerHTML = stateBox('error', 'Could not load this page', err.message);
  }
}

// Demo time band (every page, also the sign-in screen) and the Downtime screen for teachers.
function demoBand(on) {
  let band = document.getElementById('demo-band');
  if (!band) {
    band = document.createElement('div'); band.id = 'demo-band'; band.className = 'demo-band'; band.setAttribute('role', 'status');
    document.body.prepend(band);
  }
  band.hidden = !on;
  document.body.classList.toggle('in-demo', on);
  band.innerHTML = on ? `<b>DEMO TIME</b><span>Practice data, nothing you do now is saved to the real data.</span>${state.me && isAdmin() ? '<button type="button" id="demo-stop">Stop demo</button>' : ''}` : '';
  band.querySelector('#demo-stop')?.addEventListener('click', async () => {
    if (!(await confirmBox({ title: 'Stop Demo time?', message: 'Everyone goes back to the real data straight away. The practice data stays for the next demo.', confirmLabel: 'Stop demo' }))) return;
    try { await api('POST', '/api/demo-time/stop'); } catch (e) { toast(e.message, 'error'); }
  });
}
function renderDowntime() {
  tracker.page(null);
  document.title = 'Downtime · Nalla Malayalam Language Academy';
  app.innerHTML = `<div class="login-wrap">${loginBrand()}
    <main class="login-form"><div class="downtime"><h2>Downtime</h2>
      <p>The app is being used for a training demo right now, so it is not available to teachers.</p>
      <p class="muted">Please try again a little later. You don't need to sign in again.</p>
      <div class="row"><button class="btn primary" type="button" id="dt-retry">Try again</button><button class="btn" type="button" id="dt-out">Sign out</button></div></div></main>${loginTag()}</div>`;
  document.getElementById('dt-retry').addEventListener('click', () => boot());
  document.getElementById('dt-out').addEventListener('click', async () => { await api('POST', '/api/logout').catch(() => {}); signedOut(); });
}
window.addEventListener('nm:demo', e => {
  demoBand(e.detail.on);
  if (e.detail.changed && state.me) { toast(e.detail.on ? 'Demo time has started: practice data from now on.' : 'Demo time has ended: back on the real data.'); loadLookups().then(() => { renderShell(); route(); refreshBadges(); }).catch(() => {}); }
});
window.addEventListener('nm:downtime', () => { if (state.me) { state.me = null; } renderDowntime(); });
// Pick up Demo time starting or stopping within ~20 seconds, even without a click.
setInterval(() => { if (document.visibilityState === 'visible' && state.me) get('/api/demo-time').catch(() => {}); }, 20000);

async function boot() {
  loadSso(); // known before anyone signs out
  try {
    const r = await get('/api/me');
    state.me = r.user;
  } catch (e) { state.me = null; if (e.data && e.data.code === 'DOWNTIME') return renderDowntime(); }
  if (state.me) demoBand(isDemo());
  if (!state.me) return needSignIn(undefined, true);
  await loadLookups();
  renderShell();
  if (!location.hash || location.hash === '#/' ) history.replaceState(null, '', '#/dashboard');
  await route();
  refreshBadges();
}

window.addEventListener('hashchange', route);
// New notifications show up within a minute while the app is open (and on every page change).
setInterval(() => { if (state.me && document.visibilityState === 'visible') refreshBell(); }, 60000);
window.addEventListener('nm:signed-out', () => { if (state.me) { state.me = null; needSignIn('Your session has ended. Please sign in again.', true); } });
window.addEventListener('nm:changed', () => { loadLookups().catch(() => {}); refreshBadges(); });
window.addEventListener('nm:rerender', () => route());
window.addEventListener('unhandledrejection', e => { toast(e.reason?.message || 'Something went wrong', 'error'); });
boot();
