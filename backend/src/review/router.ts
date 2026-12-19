import { Router } from 'express'
import type { RegistrationRepository } from '../registrations/repository.js'
import type { ReviewCommand, ReviewService } from './service.js'

function parseCommand(body: unknown): ReviewCommand | undefined {
  if (!body || typeof body !== 'object') return
  const { action, note, reportVersion, findingIndex } = body as Record<string, unknown>
  if (action !== 'submit' && action !== 'request-corrections' && action !== 'approve' && action !== 'note' && action !== 'resolve') return
  if (typeof note !== 'string' || note.length > 1500
    || ((action === 'resolve' || action === 'request-corrections' || action === 'note') && !note.trim())) return
  if ((action === 'resolve' || action === 'approve') && (typeof reportVersion !== 'string' || !/^[a-f0-9]{64}$/u.test(reportVersion))) return
  if (action === 'resolve' && (typeof findingIndex !== 'number' || !Number.isSafeInteger(findingIndex) || findingIndex < 0)) return
  return {
    action, note: note.trim(),
    reportVersion: typeof reportVersion === 'string' ? reportVersion : undefined,
    findingIndex: typeof findingIndex === 'number' ? findingIndex : undefined,
  }
}

export function createReviewRouter(registrations: RegistrationRepository, review: ReviewService) {
  const router = Router()
  const path = '/:registrationId/review'

  router.get(path, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const registration = await registrations.findById(request.params.registrationId)
    if (!registration) {
      response.status(404).json({ error: 'Registration not found.' })
      return
    }
    response.json(review.workspace(registration))
  })

  router.post(`${path}/actions`, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const registration = await registrations.findById(request.params.registrationId)
    if (!registration) {
      response.status(404).json({ error: 'Registration not found.' })
      return
    }
    const command = parseCommand(request.body)
    if (!command) {
      response.status(400).json({ error: 'Check the reviewer name, note and selected review action.' })
      return
    }
    const user = request.authUser
    const allowed = command.action === 'submit' ? user?.role === 'Registration Officer' : user?.role === 'Reviewer'
    if (!user || !allowed) {
      response.status(403).json({ error: 'Your role does not allow this review action.' })
      return
    }
    response.json(review.act(registration, command, user))
  })

  return router
}
