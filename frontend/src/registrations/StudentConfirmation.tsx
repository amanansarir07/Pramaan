import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '../components/Button'
import { Alert, LoadingState } from '../components/Feedback'
import './registrations.css'

import { studentLabels } from './studentLabels'

const editable = Object.keys(studentLabels).filter(key => key !== 'studentId')
const calendarNames: Record<string, string> = { AD: 'AD / Gregorian', BS: 'BS / Bikram Sambat' }
type StudentRecord = { values: Record<string, string>; documents: { label: string }[]; expiresAt: number; flaggedFields?: string[]; followUp?: { fields: string[]; note: string } | null }

async function studentRequest<T>(token: string, options: RequestInit = {}) {
  const response = await fetch('/api/student-review', {
    ...options, credentials: 'omit', referrerPolicy: 'no-referrer',
    headers: { Authorization: 'Bearer ' + token },
    signal: options.signal ?? AbortSignal.timeout(30_000),
  })
  const data = await response.json()
  if (!response.ok) {
    const error = new Error(data.error || 'Could not reach Pramaan.')
    throw Object.assign(error, { status: response.status })
  }
  return data as T
}

function FieldLabel({ name }: { name: string }) {
  return <>{studentLabels[name][0]} <small lang="ne">{studentLabels[name][1]}</small></>
}

function RegistrationValues({ names, values }: { names: string[]; values: StudentRecord['values'] }) {
  return <dl className="registration-detail-fields record-data">
    {names.map(name => <div key={name}>
      <dt><FieldLabel name={name} /></dt>
      <dd>{name === 'dateCalendar' ? calendarNames[values[name]] ?? '—' : values[name] || '—'}</dd>
    </div>)}
  </dl>
}

function CorrectionFields({ names, values, disabled }: { names: string[]; values: StudentRecord['values']; disabled: boolean }) {
  return <fieldset className="registration-fields" disabled={disabled}>
    {names.map(name => <label key={name}><FieldLabel name={name} />
      {name === 'dateOfBirth' && <small>YYYY-MM-DD</small>}
      {name === 'dateCalendar' ? <select name={name} defaultValue={values[name]}>
        <option value="">Select calendar</option><option value="AD">AD / Gregorian (ईस्वी सन्)</option><option value="BS">BS / Bikram Sambat (विक्रम संवत्)</option>
      </select> : <input name={name} defaultValue={values[name]} />}
    </label>)}
  </fieldset>
}

export default function StudentConfirmation({ token }: { token: string }) {
  const [record, setRecord] = useState<StudentRecord>()
  const [receipt, setReceipt] = useState('')
  const [error, setError] = useState('')
  const [errorStatus, setErrorStatus] = useState<number>()
  function reportError(failure: Error & { status?: number }) {
    setError(failure.message || 'Could not reach Pramaan.')
    setErrorStatus(failure.status)
  }
  const [correcting, setCorrecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const requested = new Set([...(record?.flaggedFields ?? []), ...(record?.followUp?.fields ?? [])])
  if (requested.has('dateOfBirth') || requested.has('dateCalendar')) {
    requested.add('dateOfBirth')
    requested.add('dateCalendar')
  }
  const needsReview = editable.filter(name => requested.has(name))
  const otherFields = editable.filter(name => !requested.has(name))
  const focused = needsReview.length > 0
  const proofRequired = Boolean(record?.flaggedFields?.length)

  useEffect(() => {
    const controller = new AbortController()
    studentRequest<StudentRecord>(token, { signal: controller.signal }).then(data => {
      setRecord(data)
      setCorrecting(Boolean(data.flaggedFields?.length || data.followUp?.fields.length))
    }).catch(failure => {
      if (!controller.signal.aborted) reportError(failure)
    })
    return () => controller.abort()
  }, [token])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const values = new FormData(event.currentTarget)
    const file = values.get('file')
    const body = new FormData()
    const changes = Object.fromEntries(editable.flatMap(key => {
      const value = values.get(key)
      return typeof value === 'string' ? [[key, value]] : []
    }))
    body.set('response', JSON.stringify({ mode: correcting ? 'correct' : 'confirm', changes, note: values.get('note') }))
    if (file instanceof File && file.size) body.set('file', file)
    setBusy(true)
    setError('')
    try {
      const saved = await studentRequest<{ receipt: string }>(token, { method: 'POST', body })
      setReceipt(saved.receipt)
      setRecord(undefined)
      requestAnimationFrame(() => document.getElementById('student-receipt')?.focus())
    } catch (failure) {
      reportError(failure instanceof Error ? failure : new Error('Could not confirm that your response was saved.'))
    } finally {
      setBusy(false)
    }
  }

  return <main className="student-confirmation">
    <header><strong>Pramaan · <span lang="ne">प्रमाण</span></strong>
      <h1>Review your registration</h1>
      <p lang="ne">आफ्नो दर्ता विवरण जाँच गर्नुहोस्</p>
    </header>
    {error && <Alert>{error}
      <p lang="ne">{errorStatus === 409 ? 'यो लिङ्कबाट प्रतिक्रिया पहिले नै प्राप्त भइसकेको छ।'
        : errorStatus === 404 || errorStatus === 410 ? 'नयाँ लिङ्कका लागि आफ्नो विद्यालयसँग सम्पर्क गर्नुहोस्।'
          : 'दर्ता विवरण जाँच गर्नुहोस् र फेरि प्रयास गर्नुहोस्।'}</p>
    </Alert>}
    {receipt ? <section className="panel inbox-panel" aria-labelledby="student-receipt">
      <h2 id="student-receipt" tabIndex={-1}>Response received</h2>
      <p lang="ne">तपाईंको जवाफ प्राप्त भयो।</p>
      <p>{correcting ? 'Your school will review the proposed changes.' : 'Your school has received your confirmation.'}</p>
      <p>Receipt number · <code>{receipt}</code></p>
    </section> : record ? (
      <section className="panel inbox-panel student-response-panel" aria-labelledby="student-action-title">
        <div className="student-response-meta">
          <strong>{record.values.studentFullName}{record.values.studentId && ` · ${record.values.studentId}`}</strong>
          <p className="muted">Respond by {new Date(record.expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.</p>
        </div>
        {record.followUp && <Alert tone="info">
          <strong>Your school requested a new response</strong>
          <p>{record.followUp.note}</p>
        </Alert>}
        <form className="import-workspace" onSubmit={submit}>
          {correcting ? <>
            <h2 id="student-action-title">{focused ? 'Details to check' : 'Request corrections'}</h2>
            <p>{proofRequired ? 'Check the fields below against your Grade 10 record and attach proof for any correction.'
              : 'Enter the corrected values and explain what changed.'}</p>
            <CorrectionFields names={focused ? needsReview : editable} values={record.values} disabled={busy} />
            <label>Reason for correction <small lang="ne">के सच्याउनुपर्छ लेख्नुहोस्</small>
              <textarea name="note" maxLength={1500} rows={2} required disabled={busy} />
            </label>
            <label>Supporting proof <small>PDF or image up to 5 MB {proofRequired ? '(required)' : '(optional)'}</small>
              <input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required={proofRequired} disabled={busy} />
            </label>
            {focused && otherFields.length > 0 && <details className="student-other-details">
              <summary>Edit another field</summary>
              <CorrectionFields names={otherFields} values={record.values} disabled={busy} />
            </details>}
          </> : <>
            <h2 id="student-action-title">Confirm your details</h2>
            <RegistrationValues names={focused ? needsReview : editable.filter(name => record.values[name])} values={record.values} />
            {focused && <details className="student-other-details">
              <summary>Other registration details</summary>
              <RegistrationValues names={otherFields.filter(name => record.values[name])} values={record.values} />
            </details>}
          </>}
          <div className="registration-actions">
            <Button variant="primary" type="submit" busy={busy}>
              {correcting ? 'Send correction request' : <>Confirm details <small lang="ne">विवरण पुष्टि गर्नुहोस्</small></>}
            </Button>
            <Button disabled={busy} onClick={() => { setCorrecting(!correcting); setError('') }}>
              {correcting ? (focused ? 'Review without changes' : 'Cancel edits') : <>Request corrections <small lang="ne">सच्याउन अनुरोध</small></>}
            </Button>
          </div>
        </form>
      </section>
    ) : !error && <LoadingState>Loading your registration…</LoadingState>}
  </main>
}
