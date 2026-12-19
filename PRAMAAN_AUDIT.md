# Pramaan implementation audit

## Decision summary

The Administrator's three-link sidebar is intentional. Administrators manage staff accounts and application status. The Registration Officer and Reviewer roles open the student workspace and operational dashboard. Both the frontend and the API enforce that separation. Testing confirmed access through the correct roles, so the missing Administrator menu items do not indicate missing registration, document, OCR, or review functionality.

The core synthetic workflow reaches approval. The main issues are an early-verification timing problem, a report default that can hide missing evidence, and a Vite preview launch conflict if two demo instances are started from the same checkout. The optional AI adapter works against a local mock provider and is deliberately disabled on the current demo. No source code, permissions, or live demo records were changed during this audit.

## Architecture and running instances

- React, TypeScript, Tailwind CSS, and Vite render a session-gated workspace with hash routes. The browser calls same-origin API paths. Express checks the session, request origin and CSRF token, then checks the role on protected routes.
- Node.js runs the Express API and SQLite repositories. SQLite holds staff, sessions, rate limits, registrations, file bytes, extraction outputs and corrections, verification reports, workflow status, resolutions, and audit events. Six migrations were applied on the audit instance. Database integrity and foreign-key checks passed.
- PDF.js reads embedded PDF text. The local Tesseract.js worker runs on images and scanned PDF pages with installed English and Nepali models. Candidate extraction and cross-document comparison are distinct. Deterministic findings and human decisions remain separate from optional advisory observations.
- The normal Vite development configuration specifies port **5173** and proxies to backend port **4000**. The named Catalyst launcher uses compiled Vite preview on **5180**, proxies to the isolated backend on **4100**, and uses the named run's SQLite file. Startup on 5180 is an explicit launcher default and persisted run setting. At the final port check, 4000, 4100, and 5180 were listening, and 5173 had no listener. The active demo API on 5180 remained healthy after the audit.

See [frontend routes](frontend/src/App.tsx), [role navigation](frontend/src/layouts/AppLayout.tsx), [API registration and role gates](backend/src/app.ts), [Vite configuration](frontend/vite.config.ts), [demo launcher](scripts/demo.cjs), and [database migrations](backend/src/database/migrations.ts) for the implementation.

## Live accounts and role behavior

| Username | Role | Browser and API behavior |
| --- | --- | --- |
| admin | Administrator | Signed in. Administration landing, User management, and System status were available. Direct registration navigation showed Access restricted. |
| demo-admin | Administrator | Signed in to the same administrative landing. Both administrator usernames were enabled in User management. |
| demo-officer | Registration Officer | Signed in. Operational Dashboard and Registrations were visible. The New Registration button was present. User management was blocked. |
| demo-reviewer | Reviewer | Signed in. Operational Dashboard and Registrations were visible. The New Registration button was absent. User management was blocked. |

The registration, document, verification, and review workspaces are **Implemented but inaccessible** to the Administrator by policy.

The live database has four unique usernames. The two administrator accounts serve the same role. The additional simple admin login is a local shortcut, not a second account produced by the standard three-account seeder. That shortcut is unsuitable outside this synthetic demo.

The live admin request was denied with HTTP 403 for registration detail, dashboard, workspace list, review, verification, document collection, preview, and extraction. The same eight resources returned 401 without a session. Both staff roles received 403 on the user-management API. In the isolated browser run, an administrator created and disabled a synthetic user. The isolated API also rejected a preview or extraction URL with a valid document ID paired with the wrong registration.

## Feature-by-feature findings

Classifications apply to the local MVP. “Fully working” means the described functionality was exercised. It does not imply production certification.

| Feature | Classification | Observed behavior |
| --- | --- | --- |
| 1. Authentication and role authorization | Fully working | All three roles and both administrator usernames signed in. Live role exclusions and anonymous access checks passed. Existing tests passed for session rotation, expiry, logout, denied mutations, CSRF, login rate limits, and account-change session invalidation. |
| 2. Student registration creation and management | Fully working | The officer created and edited a synthetic draft. Required-input feedback, list navigation and dashboard-to-filter links worked. Automated tests covered search, filters, sorting and pagination. Staff cannot edit registration fields after approval. Registration-level archival and deletion are absent. |
| 3. Persistent database storage | Fully working | Restarted the isolated backend and verified the approved record, edited grade, identical PDF bytes, original extraction, correction, two resolutions, and attributed approval. SQLite integrity and foreign-key checks passed. |
| 4. Document upload, preview and deletion | Fully working | Uploaded two PDFs, previewed through the authenticated API and browser, canceled one deletion, then confirmed it and reuploaded. PNG and JPEG were exercised via OCR cases, and an invalid file signature returned 415. Reviewer mutation and post-approval locks were enforced. |
| 5. OCR and extracted information | Fully working | Embedded text, scanner PNG, image-only PDF fallback, and a synthetic Nepali JPEG produced real extraction output. The Nepali sample returned the expected student name, school, and Devanagari date digits. Its unlabeled calendar remained Unknown. A reviewer correction persisted separately from the original extraction. This is a fixture result and supplies no general OCR accuracy estimate. |
| 6. AI provider configuration | Partially implemented | The adapter supports an optional compatible provider and made real HTTP requests to a loopback mock. The running demo reported AI unavailable and sends no inference requests. The normal backend environment file also lacked the three AI settings. No live external provider was configured or exercised. |
| 7. Cross-document verification | Partially implemented | Deterministic comparison runs and stores findings. A real browser run accepted verification before the last extraction completed, displayed “Verification findings updated,” and left the case pending. The case moved to Under review after a rerun with both documents completed. |
| 8. Discrepancy detection | Partially implemented | Matching fields, a real date mismatch, name spelling differences, and missing fields were detected. The standalone default “No discrepancies found” hid five insufficient-information findings on the tested incomplete scan. All five appeared under All findings. The integrated review summary does show the gap count. |
| 9. Human review and approval | Fully working | Browser resolution and approval passed after the rerun. API tests blocked unresolved mandatory findings, stale evidence, and post-approval evidence edits. A correction request required an evidence update before resubmission. Insufficient information remains advisory under the current rule. An approved case still accepts attributed notes in both the UI and API. |
| 10. Audit history | Partially implemented | Registration history recorded upload, deletion, edits, extraction, resolution, and status transitions. Recorder identities persisted, and staff account audit rows existed in SQLite. The administrator UI has no staff account audit view. Verification storage substitutes the latest report, and document deletion clears it. There is no complete historical report viewer or export. |
| 11. Dashboard and navigation | Partially implemented | Each intended staff role reached operational counts, queues and filtered registration lists. The Administrator landing intentionally contains administrative tools. All roles see the label “Dashboard” for different destinations. An unknown hash silently loads the dashboard, obscuring broken links. |
| 12. Responsive UI and accessibility | Fully working | In the tested Chromium scope, four viewport widths and 14 browser views or dialogs were checked. No whole-page horizontal overflow was found at 320, 390, 768, or 1440 px. Desktop axe checks found no WCAG A/AA violations in the sampled views. Keyboard skip, form error focus, and Escape focus restoration passed. Screen-reader, touch-device and cross-browser manual checks remain unverified. |

## Broken and incomplete integrations

### Verification can look finished while a document is still extracting

The audited browser record had two uploaded PDFs. The second extraction completed after the application had already saved a verification report and announced an update. The database history verified the order. The case remained Verification pending until a reviewer reran verification. The approval guard prevented a premature decision, but the success feedback obscured the extra step. The review action currently depends on workflow status rather than extraction completion. [Review workspace](frontend/src/registrations/RegistrationReview.tsx), [review service](backend/src/review/service.ts)

### Missing evidence is easy to miss on the standalone report

The default discrepancy filter only shows possible or definite mismatches. On the audited scan case, it presented “No discrepancies found” while hiding five insufficient-information findings. I also confirmed that the existing approval policy permits approval of such a case and retains the five gaps. The institution needs an explicit policy for acknowledging or blocking missing evidence. [Verification report](frontend/src/registrations/RegistrationVerification.tsx), [review service](backend/src/review/service.ts)

### Two named demo previews cannot start concurrently through the current launcher

The standard launcher refused the isolated preview on 5183 while the same Vite project was serving the presentation run on 5180. Vite reported a project command-lock conflict despite the different ports. Starting the compiled frontend with Vite's programmatic preview API allowed the isolated audit to continue without touching the presentation. The documented port settings still work for a single launcher and do not guarantee concurrent previews from one checkout. [Demo launcher](scripts/demo.cjs)

### AI readiness is optional and currently inactive

The adapter sends structured name pairs to the configured service and validates its fixed observation enum. Two local mock comparisons succeeded and two deliberately invalid mock responses were rejected. Deterministic findings remained unchanged. The running demo had no provider configured. The mock test verifies transport, payload and response handling without establishing live model availability, quality or cost. [Provider adapter](backend/src/verification/ai.ts)

## Functionality absent from the current MVP

- A registration workspace under the existing Administrator role. This would be a new authorization and product decision. The Officer and Reviewer workspaces already exist and work through their own accounts.
- An Administrator account-audit screen, historical verification-report browsing, and audit export. Current storage captures staff account events and the per-registration UI shows operational history.
- Registration archive or deletion workflow, and assignment or tenant-based restrictions for staff within the registration workspace. This demo uses one shared synthetic institution dataset.

## Test record

| Check | Result |
| --- | --- |
| Backend build, frontend build, frontend lint | Passed |
| Existing automated suite | 18 passed, 0 failed |
| Live role and account checks | Four successful sign-ins and expected access decisions |
| Isolated browser workflow | Create, edit, document upload and preview, deletion, OCR correction, verification, resolution and approval passed. The first verification required the documented recovery step. |
| Isolated API lifecycle | Wrong-registration evidence access denied. Mandatory and stale approvals blocked. Correction, replacement, resubmission and approved-state locks passed. |
| Restart and DB integrity | Passed with original evidence, approved state, review metadata and actor preserved |
| OCR execution | Embedded PDF, scanned PDF, synthetic PNG and Nepali JPEG exercised |
| AI integration | Local mock wire contract passed. Live inference unavailable in the demo. |
| Accessibility and browser errors | No sampled axe violations, page-level overflow or uncaught browser errors in the completed sweep |
| Demo launch in parallel from the same checkout | Failed as described. Isolated audit continued through a programmatic preview. |

## Prioritized implementation plan

1. **Gate final verification on extraction readiness.** Use the same readiness state in both review entry points and at the API. Clearly label provisional findings if they remain available. Surface incomplete and failed files with the next action. Add a browser regression case where the last extraction finishes after submission.
2. **Make missing evidence visible before decisions.** Show the gap count in the default report, including the no-mismatch state. Agree on which gaps require acknowledgement or block approval, then enforce that policy consistently through the UI and API.
3. **Clarify role navigation while preserving authorization.** Give the administrator landing its own navigation label, identify each staff role's available tasks, and provide a clear page for unknown or expired links. Keep the shortcut account confined to the synthetic demo and retire it before any broader use.
4. **Make preview behavior explicit.** Enforce or document one launcher per checkout, or give each named demo a separate preview context. Add a startup test for the supported behavior and preserve the development versus demo port distinction.
5. **Improve audit reviewability.** Preserve report versions if the institution needs a decision timeline, expose the existing staff audit events to authorized administrators, and specify retention and recovery requirements.
6. **Qualify optional and production capabilities.** Confirm whether a live AI provider is required and test it only with approved synthetic inputs. Complete manual assistive-technology and cross-browser checks. Define institutional record access, retention, and recovery before handling real data.

The current demo remains running at http://127.0.0.1:5180. The isolated audit instance was stopped. No application implementation changes, deletion of live data, commit, push or deployment were made.
