import type { DatabaseSync } from 'node:sqlite'
import { registerAuditIdentity } from '../auth/identity.js'
import { authSchema } from './auth-schema.js'
import { reviewSchema } from './review-schema.js'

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
]

export function migrateDatabase(database: DatabaseSync) {
  registerAuditIdentity(database)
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
