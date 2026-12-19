import { createHash, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { fieldNames, type Candidates, type ReviewFields } from '../ocr/candidates.js'
import type { PageExtraction } from '../ocr/repository.js'
import type { Registration } from '../registrations/repository.js'
import type { VerificationInput } from './compare.js'
import type { EvidenceSource, EvidenceValue, VerificationReport } from './types.js'

interface DocumentRow {
  documentId: string
  name: string
  categoryId: string
  status: 'Pending' | 'Processing' | 'Completed' | 'Failed' | null
  candidatesJson: string | null
  pagesJson: string | null
  reviewJson: string | null
}

export class VerificationRepository {
  private readonly pendingProposals
  private readonly documentRows
  private readonly registrationFields
  private readonly selectReport
  private readonly upsertReport
  private readonly insertHistory
  private readonly listHistory
  private readonly selectHistoricalReport

  constructor(database: DatabaseSync) {
    this.pendingProposals = database.prepare(`SELECT sequence, response_json AS json FROM student_invitations
      WHERE registration_id = ? AND response_json ->> 'mode' = 'correct' AND decision_json IS NULL ORDER BY sequence`)
    this.registrationFields = database.prepare(`
      SELECT student_full_name AS studentName, school_name AS schoolName, grade, academic_year AS academicYear,
        profile, sheet, row_number AS rowNumber
      FROM registrations LEFT JOIN registration_imports ON registration_id = registrations.id WHERE id = ?
    `)
    this.documentRows = database.prepare(`
      SELECT document.id AS documentId, original_name AS name, category_id AS categoryId, extraction.status,
        candidates_json AS candidatesJson, pages_json AS pagesJson, review.fields_json AS reviewJson
      FROM registration_documents document
      LEFT JOIN document_extractions extraction ON extraction.document_id = document.id
      LEFT JOIN document_ocr_reviews review ON review.id = (
        SELECT MAX(id) FROM document_ocr_reviews WHERE document_id = document.id
      )
      WHERE registration_id = ? AND category_id <> 'student-photograph' ORDER BY document.sequence
    `)
    this.selectReport = database.prepare(`
      SELECT input_fingerprint AS fingerprint, COALESCE(report_version, input_fingerprint) AS version, report_json AS reportJson
      FROM registration_verifications WHERE registration_id = ?
    `)
    this.upsertReport = database.prepare(`
      INSERT INTO registration_verifications(registration_id, input_fingerprint, report_version, report_json)
      VALUES (?, ?, ?, ?) ON CONFLICT(registration_id) DO UPDATE
      SET input_fingerprint = excluded.input_fingerprint, report_version = excluded.report_version, report_json = excluded.report_json
    `)
    this.insertHistory = database.prepare(`
      INSERT INTO registration_verification_history(registration_id, version, report_json) VALUES (?, ?, ?)
    `)
    this.listHistory = database.prepare(`
      SELECT version, report_json ->> 'checkedAt' AS checkedAt FROM registration_verification_history
      WHERE registration_id = ? ORDER BY sequence DESC
    `)
    this.selectHistoricalReport = database.prepare(`
      SELECT report_json AS reportJson FROM registration_verification_history WHERE registration_id = ? AND version = ?
    `)
  }

  snapshot(registration: Registration) {
    const rows = this.documentRows.all(registration.id) as unknown as DocumentRow[]
    const input: VerificationInput = { studentName: [], dateOfBirth: [], guardianNames: [], schoolName: [], referenceNumber: [] }
    const currentForm = this.registrationFields.get(registration.id) as {
      studentName: string; schoolName: string; grade: string; academicYear: string; profile: string; sheet?: string; rowNumber?: number
    }
    const { studentName, schoolName, grade, academicYear } = currentForm
    const profile = JSON.parse(currentForm.profile)
    const form = { studentName, schoolName, dateOfBirth: profile.dateOfBirth ?? '', guardianNames: profile.guardianNames ?? '' }
    const source = currentForm.sheet ? `Registration form (${currentForm.sheet}, row ${currentForm.rowNumber})` : 'Registration form'
    for (const [name, value] of Object.entries(form) as [keyof typeof form, string][]) {
      if (value.trim()) {
        input[name].push({ name: source, origin: 'Registration form', values: [{
          value, pageConfidence: null, calendar: name === 'dateOfBirth' ? profile.dateCalendar : undefined,
        }] })
      }
    }
    const proposals = this.pendingProposals.all(registration.id)
    const comparisonFields = {
      studentName: 'studentFullName', schoolName: 'schoolName', guardianNames: 'guardianNames', dateOfBirth: 'dateOfBirth',
    } as const
    for (const proposal of proposals) {
      const { original, changes } = JSON.parse(String(proposal.json))
      for (const [field, key] of Object.entries(comparisonFields) as [keyof typeof comparisonFields, string][]) {
        if (!(key in changes) && !(field === 'dateOfBirth' && 'dateCalendar' in changes)) continue
        const value = changes[key] ?? original[key]
        input[field].push({ name: 'Student proposal', origin: 'Student proposal',
          values: value ? [{ value, pageConfidence: null,
            calendar: field === 'dateOfBirth' ? changes.dateCalendar ?? original.dateCalendar : undefined }] : [] })
      }
    }
    for (const row of rows) {
      const candidates = row.candidatesJson ? JSON.parse(row.candidatesJson) as Candidates : {}
      const pages = row.pagesJson ? JSON.parse(row.pagesJson) as Pick<PageExtraction, 'page' | 'confidence'>[] : []
      const review = row.reviewJson ? JSON.parse(row.reviewJson) as ReviewFields : undefined
      const origin: EvidenceSource['origin'] = review ? 'Reviewer correction'
        : row.status === 'Completed' ? 'Extracted document' : 'Extraction unavailable'
      const confidence = new Map(pages.map(({ page, confidence }) => [page, confidence]))
      for (const field of fieldNames) {
        let values: EvidenceValue[] = []
        if (review) {
          const parts = field === 'guardianNames' ? review[field].split(/\r?\n/u) : [review[field]]
          values = parts.filter((value) => value.trim()).map((value) => ({
            value, calendar: field === 'dateOfBirth' ? review.dateCalendar : undefined, pageConfidence: null,
          }))
        } else if (row.status === 'Completed') {
          values = (candidates[field] ?? []).map((candidate) => ({
            ...candidate, pageConfidence: candidate.source === 'Embedded PDF text' ? null : confidence.get(candidate.page) ?? null,
          }))
        }
        input[field].push({ name: row.name, documentId: row.documentId, categoryId: row.categoryId, origin, values })
      }
    }
    const documents = {
      total: rows.length,
      completed: rows.filter(({ status }) => status === 'Completed').length,
    }
    const fingerprint = createHash('sha256').update(JSON.stringify({ version: 2, input, documents, proposals: proposals.length ? proposals : undefined, grade, academicYear, profile: currentForm.profile === '{}' ? undefined : profile })).digest('hex')
    const failed = rows.filter(({ status }) => status === 'Failed').map(({ documentId, name }) => ({ documentId, name }))
    return { fingerprint, documents: { ...documents, failed }, input }
  }

  load(registrationId: string) {
    const row = this.selectReport.get(registrationId) as { fingerprint: string; version: string; reportJson: string } | undefined
    return row && { fingerprint: row.fingerprint, version: row.version, report: JSON.parse(row.reportJson) as VerificationReport }
  }

  save(registrationId: string, fingerprint: string, report: VerificationReport) {
    const version = randomBytes(32).toString('hex')
    const json = JSON.stringify(report)
    this.insertHistory.run(registrationId, version, json)
    this.upsertReport.run(registrationId, fingerprint, version, json)
  }

  history(registrationId: string) {
    return this.listHistory.all(registrationId) as { version: string; checkedAt: string }[]
  }

  historicalReport(registrationId: string, version: string) {
    const row = this.selectHistoricalReport.get(registrationId, version) as { reportJson: string } | undefined
    return row && JSON.parse(row.reportJson) as VerificationReport
  }
}
