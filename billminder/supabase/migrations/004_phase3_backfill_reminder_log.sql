-- Phase 3 — Step 3: copy reminders already sent under the old scheme into the
-- new log, so the new Worker doesn't send them again. Run after Step 2.
-- Inserts into the new table only; no existing row is changed. Safe to re-run
-- (duplicates are ignored).
--
-- Old keys look like  email:<address>:<due date>:<lead days>.  Only keys for a
-- bill's CURRENT due date matter. Lead 0 meant "on the due date".

-- 3a. Preview (read-only): what will be copied. Should match Step 1e.
select b.biller, b.due_date, s.user_id,
       case
         when b.payment_method in ('direct_debit', 'payto', 'card_auto') and not b.debit_missed then 'auto_lead'
         when split_part(k, ':', 4) = '0' then 'due'
         else 'lead'
       end as stage
from public.bills b
cross join lateral unnest(b.reminded_for) as k
join public.user_settings s on lower(s.email) = split_part(k, ':', 2)
where b.status = 'unpaid'
  and split_part(k, ':', 1) = 'email'
  and split_part(k, ':', 3) = b.due_date::text;

-- 3b. Copy them.
insert into public.reminder_log (bill_id, user_id, stage, due_date)
select b.id, s.user_id,
       case
         when b.payment_method in ('direct_debit', 'payto', 'card_auto') and not b.debit_missed then 'auto_lead'
         when split_part(k, ':', 4) = '0' then 'due'
         else 'lead'
       end,
       b.due_date
from public.bills b
cross join lateral unnest(b.reminded_for) as k
join public.user_settings s on lower(s.email) = split_part(k, ':', 2)
where b.status = 'unpaid'
  and split_part(k, ':', 1) = 'email'
  and split_part(k, ':', 3) = b.due_date::text
on conflict do nothing;

-- 3c. Check: rows now in the log (should equal the 3a row count).
select stage, count(*) from public.reminder_log group by stage;
