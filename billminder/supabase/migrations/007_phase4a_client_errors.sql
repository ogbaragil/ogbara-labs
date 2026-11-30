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
