import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';

initializeApp();
const db = getFirestore();
const iterations = 600000;
const now = () => new Date().toISOString();
const todayIndia = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const sha256 = value => createHash('sha256').update(String(value)).digest('hex');
const hashPassword = (password, salt) => pbkdf2Sync(password, Buffer.from(salt, 'base64url'), iterations, 32, 'sha256').toString('base64url');
const newVerifier = password => { const salt = randomBytes(16).toString('base64url'); return { password_salt: salt, password_hash: hashPassword(password, salt), password_changed_at: now() }; };
const asRows = snap => snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
const unitRows = async (collection, unitId) => asRows(await db.collection(collection).where('unit_id', '==', unitId).get());
const byDate = (a, b) => String(a).localeCompare(String(b));
const dateDMY = value => `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`;
const json = (res, status, value) => res.status(status).set('Cache-Control', 'no-store').json(value);
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

async function limited(kind, value, limit, seconds) {
  const ref = db.collection('rate_limits').doc(sha256(`${kind}:${value}`));
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref); const current = snap.exists ? snap.data() : null; const stamp = Date.now();
    const count = !current || stamp - current.started_at >= seconds * 1000 ? 1 : current.count + 1;
    const started = !current || stamp - current.started_at >= seconds * 1000 ? stamp : current.started_at;
    tx.set(ref, { count, started_at: started, updated_at: stamp }); return count <= limit;
  });
}
function requestIp(req) { return String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim(); }
async function consumeEmployee(req, code) {
  const addr = requestIp(req); if (!await limited('employee-ip', addr, 30, 600)) return false;
  return typeof code !== 'string' || await limited('employee-code', `${addr}:${code.trim().toUpperCase().slice(0, 40)}`, 10, 900);
}
async function employeeByCode(value) {
  if (typeof value !== 'string') return null; const code = value.trim().toUpperCase(); if (!code || code.length > 40) return null;
  const snap = await db.collection('employees').where('employee_code_hash', '==', sha256(code)).limit(1).get();
  if (snap.empty) return null; const row = { id: snap.docs[0].id, ...snap.docs[0].data() }; return row.is_active ? row : null;
}
async function activeLeave(employeeId, date, statuses = ['sanctioned']) {
  const rows = asRows(await db.collection('leave_records').where('employee_id', '==', employeeId).get());
  return rows.find(row => statuses.includes(row.status) && row.from_date <= date && row.to_date >= date) || null;
}
async function adminSession(req, requestedUnit) {
  const token = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw bad('Admin sign-in required.', 401);
  const tokenHash = sha256(token); const ref = db.collection('admin_sessions').doc(tokenHash); const snap = await ref.get();
  if (!snap.exists || snap.data().expires_at <= Date.now()) throw bad('Admin session expired. Sign in again.', 401);
  const session = snap.data(); const accountSnap = await db.collection('admin_login_names').doc(session.username).get();
  if (!accountSnap.exists) throw bad('This account is not assigned an Admin role.', 403);
  const account = accountSnap.data(); const unitIds = account.unit_ids || [];
  const unitId = typeof requestedUnit === 'string' && requestedUnit ? requestedUnit : unitIds[0];
  if (!unitIds.length || !unitIds.includes(unitId)) throw bad('You are not assigned to this unit.', 403);
  return { username: session.username, unitId, unitIds, tokenHash };
}
async function audit(unitId, actor, action, type, recordId, oldValue = null, newValue = null, reason = null) {
  await db.collection('audit_log').add({ unit_id: unitId, actor_label: actor, action, record_type: type, record_id: recordId, old_value: oldValue, new_value: newValue, reason, created_at: now() });
}
async function adminReport(date, unit) {
  const unitSnap = await db.collection('units').doc(unit).get(); if (!unitSnap.exists) throw bad('Department attendance is unavailable.', 404);
  const site = unitSnap.data(); const people = (await unitRows('employees', unit)).filter(p => p.is_active).sort((a, b) => (a.display_order || 0) - (b.display_order || 0));
  const [allRecords, allLeaves, allRequests, allTypes] = await Promise.all([unitRows('attendance_records', unit), unitRows('leave_records', unit), unitRows('employee_status_requests', unit), asRows(await db.collection('employee_request_types').get())]);
  const records = allRecords.filter(r => r.attendance_date === date); const leaves = allLeaves.filter(l => l.status === 'sanctioned' && l.from_date <= date && l.to_date >= date);
  const duties = allRequests.filter(r => r.review_status === 'approved' && r.from_date <= date && r.to_date >= date); const labels = new Map(allTypes.map(t => [t.request_key, t.label]));
  const rows = people.map((person, index) => {
    const record = records.find(r => r.employee_id === person.id); const leave = leaves.find(r => r.employee_id === person.id); const duty = duties.find(r => r.employee_id === person.id);
    const status = leave ? `On leave till ${dateDMY(leave.to_date)}` : duty ? `${labels.get(duty.request_type) || duty.request_type} till ${dateDMY(duty.to_date)}` : record?.status === 'present' ? 'Present' : record?.status === 'late_intimation' ? 'Intimation for late arrival' : 'Not reported';
    return `${index + 1}. ${person.full_name}, ${person.designation} : ${status}`;
  });
  return { message: `*${site.report_title || site.name} Dated ${dateDMY(date)}*\n\n${rows.join('\n')}\n\n${site.report_footer || 'Regards,\nNETRA - TAFSU Mumbai'}` };
}

export const netraApi = onRequest({ region: 'asia-south1', maxInstances: 10, cors: true }, async (req, res) => {
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
  try {
    const body = req.body || {}; const action = String(body.action || ''); const date = typeof body.date === 'string' ? body.date : todayIndia();
    if (action === 'public_attendance') {
      if (!await limited('public-attendance-ip', requestIp(req), 60, 600)) throw bad('Public attendance is being opened too often. Wait a few minutes and try again.', 429);
      const units = asRows(await db.collection('units').get()); const unit = body.unit_id ? units.find(row => row.id === body.unit_id) : units.sort((a, b) => a.name.localeCompare(b.name))[0];
      if (!unit) throw bad('Department attendance is unavailable.', 404);
      const people = (await unitRows('employees', unit.id)).filter(p => p.is_active).sort((a, b) => (a.display_order || 0) - (b.display_order || 0));
      const [records, leaves, requests, types] = await Promise.all([unitRows('attendance_records', unit.id), unitRows('leave_records', unit.id), unitRows('employee_status_requests', unit.id), asRows(await db.collection('employee_request_types').get())]);
      const labels = new Map(types.map(t => [t.request_key, t.label]));
      const rows = people.map(person => {
        const leave = leaves.find(l => l.employee_id === person.id && ['sanctioned', 'requested'].includes(l.status) && l.from_date <= todayIndia() && l.to_date >= todayIndia());
        const duty = requests.find(r => r.employee_id === person.id && ['approved', 'requested'].includes(r.review_status) && r.from_date <= todayIndia() && r.to_date >= todayIndia());
        const record = records.find(r => r.employee_id === person.id && r.attendance_date === todayIndia());
        const status = leave ? leave.status === 'sanctioned' ? 'On Leave' : 'Leave Request Pending' : duty ? `${labels.get(duty.request_type) || duty.request_type}${duty.review_status === 'requested' ? ' (Pending Review)' : ''}` : record ? record.status === 'present' ? 'Present' : record.status === 'late_intimation' ? 'Late Arrival Intimation' : record.status.replaceAll('_', ' ') : 'Not Reported';
        return { name: person.full_name, post: person.designation, status };
      });
      const heading = unit.name || unit.report_title; const message = `*${heading}*\n*Attendance dated ${dateDMY(todayIndia())}*\n\n${rows.map((p, i) => `${i + 1}. ${p.name}, ${p.post} : ${p.status}`).join('\n')}${unit.report_footer ? `\n\n${unit.report_footer}` : ''}`;
      return json(res, 200, { unit_name: heading, date: todayIndia(), people: rows, message });
    }
    if (action === 'employee_lookup' || action === 'employee_submit') {
      if (!await consumeEmployee(req, body.code)) throw bad('Too many attempts. Wait a few minutes and try again.', 429);
      const employee = await employeeByCode(body.code); if (!employee) throw bad('Employee code not found. Please check the code or contact the Admin.', 404);
      const today = todayIndia(); const leave = await activeLeave(employee.id, today); const attendanceId = `${employee.id}_${today}`; const attendanceRef = db.collection('attendance_records').doc(attendanceId); const existingSnap = await attendanceRef.get(); const existing = existingSnap.exists ? existingSnap.data() : null;
      if (action === 'employee_lookup') {
        const [balances, requests, types] = await Promise.all([db.collection('leave_balance_snapshots').where('employee_id', '==', employee.id).get(), db.collection('employee_status_requests').where('employee_id', '==', employee.id).get(), db.collection('employee_request_types').get()]);
        const latest = asRows(balances).sort((a, b) => byDate(b.as_of_date, a.as_of_date)).filter((row, i, all) => all.findIndex(x => x.leave_type === row.leave_type) === i);
        return json(res, 200, { employee: { id: employee.id, name: employee.full_name, designation: employee.designation }, date: today, approved_leave: leave ? { to_date: leave.to_date } : null, recorded: existing ? { status: existing.status, entered_at: existing.entered_at, source: existing.source } : null, balances: latest, request_types: asRows(types).filter(t => t.is_active !== false).sort((a, b) => a.display_order - b.display_order), pending_requests: asRows(requests).filter(r => r.review_status === 'requested').slice(0, 20) });
      }
      const typeSnap = await db.collection('employee_request_types').doc(String(body.request_type || body.status || '')).get(); if (!typeSnap.exists || typeSnap.data().is_active === false) throw bad('This request option is unavailable. Refresh and try again.');
      const type = typeSnap.data(); const remark = String(body.remark || '').trim(); if (remark.length > 1000) throw bad('Remark must be 1000 characters or fewer.');
      if (type.category === 'attendance') {
        if (leave) throw bad('You are recorded as on approved leave today. Contact the Admin if this is incorrect.', 409);
        if (existing) return json(res, 409, { already_recorded: true, recorded: { status: existing.status, entered_at: existing.entered_at, source: existing.source }, employee: { name: employee.full_name } });
        if (!['present', 'late_intimation'].includes(type.request_key)) throw bad('Unsupported attendance option.');
        const enteredAt = now(); const record = { employee_id: employee.id, unit_id: employee.unit_id, attendance_date: today, session_key: 'default', status: type.request_key, source: 'self_reported', entered_at: enteredAt, entered_by_label: employee.full_name, intimation_at: type.request_key === 'late_intimation' ? enteredAt : null, note: remark || null, updated_at: enteredAt };
        try { await db.runTransaction(async tx => { const snap = await tx.get(attendanceRef); if (snap.exists) throw bad('Attendance is already recorded.', 409); tx.create(attendanceRef, record); }); } catch (error) { if (error.status === 409) { const duplicate = await attendanceRef.get(); const saved = duplicate.exists ? duplicate.data() : { status: 'present', entered_at: now(), source: 'self_reported' }; return json(res, 409, { already_recorded: true, recorded: { status: saved.status, entered_at: saved.entered_at, source: saved.source }, employee: { name: employee.full_name } }); } throw error; }
        return json(res, 200, { success: true, employee: { name: employee.full_name }, recorded: record, time: new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(enteredAt)) });
      }
      const fromDate = type.requires_date_range ? String(body.from_date || '') : today; const toDate = type.requires_date_range ? String(body.to_date || '') : today;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate) || toDate < fromDate) throw bad('Choose a valid date range. The end date must be on or after the start date.');
      if (type.category === 'leave') { const saved = { employee_id: employee.id, unit_id: employee.unit_id, leave_type: type.leave_type, from_date: fromDate, to_date: toDate, status: 'requested', entered_by_label: employee.full_name, employee_remark: remark || null, created_at: now(), updated_at: now() }; const ref = await db.collection('leave_records').add(saved); return json(res, 200, { success: true, request_kind: 'leave', request: { id: ref.id, ...saved } }); }
      const saved = { employee_id: employee.id, unit_id: employee.unit_id, request_type: type.request_key, from_date: fromDate, to_date: toDate, remark, review_status: 'requested', created_at: now(), updated_at: now() }; const ref = await db.collection('employee_status_requests').add(saved); return json(res, 200, { success: true, request_kind: 'duty', request: { id: ref.id, ...saved } });
    }
    if (action === 'admin_login') {
      const username = String(body.username || '').trim().toLowerCase(); const password = String(body.password || ''); if (!/^[a-z0-9._-]{3,32}$/.test(username) || !password || password.length > 256) throw bad('Invalid username or password.', 401);
      if (!await limited('admin-login-ip', requestIp(req), 20, 900) || !await limited('admin-login-user', username, 10, 900)) throw bad('Too many sign-in attempts. Wait and try again.', 429);
      const snap = await db.collection('admin_login_names').doc(username).get(); const account = snap.exists ? snap.data() : null;
      if (!account?.password_hash || !account?.password_salt) throw bad('Invalid username or password.', 401);
      const actual = Buffer.from(hashPassword(password, account.password_salt)); const expected = Buffer.from(account.password_hash);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw bad('Invalid username or password.', 401);
      const token = randomBytes(32).toString('base64url'); const expiresAt = Date.now() + 12 * 60 * 60 * 1000;
      await db.collection('admin_sessions').doc(sha256(token)).set({ username, expires_at: expiresAt, created_at: now() });
      return json(res, 200, { session: { access_token: token, expires_at: new Date(expiresAt).toISOString() } });
    }
    if (action === 'admin_logout') { const token = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i)?.[1]; if (token) await db.collection('admin_sessions').doc(sha256(token)).delete(); return json(res, 200, { success: true }); }
    const admin = await adminSession(req, body.unit_id); const unitId = admin.unitId; const actor = admin.username;
    if (action === 'admin_change_password') {
      const current = String(body.current_password || ''); const next = String(body.new_password || ''); if (next.length < 12 || next.length > 256) throw bad('New password must be 12–256 characters.');
      const ref = db.collection('admin_login_names').doc(admin.username); const snap = await ref.get(); const account = snap.data(); const actual = Buffer.from(hashPassword(current, account.password_salt)); const expected = Buffer.from(account.password_hash);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw bad('Current password is incorrect.', 401);
      await ref.update(newVerifier(next)); const sessions = await db.collection('admin_sessions').where('username', '==', admin.username).get(); const batch = db.batch(); sessions.docs.forEach(doc => batch.delete(doc.ref)); await batch.commit(); return json(res, 200, { success: true });
    }
    if (action === 'admin_data') {
      const unitSnap = await db.collection('units').doc(unitId).get(); if (!unitSnap.exists) throw bad('Unit not found.', 404);
      const [people, records, leaves, balances, rules, auditRows, requests, types, units] = await Promise.all([unitRows('employees', unitId), unitRows('attendance_records', unitId), unitRows('leave_records', unitId), unitRows('leave_balance_snapshots', unitId), unitRows('rule_profiles', unitId), unitRows('audit_log', unitId), unitRows('employee_status_requests', unitId), db.collection('employee_request_types').get(), Promise.all(admin.unitIds.map(async id => { const snap = await db.collection('units').doc(id).get(); return snap.exists ? { id, name: snap.data().name } : null; }))]);
      return json(res, 200, { unit: { id: unitId, ...unitSnap.data() }, units: units.filter(Boolean), people: people.sort((a, b) => (a.display_order || 0) - (b.display_order || 0)), records: records.filter(r => r.attendance_date === date), leaves: leaves.sort((a, b) => byDate(b.from_date, a.from_date)), balances: balances.sort((a, b) => byDate(b.as_of_date, a.as_of_date)), rules: rules.sort((a, b) => byDate(b.effective_from, a.effective_from)), audit: auditRows.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 100), status_requests: requests.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 300), request_types: asRows(types).filter(t => t.is_active !== false), date });
    }
    if (action === 'admin_report_preview') return json(res, 200, await adminReport(date, unitId));
    if (action === 'admin_generate_report') {
      const from = String(body.from_date || ''); const to = String(body.to_date || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) throw bad('Choose a valid date range.');
      const days = Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1; if (days > 3660) throw bad('Reports can cover up to 10 years.');
      const ids = Array.isArray(body.employee_ids) ? body.employee_ids.map(String) : []; if (ids.length > 500) throw bad('Select no more than 500 employees.');
      const [people, records, leaves, requests] = await Promise.all([unitRows('employees', unitId), unitRows('attendance_records', unitId), unitRows('leave_records', unitId), unitRows('employee_status_requests', unitId)]);
      const selected = people.filter(p => p.is_active && (!ids.length || ids.includes(p.id))); if (ids.some(id => !selected.some(p => p.id === id))) throw bad('One or more employees are inactive or outside this unit.');
      const rows = selected.map(person => { const counts = { present_days: 0, late_days: 0, leave_days: 0, duty_days: 0, pending_days: 0, not_reported_days: 0 }; for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) { const day = new Date(t).toISOString().slice(0, 10); const leave = leaves.find(l => l.employee_id === person.id && l.status === 'sanctioned' && l.from_date <= day && l.to_date >= day); const approved = requests.find(r => r.employee_id === person.id && r.review_status === 'approved' && r.from_date <= day && r.to_date >= day); const pending = leaves.some(l => l.employee_id === person.id && l.status === 'requested' && l.from_date <= day && l.to_date >= day) || requests.some(r => r.employee_id === person.id && r.review_status === 'requested' && r.from_date <= day && r.to_date >= day); const record = records.find(r => r.employee_id === person.id && r.attendance_date === day); if (leave) counts.leave_days++; else if (approved) counts.duty_days++; else if (record?.status === 'present') counts.present_days++; else if (record?.status === 'late_intimation') counts.late_days++; else if (pending) counts.pending_days++; else counts.not_reported_days++; } return { ...person, ...counts }; });
      return json(res, 200, { from_date: from, to_date: to, days, people: rows });
    }
    if (action === 'admin_mark_attendance') {
      const ids = Array.isArray(body.employee_ids) ? body.employee_ids : []; if (!ids.length || ids.length > 200) throw bad('Select between 1 and 200 employees.'); if (!['present', 'late_intimation'].includes(body.status) || String(body.reason || '').trim().length < 3) throw bad('Choose an attendance status and enter a reason.');
      const people = await unitRows('employees', unitId); const selected = ids.map(id => people.find(p => p.id === id && p.is_active)); if (selected.some(p => !p)) throw bad('One or more employees are inactive or outside this unit.'); const refs = selected.map(person => db.collection('attendance_records').doc(`${person.id}_${date}`)); const priorRows = await Promise.all(refs.map(ref => ref.get())); const batch = db.batch(); const stamp = now();
      selected.forEach((person, index) => { const value = { employee_id: person.id, unit_id: unitId, attendance_date: date, session_key: 'default', status: body.status, source: 'admin_entered', entered_at: stamp, updated_at: stamp, entered_by_label: actor, intimation_at: body.status === 'late_intimation' ? stamp : null, correction_reason: String(body.reason).trim() }; batch.set(refs[index], value, { merge: true }); batch.set(db.collection('audit_log').doc(), { unit_id: unitId, actor_label: actor, action: priorRows[index].exists ? 'correct' : 'insert', record_type: 'attendance_records', record_id: refs[index].id, old_value: priorRows[index].exists ? priorRows[index].data() : null, new_value: value, reason: String(body.reason).trim(), created_at: stamp }); }); await batch.commit(); return json(res, 200, { saved: selected.length });
    }
    if (action === 'admin_save_leave') {
      const employeeSnap = await db.collection('employees').doc(String(body.employee_id || '')).get(); if (!employeeSnap.exists || employeeSnap.data().unit_id !== unitId || !employeeSnap.data().is_active) throw bad('Employee is inactive or outside this unit.');
      const leave = { employee_id: body.employee_id, unit_id: unitId, leave_type: String(body.leave_type || ''), from_date: String(body.from_date || ''), to_date: String(body.to_date || ''), partial_day: body.partial_day || null, status: String(body.status || 'requested'), authority_reference: String(body.authority_reference || ''), internal_note: String(body.internal_note || ''), entered_by_label: actor, updated_at: now() };
      if (!leave.leave_type || leave.to_date < leave.from_date || !['requested', 'sanctioned', 'rejected', 'cancelled', 'taken'].includes(leave.status)) throw bad('Enter a valid leave type, date range, and status.');
      const ref = body.leave_id ? db.collection('leave_records').doc(String(body.leave_id)) : db.collection('leave_records').doc(); const prior = body.leave_id ? await ref.get() : null; if (prior?.exists && prior.data().unit_id !== unitId) throw bad('Leave record not found in this unit.', 404); leave.created_at = prior?.exists ? prior.data().created_at : now(); await ref.set(leave, { merge: true }); await audit(unitId, actor, prior?.exists ? 'update' : 'create', 'leave_records', ref.id, prior?.exists ? prior.data() : null, leave); return json(res, 200, { leave_id: ref.id });
    }
    if (action === 'admin_save_balance') {
      const employeeSnap = await db.collection('employees').doc(String(body.employee_id || '')).get(); if (!employeeSnap.exists || employeeSnap.data().unit_id !== unitId || !employeeSnap.data().is_active) throw bad('Employee is inactive or outside this unit.');
      const value = { employee_id: body.employee_id, unit_id: unitId, leave_type: String(body.leave_type || ''), available_balance: Number(body.available_balance), as_of_date: String(body.as_of_date || ''), source_name: String(body.source_name || ''), imported_at: now() };
      if (!value.leave_type || !Number.isFinite(value.available_balance) || value.available_balance < 0 || !value.as_of_date || !value.source_name) throw bad('Enter a leave type, valid balance, date, and authorised source.');
      const ref = await db.collection('leave_balance_snapshots').add(value); await audit(unitId, actor, 'insert', 'leave_balance_snapshots', ref.id, null, value, value.source_name); return json(res, 200, { id: ref.id });
    }
    if (action === 'admin_save_rule') {
      if (!body.name || !body.employee_category || !body.effective_from || !body.source_reference) throw bad('Profile name, category, effective date, and source reference are required.');
      if (body.effective_to && body.effective_to < body.effective_from) throw bad('Effective-to date cannot be before effective-from.');
      const prior = (await unitRows('rule_profiles', unitId)).filter(row => row.employee_category === body.employee_category); const end = body.effective_to || '9999-12-31';
      if (prior.some(row => body.effective_from <= (row.effective_to || '9999-12-31') && end >= row.effective_from)) throw bad('This effective date range overlaps an existing rule version for that category.', 409);
      const value = { unit_id: unitId, name: String(body.name), employee_category: String(body.employee_category), effective_from: String(body.effective_from), effective_to: body.effective_to || null, available_leave_types: Array.isArray(body.available_leave_types) ? body.available_leave_types : [], half_day_allowed: !!body.half_day_allowed, sanction_reference_required: !!body.sanction_reference_required, working_days: Array.isArray(body.working_days) ? body.working_days : [1, 2, 3, 4, 5], late_review_minutes: body.late_review_minutes ?? null, review_handling: body.review_handling || null, source_reference: String(body.source_reference), created_by_label: actor, created_at: now() };
      const ref = await db.collection('rule_profiles').add(value); await audit(unitId, actor, 'insert', 'rule_profiles', ref.id, null, value, value.source_reference); return json(res, 200, { id: ref.id });
    }
    if (action === 'admin_save_employee') {
      const code = String(body.employee_code || '').trim().toUpperCase(); const name = String(body.full_name || '').trim(); const designation = String(body.designation || '').trim(); if (!/^[A-Z0-9_-]{3,40}$/.test(code) || !name || !designation) throw bad('Enter an employee code, name, and designation.');
      const existing = await db.collection('employees').where('employee_code_hash', '==', sha256(code)).limit(1).get(); if (!existing.empty && existing.docs[0].id !== body.employee_id) throw bad('Employee code is already in use.', 409);
      const id = String(body.employee_id || db.collection('employees').doc().id); const ref = db.collection('employees').doc(id); const before = await ref.get(); if (before.exists && before.data().unit_id !== unitId) throw bad('Employee not found in this unit.', 404);
      const employee = { employee_code: code, employee_code_hash: sha256(code), full_name: name, designation, unit_id: unitId, is_active: body.is_active !== false, display_order: Number(body.display_order) || 0, employee_category: before.exists ? before.data().employee_category : 'Demo category', updated_at: now(), created_at: before.exists ? before.data().created_at : now() }; await ref.set(employee); await audit(unitId, actor, before.exists ? 'update' : 'create', 'employees', id, before.exists ? before.data() : null, employee); return json(res, 200, { employee: { id, ...employee } });
    }
    if (action === 'admin_import_employees') {
      const rows = Array.isArray(body.rows) ? body.rows : []; if (!rows.length || rows.length > 300) throw bad('Import between 1 and 300 employee rows.'); const seen = new Set();
      for (const row of rows) { const code = String(row.employee_code || '').trim().toUpperCase(); if (!/^[A-Z0-9_-]{3,40}$/.test(code) || !String(row.full_name || '').trim() || !String(row.designation || '').trim() || seen.has(code)) throw bad('Every imported row needs a valid, unique employee code, name, and designation.'); seen.add(code); }
      let saved = 0; for (const row of rows) { const code = String(row.employee_code).trim().toUpperCase(); const found = await db.collection('employees').where('employee_code_hash', '==', sha256(code)).limit(1).get(); const prior = found.empty ? null : { id: found.docs[0].id, ...found.docs[0].data() }; if (prior && prior.unit_id !== unitId) throw bad(`Employee code ${code} is assigned to another unit.`, 409); const id = prior?.id || db.collection('employees').doc().id; const value = { employee_code: code, employee_code_hash: sha256(code), full_name: String(row.full_name).trim(), designation: String(row.designation).trim(), unit_id: unitId, is_active: row.is_active !== false && String(row.is_active).toLowerCase() !== 'false', display_order: Number(row.display_order) || 0, employee_category: prior?.employee_category || 'Demo category', created_at: prior?.created_at || now(), updated_at: now() }; await db.collection('employees').doc(id).set(value); await audit(unitId, actor, prior ? 'import_update' : 'import_create', 'employees', id, prior, value); saved++; }
      return json(res, 200, { saved });
    }
    if (action === 'admin_roster_order') {
      const ids = Array.isArray(body.employee_ids) ? body.employee_ids.map(String) : []; const people = (await unitRows('employees', unitId)).filter(p => p.is_active); if (!ids.length || ids.length !== people.length || new Set(ids).size !== people.length || ids.some(id => !people.some(p => p.id === id))) throw bad('Roster order must include each active employee exactly once.');
      const batch = db.batch(); ids.forEach((id, index) => { const prior = people.find(p => p.id === id); if (prior.display_order === index + 1) return; batch.update(db.collection('employees').doc(id), { display_order: index + 1, updated_at: now() }); batch.set(db.collection('audit_log').doc(), { unit_id: unitId, actor_label: actor, action: 'reorder', record_type: 'employees', record_id: id, old_value: { display_order: prior.display_order }, new_value: { display_order: index + 1 }, created_at: now() }); }); await batch.commit(); return json(res, 200, { saved: ids.length });
    }
    if (action === 'admin_review_status_request') {
      const status = String(body.review_status || ''); if (!['approved', 'rejected', 'cancelled'].includes(status)) throw bad('Choose an allowed review outcome.'); const ref = db.collection('employee_status_requests').doc(String(body.request_id || '')); const snap = await ref.get(); if (!snap.exists || snap.data().unit_id !== unitId) throw bad('Request not found in this unit.', 404); const prior = snap.data(); const saved = { ...prior, review_status: status, reviewed_by_label: actor, reviewed_at: now(), review_note: String(body.review_note || '').trim() || null, updated_at: now() }; await ref.set(saved); await audit(unitId, actor, `request_${status}`, 'employee_status_requests', ref.id, prior, saved, saved.review_note); return json(res, 200, { request: { id: ref.id, ...saved } });
    }
    throw bad('Unknown action.');
  } catch (error) {
    console.error('NETRA Firebase Function error', error);
    return json(res, Number(error.status) || 500, { error: error.message || 'Request failed.' });
  }
});
