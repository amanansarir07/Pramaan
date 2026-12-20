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

  useEffect(() => {
    const controller = new AbortController()
    studentRequest<StudentRecord>(token, { signal: controller.signal }).then(data => {
      setRecord(data)
      setCorrecting(Boolean(data.flaggedFields?.length))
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
    const changes = Object.fromEntries(editable.map(key => [key, values.get(key)]))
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
    </section> : record ? <>
      <section className="panel inbox-panel">
        <h2>Registration details <small lang="ne">दर्ता विवरण</small></h2>
        <p>Respond by {new Date(record.expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.</p>
        {!!record.flaggedFields?.length && <Alert tone="warning">
          <strong>Check these details against your Class 10 record</strong>
          <ul>{record.flaggedFields.map(field => <li key={field}>{studentLabels[field]?.[0] ?? field}</li>)}</ul>
        </Alert>}
        {record.followUp && <Alert tone="info">
          <strong>Your school requested a new response</strong>
          <p>{record.followUp.fields.map(field => studentLabels[field]?.[0] ?? field).join(', ')}</p>
          <p>{record.followUp.note}</p>
        </Alert>}
        <dl className="registration-detail-fields record-data">
          {Object.entries(studentLabels).map(([name]) => <div key={name}>
            <dt><FieldLabel name={name} /></dt>
            <dd>{calendarNames[record.values[name]] && name === 'dateCalendar'
              ? calendarNames[record.values[name]] : record.values[name] || '—'}</dd>
          </div>)}
        </dl>
        {!!record.documents.length && <p>Supporting documents on file · {record.documents.map(item => item.label).join(', ')}</p>}
      </section>
      <section className="panel inbox-panel">
        <form className="import-workspace" onSubmit={submit}>
          {correcting ? <>
            <h2>Request corrections <small lang="ne">सच्याउन अनुरोध गर्नुहोस्</small></h2>
            <p>Edit the fields that need correction. Use YYYY-MM-DD and select the calendar for birth dates.</p>
            <fieldset className="registration-fields" disabled={busy}>
              {[...editable].sort((a, b) => Number(record.flaggedFields?.includes(b) ?? false) - Number(record.flaggedFields?.includes(a) ?? false)).map(name => <label key={name}><FieldLabel name={name} />
                {record.flaggedFields?.includes(name) && <small>Flagged for review</small>}
                {name === 'dateCalendar' ? <select name={name} defaultValue={record.values[name]}>
                  <option value="">Select calendar</option><option value="AD">AD / Gregorian (ईस्वी सन्)</option><option value="BS">BS / Bikram Sambat (विक्रम संवत्)</option>
                </select> : <input name={name} defaultValue={record.values[name]} />}
              </label>)}
            </fieldset>
            <label>Explain what needs to change <small lang="ne">के सच्याउनुपर्छ लेख्नुहोस्</small>
              <textarea name="note" maxLength={1500} rows={4} required disabled={busy} />
            </label>
            <label>Supporting proof ({record.flaggedFields?.length ? 'required' : 'optional'}, PDF or image up to 5 MB) <small lang="ne">प्रमाण कागजात</small>
              <input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required={!!record.flaggedFields?.length} disabled={busy} />
            </label>
          </> : <p>Confirm if the details are correct, or ask your school to update them.</p>}
          <div className="registration-actions">
            <Button variant="primary" type="submit" busy={busy}>
              {correcting ? 'Send correction request' : <>Confirm details <small lang="ne">विवरण पुष्टि गर्नुहोस्</small></>}
            </Button>
            <Button disabled={busy} onClick={() => { setCorrecting(!correcting); setError('') }}>
              {correcting ? 'Cancel edits' : <>Request corrections <small lang="ne">सच्याउन अनुरोध</small></>}
            </Button>
          </div>
        </form>
      </section>
    </> : !error && <LoadingState>Loading your registration?</LoadingState>}
  </main>
}
