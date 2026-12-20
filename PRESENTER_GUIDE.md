# Pramaan Catalyst demo for Grade 12

## Present the 20-student Class 10 comparison

Build with `npm run build`, seed a fresh demo with `npm run demo -- init-class10 grade12-judges`, then run `npm run demo -- start grade12-judges`. Sign in locally as `admin` with `password`.

1. Import the [Grade 12 workbook](outputs/pramaan-grade12-registrations/Grade-12-Upload.xlsx). Show 18 automatic approvals and two flagged students. The [Grade 10 workbook](outputs/pramaan-grade12-registrations/Grade-10-Reference.xlsx) mirrors the reference records already in the database.
2. Open **Review flag** for student `012001` to show the original `2009-01-21` beside the Grade 10 date `2009-01-12`. To demonstrate the student flow, open **Student response** and create an SMS preview. Follow the link, correct the date to `2009-01-12` A.D., and attach `012001-class10-record.pdf` from the [demo bundle](outputs/pramaan-grade12-registrations/Grade-12-Demo-Files.zip).
3. Back as admin, use **Corrections to review** to inspect the proof and accept the proposed date. After Pramaan rechecks the record, approve it. Show the corrected record in **Approved registrations → Download all approved Excel**.
4. Use **Registrations → Clear all records** and confirm to start over. Use **View dashboard** to show the cleared counts. The reset keeps the Grade 10 reference records and staff accounts.

## Run the supporting-document rehearsal

Build from the repository root and choose a fresh name for each run. Stop any other Pramaan preview before starting this one.

```powershell
npm run build
$env:PRAMAAN_DEMO_API_PORT = '4103'
$env:PRAMAAN_DEMO_WEB_PORT = '5183'
npm run demo -- rehearse grade12-catalyst
npm run demo -- start grade12-catalyst
```

The rehearsal imports one fictional Grade 12 student, matches two documents, submits a student correction, records the reviewer decision, approves the registration, and runs both final workbook checks. It also checks that the scheduled reminder is cancelled after the student replies.

The isolated run directory, `.demo/grade12-catalyst/`, contains the original workbook, approved workbook, two check reports, a difficult-layout image, and `scenarios.json` with local page links. Sign in locally as `admin` with `password`. The local launcher gives this account registration, review, final submission and staff management access.

## Present the story

1. Open the registration from `scenarios.json`. Explain that Excel contained **2010-04-15**, while both supporting documents resolve to **2010-04-14**. The document queue identified the student's ID and left the conflicting date for staff to review.
2. Open **Student confirmation**. Show the student's correction, the cancelled reminder, and the reviewer decision. The rehearsal stores a completed response. To demonstrate the student screen live, use a separate draft and create a fresh link.
3. Open **Final submission check** and select the import batch. Upload `01-original-grade-12.xlsx` and show the issue at **I2**. Upload `02-approved-grade-12.xlsx` and show **Ready**. Download the check report if asked.
4. Explain the current division of work. OCR reads the documents, deterministic rules flag discrepancies, the student confirms or proposes changes, and staff control approval. The optional image trial offers candidates for comparison with the original.

## Exercise a live vision provider

Use the synthetic layout image from the rehearsal. In the PowerShell session that starts the demo, set `PRAMAAN_SYNTHETIC_VISION=1`, `VERIFICATION_AI_URL`, `VERIFICATION_AI_API_KEY`, and `VISION_AI_MODEL`. The endpoint must be a compatible Chat Completions endpoint that accepts images and strict JSON-schema output. Store the credential in the environment.

Sign in as `admin` locally, upload `documents/synthetic-vision-layout.png` to a separate synthetic draft, and open the OCR page, confirm the image is synthetic, and select **Read image with AI**. Check the proposed text and page region against the original. The response is advisory and stays on that screen. Use the normal reviewer correction form for an accepted value. This trial accepts JPG and PNG up to 3 MB. Local OCR remains available for images and PDFs.

## Exercise a real SMS safely

Use a provider test account, a phone you control, and a temporary HTTPS origin that routes to the demo web port. The trusted proxy must forward the original HTTPS scheme using `X-Forwarded-Proto`. Restrict access to the rehearsal team and use fictional data throughout.

Set these values in the PowerShell session that starts the demo:

- `PRAMAAN_DEMO_SYNTHETIC_SMS=1`
- `PRAMAAN_DEMO_PUBLIC_ORIGIN` to the exact HTTPS origin
- `PRAMAAN_DEMO_SMS_DESTINATION` to your test number in international format
- `STUDENT_SMS_WEBHOOK_URL` and `STUDENT_SMS_WEBHOOK_KEY` to your gateway settings

The gateway receives a JSON POST with `to` and `message`, a bearer credential, and an idempotency key. Adapt your provider to that contract. Start the demo and sign in through the HTTPS address. Create a separate fictional draft with your test phone as its contact. Select **Send new link by SMS**. Open the delivered message on your phone, submit a correction, then refresh **Student confirmation** and check that the reminder shows **Cancelled**. Provider acceptance and handset delivery are separate observations. Test either only with authorized synthetic data.

## Before a school pilot

- Obtain one participating school's Grade 12 submission format and confirm required fields with staff.
- Agree on school-level access boundaries, reviewer assignment, retention and backup procedures before using real records.
- Test representative documents, Nepali text and accessibility on the actual devices and connection speeds staff and students use.
