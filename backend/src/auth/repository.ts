import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Role, UserIdentity } from './identity.js'

interface Account extends UserIdentity {
  active: number
  version: number
  passwordHash: string
}

const accountColumns = 'id, username, display_name AS displayName, role, active'
const privateColumns = `${accountColumns}, session_version AS version, password_hash AS passwordHash`

export class AuthRepository {
  private readonly selectById
  private readonly selectByUsername
  private readonly selectAll
  private readonly insertUser
  private readonly updateUser
  private readonly consumeAttempt
  private readonly cleanAttempts
  private nextCleanup = 0

  constructor(database: DatabaseSync) {
    this.selectById = database.prepare(`SELECT ${privateColumns} FROM users WHERE id = ?`)
    this.selectByUsername = database.prepare(`SELECT ${privateColumns} FROM users WHERE username = ?`)
    this.selectAll = database.prepare(`SELECT ${accountColumns} FROM users ORDER BY username`)
    this.insertUser = database.prepare(`
      INSERT INTO users(id, username, display_name, role, password_hash)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING
    `)
    this.updateUser = database.prepare(`
      UPDATE users SET display_name = ?, role = ?, active = ?, password_hash = COALESCE(?, password_hash),
        session_version = session_version + 1
      WHERE id = ? AND (
        role <> 'Administrator' OR active = 0 OR (? = 'Administrator' AND ? = 1) OR
        (SELECT COUNT(*) FROM users WHERE role = 'Administrator' AND active = 1) > 1
      )
    `)
    this.consumeAttempt = database.prepare(`
      INSERT INTO login_limits(bucket, attempts, expires_at) VALUES (?, 1, ?)
      ON CONFLICT(bucket) DO UPDATE SET
        attempts = CASE WHEN expires_at <= ? THEN 1 ELSE MIN(attempts + 1, 1000) END,
        expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
      RETURNING attempts, expires_at AS expiresAt
    `)
    this.cleanAttempts = database.prepare('DELETE FROM login_limits WHERE expires_at <= ?')
  }

  byId(id: string) {
    return this.selectById.get(id) as unknown as Account | undefined
  }

  byUsername(username: string) {
    return this.selectByUsername.get(username) as unknown as Account | undefined
  }

  list() {
    return this.selectAll.all().map(({ active, ...user }) => ({ ...user, active: active === 1 })) as unknown as (UserIdentity & { active: boolean })[]
  }

  create(user: Omit<UserIdentity, 'id'>, passwordHash: string) {
    const id = randomUUID()
    return Number(this.insertUser.run(id, user.username, user.displayName, user.role, passwordHash).changes) === 1
      ? { ...user, id, active: true } : undefined
  }

  update(id: string, displayName: string, role: Role, active: boolean, passwordHash?: string) {
    const enabled = active ? 1 : 0
    return Number(this.updateUser.run(displayName, role, enabled, passwordHash ?? null, id, role, enabled).changes) === 1
  }

  recordLoginAttempt(ip: string, username: string) {
    const now = Date.now()
    if (now >= this.nextCleanup) {
      this.cleanAttempts.run(now)
      this.nextCleanup = now + 60_000
    }
    let wait = 0
    for (const [scope, limit] of [[`ip:${ip}`, 40], [`account:${ip}:${username}`, 8]] as const) {
      const bucket = createHash('sha256').update(scope).digest('hex')
      const result = this.consumeAttempt.get(bucket, now + 15 * 60_000, now, now) as { attempts: number; expiresAt: number }
      if (result.attempts > limit) {
        wait = Math.ceil((result.expiresAt - now) / 1000)
        break
      }
    }
    return wait
  }
}
