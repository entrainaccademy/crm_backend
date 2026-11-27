# ENTRAIN CRM backend

Configure `MONGODB_URI` and `JWT_SECRET` (at least 32 characters) in the backend environment. The API refuses to start without a strong JWT secret.

Accounts are created by a Super Admin, who chooses each user's role and temporary password. Public sign-up is disabled. To create the first administrator, set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` (at least 12 characters), then run `npm run bootstrap-admin`. Running that command again for the same Super Admin email updates that administrator's password without deleting data.

Start the API with `npm run dev` or `npm start`. The frontend uses `NEXT_PUBLIC_API_URL`, defaulting to `http://localhost:5000/api`. Sign in with the administrator account and create staff accounts in Users & Roles.

The four account roles are Super Admin, Data Analytics Manager, Team Lead, and Sales Executive. Super Admin can review all sales records and manage accounts, but cannot create leads. Data Analytics Manager can review sales records, create leads, and assign them to an active Team Lead or Sales Executive. Only one account can have the `Team Lead` role. That person can review the executives' work and update their own assigned leads and follow-ups, but cannot create leads or manage users. Sales Executive access remains limited to their own assigned work.

`npm run seed` replaces the demo collections. It requires `SEED_USER_PASSWORD` (at least 12 characters) and should only be run against a disposable demo database.

## Culinary website enquiry sheet

The sheet-to-CRM integration is implemented in `integrations/culinary-sheet.gs`. It reads the `Enquiries` tab of spreadsheet `1IXyn6uhkXHGGPQwlZBCBMflFtUJkF_zQSKQyXKETDug` every five minutes and sends new rows to a private CRM endpoint. The source sheet is never edited.

1. In the backend deployment, set `CULINARY_SHEET_SECRET` to a random secret of at least 32 characters and set `CULINARY_LEAD_OWNER_EMAIL=afeela@gmail.com`. That CRM account must be active and have the Data Analytics Manager, Team Lead, or Sales Executive role. Restart or redeploy the backend.
2. In the Google Sheet, open **Extensions > Apps Script**. Paste `integrations/culinary-sheet.gs`. Its CRM URL is set to `https://crm-backend-f48x.onrender.com/api/integrations/culinary`. In **Project Settings > Script properties**, set `CRM_SECRET` to the same secret. Do not put the secret in the sheet's cells or committed code.
3. Run `installCulinarySync` once and grant the required spreadsheet and outbound-request permissions. This verifies the CRM endpoint, creates one five-minute trigger, and imports existing rows starting at row 3. Row 2 is labelled `test` and is skipped by default. Set the optional `START_ROW` property before installation to choose a different first row. The `LAST_IMPORTED_ROW` script property records progress.

Each row is accepted at most once using a stable source key. New phone numbers create a Website lead assigned to the configured owner, preserving the submitted course and message. A repeated phone number adds the new enquiry as a note on the existing lead without changing its status or owner. The CRM assigns no course fee from the sheet. Failed rows stop cursor advancement and are retried; inspect Apps Script executions and backend logs if a run fails. Do not run the import against production until the owner account and start row have been reviewed.
