# NETRA - TAFSU Mumbai Attendance

Mobile-first attendance entry with an employee-code-only User flow and app-managed username/password Admin access. Admin passwords are stored as per-user salted PBKDF2-SHA256 hashes. The Edge Function issues short-lived opaque sessions and stores only their token hashes. The browser never reads employee, attendance, password-hash, or session tables directly.

> **Prototype — synthetic data only.** Employee-code entry is self-reported and does not verify identity. Anyone who knows an active employee code can submit for that employee. Do not use real personnel or leave information until the department has approved hosting and data handling.

The home page also publishes the active employee roster and each employee’s current attendance status without login, and provides WhatsApp copy and share actions. The share action opens WhatsApp with the formatted report; the person sharing it chooses the group and sends it. Do not use real personnel on a public deployment unless the department has explicitly approved publishing this information.

## Included

- Employee flow: active employee code, name/designation confirmation, Present or Late Arrival Intimation, server timestamp, and duplicate/approved-leave checks.
- Public home-page attendance board with current statuses and formatted WhatsApp copy/share actions. The public response includes only employee name, post, and status; employee codes and remarks are excluded.
- Admin username/password sign-in with salted password hashes and server-verified sessions. No Supabase Auth login, public signup, OTP, MFA, or employee email/password flow.
- Simple unit-scoped Admin workspace with Dashboard, Employees, Reports, and Account pages. Dashboard supports attendance updates; Employees supports add/edit/activate/deactivate and CSV import.
- Employee attendance reports for daily, monthly, yearly, or custom date ranges, with all-employee or selected-employee filters and CSV export.
- Database migration and a single Edge Function. App tables deny direct browser access; Edge Function calls require server-side Admin role and unit checks for Admin actions.

## 1. Create a Supabase project

Create a Supabase Free project for synthetic data. Copy the project URL and public publishable key from API settings. The publishable key is safe for the browser; it has no direct table privileges for app data.

NETRA does not use Supabase Auth for app sign-in. The Supabase publishable key is used only to invoke the Edge Function; Admin credentials and authorization checks stay server-side.

## 2. Apply migrations

Run these SQL files in order from **SQL Editor**:

1. `supabase/migrations/202612290001_simple_code_access.sql`
2. `supabase/migrations/202612290002_admin_auth_message_drafts.sql`
3. `supabase/migrations/202612290003_untracked_whatsapp.sql`
4. `supabase/migrations/202612290004_admin_usernames.sql`
5. `supabase/migrations/202612310001_employee_requests.sql`
6. `supabase/migrations/202612310002_custom_admin_passwords.sql`
7. `supabase/migrations/202612310003_extended_leave_catalog.sql`

The first migration seeds one synthetic unit and demo employee codes `DEMO001` through `DEMO007`. The second adds unit-scoped Admin assignments. The third removes earlier report snapshot, edited-message, and share-history tables. The fourth adds the private Admin username table. The fifth adds a configurable employee request catalog and date-ranged requests. Employees can record attendance, request leave, or report a duty with a remark. Only Admin-sanctioned leave is treated as approved leave. The sixth migration replaces Auth user IDs with username-scoped unit assignments, salted password hashes, and opaque Admin sessions. The seventh adds Compensatory Off, Joining Leave, Special Leave, and Station Leave Permission. Admin navigation is kept to Dashboard, Employees, Reports, and Account. Reports support daily, monthly, yearly, or custom ranges, employee selection, and CSV export. No message text or copy/share events are stored. RLS and grants deny direct browser access to employee, attendance, Admin password, and session tables.

### Add employee request options

Request buttons are loaded from `public.employee_request_types`. To add or deactivate an option, use Supabase SQL Editor as the project owner. `category` must be `attendance`, `leave`, or `duty`; leave options need a `leave_type`. `attendance` options currently support only `present` and `late_intimation`. Leave and duty choices accept a start date, end date, and employee remark.

```sql
insert into public.employee_request_types
  (request_key, label, category, leave_type, description, requires_date_range, display_order)
values
  ('field_visit', 'Field Visit', 'duty', null, 'Report an approved field visit.', true, 35);

-- To hide an option without deleting old requests:
update public.employee_request_types set is_active = false where request_key = 'field_visit';
```

The seeded leave list is a configurable starting set, not a statement that every type applies to every employee. Confirm the applicable Central Government / department rules and update versioned Admin rule profiles before using real leave data.

### Admin passwords and assignments

Passwords are stored as a 16-byte random salt and a PBKDF2-SHA256 verifier with 600,000 iterations. Passwords cannot be viewed after saving. Signed-in Admins can change their password in **Admin → Account**. The existing Admin account is migrated to this custom login flow. Admin assignments are scoped by username in `admin_unit_access` and checked by the Edge Function on every request. Additional Admin account provisioning remains owner-managed; never insert a plaintext password or expose role creation to the employee flow.
## 3. Deploy the Edge Function

Install and link the Supabase CLI, then set the exact frontend origin. Supabase injects `SUPABASE_SECRET_KEYS` into Edge Functions; this function uses its `default` key, with `SUPABASE_SERVICE_ROLE_KEY` as a legacy fallback. Do not try to create custom secrets beginning with `SUPABASE_`—that prefix is reserved by the platform. Never put a server secret in frontend code, `.env`, or Cloudflare build variables.

```sh
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase secrets set ALLOWED_ORIGIN="http://localhost:5173"
supabase functions deploy netra-api --no-verify-jwt
```

The gateway JWT check is disabled so employee-code-only Users and public attendance can call the function. Admin passwords are checked against salted PBKDF2-SHA256 hashes. Opaque Admin sessions expire after 12 hours and are checked against username/unit assignments on every protected action. Employee code lookup and submission use server-side active-record checks and persistent rate limits. CORS is not authorization.

## 4. Run the frontend

```sh
npm.cmd install
```

Copy `.env.example` to `.env` and set only:

```dotenv
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLIC_PUBLISHABLE_KEY
```

Then run `npm.cmd run dev`. Admin sessions stay in page memory and are not persisted to local storage. The password is cleared from the login form after sign-in.

## 5. Deploy the static frontend

Build with `npm run build`, publish the `dist` folder to a static host, and set only `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` as frontend build variables. For Appwrite, set these in the site's build environment before creating a deployment. `public/_redirects` supplies the SPA fallback. Set the exact site origin in the Supabase function environment; multiple origins can be comma-separated:

```sh
supabase secrets set --remote=dmlkqyyhuqclxoppuyjq ALLOWED_ORIGIN="https://attendance.appwrite.network"
```

### Firebase Hosting alternative

The `firebase-deploy` branch contains Firebase Hosting configuration for project `attendance-c7e9d` and Hosting site `attendancenm`. It serves the same Vite build from `dist` and rewrites application routes to `index.html`. The Firebase web app is initialized from `src/firebase.ts`. The app still uses Supabase for its data and Admin API, so provide `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` before building. From this branch, run `npm run build` and `firebase deploy --only hosting`. Add the Firebase Hosting origin to Supabase `ALLOWED_ORIGIN` if the deployed site uses a different URL.

## Employee CSV format

The Employees page accepts CSV headers `employee_code,full_name,designation,is_active,display_order`. Employee codes are normalized to uppercase and must be unique. Imports are performed by an authenticated Admin for the currently selected unit and each created/updated employee is audited.

## WhatsApp behavior

The generated message keeps the existing report wording and footer. Admins can edit any text in **Edit WhatsApp Message**; those edits live only in page memory and may be discarded on refresh or close. Restore Generated Message asks for confirmation. Copy and share actions create no database records, audit entries, analytics, or share history. Native device sharing opens the system share sheet; the Admin selects WhatsApp and the group, then taps Send. When native sharing is unavailable, the app copies the text and instructs the Admin to paste it into WhatsApp. NETRA does not use WhatsApp APIs and cannot confirm sending or delivery.

## Data and operating limits

- Employee-code access is a bearer-code check, not identity verification. Inactive codes stop working immediately because lookup checks `is_active` on every request.
- Admin actions are scoped to units listed in `admin_unit_access`. User actions remain employee-code-only and expose only the matching employee's own information.
- Attendance corrections require a reason. Employee changes, leave changes, roster changes, and Admin attendance corrections remain audited with the authenticated Admin identity. WhatsApp copy/share actions are not logged.
- Leave dates are inclusive. Only sanctioned leave appears as approved leave. Leave type and private notes are not included in generated WhatsApp text.
- No email delivery, paid messaging, WhatsApp Business/Cloud API, or browser automation is used. Supabase Free projects may pause and do not include automatic backups; keep synthetic demo data only until the department approves a suitable operational environment.








