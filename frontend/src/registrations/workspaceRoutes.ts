import { registrationStatuses, type RegistrationStatus } from './registrations'

export const registrationSorts = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  student: 'Student name A–Z',
  school: 'School name A–Z',
} as const

export interface RegistrationFilters {
  q: string
  status?: RegistrationStatus
  sort: keyof typeof registrationSorts
  page: number
}

export function readRegistrationFilters(search: string): RegistrationFilters {
  const params = new URLSearchParams(search)
  const status = registrationStatuses.find((value) => value === params.get('status'))
  const sort = (Object.keys(registrationSorts) as RegistrationFilters['sort'][]).find((value) => value === params.get('sort'))
  const page = params.get('page') ?? ''
  return {
    q: (params.get('q') ?? '').slice(0, 160).trim(),
    status,
    sort: sort ?? 'newest',
    page: /^[1-9]\d{0,6}$/u.test(page) ? Number(page) : 1,
  }
}

export function registrationParams(filters: Partial<RegistrationFilters>) {
  const params = new URLSearchParams()
  if (filters.q) params.set('q', filters.q.trim())
  if (filters.status) params.set('status', filters.status)
  if (filters.sort && filters.sort !== 'newest') params.set('sort', filters.sort)
  if (filters.page && filters.page > 1) params.set('page', String(filters.page))
  return params.toString()
}

export function registrationsHref(filters: Partial<RegistrationFilters> = {}) {
  const query = registrationParams(filters)
  return query ? `#registrations?${query}` : '#registrations'
}
