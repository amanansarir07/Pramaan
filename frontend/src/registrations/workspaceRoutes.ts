import { registrationStatuses, type RegistrationStatus } from './registrations'

export const class10Labels = { matched: 'All details match', flagged: 'Flagged', waiting: 'Awaiting student', responses: 'Corrections to review', resolved: 'Resolved' } as const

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
  class10?: keyof typeof class10Labels
}

export function readRegistrationFilters(search: string): RegistrationFilters {
  const params = new URLSearchParams(search)
  const status = registrationStatuses.find((value) => value === params.get('status'))
  const sort = (Object.keys(registrationSorts) as RegistrationFilters['sort'][]).find((value) => value === params.get('sort'))
  const page = params.get('page') ?? ''
  const class10 = (Object.keys(class10Labels) as (keyof typeof class10Labels)[]).find(value => value === params.get('class10'))
  return {
    q: (params.get('q') ?? '').slice(0, 160).trim(),
    status,
    class10,
    sort: sort ?? 'newest',
    page: /^[1-9]\d{0,6}$/u.test(page) ? Number(page) : 1,
  }
}

export function registrationParams(filters: Partial<RegistrationFilters>) {
  const params = new URLSearchParams()
  if (filters.q) params.set('q', filters.q.trim())
  if (filters.status) params.set('status', filters.status)
  if (filters.class10) params.set('class10', filters.class10)
  if (filters.sort && filters.sort !== 'newest') params.set('sort', filters.sort)
  if (filters.page && filters.page > 1) params.set('page', String(filters.page))
  return params.toString()
}

export function registrationsHref(filters: Partial<RegistrationFilters> = {}) {
  const query = registrationParams(filters)
  return query ? `#registrations?${query}` : '#registrations'
}
