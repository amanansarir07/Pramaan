import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/session'
import { Button } from '../components/Button'
import Dialog from '../components/Dialog'
import { Field } from '../components/Field'
import { Alert, LoadError, LoadingState, StatusBadge } from '../components/Feedback'
import { api } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'
import RegistrationDocuments from './RegistrationDocuments'
import { VerificationFinding, type Finding, type Source } from './RegistrationVerification'
import { calendarLabels, fieldLabels } from './verificationLabels'
import { documentError } from './documentUploads'
import { registrationStatuses, type RegistrationStatus } from './registrations'
import './review.css'

interface ReviewFinding extends Finding {
  index: number
  mandatory: boolean
  resolution: { actor: string; note: string; resolvedAt: string } | null
}

interface AuditEntry {
  id: number
  kind: string
  actor: string | null
  userId: string | null
  note: string | null
  fromStatus: RegistrationStatus | null
  toStatus: RegistrationStatus | null
  occurredAt: string
}

interface Workspace {
  status: RegistrationStatus
  documents: { total: number; completed: number }
  extracted: {
    name: string
    documentId: string
    origin: string
    fields: { field: keyof typeof fieldLabels; values: Source['values'] }[]
  }[]
  report: { version: string; stale: boolean; checkedAt: string; ai: string; findings: ReviewFinding[] } | null
  summary: { checked: number; resolved: number; unresolved: number; insufficient: number }
  history: AuditEntry[]
}

const actions = {
  submit: 'Submit for verification',
  'request-corrections': 'Request corrections',
  approve: 'Approve registration',
  note: 'Add review note',
  resolve: 'Resolve discrepancy',
}

const eventLabels: Record<string, string> = {
  workflow_initialized: 'Review workflow initialized',
  registration_created: 'Registration created',
  registration_updated: 'Student information updated',
  document_uploaded: 'Document uploaded',
  document_deleted: 'Document removed',
  extraction_completed: 'Extraction completed',
  extraction_failed: 'Extraction failed',
  extraction_retried: 'Extraction queued again',
  extraction_corrected: 'Extracted fields corrected',
  verification_run: 'Verification run saved',
  finding_resolved: 'Discrepancy resolved',
  review_note: 'Review note added',
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
type Action = keyof typeof actions
type Decision = { action: Action; findingIndex?: number }

function DecisionForm({ decision, subject, busy, failure, onSave, onCancel }: {
  decision: Decision
  subject?: string
  busy: boolean
  failure: string
  onSave: (note: string) => void
  onCancel: () => void
}) {
  const firstInput = useRef<HTMLTextAreaElement>(null)
  const [noteError, setNoteError] = useState('')
  const noteRequired = decision.action === 'request-corrections' || decision.action === 'resolve' || decision.action === 'note'

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const note = String(data.get('note') ?? '').trim()
    if (noteRequired && !note) {
      setNoteError('Enter a review note before saving.')
      firstInput.current?.focus()
      return
    }
    onSave(note)
  }

  return (
    <Dialog title={actions[decision.action]} description={subject
      ?? (decision.action === 'approve' ? 'Approval locks the documents and extracted fields.' : undefined)}
      busy={busy} onDismiss={onCancel}>
    <form className="review-decision" aria-label={actions[decision.action]} onSubmit={submit} noValidate>
      <fieldset disabled={busy}>
        {failure && <Alert>{failure}</Alert>}
        <Field htmlFor="review-note" label={noteRequired ? 'Review note' : 'Review note (optional)'} error={noteError}>
          <textarea id="review-note" name="note" ref={firstInput} rows={4} maxLength={1500} required={noteRequired}
            aria-invalid={Boolean(noteError)} aria-describedby={noteError ? 'review-note-error' : undefined}
            onChange={() => setNoteError('')} />
        </Field>
        <div className="ui-dialog-actions">
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" type="submit" busy={busy}>
            {busy ? 'Saving…' : decision.action === 'approve' ? 'Confirm approval' : 'Save decision'}
          </Button>
        </div>
      </fieldset>
    </form>
    </Dialog>
  )
}

export default function RegistrationReview({ registrationId, onStatusChange, focusSummary }: {
  registrationId: string
  onStatusChange?: (status: RegistrationStatus) => void
  focusSummary?: boolean
}) {
  const { user } = useAuth()
  const path = `/registrations/${encodeURIComponent(registrationId)}`
  const { query, reload } = useApiQuery<Workspace>(`${path}/review`)
  const [updated, setUpdated] = useState<Workspace>()
  const [decision, setDecision] = useState<Decision>()
  const [busy, setBusy] = useState(false)
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const workspace = updated ?? (query.status === 'ready' ? query.data : undefined)
  const currentStatus = workspace?.status
  const summaryHeading = useRef<HTMLHeadingElement>(null)
  const ready = Boolean(workspace)
  useEffect(() => {
    if (ready && focusSummary) summaryHeading.current?.focus()
  }, [ready, focusSummary])
  useEffect(() => {
    if (currentStatus) onStatusChange?.(currentStatus)
  }, [currentStatus, onStatusChange])

  async function refresh() {
    try {
      setUpdated(await api.get<Workspace>(`${path}/review`))
      return true
    } catch (error) {
      setFailure(documentError(error, 'Could not refresh this review. Try refreshing again.'))
      return false
    }
  }

  function select(next: Decision | undefined) {
    setFailure('')
    setNotice('')
    setDecision(next)
  }

  async function save(note: string) {
    if (!workspace || !decision || busy) return
    setBusy(true)
    setFailure('')
    try {
      const result = await api.post<Workspace>(`${path}/review/actions`, {
        ...decision, note, reportVersion: workspace.report?.version,
      })
      setUpdated(result)
      setDecision(undefined)
      setNotice(decision.action === 'approve' ? 'Registration approved.'
        : decision.action === 'resolve' ? 'Discrepancy resolved.' : 'Review action recorded.')
    } catch (error) {
      setFailure(documentError(error, 'Could not save the review action.'))
    } finally {
      setBusy(false)
    }
  }

  async function runVerification() {
    if (running || busy) return
    select(undefined)
    setRunning(true)
    try {
      await api.post(`${path}/verification`, {}, { signal: AbortSignal.timeout(15_000) })
      if (await refresh()) setNotice('Verification findings updated.')
    } catch (error) {
      setFailure(documentError(error, 'Verification could not finish. Try again.'))
    } finally {
      setRunning(false)
    }
  }

  if (!workspace) {
    return query.status === 'error'
      ? <LoadError message={documentError(query.error, 'Could not load the review workspace.')} onRetry={reload} />
      : <LoadingState>Loading review workspace…</LoadingState>
  }

  const { status, report, summary } = workspace
  const current = Boolean(report && !report.stale)
  const approved = status === 'Approved'
  const reviewer = user.role === 'Reviewer'
  const canDecide = reviewer && status === 'Under review' && current
  const canRun = reviewer && (status === 'Verification pending' || status === 'Under review')
  const locked = busy || running
  const selectedFinding = report?.findings.find(({ index }) => index === decision?.findingIndex)
  const openFindings = report?.findings.filter(({ mandatory }) => mandatory)
    .sort((left, right) => Number(Boolean(left.resolution)) - Number(Boolean(right.resolution))) ?? []
  const renderDecision = () => decision && (
    <DecisionForm key={`${decision.action}-${decision.findingIndex ?? ''}`} decision={decision}
      subject={selectedFinding ? `${fieldLabels[selectedFinding.field]} · ${selectedFinding.status}` : undefined}
      busy={busy} failure={failure} onSave={(note) => { void save(note) }} onCancel={() => select(undefined)} />
  )

  return (
    <>
      <section className="panel review-panel" aria-labelledby="review-summary">
        <div className="review-heading">
          <h2 id="review-summary" tabIndex={-1} ref={summaryHeading}>Review summary</h2>
          <StatusBadge value={status} announce />
        </div>
        <ol className="review-stages" aria-label="Workflow stages">
          {registrationStatuses.map((stage) => (
            <li key={stage} aria-current={stage === status ? 'step' : undefined}>{stage}</li>
          ))}
        </ol>
        <dl className="review-summary-values">
          <div><dt>Extraction completed</dt><dd>{workspace.documents.completed} of {workspace.documents.total} documents</dd></div>
          <div><dt>Comparisons checked</dt><dd>{report ? summary.checked : 'Awaiting verification'}</dd></div>
          <div><dt>Requiring resolution</dt><dd>{report ? summary.unresolved : 'Awaiting verification'}</dd></div>
          <div><dt>Resolved by reviewers</dt><dd>{report ? summary.resolved : 'Awaiting verification'}</dd></div>
          <div><dt>Insufficient information</dt><dd>{report ? summary.insufficient : 'Awaiting verification'}</dd></div>
        </dl>
        <p className="muted">
          {status === 'Draft' && 'Upload supporting documents to begin.'}
          {status === 'Documents uploaded' && 'Submit the registration for verification.'}
          {status === 'Verification pending' && 'Wait for extraction to complete, then run verification to open human review.'}
          {status === 'Corrections required' && 'Update the documents or extracted fields, then resubmit for verification.'}
          {status === 'Under review' && (summary.unresolved > 0
            ? 'Resolve the mandatory discrepancies before approving.' : 'Record your approval decision when the review is complete.')}
          {approved && 'A human reviewer approved this registration in the local demonstration workflow.'}
        </p>
        {report?.stale && <Alert tone="warning">Evidence changed. Run verification again before resolving findings.</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        {failure && !decision && <Alert>{failure}</Alert>}
        <div className="review-actions">
          <Button variant="quiet" disabled={locked} onClick={() => { setFailure(''); void refresh() }}>Refresh review</Button>
          {reviewer && <Button disabled={locked} aria-haspopup="dialog" onClick={() => select({ action: 'note' })}>Add review note</Button>}
          {canRun && <Button variant={status === 'Verification pending' ? 'primary' : 'secondary'} disabled={busy} busy={running} onClick={() => void runVerification()}>
            {running ? 'Comparing…' : 'Run verification'}
          </Button>}
          {!reviewer && (status === 'Documents uploaded' || status === 'Corrections required') && (
            <Button variant="primary" aria-haspopup="dialog" disabled={locked || !workspace.documents.total}
              onClick={() => select({ action: 'submit' })}>
              {status === 'Corrections required' ? 'Resubmit for verification' : 'Submit for verification'}
            </Button>
          )}
          {canRun && <Button aria-haspopup="dialog" disabled={locked}
            onClick={() => select({ action: 'request-corrections' })}>Request corrections</Button>}
          {reviewer && status === 'Under review' && (
            <Button variant="primary" aria-haspopup="dialog" disabled={locked || !current || summary.unresolved > 0}
              onClick={() => select({ action: 'approve' })}>Approve registration</Button>
          )}
        </div>
      </section>

      <RegistrationDocuments registrationId={registrationId} readOnly={approved || reviewer} onDocumentsChanged={() => void refresh()} />

      <section className="panel review-panel review-extractions" aria-labelledby="review-extracted">
        <h2 id="review-extracted" tabIndex={-1}>Extracted fields</h2>
        {workspace.extracted.length === 0 && <p className="muted">Extracted fields appear after a document is uploaded.</p>}
        {workspace.extracted.map((document) => (
          <details key={document.documentId}>
            <summary>{document.name} <span>{document.origin}</span></summary>
            <dl>
              {document.fields.map(({ field, values }) => (
                <div key={field}>
                  <dt>{fieldLabels[field]}</dt>
                  <dd>{values.length ? values.map((value, index) => (
                    <span key={index}>
                      {value.value}{value.calendar && <small> · {calendarLabels[value.calendar]}</small>}
                    </span>
                  )) : 'No value recorded'}</dd>
                </div>
              ))}
            </dl>
            <a className="documents-action" href={`#registrations/${registrationId}/documents/${document.documentId}/ocr`}>
              Open extraction and document
            </a>
          </details>
        ))}
      </section>

      <section className="panel verification-panel" aria-labelledby="review-findings">
        <div className="verification-panel-heading">
          <div>
            <h2 id="review-findings" tabIndex={-1}>Verification findings</h2>
            {report && <p className="muted">{summary.unresolved} unresolved · {summary.resolved} resolved</p>}
          </div>
        </div>
        {!report ? <p className="muted verification-empty">Findings appear after verification runs.</p> : (
          <>
            {!report.findings.some((finding) => finding.mandatory) && <p className="muted verification-empty">No mandatory discrepancies were flagged.</p>}
            <ul>
              {openFindings.map((finding) => (
                <VerificationFinding key={finding.index} finding={finding} registrationId={registrationId}>
                  {finding.resolution ? (
                    <div className="review-resolution">
                      <strong>Human resolution{report.stale ? ' on prior evidence' : ''}</strong>
                      <span>{finding.resolution.actor} · {dateTime.format(new Date(finding.resolution.resolvedAt))}</span>
                      <p>{finding.resolution.note}</p>
                    </div>
                  ) : canDecide && (
                    <Button className="review-resolve" disabled={locked} aria-haspopup="dialog"
                      onClick={() => select({ action: 'resolve', findingIndex: finding.index })}>Resolve discrepancy</Button>
                  )}
                </VerificationFinding>
              ))}
            </ul>
            {report.findings.some((finding) => !finding.mandatory) && (
              <details className="review-other">
                <summary>Other comparisons and gaps</summary>
                <ul>
                  {report.findings.filter((finding) => !finding.mandatory).map((finding) => (
                    <VerificationFinding key={finding.index} finding={finding} registrationId={registrationId} />
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>

      <section className="panel review-panel" aria-labelledby="review-history">
        <h2 id="review-history" tabIndex={-1}>Review history</h2>
        <ol className="review-history">
          {workspace.history.map((event) => (
            <li key={event.id}>
              <strong>{event.kind === 'status_changed' ? `${event.fromStatus} → ${event.toStatus}` : eventLabels[event.kind]}</strong>
              <span>{event.actor ? `${event.actor}${event.userId ? '' : ' (legacy attribution)'}` : 'Recorded automatically'}
                {' · '}<time dateTime={event.occurredAt}>{dateTime.format(new Date(event.occurredAt))}</time></span>
              {event.note && <p>{event.note}</p>}
            </li>
          ))}
        </ol>
      </section>
      {renderDecision()}
    </>
  )
}
