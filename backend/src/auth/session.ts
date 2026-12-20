import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import session, { type SessionData } from 'express-session'

declare module 'express-session' {
  interface SessionData {
    userId?: string
    version?: number
    csrfToken?: string
    absoluteExpiresAt?: number
  }
}

export const authenticatedLifetime = 8 * 60 * 60_000
export const anonymousLifetime = 15 * 60_000

function sessionHash(id: string) {
  return createHash('sha256').update(id).digest('hex')
}

class SqliteSessionStore extends session.Store {
  private readonly read
  private readonly write
  private readonly remove
  private readonly purge
  private nextCleanup = 0

  constructor(database: DatabaseSync) {
    super()
    this.read = database.prepare('SELECT data FROM auth_sessions WHERE id_hash = ? AND expires_at > ?')
    this.write = database.prepare(`
      INSERT INTO auth_sessions(id_hash, data, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(id_hash) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at
    `)
    this.remove = database.prepare('DELETE FROM auth_sessions WHERE id_hash = ?')
    this.purge = database.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?')
  }

  get(id: string, callback: (err: unknown, data?: SessionData | null) => void) {
    let stored: SessionData | null
    try {
      const row = this.read.get(sessionHash(id), Date.now())
      stored = typeof row?.data === 'string' ? JSON.parse(row.data) as SessionData : null
    } catch (error) {
      callback(error)
      return
    }
    callback(null, stored)
  }

  set(id: string, value: SessionData, callback?: (err?: unknown) => void) {
    try {
      const now = Date.now()
      if (now >= this.nextCleanup) {
        this.purge.run(now)
        this.nextCleanup = now + 60_000
      }
      if (value.absoluteExpiresAt && value.absoluteExpiresAt > now) {
        this.write.run(sessionHash(id), JSON.stringify(value), value.absoluteExpiresAt)
      }
    } catch (error) {
      callback?.(error)
      return
    }
    callback?.()
  }

  destroy(id: string, callback?: (err?: unknown) => void) {
    try {
      this.remove.run(sessionHash(id))
    } catch (error) {
      callback?.(error)
      return
    }
    callback?.()
  }
}

export function sessionConfiguration(env = process.env) {
  const secret = env.SESSION_SECRET
  if (!secret || secret.length < 32) throw new Error('SESSION_SECRET must be set to at least 32 characters.')
  const production = env.NODE_ENV === 'production'
  const secure = production || env.SESSION_COOKIE_SECURE === 'true'
  const origin = env.APP_ORIGIN
  const parsedOrigin = origin ? URL.parse(origin) : undefined
  if (origin && (!parsedOrigin || parsedOrigin.origin !== origin || !['https:', 'http:'].includes(parsedOrigin.protocol))) {
    throw new Error('APP_ORIGIN must be an exact HTTP or HTTPS origin without a path.')
  }
  if (production && (!origin || !origin.startsWith('https://'))) {
    throw new Error('An HTTPS APP_ORIGIN is required in production mode.')
  }
  const combinedStaff = env.NODE_ENV === 'development' && env.PRAMAAN_LOCAL_ADMIN_WORKFLOW === '1'
    && ['localhost', '127.0.0.1', '[::1]'].includes(parsedOrigin?.hostname ?? '')
  return { secret, secure, origin, trustLoopbackProxy: env.SESSION_TRUST_LOOPBACK_PROXY === 'true', combinedStaff }
}

export function createSession(database: DatabaseSync, config: ReturnType<typeof sessionConfiguration>) {
  const name = config.secure ? '__Host-pramaan.sid' : 'pramaan.sid'
  const cookie = { httpOnly: true, sameSite: 'strict' as const, secure: config.secure, path: '/' }
  return {
    name,
    cookie,
    middleware: session({
      name, cookie, secret: config.secret,
      store: new SqliteSessionStore(database),
      resave: false,
      saveUninitialized: false,
    }),
  }
}
