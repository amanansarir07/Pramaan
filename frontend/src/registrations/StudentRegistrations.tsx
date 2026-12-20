import { PlusIcon, UploadSimpleIcon } from '@phosphor-icons/react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { canWorkAs, useAuth } from '../auth/session'
import { Button, ButtonLink } from '../components/Button'
import { Alert, LoadingState, LoadError } from '../components/Feedback'
import { api, ApiError, requestMessage } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'
import ImportStudents, { type Class10Counts } from './ImportStudents'
import StudentInvitations from './StudentInvitations'
import RegistrationReview from './RegistrationReview'
import RegistrationResults from './RegistrationResults'
import RegistrationForm from './RegistrationForm'
import ResetDemoRegistrations from './ResetDemoRegistrations'
import { registrationFields, registrationStatuses, type Registration, type RegistrationStatus } from './registrations'
import { readRegistrationFilters, registrationParams, registrationSorts, registrationsHref } from './workspaceRoutes'
import './registrations.css'
import './dashboard.css'

export function StudentRegistrations({ search }: { search: string }) {
  const { user } = useAuth()
  const filters = readRegistrationFilters(search)
  const pageTitle = filters.class10 === 'flagged' ? 'Flagged students' : filters.status === 'Approved' ? 'Approved registrations' : 'Student registrations'
  const [importOpen, setImportOpen] = useState(false)
  const [imported, setImported] = useState<{ count: number; class10?: Class10Counts }>()
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [created, setCreated] = useState<Registration>()
  const [refresh, setRefresh] = useState(0)
  const [resetNotice, setResetNotice] = useState('')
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

  async function checkDrafts() {
    setChecking(true)
    setCheckError('')
    try {
      const class10 = await api.post<Class10Counts>('/registrations/imports/class10-check', {})
      setImported({ count: 0, class10 })
      setRefresh(value => value + 1)
    } catch (failure) {
      setCheckError(requestMessage(failure, 'Could not check the imported drafts. Try again.'))
    } finally {
      setChecking(false)
    }
  }

  return (
    <>
      <div className="page-heading registration-page-heading">
        <div><h1 ref={heading} tabIndex={-1} id="registration-list-title">{pageTitle}</h1>
          <a href="#submission">Final submission check</a>
        </div>
        {canWorkAs(user, 'Registration Officer') && <div className="registration-actions">
          {user.role === 'Administrator' && <ResetDemoRegistrations onReset={removed => {
            setCreated(undefined)
            setImported(undefined)
            setCheckError('')
            setResetNotice(removed ? `Cleared ${removed} registrations. You can import the workbook again.` : 'The demo is ready for a new import.')
            setRefresh(value => value + 1)
            window.location.hash = registrationsHref()
          }} />}
          <Button aria-haspopup="dialog" onClick={() => { setImported(undefined); setCreated(undefined); setResetNotice(''); setImportOpen(true) }}><UploadSimpleIcon aria-hidden="true" size={17} /> Import Excel</Button>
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
            setImported(undefined)
            setFormOpen(true)
          }}
        >
          <PlusIcon aria-hidden="true" size={17} /> New Registration
        </Button></div>}
      </div>
      {importOpen && <ImportStudents close={() => setImportOpen(false)} saved={count => {
        setImported(count)
        setImportOpen(false)
        setRefresh(value => value + 1)
      }} />}
      {checkError && <Alert>{checkError}</Alert>}
      {resetNotice && <Alert tone="success">{resetNotice}{' '}<a href="#overview">View dashboard</a></Alert>}
      {imported && <Alert tone="success">
        {imported.count > 0 ? `Imported ${imported.count} registrations. ` : 'Draft check complete. '}
        {imported.class10 && <>
          {imported.class10.matched} approved automatically, {imported.class10.flagged} flagged, {imported.class10.unavailable} awaiting evidence.{' '}
          {imported.class10.flagged > 0 && <a href={registrationsHref({ class10: 'flagged' })}>View flagged registrations</a>}
        </>}
      </Alert>}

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
        <RegistrationResults key={`${registrationParams(filters)}-${refresh}`} filters={filters} checking={checking}
          checkDrafts={canWorkAs(user, 'Registration Officer') ? () => void checkDrafts() : undefined} />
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
  const focused = directlyOpenStudent || directlyOpenReview
  const back = readRegistrationFilters(params.get('from') ?? '')
  const reviewBase = `#registrations/${encodeURIComponent(id)}`
  const reviewParams = (section: 'review' | 'student') => `${reviewBase}?${new URLSearchParams({ section, from: registrationParams(back) })}`
  const canEdit = canWorkAs(user, 'Registration Officer')
    && (status === 'Draft' || status === 'Documents uploaded' || status === 'Corrections required')

  useEffect(() => {
    if (directlyOpenStudent && query.status === 'ready') document.getElementById('student-invitations')?.focus()
    else if (!directlyOpenReview && !directlyOpenStudent) heading.current?.focus()
  }, [directlyOpenReview, directlyOpenStudent, query.status])

  if (focused) {
    return <>
      <nav className="record-breadcrumb" aria-label="Breadcrumb">
        <a href={registrationsHref(back)}>{back.class10 === 'flagged' ? 'Flagged students' : 'Registrations'}</a>
      </nav>
      <div className="page-heading registration-page-heading">
        <div><h1 ref={heading} tabIndex={-1}>{query.status === 'ready' ? query.data.studentFullName : 'Student record'}</h1>
          {query.status === 'ready' && <p className="muted">{[query.data.studentId, query.data.schoolName].filter(Boolean).join(' · ')}</p>}
        </div>
        {query.status === 'ready' && <ButtonLink href={reviewBase}>Full record</ButtonLink>}
      </div>
      {query.status === 'loading' && <LoadingState>Loading student record…</LoadingState>}
      {query.status === 'error' && <LoadError message="Could not load this registration." onRetry={reload} />}
      {query.status === 'ready' && (directlyOpenStudent
        ? <StudentInvitations id={id} canInvite={canWorkAs(user, 'Registration Officer') && query.data.status !== 'Approved'}
            phoneAvailable={!!query.data.phone} focusedReviewHref={reviewParams('review')} reviewed={() => reload()} />
        : <RegistrationReview registrationId={id} focusSummary studentResponseHref={reviewParams('student')} />)}
    </>
  }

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
          ['student-information', 'Student information'], ['student-invitations', 'Student response'], ['review-summary', 'Summary'], ['supporting-documents', 'Documents'],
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
          <StudentInvitations key={query.data.id} id={query.data.id} canInvite={canWorkAs(user, 'Registration Officer') && (workflowStatus ?? query.data.status) !== 'Approved'} phoneAvailable={!!query.data.phone} reviewed={() => { reload(); setReviewRevision(value => value + 1) }} />
          <RegistrationReview key={reviewRevision} registrationId={query.data.id} onStatusChange={setWorkflowStatus} />
        </>
      )}
    </>
  )
}
