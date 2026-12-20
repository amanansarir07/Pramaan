import { useSyncExternalStore } from 'react'
import AuthGate from './auth/AuthGate'
import UserManagement from './auth/UserManagement'
import { canWorkAs, useAuth } from './auth/session'
import AppLayout from './layouts/AppLayout'
import ConnectionStatus from './components/ConnectionStatus'
import StudentConfirmation from './registrations/StudentConfirmation'
import SubmissionWorkspace from './registrations/SubmissionWorkspace'
import FollowUp from './registrations/FollowUp'
import DocumentInbox from './registrations/DocumentInbox'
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
  const registrationId = /^#registrations\/([^/]+)$/.exec(route)?.[1]
  const ocrRoute = /^#registrations\/([^/]+)\/documents\/([^/]+)\/ocr$/.exec(route)
  const verificationRoute = /^#registrations\/([^/]+)\/verification$/.exec(route)
  const canAccessRecords = canWorkAs(user, 'Registration Officer') || canWorkAs(user, 'Reviewer')
  const registrationsPage = route === '#registrations' || registrationId || ocrRoute || verificationRoute

  if (route === '#users' || (registrationsPage && !canAccessRecords)) {
    return (
      <AppLayout activePage={route === '#users' && user.role === 'Administrator' ? 'users' : 'overview'}>
        {route === '#users' && user.role === 'Administrator' ? <UserManagement /> : (
          <div className="page-heading">
            <h1>Access restricted</h1>
            <p>{user.role === 'Administrator' ? 'Registration officers and reviewers manage student records.'
              : 'Administrators manage staff accounts.'}</p>
            <a className="overview-registrations-link" href="#overview">Back to your workspace</a>
          </div>
        )}
      </AppLayout>
    )
  }

  if (route === '#submission') {
    return <AppLayout activePage="submission">
      {!canAccessRecords ? <h1>Access restricted</h1> : <SubmissionWorkspace key={search} search={search} />}
    </AppLayout>
  }

  if (route === '#follow-up') {
    return <AppLayout activePage="follow-up">
      {!canAccessRecords ? <h1>Access restricted</h1> : <FollowUp key={search} search={search} />}
    </AppLayout>
  }

  if (route === '#document-inbox') {
    return <AppLayout activePage="document-inbox">
      {canWorkAs(user, 'Registration Officer') ? <DocumentInbox /> : <div className="page-heading">
        <h1>Access restricted</h1>
        <p>Registration officers manage the document queue.</p>
        <a href="#overview">Back to your workspace</a>
      </div>}
    </AppLayout>
  }

  if (registrationsPage) {
    const filters = new URLSearchParams(search)
    const activePage = route !== '#registrations' ? 'registrations' : filters.get('class10') === 'flagged' ? 'flagged'
      : filters.get('status') === 'Approved' ? 'approved' : 'registrations'
    return (
      <AppLayout activePage={activePage}>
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

  if (route && route !== '#overview') {
    return (
      <AppLayout activePage={null}>
        <div className="page-heading">
          <h1>Page not found</h1>
          <p>This address does not match a Pramaan page.</p>
          <a className="overview-registrations-link" href="#overview">Back to your workspace</a>
        </div>
      </AppLayout>
    )
  }

  if (canAccessRecords) {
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
  const hash = useSyncExternalStore(subscribeToHash, getHash)
  if (hash.startsWith('#student/')) {
    const token = hash.slice('#student/'.length)
    return <StudentConfirmation key={token} token={token} />
  }
  return <AuthGate><WorkspaceApp /></AuthGate>
}
