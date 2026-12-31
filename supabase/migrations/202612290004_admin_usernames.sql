-- Admins sign in with a unique username and password. Supabase Auth still
-- verifies the password; this private table maps usernames to Auth users.
create table public.admin_login_names (
  username text primary key check (username = lower(username) and username ~ '^[a-z0-9._-]{3,32}$'),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admin_login_names enable row level security;
revoke all on public.admin_login_names from public, anon, authenticated;
grant all on public.admin_login_names to service_role;
