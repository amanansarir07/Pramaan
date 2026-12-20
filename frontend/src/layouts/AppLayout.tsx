import { useRef, useState, type ReactNode } from 'react'
import { PulseIcon, IdentificationCardIcon, SquaresFourIcon, FileArrowUpIcon, ListChecksIcon, CheckCircleIcon,
  FlagIcon, ListIcon, SignOutIcon, TrayIcon, UsersThreeIcon, XIcon } from '@phosphor-icons/react'
import { canWorkAs, useAuth } from '../auth/session'
import Brand from '../components/Brand'
import { Button } from '../components/Button'
import { Alert } from '../components/Feedback'

const links = [
  { id: 'overview', label: 'Dashboard', icon: SquaresFourIcon, section: 'Workspace' },
  { id: 'registrations', label: 'Registrations', icon: IdentificationCardIcon, section: 'Workspace' },
  { id: 'flagged', label: 'Flagged students', icon: FlagIcon, section: 'Workspace' },
  { id: 'approved', label: 'Approved registrations', icon: CheckCircleIcon, section: 'Workspace' },
  { id: 'document-inbox', label: 'Document queue', icon: TrayIcon, section: 'Workspace' },
  { id: 'follow-up', label: 'Student follow-up', icon: ListChecksIcon, section: 'Workspace' },
  { id: 'submission', label: 'Final submission', icon: FileArrowUpIcon, section: 'Workspace' },
  { id: 'users', label: 'User management', icon: UsersThreeIcon, section: 'Administration' },
  { id: 'connection', label: 'System status', icon: PulseIcon, section: 'Administration' },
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
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLElement>(null)
  const officer = canWorkAs(user, 'Registration Officer')
  const records = officer || canWorkAs(user, 'Reviewer')
  const visible = links.filter(({ id }) => {
    if (id === 'users') return user.role === 'Administrator'
    if (id === 'document-inbox') return officer
    if (id === 'registrations' || id === 'flagged' || id === 'approved' || id === 'follow-up' || id === 'submission') return records
    return true
  })
  const title = activePage === 'overview' && !records ? 'Administration'
    : visible.find(({ id }) => id === activePage)?.label ?? 'Workspace'
  const initials = user.displayName.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()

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
      <aside className="sidebar" onKeyDown={(event) => {
        if (event.key === 'Escape' && menuOpen) {
          setMenuOpen(false)
          menu.current?.focus()
        }
      }}>
        <div className="sidebar-header">
          <a className="brand" href="#overview" aria-label="Pramaan dashboard" onClick={() => setMenuOpen(false)}><Brand /></a>
          <Button ref={menu} className="mobile-menu" variant="secondary" aria-expanded={menuOpen} aria-controls="main-navigation"
            onClick={() => setMenuOpen(open => !open)}>
            {menuOpen ? <XIcon size={16} aria-hidden="true" /> : <ListIcon size={16} aria-hidden="true" />} Menu
          </Button>
        </div>
        <nav id="main-navigation" className="main-navigation" data-open={menuOpen} aria-label="Main navigation">
          {(['Workspace', 'Administration'] as const).map(section => (
            <div className="nav-group" key={section}>
              <span className="nav-group-title">{section}</span>
              {visible.filter(link => link.section === section).map(({ id, label, icon: Icon }) => (
                <a key={id} className={activePage === id ? 'nav-link active' : 'nav-link'}
                  aria-current={activePage === id ? 'page' : undefined}
                  href={id === 'flagged' ? '#registrations?class10=flagged' : id === 'approved' ? '#registrations?status=Approved' : '#' + id}
                  onClick={() => setMenuOpen(false)}>
                  <Icon size={19} weight={activePage === id ? 'duotone' : 'regular'} aria-hidden="true" />
                  <span>{id === 'overview' && !records ? 'Administration' : label}</span>
                </a>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <div className="workspace">
        <header className="topbar authenticated-topbar">
          <div className="workspace-location"><strong>{title}</strong></div>
          <div className="session-account">
            <span className="account-avatar" aria-hidden="true">{initials}</span>
            <span className="account-identification"><strong>{user.displayName}</strong>{user.displayName !== user.role && <small>{user.role}</small>}</span>
            <Button className="logout-button" variant="quiet" busy={busy} onClick={() => void signOut()}>
              <SignOutIcon size={17} aria-hidden="true" /><span>{busy ? 'Signing out…' : 'Sign out'}</span>
            </Button>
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
