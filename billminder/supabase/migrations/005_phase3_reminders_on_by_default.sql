-- Phase 3 — Step 4 (revised routing, Gilbert's G2 answer): everyone with an
-- account gets reminders by default and can turn theirs off in settings.
-- Run after Step 2. Safe to re-run.

-- 4a. Preview (read-only): accounts that currently have email reminders OFF.
--     Step 4c will turn these on.
select user_id, email_reminders, reminder_lead_days from public.user_settings where email_reminders = false;

-- 4b. New accounts: reminders on by default.
alter table public.user_settings alter column email_reminders set default true;

-- 4c. Existing accounts: turn reminders on for anyone who has them off
--     (each person can switch theirs off again in Cleared's settings).
update public.user_settings
set email_reminders = true, updated_at = now()
where email_reminders = false;

-- 4d. Check: expect 0 rows.
select user_id from public.user_settings where email_reminders = false;
