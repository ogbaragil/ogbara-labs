-- Phase 3 steps 7–8 — Step 2: invite email columns and phone notification tables.
-- Additive only: new columns (with defaults) and two new tables. Changes no existing rows. Safe to re-run.
-- Identical to the last two blocks of billminder/supabase/schema.sql.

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
