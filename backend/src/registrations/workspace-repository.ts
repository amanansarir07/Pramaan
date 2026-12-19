import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { Role } from '../auth/identity.js'
import type { RegistrationStatus } from './repository.js'

const ordering = {
  newest: 'record.created_at DESC, record.sequence DESC',
  oldest: 'record.created_at ASC, record.sequence ASC',
  student: 'registration_search_key(record.student_full_name) ASC, record.sequence DESC',
  school: 'registration_search_key(record.school_name) ASC, record.sequence DESC',
} as const

export const registrationSorts = Object.keys(ordering) as (keyof typeof ordering)[]

export interface RegistrationQuery {
  q: string
  status?: RegistrationStatus
  sort: keyof typeof ordering
  page: number
}

const pageSize = 10
const joined = `FROM registrations record
  JOIN registration_workflow workflow ON workflow.registration_id = record.id`
const filtered = `${joined}
  WHERE (? = '' OR workflow.status = ?)
    AND (? = '' OR instr(registration_search_key(record.student_full_name), ?) > 0
      OR instr(registration_search_key(record.school_name), ?) > 0
      OR instr(registration_search_key(record.profile ->> 'studentId'), ?) > 0
      OR instr(registration_search_key(record.profile ->> 'nepaliName'), ?) > 0
      OR instr(registration_search_key(record.id), ?) > 0)`

function searchKey(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}

export class RegistrationWorkspaceRepository {
  private readonly count
  private readonly results: Record<RegistrationQuery['sort'], StatementSync>
  private readonly counts
  private readonly attention
  private readonly recent

  constructor(private readonly database: DatabaseSync) {
    database.function('registration_search_key', { deterministic: true }, (value) => searchKey(String(value ?? '')))
    this.count = database.prepare(`SELECT COUNT(*) AS total ${filtered}`)
    this.results = {
      newest: this.prepareList('newest'),
      oldest: this.prepareList('oldest'),
      student: this.prepareList('student'),
      school: this.prepareList('school'),
    }
    this.counts = database.prepare(`
      SELECT COUNT(*) AS total,
        COUNT(*) FILTER (WHERE status = 'Verification pending') AS awaitingVerification,
        COUNT(*) FILTER (WHERE status = 'Corrections required') AS correctionsRequired,
        COUNT(*) FILTER (WHERE status = 'Under review') AS awaitingReview,
        COUNT(*) FILTER (WHERE status = 'Approved') AS approved
      FROM registration_workflow
    `)
    this.attention = database.prepare(`
      WITH document_state AS (
        SELECT document.registration_id, COUNT(*) AS total,
          COUNT(*) FILTER (WHERE extraction.status = 'Completed') AS completed
        FROM registration_documents document
        LEFT JOIN document_extractions extraction ON extraction.document_id = document.id
        GROUP BY document.registration_id
      ), candidates AS (
        SELECT record.id, record.student_full_name AS studentFullName, record.school_name AS schoolName,
          workflow.status, record.sequence,
          COALESCE((
            SELECT occurred_at FROM registration_audit
            WHERE registration_id = record.id AND to_status = workflow.status ORDER BY id DESC LIMIT 1
          ), record.created_at) AS stageSince,
          (
            SELECT document.id FROM registration_documents document
            JOIN document_extractions extraction ON extraction.document_id = document.id
            WHERE document.registration_id = record.id AND extraction.status = 'Failed'
            ORDER BY document.sequence LIMIT 1
          ) AS failedDocumentId,
          COALESCE(document_state.total, 0) > 0 AND document_state.total = document_state.completed AS ready
        ${joined}
        LEFT JOIN document_state ON document_state.registration_id = record.id
        WHERE workflow.status IN ('Corrections required', 'Documents uploaded', 'Verification pending', 'Under review')
      ), tasks AS (
        SELECT *, CASE
          WHEN ? = 'Registration Officer' AND status = 'Corrections required' THEN 'corrections'
          WHEN ? = 'Reviewer' AND status = 'Under review' THEN 'review'
          WHEN failedDocumentId IS NOT NULL AND status IN ('Documents uploaded', 'Verification pending') THEN 'extraction'
          WHEN ? = 'Registration Officer' AND status = 'Documents uploaded' THEN 'submit'
          WHEN ? = 'Reviewer' AND status = 'Verification pending' AND ready THEN 'verification'
        END AS task
        FROM candidates
      )
      SELECT id, studentFullName, schoolName, status, stageSince, failedDocumentId, task
      FROM tasks WHERE task IS NOT NULL
      ORDER BY CASE task WHEN 'corrections' THEN 0 WHEN 'review' THEN 0 WHEN 'extraction' THEN 1 ELSE 2 END,
        stageSince ASC, sequence ASC
      LIMIT 8
    `)
    this.recent = database.prepare(`
      SELECT audit.id, audit.registration_id AS registrationId, record.student_full_name AS studentFullName,
        audit.kind, audit.to_status AS toStatus, audit.occurred_at AS occurredAt
      FROM registration_audit audit JOIN registrations record ON record.id = audit.registration_id
      WHERE audit.kind <> 'workflow_initialized'
      ORDER BY audit.id DESC LIMIT 8
    `)
  }

  private prepareList(sort: RegistrationQuery['sort']) {
    return this.database.prepare(`
      SELECT record.id, record.student_full_name AS studentFullName, record.school_name AS schoolName,
        record.profile ->> 'studentId' AS studentId, record.grade, record.academic_year AS academicYear, workflow.status, record.created_at AS createdAt
      ${filtered}
      ORDER BY ${ordering[sort]} LIMIT ? OFFSET ?
    `)
  }

  private read<T>(query: () => T) {
    this.database.exec('BEGIN')
    try {
      return query()
    } finally {
      this.database.exec('ROLLBACK')
    }
  }

  list(query: RegistrationQuery) {
    return this.read(() => {
      const q = searchKey(query.q)
      const status = query.status ?? ''
      const args = [status, status, q, q, q, q, q, q]
      const total = Number(this.count.get(...args)?.total ?? 0)
      const pages = Math.max(1, Math.ceil(total / pageSize))
      const page = Math.min(query.page, pages)
      const items = this.results[query.sort].all(...args, pageSize, (page - 1) * pageSize)
      return { items, total, page, pages, pageSize }
    })
  }

  dashboard(role: Exclude<Role, 'Administrator'>) {
    return this.read(() => ({
      counts: this.counts.get(),
      attention: this.attention.all(role, role, role, role),
      activity: this.recent.all(),
    }))
  }
}
