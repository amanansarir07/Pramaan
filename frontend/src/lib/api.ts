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

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  let response: Response

  try {
    response = await fetch(`/api${path}`, {
      ...options,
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
  get: <T>(path: string, options?: RequestInit) =>
    request<T>(path, { ...options, method: 'GET' }),

  post: <T>(path: string, data: unknown) =>
    request<T>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),

  put: <T>(path: string, data: unknown, headers?: Record<string, string>) =>
    request<T>(path, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),

  remove: (path: string) => request<void>(path, { method: 'DELETE' }),
}
