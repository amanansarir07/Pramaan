import type { ReactNode } from 'react'
import { LayoutDashboard, Activity, ClipboardList } from 'lucide-react'

const links = [
  { id: 'overview', label: 'Overview', Icon: LayoutDashboard },
  { id: 'registrations', label: 'Student Registrations', Icon: ClipboardList },
  { id: 'connection', label: 'System status', Icon: Activity },
] as const

export default function AppLayout({
  activePage,
  children,
}: {
  activePage: (typeof links)[number]['id']
  children: ReactNode
}) {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#overview">
          <span>Pramaan<span className="brand-dot">.</span></span>
          <small>प्रमाण</small>
        </a>

        <nav aria-label="Main navigation">
          {links.map(({ id, label, Icon }) => (
            <a
              key={id}
              className={activePage === id ? 'nav-link active' : 'nav-link'}
              aria-current={activePage === id ? 'page' : undefined}
              href={`#${id}`}
            >
              <Icon size={18} aria-hidden="true" />
              {label}
            </a>
          ))}
        </nav>

        <div className="sidebar-footer">
          Catalyst 2026
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          Student registration workspace
        </header>

        <main id="overview" className="main-content">
          {children}
        </main>
      </div>
    </div>
  )
}
