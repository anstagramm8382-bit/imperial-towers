-- Consolidate identical indexes and split public/authenticated read policies.
drop index if exists public.nexora_reviews_app_user_uidx;

drop policy if exists nexora_apps_public_read on public.nexora_apps;
drop policy if exists nexora_apps_admin_read on public.nexora_apps;
create policy nexora_apps_anon_read on public.nexora_apps
  for select to anon using (is_published = true);
create policy nexora_apps_authenticated_read on public.nexora_apps
  for select to authenticated
  using (is_published = true or owner_id = (select auth.uid()) or (select nexora_private.is_admin()));

drop policy if exists nexora_versions_read on public.nexora_app_versions;
drop policy if exists nexora_versions_admin_read on public.nexora_app_versions;
create policy nexora_versions_anon_read on public.nexora_app_versions
  for select to anon using (status = 'approved');
create policy nexora_versions_authenticated_read on public.nexora_app_versions
  for select to authenticated
  using (
    status = 'approved'
    or exists (select 1 from public.nexora_apps a where a.id = app_id and a.owner_id = (select auth.uid()))
    or (select nexora_private.is_admin())
  );

drop policy if exists nexora_categories_read on public.nexora_categories;
drop policy if exists nexora_categories_admin_read on public.nexora_categories;
create policy nexora_categories_anon_read on public.nexora_categories
  for select to anon using (active = true);
create policy nexora_categories_authenticated_read on public.nexora_categories
  for select to authenticated using (active = true or (select nexora_private.is_admin()));

notify pgrst, 'reload schema';
