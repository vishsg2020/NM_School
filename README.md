# Nalla Malayalam Language Academy — School Management System

A web app for running the online school: pre-test candidates, assessments, admissions, Advance/Final fees, teacher configuration, class scheduling, class activity and reports. It has five roles: **Admin**, **Manager**, **Sales Team**, **Teacher** and **Report Viewer**; the Admin sets what each role can do (Settings → Roles & access).

**How it runs (about ₹750/month, or ₹0 on Netlify's Free plan):**

- **Netlify** serves the web pages and runs the API as one Netlify Function.
- **Supabase (Free plan)** stores the data in Postgres.
- Database changes (migrations) are applied automatically on every production deploy.
- A daily GitHub Action backs up the database, because Supabase Free has no automatic backups.

---

## 1. Set up Supabase (the database)

1. Create a free account at supabase.com → **New project**.
   - **Region: East US (Ohio).** Netlify runs the API in Ohio on the Free and Personal plans, so this keeps database calls fast.
   - Save the database password somewhere safe.
2. When the project is ready, open **Connect** (top bar) → **Connection string** → **Transaction pooler** (port **6543**). Copy the URI. It looks like:
   `postgresql://postgres.<project-ref>:<password>@aws-0-us-east-2.pooler.supabase.com:6543/postgres`
   Put your password in place of `[YOUR-PASSWORD]`. If the password has symbols like `@ # % /`, percent-encode them, or pick a password with only letters and numbers.
3. *(Recommended)* Turn on verified TLS:
   - In Supabase, open **Project Settings → Database → SSL Configuration** and choose **Download certificate**.
   - Commit the file to the repository as **`db/ca.crt`**. It's a public certificate, not a secret.
   - Without it, the connection is still encrypted, but the server's identity isn't checked.
4. *(Optional)* In **Project Settings → Data API**, turn the Data API off; the app doesn't use it. Even if it stays on, migration `0002` blocks it from reading or changing any table.

You don't need to create tables. The first production deploy runs the migrations.

## 2. Deploy to Netlify

1. **Push this folder to a new private GitHub repository.** Don't commit `data/`, `.env` or any `*.db` file; `.gitignore` excludes them.
2. In Netlify: **Add new project → Import an existing project →** pick the repository. Leave the build settings alone; they come from `netlify.toml`:
   - Production deploys and branch deploys (such as `stage`) run `npm test && npm run migrate`. That's the acceptance tests (28), then any new database migrations. A failure stops the deploy, so the live site never runs against the wrong database schema.
   - Publish directory `public`; functions in `netlify/functions`.
3. **Before the first deploy**, add these under *Project configuration → Environment variables*:

   | Variable | Value | Scopes |
   |---|---|---|
   | `DATABASE_URL` | the Supabase transaction-pooler URI from step 1.2 | Builds **and** Functions, in every deploy context you use (Production, Branch deploys) |
   | `INITIAL_MANAGER_EMAIL` | the first Admin's email (full access, manages users and roles) | Functions |
   | `INITIAL_MANAGER_PASSWORD` | a strong temporary password (8+ characters) | Functions |
   | `INITIAL_MANAGER_NAME` | the Manager's name (optional) | Functions |

   - Mark `DATABASE_URL` and `INITIAL_MANAGER_PASSWORD` as **secret**.
   - **Don't set `NODE_ENV=production`.** It makes Netlify skip the packages the test step needs. The app detects Netlify itself and uses HTTPS-only cookies.
4. **Deploy.** If something is misconfigured, the sign-in page shows the reason (for example a missing `DATABASE_URL` or tables not created) instead of an error code. The build log should end with `Applied 0001_init.sql`, `Applied 0002_lock_down_data_api.sql`.
5. Open the site and sign in as the Admin. Change the password (**Change password** in the sidebar). Then **delete `INITIAL_MANAGER_PASSWORD`** from Netlify; it's only used while the database has no users.
6. As the Manager, add teachers (**Teachers**), then logins for teachers and the Sales Team (**Users**).

**Deploy previews share the live database.** Netlify builds a preview for every pull request, and with one `DATABASE_URL` that preview reads and writes real school data. Pick one:
- In *Project configuration → Build & deploy → Deploy Previews*, set previews to **None**.
- Or create a second free Supabase project for testing and give `DATABASE_URL` a different value for the **Deploy Previews** context.

### Netlify plan

- **Personal ($9/month) is recommended.** If credits run out you can top up, instead of the site going offline.
- The **Free** plan (300 credits a month) also covers this app's expected traffic if you deploy only a few times a month (each production deploy costs 15 credits). But Free is a hard limit: if it's used up, Netlify shows "Site not available" until the next month.

### Automatic daily backup (GitHub Actions)

`.github/workflows/backup.yml` exports every table to JSON every day at about 01:47 IST and keeps each copy for 90 days as a private workflow artifact (about 90 copies).

To turn it on:
1. In the GitHub repository, open **Settings → Secrets and variables → Actions** and add a secret named `DATABASE_URL` with the same value as in Netlify.
2. To verify it, run the workflow once from the **Actions** tab. A green run shows an `nm-school-backup-N` file under Artifacts. If it fails with "Set DATABASE_URL", the secret is missing; if it fails with `ENETUNREACH`, use Supabase's **Session pooler** connection string (GitHub cannot reach the IPv6-only direct one).

The daily run also counts as activity, so the free Supabase project is never paused for a week of inactivity, for example over a holiday.

---

## 3. How it fits together

```
Browser ──► Netlify CDN: public/ (index.html, js/, styles.css, fonts/)
        └─► /api/*  ──rewrite──► Netlify Function netlify/functions/api.js (Express app, US East – Ohio)
                                     └─► Supabase Postgres via the transaction pooler (port 6543, TLS)
```

| Path | Purpose |
|---|---|
| `netlify.toml` | Build commands, `/api/*` rewrite, single-page-app fallback, security headers (CSP, HSTS, no-index) |
| `netlify/functions/api.js` | Wraps the Express app with `serverless-http`; opens a small connection pool per request and closes it afterwards |
| `db/migrations/` | Schema files, applied in name order by `npm run migrate`. **Never edit an applied file; add `0003_….sql`.** Applied files are recorded in the `schema_migrations` table. |
| `db/ca.crt` | *(optional)* Supabase root certificate for verified TLS |
| `src/` | The API: `db.js` (Postgres adapter and connection), `migrate.js`, `auth.js`, `audit.js`, `routes/*.js` |
| `public/` | The web app (plain ES modules, self-hosted fonts, no build step) |
| `server.js` | Local server for development (not used on Netlify) |
| `scripts/` | `migrate.js`, `backup.js` (JSON export), `restore.js` (puts a backup back), `seed-demo.js` (sample data), `bootstrap.js` (first Admin) |
| `.github/workflows/backup.yml` | Daily backup |
| `test/acceptance.test.js` | 28 API acceptance tests on a real local Postgres |

**Security:**

- Role checks run in the function on every API call.
- Sessions use an httpOnly, Secure, SameSite cookie, and only a hash of the token is stored.
- Sign-in throttling is stored in the database.
- Each sign-in keeps a short device name ("iPhone · Safari", from the User-Agent; migration 0030). **Settings → Users → Edit** shows where a login is signed in and has **Sign out everywhere** (Admin; works during Demo time). **My account** has **Sign out my other devices** (keeps this one; the password doesn't change). Sign-ins through NM Office are also ended there with the contract's sign-out call. Both are in the change history.
- State-changing calls (POST, PUT, PATCH, DELETE) need JSON plus the `X-Requested-With` header, **and** must come from the app's own pages: the `Origin` header (or, without one, the `Referer`) must be this site, or the call is refused with 403 (CSRF defence). Razorpay's and NM Office's server notices are exempt and checked by their own signatures.
- Strict Content-Security-Policy and HSTS; search engines are told not to index the site.
- The database is reached only through TLS.
- Supabase's automatic Data API is blocked by row-level security on every table, real and practice copy (Demo time), with no policies; a test (`test/acceptance/14-safety.js`) fails if any table, including a future one, is left without it.

---

## 4. Local development

```bash
npm install
npm start                 # http://localhost:3000 with a local Postgres stored in ./data/pg (nothing to install)
npm test                  # 28 acceptance tests on a fresh in-memory Postgres
npm run seed:demo         # sample data (fictional) in ./data/demo-pg, then:
LOCAL_DB_DIR=./data/demo-pg npm start
#   admin@demo.local / manager@demo.local / sales1@demo.local / teacher@demo.local / viewer@demo.local — password: demo-password
```

For the first local Manager, put `INITIAL_MANAGER_EMAIL` and `INITIAL_MANAGER_PASSWORD` in `.env` (copy `.env.example`). To run locally against Supabase instead, set `DATABASE_URL` in `.env`.

**Run migrations by hand** (e.g. before the first deploy, or if a deploy's migration step failed):
`DATABASE_URL="<supabase uri>" npm run migrate`

---

## Google Meet links for pre-tests

When a pre-test time is **confirmed**, the app creates a 30-minute event with a Google Meet link in the Google
account the Manager connected (currently `nmlflow@gmail.com`). No invitations are emailed: staff use
**Copy meeting link** or **Copy invite message** (candidate page, queue, or the "Pre-test added" panel) and share it on
WhatsApp or email. Moving the time moves the event; cancelling removes it. If Google is not connected or fails, the
pre-test is still saved and the link can be created later with **Create meeting link**.

Setup is done in the app: **Admin → Settings** lists the one-time Google Cloud steps (enable Google Calendar API,
consent screen published "In production", a Web OAuth client whose redirect URI is shown on the page), then
**Connect Google account**. Add the redirect URI for every address the app runs on (stage and production).
Optional: `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` environment variables are used if nothing is saved in Settings.

## Separate databases for stage and production

Netlify can give each deploy context its own environment value, so the `stage` branch and `main` use different
Supabase databases with the same code:

1. In Supabase, create a **second project** (Free plan allows two active projects), e.g. `nm-school-prod`, region
   East US (Ohio). Copy its **Connect → Transaction pooler** connection string.
2. In Netlify → Project configuration → Environment variables → `DATABASE_URL` → **Edit** → choose
   **"Different value for each deploy context"**:
   - **Production** → the new `nm-school-prod` connection string.
   - **Branch deploys** (and Deploy previews) → the existing project's connection string (stage / test data).
   Keep the scopes **Builds** and **Functions** ticked.
3. `INITIAL_MANAGER_EMAIL` / `INITIAL_MANAGER_PASSWORD` can stay for all contexts: the production database is empty,
   so the first request creates the Manager there. Remove the password afterwards.
4. **Deploys → Trigger deploy → Deploy site** on production. The build runs the migrations on the new, empty database.
5. GitHub → Settings → Secrets → Actions: point `DATABASE_URL` (daily backup) at the **production** database.

Production then starts clean; stage keeps its test data. Each deploy only ever touches its own database.

## Monthly report

Reports → **Download Excel** saves the month as `Nalla-Malayalam-report-YYYY-MM.xlsx` (Summary, Pre-tests, Admissions,
Fees collected, Outstanding, Classes, Teachers, Sales reps, Feedback) to keep as a record. **Print / save as PDF** prints
the on-screen report.

## Dashboard charts (Manager)

Below the dashboard figures, **Trends** shows fees collected, new admissions, classes completed and pending fees for a
period (This month, Last month, Last 3 months, Last 12 months — the default —, All time or Custom dates), filtered by
teacher, sales rep and class format (1:1 / 3:1), with charts of fees by day/week/month, admissions by month, fees by
sales rep, classes by teacher, pre-tests by result and pending/overdue fees. Clicking a bar or figure opens the matching
list already filtered ("Also filtered by … · Clear").

- Every figure is worked out from the records on each request (`GET /api/dashboard/trends`, Manager only); nothing is stored.
- Fees use the date received (Paid payments); pending and overdue are everything still open, whatever the period.
- Fees and admissions belong to the student's regular teacher and the sales rep on the admission; classes to the
  teacher who took the class; pre-tests to the pre-test teacher, dated by the day the result was entered (IST).
- Classes count **sessions**: a 3:1 group counts once (Class Activity lists one row per student).
- Charts are plain SVG drawn by `public/js/charts.js` (no library, no inline styles, so the strict CSP stays).
- The acceptance tests check the chart totals against the Payments, Students, Class Activity and Pre-Test lists.

## Fee reminders, renewals, teacher pay and missed classes

- **Fee reminders (Payments → "To chase").** Overdue payments and those due in the next 7 days. See also *Payments &
  receipts* below for the reminder schedule. "WhatsApp reminder" opens
  WhatsApp with the message typed in (you press Send) and records who sent it and when; "Note" keeps a note and a
  promised / next follow-up date. Both appear in the payment's History. The message and your UPI / bank details are set
  in Settings → Fee reminders. The dashboard shows "Fees to chase".
- **Renewals.** Students → "Finishing soon" lists Active courses with 3 or fewer classes left and no renewal. "Renew"
  fills in the teacher's recommended next level, the same teacher and slot, and a start date after the current course.
  The renewal is saved as **Upcoming** (classes can already be booked) and becomes **Active** automatically when the
  current course's last class is completed; that course is then marked Completed. "Start this course now" starts it
  early. Renewals are counted separately from new admissions everywhere (dashboard, charts, reports).
- **Teacher pay** (#/pay). A monthly statement worked out from the class records; the app pays nobody. **Hidden from the menu since Dec 2026** (pay will move to NM Office); the page still opens at #/pay.
  Regular: monthly salary (per teacher, or the default in Settings) + ₹10 per completed 1:1 class + ₹45 per conducted
  3:1 session; emergency absences ("Teacher Absent"): the first in the month is free with at least 10 minutes' notice,
  each further one is a ₹200 fine. Freelance: ₹100 per class, ₹150 per session. Rates are in Settings → Teacher pay rates.
  "Details" lists every class counted; the Excel has a Summary and one tab per teacher.
- **Missed classes.** Marking a class Student Absent or Teacher Absent asks whether notice was given. Each missed class
  adds a make-up class at the end, so the end date moves (the parent page shows it). Per course, 2 misses without notice
  are free; from the 3rd, each is chargeable at the per-class rate (total fee ÷ classes). "Add extra-class charge" on the
  student profile creates an **Extra** Pending payment per class, which then counts in reminders and totals.
  Teacher-cancelled classes never count against the student. Classes marked absent before this change count as "with notice".

## Student Onboarding (PT-03)

The Pre-Test Queue is now **Student Onboarding**. Every candidate follows one of three processes, chosen in **Add candidate**
(or from the call response in **Log a call · Initial counselling**):

| Process | Date asked | What happens |
|---|---|---|
| **Direct admission** | admission date and time | no demo; the first class is an evaluation so the teacher can plan the class count |
| **Demo requested** | demo date and time (the former pre-test: teacher, Google Meet link, result) | as before |
| **Group demo suggested** | inform family by (date) | not urgent; the sales rep gets a reminder on that date and the lead is on that day's call list |

- **Needs attention** (Manager, top of the list): Direct admission and Demo requested until the Manager presses
  **Demo arranged** / **First class arranged**. Buttons: Teacher contacted, Demo / First class arranged, WhatsApp group created
  (each saved with who and when).
- **Colours:** green → **amber** within 24 h of the date, or 1 h after it was added with no action → **red** after 2 h with
  no action, or under 2 h to the date and not arranged. At red, every active Admin and Manager gets a bell notification
  (and an email, if switched on), once per candidate. The check runs every 15 minutes as a Netlify scheduled function
  (`netlify/functions/onboarding-alerts.js`) and also whenever the list is opened.
- **WhatsApp groups:** WhatsApp does not let apps create groups for normal accounts, so each candidate page has
  **Copy group name** ("NM · Lead ID · Name"), **Copy welcome message**, a place for the group invite link and a
  "group created" tick (also a column in the list).
- The list sorts by soonest date, newest, name or status, filters by process, and the search matches phone digits.
- **Log a call:** the category is no longer asked (new leads are "Online Course"). "Pre Test Booked" is now
  **Demo requested** (older calls were renamed); **Direct admission** and **Demo requested** open Add candidate with the
  process chosen; **Group demo suggested** asks for the inform-by date.
- The app's name is **Nalla Malayalam Language Academy**.

## Admission options (PT-03)

- **Direct admission:** listed on Admissions (and Set up admission on the candidate page) without a demo; the Student is
  created with the admission. The course starts with an **evaluation class**: after it the teacher presses
  **Record evaluation** (level and classes needed) on the student page, the Manager is notified and presses
  **Apply and schedule the rest**.
- **Class mode 10:1** (batch of up to 10): a group format like 3:1 (one session for the teacher, same group clash rules);
  the teacher needs the group (3:1 / 10:1) format.
- **Class held on:** Google Meet, WhatsApp call, Botim or Other (type the app). Shown on the student page.
- **Price:** Standard (rate card), **Discount** (% or ₹ off) or **Special price**, with a required reason. The rate-card
  fee is kept so the discount can be seen later; the charged fee is the total course fee as before. Teachers never see it.
- **Send study material:** needs a postal address (filled from the candidate's address). The student goes on
  **Study material to send** (Admissions → button, or Students?material=Pending) until marked **Sent** with the courier
  reference; the Manager gets a notification (and an email if email is switched on).
- **Schedule all classes now** (ticked by default): books the classes right after saving, with the usual clash and
  teacher-hours checks; anything to look at opens the Schedule form. For a Direct admission only the first class is booked.
- Aadhaar is no longer asked at admission (it can still be added on the student page).

## Student flag, remove, monitor link and email (PT-03)

- **⚑ Flag** (Manager, student page): a red flag with a note, shown on the student and in the Students list (filter
  ⚑ Flagged). Every Admin gets a notification (and an email if switched on). **Clear flag** removes it.
- **Remove student** (Manager): shows how many future classes will be cancelled, asks for a reason, then cancels classes
  after today, closes any open course (Terminated), and hides the student (filter: Removed). Fees, classes taken and
  history are kept. Admins are alerted; only an **Admin can restore**.
- **Copy monitor link** (Manager): a no-login page (`/m/<link>`) with the student, each course with teacher, weekly slot,
  how classes are held, progress, attendance, next and recent classes, and fee status. The Manager can **switch it off**
  or **make a new link** (the old one stops working). Removing the student switches it off.
- **Email** (optional): Settings → General → Email notifications. Uses Resend: set `RESEND_API_KEY` and `EMAIL_FROM` in
  Netlify, redeploy, switch it on and press **Send a test email to me**. Off by default; in-app notifications always work.

## Royalty, fee targets, and pausing or ending a course (ST-07)

**Royalty (Manager).** Settings → Royalty sets the rate (a % of fees) and who it is paid to, from a chosen month. Earlier
months keep the rate they had. The Dashboard's Royalty panel picks a month and shows the Paid fees received in that month
(by the date received; the same total as Payments → Paid for those dates), the rate, and the royalty (fees × rate, rounded
to the rupee). Pending fees are not included. Nothing is stored: the figure is worked out each time.

**Fee targets per sales rep.** Calls → Summary & targets → Set target now has a fee collection target (₹) next to the
admissions target. Fees collected = Paid fees received in the month for students the rep admitted. The Summary table shows
the amount and % of target; the Dashboard's "Fees collected by sales rep" chart draws the target as a dashed outline when the
period is a single month (for example This month).

**Pause, restart, terminate (Manager, on the student's course).**
- *Pause* from a date, with a reason: scheduled classes from that date are removed (none are used up), the course becomes
  Paused and has no end date until it restarts. Fees are unchanged. Classes cannot be booked while paused.
- *Restart* on a date (with the weekly days and time): the classes left are projected from that date and the new end date is
  shown before saving; "Restart & schedule classes" then opens the schedule form. Make-ups for later missed classes still move
  the end date.
- *Terminate* with a last day and a reason: later scheduled classes are removed and the course is closed as Terminated.
  Pending fees stay pending; the Manager either records them as Paid or **Waives** them (Waived fees no longer count as pending
  or outstanding, and stay in the history and audit log).
- Each step shows what will happen before it is saved, and is recorded in the course history. The parent's student page shows
  "Classes are paused" or "This course ended on …".

## Free class times, suggested groups and teachers

**Onboarding → Free class times** helps the tele team offer a time before booking a demo or admission.

- **Free times.** Choose the class days (Mon–Fri by default, since most students take 5 classes a week), the class type
  (1:1, 3:1 group, 10:1 batch) and where the family lives. Each hour shows how many teachers are free **on every one of
  those days**. A teacher counts as free when the time is inside their working hours (and their availability slots for
  that class type, if they set any), and it doesn't overlap a running course, a class booked in the next two weeks or a
  planned group. Full times are greyed out. Tap a time to see the teachers (with **Book demo**, which opens Add candidate
  filled in) and any group with a free seat. **Copy message for WhatsApp** gives a ready list of free times with the
  family's own time next to IST.
- **Suggested groups.** Students still waiting (no course yet) who asked for the same class type, the same days, a time
  within 30 minutes and the same level (an untested level fits any). Two or three make a 3:1 group, and up to ten make a
  10:1 batch. **Plan this group** (Manager) picks the teacher, days and time. The students' admissions are then filled in
  with that teacher, class type, days and time. **Not a match** hides that suggestion.
- **Group seats open.** Running and planned groups with room for more students.
- **Suggested teachers.** These appear on the candidate page (for the demo date, where **Assign** sets the demo teacher)
  and in **Set up admission** (for the weekly days and time, where **Use** fills in the teacher). They are ranked by:
  free on all the days, then a group seat, then teaches the level, then the lightest week, then the best feedback.
- **Class time wanted** on Add candidate: family time zone (guessed from the phone's country code, e.g. +971 → Dubai;
  for +1 and +61 you choose), class type wanted, days and time. The time can be typed in IST or in the family's time.
- **Levels taught** on each teacher (Teachers → Edit). Tick all if the teacher can teach any level.
- The family's local time is shown next to IST on the candidate page, the demo invite, the student profile and the
  parent's student page.

## Leave & holidays, class links (round 2)

**Classes → Leave & holidays** (Manager and Admin).

- **Teacher leave.** Add leave from **Teachers → Add leave** or this page: teacher, dates, whole day or a half day
  (first half = classes before 1:00 PM IST, second half = from 1:00 PM). The preview lists every class it hits, with a
  suggested substitute: free then, same class type, teaches the level, lightest week.
  Saving makes **one link per family** (1:1 students). **Copy message** / **Copy all messages** gives the WhatsApp text.
  The family opens the link (no login), sees the classes in IST and their own time, and chooses **class with another
  teacher** or **move the classes** (added after the last class; the new end date is shown). They confirm with the
  **last 4 digits of their phone number** as the PIN. One answer per link; 5 wrong PINs lock it (**Unlock link**).
  - Move: the classes are cancelled (marked "moved for leave"), the same number are booked after the last class on the
    weekly days, and the end date moves.
  - Substitute: the substitute teaches those classes (teacher pay follows who taught). If they are no longer free when
    the family answers, the classes are moved instead and the Manager is told.
  - If no one is free, the family's page only offers Move.
  - **Groups (3:1 / 10:1)** get no link; the Manager decides (substitute, move, or cancel without make-up).
  - **No answer 3 hours before the first affected class:** the default applies (substitute if free, otherwise move;
    changeable per leave). This runs every 15 minutes from the scheduled function and whenever the page is opened.
  - **Cancel the leave:** families not yet answered are no longer asked; answers already given stay.
- **Holidays.** Add a closed day (or range). The classes that day either **move to the end of each course** (end dates
  move by one class day) or are **cancelled without make-up** (the package is one class shorter; end dates stay).
  "Schedule all classes" skips closed days, end dates skip them, and demo teacher suggestions treat them as closed.
- Booking a class or a demo on a holiday or for a teacher on leave **warns, never blocks** (pending leave: a softer
  warning). The calendars show holidays and leave.
- **Class link (Google Meet).** A course held on Google Meet gets one recurring Meet link when the admission is saved
  (uses the Google account connected in Settings). A 3:1 / 10:1 group shares one link. It shows on the student profile
  (Copy message for family, New link), as **Join Meet** on Class Activity, and as **Join class** on the parent page.

### Demo time (training on practice data)

Settings → General → Demo time (Admin). While it is on, every signed-in staff member works on a practice copy, the
`demo` schema in the same database, with made-up sample data (`db/demo-sample.json`; **Reset practice data** reloads it,
with dates moved to around today). Nothing done in the demo reaches the real tables.

- `npm run migrate` applies every migration to both the real tables and `demo`. Start is refused unless `demo` exists,
  has every migration and a test query really lands there.
- Demo queries run in their own transaction with `search_path` set to `demo` only (no `public` behind it), after checking
  `current_schema()` is `demo`; otherwise nothing runs.
- Always the real data: sign-in and sessions, Users and Roles & access (locked while the demo is on, except **Sign out
  everywhere**), the Demo time switch, public links made before the demo (class page, feedback, receipts, payments,
  leave choice), webhooks and the scheduled alerts.
- **Practice links:** a link made during Demo time (student page, rating, monitor, leave choice, receipt, family sign-in)
  is marked (token `p~…`; family sign-in code starting with `0`). Opening it, during or after the demo, runs on the
  practice copy only and the page shows a yellow **Practice link** band (the API answer carries `X-NM-Practice: 1`).
  A family signed in through a practice link stays on the practice copy.
- Teachers and the family login see a Downtime screen. Google Meet, Razorpay links, emails and the NM Office sync are off
  in the demo. Start, stop and reset are in the audit log.
- Make a new sample: `node scripts/seed-demo.js ./data/demo-pg && node scripts/export-demo-sample.js ./data/demo-pg`.

### NM Office feed (optional, read-only)

When NM Office is ready, it becomes the source of leave and public holidays; School keeps a local copy and never writes
back. Set in Netlify → Environment variables: `NM_OFFICE_URL`, `NM_OFFICE_API_KEY`, `NM_OFFICE_WEBHOOK_SECRET`
(from NM Office → Settings → Connections). Give NM Office the notice address `<School URL>/api/hooks/nm-office`.
Without `NM_OFFICE_URL`, School works exactly as above.

- Sync: signed change notices (HMAC-SHA256 of `timestamp.body`, under 5 minutes old), a 15-minute safety net (version
  check), and **Sync now** on the NM Office tab (last sync, result, and teachers whose email isn't found here).
- The copy for today − 30 to today + 180 days is replaced on each sync. Teachers are matched by email.
- New approved leave that hits classes becomes a leave to handle (families asked as above). Pending leave only warns.
- Leave changed or cancelled in NM Office after families answered is **flagged** ("Changed in NM Office"), never undone;
  **Check the classes again** asks any newly affected families.
- A new NM Office holiday waits for the Manager: **Close classes** (move / no make-up) or **Classes run as usual**.
- While connected, Add leave and Add holiday are hidden here (add them in NM Office).

## Payments & receipts: GST, Razorpay, reminder schedule (round 3)

**Settings → Payments & receipts** (Admin).

- **Business details** (name, address, phone, email, website, receipt prefix) are printed on every receipt. Receipts
  start once these are saved: every Paid fee gets a number like `NMLA/2026-27/0001` (per financial year, April–March,
  never reused) and a PDF. **Receipt** opens it from Payments, the student profile and the parent's student page.
  A Paid fee put back to Pending has its receipt cancelled (the number is not reused; History keeps it).
- **GST** (when registered): GSTIN, GST %, the date GST starts, and whether GST is **added on top** of the fee
  (₹4,500 + 18% = ₹5,310) or **included** in it. Receipts then say "Tax invoice / receipt" with the taxable value, GST
  and the SAC code. The GST of a receipt is fixed when it is issued; changing the rate later doesn't alter it.
  Fees and reports stay the course fee (without GST added on top). Razorpay's own fee is paid by the academy.
- **Online payments (Razorpay).** The tab lists the setup steps with live checks:
  1. Business details. 2. API keys in Netlify (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, scope Functions; test keys for
  the stage deploy, live keys for production), then redeploy. 3. **Check connection**. 4. Webhook in Razorpay →
  Webhooks: URL `<site>/api/hooks/razorpay`, events `payment_link.paid`, `payment_link.expired`,
  `payment_link.cancelled`, and the same secret in Netlify as `RAZORPAY_WEBHOOK_SECRET`. 5. Live keys (after Razorpay's
  KYC), plus International payments for families abroad. 6. **Go live**.
  Before Go live only the Admin can make (test) links. After it: **Payment link** on pending fees (Payments, student
  profile) gives a link and WhatsApp message; **Pay now** shows on the parent page; reminders carry the link.
  When the family pays, Razorpay's signed notice marks the fee **Paid** (method Razorpay, with its payment ID), issues
  the receipt and tells the Manager and the sales rep. A fee marked Paid or Waived by hand cancels its open link.
  Keys are only in Netlify, never in the database. **Turn online payments off** reverses Go live.
- **Fee reminder schedule**: 3 days before the due date, on the due date, 3 days after, then every 7 days, up to 4
  reminders (all changeable). **Payments → Reminders due today** lists them (badge on Payments): **Send on WhatsApp**
  opens WhatsApp with the message (and payment link) typed in. Families with an email (optional field on the
  candidate) are emailed automatically from 9 AM by the scheduled function (needs email set up in Settings).

## Calls (tele team)

**Pre-tests → Calls** replaces the Sales Management Google Sheet. Sales Team members see their own leads and unassigned
ones; the Manager sees all and can reassign.

- **Log a call** starts from the phone number: a known number shows its lead and earlier calls; a new number creates a lead
  (`LD-00001`). Options follow the sheet — categories NM, KVS, Online Course, Other; call status Called / No Action;
  responses Connected, Not Available, Call Later, Interested, Interested – Price Issue, Pre Test Booked, Sent More Info,
  Not Interested (editable in Settings → Call options; the four that drive the lists are always kept).
- **Lists:** Call later (needs a call-back date; overdue first), Reconnect (Not Available), Interested (Interested, Price
  Issue, Sent More Info), Pre-test booked, All leads. Worked out from each lead's latest call; nothing is stored.
- **Pre Test Booked** opens Add pre-test candidate with the lead's details; the candidate stays linked to the lead.
  A lead becomes **Closed Won** when that student is admitted, **Closed Lost** after Not Interested (a later call reopens it).
- **Summary & targets** (Manager): new leads, calls, pre-tests booked, admitted and conversion per rep for a month, and
  monthly targets (admissions count and minimum conversion) with On track / Behind on count / Low conversion / Needs
  attention. Admitted = new admissions credited to the rep (same as Reports); conversion = admitted ÷ new leads assigned
  to the rep that month. Reps see their own progress on their dashboard.
- **My target** (each salesperson; **Targets & incentive** for the Manager and Admin, with a person picker): this month's
  new students against the target (50 a month, or the target set for that person in Summary & targets), a bar with the
  slab markers, the current slab and rate, fees received, the incentive so far, the next step, the pace, the students
  this month and the last 6 months. **How it is worked out**: each admission month's number of students sets that month's
  rate (1–10 covered by base pay, 11–25 3%, 26–40 4%, 41+ 5%); the rate is paid on fees received this month from those
  students, so later instalments are added automatically at the rate of the month the student joined; plus the bonus
  (₹2,000) when the target is reached that month. Renewals are not counted. The same card is on the sales Dashboard, and
  Summary & targets has an **Incentive** column. Slabs, target and bonus: Settings → Targets & awards (`src/incentive.js`).

**Importing the old sheet.** In the app (Manager): Calls → Summary & targets → *Import the old Sales Management sheet*.
In Google Sheets use File → Download → Microsoft Excel (.xlsx), choose the file, press **Check the file** (saves nothing)
and then **Import**. Or from a computer with the database address:

```bash
DATABASE_URL="<supabase uri>" npm run import:calls -- "/path/Sales_Management.xlsx" --dry-run   # summary only, saves nothing
DATABASE_URL="<supabase uri>" npm run import:calls -- "/path/Sales_Management.xlsx"             # import
```

Leads keep their sheet Lead IDs (`NM-20261001-…`) and the Activity History becomes their calls. Running it again skips
what is already in. Reps named in the sheet without a login (e.g. Rasika) are added as inactive Sales Team users; to let
them sign in, open Users → Edit, set their real email and a password, and tick "Can sign in". The sheet has no call-back
times, so imported Call Later leads show as due now.

- **WhatsApp to many families, one by one:** a **WhatsApp** button on the Students lists (Wants event news, Finishing soon, Graduated, At risk) and on the Calls lists opens a drawer: choose the message (Event or workshop, Renewal, After the course, Fees & courses, Own message), see it filled in for the first family, then go through the families one at a time with **Skip** and **Open WhatsApp** (the message is typed in; the person presses Send; the next family is ready on coming back). Each is kept as Opened or Skipped (`wa_sends`, migration 0031, and the change history). Anyone sent the same kind in the last 30 days is flagged. Event news goes only to families who chose WhatsApp. Wording: Settings → General → WhatsApp messages, with {parent}, {child}, {teacher}, {course}, {left}, {link}. Teachers never get it. Counted in Feature use as a timed form.
- **Best time to call** (Summary & targets, Manager and Admin): once 200 calls are logged, a grid of the share of calls answered (any response but Not Available) by weekday and hour: in IST, in each family's own time (the candidate's time zone, else the phone's country code; +1 and +61 numbers without a zone are left out), or for one country. Filters: period and sales rep. An advice card names each main group's best two hours (for example Gulf families) and the weakest IST slot. Worked out from the call records each time (`src/best-time.js`); nothing is stored.
- **Quick dates:** in Log a call, **Tomorrow**, **In 3 days** and **In a week** next to the call-back / follow-up date fill the date only (counted in IST); the time stays optional.

## Parent feedback

- **After a class:** when a class is marked Completed, the teacher or Manager can copy a WhatsApp-ready message with a
  rating link (`/f/<code>`, no login, works once, 7 days). Teachers also rate the student (participation, homework,
  progress) and can leave a note the parent sees. Settings → "Class feedback links": after every class, at most once
  a week per student, or off.
- **After the course:** once all classes are done, the student profile offers the course feedback link (teacher,
  content, progress, 0–10 recommend, continue?) and the teacher's end-of-course report with the next step.
- The Manager sees answers in Reports (per teacher, with comments) and gets a notification for 1–2★ ratings and every
  course answer. Teachers see only their own average rating on their dashboard.

## Backups and restore

- **Daily:** the GitHub Action above. **On demand:** `DATABASE_URL="<supabase uri>" npm run backup` writes a consistent JSON export of every table to `./backups/` and keeps the newest 30.
- Every table is included automatically (settings such as royalty rates, reminder wording, terms and pay rates too); only login sessions are left out.
- Backups contain children's names and parents' phone numbers. Keep them private.
- Supabase's paid Pro plan ($25/month) adds daily backups with point-in-time restore. That's worth it once the school relies on the system every day.
- **Restore:** download the backup (Actions → the run → Artifacts; unzip it), then:
  1. Check it: `DATABASE_URL="<target uri>" npm run restore -- nm-school-<date>.json` shows what is in the file and changes nothing.
  2. Restore: add `--replace`. This **deletes all data in the target database** and loads the backup in one step; if anything fails, nothing changes. Everyone has to log in again.
  - To test a backup safely, restore it into a new, empty Supabase project (or locally: `LOCAL_DB_DIR=./data/restore-test npm run restore -- file.json --replace`, then run the app with that folder).
  - After a real restore, anything entered since the backup was taken must be entered again.

---

## Class day: links, Join, Start class and the setup check

- **Links for this family** (student page, Manager): the family login first (send link, sign out on all phones,
  history), then the student page, the monitor page, the class rating, Pay now and leave choices, and **Copy all in
  one message**.
- **Next class card** (family home and student page): live countdown, IST and the family's own time, and **Join**,
  which opens a few minutes before the class (Settings → General → Classes, default 5) and stays open until the class
  ends. The Meet link is only sent once Join is open. Tapping Join records the time. **Add all classes to my
  calendar** gives an `.ics` link that refreshes. The family home installs like an app (`family.webmanifest`).
- **Teachers, on Today → Your classes now**: **Start class** (from 10 minutes before) opens the course's Google Meet.
  The first Start of the day asks for the **setup check** (camera, microphone, sound, internet, light, battery,
  browser; nothing is recorded, only results are saved) or a reason to skip it. When the family taps Join, the teacher
  is asked "Are they in the Meet?"; the answer fills in Update class and shows on the family home. **I'm running late**
  (5/10/15 minutes) shows a banner to the family. Not joined 5 minutes after the start: WhatsApp or call the family.
  The screen checks every 15 seconds around a class.
- **Manager**: Today shows "Class not started" (5 minutes after the time) and setup checks skipped or failed today;
  the Teachers page has a Setup check column.
- **Class page** (a teacher opens a student; others use **Today's class page** on the student profile, and **Student
  details** goes back): today's class as a full page — countdown, **Start class** (also after the time), **I'm running
  late**, **Change date / time**, "Are they in the Meet?", and once the class starts the update in five taps: how it
  went (with joined on time or late, or the notice question), what was covered and the homework (text, with
  tap-to-add suggestions from the last class and the teacher's own recent entries), three 1–5 ratings, a line for the
  family (ready phrases) and a folded private note. It saves as a draft while typing and shows what the family will
  see. Also the last class with a homework check, and the next classes. A start more than 2 minutes after the time is
  shown to Managers only (Teachers → **Late starts** this month); the teacher sees no remark.

## Family login as an app, and parent accounts

- **Bottom menu** in the family login (`/family`), a floating bar with line icons: **Home** (next class and Join, fee card, notifications, rating, teacher's notes, course-finished card), **Classes** (teacher, days and time, calendar, class-by-class topics and homework, terms), **Offers** (see below), **Feedback** (rate the class, course feedback when a course is done, leave choices when a teacher is away, the post-test result, earlier ratings; a red count shows what is waiting) and **Me** (profile and details, **Fees**, notifications, WhatsApp us, sign out). **Fees** (each instalment, **Pay now** through Razorpay when it is set up, receipts) opens from Me, with a red **Due** tag when a fee is overdue or due within a week. Each view has its own link (`/family#offers`, `/family#fees`).
- **Offers tab**: **Refer a friend** (the friend gets a % off their first course, the family a ₹ book coupon; **Share on WhatsApp** sends the message from the setting), **events** with **I'm interested**, offers and news, the family's own **gift coupon** (the After the course coupon, once a child's course is finished) and the **books** link. A red count shows offers added since the family last looked.
- **Settings → Offers & events** (Admin; migration 0033): add events (date and time in IST), offers and news, each with optional *Show from / Show until* dates, a link and button text, and who sees it (all families, or only families with a running course). An event goes away once its day has passed. **N interested** opens the list of families (name, WhatsApp, when). The **Refer a friend** card can be switched off and its discount, coupon and message changed ({child} {parent} {friend_pct} {reward}).
- **Thank your teacher** (Feedback tab): the family picks appreciation badges (Great progress, Fun classes, So patient, Always on time, Good homework) and an optional note, once a month per teacher. No money: the teacher sees it in the bell and on Today, and the Manager can make it a paid spot award. **Rate our team**: stars and a comment for the salesperson who helped them join and the Project Manager (Settings → Targets & awards); they can change their rating.
- **Manage → Awards** (Manager and Admin; migration 0034): **Give a spot award** (person, Spot award / Star of the month / Teacher of the quarter, amount, the reason they see, *tell them now* in the bell and on their phone), **Make it a spot award** on a family's thank-you (once), the month's list with totals by person and **Download CSV**, and how families rate the team with their comments. Remove is for mistakes and is kept in the change history.
- Everyone sees their new awards in a 🏆 card on **Today** and the **Dashboard** until they tap **Thank you!**.
- **Settings → Targets & awards** (Admin): usual amounts (spot ₹500, Star of the month ₹500, Teacher of the quarter ₹2,000), the **renewal award** (₹200 to the teacher of the renewed course, automatic when switched on, once per renewal) and the **Project Manager**.
- When phone notifications are not switched on yet (no VAPID keys on the server), the notification card says so in one line instead of showing choices that do nothing.
- Everything the team used to send as separate links (student page, rating, Pay now, course feedback, leave choice) is in the login, so **Links for this family** on the student profile gives out only the family login and the Monitor page.
- **Parent accounts** (migration 0032): one `families` record per parent number for every family with a student (signed in or not), with name, relationship, email, place, time zone, address and event-news choice, kept up to date from the admission and the family's own registration. **Parents** (Students menu, Manager and Admin) lists them with their children and family-login status, with search and **Download CSV**. NM Office and Books can read it later.

## Teacher registration, My hours and suggestions

- **Add teacher** (Teachers) is a short form: name, WhatsApp number, Freelance or Regular, email if known. The teacher starts
  in **Pipeline**. **Make the registration link and code now** shows the code and a ready WhatsApp message (Open WhatsApp,
  Copy). The code works for 7 days and until the teacher finishes; a new code (Send again / New code) stops the old one;
  wrong tries are limited (as the family login). The full form is still there (Use the full form) and in Edit.
- The teacher opens **/teacher-join**, types their WhatsApp number and the code, and fills in five steps, each saved on Next
  (they can stop and come back with the same code): **About you** (photo and a few lines parents see, name, date of birth,
  city, time zone, postal address, qualifications, experience), **What you teach** (levels, class types, ages, languages,
  classes a day), **Your hours** (pick the teaching days, then one set of times for all of them: morning 6–12, afternoon 12–5,
  evening 5–10, or exact times such as 7–8 AM and 5–10 PM; *Different times on some days?* for a day that differs, such
  as a longer Saturday; **Regular teachers need at least 6 hours on each teaching day**, morning and evening can be split),
  **For our website** (optional: display name, name in Malayalam, website bio, specialities, a line in Malayalam,
  favourite book or poem, a website photo, *Show me on the website*), **Documents & login** (optional ID proof, photo or
  PDF; email and password; terms; an optional suggestion). Everything is optional except name, login and terms.
- On finishing, the login is made and the teacher waits in **Pipeline** (the Manager is told in the bell); the login works
  after **Start teaching**. A teacher who is already teaching and gets a link can sign in straight away.
- **Teachers list → Login & registration**: Not registered / Link sent / Filling it in / Code expired / Registered ✓.
  **Edit** shows what the teacher filled in, **View ID proof** (Manager and Admin only) and **Approve for the website**.
- **Website teachers panel**: `GET /api/public/teachers` lists teaching teachers who said yes and whom the Manager approved
  (display name, Malayalam name, bio, specialities, line in Malayalam, favourite work, levels, languages, photo URL; never
  contact details). nallamalayalam.in may read it from the browser (CORS for that site only).
- **Teachers list** (Teaching, Pipeline, Inactive): one card per teacher. **Who** (photo or initials, Regular/Freelance,
  WhatsApp link, class types and levels), **Hours (IST)** in the short form with a red line for a Regular day under 6 hours,
  slots when set, and **This month** (sessions of capacity, students, a bar), **Status** dots (login and registration,
  setup check, late starts for the Manager; on Pipeline, how far they are checked) with the fix-it button (Send
  registration link / Send again / New code), and Edit / Add leave (Start teaching on Pipeline). Search, All / Regular /
  Freelance / **Needs attention** (no login, setup check not done or with a problem, late starts, no hours, Regular under
  6 hours a day) and a level filter, kept in the address.
- The Manager's **Add / Edit teacher** uses the same hours picker (with *Fill Mon–Sat, 9 AM–3 PM*); a Regular teacher
  under 6 hours a day is a warning there, not a block. Availability slots are folded under it. The Teachers list shows
  hours the short way: "Mon–Fri · 7–8 AM, 5–10 PM; Sat · 7 AM–1 PM".
- **My hours** (teachers' menu): their weekly times grouped the same way, with what is booked. **Ask to remove** (a time on all the days it is on) shows only when
  no classes are booked in it from today on; **+ Ask to add a time** asks for one or several days at once; Regular teachers can't drop a day under 6 hours.
  The Manager approves or declines in **Hour changes to approve** at the top of Teachers (a red count on the menu); a
  removal is checked again for classes booked since. The teacher is told.
- **Suggestions** (teachers' menu): write a suggestion, pick a topic, optionally without their name; see the status and
  the Manager's reply. **Teacher suggestions** (Manage, Manager and Admin; red count for New): New / Seen / Planned / Done /
  Not now, with a reply. Migrations 0035 and 0036.

## One class page for every class

- Tapping a class anywhere (the teacher's or Manager's Today and dashboard, the Calendar, Class Activity, Past classes to update) opens **#/class/ID**: the same page as "Update today's class", for that class on any day. A past class still Scheduled shows *Class on … · not updated yet* with the update form, ← Back and **Next class to update →**; a future class only offers Change date / time; a saved class shows *Edit this class* in the page (the old side panel is no longer used). `GET /api/students/:id/class-day?class=ID`.
- **Past classes to update** (Classes menu, Manager and Admin): every class before now still Scheduled, oldest first, filter by teacher. Each row starts on **Held**; change the ones that went differently (Absent and Teacher couldn't ask whether there was notice), then **Save** saves each through the same rules as the class page. `GET /api/past-classes`.
- **Classes are booked at admission and renewal** ("Book the classes when I save", now on for renewals too): from the start date on the chosen days and time. A clash opens the Schedule form, filled in. The student profile shows **Schedule classes** only when a course has no class booked; otherwise Reset schedule is the way to change the plan.
- **Links for this family** shows only the family login and the Monitor page: the student page, rating and Pay now are in the family login.

## Graduation and post-test (per course level)

- **Ready to graduate**: a course whose classes are all done, or whose end date has passed. It shows as a pill on the Students list and the profile, and as a card on Today (for the Manager, and the course's teacher).
- **Mark as graduated**: the course's teacher (on the class page or the profile) or the Manager. Classes still Scheduled must be recorded or cancelled first. The course becomes *Completed*; the profile shows *Graduated · course · date*. The Manager can undo it (with a reason).
- **Post-test**: after graduating, either *Schedule it* (date, time IST, teacher; it shows on Today for that teacher on the day) or *Already done: add the result* (date, score out of 100, level reached, notes, up to 5 files of the paper or photos). The pre-test recommendation shows beside it. The post-test is not on the family calendar.
- **Students list**: opens on *Active*. *Graduated* lists every graduated course with its post-test; *All* shows everyone plus the Graduated table.
- **Profile**: a student who joined without a demo gets an optional *Demo / pre-test* card (Manager) that leads to the onboarding record to assign a demo teacher or add a result. The family note from the candidate shows under Details.
- **Add candidate**: *Class time wanted* is optional (*Not decided yet* clears it); the Note sits outside More details.
- Data: `enrollments.graduated_at / graduated_by`, table `post_tests` (one per course), files in `pretest_files` with kind `post_test` (migration 0029).

## Push notifications (phones and computers)

Web Push through the browser: no app store. Each person taps **Turn on notifications** once (a card on Today for
staff, on the family home for families). **My account → My notifications** (staff) and **🔔 Notifications** on the
family home have a switch for each kind, the devices it is on, and **Send me a test**. Everything still goes to the 🔔
bell as before; signing out turns notifications off on that device. Nothing is sent in Demo time.

| Who | Push | When |
|---|---|---|
| Family | Join is open | When Join opens (Settings → General → Classes, default 5 minutes before) |
| Family | The teacher has started the class | First Start class |
| Family | The teacher is running late | I'm running late (5/10/15) |
| Family | Teacher on leave: please choose | A leave case with a 1:1 choice; opens the family's choice link |
| Teacher | Your class starts in 10 minutes | 10 minutes before |
| Teacher | Please update the class | 15 minutes after the class ends, if still Scheduled |
| Admin, Manager | A class hasn't started | 5 minutes after the time, no Start class |
| Admin, Manager | Urgent: a new student's setup is late | With the bell alert |
| Sales | Tell the family about the group demo | With the bell alert |

- **Switch on:** create the keys once with `npx web-push generate-vapid-keys` and set `VAPID_PUBLIC_KEY` and
  `VAPID_PRIVATE_KEY` in Netlify (optionally `VAPID_SUBJECT`, default the website). Never put them in the code or the
  chat. Without them the cards don't show and nothing is sent. Changing the keys means everyone turns notifications on again.
- **Timing:** the scheduled function `push-alerts` runs every 5 minutes (class pushes and the queue); events (Start,
  running late, leave added) send at once. Each timed push goes once (`push_sent`).
- **iPhone/iPad:** push only works for the family home or app added to the Home Screen (iOS 16.4 or later).
- **Fee card (family home):** amber when a fee is due within 7 days, red when overdue, with Pay now (Razorpay, when
  live) or WhatsApp us. It goes away once paid. No push for fees.

## Single sign-in with NM Office

People sign in once, in NM Office; the Online school accepts NM Office's one-time pass and then follows the NM Office
session. The contract is in [docs/sso.md](docs/sso.md). The family sign-in and the parents' pages are not part of it.

- **Switch on:** in Netlify, set `NM_OFFICE_URL` (already there for the leave sync) and `NM_OFFICE_SSO_KEY` (the school key
  from NM Office's `npm run sso:keys`). Single sign-in is on only when both are set. Never put the key in the code or the chat.
- **Not signed in:** the app sends the browser to `NM_OFFICE_URL/sso/start?app=school&back=<the page>`. NM Office sends it
  back to `/sso`, which exchanges the pass on the server, finds the active login with the same email (letter case ignored)
  and returns to the page. No matching login: "You have no access to this app. Ask the Owner." (no login is created).
- **Following NM Office:** checked at most every few minutes (NM Office says how often). Signed out there, or a different
  email: signed out here. NM Office unreachable: kept until NM Office's end date. Sign out here signs out of NM Office too.
- **Fallback:** `/#/sign-in` keeps this app's own email and password sign-in, for when NM Office is down. Those sign-ins
  are not checked with NM Office and, as in Books, last 30 days of use (`SESSION_DAYS`).
- **Every own sign-in** ends after 30 days without use, and at once when the password is changed or reset (other devices),
  the login is switched off, or the role changes.
- **Trying it on one computer:** NM Office on port 3000, Online school on 3001 (`PORT=3001 npm start`), Books on 3002.

## 5. Roles and access

Five roles; each person has one. The **Admin** decides what the other roles can do in **Settings → Roles & access**: for each
area, — (hidden), **View** (see, no changes) or **Edit** (see and change). The server checks this grid on every request; the
menu and buttons only follow it. Every change to the grid is in the audit history (with an optional reason).

| Area | Admin | Manager | Sales Team | Teacher | Report Viewer |
|---|---|---|---|---|---|
| Dashboard | Edit | Edit | View (own) | View (own) | View |
| Pre-Test Queue & candidates | Edit | Edit | Edit | View (assigned) | — |
| Pre-test results | Edit | Edit | View | Edit (own) | — |
| Calls & leads | Edit | Edit | Edit (own) | — | — |
| Free class times & groups | Edit | Edit | View | — | — |
| Admissions | Edit | Edit | — | — | — |
| Students | Edit | Edit | — | View (own, no fees) | — |
| Payments & fees | Edit | Edit | — | — | — |
| Calendar & Class Activity | Edit | Edit | — | Edit (own) | — |
| Teachers & pay | Edit | Edit | — | — | — |
| Leave & holidays | Edit | Edit | — | — | — |
| Reports (incl. trends, royalty, Excel) | Edit | View | — | — | View |
| Users, Roles & access, Settings | Edit | — | — | — | — |

These are the defaults (the access before roles could be changed, plus the two new roles); **Reset to defaults** restores them.

- **Admin** always has full access, and only the Admin manages users, roles and settings. There must always be one active
  Admin, and nobody can change their own role. When this was introduced, every existing Manager login became an Admin.
- **"Own" is fixed by role:** a Teacher only sees their own students, classes and assigned pre-tests; a Sales rep their own
  leads. The grid sets View/Edit, not whose records. Admin, Manager and Report Viewer see all records.
- Some actions stay with the Manager level even when another role is given Edit: marking a result reviewed, pausing/terminating
  a course, resetting a schedule, the calls import and targets.
- Changing someone's role signs them out. A page a role may only view shows "You have view-only access" and hides its
  change buttons.

---|---|---|---|
| Dashboard | Full, every number linked to its records | Own leads + queue | Own classes and pre-tests |
| Pre-Test Queue | All; add/edit; assign teacher | All candidates; add/edit timing, confirmation, details | Assigned only, no phone numbers |
| Pre-test result | Record/edit; mark reviewed | View | Record/edit own until reviewed |
| Admissions, Payments, Teachers, Reports, Users | Yes | — | — |
| Students | All | — | Own students, no fees |
| Calendar, Class Activity | All | — | Own |

---

## 6. Business rules

- **Candidate entry:**
  - Sales or the Manager enter every candidate by hand; there's no spreadsheet sync.
  - Repeat clicks never create duplicates.
  - The same name *and* phone number gives a warning, but siblings sharing a phone are allowed.
- **Recording a class (CA-02):**
  - "What happened?" offers Completed, Student Absent, Teacher Absent or Cancelled. Until one is chosen the class stays Scheduled (notes can still be saved).
  - Moving a class is a separate **Change date / time / teacher** form (⋯ menu in Class Activity, or the button on the class). The class keeps its ID; the change and reason are in its history. Only the Manager can change the teacher.
  - The Manager can **Reopen class** (reason required) to put a recorded class back to Scheduled, for example one completed by mistake.
  - "Rescheduled" is no longer set; older classes with it keep the label. The "Next class date" field is gone: the next class comes from the schedule.
- **Pre-Test Queue filters:** test date, teacher (including Unassigned), status, time confirmation, sales rep and search. They combine, live in the URL, and **Clear filters** restores everything.
- **Assessment:**
  - Keeps the Lead ID and the Assigned Sales Representative.
  - A **Confirmed** result creates the Student, but no enrollment until the Manager completes admission setup.
- **Admission:** creates exactly one enrollment plus the Advance and Final payments, in one transaction. Advance + Final = Total fee is checked **only on Save** and explains the difference.
- **Money:**
  - Total Paid = Paid payments.
  - Outstanding = fee − Paid.
  - Pending = Pending payments.
  - Overdue = Pending with a due date *before* today (IST).
  - Every payment change goes into the audit history with old and new values, the user and the time.
- **Classes:**
  - Completing a class counts once. The class row is locked during the update, so repeated or simultaneous submissions can't double-count.
  - Cancelled or absent classes don't count.
  - 1:1 allows one student per slot; 3:1 allows up to three.
  - Conflicts block a booking; going outside working hours or over capacity only warns.
  - Simultaneous bookings for the same teacher are handled one at a time.

---

## 7. Decisions still to confirm

1. **Capacity** is counted in monthly teaching *sessions*, where a 3:1 group counts once. Going over only warns.
2. **3:1 absentee.** A student marked absent doesn't use up a package class.
3. **Time-confirmation values** are Not Confirmed, Confirmed and Reschedule Requested.
4. **Result editing.** A teacher can edit a result until the Manager marks it reviewed.
5. **Renewals.** A second course after the first one finishes isn't built yet; each student has one Active enrollment.
6. **Enrollment completion.** Enrollments aren't closed automatically when 0 classes remain.
7. **Timezone.** All times are IST.
8. **Fee helper rates.** ₹250 1:1 / ₹350 weekend 1:1 / ₹150 3:1 / +₹50 outside 9 AM–9 PM. The Manager always confirms the total.
9. **Pay.** Reports show pay *inputs* only; pay itself isn't calculated.
10. **Class lengths.** Defaults are 30 min (1:1) and 40 min (3:1), editable per booking.

---

## 8. What was tested before handover

- **Acceptance tests:** all 34 pass on PostgreSQL 17 (local PGlite), including the concurrent class-completion test.
- **Migration runner:** applies `0001` and `0002` once, and a second run changes nothing.
- **Data API lock-down:** row-level security is on for all 14 tables. A Supabase-style API role sees 0 rows, while the app's own connection sees all of them.
- **Netlify's bundler:** it packaged the function (1.4 MB) with the optional certificate file. The packaged function ran from an unrelated folder using only `DATABASE_URL`: first Manager created, Secure cookie, Dashboard, Reports, Teachers, Pre-Test Queue, and adding a candidate.
- **Connection settings:** a Supabase URL gets encrypted TLS, which switches to certificate-verified once `db/ca.crt` (or `DATABASE_CA_CERT`) is supplied. A localhost URL gets no TLS.
- **Browser workflow (desktop and phone width):** Sales adds a candidate (one record on double-click) and the queue filters are checked; the Manager assigns a teacher; the teacher records the result; the Manager saves the admission (error only on Save); the Manager schedules a class; completing the class twice counts once.
- **Not tested from here:** a live Supabase project or a live Netlify deploy, since neither account is reachable from this workspace. Do one click-through of the main screens after the first deploy.
