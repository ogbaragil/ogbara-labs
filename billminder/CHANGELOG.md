# Changelog

All dates are 2026 (Australia/Sydney).

## Fix — no surprise keyboard (1 Dec)
- Opening a bill jumped into "Amount due now": the cursor went in, the page scrolled and the phone keyboard opened. This came from Phase 5a's accessibility code, which focused the first field of any sheet or dialog as it opened. Now focus goes to the panel itself (screen readers still land inside), and fields get the cursor only when tapped.
- The same behaviour is gone from: Add / Edit bill, Mark as paid, Reschedule, Account, the first-name prompt, and the password-reset dialog. Clearing a search no longer reopens the keyboard.
- Kept on purpose (each answers a tap whose point is that field): the name box in New category, "Choose how you pay" taking you to the payment-method picker, and pointing at the payment link after it fails to save.

## Settings tidy-up — "i" buttons (1 Dec)
- Phone notifications: the long paragraph is gone. The row shows a short status (On for this device / Off / Blocked in settings / Needs the Home Screen app / Not available here) and an "i" button that explains the current state in the app's dialog. Turn on / Turn off and Send a test are unchanged, now on their own line so the heading doesn't wrap on a phone. Problems (e.g. permission refused) open a dialog; a successful test shows "Test sent".
- Overdue nudges: its sentence ("A reminder 1 day and 7 days after a missed due date") moved behind an "i" button.

## Follow-up — no inline PDF preview (1 Dec)
- The inline PDF preview is gone (Gilbert's call): Chrome for Android can't show a PDF inside a page, so it still drew a grey broken box. PDFs now show a simple panel with the file name, size, and Open full screen / Download. Photos still show inline, unchanged.
- The viewer is titled by biller ("Optus scan"); long file names no longer run off the card.

## Hotfix — scanned PDFs in the viewer (30 Nov)
- Scanned PDFs didn't display in Chrome (grey box with a broken-page icon, or "This content is blocked"): the viewer framed the file straight from Supabase Storage, whose responses forbid framing. Scans now come through Cleared's own server and are shown from a local copy, with Open full screen and Download buttons.
- PDF vs photo is now decided from the file itself, not the file name, so a PDF with a missing or odd name no longer shows as a broken image.
- Clear messages for a scan that's been deleted (bill paid), offline, or a temporary failure (with Try again).
- Page security policy: local copies allowed in the viewer; the Supabase host is no longer allowed in frames or images.

## Phase 5a — UI polish (30 Nov)
- Dark mode, with a Theme setting (Match my phone / Light / Dark) and no white flash on opening.
- Search and filters on the Bills screen: search by biller, notes, reference or category; filter by category and by how a bill is paid.
- The app's own dialogs replace the browser's pop-ups (sign out, clear all bills, leave household, accept invite, new category). They can be used with a keyboard and a screen reader.
- All sheets and modals are announced as dialogs, keep focus inside, close with Escape and put focus back where it was. Settings switches have names; sync status and search results are announced.
- Text contrast raised to WCAG AA in both themes (small grey, orange and green text was too faint); touch targets at least 44 px on the new controls.
- Totals made consistent: "To pay this month" includes overdue bills everywhere (Overview tile, Bills summary, the month card), and the "cleared" percentage is measured in dollars.
- Fixes: a bill could be listed under both "Due this week" and "Upcoming (later)" near month end; "Paid this month" tile said "to pay"; paid-history months counted unpaid bills; "day(s)" wording; overdue/due-soon chips and stat tiles wrapped mid-phrase; settings descriptions were cut off; the phone-notification row could stay blank.

## Phase 4a — engineering base (30 Nov)
- App script split from one 3,200-line `app.js` into ordered plain scripts in `js/` (no build step, behaviour unchanged).
- Automated tests in `tests/` (12 suites) and a GitHub Actions workflow that runs them on every push.
- Error reports from the app go to `client_errors` (30 days), instead of being lost.
- A temporary server problem while refreshing the session no longer signs the user out; only a rejected session does. An expired session still shows the app and local bills while it refreshes.
- Daily housekeeping in the reminder Worker: old error reports, reminder records and deletion records are removed.
- `supabase/migrations/` records each database change in order; `FIXES.md` retired.

## Phase 3 — reminders (30 Nov)
- One daily digest email per person (to pay today, overdue, coming up, did these come out?, debiting automatically), with links straight to each bill.
- Reminder log on the server: nothing is sent twice, missed runs catch up, failed sends are retried; nothing more than 14 days overdue.
- Every household member gets reminders by default and can turn theirs off; overdue nudges can be switched off separately. Dry-run mode for safe cutovers.
- Household invites sent by email (every 15 minutes, 5 a day each).
- Phone notifications (Web Push), including iPhone Home Screen apps, with a test button. Keys are generated by the server; no secrets to handle.
- PNG app icons, including the iPhone Home Screen icon.

## Phase 2 — how bills get paid (30 Nov)
- Payment method per bill (direct debit, PayTo and card auto-charge count as automatic), BPAY biller code and reference with copy buttons, pay links, debit account label (last 4 digits only), paid by.
- Amount due now and amount paid; totals use them. "You need to pay" vs "Debits automatically" on the Overview; "Did $X come out?" on debit day.
- Payment details carry forward to the next occurrence; forecasts for variable bills average the last 3 cycles.

## Phase 1 — data you can trust (30 Nov)
- Deletes reach every device and the household partner, and can't be undone by a stale device.
- "Stop this bill" keeps paid history; series matched by id only.
- Signing out clears the device; a different person signing in never sees or uploads the previous person's bills.
- Scans stored at fixed paths; household join/leave run as single transactions; $0 bills allowed.

## Phase 0 — security lockdown (30 Nov)
- Sign-in required for AI scanning (50 a day, 10 MB), documents and sync; anonymous mode removed; open email endpoint deleted.
- Manual reminder runs locked; no email addresses in logs; Content-Security-Policy; 10-character passwords.
