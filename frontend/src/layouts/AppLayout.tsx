import { useRef, useState, type ReactNode } from 'react'
import { useAuth } from '../auth/session'
import { Button } from '../components/Button'
import { Alert } from '../components/Feedback'

const links = [
  { id: 'overview', label: 'Dashboard' },
  { id: 'registrations', label: 'Registrations' },
  { id: 'users', label: 'User management' },
  { id: 'connection', label: 'System status' },
] as const

export default function AppLayout({
  activePage,
  children,
}: {
  activePage: (typeof links)[number]['id'] | null
  children: ReactNode
}) {
  const { user, logout } = useAuth()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const main = useRef<HTMLElement>(null)
  const visible = links.filter(({ id }) => id === 'users' ? user.role === 'Administrator'
    : id === 'registrations' ? user.role !== 'Administrator' : true)

  async function signOut() {
    setBusy(true)
    setProblem('')
    try {
      await logout()
    } catch {
      setProblem('Could not sign out. Refresh and try again.')
      setBusy(false)
    }
  }

  return (
    <div className="app-shell">
      <a className="skip-main" href="#main-content" onClick={(event) => { event.preventDefault(); main.current?.focus() }}>
        Skip to content
      </a>
      <aside className="sidebar">
        <a className="brand" href="#overview">
          <span>Pramaan<span className="brand-dot">.</span></span>
          <small lang="ne">प्रमाण</small>
        </a>

        <nav className="main-navigation" aria-label="Main navigation">
          {visible.map(({ id, label }) => (
            <a
              key={id}
              className={activePage === id ? 'nav-link active' : 'nav-link'}
              aria-current={activePage === id ? 'page' : undefined}
              href={`#${id}`}
            >
              {id === 'overview' && user.role === 'Administrator' ? 'Administration' : label}
            </a>
          ))}
        </nav>

      </aside>

      <div className="workspace">
        <header className="topbar authenticated-topbar">
          <div className="session-account">
            <span><strong>{user.displayName}</strong><small>{user.role}</small></span>
            <Button variant="quiet" busy={busy} onClick={() => void signOut()}>{busy ? 'Signing out…' : 'Sign out'}</Button>
          </div>
          {problem && <Alert>{problem}</Alert>}
        </header>

        <main id="main-content" ref={main} tabIndex={-1} className="main-content">
          {children}
        </main>
      </div>
    </div>
  )
}
