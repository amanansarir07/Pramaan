import { Router } from 'express'
import { hasRole, permit } from '../auth/access.js'
import type { SqliteDocumentRepository } from '../documents/repository.js'
import type { VisionReader } from './vision.js'
import type { ReviewService } from '../review/service.js'
import { additionalFields, fieldNames, type Calendar, type ReviewFields } from './candidates.js'
import type { OcrRepository } from './repository.js'

function readReview(body: unknown) {
  if (!body || typeof body !== 'object' || !('baseRevision' in body) || !('fields' in body)) return
  const { baseRevision, fields } = body
  if (typeof baseRevision !== 'number' || !Number.isSafeInteger(baseRevision) || baseRevision < 0
    || !fields || typeof fields !== 'object') return

  const data = fields as Record<string, unknown>
  const calendar = data.dateCalendar
  if (calendar !== 'BS' && calendar !== 'AD' && calendar !== 'Unknown') return

  const values = {} as Record<(typeof fieldNames)[number], string>
  for (const field of fieldNames) {
    const value = data[field]
    if (value === undefined && (additionalFields as readonly string[]).includes(field)) continue
    if (typeof value !== 'string' || value.length > 500) return
    values[field] = value.trim()
  }
  const dateCalendar: Calendar = values.dateOfBirth ? calendar : 'Unknown'
  return { baseRevision, fields: { ...values, dateCalendar } satisfies ReviewFields }
}

export function createOcrRouter(repository: OcrRepository, review: ReviewService, documents: SqliteDocumentRepository, vision?: VisionReader) {
  const router = Router()
  let visionBusy = false
  const path = '/:registrationId/documents/:documentId/ocr'

  router.use(path, (_request, response, next) => {
    response.set('Cache-Control', 'no-store')
    next()
  })

  router.get(path, (request, response) => {
    const { registrationId, documentId } = request.params
    const extraction = repository.get(registrationId, documentId)
    if (!extraction) {
      response.status(404).json({ error: 'Document not found.' })
      return
    }
    const readOnly = review.status(registrationId) === 'Approved'
    response.json({ ...extraction, visionAvailable: Boolean(vision) && ['image/png', 'image/jpeg'].includes(extraction.mediaType), reviewEnabled: hasRole(request.authUser, 'Reviewer') && !readOnly, readOnly })
  })

  router.post(`${path}/vision`, permit('Reviewer'), async (request, response) => {
    const { registrationId, documentId } = request.params
    if (!vision || request.body?.synthetic !== true) {
      response.status(403).json({ error: 'The synthetic image trial is unavailable or requires confirmation.' })
      return
    }
    if (visionBusy) {
      response.status(503).json({ error: 'An image trial is already running. Try again in a moment.' })
      return
    }
    review.assertMutable(registrationId)
    const document = documents.preview(registrationId, documentId)
    if (!document) {
      response.status(404).json({ error: 'Document not found.' })
      return
    }
    const { mediaType, content } = document
    if ((mediaType !== 'image/png' && mediaType !== 'image/jpeg') || content.byteLength > 3 * 1024 * 1024) {
      response.status(400).json({ error: 'Choose a synthetic JPG or PNG image up to 3 MB.' })
      return
    }
    visionBusy = true
    try {
      response.json({ candidates: await vision({ mediaType, content }) })
    } catch {
      response.status(502).json({ error: 'The image provider did not return usable evidence. Review the original and local OCR results.' })
    } finally {
      visionBusy = false
    }
  })

  router.post(`${path}/retry`, (request, response) => {
    const { registrationId, documentId } = request.params
    review.assertMutable(registrationId)
    const extraction = repository.get(registrationId, documentId)
    if (!extraction) {
      response.status(404).json({ error: 'Document not found.' })
    } else if (repository.retry(registrationId, documentId)) {
      response.status(202).json({ status: 'Pending' })
    } else {
      response.status(409).json({ error: 'Only failed extractions can be retried.' })
    }
  })

  router.put(`${path}/review`, permit('Reviewer'), (request, response) => {
    const { registrationId, documentId } = request.params
    if (!repository.get(registrationId, documentId)) {
      response.status(404).json({ error: 'Document not found.' })
      return
    }
    const review = readReview(request.body)
    if (!review) {
      response.status(400).json({ error: 'Check the correction fields and calendar selection.' })
      return
    }
    if (!repository.review(registrationId, documentId, review.baseRevision, review.fields)) {
      response.status(409).json({ error: 'The review changed or extraction is incomplete. Reload before saving.' })
      return
    }
    response.json(repository.get(registrationId, documentId)?.review)
  })

  return router
}
