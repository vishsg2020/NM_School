# Single sign-in, version 1: the contract for Online school and Books

NM Office is where people sign in. Online school and Books accept a one-time pass from NM Office, then follow the NM Office
session. Each app keeps its own logins and roles; people are matched by **email** (letter case ignored).

## Settings

| App | Setting | Meaning |
|---|---|---|
| NM Office | `NM_SCHOOL_URL`, `NM_BOOKS_URL` | Address of each app, no slash at the end. `https://…`, or `http://localhost:<port>` on your own computer. |
| NM Office | `SSO_SCHOOL_KEY`, `SSO_BOOKS_KEY` | One secret key per app (`npm run sso:keys` prints a set). |
| Online school, Books | `NM_OFFICE_URL` | NM Office's address, no slash at the end. |
| Online school, Books | `NM_OFFICE_SSO_KEY` | That app's key. Never sent to the browser. |

Single sign-in is on for an app only when NM Office has both its address and its key.

## Every server call

- `POST`, JSON body, to `NM_OFFICE_URL`.
- Headers: `Authorization: Bearer <NM_OFFICE_SSO_KEY>`, `Content-Type: application/json`, `X-Requested-With: nm-app`.
- `401` means the key is wrong or missing. Treat any answer other than `200`, and any network failure, as "could not check".

## 1. Signing in

**The app needs someone signed in** (no session of its own): send the browser to

```
NM_OFFICE_URL/sso/start?app=school&back=/classes
```

`app` is `school` or `books`. `back` is a path inside the app (it must start with one `/`); anything else is replaced by `/`.
NM Office asks for sign-in if needed, then sends the browser to:

```
<app address>/sso?ticket=<one-time pass>&back=/classes
```

**The app's `/sso` page** (to build): call

```
POST /api/ext/v1/sso/exchange        { "ticket": "<one-time pass>" }
200 → { "email": "meera@example.in", "name": "Meera K.", "session_id": "…", "expires_at": "2026-12-30T10:00:00.000Z", "check_after_seconds": 300 }
401 → the pass is wrong, used already, older than 60 seconds, or made for the other app
```

Then:
1. Find the app's own active login with that email. None: show "You have no access to this app. Ask the Owner." and stop. Do not create a login.
2. Start the app's own session for that login. Store with it: `session_id`, `expires_at`, and the time of this check.
3. Set the app's session cookie to last until `expires_at`, and send the browser to `back`.

A pass works once. Never log it, and never keep it after the exchange.

## 2. Following the session (the 30 days)

For a session that came from NM Office, when a request arrives and the last check was more than `check_after_seconds` ago, call

```
POST /api/ext/v1/sso/session         { "session_id": "…" }
200 → { "valid": true, "email": "…", "name": "…", "expires_at": "…", "check_after_seconds": 300 }
200 → { "valid": false }
```

- `valid: true`: store the new `expires_at` and the time of the check, and carry on. Each check counts as use in NM Office, so working in any app keeps the sign-in alive in all of them. The session ends after 30 days with no use anywhere.
- `valid: false`: end the app's session and treat the person as signed out (go to step 1).
- Could not check (network, 5xx): keep the session for now and try again on the next request, but end it once the stored `expires_at` has passed.
- If `email` no longer matches the login the session belongs to, end the session.

An app can only ask about a session it was handed through its own pass.

## 3. Signing out

When the person presses Sign out in the app:

```
POST /api/ext/v1/sso/signout         { "session_id": "…" }
200 → { "ok": true }
```

then end the app's own session. NM Office ends its session, and the other app finds out at its next check (within 5 minutes).
Signing out in NM Office works the same way from the other side: the next check answers `valid: false`.

NM Office also ends a session when the person's password is reset, their login is switched off, their roles change, or the Owner presses "Sign out everywhere".

## What stays in each app

- Its own email-and-password sign-in page can stay as a fallback. A session started that way is not followed and keeps the app's own rules.
- Its own roles, logins and data. NM Office never sends a role.
- Online school: the parents' pages and the family sign-in are not part of this.

## Trying it on one computer

Run NM Office on port 3000, Online school on 3001, Books on 3002. Cookies on `localhost` are shared across ports, which is fine because the three cookie names differ (`nmo_session`, `nm_session`, `nmb_session`).

## Checklist for each app

- [ ] `/sso` page: exchange, match by email, start a session, go to `back`
- [ ] Not signed in → `NM_OFFICE_URL/sso/start?app=…&back=<current path>` (keep the old sign-in page reachable at its own address)
- [ ] Session table: `nm_session_id`, `nm_expires_at`, `nm_checked_at`
- [ ] Check at most every `check_after_seconds`; end on `valid: false`
- [ ] Sign out calls `/api/ext/v1/sso/signout`
- [ ] The key stays on the server; the pass is never logged
- [ ] Tests: used pass refused, other app's pass refused, no matching email, sign out in NM Office ends the app's session