import { randomBytes } from 'node:crypto'
import { Router, type Request } from 'express'
import { currentUser } from './access.js'
import { verifyPassword } from './passwords.js'
import type { AuthRepository } from './repository.js'
import { anonymousLifetime, authenticatedLifetime } from './session.js'

export function normalizeUsername(value: unknown) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{2,39}$/u.test(value.trim().toLowerCase())
    ? value.trim().toLowerCase() : undefined
}

function resetSession(request: Request) {
  return new Promise<void>((resolve, reject) => {
    request.session.regenerate((error) => { if (error) reject(error); else resolve() })
  })
}

function establishSession(request: Request, lifetime: number) {
  request.session.csrfToken = randomBytes(32).toString('hex')
  request.session.absoluteExpiresAt = Date.now() + lifetime
  request.session.cookie.maxAge = lifetime
}

export function createAuthRouter(repository: AuthRepository, cookieName: string, secureCookie: boolean, combinedStaff = false) {
  const router = Router()

  router.get('/session', async (request, response) => {
    const user = currentUser(request, repository, combinedStaff)
    if (request.session.userId && !user) await resetSession(request)
    if (!request.session.csrfToken) establishSession(request, anonymousLifetime)
    response.json({ user: user ?? null, csrfToken: request.session.csrfToken, expiresAt: user ? request.session.absoluteExpiresAt : null })
  })

  router.post('/login', async (request, response) => {
    const username = normalizeUsername(request.body?.username)
    const password: unknown = request.body?.password
    const wait = repository.recordLoginAttempt(request.ip ?? 'unknown', username ?? '')
    if (wait) {
      response.set('Retry-After', String(wait)).status(429).json({ error: 'Too many sign-in attempts. Try again later.' })
      return
    }
    if (!username || typeof password !== 'string' || !password || Buffer.byteLength(password) > 256) {
      response.status(401).json({ error: 'Invalid username or password.' })
      return
    }

    const account = repository.byUsername(username)
    const valid = await verifyPassword(password, account?.passwordHash)
    if (!valid || !account || account.active !== 1 || repository.byId(account.id)?.version !== account.version) {
      response.status(401).json({ error: 'Invalid username or password.' })
      return
    }
    await resetSession(request)
    establishSession(request, authenticatedLifetime)
    request.session.userId = account.id
    request.session.version = account.version
    await new Promise<void>((resolve, reject) => {
      request.session.save((error) => { if (error) reject(error); else resolve() })
    })
    response.json({
      user: currentUser(request, repository, combinedStaff) ?? null,
      csrfToken: request.session.csrfToken,
      expiresAt: request.session.absoluteExpiresAt,
    })
  })

  router.post('/logout', async (request, response) => {
    await new Promise<void>((resolve, reject) => {
      request.session.destroy((error) => { if (error) reject(error); else resolve() })
    })
    response.clearCookie(cookieName, { path: '/', httpOnly: true, sameSite: 'strict', secure: secureCookie })
    response.status(204).end()
  })
  return router
}
