import { useSyncExternalStore } from 'react'
import AuthGate from './auth/AuthGate'
import UserManagement from './auth/UserManagement'
import { useAuth } from './auth/session'
import AppLayout from './layouts/AppLayout'
import ConnectionStatus from './components/ConnectionStatus'
import RegistrationDashboard from './registrations/RegistrationDashboard'
import { RegistrationDetails, StudentRegistrations } from './registrations/StudentRegistrations'
import RegistrationOcr from './registrations/RegistrationOcr'
import RegistrationVerification from './registrations/RegistrationVerification'

function subscribeToHash(callback: () => void) {
  window.addEventListener('hashchange', callback)
  return () => window.removeEventListener('hashchange', callback)
}

function getHash() {
  return window.location.hash
}

function WorkspaceApp() {
  const { user } = useAuth()
  const hash = useSyncExternalStore(subscribeToHash, getHash)
  const [route, search = ''] = hash.split('?')
  const detailPrefix = '#registrations/'
  const registrationId = route.startsWith(detailPrefix) ? route.slice(detailPrefix.length) : ''
  const ocrRoute = /^#registrations\/([^/]+)\/documents\/([^/]+)\/ocr$/.exec(route)
  const verificationRoute = /^#registrations\/([^/]+)\/verification$/.exec(route)
  const registrationsPage = route === '#registrations' || Boolean(registrationId)

  if (route === '#users' || (registrationsPage && user.role === 'Administrator')) {
    return (
      <AppLayout activePage={route === '#users' && user.role === 'Administrator' ? 'users' : 'overview'}>
        {route === '#users' && user.role === 'Administrator' ? <UserManagement /> : (
          <div className="page-heading">
            <h1>Access restricted</h1>
            <p>Your role does not have access to this workspace.</p>
          </div>
        )}
      </AppLayout>
    )
  }

  if (registrationsPage) {
    return (
      <AppLayout activePage="registrations">
        {ocrRoute
          ? <RegistrationOcr key={hash} registrationId={ocrRoute[1]} documentId={ocrRoute[2]} />
          : verificationRoute
            ? <RegistrationVerification key={hash} registrationId={verificationRoute[1]} />
            : registrationId
              ? <RegistrationDetails key={registrationId} id={registrationId} search={search} />
              : <StudentRegistrations search={search} />}
      </AppLayout>
    )
  }

  if (route === '#connection') {
    return (
      <AppLayout activePage="connection">
        <div className="page-heading"><h1>System status</h1></div>
        <ConnectionStatus />
      </AppLayout>
    )
  }

  if (user.role !== 'Administrator') {
    return <AppLayout activePage="overview"><RegistrationDashboard /></AppLayout>
  }

  return (
    <AppLayout activePage="overview">
      <div className="page-heading">
        <h1>Administration</h1>
        <p>Manage staff access and monitor the local application connection.</p>
      </div>

      <ConnectionStatus />

      <section className="panel">
        <h2>Staff accounts</h2>
        <p className="muted">Manage staff access and roles for the registration workspace.</p>
        <a className="overview-registrations-link" href="#users">Open user management</a>
      </section>
    </AppLayout>
  )
}

export default function App() {
  return <AuthGate><WorkspaceApp /></AuthGate>
}
