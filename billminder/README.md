# Cleared

Cleared is a local-first PWA that scans statements, tracks due dates and amounts owing, sends reminders, and shows history, forecast and insights.

> The product is named **Cleared**. The folder, Cloudflare Pages project, and worker keep the `billminder` name (and `billminder.ogbara.com.au` subdomain) so the existing deployment is preserved. Rename the Pages project and subdomain to `cleared` later if you want the URL to match.

## Project layout

- `index.html`, `styles.css`, `manifest.webmanifest`, `sw.js`, `icons/` — the app shell.
- `js/` — the app script, split into plain scripts that share one global scope and load in the order `index.html` lists them (`errors.js` first, `main.js` last). No build step. `js/theme.js` is the one exception: it loads in `<head>` without `defer` so the theme is set before the first paint. `js/ui.js` holds the app's own dialogs (`uiConfirm`, `uiAlert`, `uiPrompt`) — the app never uses the browser's `alert`/`confirm`/`prompt`, and the tests fail if it does.
- `functions/api/` — Cloudflare Pages Functions (the app's API).
- `worker/` — the reminder Worker (`reminder-worker.js`) and the Web Push helper it shares with `functions/api/push.js` (`webpush.js`).
- `supabase/schema.sql` — the full current database schema (safe to re-run); `supabase/migrations/` — each change in the order it was applied to the live project.
- `scripts/` — one-off maintenance scripts (e.g. moving stored scans to fixed paths).
- `tests/` — automated tests (not part of the app; see "Tests").
- `CHANGELOG.md` — what changed in each phase.

## Tests

```sh
cd tests
npm install
npm test
```

Runs every `tests/*.test.mjs` suite: the server functions and the reminder Worker against a simulated Supabase / Resend / push service, and the app itself in a simulated browser (jsdom) across several devices and a two-person household. GitHub Actions runs the same on every push that touches `billminder/` (`.github/workflows/billminder-tests.yml` at the repo root).

## Error reports

When someone is signed in, unexpected errors in the app are sent to `functions/api/client-errors.js` (at most 5 per page load, without bill data or query strings) and kept for 30 days. To read them, run in the Supabase SQL editor:

```sql
select created_at, message, path, app_version from client_errors order by created_at desc limit 50;
```

## Run locally

```sh
python3 -m http.server 4173
```

Then open:

```text
http://127.0.0.1:4173/
```

## What it does

- Installable PWA shell with offline caching.
- PDF or photo upload with AI-powered extraction (the only extraction path — see note below).
- Add/edit bills with biller, amount, due date, **category**, **recurrence**, reference, and notes.
- Keeps the uploaded scan in Supabase Storage so you (and any household member) can view it while the bill is unpaid; it's deleted automatically the moment the bill is marked paid.
- Dashboard: a "cleared" status gauge (paid vs outstanding this month), due today/this week/this month/next 30 days cards, upcoming bills, cash-flow forecast, category breakdown, calendar, recent activity, and smart insights.
- Recurring bills (weekly to yearly) that roll the schedule forward when marked paid, powering the forecast.
- Bills, calendar, and forecast views; a bill detail sheet with mark paid / reschedule / edit / delete and payment history.
- Local browser storage with optional cloud sync for bills and reminder settings.
- Email/password login, account signup, and password reset through Supabase Auth, with a "stay signed in" option and automatic session refresh.
- Shared households: invite a partner by email; once they accept, both people see and edit one pooled set of bills and both receive reminders.
- JSON export and import for backups and device transfers.
- Synced email reminder settings per signed-in user.
- Scheduled email reminders through a Cloudflare Worker Cron Trigger and Resend.

## Supabase

For a new project, run `supabase/schema.sql` in the Supabase SQL editor; it creates everything and is safe to re-run. The live project was brought up to date step by step; `supabase/migrations/` records those steps in order.

There is no anonymous sync: bills, documents and AI extraction all require a signed-in Supabase session, and no RLS policy is granted to the `anon` role. Users sync through Supabase Auth and `user_id` (or their household). The `sync_secret` column is no longer written.

The schema also creates `extraction_usage` and `increment_extraction_usage()`, which cap AI extraction at 50 scans per user per day (Australia/Melbourne date). Run the schema before deploying `functions/api/extract-bill.js`: extraction fails closed (HTTP 503) until the function exists.

## Cloudflare Pages

This is a static site. In Cloudflare Pages, set:

- Build command: none
- Build output directory: `.`

Add this Cloudflare Pages secret:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `OPENAI_API_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

`OPENAI_MODEL` is optional and defaults to `gpt-4.1-mini`. `SUPABASE_SERVICE_ROLE_KEY` is required only for the shared-household (partner) feature; the invite/accept/leave functions use it to make the cross-user changes that row-level security deliberately blocks for normal users. Keep it server-side only.

Supabase Auth must have email/password signups enabled. For password reset links, add your Cloudflare Pages URL to the Supabase Auth redirect URLs.

The hosted app uses `functions/api/bills.js` for bill sync (GET to load, POST to upsert, DELETE to remove) and `functions/api/settings.js` for reminder settings sync. `functions/api/auth/refresh.js` exchanges a refresh token for a new session so logins survive past the access-token expiry. `functions/api/household.js`, `functions/api/household/invite.js`, and `functions/api/household/accept.js` power partner sharing.

The included `_headers`, `wrangler.toml`, and `functions/` directory are ready for Cloudflare Pages.

## Reminder Worker

Guaranteed email reminders need the included Cloudflare Worker in `worker/reminder-worker.js`.

Create a separate Worker using `wrangler.reminders.toml`, then add these Worker secrets:

- `VITE_SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `RESEND_API_KEY`
- `RESEND_FROM_EMAIL`

Optional: `RESEND_ALLOWED_TO` (test safety: only that address receives email), `APP_URL` (defaults to `https://cleared.ogbara.com.au`), `REMINDER_DRY_RUN` (see "Reminders"). `REMINDER_CRON_SECRET` is deliberately not set, so manual runs of `/run-reminders` are off (HTTP 503).

The Worker (`billminder-ogbaralabs`) has two schedules: `0 22 * * *` — 22:00 UTC, 9:00am Sydney in daylight saving, 8:00am in winter — sends the reminder digests, then runs housekeeping; `*/15 * * * *` sends queued household invite emails. Deploy it with `npx wrangler deploy -c wrangler.reminders.toml`; the file keeps the dashboard's plain variables (`keep_vars = true`) and has Workers Logs switched on.

## Extraction note

AI extraction is now the only extraction path — there is no browser-side PDF.js text extraction, offline regex parser, or on-device OCR anymore. Every uploaded PDF or photo (up to 10 MB, signed-in users only, 50 scans per user per day) is sent straight to the AI extractor, which runs through a Cloudflare Pages Function to the OpenAI Responses API as `input_file` (PDFs) or `input_image` (photos) items, constrained to a bill-details JSON schema. This runs automatically as soon as a file is selected, dropped, or scanned with the camera; the "Retry AI extract" button re-runs it on demand. Because this depends on the hosted Cloudflare Pages Function, AI extraction — and therefore all extraction — is unavailable when running purely locally without that backend; bills must be entered manually in that case.

## Scanned document storage

When you attach a PDF or photo to a bill, Cleared uploads it to a private `bill-documents` bucket in Supabase Storage via `functions/api/documents.js`. While the bill is unpaid, a "View scanned document" button on the bill's detail sheet shows it. The file comes through Cleared's own server (`GET /api/documents?clientBillId=…&raw=1`, same checks as below) and the viewer shows it from a local copy (a `blob:` URL). Photos show inline. PDFs show a panel (file name, size, Open full screen, Download) rather than an inline preview, because phones such as Chrome for Android can't show a PDF inside a page; Open full screen hands it to the phone's own PDF viewer. Don't point the viewer at a Storage link directly: Chrome refuses to show a PDF framed from Storage, because Storage forbids framing. The server decides PDF vs photo from the file's first bytes, not its name; anything unrecognised is offered as a download only. The page's Content-Security-Policy therefore allows `blob:` for `frame-src`, `img-src` and `object-src` (Chrome's PDF viewer), and no longer lists the Supabase host. The moment the bill is marked paid — including via the recurring-bill auto-advance — the stored file is deleted. Deleting a bill (or clearing all bills) also removes its stored document. As a safety net, `functions/api/bills.js` also purges any document for a bill it receives marked as paid or deleted, in case the direct delete call never reached the server (e.g. the app was closed offline).

Each scan is stored at a fixed path, `users/<bill author id>/<client bill id>`, so joining or leaving a household doesn't strand it. Access is checked against the bill row the caller can see. Older scans (stored under a household, user or device id) are moved to the fixed path the first time they're viewed; `scripts/migrate-document-paths.mjs` moves the rest in one go (dry run by default). A signed-in session is required. The server never trusts a path the client sends; it always recomputes the storage path itself from the caller's identity, so a request can only ever reach its own scope's documents. The upload/view/delete endpoints use the `SUPABASE_SERVICE_ROLE_KEY` secret (already required for household sharing) — the browser never receives it. Since document storage runs through the hosted Cloudflare Function, it's unavailable when running purely locally without that backend.

Create the storage bucket once, from the Supabase SQL editor:

```sql
insert into storage.buckets (id, name, public)
values ('bill-documents', 'bill-documents', false)
on conflict (id) do nothing;
```

No storage RLS policies are needed on this bucket — all access goes through the Pages Function using the service-role key, which bypasses RLS, with authorization enforced in the function itself.



## Deletes and household moves

Deleting a bill removes its row and writes a deletion record (`bill_deletions`) in one transaction (`delete_bills()` in `supabase/schema.sql`). Other devices and the household partner read those records on their next sync and drop their copy, and the server refuses to re-create a deleted bill from a stale device. Clients also drop any bill that synced before but is missing from the server's complete list, for example after leaving a household. Accepting an invite and leaving a household each run as a single transaction (`accept_household_invite()`, `leave_household()`).

"Stop this bill" on a recurring bill deletes its current and upcoming occurrences, matched by series id only; paid records stay in the history and can be deleted one at a time.

Signing out removes this account's bills, queues and settings from the device; unsynced changes are pushed first, and the app asks before discarding any it can't push. If someone else signs in on the same device, anything left from the previous account is cleared first.

## How bills get paid

Each bill records how it's paid: Direct debit, PayTo or Card auto-charge (automatic), BPAY, Card or online, Bank transfer, Other, or Unknown. It can also hold a BPAY biller code and reference, a debit account label (nickname plus last 4 digits only — longer numbers are shortened in the app, in `bills.js` and by a database check), an `https://` payment page link, who pays it (households only), and an optional amount due now.

- Totals use the amount due now when one is entered, otherwise the bill's amount; paid bills use the amount actually paid.
- The Overview splits "You need to pay" from "Debits automatically". Automatic bills still count in the forecast.
- On an automatic bill's debit date the app asks "Did $X come out?". Yes marks it paid; No turns it into a bill to pay by hand.
- Payment details carry forward to the next occurrence; the amount due now and amount paid don't.
- Later forecast months for a recurring bill use the average of its last 3 statement amounts.
- Bills with an unknown method get a suggestion from words in their notes (e.g. "Direct debit"), which the user confirms; nothing is set silently.
- Reminder emails for automatic bills are a heads-up ("will be debited automatically"), and BPAY reminders include the biller code.


## Reminders

The reminder Worker runs once a day (22:00 UTC, 9am Sydney in daylight saving) and sends each person with email reminders on a single digest email. A bill appears when it's inside the person's lead time, due today, or overdue (a nudge at +1 day and +7 days, which can be switched off in settings). Automatic debits get a heads-up instead, then one "Did it come out?" the morning after the debit date if it hasn't been confirmed. Every household member with an account gets reminders for all household bills by default; each person can turn theirs off in settings. Each line links to the bill in the app (`/?bill=<id>`).

Every reminder sent is recorded in `reminder_log` (bill, person, stage, due date) before sending and removed if the send fails, so nothing is sent twice and a failed send is retried next morning. Reminder windows catch up after a missed run; nothing more than 14 days overdue is sent. `bills.reminded_for` is no longer used.

Set the plain-text Worker variable `REMINDER_DRY_RUN` to `true` to have a run log what it would send without sending or recording anything. Manual runs are disabled (`/run-reminders` returns 503) because `REMINDER_CRON_SECRET` is deliberately not set.

## Household invites by email

Inviting a partner queues an email (`household_invites.send_email`). The reminder Worker, which already holds the Resend key, sends queued invites every 15 minutes (`*/15 * * * *` in `wrangler.reminders.toml`) and records `emailed_at`; a failed send is retried up to 3 times. Each person can create at most 5 invites a day. The invite link is still shown in the app as well.

## Phone notifications

On a device where the person taps "Turn on" (Settings → Phone notifications), the daily reminder also arrives as a notification, alongside the email. On iPhone this needs Cleared added to the Home Screen and opened from there (iOS 16.4 or later). "Send a test" checks delivery.

- The server's VAPID key pair is generated automatically the first time it's needed and kept in `push_keys`, readable only with the service role — no secret to create or copy.
- Devices are stored in `push_subscriptions` (only known push services are accepted). A device that's been removed, or fails 5 times in a row, is dropped. Signing out turns notifications off for that device.
- Notifications are deduplicated per channel in `reminder_log`, like email.
- `worker/webpush.js` (RFC 8291 encryption + RFC 8292 VAPID, Web Crypto only) is shared by the Worker and `functions/api/push.js`.

## Look and feel

- **Dark mode.** Settings → Appearance → Theme: Match my phone (default), Light or Dark. All colours are CSS variables in `styles.css` (`:root` for light; `[data-theme="dark"]` and the `prefers-color-scheme` block for dark). Add new colours as variables in all three places, not as hard-coded values. The choice is per device (`cleared:theme` in local storage), isn't synced, and survives sign-out.
- **Contrast.** Text colours meet WCAG AA (4.5:1) on cards and on the page background in both themes.
- **"i" info buttons.** A settings row keeps a short status ("On for this device", "Off"); any longer explanation sits behind a small "i" button that opens the app's own dialog. Markup: `<button class="info-btn" type="button" data-info="key" aria-label="About …">`; text: `registerInfo("key", { title, text })` in `js/ui.js`, where `text` can be a function so it follows the row's state. Used on Phone notifications and Overdue nudges. Errors still open a dialog rather than filling the row.
- **Dialogs and sheets.** Every sheet and modal is announced as a dialog, keeps keyboard focus inside while open, closes with Escape and returns focus to where it was (`setupModalA11y` in `js/ui.js`). Opening one moves focus to the panel itself, never to a field: focusing a field scrolls to it and opens the phone keyboard, which should only happen when someone taps it. Don't add automatic `.focus()` on a field when something opens; the only exceptions are taps whose whole point is that field (New category's name box, Choose how you pay, and pointing at a field that failed to save). `tests/app-focus.test.mjs` checks this for every sheet.
- **Bills search and filters.** The search box matches biller, notes, reference and category (every word must match). The filter button adds Category and How it's paid. Either one shows a flat list of matches, with a count and total, within the selected tab. Overview shortcuts clear an old search.

