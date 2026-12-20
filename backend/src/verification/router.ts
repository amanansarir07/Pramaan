import { Router } from 'express'
import { permit } from '../auth/access.js'
import type { RegistrationRepository } from '../registrations/repository.js'
import type { ReviewService } from '../review/service.js'
import { addAdvisoryFindings, type VerificationAiProvider } from './ai.js'
import { verifyEvidence } from './compare.js'
import type { VerificationRepository } from './repository.js'

export function createVerificationRouter(
  registrations: RegistrationRepository,
  repository: VerificationRepository,
  review: ReviewService,
  provider?: VerificationAiProvider,
) {
  const router = Router()
  const path = '/:registrationId/verification'
  const running = new Set<string>()

  router.get(`${path}/history/:version`, (request, response) => {
    response.set('Cache-Control', 'no-store')
    const report = review.historicalReport(request.params.registrationId, request.params.version)
    if (!report) {
      response.status(404).json({ error: 'Verification report not found.' })
      return
    }
    response.json(report)
  })

  router.get(path, async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const { registrationId } = request.params
    const registration = await registrations.findById(registrationId)
    if (!registration) {
      response.status(404).json({ error: 'Registration not found.' })
      return
    }
    const previous = repository.load(registrationId)
    const current = repository.snapshot(registration)
    response.json({
      status: registration.status,
      report: previous?.report ?? null,
      stale: Boolean(previous && previous.fingerprint !== current.fingerprint),
      documents: current.documents,
      aiAvailable: Boolean(provider),
    })
  })

  router.post(path, permit('Reviewer'), async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const { registrationId } = request.params
    if (running.has(registrationId)) {
      response.status(409).json({ error: 'Verification is already running for this registration.' })
      return
    }
    running.add(registrationId)
    try {
      const registration = await registrations.findById(registrationId)
      if (!registration) {
        response.status(404).json({ error: 'Registration not found.' })
        return
      }
      const snapshot = repository.snapshot(registration)
      review.assertReadyToVerify(registrationId, snapshot.documents)
      const findings = verifyEvidence(snapshot)
      const ai = await addAdvisoryFindings(findings, provider)
      const report = {
        findings: findings.map(({ aiEligible: _eligible, ...finding }) => finding),
        documents: snapshot.documents,
        checkedAt: new Date().toISOString(),
        ai,
      }
      review.saveVerification(registration, snapshot.fingerprint, report)
      response.json({ status: review.status(registrationId), report, stale: false, documents: snapshot.documents, aiAvailable: Boolean(provider) })
    } finally {
      running.delete(registrationId)
    }
  })
  return router
}
