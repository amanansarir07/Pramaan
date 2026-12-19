import { ApiError, getCsrfToken, notifySessionExpired, requestMessage } from '../lib/api'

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

export const documentError = requestMessage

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
    const token = getCsrfToken()
    if (token) request.setRequestHeader('X-CSRF-Token', token)
    request.timeout = 120_000

    const abort = () => request.abort()
    signal.addEventListener('abort', abort, { once: true })
    request.addEventListener('loadend', () => signal.removeEventListener('abort', abort))
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(Math.floor(100 * event.loaded / event.total))
    })
    request.addEventListener('load', () => {
      if (request.status === 401) notifySessionExpired()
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
