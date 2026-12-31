import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const edgeUrl=Deno.env.get('SUPABASE_URL');
const secretKeys=JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')||'{}');
const edgeKey=secretKeys.default||Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if(!edgeUrl||!edgeKey)throw new Error('SUPABASE_URL and a server-side Supabase secret key are required.');
const supabase = createClient(edgeUrl,edgeKey,{auth:{persistSession:false,autoRefreshToken:false}});
const encoder = new TextEncoder();
function cors(req:Request){const origin=req.headers.get('origin')||'';const configured=Deno.env.get('ALLOWED_ORIGIN')||'';const allow=origin==='http://localhost:5173'||origin===configured?origin:configured||'null';return {'Access-Control-Allow-Origin':allow,'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Vary':'Origin'};}
function json(req:Request,data:unknown,status=200){return new Response(JSON.stringify(data),{status,headers:{...cors(req),'Content-Type':'application/json','Cache-Control':'no-store'}})}
function indiaDate(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}
function indiaTime(value:string){return new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',hour12:true}).format(new Date(value))}
function ip(req:Request){return (req.headers.get('cf-connecting-ip')||req.headers.get('x-forwarded-for')||'unknown').split(',')[0].trim()}
async function sha256(s:string){const digest=await crypto.subtle.digest('SHA-256',encoder.encode(s));return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('')}
async function limited(kind:string,value:string,limit:number,seconds:number){const key=await sha256(`${kind}:${value}`);const {data,error}=await supabase.rpc('consume_access_attempt',{p_key_hash:key,p_limit:limit,p_window_seconds:seconds});if(error)throw error;return data===true}
async function employeeByCode(code:unknown){if(typeof code!=='string')return null;const normalized=code.trim().toUpperCase();if(!normalized||normalized.length>40)return null;const hash=await sha256(normalized);const {data,error}=await supabase.from('employees').select('id,full_name,designation,unit_id,is_active,display_order,employee_category').eq('employee_code_hash',hash).maybeSingle();if(error)throw error;return data?.is_active?data:null}
async function consumeEmployee(req:Request,code:unknown){const addr=ip(req);if(!await limited('employee-ip',addr,30,600))return false;if(typeof code==='string'&&!await limited('employee-code',`${addr}:${code.trim().toUpperCase().slice(0,40)}`,10,900))return false;return true}
async function findLeave(employeeId:string,date:string){const {data,error}=await supabase.from('leave_records').select('id,from_date,to_date,leave_type').eq('employee_id',employeeId).eq('status','sanctioned').lte('from_date',date).gte('to_date',date).order('to_date',{ascending:false}).limit(1).maybeSingle();if(error)throw error;return data}
function b64url(data:Uint8Array){let raw='';for(const byte of data)raw+=String.fromCharCode(byte);return btoa(raw).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')}
function unb64url(s:string){const normalized=s.replaceAll('-','+').replaceAll('_','/');const raw=atob(normalized+'='.repeat((4-normalized.length%4)%4));return Uint8Array.from(raw,c=>c.charCodeAt(0))}
async function authorizeAdmin(req:Request,requestedUnit:unknown){const header=req.headers.get('authorization')||'';const token=header.match(/^Bearer\s+(.+)$/i)?.[1];if(!token)throw new Response('Admin sign-in required.',{status:401});const {data,error}=await supabase.auth.getUser(token);if(error||!data.user)throw new Response('Admin session expired. Sign in again.',{status:401});const {data:assignments,error:assignmentError}=await supabase.from('admin_unit_access').select('unit_id,role').eq('user_id',data.user.id).eq('role','admin');if(assignmentError)throw assignmentError;if(!assignments?.length)throw new Response('This account is not assigned an Admin role.',{status:403});const chosen=typeof requestedUnit==='string'&&requestedUnit?requestedUnit:assignments[0].unit_id;if(!assignments.some(a=>a.unit_id===chosen))throw new Response('You are not assigned to this unit.',{status:403});return {id:data.user.id,email:data.user.email||'Admin',unitId:chosen,units:assignments.map(a=>a.unit_id)}}
function reportDate(s:string){return `${s.slice(8,10)}.${s.slice(5,7)}.${s.slice(0,4)}`}
function dateSlash(s:string){return `${s.slice(8,10)}/${s.slice(5,7)}/${s.slice(0,4)}`}
function statusPhrase(status:string,end?:string,phrases:any={}){if(status==='present')return phrases.present||'present';if(status==='late_intimation')return phrases.late_intimation||'intimation for late arrival';if(status==='on_approved_leave')return end?(phrases.on_leave_till||'on leave till {date}').replace('{date}',dateSlash(end)):(phrases.on_approved_leave||'on leave');if(status==='official_duty')return phrases.official_duty||'official duty';if(status==='holiday')return phrases.holiday||'holiday';return status}
async function adminReport(date:string, unit:string){
 const {data:site,error:siteError}=await supabase.from('units').select('report_title,report_footer,report_phrases').eq('id',unit).single();if(siteError)throw siteError;
 const [{data:people,error:peopleError},{data:records,error:recordsError},{data:leaves,error:leaveError}]=await Promise.all([
  supabase.from('employees').select('id,full_name,designation,display_order').eq('unit_id',unit).eq('is_active',true).order('display_order'),
  supabase.from('attendance_records').select('id,employee_id,status,source,entered_at,entered_by_label').eq('unit_id',unit).eq('attendance_date',date),
  supabase.from('leave_records').select('employee_id,from_date,to_date,status').eq('unit_id',unit).eq('status','sanctioned').lte('from_date',date).gte('to_date',date)
 ]);if(peopleError)throw peopleError;if(recordsError)throw recordsError;if(leaveError)throw leaveError;
 const byPerson=new Map((records||[]).map(r=>[r.employee_id,r]));const leaveByPerson=new Map((leaves||[]).map(l=>[l.employee_id,l]));
 const lines=(people||[]).map((p,i)=>{const rec=byPerson.get(p.id);const leave=leaveByPerson.get(p.id);const status=leave?'on_approved_leave':rec?.status||'pending_review';return `${i+1}. ${p.full_name}, ${p.designation} : ${statusPhrase(status,leave?.to_date,site.report_phrases)}`});
 const message=`*${site.report_title} Dated ${reportDate(date)}*\n\n${lines.join('\n')}\n\n${site.report_footer}`;
 return {message};
}

Deno.serve(async(req:Request)=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:cors(req)});
 if(req.method!=='POST')return json(req,{error:'Method not allowed'},405);
 try{
  const body=await req.json();const action=String(body.action||'');const date=typeof body.date==='string'?body.date:indiaDate();
  if(action==='admin_login'){
   const username=String(body.username||'').trim().toLowerCase();const password=String(body.password||'');
   if(!/^[a-z0-9._-]{3,32}$/.test(username)||!password||password.length>256)return json(req,{error:'Invalid username or password.'},401);
   const addr=ip(req);if(!await limited('admin-login-ip',addr,20,900)||!await limited('admin-login-user',username,10,900))return json(req,{error:'Too many sign-in attempts. Wait and try again.'},429);
   const {data:login,error:loginError}=await supabase.from('admin_login_names').select('user_id').eq('username',username).maybeSingle();if(loginError)throw loginError;
   if(!login)return json(req,{error:'Invalid username or password.'},401);
   const {data:assignment,error:assignmentError}=await supabase.from('admin_unit_access').select('user_id').eq('user_id',login.user_id).eq('role','admin').limit(1).maybeSingle();if(assignmentError)throw assignmentError;
   if(!assignment)return json(req,{error:'Invalid username or password.'},401);
   const {data:userResult,error:userError}=await supabase.auth.admin.getUserById(login.user_id);if(userError||!userResult.user?.email)return json(req,{error:'Invalid username or password.'},401);
   const publishableKeys=JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS')||'{}');const authKey=req.headers.get('apikey')||publishableKeys.default||Deno.env.get('SUPABASE_ANON_KEY');if(!authKey)throw new Error('Supabase publishable key is unavailable to the Edge Function.');
   const authClient=createClient(edgeUrl!,authKey,{auth:{persistSession:false,autoRefreshToken:false}});const {data:auth,error:authError}=await authClient.auth.signInWithPassword({email:userResult.user.email,password});
   if(authError||!auth.session)return json(req,{error:'Invalid username or password.'},401);
   return json(req,{session:{access_token:auth.session.access_token,refresh_token:auth.session.refresh_token}});
  }
  if(action==='employee_lookup'||action==='employee_submit'){
   if(!await consumeEmployee(req,body.code))return json(req,{error:'Too many attempts. Wait a few minutes and try again.'},429);
   const employee=await employeeByCode(body.code);if(!employee)return json(req,{error:'Employee code not found. Please check the code or contact the Admin.'},404);
   const today=indiaDate();const leave=await findLeave(employee.id,today);const {data:existing,error}=await supabase.from('attendance_records').select('status,entered_at,source').eq('employee_id',employee.id).eq('attendance_date',today).eq('session_key','default').maybeSingle();if(error)throw error;
   if(action==='employee_lookup'){const {data:balances,error:balanceError}=await supabase.from('leave_balance_snapshots').select('leave_type,available_balance,as_of_date,source_name').eq('employee_id',employee.id).order('as_of_date',{ascending:false});if(balanceError)throw balanceError;const seen=new Set<string>();const latest=(balances||[]).filter(b=>{if(seen.has(b.leave_type))return false;seen.add(b.leave_type);return true});return json(req,{employee:{id:employee.id,name:employee.full_name,designation:employee.designation},date:today,approved_leave:leave?{to_date:leave.to_date}:null,recorded:existing?{status:existing.status,entered_at:existing.entered_at,source:existing.source}:null,balances:latest});}
   if(leave)return json(req,{error:'You are recorded as on approved leave today. Contact the Admin if this is incorrect.',approved_leave:true},409);
   if(existing)return json(req,{already_recorded:true,recorded:{status:existing.status,entered_at:existing.entered_at,source:existing.source},employee:{name:employee.full_name}},409);
   if(!['present','late_intimation'].includes(body.status))return json(req,{error:'Choose Present or Intimation for Late Arrival.'},400);
   const enteredAt=new Date().toISOString();const {data:saved,error:saveError}=await supabase.from('attendance_records').insert({employee_id:employee.id,unit_id:employee.unit_id,attendance_date:today,session_key:'default',status:body.status,source:'self_reported',entered_at:enteredAt,entered_by_label:employee.full_name,intimation_at:body.status==='late_intimation'?enteredAt:null}).select('status,entered_at').single();
   if(saveError){if(saveError.code==='23505'){const {data:duplicate}=await supabase.from('attendance_records').select('status,entered_at,source').eq('employee_id',employee.id).eq('attendance_date',today).eq('session_key','default').maybeSingle();return json(req,{already_recorded:true,recorded:duplicate,employee:{name:employee.full_name}},409)}throw saveError}
   return json(req,{success:true,employee:{name:employee.full_name},recorded:saved,time:indiaTime(saved.entered_at)});
  }
  const admin=await authorizeAdmin(req,body.unit_id);const scopedUnit=admin.unitId;const actor=admin.email;
  if(action==='admin_data'){
   const [{data:site,error:siteError},{data:people,error:peopleError},{data:records,error:recordsError},{data:leaves,error:leaveError},{data:balances,error:balanceError},{data:rules,error:ruleError},{data:audit,error:auditError}]=await Promise.all([
    supabase.from('units').select('*').eq('id',scopedUnit).single(),supabase.from('employees').select('id,employee_code,full_name,designation,display_order,employee_category,is_active,updated_at').eq('unit_id',scopedUnit).order('display_order'),supabase.from('attendance_records').select('*').eq('unit_id',scopedUnit).eq('attendance_date',date),supabase.from('leave_records').select('*').eq('unit_id',scopedUnit).order('from_date',{ascending:false}),supabase.from('leave_balance_snapshots').select('*').eq('unit_id',scopedUnit).order('as_of_date',{ascending:false}),supabase.from('rule_profiles').select('*').eq('unit_id',scopedUnit).order('effective_from',{ascending:false}),supabase.from('audit_log').select('*').eq('unit_id',scopedUnit).order('created_at',{ascending:false}).limit(100)
   ]);for(const e of [siteError,peopleError,recordsError,leaveError,balanceError,ruleError,auditError])if(e)throw e;const units=(await supabase.from('units').select('id,name').in('id',admin.units)).data||[];return json(req,{unit:site,units,people,records,leaves,balances,rules,audit,date});
  }
  if(action==='admin_mark_attendance'){
   const ids=Array.isArray(body.employee_ids)?body.employee_ids:[];if(!ids.length||ids.length>200)return json(req,{error:'Select between 1 and 200 employees.'},400);const {data,error}=await supabase.rpc('admin_mark_attendance_auth',{p_unit:scopedUnit,p_date:date,p_employee_ids:ids,p_status:body.status,p_reason:String(body.reason||''),p_actor:actor});if(error)throw error;return json(req,{saved:data});
  }
  if(action==='admin_save_leave'){
   if(typeof body.from_date!=='string'||typeof body.to_date!=='string'||body.to_date<body.from_date)return json(req,{error:'To date must be on or after from date.'},400);
   const {data:employee,error:employeeError}=await supabase.from('employees').select('id,employee_category').eq('id',body.employee_id).eq('unit_id',scopedUnit).eq('is_active',true).maybeSingle();if(employeeError)throw employeeError;if(!employee)return json(req,{error:'Employee is inactive or outside this unit.'},400);
   const {data:profiles,error:profileError}=await supabase.from('rule_profiles').select('*').eq('unit_id',scopedUnit).eq('employee_category',employee.employee_category).lte('effective_from',body.from_date).order('effective_from',{ascending:false}).limit(20);if(profileError)throw profileError;const rule=(profiles||[]).find((r:any)=>!r.effective_to||r.effective_to>=body.from_date);
   if(rule&&Array.isArray(rule.available_leave_types)&&!rule.available_leave_types.includes(String(body.leave_type)))return json(req,{error:'That leave type is not available in the active rule profile.'},400);
   if(body.partial_day&&(!rule||!rule.half_day_allowed))return json(req,{error:'Half-day leave is not allowed by the active rule profile.'},400);
   if(body.status==='sanctioned'&&rule?.sanction_reference_required&&!String(body.authority_reference||'').trim())return json(req,{error:'An approval reference is required by the active rule profile.'},400);
   const {data,error}=await supabase.rpc('admin_save_leave_auth',{p_unit:scopedUnit,p_leave_id:body.leave_id||null,p_employee:body.employee_id,p_type:String(body.leave_type||''),p_from:body.from_date,p_to:body.to_date,p_partial:body.partial_day||null,p_status:String(body.status||'requested'),p_reference:String(body.authority_reference||''),p_note:String(body.internal_note||''),p_actor:actor});if(error)throw error;return json(req,{leave_id:data});
  }
  if(action==='admin_save_balance'){
   const {data:employee,error:employeeError}=await supabase.from('employees').select('id').eq('id',body.employee_id).eq('unit_id',scopedUnit).eq('is_active',true).maybeSingle();if(employeeError)throw employeeError;if(!employee)return json(req,{error:'Employee is inactive or outside this unit.'},400);
   const {data,error}=await supabase.from('leave_balance_snapshots').insert({employee_id:employee.id,unit_id:scopedUnit,leave_type:body.leave_type,available_balance:body.available_balance,as_of_date:body.as_of_date,source_name:body.source_name}).select('id').single();if(error)throw error;await supabase.from('audit_log').insert({unit_id:scopedUnit,actor_label:actor,action:'insert',record_type:'leave_balance_snapshots',record_id:data.id,new_value:body,reason:body.source_name});return json(req,{id:data.id});
  }
  if(action==='admin_save_rule'){
   if(!body.name||!body.employee_category||!body.effective_from||!body.source_reference)return json(req,{error:'Profile name, category, effective date, and source reference are required.'},400);
   if(body.effective_to&&body.effective_to<body.effective_from)return json(req,{error:'Effective-to date cannot be before effective-from.'},400);
   const {data:priorRules,error:priorError}=await supabase.from('rule_profiles').select('id,effective_from,effective_to').eq('unit_id',scopedUnit).eq('employee_category',body.employee_category);if(priorError)throw priorError;
   const overlaps=(priorRules||[]).some((r:any)=>body.effective_from<=(r.effective_to||'9999-12-31')&&(body.effective_to||'9999-12-31')>=r.effective_from);if(overlaps)return json(req,{error:'This effective date range overlaps an existing rule version for that category.'},409);
   const {data,error}=await supabase.from('rule_profiles').insert({unit_id:scopedUnit,name:body.name,employee_category:body.employee_category,effective_from:body.effective_from,effective_to:body.effective_to||null,available_leave_types:body.available_leave_types,half_day_allowed:!!body.half_day_allowed,sanction_reference_required:!!body.sanction_reference_required,working_days:body.working_days,late_review_minutes:body.late_review_minutes??null,review_handling:body.review_handling||null,source_reference:body.source_reference,created_by_label:actor}).select('id').single();if(error)throw error;await supabase.from('audit_log').insert({unit_id:scopedUnit,actor_label:actor,action:'insert',record_type:'rule_profiles',record_id:data.id,new_value:body,reason:body.source_reference});return json(req,{id:data.id});
  }
  if(action==='admin_report_preview'){const result=await adminReport(date,scopedUnit);return json(req,result)}
  if(action==='admin_roster_order'){
   const ids=Array.isArray(body.employee_ids)?body.employee_ids:[];if(!ids.length)return json(req,{error:'Roster is empty.'},400);const {data:current,error:currentError}=await supabase.from('employees').select('id,display_order').eq('unit_id',scopedUnit).eq('is_active',true);if(currentError)throw currentError;if(ids.length!==current.length||new Set(ids).size!==current.length||ids.some((x:string)=>!current.some(p=>p.id===x)))return json(req,{error:'Roster order must include each active employee exactly once.'},400);
   for(let i=0;i<ids.length;i++){const p=current.find(x=>x.id===ids[i])!;if(p.display_order===i+1)continue;const {error}=await supabase.from('employees').update({display_order:i+1,updated_at:new Date().toISOString()}).eq('id',p.id).eq('unit_id',scopedUnit);if(error)throw error;await supabase.from('audit_log').insert({unit_id:scopedUnit,actor_label:actor,action:'reorder',record_type:'employees',record_id:p.id,old_value:{display_order:p.display_order},new_value:{display_order:i+1}})}return json(req,{saved:ids.length});
  }
  if(action==='admin_save_employee'){
   const code=String(body.employee_code||'').trim().toUpperCase();const name=String(body.full_name||'').trim();const designation=String(body.designation||'').trim();if(!/^[A-Z0-9_-]{3,40}$/.test(code)||!name||!designation)return json(req,{error:'Enter a unique 3–40 character employee code, name, and designation.'},400);
   const values={employee_code:code,employee_code_hash:await sha256(code),full_name:name,designation,unit_id:scopedUnit,is_active:body.is_active!==false,display_order:Number(body.display_order)||0,updated_at:new Date().toISOString()};let prior:any=null;let saved:any=null;
   if(body.employee_id){const {data,error}=await supabase.from('employees').select('*').eq('id',body.employee_id).eq('unit_id',scopedUnit).maybeSingle();if(error)throw error;if(!data)return json(req,{error:'Employee not found in this unit.'},404);prior=data;const {data:row,error:updateError}=await supabase.from('employees').update(values).eq('id',body.employee_id).eq('unit_id',scopedUnit).select('*').single();if(updateError){if(updateError.code==='23505')return json(req,{error:'Employee code is already in use.'},409);throw updateError}saved=row;
   }else{const {data:row,error}=await supabase.from('employees').insert(values).select('*').single();if(error){if(error.code==='23505')return json(req,{error:'Employee code is already in use.'},409);throw error}saved=row}
   await supabase.from('audit_log').insert({unit_id:scopedUnit,actor_label:actor,action:prior?'update':'create',record_type:'employees',record_id:saved.id,old_value:prior,new_value:saved});return json(req,{employee:saved});
  }
  if(action==='admin_import_employees'){
   const rows=Array.isArray(body.rows)?body.rows:[];if(!rows.length||rows.length>300)return json(req,{error:'Import between 1 and 300 employee rows.'},400);const seen=new Set<string>();for(const row of rows){const code=String(row.employee_code||'').trim().toUpperCase();if(!/^[A-Z0-9_-]{3,40}$/.test(code)||!String(row.full_name||'').trim()||!String(row.designation||'').trim())return json(req,{error:'Every imported row needs a valid unique employee code, name, and designation.'},400);if(seen.has(code))return json(req,{error:`Duplicate employee code in import: ${code}`},400);seen.add(code)}let saved=0;
   for(const row of rows){const code=String(row.employee_code).trim().toUpperCase();const {data:prior,error:lookupError}=await supabase.from('employees').select('*').eq('employee_code',code).maybeSingle();if(lookupError)throw lookupError;if(prior&&prior.unit_id!==scopedUnit)return json(req,{error:`Employee code ${code} is already assigned to another unit.`},409);const values={employee_code:code,employee_code_hash:await sha256(code),full_name:String(row.full_name).trim(),designation:String(row.designation).trim(),unit_id:scopedUnit,is_active:row.is_active===false||String(row.is_active).toLowerCase()==='false'?false:true,display_order:Number(row.display_order)||0,updated_at:new Date().toISOString()};const result=prior?await supabase.from('employees').update(values).eq('id',prior.id).select('*').single():await supabase.from('employees').insert(values).select('*').single();if(result.error)throw result.error;await supabase.from('audit_log').insert({unit_id:scopedUnit,actor_label:actor,action:prior?'import_update':'import_create',record_type:'employees',record_id:result.data.id,old_value:prior,new_value:result.data});saved++}return json(req,{saved});
  }
  return json(req,{error:'Unknown action.'},400);
 }catch(error){if(error instanceof Response)return json(req,{error:await error.text()},error.status);console.error('NETRA Edge Function error',error);return json(req,{error:error instanceof Error?error.message:'Request failed.'},500)}
});


