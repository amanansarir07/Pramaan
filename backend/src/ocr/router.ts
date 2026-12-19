import { createHash, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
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

export function createOcrRouter(repository: OcrRepository, reviewerKey: string | undefined) {
  const router = Router()
  const path = '/:registrationId/documents/:documentId/ocr'
  const keyHash = reviewerKey ? createHash('sha256').update(reviewerKey).digest() : undefined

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
    response.json({ ...extraction, reviewEnabled: Boolean(keyHash) })
  })

  router.post(`${path}/retry`, (request, response) => {
    const { registrationId, documentId } = request.params
    const extraction = repository.get(registrationId, documentId)
    if (!extraction) {
      response.status(404).json({ error: 'Document not found.' })
    } else if (repository.retry(registrationId, documentId)) {
      response.status(202).json({ status: 'Pending' })
    } else {
      response.status(409).json({ error: 'Only failed extractions can be retried.' })
    }
  })

  router.put(`${path}/review`, (request, response) => {
    if (!keyHash) {
      response.status(403).json({ error: 'Reviewer access has not been configured.' })
      return
    }
    const key = /^Bearer (\S+)$/i.exec(request.get('Authorization') ?? '')?.[1]
    if (!key || !timingSafeEqual(keyHash, createHash('sha256').update(key).digest())) {
      response.status(403).json({ error: 'Enter a valid reviewer access key.' })
      return
    }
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
