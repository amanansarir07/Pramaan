import { createContext, useContext } from 'react'
import { requestMessage } from '../lib/api'

export const roles = ['Administrator', 'Registration Officer', 'Reviewer'] as const
export type Role = (typeof roles)[number]

export interface User {
  id: string
  username: string
  displayName: string
  role: Role
  combinedStaff?: true
}

export interface Session {
  user: User | null
  csrfToken: string
  expiresAt: number | null
}

export const AuthContext = createContext<{ user: User; logout: () => Promise<void> } | null>(null)

export function useAuth() {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('Authentication context is missing.')
  return auth
}

export function canWorkAs(user: User, role: 'Registration Officer' | 'Reviewer') {
  return user.role === role || (user.role === 'Administrator' && user.combinedStaff === true)
}

export const authMessage = requestMessage
