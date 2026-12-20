import { useEffect, useState, type FormEvent } from 'react'
import { Button, ButtonLink } from '../components/Button'
import { Alert, LoadingState, LoadError } from '../components/Feedback'
import { api, requestMessage } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'
import { studentLabels } from './studentLabels'

interface Invitation {
  id: number
  createdAt: number
  expired: boolean
  revokedAt?: number
  reason?: string
  delivery: string
  submittedAt?: number
  reminder?: string
  decision?: { actor: string; decidedAt: string; note: string; decisions: Record<string, string> }
  fileId?: string
  fileName?: string
  response?: { mode: string; receipt: string; note: string; original: Record<string, string>; changes: Record<string, string> }
}

export default function StudentInvitations({ id, canInvite, phoneAvailable, reviewed, focusedReviewHref }: {
  id: string; canInvite: boolean; phoneAvailable: boolean; reviewed: () => void; focusedReviewHref?: string
}) {
  const path = '/registrations/' + encodeURIComponent(id) + '/student-review'
  const { query, reload } = useApiQuery<{ smsAvailable: boolean; canDecide: boolean; evidenceVersion: string; importOriginal: Record<string, string> | null; invitations: Invitation[] }>(path)
  const [link, setLink] = useState('')
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const current = query.status === 'ready' && query.data.invitations[0]
  const active = current && !current.submittedAt && !current.revokedAt && !current.expired

  useEffect(() => {
    if (!active) return
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [active, reload])

  async function change(action: 'local' | 'sms' | 'revoke') {
    setBusy(true)
    setError('')
    setNotice('')
    setLink('')
    setPreview('')
    try {
      if (action === 'revoke') {
        await api.remove(path)
        setNotice('Student link revoked.')
      } else {
        const result = await api.post<{ token: string; delivery: string; message?: string }>(path, { delivery: action }, { signal: AbortSignal.timeout(15000) })
        setLink(window.location.origin + '/#student/' + result.token)
        if (action === 'local') setPreview(result.message ?? 'Hello from Pramaan. Please review your Grade 12 registration and submit your response within 48 hours.')
        setNotice(result.delivery === 'Local outbox' ? 'SMS preview ready. No text message was sent.' : result.delivery + '.')
      }
      reload()
    } catch (failure) {
      setError(requestMessage(failure, 'Could not confirm the change. Refresh the invitation history before trying again.'))
    } finally {
      setBusy(false)
    }
  }

  async function decide(event: FormEvent<HTMLFormElement>, invitation: Invitation) {
    event.preventDefault()
    if (query.status !== 'ready' || !invitation.response || busy) return
    const form = new FormData(event.currentTarget)
    const choices = Object.fromEntries(Object.keys(invitation.response.changes).map(field => [field, form.get(field)]))
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api.post(path + '/' + invitation.id + '/decision', {
        evidenceVersion: query.data.evidenceVersion, choices, note: form.get('note'),
      })
      setNotice('Review decision saved. Check the updated verification before approving.')
      reload()
      reviewed()
    } catch (failure) {
      setError(requestMessage(failure, 'Could not confirm the decision. Refresh the invitation before retrying.'))
    } finally {
      setBusy(false)
    }
  }

  return <section className="panel inbox-panel" aria-labelledby="student-invitations">
    <div className="review-heading">
      <h2 id="student-invitations" tabIndex={-1}>Student response</h2>
      {focusedReviewHref && <ButtonLink href={focusedReviewHref}>Review flagged details</ButtonLink>}
    </div>
    <div className="inbox-review">
      {query.status === 'loading' && <LoadingState>Loading invitations...</LoadingState>}
      {query.status === 'error' && <LoadError message="Could not load student invitations." onRetry={reload} />}
      {error && <Alert>{error}</Alert>}
      {notice && <p role="status">{notice}</p>}
      {canInvite && query.status === 'ready' && <>
        <p>Links expire after 48 hours. Issuing a new link revokes an open invitation.</p>
        <div className="registration-actions">
          <Button busy={busy} onClick={() => void change('local')}>{active ? 'Generate new SMS preview' : 'Preview student SMS'}</Button>
          {query.data.smsAvailable && phoneAvailable && <Button disabled={busy} onClick={() => void change('sms')}>Send student SMS</Button>}
          {active && <Button disabled={busy} onClick={() => void change('revoke')}>Revoke link</Button>}
        </div>
      </>}
      {query.status === 'ready' && <div><Button disabled={busy} onClick={reload}>Refresh</Button></div>}
      {link && <div className="import-workspace sms-preview">
        {preview && <><h3>SMS demo</h3><p>{preview}</p></>}
        <label>Private student link<input readOnly value={link} onFocus={event => event.currentTarget.select()} /></label>
        <div className="registration-actions">
          <Button onClick={() => void navigator.clipboard.writeText(link).then(() => setNotice('Link copied.'))
            .catch(() => setNotice('Select the link and copy it manually.'))}>Copy link</Button>
          <a href={link} target="_blank" rel="noopener noreferrer">{preview ? 'Open link as student' : 'Open student view'}</a>
        </div>
      </div>}
      {query.status === 'ready' && !query.data.invitations.length && <p>No student invitations yet.</p>}
      {!focusedReviewHref && query.status === 'ready' && query.data.importOriginal && <details>
        <summary>Original spreadsheet values</summary>
        <dl className="record-data">
          {Object.entries(query.data.importOriginal).filter(([field]) => field !== 'phone').map(([field, value]) => <div key={field}>
            <dt>{studentLabels[field]?.[0] ?? field}</dt><dd>{value}</dd>
          </div>)}
        </dl>
      </details>}
      {query.status === 'ready' && query.data.invitations.map(item => <details key={item.id} open={item.submittedAt ? true : undefined}>
        <summary>
          {item.response ? item.response.mode === 'correct' ? 'Correction requested' : 'Student confirmed' :
            item.revokedAt ? item.reason || 'Revoked' : item.expired ? 'Expired' : 'Awaiting student'}
          {' · '}{new Date(item.createdAt).toLocaleString()}{' · '}{item.delivery}
        </summary>
        {item.reminder && <p>Reminder status / {item.reminder}</p>}
        {item.response && <>
          <p>Receipt · {item.response.receipt}</p>
          {item.response.mode === 'correct' && <>
            <p>{item.response.note}</p>
            <dl className="record-data">
              {Object.entries(item.response.changes).map(([field, value]) => <div key={field}>
                <dt>{studentLabels[field]?.[0] ?? field}</dt>
                <dd>Original · {item.response!.original[field] || 'Blank'}<br />Proposed · {value || 'Blank'}</dd>
              </div>)}
            </dl>
            {item.decision ? <div>
              <p>Reviewed by {item.decision.actor} / {new Date(item.decision.decidedAt).toLocaleString()}</p>
              <ul>{Object.entries(item.decision.decisions).map(([field, decision]) => <li key={field}>
                {studentLabels[field]?.[0] ?? field} / {decision === 'accept' ? 'Accepted' : decision === 'return' ? 'Returned' : 'Rejected'}
              </li>)}</ul>
              <p>{item.decision.note}</p>
              {query.data.canDecide && <ButtonLink href={focusedReviewHref ?? `#registrations/${encodeURIComponent(id)}?section=review`}>Go to approval review</ButtonLink>}
            </div> : query.data.canDecide && <form className="import-workspace" onSubmit={event => void decide(event, item)}>
              <fieldset className="registration-fields" disabled={busy}>
                {Object.keys(item.response.changes).map(field => <label key={field}>{studentLabels[field]?.[0] ?? field}
                  <select name={field} required defaultValue="">
                    <option value="">Choose a decision</option><option value="accept">Accept proposed value</option>
                    <option value="reject">Keep current value</option><option value="return">Request a new response</option>
                  </select>
                </label>)}
              </fieldset>
              <p>If you request a new response, this note will be visible to the student in their next invitation.</p>
              <label>Review note<textarea name="note" required maxLength={1500} rows={3} disabled={busy} /></label>
              <div><Button variant="primary" type="submit" busy={busy}>Save correction decisions</Button></div>
            </form>}
            {item.fileId && <a href={'/api' + path + '/files/' + item.fileId} download>Download evidence · {item.fileName}</a>}
          </>}
        </>}
      </details>)}
    </div>
  </section>
}
