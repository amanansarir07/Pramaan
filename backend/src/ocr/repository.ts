import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { VisionStatus } from './vision-pipeline.js'
import type { Candidates, ReviewFields } from './candidates.js'

export interface PageExtraction {
  page: number
  source: 'Embedded PDF text' | 'OCR'
  confidence: number | null
  text: string
  embeddedText?: string
}

interface ExtractionRow {
  originalName: string
  mediaType: string
  status: 'Pending' | 'Processing' | 'Completed' | 'Failed'
  originalText: string | null
  pagesJson: string | null
  candidatesJson: string | null
  error: string | null
  visionJson: string | null
}

export class OcrRepository {
  private readonly claimInbox
  private readonly claimJob
  private readonly input
  private readonly finishJob
  private readonly failJob
  private readonly retryJob
  private readonly readExtraction
  private readonly readReview
  private readonly saveReview

  constructor(private readonly database: DatabaseSync) {
    this.claimJob = database.prepare(`
      UPDATE document_extractions
      SET status = 'Processing', attempt_id = ?, lease_until = ?, error = NULL
      WHERE document_id = (
        SELECT document_id FROM document_extractions
        WHERE status = 'Pending' OR (status = 'Processing' AND lease_until < ?)
        ORDER BY status DESC, rowid LIMIT 1
      )
      RETURNING document_id AS documentId
    `)
    this.claimInbox = database.prepare(`
      UPDATE document_inbox SET status = 'Processing', attempt_id = ?, lease_until = ?, error = NULL
      WHERE id = (SELECT id FROM document_inbox WHERE status = 'Pending' OR (status = 'Processing' AND lease_until < ?)
        ORDER BY uploaded_at LIMIT 1)
      RETURNING id AS documentId
    `)
    this.input = database.prepare('SELECT media_type AS mediaType, content, category_id AS categoryId FROM registration_documents WHERE id = ? UNION ALL SELECT media_type, content, category_id FROM document_inbox WHERE id = ?')
    this.finishJob = database.prepare(`
      UPDATE document_extractions SET status = 'Completed', original_text = ?, pages_json = ?, candidates_json = ?, vision_json = ?,
        lease_until = NULL, attempt_id = NULL WHERE document_id = ? AND attempt_id = ?
    `)
    this.failJob = database.prepare(`
      UPDATE document_extractions SET status = 'Failed', error = ?, vision_json = ?, lease_until = NULL, attempt_id = NULL
      WHERE document_id = ? AND attempt_id = ?
    `)
    this.retryJob = database.prepare(`
      UPDATE document_extractions SET status = 'Pending', error = NULL WHERE status = 'Failed' AND document_id = ?
        AND EXISTS (SELECT 1 FROM registration_documents WHERE id = ? AND registration_id = ?)
    `)
    this.readExtraction = database.prepare(`
      SELECT original_name AS originalName, media_type AS mediaType, document_extractions.status,
        original_text AS originalText, pages_json AS pagesJson, candidates_json AS candidatesJson, error, vision_json AS visionJson
      FROM document_extractions JOIN registration_documents ON registration_documents.id = document_id
      WHERE registration_id = ? AND document_id = ?
    `)
    this.readReview = database.prepare(`
      SELECT id AS revision, fields_json AS fieldsJson, reviewed_at AS reviewedAt FROM document_ocr_reviews
      WHERE document_id = ? ORDER BY id DESC LIMIT 1
    `)
    this.saveReview = database.prepare(`
      INSERT INTO document_ocr_reviews(document_id, fields_json, reviewed_at)
      SELECT extraction.document_id, ?, ? FROM document_extractions extraction
      JOIN registration_documents document ON document.id = extraction.document_id
      WHERE document.registration_id = ? AND extraction.document_id = ? AND extraction.status = 'Completed'
        AND COALESCE((SELECT MAX(id) FROM document_ocr_reviews WHERE document_id = extraction.document_id), 0) = ?
    `)
  }

  claim() {
    const attemptId = randomUUID()
    const now = Date.now()
    const args = [attemptId, now + 180_000, now] as const
    const row = this.claimJob.get(...args) ?? this.claimInbox.get(...args)
    return typeof row?.documentId === 'string' ? { documentId: row.documentId, attemptId } : undefined
  }

  readInput(documentId: string) {
    return this.input.get(documentId, documentId) as { mediaType: string; content: Uint8Array; categoryId: string } | undefined
  }

  complete(documentId: string, attemptId: string, pages: PageExtraction[], candidates: Candidates, vision?: VisionStatus) {
    const originalText = pages.map(({ text, embeddedText }) => embeddedText ? embeddedText + '\n\n' + text : text).join('\n\n')
    const pageMetadata = pages.map(({ page, source, confidence, embeddedText }) => ({ page, source, confidence, mixed: !!embeddedText }))
    const args = [originalText, JSON.stringify(pageMetadata), JSON.stringify(candidates), vision ? JSON.stringify(vision) : null, documentId, attemptId] as const
    if (!this.finishJob.run(...args).changes) {
      this.database.prepare(`UPDATE document_inbox SET status = 'Completed', original_text = ?, pages_json = ?,
        candidates_json = ?, vision_json = ?, lease_until = NULL, attempt_id = NULL WHERE id = ? AND attempt_id = ?`).run(...args)
    }
  }

  fail(documentId: string, attemptId: string, error: string, vision?: VisionStatus) {
    const args = [error, vision ? JSON.stringify(vision) : null, documentId, attemptId] as const
    if (!this.failJob.run(...args).changes) {
      this.database.prepare(`UPDATE document_inbox SET status = 'Failed', error = ?, vision_json = ?, lease_until = NULL,
        attempt_id = NULL WHERE id = ? AND attempt_id = ?`).run(...args)
    }
  }

  retry(registrationId: string, documentId: string) {
    return Number(this.retryJob.run(documentId, documentId, registrationId).changes) === 1
  }

  get(registrationId: string, documentId: string) {
    const row = this.readExtraction.get(registrationId, documentId) as unknown as ExtractionRow | undefined
    if (!row) return undefined
    const { pagesJson, candidatesJson, visionJson, ...result } = row
    const review = this.readReview.get(documentId) as { revision: number; fieldsJson: string; reviewedAt: string } | undefined
    return {
      ...result,
      vision: visionJson ? JSON.parse(visionJson) as VisionStatus : null,
      pages: pagesJson ? JSON.parse(pagesJson) as Omit<PageExtraction, 'text'>[] : [],
      candidates: candidatesJson ? JSON.parse(candidatesJson) as Candidates : {},
      review: review ? {
        revision: review.revision,
        fields: JSON.parse(review.fieldsJson) as ReviewFields,
        reviewedAt: review.reviewedAt,
      } : null,
    }
  }

  review(registrationId: string, documentId: string, baseRevision: number, fields: ReviewFields) {
    const result = this.saveReview.run(JSON.stringify(fields), new Date().toISOString(), registrationId, documentId, baseRevision)
    return Number(result.changes) === 1
  }
}
