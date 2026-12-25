-- Store the verified auth email on the private store profile so the admin user list can search and display it.
alter table public.nexora_profiles
  add column if not exists email text;

update public.nexora_profiles p
set email = lower(u.email)
from auth.users u
where u.id = p.id
  and p.email is distinct from lower(u.email);

create index if not exists nexora_profiles_email_idx
  on public.nexora_profiles (lower(email));

notify pgrst, 'reload schema';
