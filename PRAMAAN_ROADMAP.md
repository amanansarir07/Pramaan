# Pramaan (प्रमाण) | Catalyst 2026 gap analysis and build checklist

**Goal** — Catch the mistake before it becomes an official record.

The application takes staff from a manually entered registration to an approved case. The proposed product starts with a school's spreadsheet, gives each student a chance to correct their details, and checks the actual file the school intends to submit. The strongest demonstration would follow one incorrect date through that entire journey.

## Where the six promised steps stand

| Step in the brief | Current implementation | Remaining work |
| --- | --- | --- |
| 1. Bulk data import | **Missing.** Staff enter one student at a time. The demo script creates individual records via HTTP. | Excel import, column mapping, batch validation, external student IDs, duplicate handling and traceable source rows. |
| 2. Document verification | **Partial.** Staff assign files manually. PDF.js, bilingual OCR, labeled field extraction and deterministic comparisons run locally. | Bulk document matching, real school layouts, form coverage for key fields, and multimodal extraction if retaining that claim. |
| 3. Personalized student verification | **Missing.** All interactive registration routes require staff sessions. | Account-free, scoped links, SMS delivery, a mobile review page, confirmation, proposed changes and evidence. |
| 4. Workflow automation | **Partial.** OCR runs automatically. Status changes and role-specific queues exist. Staff initiate verification and follow-up. | Track outreach and deadlines, send reminders, recheck changed evidence and escalate exceptions. |
| 5. Administrative approval | **Partial.** Reviewers can request changes, resolve findings and approve a registration. | Compare student proposals with original and extracted data, approve or reject individual changes, and preserve the exact approved values. |
| 6. Final submission verification | **Missing.** The current process ends at registration approval. | Approved Excel export, re-upload of the intended submission, whole-batch reconciliation and a downloadable report. |

The existing Administrator account manages staff. Registration Officers create and manage records. Reviewers make decisions. The school's operational responsibilities in the pitch map to the last two roles. Keep those permissions explicit in the demo.

## What the evidence establishes

I compared the supplied brief with the working tree at commit `3a395a9` plus local changes. I read the five prepared Catalyst cases from SQLite in read-only mode. All five recorded AI as unavailable. Each comparison involving the form used only student name or school name.

| Case | Saved result | What to demonstrate or improve |
| --- | --- | --- |
| A | 9 matching comparisons | Show calendar equivalence. Nine pairwise comparisons cover five field types. |
| B | 8 matches, 1 date mismatch | Two documents disagree. Add a separate case where documents agree and the spreadsheet is wrong. |
| C | 7 matches, 2 possible name mismatches | One spelling variation produces two pairwise flags. Group related flags by field while preserving both sources. |
| D | 2 matches, 5 information gaps | Put gaps in the default report and distinguish required evidence from optional fields. |
| E | 7 matches, 2 school mismatches, both resolved, approved | The stored form and one source still differ. A reviewer may legitimately retain the form value. Record which value was accepted and why, then check it in the final file. |

The current automated suite passed 18 checks on the compiled backend, including the real extraction worker, scanned PDF fallback, role restrictions, date handling, review and dashboard behavior. The [earlier implementation audit](PRAMAAN_AUDIT.md) documents the browser, accessibility, restart and mock-provider tests. Those tests cover the existing staff application. The steps below need new acceptance tests.

## P0 · Fix the current workflow before adding more steps

- [ ] **Prevent premature verification.** Require a submitted case and completed extraction for every relevant document in the API and both review screens. Show queued, processing and failed files with recovery actions. Refresh progress automatically. A pending upload must never produce a final success message. [API](backend/src/verification/router.ts) · [Review screen](frontend/src/registrations/RegistrationReview.tsx) · [Report screen](frontend/src/registrations/RegistrationVerification.tsx)
- [ ] **Make missing evidence explicit.** Show mismatch, possible mismatch and evidence-gap counts together. Define required fields per document type so an optional photo does not generate irrelevant missing-data warnings. Block approval for required gaps or require an authorized exception with a reason. This policy needs agreement with the school. [Comparison rules](backend/src/verification/compare.ts) · [Approval checks](backend/src/review/service.ts)
- [ ] **Capture the decision on each field.** Offer “Keep current value”, “Accept proposed value”, and “Request evidence”. Store the chosen value, original value, source, actor, time and rationale. Keep OCR corrections separate from edits to the registration. A resolution note alone cannot tell an export which date to use.
- [ ] **Preserve history.** Save an immutable version for each comparison and approved record, plus before/after values for corrections. Currently the latest verification replaces the previous one, and deleting a document clears the current report. Invalidate obsolete approvals and invitations when relevant evidence changes. Keep prior decisions traceable under an agreed retention policy. [Storage](backend/src/database/migrations.ts) · [Report repository](backend/src/verification/repository.ts)
- [ ] **Make the demo reproducible.** The root launcher, README, demo scripts and workflow test are currently untracked. Include them in the eventual handoff and verify a clean checkout. Document the single-preview constraint, or support concurrent launches. Keep demo credentials and databases out of Git.

## P1 · Build the complete school workflow in dependency order

### 1. Agree on one school template and registration model

- [ ] Choose one synthetic SEE-to-Grade-11 enrollment example. Confirm the actual school's headers and which values it needs checked. Treat sample columns as provisional.
- [ ] Keep the internal UUID. Add school or cohort scope, an external student identifier, a separate academic registration or symbol number where applicable, date of birth with an explicit calendar, and the contact needed for outreach. Add guardian and bilingual name fields when the template requires them.
- [ ] Preserve original spelling, scripts, leading zeros and date representations alongside normalized comparison values. Label current and previous schools separately. Treat reference numbers according to what they identify. Preserve older registrations with unknown values.
- [ ] Extend form-to-document comparison beyond student and school names. Grade and academic year currently contribute to change detection only. Add relevant academic checks where evidence supports them. [Registration model](backend/src/registrations/repository.ts) · [Comparison inputs](backend/src/verification/repository.ts)

**Acceptance test** — Two documents agree on a birth date. The spreadsheet differs by one day. The report identifies the specific row, field, calendar and source values.

### 2. Import a cohort and associate supporting documents

- [ ] Provide an XLSX template, file picker, sheet and header selection, column mapping, preview and row-level validation. Flag missing IDs, duplicate rows, malformed dates and unsupported cells before saving.
- [ ] Store batch ID, source sheet, row number and original values. Define re-import rules that preserve approved changes and prevent duplicate registrations after retries.
- [ ] Add batch upload with an unassigned-document queue. The current document table requires an existing registration. Extract candidate identifiers first, suggest matches using stable identifiers and corroborating fields, and send ambiguous, conflicting or duplicate matches to staff. Never auto-assign by name alone.
- [ ] Display progress, failed rows, failed extractions and retry actions. Show the matched record and evidence before staff confirm a proposed association.

**Acceptance test** — Import a synthetic class twice, including two students sharing a name. Reordering rows creates no duplicates. An ambiguous grade sheet stays unassigned until reviewed.

### 3. Add student confirmation and correction requests

- [ ] Issue short-lived, revocable invitations scoped to one student and record version. Keep credentials out of logs. Limit attempts, invalidate superseded invitations, and prevent cross-record access. Avoid consuming a link just because a message preview fetched it.
- [ ] Provide a mobile, account-free student view with clear English and Nepali labels, accessible dates, a confirmation action, and a correction form. Students should see only their own relevant fields and evidence.
- [ ] Store proposed changes, explanation, supporting files and receipt separately. Prevent duplicate responses and handle expired, already-used and stale links. A response never edits approved data directly.
- [ ] Connect a configurable SMS provider and record dispatch, delivery failures and retries. For a local rehearsal, use a plainly labeled test outbox and an actual working link. A loopback URL on the presenter laptop is unreachable from a separate phone. Arrange a reachable HTTPS test origin before demonstrating on another device.

**Acceptance test** — Student A confirms. Student B proposes a new date with evidence. A cannot read B's record. An expired or replayed link cannot submit another change. The original value stays intact pending a decision.

### 4. Automate follow-up and human decisions

- [ ] Track student response, staff review and final-file readiness independently. Show who owes the next action. Extend the dashboard with unanswered invitations, failed deliveries, overdue cases, proposed changes, ambiguous matches and final-file exceptions. Each count should open its filtered list.
- [ ] Persist scheduled jobs. After extraction or a changed proposal, queue a fresh comparison. Send capped reminders only while a response is due. Stop after confirmation, replacement, revocation or expiry. Escalate conflicts and exhausted retries to staff.
- [ ] Let a reviewer inspect the imported row, original document, OCR candidates, student proposal and prior decisions together. Accept, reject or return each requested correction. Apply accepted changes and record the decision in one transaction. Require another review if evidence changes.

**Acceptance test** — A worker restart causes no duplicate messages. A student response cancels reminders, adds a review task, and triggers a new comparison. A stale reviewer tab cannot approve an outdated proposal.

### 5. Check the actual submission file

- [ ] Export approved values in the agreed Excel format. Preserve IDs, scripts, dates and required column order. Treat untrusted text as data throughout spreadsheet processing.
- [ ] Let staff re-upload the file they intend to submit. Match rows by stable scoped ID, independent of row order. Detect missing, extra, duplicate and unapproved rows, ambiguous dates, and values reverted to an older version.
- [ ] Produce a downloadable report with file identity, batch, approved version, timestamp, counts, row or cell, expected and supplied values, and follow-up. Block the application's ready status until required issues clear. A changed file or changed approval needs a new check.

**Acceptance test** — Approve a corrected date, then upload the original workbook. Pramaan flags the old date in its exact cell. The corrected workbook passes. Removing a student from that workbook causes a new failure.

## Current demo scope

The local demo now covers Excel import, bulk document assignment, account-free student confirmation, correction decisions, reminders, approval, and final workbook reconciliation.

## P1 · AI advisory and bilingual extraction

- [x] **Local document understanding for the demo.** Keep PDF.js and Tesseract as the local baseline. The current candidate parser depends on recognizable labels. The benchmark covers a PDF table, a mixed text-and-image page, a slightly skewed English scan and a Nepali scan. School-specific layouts, handwriting and a multimodal adapter remain future work. Require source references and allow unknown values. [Extraction](backend/src/ocr/extract.ts) · [Candidate parser](backend/src/ocr/candidates.ts)
- [x] **Advisory protocol and fallback.** The existing adapter only submits selected ambiguous name pairs and accepts a fixed observation. The demo requires explicit synthetic opt-in. Retry and fallback were verified using a loopback mock. A live provider trial remains open. Keep changes and approvals under human control. [AI adapter](backend/src/verification/ai.ts) · [Demo configuration](scripts/demo.cjs)
- [x] **Measure and disclose demo results.** Report exact, missing, incorrect or uncertain, and unexpected candidates for each synthetic fixture. Candidate sources and page-level OCR confidence are shown separately. Representative school records, native-speaker review on devices, and live SMS testing remain open.

## P2 · Before a school pilot

- [ ] Define institution and assignment boundaries, enforce them on records, files, reports and exports, and test cross-school isolation. Retire the simple demo login outside isolated demos. Document who can invite, view, override and approve.
- [ ] Agree on student or guardian access, minimum required data, protected storage, SMS and model data handling, retention and deletion. Test backup restoration, access revocation and incident procedures. Review deployment controls before using real student records.
- [ ] Load-test representative cohorts and OCR backlogs. Check recovery from worker crashes, duplicate jobs and partial imports. Measure capacity before changing the database or worker architecture.
- [ ] Improve navigation for role changes and unknown URLs. Provide authorized access to staff audit events. Test keyboard, screen readers, low-bandwidth phones and Nepali text on real devices. Define archive and reopen procedures for approved records.

## Recommended 24-hour demonstration scope

Use one template, one synthetic class and one complete correction journey. Show the actual spreadsheet at both ends. Keep the missed date, duplicate name and incomplete scan as separate cases. The current sample uses Grade 7 and a 2024 birth date in 2026. Replace that combination with age-consistent fictional high-school data and distinct names. Keep calendar conversion examples as separate test fixtures. [Current fixtures](scripts/demo-fixtures.cjs)

If time is constrained, prioritize one correctly matched document, one ambiguous match, one working student link, one approved field change and one deliberately outdated final file. Demonstrate a scheduled follow-up in a local outbox. Count a real SMS send or live multimodal extraction as complete only after it has been exercised. This is a suggested scope, not a delivery-time estimate.

Defer multi-template support, wider Grade 11 and 12 examination workflows, university and scholarship workflows, billing, and public-service integrations until the school workflow is proven. Government integration depends on authorized partnerships and is outside the current spreadsheet-based demonstration.
