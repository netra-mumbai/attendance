import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

try {
  const env = await readFile(resolve(dirname(fileURLToPath(import.meta.url)), '..', '.env'), 'utf8');
  for (const line of env.split(/\r?\n/)) {
    const match = line.match(/^\s*(SUPABASE_URL|VITE_SUPABASE_URL|SUPABASE_SECRET_KEY)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '').replaceAll('\\:', ':');
  }
} catch { /* .env is optional when variables are already set. */ }

const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL)?.replace(/\/$/, '');
const serviceKey = process.env.SUPABASE_SECRET_KEY;
if (!supabaseUrl || !serviceKey) throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env or the environment.');
if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) throw new Error('Set GOOGLE_APPLICATION_CREDENTIALS to a Firebase service-account JSON file.');

initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'attendance-c7e9d' });
const db = getFirestore();
const tables = ['units', 'employees', 'attendance_records', 'leave_records', 'leave_balance_snapshots', 'audit_log', 'rule_profiles', 'employee_request_types', 'employee_status_requests', 'admin_login_names', 'admin_unit_access'];
async function readTable(table) {
  const rows = []; let offset = 0;
  while (true) {
    const response = await fetch(`${supabaseUrl}/rest/v1/${table}?select=*&limit=1000&offset=${offset}`, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
    if (!response.ok) throw new Error(`Could not export ${table} from Supabase (${response.status}).`);
    const page = await response.json(); rows.push(...page); if (page.length < 1000) break; offset += page.length;
  }
  return rows;
}
async function writeRows(collection, rows, idField = 'id') {
  for (let offset = 0; offset < rows.length; offset += 400) {
    const batch = db.batch();
    for (const row of rows.slice(offset, offset + 400)) {
      const id = row[idField]; if (!id) continue;
      batch.set(db.collection(collection).doc(String(id)), row);
    }
    await batch.commit();
  }
  console.log(`${collection}: ${rows.length} documents copied`);
}

const exported = {};
for (const table of tables) exported[table] = await readTable(table);
const assignments = new Map();
for (const row of exported.admin_unit_access) if (row.role === 'admin') assignments.set(row.username, [...(assignments.get(row.username) || []), row.unit_id]);
const accounts = exported.admin_login_names.map(row => ({ ...row, unit_ids: assignments.get(row.username) || [] }));

for (const table of tables) {
  if (table === 'admin_unit_access' || table === 'admin_login_names') continue;
  await writeRows(table, exported[table], table === 'employee_request_types' ? 'request_key' : 'id');
}
await writeRows('admin_login_names', accounts, 'username');
console.log('Migration finished. Existing Firebase documents with matching IDs were overwritten; sessions and rate-limit records were not copied.');
