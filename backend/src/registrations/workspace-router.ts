import { Router } from 'express'
import { registrationStatuses } from './repository.js'
import { class10Filters, registrationSorts, type RegistrationWorkspaceRepository } from './workspace-repository.js'

export function createRegistrationWorkspaceRouter(workspace: RegistrationWorkspaceRepository) {
  const router = Router()

  router.get('/dashboard', (request, response) => {
    const role = request.authUser?.role
    if (role !== 'Registration Officer' && role !== 'Reviewer' && !(role === 'Administrator' && request.authUser?.combinedStaff)) {
      response.status(403).json({ error: 'Your role does not allow this action.' })
      return
    }
    response.json(workspace.dashboard(role))
  })

  router.get('/workspace', (request, response) => {
    const { q = '', status, sort = 'newest', page = '1', class10 } = request.query
    const selectedStatus = registrationStatuses.find((value) => value === status)
    const selectedSort = registrationSorts.find((value) => value === sort)
    const selectedClass10 = class10Filters.find(value => value === class10)
    if (typeof q !== 'string' || q.length > 160 || (status !== undefined && !selectedStatus) || (class10 !== undefined && !selectedClass10)
      || !selectedSort || typeof page !== 'string' || !/^[1-9]\d{0,6}$/u.test(page)) {
      response.status(400).json({ error: 'Check the search, status, sorting, or page selection.' })
      return
    }
    response.json(workspace.list({ q, status: selectedStatus, sort: selectedSort, page: Number(page), class10: selectedClass10 }))
  })

  return router
}
