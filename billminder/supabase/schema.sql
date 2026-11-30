create table if not exists public.bills (
  id uuid primary key,
  client_bill_id text,
  app_instance_id uuid not null,
  sync_secret text,
  user_id uuid,
  biller text not null,
  amount numeric(12, 2) not null,
  due_date date not null,
  category text not null default 'other',
  recurrence text not null default 'once',
  reference text,
  notes text,
  file_name text,
  status text not null default 'unpaid' check (status in ('unpaid', 'paid')),
  paid_at date,
  payment_notes text,
  reschedule_notes text,
  reminded_for text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_settings (
  user_id uuid primary key,
  email text not null,
  reminder_lead_days integer not null default 3 check (reminder_lead_days in (0, 1, 3, 7)),
  email_reminders boolean not null default false,
  timezone text not null default 'Australia/Melbourne',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists bills_app_instance_due_date_idx
  on public.bills (app_instance_id, due_date);

alter table public.bills
  add column if not exists user_id uuid;

alter table public.bills
  add column if not exists client_bill_id text;

alter table public.bills
  add column if not exists paid_at date;

alter table public.bills
  add column if not exists payment_notes text;

alter table public.bills
  add column if not exists reschedule_notes text;

alter table public.bills
  add column if not exists category text not null default 'other';

alter table public.bills
  add column if not exists recurrence text not null default 'once';

alter table public.bills
  add column if not exists anchor_day integer;

alter table public.bills
  add column if not exists series_id text;

-- Tracks whether a local scan copy exists for this bill (the scan itself is
-- device-local, stored in the browser's IndexedDB — this column only carries
-- the flag across sync so other devices/household members know a document
-- was attached). Cleared automatically once the bill is marked paid.
alter table public.bills
  add column if not exists has_document boolean not null default false;

alter table public.user_settings
  add column if not exists first_name text;

alter table public.user_settings
  add column if not exists custom_categories jsonb default '[]'::jsonb;

update public.bills
set client_bill_id = id::text
where client_bill_id is null;

create index if not exists bills_user_due_date_idx
  on public.bills (user_id, due_date);

create index if not exists bills_user_client_bill_idx
  on public.bills (user_id, client_bill_id);

create index if not exists bills_app_instance_client_bill_idx
  on public.bills (app_instance_id, client_bill_id);

alter table public.bills enable row level security;
alter table public.user_settings enable row level security;

drop policy if exists "Allow anon bill sync for MVP" on public.bills;
drop policy if exists "Allow anon bill sync with device secret" on public.bills;
drop policy if exists "Allow user bill sync" on public.bills;
drop policy if exists "Allow anon select with device secret" on public.bills;
drop policy if exists "Allow anon insert with device secret" on public.bills;
drop policy if exists "Allow anon update with device secret" on public.bills;
drop policy if exists "Allow anon delete with device secret" on public.bills;
drop policy if exists "Allow user settings sync" on public.user_settings;

-- Anonymous (device-secret) sync has been removed: the hosted app requires
-- sign-in, so no policy is granted to the anon role. The drop statements above
-- remove the old anon policy from existing databases.

-- sync_secret only served anonymous sync. New rows no longer write it.
alter table public.bills
  alter column sync_secret drop not null;

create policy "Allow user bill sync"
  on public.bills
  for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create policy "Allow user settings sync"
  on public.user_settings
  for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- ============================================================
-- Shared households (couples manage bills together)
-- ============================================================
create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null,
  created_at timestamptz not null default now()
);

create table if not exists public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null,
  email text,
  role text not null default 'member',
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);
create index if not exists household_members_user_idx on public.household_members(user_id);

create table if not exists public.household_invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  inviter_id uuid not null,
  invite_email text not null,
  token text not null unique,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'revoked')),
  created_at timestamptz not null default now(),
  accepted_by uuid,
  accepted_at timestamptz
);
create index if not exists household_invites_token_idx on public.household_invites(token);

alter table public.bills
  add column if not exists household_id uuid;
create index if not exists bills_household_idx on public.bills(household_id);

-- SECURITY DEFINER helper so policies can reference membership without
-- recursive RLS evaluation.
create or replace function public.current_household_ids()
returns setof uuid
language sql
security definer
stable
set search_path = public
as $$
  select household_id from public.household_members where user_id = auth.uid();
$$;

alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.household_invites enable row level security;

drop policy if exists households_select on public.households;
create policy households_select on public.households
  for select to authenticated
  using (id in (select public.current_household_ids()));

drop policy if exists household_members_select on public.household_members;
create policy household_members_select on public.household_members
  for select to authenticated
  using (user_id = auth.uid() or household_id in (select public.current_household_ids()));

drop policy if exists household_invites_select on public.household_invites;
create policy household_invites_select on public.household_invites
  for select to authenticated
  using (inviter_id = auth.uid() or household_id in (select public.current_household_ids()));

-- All writes to household tables go through Pages Functions using the service
-- role; no direct client INSERT/UPDATE/DELETE policies are granted.

-- Bills are readable/editable by the author OR any member of the bill's household.
drop policy if exists "Allow user bill sync" on public.bills;
create policy "Allow user bill sync"
  on public.bills
  for all
  to authenticated
  using (
    user_id = auth.uid()
    or (household_id is not null and household_id in (select public.current_household_ids()))
  )
  with check (
    case
      when household_id is not null then household_id in (select public.current_household_ids())
      else user_id = auth.uid()
    end
  );

-- ============================================================
-- AI extraction daily cap (functions/api/extract-bill.js)
-- ============================================================
create table if not exists public.extraction_usage (
  user_id uuid not null,
  day date not null,
  count integer not null default 0,
  primary key (user_id, day)
);

alter table public.extraction_usage enable row level security;
-- No client policies: only the extract-bill Pages Function (service role) touches this table.

-- Atomically claims one scan for the user on the given day. Returns the new
-- count, or 0 when the user has already reached p_limit (nothing is changed).
create or replace function public.increment_extraction_usage(p_user_id uuid, p_day date, p_limit integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  new_count integer;
begin
  insert into public.extraction_usage as u (user_id, day, count)
  values (p_user_id, p_day, 1)
  on conflict (user_id, day) do update
    set count = u.count + 1
    where u.count < p_limit
  returning u.count into new_count;
  return coalesce(new_count, 0);
end;
$$;

revoke all on function public.increment_extraction_usage(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.increment_extraction_usage(uuid, date, integer) to service_role;

-- ============================================================
-- Phase 1: deletion records, atomic deletes, atomic household moves
-- ============================================================

-- Server-side record of every bill deletion, so other devices and the
-- household partner drop their copy, and a stale device can't re-upload a
-- deleted bill. The bill row itself is still removed, so the reminder Worker
-- and every other query are unaffected.
create table if not exists public.bill_deletions (
  id bigserial primary key,
  client_bill_id text not null,
  user_id uuid not null,      -- who deleted it
  household_id uuid,          -- the household it was deleted from, if any
  deleted_at timestamptz not null default now()
);
create index if not exists bill_deletions_client_idx on public.bill_deletions (client_bill_id);
create index if not exists bill_deletions_user_idx on public.bill_deletions (user_id, deleted_at);
create index if not exists bill_deletions_household_idx on public.bill_deletions (household_id, deleted_at);

alter table public.bill_deletions enable row level security;

drop policy if exists bill_deletions_select on public.bill_deletions;
create policy bill_deletions_select on public.bill_deletions
  for select to authenticated
  using (
    user_id = auth.uid()
    or (household_id is not null and household_id in (select public.current_household_ids()))
  );
-- No client write policies: rows are only written by delete_bills().

-- Deletes the caller's bills and records the deletions in one transaction.
-- Scope matches functions/api/bills.js: the caller's household if they have
-- one, otherwise the bills they authored. Returns the rows actually deleted
-- (with their author, so the caller can remove the stored scans).
create or replace function public.delete_bills(p_client_bill_ids text[])
returns table (deleted_client_bill_id text, author_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_hid uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in.' using errcode = '28000';
  end if;
  if p_client_bill_ids is null or coalesce(array_length(p_client_bill_ids, 1), 0) = 0 then
    return;
  end if;
  if array_length(p_client_bill_ids, 1) > 500 then
    raise exception 'Too many bills in one request.' using errcode = '22023';
  end if;

  select hm.household_id into v_hid
  from public.household_members hm
  where hm.user_id = v_uid
  limit 1;

  insert into public.bill_deletions (client_bill_id, user_id, household_id)
  select distinct ids.cid, v_uid, v_hid
  from unnest(p_client_bill_ids) as ids(cid)
  where coalesce(ids.cid, '') <> '';

  return query
    delete from public.bills b
    where b.client_bill_id = any (p_client_bill_ids)
      and case when v_hid is not null then b.household_id = v_hid else b.user_id = v_uid end
    returning b.client_bill_id, b.user_id;
end;
$$;

-- Accepts a household invite in one transaction (was 4 separate calls).
-- Returns {"ok":true,"household_id":...} or {"error":"invalid"|"wrong_email"|"already_member"|"unauthenticated"}.
create or replace function public.accept_household_invite(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_invite public.household_invites%rowtype;
  v_existing uuid;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'unauthenticated');
  end if;

  select u.email into v_email from auth.users u where u.id = v_uid;
  v_email := coalesce(v_email, auth.jwt() ->> 'email', '');

  -- Lock the invite so two accepts can't race.
  select * into v_invite
  from public.household_invites
  where token = p_token
  for update;

  if not found or v_invite.status <> 'pending' then
    return jsonb_build_object('error', 'invalid');
  end if;
  if lower(coalesce(v_invite.invite_email, '')) <> lower(v_email) then
    return jsonb_build_object('error', 'wrong_email');
  end if;

  select hm.household_id into v_existing
  from public.household_members hm
  where hm.user_id = v_uid
  limit 1;
  if v_existing is not null and v_existing <> v_invite.household_id then
    return jsonb_build_object('error', 'already_member');
  end if;

  insert into public.household_members (household_id, user_id, email, role)
  values (v_invite.household_id, v_uid, nullif(v_email, ''), 'member')
  on conflict (household_id, user_id) do nothing;

  -- Pool both members' existing personal bills into the shared household.
  update public.bills set household_id = v_invite.household_id
  where user_id = v_invite.inviter_id and household_id is null;
  update public.bills set household_id = v_invite.household_id
  where user_id = v_uid and household_id is null;

  update public.household_invites
  set status = 'accepted', accepted_by = v_uid, accepted_at = now()
  where id = v_invite.id;

  return jsonb_build_object('ok', true, 'household_id', v_invite.household_id);
end;
$$;

-- Leaves the caller's household in one transaction (was 3 separate calls):
-- their own authored bills revert to personal, their membership is removed,
-- and invites they sent are revoked.
create or replace function public.leave_household()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_hid uuid;
begin
  if v_uid is null then
    return jsonb_build_object('error', 'unauthenticated');
  end if;

  select hm.household_id into v_hid
  from public.household_members hm
  where hm.user_id = v_uid
  limit 1
  for update;

  if v_hid is null then
    return jsonb_build_object('ok', true, 'household_id', null);
  end if;

  update public.bills set household_id = null
  where household_id = v_hid and user_id = v_uid;

  delete from public.household_members
  where household_id = v_hid and user_id = v_uid;

  update public.household_invites set status = 'revoked'
  where inviter_id = v_uid and status = 'pending';

  return jsonb_build_object('ok', true, 'left_household_id', v_hid);
end;
$$;

revoke all on function public.delete_bills(text[]) from public, anon;
revoke all on function public.accept_household_invite(text) from public, anon;
revoke all on function public.leave_household() from public, anon;
grant execute on function public.delete_bills(text[]) to authenticated;
grant execute on function public.accept_household_invite(text) to authenticated;
grant execute on function public.leave_household() to authenticated;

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

-- Phase 3 (revised): reminders are on by default for every account.
-- New accounts get them; each person can turn theirs off in settings.
alter table public.user_settings
  alter column email_reminders set default true;

-- ============================================================
-- Phase 3 step 7: household invites sent by email
-- ============================================================
-- The app asks for an invite to be emailed (send_email). The reminder Worker,
-- which already holds the Resend key, sends queued invites every 15 minutes
-- and records when it did; failed sends are retried up to 3 times.
alter table public.household_invites add column if not exists send_email boolean not null default false;
alter table public.household_invites add column if not exists emailed_at timestamptz;
alter table public.household_invites add column if not exists email_attempts integer not null default 0;
create index if not exists household_invites_inviter_created_idx on public.household_invites (inviter_id, created_at);

-- ============================================================
-- Phase 3 step 8: phone notifications (Web Push)
-- ============================================================
-- The server's VAPID key pair, created automatically the first time it's
-- needed (worker/webpush.js). Only the server (service role) can read it.
create table if not exists public.push_keys (
  id integer primary key default 1 check (id = 1),
  public_key text not null,
  private_jwk jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.push_keys enable row level security;

-- One row per device that has turned notifications on.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  failure_count integer not null default 0
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
-- No client policies on either table: /api/push and the reminder Worker use
-- the service role after checking who is signed in.

-- ============================================================
-- Phase 4a: client error log and housekeeping
-- ============================================================
-- Unexpected errors reported by the app (functions/api/client-errors.js).
-- The reminder Worker deletes rows older than 30 days. Server-only.
-- To read: select * from client_errors order by created_at desc limit 50;
create table if not exists public.client_errors (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  user_id uuid,
  message text not null,
  stack text,
  path text,
  app_version text,
  user_agent text
);
create index if not exists client_errors_created_idx on public.client_errors (created_at);
create index if not exists client_errors_user_idx on public.client_errors (user_id, created_at);
alter table public.client_errors enable row level security;
