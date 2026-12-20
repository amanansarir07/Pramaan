import type { DatabaseSync } from 'node:sqlite'
import { registerAuditIdentity } from '../auth/identity.js'
import { authSchema } from './auth-schema.js'
import { reviewSchema } from './review-schema.js'
import { class10Key, isClass12 } from '../registrations/class10-repository.js'

const migrations = [
  `CREATE TABLE registrations (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    student_full_name TEXT NOT NULL,
    school_name TEXT NOT NULL,
    grade TEXT NOT NULL,
    academic_year TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status = 'Draft'),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;`,
  `CREATE TABLE registration_documents (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
    category_id TEXT NOT NULL,
    category_label TEXT NOT NULL,
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL UNIQUE,
    media_type TEXT NOT NULL CHECK (media_type IN ('application/pdf', 'image/jpeg', 'image/png')),
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    uploaded_at TEXT NOT NULL,
    content BLOB NOT NULL CHECK (length(content) = size_bytes)
  ) STRICT;
  CREATE INDEX registration_documents_registration_order ON registration_documents(registration_id, sequence DESC);`,
  `CREATE TABLE document_extractions (
    document_id TEXT PRIMARY KEY REFERENCES registration_documents(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Processing', 'Completed', 'Failed')),
    original_text TEXT,
    pages_json TEXT,
    candidates_json TEXT,
    error TEXT,
    attempt_id TEXT,
    lease_until INTEGER
  ) STRICT;
  CREATE INDEX document_extractions_queue ON document_extractions(status, lease_until);
  CREATE TABLE document_ocr_reviews (
    id INTEGER PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES document_extractions(document_id) ON DELETE CASCADE,
    fields_json TEXT NOT NULL,
    reviewed_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX document_ocr_reviews_history ON document_ocr_reviews(document_id, id DESC);
  INSERT INTO document_extractions(document_id) SELECT id FROM registration_documents;
  CREATE TRIGGER queue_document_extraction AFTER INSERT ON registration_documents
  BEGIN
    INSERT INTO document_extractions(document_id) VALUES (NEW.id);
  END;`,
  `CREATE TABLE registration_verifications (
    registration_id TEXT PRIMARY KEY REFERENCES registrations(id) ON DELETE CASCADE,
    input_fingerprint TEXT NOT NULL,
    report_json TEXT NOT NULL
  ) STRICT;
  CREATE TRIGGER clear_verification_after_document_delete AFTER DELETE ON registration_documents
  BEGIN
    DELETE FROM registration_verifications WHERE registration_id = OLD.registration_id;
  END;`,
  reviewSchema,
  authSchema,
  `ALTER TABLE registration_verifications ADD COLUMN report_version TEXT;
  ALTER TABLE registration_resolutions ADD COLUMN decision_json TEXT;
  CREATE TABLE registration_verification_history (
    sequence INTEGER PRIMARY KEY,
    registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
    version TEXT NOT NULL,
    report_json TEXT NOT NULL,
    UNIQUE (registration_id, version)
  ) STRICT;
  INSERT INTO registration_verification_history (registration_id, version, report_json)
    SELECT registration_id, input_fingerprint, report_json FROM registration_verifications;
  CREATE TABLE registration_approvals (
    registration_id TEXT PRIMARY KEY REFERENCES registrations(id) ON DELETE CASCADE,
    report_version TEXT NOT NULL,
    snapshot_json TEXT NOT NULL
  ) STRICT;`,
  `ALTER TABLE registrations ADD COLUMN profile TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(profile));
  ALTER TABLE registrations ADD COLUMN student_key TEXT;
  CREATE UNIQUE INDEX unique_student ON registrations(student_key);
  CREATE TABLE registration_imports (
    registration_id TEXT PRIMARY KEY REFERENCES registrations(id),
    batch_id TEXT NOT NULL, sheet TEXT NOT NULL, row_number INTEGER NOT NULL,
    original_json TEXT NOT NULL, student_key TEXT NOT NULL UNIQUE,
    imported_by TEXT NOT NULL REFERENCES users(id),
    imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) STRICT;
  CREATE TRIGGER audit_profile_update AFTER UPDATE OF profile ON registrations
  WHEN OLD.profile <> NEW.profile AND OLD.student_full_name = NEW.student_full_name
    AND OLD.school_name = NEW.school_name AND OLD.grade = NEW.grade AND OLD.academic_year = NEW.academic_year BEGIN
    INSERT INTO registration_audit(registration_id, kind, actor, user_id)
    VALUES(NEW.id, 'registration_updated', audit_user_name(), audit_user_id());
  END;`,
  `CREATE TABLE document_inbox (
    id TEXT PRIMARY KEY,
    category_id TEXT NOT NULL,
    category_label TEXT NOT NULL,
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    media_type TEXT NOT NULL,
    content BLOB NOT NULL,
    uploaded_by TEXT NOT NULL REFERENCES users(id),
    uploaded_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Processing','Completed','Failed')),
    attempt_id TEXT, lease_until INTEGER, error TEXT,
    original_text TEXT, pages_json TEXT, candidates_json TEXT
  ) STRICT;`,
  `CREATE TABLE student_invitations (
    sequence INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE,
    registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    revoked_at INTEGER, revocation_reason TEXT,
    response_json TEXT, submitted_at INTEGER,
    delivery_status TEXT NOT NULL DEFAULT 'Local outbox'
  ) STRICT;
  CREATE INDEX student_invitation_registration ON student_invitations(registration_id, sequence DESC);
  CREATE TABLE student_response_files (
    id TEXT PRIMARY KEY, invitation_id INTEGER NOT NULL REFERENCES student_invitations(sequence) ON DELETE CASCADE,
    name TEXT NOT NULL, media_type TEXT NOT NULL, content BLOB NOT NULL
  ) STRICT;
  CREATE TRIGGER revoke_invitation_edit AFTER UPDATE OF student_full_name, school_name, grade, academic_year, profile ON registrations WHEN OLD.student_full_name <> NEW.student_full_name OR OLD.school_name <> NEW.school_name OR OLD.grade <> NEW.grade OR OLD.academic_year <> NEW.academic_year OR OLD.profile <> NEW.profile BEGIN
    UPDATE student_invitations SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER), revocation_reason = 'Record changed'
      WHERE registration_id = NEW.id AND revoked_at IS NULL AND submitted_at IS NULL;
  END;
  CREATE TRIGGER revoke_invitation_approval AFTER UPDATE OF status ON registration_workflow WHEN NEW.status = 'Approved' BEGIN
    UPDATE student_invitations SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER), revocation_reason = 'Record approved'
      WHERE registration_id = NEW.registration_id AND revoked_at IS NULL AND submitted_at IS NULL;
  END;
  CREATE TRIGGER revoke_invitation_new_file AFTER INSERT ON registration_documents BEGIN
    UPDATE student_invitations SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER), revocation_reason = 'Evidence changed'
      WHERE registration_id = NEW.registration_id AND revoked_at IS NULL AND submitted_at IS NULL;
  END;
  CREATE TRIGGER revoke_invitation_old_file AFTER DELETE ON registration_documents BEGIN
    UPDATE student_invitations SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER), revocation_reason = 'Evidence changed'
      WHERE registration_id = OLD.registration_id AND revoked_at IS NULL AND submitted_at IS NULL;
  END;`,
  `ALTER TABLE student_invitations ADD COLUMN decision_json TEXT;
  CREATE TABLE student_reminders (
    invitation_id INTEGER PRIMARY KEY REFERENCES student_invitations(sequence) ON DELETE CASCADE,
    due_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'Scheduled',
    claimed_at INTEGER
  ) STRICT;
  CREATE TABLE verification_jobs (
    registration_id TEXT PRIMARY KEY REFERENCES registrations(id) ON DELETE CASCADE,
    queued_at INTEGER NOT NULL
  ) STRICT;
  INSERT INTO student_reminders(invitation_id, due_at)
    SELECT sequence, created_at + 86400000 FROM student_invitations
    WHERE submitted_at IS NULL AND revoked_at IS NULL;
  INSERT INTO verification_jobs(registration_id, queued_at)
    SELECT registration_id, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM registration_workflow
    WHERE status = 'Verification pending' OR (status = 'Under review' AND EXISTS (
      SELECT 1 FROM student_invitations i WHERE i.registration_id = registration_workflow.registration_id
        AND i.response_json ->> 'mode' = 'correct' AND i.decision_json IS NULL
    ));
  CREATE TRIGGER schedule_student_reminder AFTER INSERT ON student_invitations BEGIN
    INSERT INTO student_reminders(invitation_id, due_at) VALUES (NEW.sequence, NEW.created_at + 86400000);
  END;
  CREATE TRIGGER cancel_student_reminder AFTER UPDATE OF submitted_at, revoked_at ON student_invitations
  WHEN NEW.submitted_at IS NOT NULL OR NEW.revoked_at IS NOT NULL BEGIN
    UPDATE student_reminders SET status = 'Cancelled' WHERE invitation_id = NEW.sequence AND status = 'Scheduled';
  END;
  CREATE TRIGGER queue_comparison_response AFTER UPDATE OF submitted_at, decision_json ON student_invitations WHEN NEW.submitted_at IS NOT NULL BEGIN
    INSERT INTO verification_jobs(registration_id, queued_at)
      SELECT registration_id, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM registration_workflow
        WHERE registration_id = NEW.registration_id AND status IN ('Verification pending', 'Under review')
      ON CONFLICT(registration_id) DO UPDATE SET queued_at = excluded.queued_at;
  END;
  CREATE TRIGGER queue_comparison_submission AFTER UPDATE OF status ON registration_workflow WHEN NEW.status = 'Verification pending' BEGIN
    INSERT INTO verification_jobs(registration_id, queued_at)
      SELECT registration_id, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM registration_workflow
        WHERE registration_id = NEW.registration_id AND status IN ('Verification pending', 'Under review')
      ON CONFLICT(registration_id) DO UPDATE SET queued_at = excluded.queued_at;
  END;
  CREATE TRIGGER queue_comparison_form AFTER UPDATE OF student_full_name, school_name, academic_year, grade, profile ON registrations WHEN 1 BEGIN
    INSERT INTO verification_jobs(registration_id, queued_at)
      SELECT registration_id, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM registration_workflow
        WHERE registration_id = NEW.id AND status IN ('Verification pending', 'Under review')
      ON CONFLICT(registration_id) DO UPDATE SET queued_at = excluded.queued_at;
  END;
  CREATE TRIGGER queue_comparison_extraction AFTER UPDATE OF status ON document_extractions WHEN NEW.status = 'Completed' BEGIN
    INSERT INTO verification_jobs(registration_id, queued_at)
      SELECT registration_id, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM registration_workflow
        WHERE registration_id = (SELECT registration_id FROM registration_documents WHERE id = NEW.document_id) AND status IN ('Verification pending', 'Under review')
      ON CONFLICT(registration_id) DO UPDATE SET queued_at = excluded.queued_at;
  END;
  CREATE TRIGGER queue_comparison_ocr_review AFTER INSERT ON document_ocr_reviews WHEN 1 BEGIN
    INSERT INTO verification_jobs(registration_id, queued_at)
      SELECT registration_id, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM registration_workflow
        WHERE registration_id = (SELECT registration_id FROM registration_documents WHERE id = NEW.document_id) AND status IN ('Verification pending', 'Under review')
      ON CONFLICT(registration_id) DO UPDATE SET queued_at = excluded.queued_at;
  END;
  CREATE TRIGGER queue_comparison_evidence_removed AFTER DELETE ON registration_documents WHEN 1 BEGIN
    INSERT INTO verification_jobs(registration_id, queued_at)
      SELECT registration_id, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM registration_workflow
        WHERE registration_id = OLD.registration_id AND status IN ('Verification pending', 'Under review')
      ON CONFLICT(registration_id) DO UPDATE SET queued_at = excluded.queued_at;
  END;`,
  `CREATE TABLE submission_checks (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    cohort TEXT NOT NULL,
    baseline_version TEXT NOT NULL,
    file_hash TEXT NOT NULL,
    checked_by TEXT NOT NULL REFERENCES users(id),
    checked_at TEXT NOT NULL,
    passed INTEGER NOT NULL CHECK(passed IN (0, 1)),
    report_json TEXT NOT NULL CHECK(json_valid(report_json))
  ) STRICT;
  CREATE INDEX submission_checks_cohort ON submission_checks(cohort, sequence DESC);`,
  `ALTER TABLE document_extractions ADD COLUMN vision_json TEXT;
  ALTER TABLE document_inbox ADD COLUMN vision_json TEXT;`,
  `CREATE TABLE class10_records (
    school_key TEXT NOT NULL,
    student_key TEXT NOT NULL,
    source TEXT NOT NULL,
    academic_year TEXT NOT NULL,
    fields_json TEXT NOT NULL CHECK(json_valid(fields_json)),
    PRIMARY KEY (school_key, student_key)
  ) STRICT;
  DROP TRIGGER validate_registration_transition;
  CREATE TRIGGER validate_registration_transition BEFORE UPDATE OF status ON registration_workflow
  WHEN OLD.status <> NEW.status AND NOT (
    (OLD.status = 'Draft' AND NEW.status = 'Documents uploaded') OR
    (OLD.status = 'Draft' AND NEW.status = 'Verification pending' AND EXISTS (
      SELECT 1 FROM registrations r JOIN class10_records c
        ON c.school_key = class10_key(r.school_name) AND c.student_key = class10_key(r.profile ->> 'studentId')
      WHERE r.id = OLD.registration_id AND is_class12(r.grade) = 1
    )) OR
    (OLD.status = 'Documents uploaded' AND NEW.status IN ('Verification pending', 'Draft')) OR
    (OLD.status = 'Verification pending' AND NEW.status IN ('Under review', 'Corrections required', 'Draft')) OR
    (OLD.status = 'Under review' AND NEW.status IN ('Verification pending', 'Corrections required', 'Approved', 'Draft')) OR
    (OLD.status = 'Corrections required' AND NEW.status = 'Verification pending')
  ) BEGIN
    SELECT RAISE(ABORT, 'Registration status transition is not allowed.');
  END;`,
  `CREATE TABLE initial_student_sms (
    registration_id TEXT PRIMARY KEY REFERENCES registrations(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    queued_at INTEGER NOT NULL
  ) STRICT;`,
]

export function migrateDatabase(database: DatabaseSync) {
  registerAuditIdentity(database)
  database.function('class10_key', { deterministic: true }, class10Key)
  database.function('is_class12', { deterministic: true }, (grade) => Number(typeof grade === 'string' && isClass12(grade)))
  // Read the version after taking the write lock so concurrent startups cannot apply it twice.
  database.exec('BEGIN IMMEDIATE')
  try {
    const version = database.prepare('PRAGMA user_version').get()?.user_version
    if (typeof version !== 'number' || version < 0 || version > migrations.length) {
      throw new Error(`Unsupported SQLite schema version: ${version}.`)
    }

    for (let index = version; index < migrations.length; index += 1) {
      database.exec(migrations[index])
      database.exec(`PRAGMA user_version = ${index + 1}`)
    }
    database.exec('COMMIT')
  } catch (error) {
    try {
      database.exec('ROLLBACK')
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'SQLite migration and rollback failed.')
    }
    throw error
  }
}
