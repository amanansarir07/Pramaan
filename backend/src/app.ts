import express, { type ErrorRequestHandler } from 'express'
import type { DocumentCategory } from './documents/categories.js'
import type { SqliteDocumentRepository } from './documents/repository.js'
import { createDocumentsRouter } from './documents/router.js'
import type { OcrRepository } from './ocr/repository.js'
import { createOcrRouter } from './ocr/router.js'
import type { RegistrationRepository } from './registrations/repository.js'
import { createRegistrationsRouter } from './registrations/router.js'

const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  if (response.headersSent) {
    next(error)
    return
  }

  const status = error instanceof Error && 'status' in error ? error.status : undefined
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500) {
    response.status(status).json({ error: 'Invalid request' })
    return
  }

  console.error(error)
  response.status(500).json({ error: 'Internal server error' })
}

export function createApp(
  repository: RegistrationRepository,
  documents: SqliteDocumentRepository,
  categories: readonly DocumentCategory[],
  ocr: OcrRepository,
  reviewerKey: string | undefined,
) {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json())

  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok' })
  })

  app.use('/api/registrations', createOcrRouter(ocr, reviewerKey))
  app.use('/api/registrations', createDocumentsRouter(repository, documents, categories))
  app.use('/api/registrations', createRegistrationsRouter(repository))

  app.use((_request, response) => {
    response.status(404).json({ error: 'Not found' })
  })

  app.use(handleError)
  return app
}
