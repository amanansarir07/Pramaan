# Pramaan backend

## Local setup

Use Node.js 22.13 or later. The backend uses the built-in [Node.js SQLite driver](https://nodejs.org/download/release/v22.13.0/docs/api/sqlite.html).

1. Run `npm install` from this directory.
2. Copy `.env.example` to the ignored `.env` and set a random `SESSION_SECRET` of at least 32 characters. The defaults are port 4000 and `backend/data/pramaan.sqlite`. Relative `DATABASE_PATH` values resolve from the backend directory.
3. Run `npm run dev`. To run the compiled server, use `npm run build` followed by `npm start`.

Startup creates the database directory and applies any pending migrations before serving requests. Run `npm run db:migrate` to initialize or upgrade the database without starting the server. The command is safe to rerun. Migrations run in order inside a transaction and record their version with SQLite’s `user_version`.

Registrations persist across restarts when the same database file is used. Use synthetic student information while developing and testing this workspace.

## Registration API

| Endpoint | Response |
| --- | --- |
| `GET /api/registrations` | `200` with an array, newest first |
| `POST /api/registrations` | `201` with the created Draft, or `400` with validation errors |
| `GET /api/registrations/:id` | `200` with the registration, or `404` when it is missing |

Send `studentFullName`, `schoolName`, `grade` and `academicYear` as JSON strings. The academic year accepts a four-digit year such as `2026` or consecutive years such as `2026-2027`. The server assigns the ID and status.

SQLite stores creation and update timestamps in UTC. The API response fields are unchanged.

## Supporting documents

Open a registration to access its supporting documents. Registration Officers upload and delete documents. Reviewers and Registration Officers can preview them after signing in. The backend listens on IPv4 loopback for local development. Use synthetic files.

Document categories are provisional for Catalyst. To configure them, set `DOCUMENT_CATEGORIES` in `.env` to a JSON array of objects with unique lowercase slug IDs and labels, then restart the backend. Existing uploads keep their saved category labels.

```dotenv
DOCUMENT_CATEGORIES='[{"id":"other","label":"Other supporting document"}]'
```

Uploads accept PDF, JPG, JPEG and PNG files up to 10 MB per file. The backend checks the extension and signature, generates a unique storage name, and stores the bytes and metadata together in the local SQLite database. The database and its sidecar files are ignored by Git. Previews are served through a registration-scoped endpoint and opened with the browser’s native viewer.

| Endpoint under `/api/registrations/:registrationId/documents` | Response |
| --- | --- |
| `GET /` | `200` with configured categories, size limit, and saved metadata |
| `POST /` | `201` with metadata. Send multipart fields `categoryId` and `file` |
| `GET /:documentId/preview` | `200` with inline file bytes |
| `DELETE /:documentId` | `204` after deleting the saved document |

## Local OCR and corrections

Run `npm install`, then start the backend as usual. The npm dependencies include PDF.js, the platform-specific canvas binding, Tesseract.js and its English (`eng`) and Nepali (`nep`) models. Extraction runs on this machine without a Tesseract executable, an external OCR API, or a runtime download of language data. Existing and newly uploaded documents are queued automatically.

PDF pages with embedded text use PDF.js directly. Images and PDF pages without readable embedded text use OCR. The local worker accepts PDFs up to 20 pages and OCR images up to 20 megapixels and 10,000 pixels on either axis. An extraction may take up to two minutes. Page confidence scores, when available, come from Tesseract and do not establish the correctness of individual fields. Pages with an embedded text layer have no OCR score. Image regions on a page with usable embedded text are not OCRed separately.

Open **Review text** on a document to compare the source, candidates and original text. Candidate values come from recognized English and Nepali labels. Unlabeled fields can be missing, and recognition of names, diacritics, digits and reference numbers varies with image quality. A calendar is shown only when it is explicit in the extracted text or selected by the reviewer. Dates are retained as written without conversion.

Sign in as a Reviewer to save OCR corrections. SQLite keeps correction revisions separately from the original extraction, and the audit trail records the signed-in reviewer. Saving a correction does not alter registration data or perform verification.

| Endpoint under `/api/registrations/:registrationId/documents/:documentId/ocr` | Response |
| --- | --- |
| `GET /` | Extraction status, results and latest correction |
| `POST /retry` | Queues a failed extraction |
| `PUT /review` | Saves a correction revision for an authenticated Reviewer using the current revision |

## Cross-document verification

Open a registration, choose **Cross-document verification**, and run a comparison. The backend compares the registration’s name and school with document evidence and compares dates, guardians, and references across documents. Reviewer corrections take precedence for their document, including values deliberately left blank. Findings retain the source values and any available page-level OCR confidence. A match only indicates agreement between recorded fields.

Name comparisons normalize Unicode, case and whitespace, then look for minor spelling changes, reordered personal names and Latin–Devanagari variants. These near matches are flagged for review. Document references are compared within the same specific category. Differences there still need confirmation that both files cite the same record. Different categories and the generic Other category are treated as insufficient for reference comparison.

Date comparison requires an explicit calendar and unambiguous year-month-day order. Bikram Sambat conversions use the pinned, table-based `ad-bs-converter` library for 1975–2083 B.S., with a round-trip validity check. Ambiguous, unsupported and invalid dates are flagged. Reference dates used in testing included the New Year dates in the [Nepal Rastra Bank 2080 holiday list](https://www.nrb.org.np/contents/uploads/2023/03/Holiday-list-2080-english.pdf) and [2081 holiday list](https://www.nrb.org.np/contents/uploads/2024/03/2081-BS-list-of-holidays-English.pdf).

The latest report is stored in SQLite. New evidence and corrections mark it out of date. Deleting a source document clears the saved report. Read or run a report with `GET` or `POST /api/registrations/:registrationId/verification`.

Run `npm run test:verification` to check the calendar fixtures, normalization, reference scoping, and advisory behavior.

For optional AI observations, configure `VERIFICATION_AI_URL`, `VERIFICATION_AI_MODEL` and `VERIFICATION_AI_API_KEY` in the ignored `.env`. The built-in adapter expects a Chat Completions endpoint and model that support strict JSON-schema responses. With a provider enabled, up to four ambiguous name pairs per run are sent as structured values. Whole documents, original OCR text, filenames, IDs, dates and reference numbers are kept out of provider requests. The adapter accepts only a fixed observation enum, so responses cannot change the deterministic finding or supply confidence scores. When no provider is configured, deterministic verification remains available.

## Institutional review

This is a local demonstration workflow. Use synthetic records only. A Registration Officer submits and resubmits cases. A Reviewer verifies evidence, requests corrections, records decisions and approves registrations. Audit attribution comes from the signed-in account. Displays on pre-authentication records retain their legacy attribution.

Upload a document to move from Draft to Documents uploaded. Submit for verification, wait for all supporting documents to complete extraction, then run verification to enter Under review. Resolve each mismatch or possible mismatch with a human note before approving. Insufficient information remains visible in the summary. To request corrections, record a note and update supporting documents or extracted fields before resubmitting. Resolutions apply to the evidence that was reviewed.

Approval locks documents, OCR corrections and verification reruns. The audit history records workflow changes, document activity, extraction outcomes, verification runs and reviewer decisions. Human decisions remain separate from AI observations and do not establish document authenticity.

The workspace API uses `GET /api/registrations/:registrationId/review` and `POST /api/registrations/:registrationId/review/actions`.

Run `npm run test:review` to test the correction cycle and approval checks with synthetic records.

## Authentication and role access

| Role | Access |
| --- | --- |
| Administrator | Create accounts, assign roles, reset passwords, and enable or disable access |
| Registration Officer | Read registration evidence, create and edit registrations before submission or during corrections, manage supporting files, and submit or resubmit |
| Reviewer | Read registration evidence, run verification, correct OCR results, request corrections, resolve findings, and approve registrations |

Passwords are salted and hashed with Node.js scrypt. Express Session uses a SQLite store, an eight-hour authenticated session limit, rotation on sign-in and server-side destruction on logout. Account edits revoke the edited account’s active sessions. Signed cookies are HTTP-only and SameSite=Strict. State-changing API requests require a session-bound CSRF header, including sign-in and logout. Sign-in allows eight attempts per account and source address and forty attempts per source address within fifteen minutes.

For an HTTPS deployment, set `NODE_ENV=production` and set `APP_ORIGIN` to the exact frontend HTTPS origin. Production mode always uses Secure cookies. Enable `SESSION_TRUST_LOOPBACK_PROXY=true` only when a trusted local TLS proxy supplies the forwarded protocol. The local tests are for the Catalyst demonstration and do not establish production readiness.

### Development demo accounts

Create an ignored `.env.demo.local` containing the settings below and replace each password placeholder with a different strong local value. Run `npm run auth:seed-demo` from the backend directory.

```dotenv
NODE_ENV=development
PRAMAAN_DEMO_SEED=true
DEMO_ADMIN_PASSWORD=
DEMO_OFFICER_PASSWORD=
DEMO_REVIEWER_PASSWORD=
```

The usernames are `demo-admin`, `demo-officer`, and `demo-reviewer`. The seeder refuses production mode and preserves existing accounts. Keep the local environment files private.

Run `npm run test:auth` to check role enforcement, CSRF, login limits, session invalidation and protected document access.

## Registration dashboard

The Registration Officer and Reviewer dashboards load counts, a role-specific attention queue, and recent registration activity from SQLite. The awaiting-verification total counts the `Verification pending` stage. Officers see corrections, failed extractions, and registrations ready to submit. Reviewers see human review cases, failed extractions, and submitted registrations with completed extraction. Cases in the same priority band are ordered by time in their workflow stage.

`GET /api/registrations/dashboard` and `GET /api/registrations/workspace` use the same permission checks as student records. The workspace accepts `q`, `status`, `sort`, and a one-based `page`. The existing registration and review endpoints remain available. Run `npm run test:dashboard` to verify totals, queue ordering, and list queries with synthetic data.
