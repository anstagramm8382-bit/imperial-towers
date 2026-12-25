-- NEXORA STORE core schema. Isolated from all existing app tables.
create extension if not exists pgcrypto;

create table if not exists public.nexora_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'مستخدم جديد',
  role text not null default 'developer' check (role in ('developer','super_admin')),
  created_at timestamptz not null default now()
);

create table if not exists public.nexora_categories (
  id text primary key,
  name text not null,
  icon text not null default '✦',
  sort_order integer not null default 0,
  active boolean not null default true
);

create table if not exists public.nexora_apps (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.nexora_profiles(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 80),
  developer text not null default '',
  description text not null default '' check (char_length(description) <= 3000),
  category text not null default 'apps' references public.nexora_categories(id),
  version text not null default '1.0',
  package_name text,
  icon_url text,
  object_key text,
  download_url text,
  status text not null default 'pending' check (status in ('pending','published','rejected','suspended')),
  rejection_reason text,
  downloads bigint not null default 0 check (downloads >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.nexora_reviews (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references public.nexora_apps(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  body text not null default '' check (char_length(body) <= 1000),
  created_at timestamptz not null default now(),
  unique(app_id,user_id)
);

create table if not exists public.nexora_reports (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references public.nexora_apps(id) on delete cascade,
  reporter_id uuid references auth.users(id) on delete set null,
  reason text not null check (char_length(reason) between 3 and 1000),
  status text not null default 'open' check (status in ('open','reviewing','resolved','dismissed')),
  created_at timestamptz not null default now()
);

create table if not exists public.nexora_admin_logs (
  id bigint generated always as identity primary key,
  admin_id uuid references auth.users(id) on delete set null,
  action text not null,
  target_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists nexora_apps_status_created_idx on public.nexora_apps(status,created_at desc);
create index if not exists nexora_apps_owner_idx on public.nexora_apps(owner_id,created_at desc);
create index if not exists nexora_reviews_app_idx on public.nexora_reviews(app_id,created_at desc);

insert into public.nexora_categories(id,name,icon,sort_order) values
 ('apps','تطبيقات','▤',1),('games','ألعاب','◈',2),('tools','أدوات','✦',3)
on conflict(id) do nothing;

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to anon, authenticated;

create or replace function private.nexora_is_admin()
returns boolean language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.nexora_profiles p
    where p.id = (select auth.uid()) and p.role = 'super_admin'
  );
$$;
revoke all on function private.nexora_is_admin() from public, anon;
grant execute on function private.nexora_is_admin() to anon, authenticated;
create or replace function public.nexora_create_profile()
returns trigger language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.nexora_profiles(id,display_name)
  values(new.id,coalesce(nullif(new.raw_user_meta_data->>'display_name',''),'مستخدم جديد'))
  on conflict(id) do nothing;
  return new;
end;
$;
revoke all on function public.nexora_create_profile() from public, anon, authenticated;

drop trigger if exists nexora_on_auth_user_created on auth.users;
create trigger nexora_on_auth_user_created after insert on auth.users
for each row execute function public.nexora_create_profile();

alter table public.nexora_profiles enable row level security;
alter table public.nexora_categories enable row level security;
alter table public.nexora_apps enable row level security;
alter table public.nexora_reviews enable row level security;
alter table public.nexora_reports enable row level security;
alter table public.nexora_admin_logs enable row level security;

create policy "nexora profile read self or admin" on public.nexora_profiles for select to authenticated
using (id=(select auth.uid()) or (select private.nexora_is_admin()));
create policy "nexora profile update self" on public.nexora_profiles for update to authenticated
using (id=(select auth.uid()) and role='developer')
with check (id=(select auth.uid()) and role='developer');

create policy "nexora categories public read" on public.nexora_categories for select to anon,authenticated using (active or (select private.nexora_is_admin()));
create policy "nexora categories admin manage" on public.nexora_categories for all to authenticated
using ((select private.nexora_is_admin())) with check ((select private.nexora_is_admin()));

create policy "nexora published apps public read" on public.nexora_apps for select to anon,authenticated
using (status='published' or owner_id=(select auth.uid()) or (select private.nexora_is_admin()));
create policy "nexora developers submit apps" on public.nexora_apps for insert to authenticated
with check (owner_id=(select auth.uid()) and status='pending');
create policy "nexora developers edit pending apps" on public.nexora_apps for update to authenticated
using (owner_id=(select auth.uid()) and status in ('pending','rejected'))
with check (owner_id=(select auth.uid()) and status='pending');
create policy "nexora admins manage apps" on public.nexora_apps for all to authenticated
using ((select private.nexora_is_admin())) with check ((select private.nexora_is_admin()));

create policy "nexora reviews public read" on public.nexora_reviews for select to anon,authenticated using (true);
create policy "nexora users add own review" on public.nexora_reviews for insert to authenticated
with check (user_id=(select auth.uid()));
create policy "nexora users edit own review" on public.nexora_reviews for update to authenticated
using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()));
create policy "nexora users delete own review" on public.nexora_reviews for delete to authenticated
using (user_id=(select auth.uid()));
create policy "nexora admins manage reviews" on public.nexora_reviews for all to authenticated
using ((select private.nexora_is_admin())) with check ((select private.nexora_is_admin()));

create policy "nexora reports create" on public.nexora_reports for insert to authenticated
with check (reporter_id=(select auth.uid()));
create policy "nexora reports reporter or admin read" on public.nexora_reports for select to authenticated
using (reporter_id=(select auth.uid()) or (select private.nexora_is_admin()));
create policy "nexora admins manage reports" on public.nexora_reports for update to authenticated
using ((select private.nexora_is_admin())) with check ((select private.nexora_is_admin()));

create policy "nexora admin logs admin read" on public.nexora_admin_logs for select to authenticated
using ((select private.nexora_is_admin()));
create policy "nexora admin logs admin insert" on public.nexora_admin_logs for insert to authenticated
with check ((select private.nexora_is_admin()));

grant select on public.nexora_categories,public.nexora_apps,public.nexora_reviews to anon,authenticated;
grant insert,update,delete on public.nexora_reviews to authenticated;
grant select,insert,update,delete on public.nexora_profiles,public.nexora_reports,public.nexora_admin_logs to authenticated;
grant insert,update,delete on public.nexora_categories,public.nexora_apps to authenticated;
