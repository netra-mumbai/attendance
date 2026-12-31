-- Supabase Auth based Admin access. Create users only in the Supabase dashboard,
-- then assign the first Admin with the owner-only SQL shown in README.md.
create table public.admin_unit_access (
  user_id uuid not null references auth.users(id) on delete cascade,
  unit_id uuid not null references public.units(id) on delete cascade,
  role text not null default 'admin' check (role = 'admin'),
  created_at timestamptz not null default now(),
  primary key(user_id, unit_id)
);
alter table public.admin_unit_access enable row level security;
revoke all on public.admin_unit_access from anon, authenticated;
grant select on public.admin_unit_access to authenticated;
create policy admin_reads_own_unit_assignments on public.admin_unit_access
  for select to authenticated using (user_id = auth.uid());

grant all on public.admin_unit_access to service_role;

create or replace function public.admin_mark_attendance_auth(p_unit uuid,p_date date,p_employee_ids uuid[],p_status text,p_reason text,p_actor text)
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
   update public.attendance_records set status=p_status,source='admin_entered',entered_at=now(),entered_by_label=p_actor,intimation_at=case when p_status='late_intimation' then now() else null end,correction_reason=trim(p_reason),updated_at=now() where id=old_row.id returning id into new_id;
   insert into public.audit_log(unit_id,actor_label,action,record_type,record_id,old_value,new_value,reason) values(p_unit,p_actor,'correct','attendance_records',new_id,to_jsonb(old_row),(select to_jsonb(a) from public.attendance_records a where a.id=new_id),trim(p_reason));
  else
   insert into public.attendance_records(employee_id,unit_id,attendance_date,status,source,entered_by_label,intimation_at,correction_reason) values(emp,p_unit,p_date,p_status,'admin_entered',p_actor,case when p_status='late_intimation' then now() else null end,trim(p_reason)) returning id into new_id;
   insert into public.audit_log(unit_id,actor_label,action,record_type,record_id,new_value,reason) values(p_unit,p_actor,'insert','attendance_records',new_id,(select to_jsonb(a) from public.attendance_records a where a.id=new_id),trim(p_reason));
  end if;
  n:=n+1;
 end loop;
 return n;
end $$;
revoke all on function public.admin_mark_attendance_auth(uuid,date,uuid[],text,text,text) from public,anon,authenticated;
grant execute on function public.admin_mark_attendance_auth(uuid,date,uuid[],text,text,text) to service_role;

create or replace function public.admin_save_leave_auth(p_unit uuid,p_leave_id uuid,p_employee uuid,p_type text,p_from date,p_to date,p_partial jsonb,p_status text,p_reference text,p_note text,p_actor text)
returns uuid language plpgsql security definer set search_path=public as $$
declare rid uuid; old_row jsonb; new_row jsonb;
begin
 if p_to<p_from then raise exception 'End date cannot be before start date'; end if;
 if p_status not in ('requested','sanctioned','rejected','cancelled','taken') then raise exception 'Invalid leave status'; end if;
 if not exists(select 1 from public.employees where id=p_employee and unit_id=p_unit and is_active) then raise exception 'Employee is inactive or outside this unit'; end if;
 if p_leave_id is null then
  insert into public.leave_records(employee_id,unit_id,leave_type,from_date,to_date,partial_day,status,authority_reference,internal_note) values(p_employee,p_unit,p_type,p_from,p_to,p_partial,p_status,nullif(trim(p_reference),''),nullif(trim(p_note),'')) returning id into rid;
  select to_jsonb(l) into new_row from public.leave_records l where id=rid;
  insert into public.audit_log(unit_id,actor_label,action,record_type,record_id,new_value,reason) values(p_unit,p_actor,'create','leave_records',rid,new_row,nullif(trim(p_note),''));
 else
  select to_jsonb(l) into old_row from public.leave_records l where id=p_leave_id and unit_id=p_unit;
  if old_row is null then raise exception 'Leave record not found for this unit'; end if;
  update public.leave_records set employee_id=p_employee,leave_type=p_type,from_date=p_from,to_date=p_to,partial_day=p_partial,status=p_status,authority_reference=nullif(trim(p_reference),''),internal_note=nullif(trim(p_note),''),updated_at=now() where id=p_leave_id returning id into rid;
  select to_jsonb(l) into new_row from public.leave_records l where id=rid;
  insert into public.audit_log(unit_id,actor_label,action,record_type,record_id,old_value,new_value,reason) values(p_unit,p_actor,'update','leave_records',rid,old_row,new_row,nullif(trim(p_note),''));
 end if;
 return rid;
end $$;
revoke all on function public.admin_save_leave_auth(uuid,uuid,uuid,text,date,date,jsonb,text,text,text,text) from public,anon,authenticated;
grant execute on function public.admin_save_leave_auth(uuid,uuid,uuid,text,date,date,jsonb,text,text,text,text) to service_role;

-- RLS remains closed for all personnel/attendance tables. Admin authorization
-- happens in the Edge Function by validating the Supabase Auth JWT and this
-- per-unit assignment before every protected action.
