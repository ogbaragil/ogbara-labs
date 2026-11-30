-- Phase 3 — Step 2: reminder log table and the overdue-nudges setting.
-- Additive only: a new table and a new column (default on). Changes no existing rows. Safe to re-run.
-- Identical to the Phase 3 block at the end of billminder/supabase/schema.sql.

-- ============================================================
-- Phase 3: reminder log and reminder settings
-- ============================================================
-- Overdue nudges (+1 and +7 days) can be switched off per person.
alter table public.user_settings
  add column if not exists overdue_nudges boolean not null default true;

-- One row per reminder actually sent (or being sent): which stage, to whom,
-- for which bill and due date. The Worker records a row BEFORE sending and
-- deletes it if the send fails, so a reminder is never sent twice and a
-- failed one is retried on the next run. Rescheduling a bill changes its due
-- date, so its reminders start fresh. Replaces bills.reminded_for, which the
-- app could overwrite.
create table if not exists public.reminder_log (
  id bigserial primary key,
  bill_id uuid not null references public.bills (id) on delete cascade,
  user_id uuid not null,      -- recipient
  stage text not null check (stage in ('lead', 'due', 'overdue1', 'overdue7', 'auto_lead', 'auto_confirm')),
  due_date date not null,
  channel text not null default 'email' check (channel in ('email', 'push')),
  sent_at timestamptz not null default now(),
  unique (bill_id, user_id, stage, due_date, channel)
);
create index if not exists reminder_log_user_idx on public.reminder_log (user_id, sent_at);

alter table public.reminder_log enable row level security;
-- No client policies: only the reminder Worker (service role) reads or writes it.
