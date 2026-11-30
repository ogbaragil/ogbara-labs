# Database migrations

Each file is one change to the live Supabase project, in the order it was
applied. They're all safe to re-run. The starting point is `schema.sql` as it
stood after Phase 0 (30 Nov 2026); `schema.sql` itself always holds the full
current schema, so a brand-new project only needs that one file.

| File | Phase | What it does |
| --- | --- | --- |
| 001 | 1 | Deletion records, atomic delete / accept-invite / leave-household functions |
| 002 | 2 | Payment details on bills (method, BPAY code, debit label, pay link, paid by, amounts) |
| 003 | 3 | Reminder log; overdue-nudges setting |
| 004 | 3 | Copies reminders already sent under the old scheme into the log (data) |
| 005 | 3 | Email reminders on by default, and on for existing accounts (data) |
| 006 | 3 | Invite email columns; phone notification keys and devices |
| 007 | 4a | Client error log |
