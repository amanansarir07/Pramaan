import { ApiError } from '../lib/api'

export interface RegistrationDocument {
  id: string
  categoryLabel: string
  originalName: string
  sizeBytes: number
  uploadedAt: string
}

export interface DocumentCollection {
  categories: { id: string; label: string }[]
  maxBytes: number
  documents: RegistrationDocument[]
}

export function documentError(error: unknown, fallback: string) {
  if (error instanceof ApiError && error.status && error.status !== 500
    && error.body && typeof error.body === 'object' && 'error' in error.body
    && typeof error.body.error === 'string') {
    return error.body.error
  }
  return fallback
}

export function uploadDocument(
  path: string,
  file: File,
  categoryId: string,
  signal: AbortSignal,
  onProgress: (value: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }

    const request = new XMLHttpRequest()
    request.open('POST', `/api${path}`)
    request.responseType = 'json'
    request.timeout = 120_000

    const abort = () => request.abort()
    signal.addEventListener('abort', abort, { once: true })
    request.addEventListener('loadend', () => signal.removeEventListener('abort', abort))
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(Math.floor(100 * event.loaded / event.total))
    })
    request.addEventListener('load', () => {
      if (request.status === 201) resolve()
      else reject(new ApiError('Upload failed.', request.status, request.response))
    })
    request.addEventListener('error', () => reject(new Error('Upload connection failed.')))
    request.addEventListener('timeout', () => reject(new Error('Upload timed out.')))
    request.addEventListener('abort', () => reject(signal.reason))

    const data = new FormData()
    data.append('categoryId', categoryId)
    data.append('file', file)
    request.send(data)
  })
}
