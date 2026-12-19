import { Router } from 'express'
import { permit } from '../auth/access.js'
import type { ReviewService } from '../review/service.js'
import { fieldNames, type Calendar, type ReviewFields } from './candidates.js'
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
    if (typeof value !== 'string' || value.length > 500) return
    values[field] = value.trim()
  }
  const dateCalendar: Calendar = values.dateOfBirth ? calendar : 'Unknown'
  return { baseRevision, fields: { ...values, dateCalendar } satisfies ReviewFields }
}

export function createOcrRouter(repository: OcrRepository, review: ReviewService) {
  const router = Router()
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
    response.json({ ...extraction, reviewEnabled: request.authUser?.role === 'Reviewer' && !readOnly, readOnly })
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
