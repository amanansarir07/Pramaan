import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'
import RegistrationDocuments from './RegistrationDocuments'
import RegistrationForm from './RegistrationForm'
import { registrationFields, type Registration } from './registrations'
import './registrations.css'

function DraftStatus({ status }: { status: Registration['status'] }) {
  return <span className="registration-status">{status}</span>
}

function LoadError({ message, reload }: { message: string; reload: () => void }) {
  return (
    <div className="registration-list-message">
      <p role="alert">{message}</p>
      <button className="refresh-button registration-button" type="button" onClick={reload}>Try again</button>
    </div>
  )
}

export function StudentRegistrations() {
  const { query, reload } = useApiQuery<Registration[]>('/registrations')
  const [formOpen, setFormOpen] = useState(false)
  const [created, setCreated] = useState<Registration>()
  const heading = useRef<HTMLHeadingElement>(null)
  const newButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    heading.current?.focus()
  }, [])

  function closeForm() {
    setFormOpen(false)
    newButton.current?.focus()
  }

  return (
    <>
      <div className="page-heading registration-page-heading">
        <div>
          <h1 ref={heading} tabIndex={-1}>Student Registrations</h1>
          <p>Create and review student registration drafts.</p>
        </div>
        <button
          ref={newButton}
          className="registration-button registration-primary"
          type="button"
          aria-expanded={formOpen}
          aria-controls={formOpen ? 'new-registration' : undefined}
          onClick={() => {
            if (formOpen) {
              document.getElementById('studentFullName')?.focus()
              return
            }
            setCreated(undefined)
            setFormOpen(true)
          }}
        >
          New Registration
        </button>
      </div>

      {formOpen && (
        <RegistrationForm
          onCancel={closeForm}
          onCreated={(registration) => {
            closeForm()
            setCreated(registration)
            reload()
          }}
        />
      )}

      <div role="status">
        {created && (
          <p className="registration-success">
            Draft saved for {created.studentFullName}.{' '}
            <a href={`#registrations/${created.id}`}>View registration</a>
          </p>
        )}
      </div>

      <section className="panel registration-panel registration-list" aria-labelledby="registration-list-title">
        <div className="registration-panel-heading registration-list-heading">
          <h2 id="registration-list-title">Registrations</h2>
          {query.status === 'ready' && (
            <button className="refresh-button registration-button" type="button" onClick={reload}>Refresh list</button>
          )}
        </div>
        {query.status === 'loading' && (
          <p className="registration-list-message muted" role="status">Loading registrations…</p>
        )}
        {query.status === 'error' && (
          <LoadError message="Could not load registrations." reload={reload} />
        )}
        {query.status === 'ready' && (
          query.data.length === 0
            ? <div className="registration-list-message">
                <p className="registration-empty-title">No registrations yet</p>
                <p className="muted">Choose New Registration to create the first draft.</p>
              </div>
            : <div className="registration-table-scroll" role="region" aria-label="Registration results" tabIndex={0}>
                <table className="registration-table" aria-labelledby="registration-list-title">
                  <thead>
                    <tr>
                      <th scope="col">Student / School</th>
                      <th scope="col">Class / Grade</th>
                      <th scope="col">Academic year</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {query.data.map((registration) => (
                      <tr key={registration.id}>
                        <th scope="row">
                          <a href={`#registrations/${registration.id}`}>{registration.studentFullName}</a>
                          <span className="registration-school">{registration.schoolName}</span>
                        </th>
                        <td>{registration.grade}</td>
                        <td>{registration.academicYear}</td>
                        <td><DraftStatus status={registration.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
        )}
      </section>
    </>
  )
}

export function RegistrationDetails({ id }: { id: string }) {
  const { query, reload } = useApiQuery<Registration>(`/registrations/${encodeURIComponent(id)}`)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    heading.current?.focus()
  }, [])

  return (
    <>
      <a className="registration-back-link" href="#registrations">Back to Student Registrations</a>
      <div className="page-heading registration-page-heading">
        <h1 ref={heading} tabIndex={-1}>Registration details</h1>
      </div>
      <section className="panel registration-panel" aria-label="Registration record">
        {query.status === 'loading' && <p role="status" className="muted">Loading registration…</p>}
        {query.status === 'error' && (
          query.error instanceof ApiError && query.error.status === 404
            ? <p role="alert">Registration not found.</p>
            : <LoadError message="Could not load this registration." reload={reload} />
        )}
        {query.status === 'ready' && (
          <>
            <div className="registration-detail-heading">
              <h2>{query.data.studentFullName}</h2>
              <DraftStatus status={query.data.status} />
            </div>
            <dl className="registration-detail-fields">
              {registrationFields.map(({ name, label }) => (
                <div key={name}>
                  <dt>{label}</dt>
                  <dd>{query.data[name]}</dd>
                </div>
              ))}
              <div className="registration-detail-id">
                <dt>Registration ID</dt>
                <dd>{query.data.id}</dd>
              </div>
            </dl>
          </>
        )}
      </section>
      {query.status === 'ready' && <RegistrationDocuments registrationId={query.data.id} />}
    </>
  )
}
