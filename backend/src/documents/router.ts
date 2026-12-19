import { randomUUID } from 'node:crypto'
import { Router, type RequestHandler } from 'express'
import multer from 'multer'
import { permit } from '../auth/access.js'
import type { RegistrationRepository } from '../registrations/repository.js'
import type { ReviewService } from '../review/service.js'
import type { DocumentCategory } from './categories.js'
import type { RegistrationDocument, SqliteDocumentRepository } from './repository.js'

export const maxBytes = 10 * 1024 * 1024
const fileTypes = [
  { ext: 'pdf', extensions: ['pdf'], mime: 'application/pdf', matches: (bytes: Buffer) => (
    /^%PDF-[12]\.\d(?:\r|\n)/.test(bytes.subarray(0, 16).toString('latin1'))
  ) },
  { ext: 'jpg', extensions: ['jpg', 'jpeg'], mime: 'image/jpeg', matches: (bytes: Buffer) => (
    bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  ) },
  { ext: 'png', extensions: ['png'], mime: 'image/png', matches: (bytes: Buffer) => (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      && bytes.subarray(12, 16).toString('latin1') === 'IHDR'
  ) },
] as const

export const parseUpload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: { fileSize: maxBytes + 1, files: 1, fields: 1, fieldSize: 128, fieldNameSize: 32, parts: 3 },
}).single('file')

export function validateDocument(file?: Express.Multer.File) {
  if (!file || file.size === 0) {
    return { status: 400, error: 'Choose a non-empty file.' }
  }
  if (file.size > maxBytes) {
    return { status: 413, error: 'Each file must be 10 MB or smaller.' }
  }

  const originalName = (file.originalname.split(/[\\/]/).pop() ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
  if (!originalName || originalName.length > 220) {
    return { status: 400, error: 'Use a filename between 1 and 220 characters.' }
  }
  const extension = /\.([a-z0-9]+)$/i.exec(originalName)?.[1].toLowerCase()
  const type = fileTypes.find(({ extensions }) => extensions.some((value) => value === extension))
  if (!type || !type.matches(file.buffer) || (file.mimetype !== type.mime && file.mimetype !== 'application/octet-stream')) {
    return { status: 415, error: 'File format does not match its extension. Choose a PDF, JPG, JPEG, or PNG.' }
  }
  return { file, originalName, type }
}

export function createDocumentsRouter(
  registrations: RegistrationRepository,
  documents: SqliteDocumentRepository,
  categories: readonly DocumentCategory[],
  review: ReviewService,
) {
  const router = Router()
  const collection = '/:registrationId/documents'
  let activeUploads = 0

  router.use(collection, async (request, response, next) => {
    response.set('Cache-Control', 'no-store')
    if (!await registrations.findById(request.params.registrationId)) {
      response.status(404).json({ error: 'Registration not found.' })
      return
    }
    next()
  })

  router.get(collection, (request, response) => {
    response.json({ categories, maxBytes, documents: documents.list(request.params.registrationId) })
  })

  const receiveUpload: RequestHandler<{ registrationId: string }> = (request, response, next) => {
    review.assertMutable(request.params.registrationId)
    if (!request.is('multipart/form-data')) {
      response.status(415).json({ error: 'Upload a file using multipart form data.' })
      return
    }
    if (activeUploads >= 4) {
      response.set('Retry-After', '2').status(503).json({ error: 'Uploads are busy. Try again in a moment.' })
      return
    }
    activeUploads += 1
    response.once('close', () => { activeUploads -= 1 })
    parseUpload(request, response, (error: unknown) => {
      if (!error) {
        next()
      } else if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        response.status(413).json({ error: 'Each file must be 10 MB or smaller.' })
      } else {
        response.status(400).json({ error: 'Send one file and one document category per upload.' })
      }
    })
  }

  router.post(collection, permit('Registration Officer'), receiveUpload, (request, response) => {
    const category = categories.find(({ id }) => id === request.body?.categoryId)
    if (!category) {
      response.status(400).json({ error: 'Choose a valid document category.' })
      return
    }

    const upload = validateDocument(request.file)
    if (upload.error !== undefined) {
      response.status(upload.status).json({ error: upload.error })
      return
    }
    const { file, originalName, type } = upload

    const registrationId = request.params.registrationId
    const id = randomUUID()
    const document: RegistrationDocument = {
      id,
      categoryId: category.id,
      categoryLabel: category.label,
      originalName,
      mediaType: type.mime,
      sizeBytes: file.size,
      uploadedAt: new Date().toISOString(),
    }
    documents.create(registrationId, document, `${id}.${type.ext}`, file.buffer)
    response.location(`/api/registrations/${encodeURIComponent(registrationId)}/documents/${id}/preview`)
      .status(201).json(document)
  })

  router.get(`${collection}/:documentId/preview`, (request, response) => {
    const { registrationId, documentId } = request.params
    const document = documents.preview(registrationId, documentId)
    if (!document) {
      response.status(404).json({ error: 'Document not found.' })
      return
    }
    response.set({
      'Content-Type': document.mediaType,
      'Content-Length': String(document.content.byteLength),
      'Content-Disposition': `inline; filename="${document.storedName}"`,
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    }).end(document.content)
  })

  router.delete(`${collection}/:documentId`, permit('Registration Officer'), (request, response) => {
    const { registrationId, documentId } = request.params
    if (!documents.delete(registrationId, documentId)) {
      response.status(404).json({ error: 'Document not found.' })
      return
    }
    response.status(204).end()
  })

  return router
}
