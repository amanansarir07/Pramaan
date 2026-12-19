import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/session'
import { Button, ButtonLink } from '../components/Button'
import { Alert, LoadingState, LoadError } from '../components/Feedback'
import { ApiError } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'
import ImportStudents from './ImportStudents'
import StudentInvitations from './StudentInvitations'
import RegistrationReview from './RegistrationReview'
import RegistrationResults from './RegistrationResults'
import RegistrationForm from './RegistrationForm'
import { registrationFields, registrationStatuses, type Registration, type RegistrationStatus } from './registrations'
import { readRegistrationFilters, registrationParams, registrationSorts, registrationsHref } from './workspaceRoutes'
import './registrations.css'
import './dashboard.css'

export function StudentRegistrations({ search }: { search: string }) {
  const { user } = useAuth()
  const filters = readRegistrationFilters(search)
  const [importOpen, setImportOpen] = useState(false)
  const [imported, setImported] = useState(0)
  const [formOpen, setFormOpen] = useState(false)
  const [created, setCreated] = useState<Registration>()
  const [refresh, setRefresh] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const newButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    heading.current?.focus()
  }, [])

  function closeForm() {
    setFormOpen(false)
    newButton.current?.focus()
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = new FormData(event.currentTarget)
    window.location.hash = registrationsHref({ ...filters, q: String(input.get('q') ?? '').trim(), page: 1 })
  }

  return (
    <>
      <div className="page-heading registration-page-heading">
        <div><h1 ref={heading} tabIndex={-1} id="registration-list-title">Student registrations</h1>
          <a href="#submission">Final submission check</a>
        </div>
        {user.role === 'Registration Officer' && <div className="registration-actions">
          <ButtonLink href="#document-inbox">Document queue</ButtonLink>
          <Button aria-haspopup="dialog" onClick={() => { setImported(0); setCreated(undefined); setImportOpen(true) }}>Import Excel</Button>
          <Button
          ref={newButton}
          variant="primary"
          aria-haspopup="dialog"
          onClick={() => {
            if (formOpen) {
              document.getElementById('studentFullName')?.focus()
              return
            }
            setCreated(undefined)
            setImported(0)
            setFormOpen(true)
          }}
        >
          New Registration
        </Button></div>}
      </div>
      {importOpen && <ImportStudents close={() => setImportOpen(false)} saved={count => {
        setImported(count)
        setImportOpen(false)
        setRefresh(value => value + 1)
      }} />}
      {imported > 0 && <Alert tone="success">Imported {imported} draft {imported === 1 ? 'registration' : 'registrations'}. <a href="#registrations">View all registrations</a></Alert>}

      {formOpen && (
        <RegistrationForm
          onCancel={closeForm}
          onSaved={(registration) => {
            closeForm()
            setCreated(registration)
            setRefresh((current) => current + 1)
          }}
        />
      )}

      {created && (
          <Alert tone="success">
            Draft saved for {created.studentFullName}.{' '}
            <a href={`#registrations/${created.id}`}>View registration</a>
          </Alert>
      )}

      <section className="panel registration-panel registration-list" aria-labelledby="registration-list-title">
        <div className="workspace-filters">
          <form className="workspace-search" role="search" aria-label="Registration search" onSubmit={submitSearch}>
            <label htmlFor="registration-search">Search registrations</label>
            <div>
              <input key={filters.q} id="registration-search" type="search" name="q" defaultValue={filters.q}
                placeholder="Name, school, student or registration ID" maxLength={160} />
              <Button type="submit">Search</Button>
            </div>
          </form>
          <div className="workspace-filter-field">
            <label htmlFor="registration-status-filter">Status</label>
            <select id="registration-status-filter" value={filters.status ?? ''} onChange={(event) => {
              const status = registrationStatuses.find((value) => value === event.target.value)
              window.location.hash = registrationsHref({ ...filters, status, page: 1 })
            }}>
              <option value="">All statuses</option>
              {registrationStatuses.map((status) => <option key={status}>{status}</option>)}
            </select>
          </div>
          <div className="workspace-filter-field">
            <label htmlFor="registration-sort">Sort by</label>
            <select id="registration-sort" value={filters.sort} onChange={(event) => {
              const sort = (Object.keys(registrationSorts) as (keyof typeof registrationSorts)[])
                .find((value) => value === event.target.value)
              window.location.hash = registrationsHref({ ...filters, sort, page: 1 })
            }}>
              {Object.entries(registrationSorts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {(filters.q || filters.status || filters.sort !== 'newest') && (
            <a className="dashboard-link workspace-clear" href="#registrations">Reset</a>
          )}
        </div>
        <RegistrationResults key={`${registrationParams(filters)}-${refresh}`} filters={filters} />
      </section>
    </>
  )
}

export function RegistrationDetails({ id, search }: { id: string; search?: string }) {
  const { user } = useAuth()
  const { query, reload } = useApiQuery<Registration>(`/registrations/${encodeURIComponent(id)}`)
  const heading = useRef<HTMLHeadingElement>(null)
  const [editing, setEditing] = useState(false)
  const [reviewRevision, setReviewRevision] = useState(0)
  const [workflowStatus, setWorkflowStatus] = useState<RegistrationStatus>()
  const status = workflowStatus ?? (query.status === 'ready' ? query.data.status : undefined)
  const params = new URLSearchParams(search)
  const directlyOpenStudent = params.get('section') === 'student'
  const directlyOpenReview = params.get('section') === 'review'
  const back = readRegistrationFilters(params.get('from') ?? '')
  const canEdit = user.role === 'Registration Officer'
    && (status === 'Draft' || status === 'Documents uploaded' || status === 'Corrections required')

  useEffect(() => {
    if (directlyOpenStudent && query.status === 'ready') document.getElementById('student-invitations')?.focus()
    else if (!directlyOpenReview && !directlyOpenStudent) heading.current?.focus()
  }, [directlyOpenReview, directlyOpenStudent, query.status])

  return (
    <>
      <nav className="record-breadcrumb" aria-label="Breadcrumb">
        <a href={registrationsHref(back)}>Registrations</a>
        <span aria-hidden="true">/</span>
        <span aria-current="page">Student record</span>
      </nav>
      <div className="page-heading registration-page-heading">
        <h1 ref={heading} tabIndex={-1}>{query.status === 'ready' ? query.data.studentFullName : 'Student record'}</h1>
        {query.status === 'ready' && (
          <ButtonLink href={`#registrations/${query.data.id}/verification`}>Open verification report</ButtonLink>
        )}
      </div>
      {workflowStatus && <nav className="record-sections" aria-label="Student record sections">
        {[
          ['student-information', 'Student information'], ['student-invitations', 'Student confirmation'], ['review-summary', 'Summary'], ['supporting-documents', 'Documents'],
          ['review-extracted', 'Extracted fields'], ['review-findings', 'Findings'], ['review-history', 'History'],
        ].map(([target, label]) => (
          <a key={target} href={`#${target}`} onClick={(event) => {
            event.preventDefault()
            document.getElementById(target)?.focus()
          }}>{label}</a>
        ))}
      </nav>}
      {editing && canEdit && query.status === 'ready' && (
        <RegistrationForm registration={query.data} onCancel={() => setEditing(false)} onSaved={() => {
          setEditing(false)
          reload()
        }} />
      )}
      <section className="panel registration-panel" aria-labelledby="student-information">
        {query.status === 'loading' && <LoadingState>Loading student record…</LoadingState>}
        {query.status === 'error' && (
          query.error instanceof ApiError && query.error.status === 404
            ? <Alert>This registration could not be found. Return to the registration list to choose another record.</Alert>
            : <LoadError message="Could not load this registration." onRetry={reload} />
        )}
        {query.status === 'ready' && (
          <>
            <div className="registration-detail-heading">
              <h2 id="student-information" tabIndex={-1}>Student information</h2>
              {canEdit && <Button aria-haspopup="dialog" onClick={() => setEditing(true)}>Edit information</Button>}
            </div>
            <dl className="registration-detail-fields record-data">
              {registrationFields.filter(({ name }) => name !== 'studentFullName' && query.data[name]).map(({ name, label }) => (
                <div key={name}>
                  <dt>{label}</dt>
                  <dd>{query.data[name]}</dd>
                </div>
              ))}
              {query.data.importSource && <div>
                <dt>Excel source</dt>
                <dd>{query.data.importSource.sheet}, row {query.data.importSource.row}<br />Batch {query.data.importSource.batchId}</dd>
              </div>}
              <div className="registration-detail-id">
                <dt>Registration ID</dt>
                <dd>{query.data.id}</dd>
              </div>
            </dl>
          </>
        )}
      </section>
      {query.status === 'ready' && (
        <>
          <StudentInvitations key={query.data.id} id={query.data.id} canInvite={user.role === 'Registration Officer' && (workflowStatus ?? query.data.status) !== 'Approved'} phoneAvailable={!!query.data.phone} reviewed={() => { reload(); setReviewRevision(value => value + 1) }} />
          <RegistrationReview key={reviewRevision} registrationId={query.data.id} onStatusChange={setWorkflowStatus} focusSummary={directlyOpenReview} />
        </>
      )}
    </>
  )
}
