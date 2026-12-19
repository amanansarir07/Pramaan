# Pramaan backend

## Local setup

Use Node.js 22.13 or later. The backend uses the built-in [Node.js SQLite driver](https://nodejs.org/download/release/v22.13.0/docs/api/sqlite.html).

1. Run `npm install` from this directory.
2. To override defaults, copy `.env.example` to `.env` and edit it. The defaults are port 4000 and `backend/data/pramaan.sqlite`. Relative `DATABASE_PATH` values resolve from the backend directory.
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

Open a registration to upload, preview, or delete its supporting documents. The backend listens on IPv4 loopback for local development. Use synthetic files with this unauthenticated MVP.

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

To enable corrections, generate a private, random key and set `OCR_REVIEWER_KEY` in the ignored `.env` file, then restart. For example, run `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` to generate the value. Share the key only with authorized local reviewers, who enter it when saving a correction. This MVP key controls writes and does not identify individual reviewers. SQLite keeps correction revisions separately from the original extraction. Saving a correction does not alter registration data or perform verification.

| Endpoint under `/api/registrations/:registrationId/documents/:documentId/ocr` | Response |
| --- | --- |
| `GET /` | Extraction status, results and latest correction |
| `POST /retry` | Queues a failed extraction |
| `PUT /review` | Saves a new correction revision using the reviewer key and current revision |
