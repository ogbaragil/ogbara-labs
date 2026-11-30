-- Phase 2 — Step 2: add the payment columns and their checks.
-- Additive: new columns get defaults (payment_method = 'unknown', debit_missed = false);
-- no existing value changes. Safe to re-run. Identical to the Phase 2 block at the end of billminder/supabase/schema.sql.

-- ============================================================
-- Phase 2: how each bill gets paid
-- ============================================================
-- All new columns are optional or defaulted, so older cached app versions
-- keep working (their upserts simply leave these columns untouched).
alter table public.bills add column if not exists payment_method text not null default 'unknown';
alter table public.bills add column if not exists biller_code text;          -- BPAY biller code
alter table public.bills add column if not exists debit_account_label text;  -- nickname + last 4 digits only
alter table public.bills add column if not exists pay_url text;              -- https link to the biller's payment page
alter table public.bills add column if not exists paid_by text;              -- household member user id, or 'either'
alter table public.bills add column if not exists amount_due_now numeric(12, 2); -- overrides the statement amount when set
alter table public.bills add column if not exists amount_paid numeric(12, 2);    -- what actually left the account
alter table public.bills add column if not exists debit_missed boolean not null default false;

alter table public.bills drop constraint if exists bills_payment_method_check;
alter table public.bills add constraint bills_payment_method_check check (payment_method in (
  'direct_debit', 'payto', 'card_auto', 'bpay', 'card_online', 'bank_transfer', 'other', 'unknown'
));

-- A debit account label may hold at most 4 digits, so a full card or account
-- number can never be stored (the app and bills.js also mask it).
alter table public.bills drop constraint if exists bills_debit_account_label_check;
alter table public.bills add constraint bills_debit_account_label_check check (
  debit_account_label is null
  or length(regexp_replace(debit_account_label, '[^0-9]', '', 'g')) <= 4
);

alter table public.bills drop constraint if exists bills_pay_url_check;
alter table public.bills add constraint bills_pay_url_check check (
  pay_url is null or pay_url ~* '^https://'
);

