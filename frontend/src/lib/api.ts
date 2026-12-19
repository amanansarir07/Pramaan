export class ApiError extends Error {
  readonly status?: number
  readonly body?: unknown

  constructor(message: string, status?: number, body?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

export function requestMessage(error: unknown, fallback: string) {
  if (!(error instanceof ApiError)) return fallback
  if (error.status === 429) return 'Too many attempts. Wait a few minutes, then try again.'
  if (error.status === 503) return 'Pramaan is busy. Wait a moment, then try again.'
  if (error.status === 401 && error.body && typeof error.body === 'object'
    && 'error' in error.body && error.body.error === 'Sign in to continue.') {
    return 'Sign in again to continue.'
  }
  if (error.status && error.status < 500 && error.body && typeof error.body === 'object'
    && 'error' in error.body && typeof error.body.error === 'string' && error.body.error !== 'Invalid request') {
    return error.body.error
  }
  return fallback
}

let csrfToken: string | undefined

export function setCsrfToken(token?: string) {
  csrfToken = token
}

export function getCsrfToken() {
  return csrfToken
}

export function notifySessionExpired() {
  window.dispatchEvent(new Event('pramaan:session-expired'))
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  let response: Response
  const headers = new Headers(options.headers)
  if (csrfToken && options.method && !['GET', 'HEAD', 'OPTIONS'].includes(options.method)) {
    headers.set('X-CSRF-Token', csrfToken)
  }

  try {
    response = await fetch(`/api${path}`, {
      ...options,
      headers,
      credentials: 'same-origin',
      signal: options.signal ?? AbortSignal.timeout(5000),
    })
  } catch (error) {
    if (error instanceof DOMException &&
        (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new ApiError('Request timed out or was cancelled.')
    }

    throw new ApiError('Unable to reach the backend.')
  }

  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/')) notifySessionExpired()
    const body: unknown = await response.json().catch(() => undefined)
    throw new ApiError(
      `Request failed with HTTP ${response.status}.`,
      response.status,
      body,
    )
  }

  if (response.status === 204) return undefined as T

  try {
    return await response.json() as T
  } catch {
    throw new ApiError('The backend returned an invalid JSON response.')
  }
}

export const api = {
  upload: <T>(path: string, body: FormData) =>
    request<T>(path, { method: 'POST', body, signal: AbortSignal.timeout(30000) }),

  get: <T>(path: string, options?: RequestInit) =>
    request<T>(path, { ...options, method: 'GET' }),

  post: <T>(path: string, data: unknown, options?: { signal: AbortSignal }) =>
    request<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: options?.signal,
    }),

  put: <T>(path: string, data: unknown, headers?: Record<string, string>) =>
    request<T>(path, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),

  remove: (path: string) => request<void>(path, { method: 'DELETE' }),
}
