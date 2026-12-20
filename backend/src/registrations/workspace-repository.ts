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
export const class10Filters = ['matched', 'flagged', 'waiting', 'responses', 'resolved'] as const

export interface RegistrationQuery {
  q: string
  status?: RegistrationStatus
  sort: keyof typeof ordering
  page: number
  class10?: (typeof class10Filters)[number]
}

const pageSize = 10
const joined = `FROM registrations record
  JOIN registration_workflow workflow ON workflow.registration_id = record.id`
const filters = `WHERE (? = '' OR workflow.status = ?)
    AND (? = '' OR instr(registration_search_key(record.student_full_name), ?) > 0
      OR instr(registration_search_key(record.school_name), ?) > 0
      OR instr(registration_search_key(record.profile ->> 'studentId'), ?) > 0
      OR instr(registration_search_key(record.profile ->> 'nepaliName'), ?) > 0
      OR instr(registration_search_key(record.id), ?) > 0)`
const historicalFlag = `EXISTS (SELECT 1 FROM registration_verification_history h,
  json_each(h.report_json, '$.findings') f
  WHERE h.registration_id = record.id AND h.report_json ->> '$.documents.class10' = 'matched'
    AND f.value ->> 'status' <> 'Match')`
const openClass10Flag = `v.report_json ->> '$.documents.class10' = 'matched' AND workflow.status <> 'Approved'
  AND (EXISTS (SELECT 1 FROM json_each(v.report_json, '$.findings') f WHERE f.value ->> 'status' <> 'Match') OR ${historicalFlag})`
const waitingForStudent = `(${openClass10Flag}) AND invite.submitted_at IS NULL AND invite.revoked_at IS NULL
  AND invite.expires_at > unixepoch('subsec') * 1000
  AND invite.delivery_status IN ('Local outbox', 'Accepted by SMS provider')`
const class10State = `CASE
  WHEN EXISTS (SELECT 1 FROM student_invitations i WHERE i.registration_id = record.id
      AND i.response_json ->> 'mode' = 'correct' AND i.decision_json IS NULL) THEN 'responses'
  WHEN v.report_json ->> '$.documents.class10' = 'matched' THEN CASE
    WHEN ${openClass10Flag} THEN 'flagged'
    WHEN workflow.status = 'Approved' AND ${historicalFlag} THEN 'resolved'
    WHEN NOT EXISTS (SELECT 1 FROM json_each(v.report_json, '$.findings') f WHERE f.value ->> 'status' <> 'Match') THEN 'matched'
    WHEN workflow.status = 'Approved' THEN 'resolved'
    ELSE 'flagged' END
  END`
const class10Joined = `LEFT JOIN registration_verifications v ON v.registration_id = record.id
  LEFT JOIN student_invitations invite ON invite.sequence = (SELECT MAX(i.sequence) FROM student_invitations i WHERE i.registration_id = record.id)`
const class10Filtered = `${joined} ${class10Joined} ${filters} AND (? = '' OR ${class10State} = ?
  OR (? = 'flagged' AND ${openClass10Flag}) OR (? = 'waiting' AND ${waitingForStudent}))`

function searchKey(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}

export class RegistrationWorkspaceRepository {
  private readonly count
  private readonly results: Record<RegistrationQuery['sort'], StatementSync>
  private readonly counts
  private readonly attention
  private readonly recent
  private readonly class10Counts
  private readonly approvedExport

  constructor(private readonly database: DatabaseSync) {
    database.function('registration_search_key', { deterministic: true }, (value) => searchKey(String(value ?? '')))
    this.count = database.prepare(`SELECT COUNT(*) AS total ${class10Filtered}`)
    this.class10Counts = database.prepare(`SELECT ${class10State} AS result, COUNT(*) AS count,
      COUNT(*) FILTER (WHERE ${openClass10Flag}) AS flagged, COUNT(*) FILTER (WHERE ${waitingForStudent}) AS waiting ${joined}
      ${class10Joined} GROUP BY result`)
    this.approvedExport = database.prepare(`SELECT 1 FROM registration_approvals a JOIN registration_workflow w
      ON w.registration_id = a.registration_id WHERE w.status = 'Approved' LIMIT 1`)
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
        record.profile ->> 'studentId' AS studentId, record.grade, record.academic_year AS academicYear, workflow.status, record.created_at AS createdAt,
        ${class10State} AS class10,
        CASE WHEN ${openClass10Flag} THEN CASE
          WHEN invite.sequence IS NULL AND EXISTS (SELECT 1 FROM initial_student_sms q WHERE q.registration_id = record.id) THEN 'Queued for SMS'
          WHEN invite.sequence IS NULL THEN 'Not contacted'
          WHEN invite.submitted_at IS NOT NULL AND invite.response_json ->> 'mode' = 'confirm' THEN 'Confirmed by student'
          WHEN invite.submitted_at IS NOT NULL AND invite.decision_json IS NULL THEN 'Correction submitted'
          WHEN invite.decision_json ->> 'returned' = 1 THEN 'New response requested'
          WHEN invite.decision_json IS NOT NULL THEN 'Correction reviewed'
          WHEN invite.revoked_at IS NOT NULL OR invite.expires_at <= unixepoch('subsec') * 1000 THEN 'Needs a new link'
          WHEN invite.delivery_status = 'Sending' THEN 'Sending SMS'
          WHEN invite.delivery_status = 'SMS dispatch failed or unconfirmed' THEN 'SMS delivery needs attention'
          WHEN invite.delivery_status = 'Local outbox' THEN 'Awaiting student · preview link'
          ELSE 'Awaiting student' END END AS studentFollowUp
      ${class10Filtered}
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
      const selected = query.class10 ?? ''
      const args = [status, status, q, q, q, q, q, q, selected, selected, selected, selected]
      const total = Number(this.count.get(...args)?.total ?? 0)
      const pages = Math.max(1, Math.ceil(total / pageSize))
      const page = Math.min(query.page, pages)
      const items = this.results[query.sort].all(...args, pageSize, (page - 1) * pageSize)
      const class10Counts = { matched: 0, flagged: 0, waiting: 0, responses: 0, resolved: 0 }
      for (const row of this.class10Counts.all()) {
        const result = class10Filters.find(value => value === row.result)
        if (result && result !== 'flagged' && result !== 'waiting') class10Counts[result] = Number(row.count)
        class10Counts.flagged += Number(row.flagged)
        class10Counts.waiting += Number(row.waiting)
      }
      return { items, total, page, pages, pageSize, class10Counts, approvedExportAvailable: !!this.approvedExport.get() }
    })
  }

  dashboard(role: Role) {
    return this.read(() => ({
      counts: this.counts.get(),
      attention: this.attention.all(
        role === 'Administrator' ? 'Registration Officer' : role,
        role === 'Administrator' ? 'Reviewer' : role,
        role === 'Administrator' ? 'Registration Officer' : role,
        role === 'Administrator' ? 'Reviewer' : role,
      ),
      activity: this.recent.all(),
    }))
  }
}
