import { useEffect, useSyncExternalStore } from 'react'
import AppLayout from './layouts/AppLayout'
import ConnectionStatus from './components/ConnectionStatus'
import { RegistrationDetails, StudentRegistrations } from './registrations/StudentRegistrations'
import RegistrationOcr from './registrations/RegistrationOcr'

function subscribeToHash(callback: () => void) {
  window.addEventListener('hashchange', callback)
  return () => window.removeEventListener('hashchange', callback)
}

function getHash() {
  return window.location.hash
}

export default function App() {
  const hash = useSyncExternalStore(subscribeToHash, getHash)
  const detailPrefix = '#registrations/'
  const registrationId = hash.startsWith(detailPrefix) ? hash.slice(detailPrefix.length) : ''
  const ocrRoute = /^#registrations\/([^/]+)\/documents\/([^/]+)\/ocr$/.exec(hash)
  const registrationsPage = hash === '#registrations' || Boolean(registrationId)
  const activePage = registrationsPage ? 'registrations' : hash === '#connection' ? 'connection' : 'overview'

  useEffect(() => {
    if (hash === '#connection') document.getElementById('connection')?.scrollIntoView()
  }, [hash])

  if (registrationsPage) {
    return (
      <AppLayout activePage={activePage}>
        {ocrRoute
          ? <RegistrationOcr key={hash} registrationId={ocrRoute[1]} documentId={ocrRoute[2]} />
          : registrationId
            ? <RegistrationDetails key={registrationId} id={registrationId} />
            : <StudentRegistrations />}
      </AppLayout>
    )
  }

  return (
    <AppLayout activePage={activePage}>
      <div className="page-heading">
        <h1>Overview</h1>
        <p>
          Document verification and workflow management
          for student registration.
        </p>
      </div>

      <ConnectionStatus />

      <section className="panel">
        <h2>Student registration</h2>
        <p className="muted">
          Verify student documents and identify discrepancies
          before registration records become official.
        </p>
        <a className="overview-registrations-link" href="#registrations">Open student registrations</a>
      </section>
    </AppLayout>
  )
}
