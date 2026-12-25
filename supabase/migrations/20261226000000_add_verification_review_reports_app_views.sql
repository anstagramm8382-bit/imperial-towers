-- Additive-only migration for verification requests, review reports, and daily app views.
-- Existing tables and rows are not altered or deleted.
-- RLS is enabled with no client policies: access is intended through trusted server-side code.

create table if not exists public.nexora_verification_requests (
  user_id uuid primary key references public.nexora_profiles(id),
  status text not null default 'pending' check (status in ('pending','verified','rejected','revoked')),
  note text, created_at timestamptz not null default now(), decided_by uuid
);
create table if not exists public.nexora_review_reports (
  app_id uuid not null, review_user_id uuid not null, reporter_id uuid not null,
  reason text, created_at timestamptz not null default now(),
  primary key (app_id, review_user_id, reporter_id)
);
create table if not exists public.nexora_app_views (
  app_id uuid not null, user_id uuid not null, day date not null default current_date,
  primary key (app_id, user_id, day)
);
alter table public.nexora_verification_requests enable row level security;
alter table public.nexora_review_reports enable row level security;
alter table public.nexora_app_views enable row level security;
