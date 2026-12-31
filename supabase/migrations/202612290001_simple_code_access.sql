create extension if not exists pgcrypto;

create table public.units (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  timezone text not null default 'Asia/Kolkata',
  report_title text not null default 'Attendance NETRA -TAFSU MUMBAI',
  report_footer text not null default E'Regards,\nNETRA - TAFSU Mumbai',
  report_phrases jsonb not null default '{"present":"present","late_intimation":"intimation for late arrival","on_approved_leave":"on leave","on_leave_till":"on leave till {date}","official_duty":"official duty","holiday":"holiday"}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.employees (
  id uuid primary key default gen_random_uuid(),
  employee_code text not null unique check(employee_code=upper(trim(employee_code))),
  employee_code_hash text not null unique check(employee_code_hash ~ '^[0-9a-f]{64}$'),
  full_name text not null,
  designation text not null,
  unit_id uuid not null references public.units(id) on delete restrict,
  is_active boolean not null default true,
  display_order integer not null default 0,
  employee_category text not null default 'Demo category',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index employees_unit_order_idx on public.employees(unit_id,display_order);

create table public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete restrict,
  unit_id uuid not null references public.units(id) on delete restrict,
  attendance_date date not null,
  session_key text not null default 'default',
  status text not null check(status in ('present','late_intimation','on_approved_leave','pending_review','official_duty','holiday')),
  source text not null check(source in ('self_reported','admin_entered')),
  entered_at timestamptz not null default now(),
  entered_by_label text not null,
  intimation_at timestamptz,
  actual_arrival_time time,
  note text,
  correction_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(employee_id,attendance_date,session_key),
  check(source<>'admin_entered' or nullif(trim(correction_reason),'') is not null),
  check(status<>'late_intimation' or intimation_at is not null)
);
create index attendance_unit_date_idx on public.attendance_records(unit_id,attendance_date);

create table public.leave_records (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete restrict,
  unit_id uuid not null references public.units(id) on delete restrict,
  leave_type text not null,
  from_date date not null,
  to_date date not null,
  partial_day jsonb,
  status text not null default 'requested' check(status in ('requested','sanctioned','rejected','cancelled','taken')),
  authority_reference text,
  internal_note text,
  entered_by_label text not null default 'Admin',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check(to_date>=from_date)
);
create index leave_employee_date_idx on public.leave_records(employee_id,from_date,to_date);
create index leave_unit_status_idx on public.leave_records(unit_id,status);

create table public.leave_balance_snapshots (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete restrict,
  unit_id uuid not null references public.units(id) on delete restrict,
  leave_type text not null,
  available_balance numeric(8,2) not null check(available_balance>=0),
  as_of_date date not null,
  source_name text not null,
  imported_at timestamptz not null default now()
);
create index balance_employee_date_idx on public.leave_balance_snapshots(employee_id,as_of_date desc);

create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.units(id) on delete restrict,
  actor_label text not null,
  action text not null,
  record_type text not null,
  record_id uuid not null,
  old_value jsonb,
  new_value jsonb,
  reason text,
  created_at timestamptz not null default now()
);
create index audit_unit_created_idx on public.audit_log(unit_id,created_at desc);

-- Persistent fixed-window throttling. Only Edge Functions may invoke its RPC.
create table public.access_rate_windows (
  key_hash text primary key check(key_hash ~ '^[0-9a-f]{64}$'),
  attempts integer not null,
  window_started_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create table public.rule_profiles (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.units(id) on delete cascade,
  name text not null,
  employee_category text not null,
  effective_from date not null,
  effective_to date,
  available_leave_types text[] not null default array['CL','EL','RH','HPL','Commuted Leave','EOL','Other'],
  half_day_allowed boolean not null default false,
  sanction_reference_required boolean not null default false,
  working_days smallint[] not null default array[1,2,3,4,5]::smallint[],
  late_review_minutes integer check(late_review_minutes is null or late_review_minutes>=0),
  review_handling text,
  source_reference text not null,
  created_by_label text not null default 'Admin',
  created_at timestamptz not null default now(),
  check(effective_to is null or effective_to>=effective_from)
);
create index rules_unit_effective_idx on public.rule_profiles(unit_id,employee_category,effective_from desc);

-- Every table is closed to browser roles. There are deliberately no anon/authenticated policies.
alter table public.units enable row level security;
alter table public.employees enable row level security;
alter table public.attendance_records enable row level security;
alter table public.leave_records enable row level security;
alter table public.leave_balance_snapshots enable row level security;
alter table public.audit_log enable row level security;
alter table public.access_rate_windows enable row level security;
alter table public.rule_profiles enable row level security;
revoke all on all tables in schema public from anon,authenticated;
revoke all on all sequences in schema public from anon,authenticated;

create or replace function public.consume_access_attempt(p_key_hash text,p_limit integer,p_window_seconds integer)
returns boolean language plpgsql security definer set search_path=public as $$
declare current_attempts integer; started timestamptz; allowed boolean;
begin
 if p_key_hash !~ '^[0-9a-f]{64}$' or p_limit<1 or p_window_seconds<1 then raise exception 'Invalid rate limit parameters'; end if;
 insert into public.access_rate_windows(key_hash,attempts,window_started_at,updated_at)
 values(p_key_hash,1,now(),now())
 on conflict(key_hash) do update set
  attempts=case when public.access_rate_windows.window_started_at<=now()-make_interval(secs=>p_window_seconds) then 1 else public.access_rate_windows.attempts+1 end,
  window_started_at=case when public.access_rate_windows.window_started_at<=now()-make_interval(secs=>p_window_seconds) then now() else public.access_rate_windows.window_started_at end,
  updated_at=now()
 returning attempts,window_started_at into current_attempts,started;
 allowed=current_attempts<=p_limit;
 return allowed;
end $$;
revoke all on function public.consume_access_attempt(text,integer,integer) from public,anon,authenticated;
grant execute on function public.consume_access_attempt(text,integer,integer) to service_role;

create or replace function public.admin_mark_attendance(p_unit uuid,p_date date,p_employee_ids uuid[],p_status text,p_reason text)
returns integer language plpgsql security definer set search_path=public as $$
declare emp uuid; old_row public.attendance_records%rowtype; new_id uuid; n integer:=0; expected integer;
begin
 if p_status not in ('present','late_intimation') then raise exception 'Unsupported attendance status'; end if;
 if nullif(trim(p_reason),'') is null then raise exception 'Admin entry or correction needs a reason'; end if;
 if coalesce(cardinality(p_employee_ids),0)=0 then raise exception 'Select at least one employee'; end if;
 select count(distinct e.id) into expected from unnest(p_employee_ids) x join public.employees e on e.id=x and e.unit_id=p_unit and e.is_active;
 if expected<>(select count(distinct x) from unnest(p_employee_ids) x) then raise exception 'One or more employees are inactive or outside this unit'; end if;
 foreach emp in array p_employee_ids loop
  select * into old_row from public.attendance_records where employee_id=emp and attendance_date=p_date and session_key='default' for update;
  if found then
   update public.attendance_records set status=p_status,source='admin_entered',entered_at=now(),entered_by_label='Admin',intimation_at=case when p_status='late_intimation' then now() else null end,correction_reason=trim(p_reason),updated_at=now() where id=old_row.id returning id into new_id;
   insert into public.audit_log(unit_id,actor_label,action,record_type,record_id,old_value,new_value,reason) values(p_unit,'Admin','correct', 'attendance_records',new_id,to_jsonb(old_row),(select to_jsonb(a) from public.attendance_records a where a.id=new_id),trim(p_reason));
  else
   insert into public.attendance_records(employee_id,unit_id,attendance_date,status,source,entered_by_label,intimation_at,correction_reason) values(emp,p_unit,p_date,p_status,'admin_entered','Admin',case when p_status='late_intimation' then now() else null end,trim(p_reason)) returning id into new_id;
   insert into public.audit_log(unit_id,actor_label,action,record_type,record_id,new_value,reason) values(p_unit,'Admin','insert','attendance_records',new_id,(select to_jsonb(a) from public.attendance_records a where a.id=new_id),trim(p_reason));
  end if;
  n:=n+1;
 end loop;
 return n;
end $$;
revoke all on function public.admin_mark_attendance(uuid,date,uuid[],text,text) from public,anon,authenticated;
grant execute on function public.admin_mark_attendance(uuid,date,uuid[],text,text) to service_role;

create or replace function public.admin_save_leave(p_unit uuid,p_leave_id uuid,p_employee uuid,p_type text,p_from date,p_to date,p_partial jsonb,p_status text,p_reference text,p_note text)
returns uuid language plpgsql security definer set search_path=public as $$
declare rid uuid; old_row jsonb; new_row jsonb;
begin
 if p_to<p_from then raise exception 'End date cannot be before start date'; end if;
 if p_status not in ('requested','sanctioned','rejected','cancelled','taken') then raise exception 'Invalid leave status'; end if;
 if not exists(select 1 from public.employees where id=p_employee and unit_id=p_unit and is_active) then raise exception 'Employee is inactive or outside this unit'; end if;
 if p_leave_id is null then
  insert into public.leave_records(employee_id,unit_id,leave_type,from_date,to_date,partial_day,status,authority_reference,internal_note) values(p_employee,p_unit,p_type,p_from,p_to,p_partial,p_status,nullif(trim(p_reference),''),nullif(trim(p_note),'')) returning id into rid;
  select to_jsonb(l) into new_row from public.leave_records l where id=rid;
  insert into public.audit_log(unit_id,actor_label,action,record_type,record_id,new_value,reason) values(p_unit,'Admin','insert','leave_records',rid,new_row,nullif(trim(p_note),''));
 else
  select to_jsonb(l) into old_row from public.leave_records l where id=p_leave_id and unit_id=p_unit;
  if old_row is null then raise exception 'Leave record not found for this unit'; end if;
  update public.leave_records set employee_id=p_employee,leave_type=p_type,from_date=p_from,to_date=p_to,partial_day=p_partial,status=p_status,authority_reference=nullif(trim(p_reference),''),internal_note=nullif(trim(p_note),''),updated_at=now() where id=p_leave_id returning id into rid;
  select to_jsonb(l) into new_row from public.leave_records l where id=rid;
  insert into public.audit_log(unit_id,actor_label,action,record_type,record_id,old_value,new_value,reason) values(p_unit,'Admin','update','leave_records',rid,old_row,new_row,nullif(trim(p_note),''));
 end if;
 return rid;
end $$;
revoke all on function public.admin_save_leave(uuid,uuid,uuid,text,date,date,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function public.admin_save_leave(uuid,uuid,uuid,text,date,date,jsonb,text,text,text) to service_role;

create or replace function public.admin_save_report_template(p_unit uuid,p_title text,p_footer text,p_phrases jsonb)
returns void language plpgsql security definer set search_path=public as $$
declare oldrow jsonb; newrow jsonb;
begin
 if nullif(trim(p_title),'') is null or nullif(trim(p_footer),'') is null then raise exception 'Report title and footer are required'; end if;
 select to_jsonb(u) into oldrow from public.units u where id=p_unit;
 if oldrow is null then raise exception 'Unit not found'; end if;
 update public.units set report_title=trim(p_title),report_footer=p_footer,report_phrases=coalesce(p_phrases,report_phrases) where id=p_unit;
 select to_jsonb(u) into newrow from public.units u where id=p_unit;
 insert into public.audit_log(unit_id,actor_label,action,record_type,record_id,old_value,new_value) values(p_unit,'Admin','update','units',p_unit,oldrow,newrow);
end $$;
revoke all on function public.admin_save_report_template(uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.admin_save_report_template(uuid,text,text,jsonb) to service_role;

-- One synthetic unit, codes are stored as SHA-256 hashes. No production codes or people.
insert into public.units(id,name) values('10000000-0000-4000-8000-000000000001','NETRA - TAFSU Mumbai');
insert into public.employees(id,employee_code,employee_code_hash,full_name,designation,unit_id,display_order,employee_category) values
 ('20000000-0000-4000-8000-000000000001','DEMO001',encode(digest('DEMO001','sha256'),'hex'),'Employee 001','SSA','10000000-0000-4000-8000-000000000001',1,'Demo category'),
 ('20000000-0000-4000-8000-000000000002','DEMO002',encode(digest('DEMO002','sha256'),'hex'),'Employee 002','AP','10000000-0000-4000-8000-000000000001',2,'Demo category'),
 ('20000000-0000-4000-8000-000000000003','DEMO003',encode(digest('DEMO003','sha256'),'hex'),'Employee 003','AP','10000000-0000-4000-8000-000000000001',3,'Demo category'),
 ('20000000-0000-4000-8000-000000000004','DEMO004',encode(digest('DEMO004','sha256'),'hex'),'Employee 004','SI','10000000-0000-4000-8000-000000000001',4,'Demo category'),
 ('20000000-0000-4000-8000-000000000005','DEMO005',encode(digest('DEMO005','sha256'),'hex'),'Employee 005','HC','10000000-0000-4000-8000-000000000001',5,'Demo category'),
 ('20000000-0000-4000-8000-000000000006','DEMO006',encode(digest('DEMO006','sha256'),'hex'),'Employee 006','CT','10000000-0000-4000-8000-000000000001',6,'Demo category'),
 ('20000000-0000-4000-8000-000000000007','DEMO007',encode(digest('DEMO007','sha256'),'hex'),'Employee 007','Digital Forensic Expert','10000000-0000-4000-8000-000000000001',7,'Demo category');
insert into public.attendance_records(employee_id,unit_id,attendance_date,status,source,entered_by_label,intimation_at)
values('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',((now() at time zone 'Asia/Kolkata')::date-1),'present','self_reported','Employee 001',null),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001',((now() at time zone 'Asia/Kolkata')::date-1),'late_intimation','self_reported','Employee 002',now());
insert into public.leave_records(employee_id,unit_id,leave_type,from_date,to_date,status,authority_reference,internal_note)
values('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000001','EL',((now() at time zone 'Asia/Kolkata')::date),((now() at time zone 'Asia/Kolkata')::date+2),'sanctioned','DEMO-ORDER-001','Synthetic demo leave');
insert into public.leave_records(employee_id,unit_id,leave_type,from_date,to_date,status,internal_note)
values('20000000-0000-4000-8000-000000000006','10000000-0000-4000-8000-000000000001','CL',((now() at time zone 'Asia/Kolkata')::date),((now() at time zone 'Asia/Kolkata')::date),'requested','Synthetic pending request');
insert into public.rule_profiles(unit_id,name,employee_category,effective_from,available_leave_types,half_day_allowed,source_reference)
values('10000000-0000-4000-8000-000000000001','Synthetic demo profile','Demo category','2026-01-01',array['CL','EL','RH','HPL','Commuted Leave','EOL','Other'],true,'Demo defaults — confirm applicable rules with the department');
