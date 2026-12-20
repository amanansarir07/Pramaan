import { AsyncLocalStorage } from 'node:async_hooks'
import type { DatabaseSync } from 'node:sqlite'

export const roles = ['Administrator', 'Registration Officer', 'Reviewer'] as const
export type Role = (typeof roles)[number]

export interface UserIdentity {
  id: string
  username: string
  displayName: string
  role: Role
  combinedStaff?: true
}

export const auditIdentity = new AsyncLocalStorage<UserIdentity>()
const registered = new WeakSet<DatabaseSync>()

export function registerAuditIdentity(database: DatabaseSync) {
  if (registered.has(database)) return
  database.function('audit_user_id', () => auditIdentity.getStore()?.id ?? null)
  database.function('audit_user_name', () => auditIdentity.getStore()?.displayName ?? null)
  registered.add(database)
}
