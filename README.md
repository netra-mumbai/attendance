# NETRA - TAFSU Mumbai Attendance

Mobile-first attendance entry with an employee-code-only User flow and Supabase Auth password-protected Admin access through owner-assigned usernames. The browser never reads employee or attendance tables directly. Admin API requests validate the Supabase Auth session and an Admin assignment for the selected unit in the Edge Function.

> **Prototype — synthetic data only.** Employee-code entry is self-reported and does not verify identity. Anyone who knows an active employee code can submit for that employee. Do not use real personnel or leave information until the department has approved hosting and data handling.

## Included

- Employee flow: active employee code, name/designation confirmation, Present or Late Arrival Intimation, server timestamp, and duplicate/approved-leave checks.
- Admin username/password sign-in through Supabase Auth. The Edge Function privately maps the username to its Auth account. No public signup, OTP, MFA, or employee email/password flow.
- Unit-scoped Admin dashboard with date and unit selectors, totals, searchable roster, attendance changes, leave management, employee add/edit/activate/deactivate/CSV import, rules, balances, reports, and audit history.
- Separate **Edit WhatsApp Message** page with in-memory edits, generated-message restore, copy, and device share. Message text and copy/share actions are never written to Supabase or audit logs.
- Database migration and a single Edge Function. App tables deny direct browser access; Edge Function calls require server-side Admin role and unit checks for Admin actions.

## 1. Create a Supabase project

Create a Supabase Free project for synthetic data. Copy the project URL and public publishable key from API settings. The publishable key is safe for the browser; it has no direct table privileges for app data.

In **Authentication → Settings / Providers**, disable **Allow new users to sign up**. The app has no signup page. Supabase Auth password verification is used only by Admins; NETRA asks Admins for a username.

## 2. Apply migrations

Run these SQL files in order from **SQL Editor**:

1. `supabase/migrations/202612290001_simple_code_access.sql`
2. `supabase/migrations/202612290002_admin_auth_message_drafts.sql`
3. `supabase/migrations/202612290003_untracked_whatsapp.sql`
4. `supabase/migrations/202612290004_admin_usernames.sql`

The first migration seeds one synthetic unit and demo employee codes `DEMO001` through `DEMO007`. The second adds unit-scoped Admin assignments. The third removes earlier report snapshot, edited-message, and share-history tables. The fourth adds the private username-to-Auth mapping used at sign-in. No message text or copy/share events are stored. RLS and grants deny direct browser access to employee, attendance, and leave tables. The Admin assignment table allows signed-in users to read only their own assignments and grants no insert/update access.

### Create the first Admin (owner-only)

1. In Supabase Dashboard, open **Authentication > Users > Add user**, enter the Admin email and a strong password, and create the user. The email is used internally by Supabase Auth; Admins sign into NETRA with a username. Keep public signup disabled.
2. In SQL Editor, look up that Auth user, assign the exact unit, and set the username. This owner-only operation is the supported way to create an Admin role:

```sql
select id, email from auth.users where email = 'admin@example.com';

insert into public.admin_unit_access(user_id, unit_id, role)
values ('AUTH_USER_UUID_FROM_QUERY', '10000000-0000-4000-8000-000000000001', 'admin');

insert into public.admin_login_names(username, user_id)
values ('netra', 'AUTH_USER_UUID_FROM_QUERY');
```

Replace the email and UUID with the Auth user's values. The username must be unique, 3-32 characters, and use lowercase letters, numbers, periods, underscores, or hyphens. Never add Admin creation or role promotion to the employee form. Admins cannot assign roles or create Auth users from this app.

To grant that Admin another unit, an owner inserts another `admin_unit_access` row. To revoke access, an owner deletes the assignment. The Edge Function checks the assignment for every Admin request.
## 3. Deploy the Edge Function

Install and link the Supabase CLI, then set the exact frontend origin. Supabase injects `SUPABASE_SECRET_KEYS` into Edge Functions; this function uses its `default` key, with `SUPABASE_SERVICE_ROLE_KEY` as a legacy fallback. Do not try to create custom secrets beginning with `SUPABASE_`—that prefix is reserved by the platform. Never put a server secret in frontend code, `.env`, or Cloudflare build variables.

```sh
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase secrets set ALLOWED_ORIGIN="http://localhost:5173"
supabase functions deploy netra-api --no-verify-jwt
```

The gateway JWT check is disabled so employee-code-only Users can call the function. The function maps Admin usernames privately to Supabase Auth accounts at login, validates passwords through Supabase Auth, then validates session tokens and unit Admin assignments before every Admin action. Employee code lookup and submission use server-side active-record checks and persistent rate limits. CORS is not authorization.

## 4. Run the frontend

```sh
npm.cmd install
```

Copy `.env.example` to `.env` and set only:

```dotenv
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLIC_PUBLISHABLE_KEY
```

Then run `npm.cmd run dev`. The app keeps the Supabase Auth session in memory; it does not persist the Admin password or service-role key to local storage. The Admin password is cleared from the form after sign-in.

## 5. Deploy the static frontend

Build with `npm run build`, publish the `dist` folder to a static host, and set only the Supabase URL and public publishable key as frontend build variables. `public/_redirects` supplies the SPA fallback. After the host URL is known, update `ALLOWED_ORIGIN` to that exact origin and redeploy the function.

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








