import { createHash } from 'node:crypto'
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
  private readonly documentRows
  private readonly registrationFields
  private readonly selectReport
  private readonly upsertReport

  constructor(database: DatabaseSync) {
    this.registrationFields = database.prepare(`
      SELECT student_full_name AS studentName, school_name AS schoolName, grade, academic_year AS academicYear
      FROM registrations WHERE id = ?
    `)
    this.documentRows = database.prepare(`
      SELECT document.id AS documentId, original_name AS name, category_id AS categoryId, extraction.status,
        candidates_json AS candidatesJson, pages_json AS pagesJson, review.fields_json AS reviewJson
      FROM registration_documents document
      LEFT JOIN document_extractions extraction ON extraction.document_id = document.id
      LEFT JOIN document_ocr_reviews review ON review.id = (
        SELECT MAX(id) FROM document_ocr_reviews WHERE document_id = document.id
      )
      WHERE registration_id = ? ORDER BY document.sequence
    `)
    this.selectReport = database.prepare(`
      SELECT input_fingerprint AS fingerprint, report_json AS reportJson
      FROM registration_verifications WHERE registration_id = ?
    `)
    this.upsertReport = database.prepare(`
      INSERT INTO registration_verifications(registration_id, input_fingerprint, report_json)
      VALUES (?, ?, ?) ON CONFLICT(registration_id) DO UPDATE
      SET input_fingerprint = excluded.input_fingerprint, report_json = excluded.report_json
    `)
  }

  snapshot(registration: Registration) {
    const rows = this.documentRows.all(registration.id) as unknown as DocumentRow[]
    const input: VerificationInput = { studentName: [], dateOfBirth: [], guardianNames: [], schoolName: [], referenceNumber: [] }
    const currentForm = this.registrationFields.get(registration.id) as {
      studentName: string; schoolName: string; grade: string; academicYear: string
    }
    const { studentName, schoolName, grade, academicYear } = currentForm
    const form = { studentName, schoolName }
    for (const [name, value] of Object.entries(form) as [keyof typeof form, string][]) {
      if (value.trim()) {
        input[name].push({ name: 'Registration form', origin: 'Registration form', values: [{ value, pageConfidence: null }] })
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
            ...candidate, pageConfidence: confidence.get(candidate.page) ?? null,
          }))
        }
        input[field].push({ name: row.name, documentId: row.documentId, categoryId: row.categoryId, origin, values })
      }
    }
    const documents = { total: rows.length, completed: rows.filter(({ status }) => status === 'Completed').length }
    const fingerprint = createHash('sha256').update(JSON.stringify({ version: 2, input, documents, grade, academicYear })).digest('hex')
    return { fingerprint, documents, input }
  }

  load(registrationId: string) {
    const row = this.selectReport.get(registrationId) as { fingerprint: string; reportJson: string } | undefined
    return row && { fingerprint: row.fingerprint, report: JSON.parse(row.reportJson) as VerificationReport }
  }

  save(registrationId: string, fingerprint: string, report: VerificationReport) {
    this.upsertReport.run(registrationId, fingerprint, JSON.stringify(report))
  }
}
