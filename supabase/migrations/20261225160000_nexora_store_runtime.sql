-- NEXORA STORE runtime schema extension.
-- Additive only: keeps existing nexora_* rows and does not touch WASL or other app tables.

alter table public.nexora_profiles
  add column if not exists status text not null default 'active',
  add column if not exists permissions jsonb not null default '[]'::jsonb;

alter table public.nexora_profiles drop constraint if exists nexora_profiles_role_check;
alter table public.nexora_profiles
  add constraint nexora_profiles_role_check
  check (role in ('user','developer','moderator','admin','super_admin'));

alter table public.nexora_apps
  add column if not exists developer_name text not null default '',
  add column if not exists summary text not null default '',
  add column if not exists category_id text,
  add column if not exists is_published boolean not null default false,
  add column if not exists is_featured boolean not null default false,
  add column if not exists download_count bigint not null default 0,
  add column if not exists screenshots jsonb not null default '[]'::jsonb;

update public.nexora_apps
set developer_name = coalesce(nullif(developer_name,''), developer, ''),
    summary = coalesce(nullif(summary,''), left(description,180), ''),
    category_id = coalesce(category_id, category),
    is_published = (status = 'published'),
    download_count = greatest(download_count, downloads)
where true;

alter table public.nexora_apps
  add constraint nexora_apps_category_id_fkey
  foreign key (category_id) references public.nexora_categories(id) on delete set null;

create table if not exists public.nexora_app_versions (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references public.nexora_apps(id) on delete cascade,
  version_name text not null default '1.0',
  version_code integer not null default 1,
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  min_sdk integer not null default 0 check (min_sdk >= 0),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  object_key text not null,
  sha256 text not null,
  review_note text,
  reviewed_by uuid references public.nexora_profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.nexora_settings (
  key text primary key,
  value jsonb not null default 'null'::jsonb,
  updated_at timestamptz not null default now()
);

insert into public.nexora_settings(key,value) values
 ('store_name','"NEXORA STORE"'::jsonb),
 ('primary_color','"#0A84FF"'::jsonb),
 ('home_notice','""'::jsonb),
 ('maintenance','false'::jsonb)
on conflict (key) do nothing;

create table if not exists public.nexora_audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references public.nexora_profiles(id) on delete set null,
  actor_name text not null default '',
  action text not null,
  target text not null default '',
  changes jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);

create table if not exists public.nexora_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.nexora_profiles(id) on delete cascade,
  message text not null,
  at timestamptz not null default now(),
  read_at timestamptz
);

create table if not exists public.nexora_ratings (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references public.nexora_apps(id) on delete cascade,
  user_id uuid not null references public.nexora_profiles(id) on delete cascade,
  stars integer not null check (stars between 1 and 5),
  comment text not null default '' check (char_length(comment) <= 2000),
  created_at timestamptz not null default now(),
  unique(app_id,user_id)
);

alter table public.nexora_reports
  add column if not exists details text not null default '',
  add column if not exists reporter_email text not null default '',
  add column if not exists decision text,
  add column if not exists decided_by uuid references public.nexora_profiles(id) on delete set null;

create table if not exists public.nexora_download_events (
  id bigint generated always as identity primary key,
  app_id uuid not null references public.nexora_apps(id) on delete cascade,
  version_id uuid references public.nexora_app_versions(id) on delete set null,
  ip_hash text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists nexora_app_versions_app_status_idx on public.nexora_app_versions(app_id,status,version_code desc);
create index if not exists nexora_download_events_created_idx on public.nexora_download_events(created_at desc);
create index if not exists nexora_download_events_app_idx on public.nexora_download_events(app_id);

create schema if not exists nexora_private;
revoke all on schema nexora_private from public, anon, authenticated;
grant usage on schema nexora_private to authenticated;

create or replace function nexora_private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.nexora_profiles p
    where p.id = (select auth.uid())
      and p.status = 'active'
      and p.role in ('super_admin','admin','moderator')
  );
$$;
revoke all on function nexora_private.is_admin() from public, anon;
grant execute on function nexora_private.is_admin() to authenticated;

create or replace function nexora_private.handle_new_nexora_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.nexora_profiles(id,display_name,role,status)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'display_name',''), split_part(coalesce(new.email,''),'@',1), 'مستخدم جديد'),
    'user',
    'active'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
revoke all on function nexora_private.handle_new_nexora_user() from public, anon, authenticated;

drop trigger if exists on_nexora_auth_user_created on auth.users;
create trigger on_nexora_auth_user_created
after insert on auth.users
for each row execute function nexora_private.handle_new_nexora_user();

alter table public.nexora_profiles enable row level security;
alter table public.nexora_apps enable row level security;
alter table public.nexora_categories enable row level security;
alter table public.nexora_app_versions enable row level security;
alter table public.nexora_settings enable row level security;
alter table public.nexora_audit_log enable row level security;
alter table public.nexora_notifications enable row level security;
alter table public.nexora_ratings enable row level security;
alter table public.nexora_reports enable row level security;
alter table public.nexora_download_events enable row level security;

drop policy if exists nexora_profiles_read on public.nexora_profiles;
create policy nexora_profiles_read on public.nexora_profiles for select to authenticated
using (id = (select auth.uid()) or (select nexora_private.is_admin()));
drop policy if exists nexora_profiles_update on public.nexora_profiles;
create policy nexora_profiles_update on public.nexora_profiles for update to authenticated
using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy if exists nexora_apps_public_read on public.nexora_apps;
create policy nexora_apps_public_read on public.nexora_apps for select to anon, authenticated
using (is_published = true or owner_id = (select auth.uid()) or (select nexora_private.is_admin()));
drop policy if exists nexora_categories_read on public.nexora_categories;
create policy nexora_categories_read on public.nexora_categories for select to anon, authenticated using (active = true or (select nexora_private.is_admin()));
drop policy if exists nexora_versions_read on public.nexora_app_versions;
create policy nexora_versions_read on public.nexora_app_versions for select to anon, authenticated
using (status = 'approved' or exists (select 1 from public.nexora_apps a where a.id=app_id and a.owner_id=(select auth.uid())) or (select nexora_private.is_admin()));
drop policy if exists nexora_settings_read on public.nexora_settings;
create policy nexora_settings_read on public.nexora_settings for select to anon, authenticated using (true);
drop policy if exists nexora_audit_read on public.nexora_audit_log;
create policy nexora_audit_read on public.nexora_audit_log for select to authenticated
using (actor_id=(select auth.uid()) or (select nexora_private.is_admin()));
drop policy if exists nexora_notifications_read on public.nexora_notifications;
create policy nexora_notifications_read on public.nexora_notifications for select to authenticated
using (user_id=(select auth.uid()) or (select nexora_private.is_admin()));
drop policy if exists nexora_ratings_read on public.nexora_ratings;
create policy nexora_ratings_read on public.nexora_ratings for select to anon, authenticated using (true);
drop policy if exists nexora_ratings_insert on public.nexora_ratings;
create policy nexora_ratings_insert on public.nexora_ratings for insert to authenticated
with check (user_id=(select auth.uid()));
drop policy if exists nexora_ratings_update on public.nexora_ratings;
create policy nexora_ratings_update on public.nexora_ratings for update to authenticated
using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()));
drop policy if exists nexora_reports_read on public.nexora_reports;
create policy nexora_reports_read on public.nexora_reports for select to authenticated using ((select nexora_private.is_admin()));
drop policy if exists nexora_downloads_read on public.nexora_download_events;
create policy nexora_downloads_read on public.nexora_download_events for select to authenticated using ((select nexora_private.is_admin()));

grant select on public.nexora_apps,public.nexora_categories,public.nexora_app_versions,public.nexora_settings,public.nexora_ratings to anon,authenticated;
grant select,update on public.nexora_profiles to authenticated;
grant select on public.nexora_audit_log,public.nexora_notifications,public.nexora_reports,public.nexora_download_events to authenticated;
grant insert,update on public.nexora_ratings to authenticated;
grant insert on public.nexora_reports to authenticated;
