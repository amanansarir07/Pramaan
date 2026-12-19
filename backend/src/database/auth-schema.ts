export const authSchema = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('Administrator', 'Registration Officer', 'Reviewer')),
    password_hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    session_version INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE TABLE user_audit (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    actor_user_id TEXT REFERENCES users(id),
    kind TEXT NOT NULL,
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;
  CREATE TRIGGER audit_account_create AFTER INSERT ON users BEGIN
    INSERT INTO user_audit(user_id, actor_user_id, kind) VALUES (NEW.id, audit_user_id(), 'user_created');
  END;
  CREATE TRIGGER audit_account_update AFTER UPDATE ON users BEGIN
    INSERT INTO user_audit(user_id, actor_user_id, kind) VALUES (NEW.id, audit_user_id(), 'user_updated');
  END;
  CREATE TABLE auth_sessions (
    id_hash TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX auth_sessions_expiry ON auth_sessions(expires_at);
  CREATE TABLE login_limits (
    bucket TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX login_limits_expiry ON login_limits(expires_at);

  ALTER TABLE registration_audit ADD COLUMN user_id TEXT REFERENCES users(id);
  ALTER TABLE registration_resolutions ADD COLUMN user_id TEXT REFERENCES users(id);
  DROP TRIGGER create_registration_workflow;
  CREATE TRIGGER create_registration_workflow AFTER INSERT ON registrations BEGIN
    INSERT INTO registration_workflow(registration_id, status) VALUES(NEW.id, 'Draft');
    INSERT INTO registration_audit(registration_id, kind, to_status, actor, user_id)
    VALUES(NEW.id, 'registration_created', 'Draft', audit_user_name(), audit_user_id());
  END;
  CREATE TRIGGER audit_registration_update AFTER UPDATE OF student_full_name, school_name, grade, academic_year ON registrations
  WHEN OLD.student_full_name <> NEW.student_full_name OR OLD.school_name <> NEW.school_name
    OR OLD.grade <> NEW.grade OR OLD.academic_year <> NEW.academic_year BEGIN
    INSERT INTO registration_audit(registration_id, kind, actor, user_id)
    VALUES(NEW.id, 'registration_updated', audit_user_name(), audit_user_id());
  END;
  DROP TRIGGER audit_registration_transition;
  CREATE TRIGGER audit_registration_transition AFTER UPDATE OF status ON registration_workflow
  WHEN OLD.status <> NEW.status BEGIN
    INSERT INTO registration_audit(registration_id, kind, actor, note, from_status, to_status, user_id)
    VALUES(NEW.registration_id, 'status_changed', COALESCE(NEW.actor, audit_user_name()), NEW.note, OLD.status, NEW.status, audit_user_id());
  END;
  DROP TRIGGER audit_document_upload;
  CREATE TRIGGER audit_document_upload AFTER INSERT ON registration_documents BEGIN
    INSERT INTO registration_audit(registration_id, kind, note, actor, user_id)
    VALUES(NEW.registration_id, 'document_uploaded', NEW.original_name, audit_user_name(), audit_user_id());
    UPDATE registration_workflow SET status = CASE status
      WHEN 'Draft' THEN 'Documents uploaded' WHEN 'Under review' THEN 'Verification pending' END,
      actor = NULL, note = NULL WHERE registration_id = NEW.registration_id AND status IN ('Draft', 'Under review');
  END;
  DROP TRIGGER audit_document_delete;
  CREATE TRIGGER audit_document_delete AFTER DELETE ON registration_documents BEGIN
    INSERT INTO registration_audit(registration_id, kind, note, actor, user_id)
    SELECT OLD.registration_id, 'document_deleted', OLD.original_name, audit_user_name(), audit_user_id()
    WHERE EXISTS (SELECT 1 FROM registrations WHERE id = OLD.registration_id);
    UPDATE registration_workflow SET status = CASE
      WHEN NOT EXISTS (SELECT 1 FROM registration_documents WHERE registration_id = OLD.registration_id) THEN 'Draft'
      WHEN status = 'Under review' THEN 'Verification pending' ELSE status END,
      actor = NULL, note = NULL
      WHERE registration_id = OLD.registration_id AND status IN ('Documents uploaded', 'Verification pending', 'Under review');
  END;
  DROP TRIGGER audit_extraction_status;
  CREATE TRIGGER audit_extraction_status AFTER UPDATE OF status ON document_extractions
  WHEN OLD.status <> NEW.status AND NEW.status IN ('Completed', 'Failed', 'Pending') BEGIN
    INSERT INTO registration_audit(registration_id, kind, note, actor, user_id)
    SELECT registration_id, CASE NEW.status WHEN 'Completed' THEN 'extraction_completed'
      WHEN 'Failed' THEN 'extraction_failed' ELSE 'extraction_retried' END, original_name, audit_user_name(), audit_user_id()
    FROM registration_documents WHERE id = NEW.document_id;
  END;
  DROP TRIGGER audit_ocr_correction;
  CREATE TRIGGER audit_ocr_correction AFTER INSERT ON document_ocr_reviews BEGIN
    INSERT INTO registration_audit(registration_id, kind, note, actor, user_id)
    SELECT registration_id, 'extraction_corrected', original_name, audit_user_name(), audit_user_id()
    FROM registration_documents WHERE id = NEW.document_id;
    UPDATE registration_workflow SET status = 'Verification pending', actor = NULL, note = NULL
    WHERE status = 'Under review' AND registration_id = (
      SELECT registration_id FROM registration_documents WHERE id = NEW.document_id
    );
  END;
`
