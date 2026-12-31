-- Replace Supabase Auth user IDs with app-managed usernames and password verifiers.
alter table public.admin_login_names
  add column password_salt text,
  add column password_hash text,
  add column password_changed_at timestamptz;

alter table public.admin_unit_access add column username text;
update public.admin_unit_access a
set username=n.username
from public.admin_login_names n
where n.user_id=a.user_id;

alter table public.admin_unit_access alter column username set not null;
alter table public.admin_unit_access drop constraint admin_unit_access_pkey;
alter table public.admin_unit_access add constraint admin_unit_access_pkey primary key(username,unit_id);
alter table public.admin_unit_access add constraint admin_unit_access_username_fkey
  foreign key(username) references public.admin_login_names(username) on delete cascade;
drop policy if exists admin_reads_own_unit_assignments on public.admin_unit_access;
revoke all on public.admin_unit_access from public, anon, authenticated;
grant all on public.admin_unit_access to service_role;
alter table public.admin_unit_access drop column user_id;
alter table public.admin_login_names drop column user_id;

create table public.admin_sessions (
  token_hash text primary key check(token_hash ~ '^[0-9a-f]{64}$'),
  username text not null references public.admin_login_names(username) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index admin_sessions_username_idx on public.admin_sessions(username,expires_at desc);
alter table public.admin_sessions enable row level security;
revoke all on public.admin_sessions from public, anon, authenticated;
grant all on public.admin_sessions to service_role;
