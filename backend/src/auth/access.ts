import { timingSafeEqual } from 'node:crypto'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { auditIdentity, type Role, type UserIdentity } from './identity.js'
import type { AuthRepository } from './repository.js'

declare global {
  namespace Express {
    interface Request {
      authUser?: UserIdentity
    }
  }
}

export function currentUser(request: Request, repository: AuthRepository, combinedStaff = false): UserIdentity | undefined {
  if (!request.session.userId || (request.session.absoluteExpiresAt ?? 0) <= Date.now()) return
  const account = repository.byId(request.session.userId)
  if (!account || account.active !== 1 || account.version !== request.session.version) return
  const { id, username, displayName, role } = account
  return { id, username, displayName, role, ...(role === 'Administrator' && combinedStaff ? { combinedStaff: true } : {}) }
}

export function authenticate(repository: AuthRepository, combinedStaff = false): RequestHandler {
  return (request, response, next) => {
    const user = currentUser(request, repository, combinedStaff)
    if (!user) {
      response.status(401).json({ error: 'Sign in to continue.' })
      return
    }
    request.authUser = user
    auditIdentity.run(user, next)
  }
}

export function hasRole(user: UserIdentity | undefined, role: Role) {
  return !!user && (user.role === role || (user.role === 'Administrator' && user.combinedStaff === true))
}

export function permit(...roles: Role[]) {
  return (request: Pick<Request, 'authUser'>, response: Response, next: NextFunction) => {
    if (!roles.some(role => hasRole(request.authUser, role))) {
      response.status(403).json({ error: 'Your role does not allow this action.' })
      return
    }
    next()
  }
}

export function csrfProtection(origin?: string): RequestHandler {
  return (request, response, next) => {
    const suppliedOrigin = request.get('Origin')
    if (request.get('Sec-Fetch-Site') === 'cross-site' || (origin && suppliedOrigin && suppliedOrigin !== origin)) {
      response.status(403).json({ error: 'This request must come from the application.' })
      return
    }
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      next()
      return
    }
    const expected = request.session.csrfToken
    const token = request.get('X-CSRF-Token')
    if (!expected || !token || !/^[a-f0-9]{64}$/u.test(token) || (request.session.absoluteExpiresAt ?? 0) <= Date.now()
      || !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(token, 'hex'))) {
      response.status(403).json({ error: 'Your security token expired or is missing. Refresh and try again.' })
      return
    }
    next()
  }
}
