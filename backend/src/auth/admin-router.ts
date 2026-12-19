import { Router } from 'express'
import { roles } from './identity.js'
import { hashPassword, validNewPassword } from './passwords.js'
import type { AuthRepository } from './repository.js'
import { normalizeUsername } from './router.js'

export function createAdminRouter(repository: AuthRepository) {
  const router = Router()

  router.get('/', (_request, response) => {
    response.json(repository.list())
  })

  router.post('/', async (request, response) => {
    const username = normalizeUsername(request.body?.username)
    const displayName = typeof request.body?.displayName === 'string' ? request.body.displayName.trim() : ''
    const role = roles.find((candidate) => candidate === request.body?.role)
    const password: unknown = request.body?.password
    if (!username || !displayName || displayName.length > 100 || !role || !validNewPassword(password)) {
      response.status(400).json({ error: 'Check the username, display name, role, and password length.' })
      return
    }
    const user = repository.create({ username, displayName, role }, await hashPassword(password))
    if (!user) {
      response.status(409).json({ error: 'This username is already in use.' })
      return
    }
    response.status(201).json(user)
  })

  router.put('/:id', async (request, response) => {
    const displayName = typeof request.body?.displayName === 'string' ? request.body.displayName.trim() : ''
    const role = roles.find((candidate) => candidate === request.body?.role)
    const { active, password } = request.body ?? {}
    if (!displayName || displayName.length > 100 || !role || typeof active !== 'boolean'
      || (password !== undefined && !validNewPassword(password))) {
      response.status(400).json({ error: 'Check the display name, role, and optional password.' })
      return
    }
    if (!repository.byId(request.params.id)) {
      response.status(404).json({ error: 'User not found.' })
      return
    }
    const passwordHash = password === undefined ? undefined : await hashPassword(password)
    if (!repository.update(request.params.id, displayName, role, active, passwordHash)) {
      response.status(409).json({ error: 'Keep at least one active administrator.' })
      return
    }
    response.status(204).end()
  })
  return router
}
