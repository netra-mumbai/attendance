insert into public.employee_request_types(request_key,label,category,leave_type,description,requires_date_range,display_order) values
 ('compensatory_off','Compensatory Off','leave','Compensatory Off',null,true,27),
 ('joining_leave','Joining Leave','leave','Joining Leave',null,true,28),
 ('special_leave','Special Leave','leave','Special Leave',null,true,29),
 ('station_leave_permission','Station Leave Permission','leave','Station Leave Permission',null,true,30)
on conflict (request_key) do update set label=excluded.label,category=excluded.category,leave_type=excluded.leave_type,
 description=excluded.description,requires_date_range=excluded.requires_date_range,display_order=excluded.display_order;

update public.rule_profiles set available_leave_types=array[
 'CL','EL','RH','HPL','Commuted Leave','Leave Not Due','EOL','Medical Leave','Hospital Leave','Quarantine Leave',
 'Maternity Leave','Paternity Leave','CCL','Special Casual Leave','Study Leave','Child Adoption Leave',
 'Work Related Illness and Injury Leave','Compensatory Off','Joining Leave','Special Leave','Station Leave Permission','Other'
] where name='Synthetic demo profile' and source_reference like 'Demo defaults%';
