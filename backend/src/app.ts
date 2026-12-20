import { submissionRouter } from './registrations/submissions.js'
import { followUpRouter } from './registrations/follow-up-router.js'
import { studentReviewRouters } from './registrations/student-review.js'
import { StudentConflict } from './registrations/sqlite-repository.js'
import { importRouter } from './registrations/imports.js'
import express, { type ErrorRequestHandler } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { authenticate, csrfProtection, permit } from './auth/access.js'
import { createAdminRouter } from './auth/admin-router.js'
import { PasswordBusy } from './auth/passwords.js'
import { AuthRepository } from './auth/repository.js'
import { createAuthRouter } from './auth/router.js'
import { createSession, type sessionConfiguration } from './auth/session.js'
import { documentInboxRouter } from './documents/inbox.js'
import type { DocumentCategory } from './documents/categories.js'
import type { SqliteDocumentRepository } from './documents/repository.js'
import { createDocumentsRouter } from './documents/router.js'
import type { OcrRepository } from './ocr/repository.js'
import { createVisionReader } from './ocr/vision.js'
import { createOcrRouter } from './ocr/router.js'
import type { RegistrationRepository } from './registrations/repository.js'
import { createRegistrationsRouter } from './registrations/router.js'
import { RegistrationWorkspaceRepository } from './registrations/workspace-repository.js'
import { createRegistrationWorkspaceRouter } from './registrations/workspace-router.js'
import { createReviewRouter } from './review/router.js'
import { approvedMessage, ReviewConflict, type ReviewService } from './review/service.js'
import type { VerificationAiProvider } from './verification/ai.js'
import type { VerificationRepository } from './verification/repository.js'
import { createVerificationRouter } from './verification/router.js'
import { demoResetRouter } from './registrations/demo-reset.js'

const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  if (response.headersSent) {
    next(error)
    return
  }
  if (error instanceof StudentConflict || error instanceof ReviewConflict || (error instanceof Error && error.message === approvedMessage)) {
    response.status(409).json({ error: error.message })
    return
  }
  if (error instanceof PasswordBusy) {
    response.set('Retry-After', '2').status(503).json({ error: 'Sign-in services are busy. Try again in a moment.' })
    return
  }

  const status = error instanceof Error && 'status' in error ? error.status : undefined
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500) {
    response.status(status).json({ error: 'Invalid request' })
    return
  }

  console.error('A request failed due to an internal application error.')
  response.status(500).json({ error: 'Internal server error' })
}

export function createApp(
  repository: RegistrationRepository,
  documents: SqliteDocumentRepository,
  categories: readonly DocumentCategory[],
  ocr: OcrRepository,
  database: DatabaseSync,
  authConfig: ReturnType<typeof sessionConfiguration>,
  verification: VerificationRepository,
  review: ReviewService,
  ai?: VerificationAiProvider,
  allowDemoReset = false,
) {
  const app = express()
  app.disable('x-powered-by')
  if (authConfig.trustLoopbackProxy) app.set('trust proxy', 'loopback')
  app.use('/api', (_request, response, next) => {
    response.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    })
    next()
  })
  app.use(express.json({ limit: '32kb' }))

  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok' })
  })

  const studentReview = studentReviewRouters(database, repository, verification, authConfig.origin)
  app.use('/api/student-review', studentReview.student)
  const users = new AuthRepository(database)
  const sessions = createSession(database, authConfig)
  const csrf = csrfProtection(authConfig.origin)
  app.use('/api', sessions.middleware)
  app.use('/api/auth', csrf, createAuthRouter(users, sessions.name, authConfig.secure, authConfig.combinedStaff))
  if (allowDemoReset && authConfig.combinedStaff && !authConfig.secure) {
    app.use('/api/demo-reset', authenticate(users, true), permit('Administrator'), csrf, demoResetRouter(database))
  }
  app.use('/api/users', authenticate(users), permit('Administrator'), csrf, createAdminRouter(users))
  const records = express.Router()
  records.use(authenticate(users, authConfig.combinedStaff), permit('Registration Officer', 'Reviewer'), csrf)
  records.use('/submissions', submissionRouter(database))
  records.use(followUpRouter(database))
  records.use(studentReview.staff)
  records.use('/document-inbox', permit('Registration Officer'), documentInboxRouter(database, categories))
  records.use('/imports', permit('Registration Officer'), importRouter(database, studentReview.smsAvailable))
  records.use(createReviewRouter(repository, review))
  records.use(createOcrRouter(ocr, review, documents, createVisionReader()))
  records.use(createVerificationRouter(repository, verification, review, ai))
  records.use(createDocumentsRouter(repository, documents, categories, review))
  records.use(createRegistrationWorkspaceRouter(new RegistrationWorkspaceRepository(database)))
  records.use(createRegistrationsRouter(repository))
  app.use('/api/registrations', records)

  app.use((_request, response) => {
    response.status(404).json({ error: 'Not found' })
  })

  app.use(handleError)
  return app
}
