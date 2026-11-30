-- Phase 1 — Step 2: create the Phase 1 table and functions.
-- Additive only: creates new objects and changes no existing rows. Safe to re-run.
-- Identical to the Phase 1 block at the end of billminder/supabase/schema.sql.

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
