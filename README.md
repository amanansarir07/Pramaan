# Pramaan | Catalyst 2026

Pramaan is a local student registration and evidence-review workspace for institutional staff. The Catalyst demonstration uses fictional students and clearly labeled synthetic supporting documents.

## Problem and solution

Staff may have to reconcile registration forms with several supporting documents. Different spellings, unclear scans, and dates written in different calendars can make inconsistencies hard to spot and decisions hard to trace.

Pramaan keeps the registration, supporting files, extracted text, comparison findings, and review history together. It points staff to the values and documents behind a finding. A reviewer can record a resolution or request corrections before approving a registration. Agreement between fields does not establish a document's authenticity.

## Architecture and stack

```text
Browser (React, TypeScript, Vite, Tailwind CSS)
  |  same-origin /api requests
  v
Express / TypeScript API on IPv4 loopback
  |-- SQLite via node:sqlite (records, files, sessions, reports, audit)
  |-- Local extraction worker (PDF.js, Tesseract.js, native canvas)
  |-- Deterministic comparison (including table-based calendar conversion)
  '-- Optional advisory provider (disabled in the demo)
```

The frontend uses cookie-backed authentication and the API checks roles and CSRF tokens. SQLite migrations run at startup. The dashboard and registration workspace query the database. Supporting files stay in SQLite and previews require an authorized session. See the [backend guide](backend/README.md) for API details.

## Implemented features

| Role | Typical tasks |
| --- | --- |
| Registration Officer | Create and edit drafts, attach and preview files, submit for verification, and address requested corrections |
| Reviewer | Inspect original evidence, correct extracted fields, run verification, resolve findings with notes, and approve |
| Administrator | Create staff accounts, set roles, reset passwords, and enable or disable access |

Registrations move through Draft, Documents uploaded, Verification pending, and Under review. A reviewer can send a case to Corrections required or approve it. Unresolved mandatory findings and stale verification block approval. The audit history records decisions, and approval locks the evidence. The dashboard shows counts, recent activity, and tasks for the signed-in role.

### Extraction, rules, and optional AI

| Method | What it does |
| --- | --- |
| PDF text extraction | PDF.js reads embedded text and preserves the original extracted text. Pages with embedded text have no OCR confidence score. |
| Local OCR | Tesseract.js with English and Nepali models reads images and scanned PDF pages. Confidence belongs to the page where it is available. Labeled field candidates and reviewer corrections are kept separately. |
| Deterministic rules | Compare recorded names, schools, dates, guardian names, and relevant references. Normalize case, spaces, spelling variants, and transliteration. Convert explicitly labeled, supported B.S. dates with a table and round-trip check. Flag conflicts, ambiguity, and missing evidence. |
| Optional AI advisory | A configured, compatible Chat Completions provider can return one of a small set of observations about ambiguous name pairs. It receives at most four pairs per run. It cannot change deterministic findings or approve a case. The demo disables the provider by default. A synthetic trial requires explicit opt-in. |

## Install and run locally

Use Node.js 22.20 or a newer compatible version, npm, and a modern browser. The first install requires access to the npm registry. The OCR language models are installed from the lockfile and need no runtime network download.

From the repository root:

```sh
npm run install:local
npm run build
npm test
```

For a clean Catalyst rehearsal, initialize a named run and start it:

```sh
npm run demo -- init catalyst-stage
npm run demo -- start catalyst-stage
```

Open [the demo](http://127.0.0.1:5180/) in a browser. The launcher serves the compiled frontend with Vite preview and the compiled backend on port 4100. Both listen on IPv4 loopback. Stop them with Ctrl+C. If these ports are busy, set `PRAMAAN_DEMO_WEB_PORT` and `PRAMAAN_DEMO_API_PORT` before initializing a fresh run.

Use one Vite preview per checkout. Different port settings do not remove Vite's per-project preview lock.

Initialization creates a separate SQLite database, three staff accounts, and synthetic files under the ignored `.demo/<run>/` directory. It uploads each file and polls the actual extraction worker before verifying. Start the same run to keep its state, or initialize a new name for a clean copy. A run that failed initialization cannot be started. Use a different name after fixing the reported problem.

For ordinary development, copy [backend/.env.example](backend/.env.example) to `backend/.env`, supply a random session secret, and use two terminals:

```sh
npm --prefix backend run dev
npm --prefix frontend run dev
```

Open [the development frontend](http://localhost:5173/). The backend defaults to port 4000. For demo accounts in the ordinary development database, follow the [backend account seeding instructions](backend/README.md#development-demo-accounts).

### Class 10 to Grade 12 demo

Run `npm run build`, `npm run demo -- init-class10 grade12-baseline`, then `npm run demo -- start grade12-baseline`. The launcher creates a separate SQLite database under `.demo/grade12-baseline` with 20 synthetic Class 10 records. Local staff credentials are in that run's `accounts.json`.

Import the [Grade 12 upload workbook](outputs/pramaan-grade12-registrations/Grade-12-Upload.xlsx) using **Registrations → Import Excel → Import and verify**. The default cohort gives 18 approvals and two flags on different students: a transposed day (`21` instead of `12`) and `Akash` instead of `Aakash`. **Review flag** puts the Grade 10 reference and original Grade 12 submission side by side. The [Grade 10 reference workbook](outputs/pramaan-grade12-registrations/Grade-10-Reference.xlsx) mirrors the seeded data. The [demo bundle](outputs/pramaan-grade12-registrations/Grade-12-Demo-Files.zip) includes both workbooks and supporting PDFs.

To refresh the Grade 10 records in an existing local demo, run `npm run demo -- refresh-class10 <run-name>`. The command updates the fictional reference records in that run's SQLite database. Use **Clear all records** and re-import the Grade 12 workbook to demonstrate a fresh comparison.

To repeat the import, sign in as the local demo admin and select **Registrations → Clear all records → Clear all registrations**. The reset clears the working cohort, uploaded evidence, invitation responses and submission checks. It keeps the Grade 10 reference records and staff sign-ins. Use **View dashboard** to show the cleared counts.

In **Flagged students**, select **Student link → Preview student SMS → Open link as student**. The preview uses the same message as live SMS and opens a working private link. The student sees the flagged fields, proposes corrections and can attach supporting proof. Use **Awaiting student** and **Corrections to review** to track responses. The admin can accept, reject or return a change after reviewing the proposal and any attachment. Pramaan rechecks accepted changes before approval. Staff may also use **Review flag** to choose a source value directly. In a run with a configured gateway and public HTTPS origin, new flagged imports with phone numbers queue one automatic invitation.

Open **Approved registrations → Download all approved Excel** for a workbook generated from the current approval snapshots. The download becomes available after the first approval and includes each later approval. Use **Final submission check** to validate a specific cohort spreadsheet before submitting it.

The local lookup uses the exact normalized Student ID within the registration's school scope. It compares names, birth date, guardian names and the SEE symbol number. The Grade 12 school name is not compared against the Class 10 school. With no matching historical record, the workspace displays that state and retains the document workflow. The Class 10 comparison runs locally with deterministic rules. A future authorized API importer can populate the same repository after validating and mapping a stable school identifier and student ID. No external Class 10 API is connected today.

## Environment configuration

| Setting | Scope and default |
| --- | --- |
| `PORT` | Backend listener. Defaults to `4000`. |
| `DATABASE_PATH` | SQLite path. Defaults to `backend/data/pramaan.sqlite`. Relative values resolve from the backend directory. |
| `SESSION_SECRET` | Required for normal startup. Set a random value of at least 32 characters in the ignored backend environment file. |
| `APP_ORIGIN` | Exact browser origin for request validation. Use `http://localhost:5173` in ordinary local development. Production mode requires an HTTPS origin. |
| `NODE_ENV`, `SESSION_COOKIE_SECURE`, `SESSION_TRUST_LOOPBACK_PROXY` | Control production mode, Secure cookies, and whether a trusted local proxy supplies the HTTPS indication. Use the example values locally. |
| `DOCUMENT_CATEGORIES` | Optional JSON array of provisional document category IDs and labels. |
| `VERIFICATION_AI_URL`, `VERIFICATION_AI_MODEL`, `VERIFICATION_AI_API_KEY` | Optional advisory backend settings. Leave all three unset for deterministic-only verification. |
| `PRAMAAN_API_ORIGIN` | Vite API proxy target. Defaults to `http://127.0.0.1:4000`. Set this in the frontend process environment when using another backend port. |
| `PRAMAAN_DEMO_WEB_PORT`, `PRAMAAN_DEMO_API_PORT` | Ports saved when initializing a named demo. Default to `5180` and `4100`. |
| `PRAMAAN_DEMO_SEED`, `DEMO_ADMIN_PASSWORD`, `DEMO_OFFICER_PASSWORD`, `DEMO_REVIEWER_PASSWORD` | Opt-in and separate passwords for the ordinary development seeder. The named demo launcher generates its own credentials. |

## Demo walkthrough

Sign in to the local synthetic demo with `admin` / `password`. The local launcher gives this account registration, review, final submission and staff management permissions. Use `npm run demo -- reset-admin <run-name>` to update the admin login on a named local demo that is already running. The generated officer and reviewer passwords are in `.demo/<run>/accounts.json`. For a public SMS trial, first set a strong admin password in User Management. `scenarios.json` contains links to the prepared cases, and `documents/` contains the downloadable artifacts.

| Case | What to show |
| --- | --- |
| A · All fields match | Open **All findings** in the verification report. Both date representations resolve to 2067-01-01 B.S. and 2010-04-14 A.D. |
| B · Date of birth mismatch | Compare the dates from both source PDFs and show the required review finding. |
| C · Different name spellings | Compare Mira with Myra and show the possible mismatch. |
| D · Missing information | Open the incomplete PNG scan and show the evidence gaps in the default verification view. |
| E · Human resolution | Open the approved example and show source evidence, accepted values, resolution notes, and saved verification reports. |

For a live workflow with fresh fixtures, sign in as the officer and create **Synthetic Kiran Sample** at **Synthetic Example Academy**, grade **12**, academic year **2026**. Upload the two `synthetic-e-*.pdf` files as **Previous academic record** and submit. Sign in as Reviewer, open the registration, and run verification once extraction is complete. Choose the accepted school value for both findings, add review notes, and confirm approval. Open **Approved values** to see the saved decision and **Saved verification reports** to inspect the underlying evidence. Older demo runs retain their original fixtures and legacy approvals.

## Known limitations and planned work

- Synthetic documents are the scope of this demo. Document categories are provisional and do not represent Nepal's official registration requirements.
- Scans with poor lighting, unusual fonts, handwriting, or complex layouts can produce incomplete or incorrect extraction. On mixed pages, an incomplete set of labeled fields and a raster image trigger OCR. The synthetic benchmark below measures specific fixtures. It does not establish accuracy on school documents.
- Dates need a clear calendar marker and year-month-day order. The B.S. conversion range is 1975–2083 B.S. The engine flags out-of-range and ambiguous dates for human review.
- Every discrepancy requires a value decision. Evidence gaps require a reviewer to acknowledge the gap and explain why approval can proceed. Student photographs do not contribute text evidence.
- The local demo uses a single SQLite database and a local extraction worker. There is no production deployment, formal audit, retention policy, or recovery plan in this repository. Production privacy and operational controls require separate work before using real student records.
- The advisory adapter exists but was not exercised against a live provider for this demonstration. Document authenticity and fraud detection remain outside the implemented scope.

## Import a synthetic Grade 12 cohort

Sign in as a Registration Officer. Open **Student registrations → Import Excel** and download the provisional template. Select a worksheet and header row, check the column mapping, then select **Preview rows**. Expand any row to inspect all mapped values. **Import drafts** saves the whole sheet in one transaction. Fix flagged rows in Excel and select the workbook again. A failed validation saves no students.

- Required for imports are student ID, student full name, school name (current institution), class / grade and academic year. Manual registrations can still omit the student ID.
- Optional fields include a Nepali name, previous school, SEE symbol number, guardian name, contact phone and date of birth. Pair dates with an explicit AD or BS calendar. Enter dates as YYYY-MM-DD text. Keep ID, symbol and phone columns in text format to retain leading zeros. Paste plain values instead of formulas.
- Use one unencrypted, macro-free .xlsx workbook up to 2 MiB, 8 MiB expanded, 200 archive entries, 10 worksheets, 64 columns and 500 student rows on the selected sheet. Choose a header in rows 1–20.
- A normalized current school name, starting academic year and student ID identify a student within this demo. Reordering or re-uploading a cohort never overwrites existing records. Remove existing rows before adding new students. Imported identity fields are locked in the form. This is a duplicate check, not an institution access boundary.
- SQLite retains the batch ID, importing officer, timestamp, sheet, row and original mapped values. The workbook itself is discarded. Verification uses current registration values and shows the source row. Birth date and guardian name join student and school names in comparisons when supplied. The SEE symbol number is not assumed to be a generic document reference. The previous school, alternate name, grade, year and contact are not independently verified.

For a synthetic mismatch exercise with freshly generated scenario A documents, enter student ID **00017**, **Synthetic Anika Sample**, **Synthetic Example Academy**, grade **12**, year **2026**, birth date **2010-04-15**, calendar **AD**. Upload both scenario A documents manually to the imported draft. After submission and extraction, verify as Reviewer. The documents agree on 2010-04-14, one day earlier than the spreadsheet. Older demo directories can contain different fixtures.

## Assign documents from the queue

As a Registration Officer, open **Student registrations → Document queue**. Select a category and choose multiple files. Review each original and the extracted evidence before confirming an assignment. The queue suggests a registration when a labeled student ID or SEE symbol number agrees with another field such as the name or birth date. Shared identifiers, conflicting evidence and incomplete extraction may require searching for the registration manually. The confirmation moves the original and its extraction to the registration and records the officer in the audit history.

Use labeled identifiers such as Student ID or SEE Symbol Number on synthetic documents for the demonstration. OCR supports a limited set of labels. A name match alone can surface candidates for review. Approved registrations are excluded from suggestions and protected against assignment. All registration officers share the local queue.

## Student confirmation and corrections

Open a registration as a Registration Officer and use **Student confirmation → Create link in local outbox**. Copy the private link when it is issued, or open it in a separate browser context to rehearse. The link expires in 48 hours, can receive one response, and becomes invalid if staff revoke it, replace it, edit the registration, change its supporting files, or approve it. Opening the link leaves it usable. The local demo uses fictional students and disables SMS. A loopback link works on the same computer.

Students can confirm the registration or propose changes with an explanation and one optional PDF, JPG or PNG up to 5 MB. They see the displayed registration fields and the categories of documents on file. Staff can see the receipt, original and proposed values, and download the separate attachment. A student response leaves the registration untouched. Applying individual proposed changes belongs to the subsequent staff review workflow.

To enable SMS, configure an HTTPS APP_ORIGIN and a trusted HTTPS endpoint in STUDENT_SMS_WEBHOOK_URL. Set STUDENT_SMS_WEBHOOK_KEY to the gateway bearer credential. Pramaan sends a JSON POST with to and message fields. A successful HTTP response records provider acceptance. Provider delivery receipts are not integrated. If dispatch fails or times out, staff can issue a replacement link and send it again. The replacement revokes the old link. A provider must be configured and tested before relying on SMS.

## Follow-up and correction decisions

Use **Student follow-up** on the dashboard for filtered lists of unanswered invitations, expired links, delivery issues, student proposals, returned requests, and approval snapshot readiness. The officer's dashboard also links to the unassigned document queue. An approval with saved values is eligible for the later export workflow. This phase does not reconcile a submission spreadsheet.

A reviewer can open a student's original imported row, compare the submitted values and evidence with the registration and extracted fields, and accept, reject or return each proposed field. Accepted values and the reviewer decisions are saved together. Imported school and academic year are locked when a change would alter the imported student's identity. Refresh a changed case before deciding. When requesting another response, write a note that can be shared with the student. The officer sends the replacement invitation.

Submitted records are compared automatically once text extraction is complete. Student replies and changes to evidence can queue another comparison. Automatic comparisons are deterministic. Reviewers can run verification manually for the configured AI advisory. Approval requires a current report, resolution of required findings, and a decision on outstanding student corrections.

One reminder becomes due 24 hours after an invitation is issued. The demo records it in the local outbox. With SMS enabled, the reminder refers students to their original link. A reply or revocation cancels scheduled reminders. The worker records a dispatch attempt before sending. If a process stops mid-dispatch or the provider response is uncertain, the case goes to staff follow-up instead of being sent again automatically. Live SMS remains untested.

## Final submission check

Open **Student registrations → Final submission check** and choose an imported batch or a group of manual registrations from the same school and academic year. Download the approved workbook. Its rows come from saved approval snapshots, including reviewer decisions. It uses a provisional Grade 12 column layout, preserves text IDs and Nepali spelling, and excludes contact phone numbers. The export contains only students with approval snapshots. A cohort with any incomplete review or missing approved identity cannot be marked ready.

Upload the actual .xlsx file intended for submission. Use one worksheet, up to 500 rows, and the export headers on the first row. The check can reconcile rows in any order. It flags missing and extra students, duplicates, unapproved records, missing headers, formulas and unsupported cell types. For birth dates, supply text and an explicit AD or BS calendar. The checker accepts dates that represent the same day using the supported calendar conversion. Paste values into text-formatted cells.

The report identifies the cohort, saved approval versions, checked file fingerprint and size, worksheet, check time, row counts, and issues with cell locations and expected and supplied values. Download it as JSON. The latest successful check applies only to that exact file and approval baseline. Recheck after editing the file or changing the cohort. Pramaan does not send the workbook to an external institution.

## Bilingual extraction and AI advisory test

Run `npm --prefix backend run test:intelligence` on Node 22 from the repository root. The suite runs local PDF.js and Tesseract extraction and a loopback mock advisory provider. In the Windows demo environment, the observed field counts were:

| Synthetic fixture | Exact | Missing | Incorrect or uncertain | Unexpected |
| --- | ---: | ---: | ---: | ---: |
| English PDF table | 2 | 0 | 0 | 0 |
| Mixed text-and-image PDF | 3 | 0 | 0 | 0 |
| Slightly skewed English scan | 2 | 0 | 0 | 0 |
| Nepali Devanagari scan | 3 | 0 | 0 | 0 |

An exact extraction has one candidate matching the fixture value. Nepali fixture rendering depends on an installed font such as Nirmala UI or Noto Sans Devanagari. These examples contain printed, labeled synthetic fields. The test results do not measure performance on school records. The review screen shows the extraction method for new candidates and labels Tesseract confidence as a page-level score. Complex tables, handwriting, poor scans and unlabelled fields still need human review. Previously extracted documents retain their stored results.

To try the optional advisory against a configured provider, use a synthetic-only demo run. Set PRAMAAN_DEMO_SYNTHETIC_AI=1 and the three VERIFICATION_AI environment variables before starting that run. Initialization stays offline. The provider can return a narrow observation about selected ambiguous name pairs. It cannot change a deterministic finding or approve a registration. The tests verify request shape, one bounded retry on a transient failure, and rejection of invalid replies using a mock provider. Live AI and SMS delivery have not been verified.

## Grade 12 presenter rehearsal and provider trials

The [presenter guide](PRESENTER_GUIDE.md) contains a repeatable Grade 12 rehearsal, the steps to reproduce the workbook failure at I2, and setup instructions for optional synthetic image and SMS trials. The local rehearsal uses fictional documents and a copyable student link. External trials require your provider and, for SMS, an HTTPS origin and a test phone.

## Automatic vision evidence

To enable automatic vision on academic records, set PRAMAAN_VISION_PIPELINE=1 and configure VERIFICATION_AI_URL, VERIFICATION_AI_API_KEY and VISION_AI_MODEL. The provider must support Chat Completions with image inputs and JSON schema responses. VISION_DOCUMENT_CATEGORIES can override the default previous-academic-record category with a comma-separated list. Enable it only for documents authorized for that provider. The local launcher leaves automatic vision disabled by default.

Pramaan reads eligible files in the document queue and on direct upload. Vision candidates include a page, quoted text, and model-reported field confidence. Local text extraction still runs. The queue requires human confirmation for conflicting or low-confidence candidates, and assignment reuses saved results. Verification flags confidence below 75% or disagreements with local extraction. Approval requires a staff decision. Provider failure leaves the local OCR results available and a status explains the fallback.
