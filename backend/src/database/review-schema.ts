export const reviewSchema = `
  CREATE TABLE registration_workflow (
    registration_id TEXT PRIMARY KEY REFERENCES registrations(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN (
      'Draft', 'Documents uploaded', 'Verification pending', 'Under review', 'Corrections required', 'Approved'
    )),
    actor TEXT,
    note TEXT,
    correction_version TEXT
  ) STRICT;
  CREATE TABLE registration_audit (
    id INTEGER PRIMARY KEY,
    registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    actor TEXT,
    note TEXT,
    from_status TEXT,
    to_status TEXT,
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;
  CREATE INDEX registration_audit_history ON registration_audit(registration_id, id DESC);
  CREATE TABLE registration_resolutions (
    registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
    report_version TEXT NOT NULL,
    finding_index INTEGER NOT NULL,
    actor TEXT NOT NULL,
    note TEXT NOT NULL,
    resolved_at TEXT NOT NULL,
    PRIMARY KEY (registration_id, report_version, finding_index)
  ) STRICT;

  INSERT INTO registration_workflow(registration_id, status)
  SELECT id, CASE WHEN EXISTS (
    SELECT 1 FROM registration_documents WHERE registration_id = registrations.id
  ) THEN 'Documents uploaded' ELSE 'Draft' END FROM registrations;
  INSERT INTO registration_audit(registration_id, kind, to_status)
  SELECT registration_id, 'workflow_initialized', status FROM registration_workflow;

  CREATE TRIGGER create_registration_workflow AFTER INSERT ON registrations BEGIN
    INSERT INTO registration_workflow(registration_id, status) VALUES(NEW.id, 'Draft');
    INSERT INTO registration_audit(registration_id, kind, to_status) VALUES(NEW.id, 'registration_created', 'Draft');
  END;
  CREATE TRIGGER validate_registration_transition BEFORE UPDATE OF status ON registration_workflow
  WHEN OLD.status <> NEW.status AND NOT (
    (OLD.status = 'Draft' AND NEW.status = 'Documents uploaded') OR
    (OLD.status = 'Documents uploaded' AND NEW.status IN ('Verification pending', 'Draft')) OR
    (OLD.status = 'Verification pending' AND NEW.status IN ('Under review', 'Corrections required', 'Draft')) OR
    (OLD.status = 'Under review' AND NEW.status IN ('Verification pending', 'Corrections required', 'Approved', 'Draft')) OR
    (OLD.status = 'Corrections required' AND NEW.status = 'Verification pending')
  ) BEGIN
    SELECT RAISE(ABORT, 'Registration status transition is not allowed.');
  END;
  CREATE TRIGGER audit_registration_transition AFTER UPDATE OF status ON registration_workflow
  WHEN OLD.status <> NEW.status BEGIN
    INSERT INTO registration_audit(registration_id, kind, actor, note, from_status, to_status)
    VALUES(NEW.registration_id, 'status_changed', NEW.actor, NEW.note, OLD.status, NEW.status);
  END;

  CREATE TRIGGER lock_approved_document_insert BEFORE INSERT ON registration_documents
  WHEN (SELECT status FROM registration_workflow WHERE registration_id = NEW.registration_id) = 'Approved' BEGIN
    SELECT RAISE(ABORT, 'Approved registrations are read-only.');
  END;
  CREATE TRIGGER lock_approved_document_delete BEFORE DELETE ON registration_documents
  WHEN (SELECT status FROM registration_workflow WHERE registration_id = OLD.registration_id) = 'Approved' BEGIN
    SELECT RAISE(ABORT, 'Approved registrations are read-only.');
  END;
  CREATE TRIGGER audit_document_upload AFTER INSERT ON registration_documents BEGIN
    INSERT INTO registration_audit(registration_id, kind, note)
    VALUES(NEW.registration_id, 'document_uploaded', NEW.original_name);
    UPDATE registration_workflow SET status = CASE status
      WHEN 'Draft' THEN 'Documents uploaded' WHEN 'Under review' THEN 'Verification pending' END,
      actor = NULL, note = NULL WHERE registration_id = NEW.registration_id AND status IN ('Draft', 'Under review');
  END;
  CREATE TRIGGER audit_document_delete AFTER DELETE ON registration_documents BEGIN
    INSERT INTO registration_audit(registration_id, kind, note)
    VALUES(OLD.registration_id, 'document_deleted', OLD.original_name);
    UPDATE registration_workflow SET status = CASE
      WHEN NOT EXISTS (SELECT 1 FROM registration_documents WHERE registration_id = OLD.registration_id) THEN 'Draft'
      WHEN status = 'Under review' THEN 'Verification pending' ELSE status END,
      actor = NULL, note = NULL
      WHERE registration_id = OLD.registration_id AND status IN ('Documents uploaded', 'Verification pending', 'Under review');
  END;
  CREATE TRIGGER audit_extraction_status AFTER UPDATE OF status ON document_extractions
  WHEN OLD.status <> NEW.status AND NEW.status IN ('Completed', 'Failed', 'Pending') BEGIN
    INSERT INTO registration_audit(registration_id, kind, note)
    SELECT registration_id, CASE NEW.status WHEN 'Completed' THEN 'extraction_completed'
      WHEN 'Failed' THEN 'extraction_failed' ELSE 'extraction_retried' END, original_name
    FROM registration_documents WHERE id = NEW.document_id;
  END;
  CREATE TRIGGER lock_approved_ocr_correction BEFORE INSERT ON document_ocr_reviews
  WHEN EXISTS (
    SELECT 1 FROM registration_documents document JOIN registration_workflow workflow USING (registration_id)
    WHERE document.id = NEW.document_id AND workflow.status = 'Approved'
  ) BEGIN
    SELECT RAISE(ABORT, 'Approved registrations are read-only.');
  END;
  CREATE TRIGGER audit_ocr_correction AFTER INSERT ON document_ocr_reviews BEGIN
    INSERT INTO registration_audit(registration_id, kind, note)
    SELECT registration_id, 'extraction_corrected', original_name FROM registration_documents WHERE id = NEW.document_id;
    UPDATE registration_workflow SET status = 'Verification pending', actor = NULL, note = NULL
    WHERE status = 'Under review' AND registration_id = (
      SELECT registration_id FROM registration_documents WHERE id = NEW.document_id
    );
  END;
`
