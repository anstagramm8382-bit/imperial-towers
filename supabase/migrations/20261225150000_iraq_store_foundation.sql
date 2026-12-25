-- IRAQ STORE foundational schema.
-- Creates only nexora_* tables required by api/index.js. No WASL or unrelated objects are touched.
create extension if not exists pgcrypto;

create table if not exists public.nexora_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'مستخدم جديد',
  role text not null default 'user',
  created_at timestamptz not null default now()
);

create table if not exists public.nexora_categories (
  id text primary key,
  name text not null,
  icon text not null default '✦',
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.nexora_apps (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.nexora_profiles(id) on delete cascade,
  name text not null,
  developer text not null default '',
  description text not null default '',
  category text not null default 'apps',
  package_name text,
  version text not null default '1.0',
  icon_url text,
  status text not null default 'pending',
  downloads bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.nexora_reviews (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references public.nexora_apps(id) on delete cascade,
  user_id uuid not null references public.nexora_profiles(id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  body text not null default '',
  created_at timestamptz not null default now(),
  constraint nexora_reviews_app_user_unique unique (app_id,user_id)
);

create table if not exists public.nexora_reports (
  id bigint generated always as identity primary key,
  app_id uuid not null references public.nexora_apps(id) on delete cascade,
  reporter_id uuid not null references public.nexora_profiles(id) on delete cascade,
  reason text not null,
  status text not null default 'open',
  created_at timestamptz not null default now()
);

create index if not exists nexora_apps_owner_idx on public.nexora_apps(owner_id);
create index if not exists nexora_apps_status_created_idx on public.nexora_apps(status,created_at desc);
create index if not exists nexora_reviews_app_idx on public.nexora_reviews(app_id);
create index if not exists nexora_reports_app_idx on public.nexora_reports(app_id);

alter table public.nexora_profiles enable row level security;
alter table public.nexora_categories enable row level security;
alter table public.nexora_apps enable row level security;
alter table public.nexora_reviews enable row level security;
alter table public.nexora_reports enable row level security;

insert into public.nexora_categories(id,name,icon,sort_order) values
 ('apps','تطبيقات','📱',1),
 ('games','ألعاب','🎮',2),
 ('tools','أدوات','🧰',3),
 ('social','تواصل اجتماعي','💬',4),
 ('education','تعليم','📚',5)
on conflict (id) do nothing;

grant usage on schema public to anon, authenticated, service_role;
grant all on public.nexora_profiles, public.nexora_categories, public.nexora_apps,
  public.nexora_reviews, public.nexora_reports to service_role;
grant usage, select on all sequences in schema public to service_role;
