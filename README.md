# NETRA - TAFSU Mumbai Attendance (Firebase branch)

This branch uses Firebase Hosting, Cloud Functions for Firebase, and Cloud Firestore. It does not use Supabase at runtime. Firestore web rules deny direct client reads and writes; the HTTP function uses the Firebase Admin SDK and enforces employee-code checks, salted Admin password verification, sessions, unit access, attendance validation, and audit records.

## Firebase project

- Project: attendance-c7e9d
- Hosting site: attendancenm
- Firestore database: (default), Mumbai (asia-south1)
- Function: netraApi, asia-south1

firebase.json rewrites /api/** to the function and other routes to the Vite app. src/firebase.ts initializes the Firebase web app config. Attendance data is accessed only through the function.

## Initial setup

Install and sign into the Firebase CLI, then create Firestore if it is not already created:

    firebase login
    firebase firestore:databases:create "(default)" --location asia-south1 --project attendance-c7e9d --delete-protection ENABLED

Cloud Functions deployment requires the Firebase project to use the Blaze pay-as-you-go plan. The emulator can run without deploying or changing the billing plan. Review Firebase billing and set budget alerts before deploying functions.

## Move existing data from Supabase

The migration script copies the current units, employees, attendance, leave, balances, rules, request types, status requests, audit rows, and Admin password verifiers and unit assignments. It does not copy Admin sessions or rate-limit counters. It is safe to rerun by document ID.

1. Create a Firebase service account key with access to the target Firestore database. Keep its JSON outside this repository.
2. Make sure the local ignored .env has SUPABASE_URL and SUPABASE_SECRET_KEY.
3. Set GOOGLE_APPLICATION_CREDENTIALS to that service-account JSON file.
4. Run from the repository root:

    $env:GOOGLE_APPLICATION_CREDENTIALS = 'C:\secure\firebase-service-account.json'
    npm --prefix functions run migrate:supabase

Do not commit the service-account JSON or share the Supabase secret. Verify the imported roster and Admin login before directing users to the Firebase deployment.

## Local development

The default local API address is http://127.0.0.1:5001/attendance-c7e9d/asia-south1/netraApi. Start Firebase emulators in one terminal, then Vite in another:

    firebase emulators:start --only hosting,functions,firestore
    npm run dev

The local Vite app uses the emulator URL by default. Set VITE_NETRA_API_URL in .env.local only if the emulator uses a different address.

## Deploy

After Firestore data is imported and the function is verified:

    npm run build
    firebase deploy --only firestore:rules,functions,hosting

The deployed app uses /api/netra-api through the Firebase Hosting rewrite. This app keeps its custom salted-hash Admin login and does not use Firebase Authentication.

## Main Firestore collections

- units, employees, attendance_records
- leave_records, leave_balance_snapshots, rule_profiles
- employee_request_types, employee_status_requests
- admin_login_names, admin_sessions, audit_log, rate_limits

## Firebase references

- [Cloud Functions for Firebase](https://firebase.google.com/docs/functions)
- [Cloud Firestore data model](https://firebase.google.com/docs/firestore/data-model)
- [Firestore security rules](https://firebase.google.com/docs/firestore/security/get-started)
- [Firestore database locations](https://firebase.google.com/docs/firestore/locations)
- [Firebase pricing plans](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)
