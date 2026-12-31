create table public.employee_request_types (
  id uuid primary key default gen_random_uuid(),
  request_key text not null unique check (request_key ~ '^[a-z0-9_]{2,48}$'),
  label text not null,
  category text not null check (category in ('attendance', 'leave', 'duty')),
  leave_type text,
  description text,
  requires_date_range boolean not null default false,
  is_active boolean not null default true,
  display_order integer not null default 0,
  created_at timestamptz not null default now(),
  check ((category = 'leave' and leave_type is not null) or category <> 'leave')
);

create table public.employee_status_requests (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete restrict,
  unit_id uuid not null references public.units(id) on delete restrict,
  request_type text not null references public.employee_request_types(request_key),
  from_date date not null,
  to_date date not null,
  remark text not null default '',
  review_status text not null default 'requested' check (review_status in ('requested','approved','rejected','cancelled')),
  reviewed_by_label text,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (to_date >= from_date),
  check (char_length(remark) <= 1000)
);
create index employee_status_requests_unit_idx on public.employee_status_requests(unit_id, review_status, from_date);
create index employee_status_requests_employee_idx on public.employee_status_requests(employee_id, created_at desc);

alter table public.employee_request_types enable row level security;
alter table public.employee_status_requests enable row level security;
revoke all on public.employee_request_types, public.employee_status_requests from public, anon, authenticated;
grant all on public.employee_request_types, public.employee_status_requests to service_role;

insert into public.employee_request_types(request_key,label,category,leave_type,description,requires_date_range,display_order) values
 ('present','Mark Present','attendance',null,'Record attendance for today.',false,1),
 ('late_intimation','Intimation for Late Arrival','attendance',null,'Notify the unit of a late arrival today.',false,2),
 ('casual_leave','Casual Leave (CL)','leave','CL','Request casual leave.',true,10),
 ('earned_leave','Earned Leave (EL)','leave','EL','Request earned leave.',true,11),
 ('restricted_holiday','Restricted Holiday (RH)','leave','RH','Request a restricted holiday.',true,12),
 ('half_pay_leave','Half Pay Leave (HPL)','leave','HPL','Request half-pay leave.',true,13),
 ('commuted_leave','Commuted Leave','leave','Commuted Leave','Request commuted leave.',true,14),
 ('leave_not_due','Leave Not Due','leave','Leave Not Due',null,true,15),
 ('extraordinary_leave','Extraordinary Leave (EOL)','leave','EOL','Request extraordinary leave.',true,16),
 ('medical_leave','Sick / Medical Leave','leave','Medical Leave','Request medical leave. Required documents depend on applicable rules.',true,17),
 ('hospital_leave','Hospital Leave','leave','Hospital Leave',null,true,18),
 ('quarantine_leave','Quarantine Leave','leave','Quarantine Leave',null,true,19),
 ('maternity_leave','Maternity Leave','leave','Maternity Leave',null,true,20),
 ('paternity_leave','Paternity Leave','leave','Paternity Leave',null,true,21),
 ('child_care_leave','Child Care Leave (CCL)','leave','CCL',null,true,22),
 ('special_casual_leave','Special Casual Leave','leave','Special Casual Leave',null,true,23),
 ('study_leave','Study Leave','leave','Study Leave',null,true,24),
 ('child_adoption_leave','Child Adoption Leave','leave','Child Adoption Leave',null,true,25),
 ('work_injury_leave','Work Related Illness / Injury Leave','leave','Work Related Illness and Injury Leave',null,true,26),
 ('on_search','Search Operation','duty',null,'Report a search operation assignment.',true,30),
 ('on_training','Training','duty',null,'Report a training assignment.',true,31),
 ('on_tour','Official Tour','duty',null,'Report an official tour.',true,32),
 ('court_duty','Court Duty','duty',null,'Report court attendance or duty.',true,33),
 ('official_duty','Other Official Duty','duty',null,'Report another official duty.',true,34)
on conflict (request_key) do update set label=excluded.label, category=excluded.category, leave_type=excluded.leave_type,
 description=excluded.description, requires_date_range=excluded.requires_date_range, display_order=excluded.display_order;

update public.rule_profiles set available_leave_types=array[
 'CL','EL','RH','HPL','Commuted Leave','Leave Not Due','EOL','Medical Leave','Hospital Leave','Quarantine Leave',
 'Maternity Leave','Paternity Leave','CCL','Special Casual Leave','Study Leave','Child Adoption Leave','Work Related Illness and Injury Leave','Other'
] where name='Synthetic demo profile' and source_reference like 'Demo defaults%';

alter table public.leave_records add column if not exists employee_remark text;
alter table public.leave_records add constraint leave_records_employee_remark_length check (employee_remark is null or char_length(employee_remark) <= 1000);
