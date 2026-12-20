import { useEffect, useRef, useState, type FormEvent } from 'react'
import { canWorkAs, useAuth } from '../auth/session'
import { Button, ButtonLink } from '../components/Button'
import DataTable from '../components/DataTable'
import Dialog from '../components/Dialog'
import { Field } from '../components/Field'
import { Alert, LoadError, LoadingState, StatusBadge } from '../components/Feedback'
import { api } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'
import RegistrationDocuments from './RegistrationDocuments'
import { ExtractionProgress, VerificationFinding, type Finding, type Source } from './RegistrationVerification'
import { calendarLabels, extractionLabel, fieldLabels } from './verificationLabels'
import { documentError } from './documentUploads'
import { registrationStatuses, type RegistrationStatus } from './registrations'
import { evidenceReady as isEvidenceReady, hasEvidence, useExtractionProgress, verificationSubmitted, type EvidenceProgress } from './verificationReadiness'
import './review.css'

interface ReviewFinding extends Finding {
  index: number
  mandatory: boolean
  resolution: { actor: string; note: string; resolvedAt: string; decision: FieldDecision | null } | null
}

interface FieldDecision {
  field: keyof typeof fieldLabels
  value?: string
  calendar?: keyof typeof calendarLabels
  source?: string
  engine?: string
  confidence?: number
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
  studentReviewPending: boolean
  initialClass10Findings?: Finding[]
  status: RegistrationStatus
  documents: EvidenceProgress
  extracted: {
    name: string
    documentId: string
    origin: string
    fields: { field: keyof typeof fieldLabels; values: Source['values'] }[]
  }[]
  report: { version: string; stale: boolean; checkedAt: string; ai: string; findings: ReviewFinding[] } | null
  summary: { checked: number; resolved: number; unresolved: number; insufficient: number }
  history: AuditEntry[]
  verificationHistory: { version: string; checkedAt: string }[]
  approval: { fields: FieldDecision[]; automatic?: true } | null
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
  document_assigned: 'Document assigned from queue',
  document_deleted: 'Document removed',
  extraction_completed: 'Extraction completed',
  extraction_failed: 'Extraction failed',
  extraction_retried: 'Extraction queued again',
  extraction_corrected: 'Extracted fields corrected',
  verification_run: 'Verification run saved',
  finding_resolved: 'Discrepancy resolved',
  review_note: 'Review note added',
  student_invited: 'Student invitation issued',
  student_invitation_revoked: 'Student invitation revoked',
  student_confirmed: 'Student confirmed registration',
  student_correction_requested: 'Student requested corrections',
  student_correction_reviewed: 'Student correction reviewed',
  student_correction_returned: 'Student correction returned',
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
type Action = keyof typeof actions
type Decision = { action: Action; findingIndex?: number }
type Choice = { kind: 'keep' | 'acknowledge' | 'reuse' } | { kind: 'evidence'; sourceIndex: number; valueIndex: number }

function DecisionForm({ decision, finding, reusableValue, busy, failure, onSave, onCancel }: {
  decision: Decision
  finding?: ReviewFinding
  reusableValue?: string
  busy: boolean
  failure: string
  onSave: (note: string, choice?: Choice) => void
  onCancel: () => void
}) {
  const firstInput = useRef<HTMLTextAreaElement>(null)
  const [noteError, setNoteError] = useState('')
  const noteRequired = decision.action === 'request-corrections' || decision.action === 'resolve' || decision.action === 'note'
  const gap = finding?.status === 'Insufficient information'
  const options: { label: string; choice: Choice }[] = []
  if (finding && !gap) {
    const class10 = isClass10Comparison(finding)
    if (reusableValue) options.push({ label: `Use the value already chosen · ${reusableValue}`, choice: { kind: 'reuse' } })
    if (!class10 && (finding.sources.some(source => source.origin === 'Registration form') || finding.field === 'studentName' || finding.field === 'schoolName')) {
      options.push({ label: 'Keep the registration value', choice: { kind: 'keep' } })
    }
    finding.sources.forEach((source, sourceIndex) => source.values.forEach((value, valueIndex) => {
      options.push({
        label: `${value.value}${value.calendar ? ` · ${calendarLabels[value.calendar]}` : ''} / ${class10 ? (source.origin === 'Class 10 record' ? 'Grade 10 reference' : 'Grade 12 registration') : source.name}${extractionLabel(value) ? ' / ' + extractionLabel(value) : ''}`,
        choice: { kind: 'evidence', sourceIndex, valueIndex },
      })
    }))
  }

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
    const selection = data.get('acceptedValue')
    const choice = gap ? { kind: 'acknowledge' } as const
      : typeof selection === 'string' && selection !== '' ? options[Number(selection)]?.choice : undefined
    if (finding && !choice) {
      event.currentTarget.querySelector<HTMLSelectElement>('select')?.reportValidity()
      return
    }
    onSave(note, choice)
  }

  return (
    <Dialog title={gap ? 'Acknowledge evidence gap' : actions[decision.action]} description={(finding ? `${fieldLabels[finding.field]} · ${finding.status}` : undefined)
      ?? (decision.action === 'approve' ? 'Approval locks the documents and extracted fields.' : undefined)}
      busy={busy} onDismiss={onCancel}>
    <form className="review-decision" aria-label={actions[decision.action]} onSubmit={submit} noValidate>
      <fieldset disabled={busy}>
        {failure && <Alert>{failure}</Alert>}
        {gap && <p>Explain why approval can proceed with this evidence gap.</p>}
        {finding && !gap && (
          <Field htmlFor="accepted-value" label="Accepted value">
            <select id="accepted-value" name="acceptedValue" required defaultValue="">
              <option value="">Choose a value</option>
              {options.map(({ label }, index) => <option key={index} value={index}>{label}</option>)}
            </select>
          </Field>
        )}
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

function SavedResolution({ resolution }: { resolution: NonNullable<ReviewFinding['resolution']> }) {
  const { actor, resolvedAt, note, decision } = resolution
  return (
    <div className="review-resolution">
      <strong>{decision?.value ? `Accepted value · ${decision.value}`
        : decision ? 'Evidence gap acknowledged' : 'Legacy review note'}</strong>
      <span>{[decision?.source, decision?.calendar && calendarLabels[decision.calendar], actor,
        dateTime.format(new Date(resolvedAt))].filter(Boolean).join(' · ')}</span>
      <p>{note}</p>
    </div>
  )
}

function isClass10Comparison(finding: Finding) {
  return finding.sources.some(source => source.origin === 'Class 10 record')
    && finding.sources.some(source => source.origin === 'Registration form')
}

function comparisonValue(finding: Finding, origin: string) {
  const values = finding.sources.find(source => source.origin === origin)?.values ?? []
  return values.length ? values.map(value => [value.value, value.calendar && calendarLabels[value.calendar]].filter(Boolean).join(' · ')).join(', ') : 'Missing'
}

function HistoricalReport({ registrationId, version }: { registrationId: string; version: string }) {
  const { query, reload } = useApiQuery<{ findings: ReviewFinding[] }>(
    `/registrations/${encodeURIComponent(registrationId)}/verification/history/${encodeURIComponent(version)}`,
  )
  if (query.status === 'loading') return <LoadingState>Loading saved verification…</LoadingState>
  if (query.status === 'error') return <LoadError message="Could not open the saved verification." onRetry={reload} />
  return (
    <ul>
      {query.data.findings.map((finding) => (
        <VerificationFinding key={finding.index} finding={finding} registrationId={registrationId}>
          {finding.resolution && <SavedResolution resolution={finding.resolution} />}
        </VerificationFinding>
      ))}
    </ul>
  )
}

export default function RegistrationReview({ registrationId, onStatusChange, focusSummary, studentResponseHref }: {
  registrationId: string
  onStatusChange?: (status: RegistrationStatus) => void
  focusSummary?: boolean
  studentResponseHref?: string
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
  const [historyVersion, setHistoryVersion] = useState<string>()
  const workspace = updated ?? (query.status === 'ready' ? query.data : undefined)
  const currentStatus = workspace?.status
  const evidenceReady = Boolean(workspace && isEvidenceReady(workspace.documents))
  const submitted = Boolean(currentStatus && verificationSubmitted(currentStatus))
  const awaitingComparison = currentStatus === 'Verification pending' || workspace?.report?.stale
  useExtractionProgress(`${path}/review`, submitted && Boolean(!evidenceReady || awaitingComparison) && !decision && !busy && !running, setUpdated)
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

  async function save(note: string, choice?: Choice) {
    if (!workspace || !decision || busy) return
    setBusy(true)
    setFailure('')
    try {
      const result = await api.post<Workspace>(`${path}/review/actions`, {
        ...decision, note, choice, reportVersion: workspace.report?.version,
      })
      setUpdated(result)
      setDecision(undefined)
      setNotice(decision.action === 'approve' ? 'Registration approved.'
        : decision.action === 'resolve' ? 'Field decision saved.' : 'Review action recorded.')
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
  const reviewer = canWorkAs(user, 'Reviewer')
  const officer = canWorkAs(user, 'Registration Officer')
  const canDecide = reviewer && status === 'Under review' && current
  const canRun = reviewer && submitted
  const locked = busy || running
  const selectedFinding = report?.findings.find(({ index }) => index === decision?.findingIndex)
  const reusableValue = report?.findings.find((finding) => finding.index !== selectedFinding?.index
    && finding.field === selectedFinding?.field && finding.resolution?.decision?.value)?.resolution?.decision?.value
  const openFindings = report?.findings.filter(({ mandatory }) => mandatory)
    .sort((left, right) => Number(Boolean(left.resolution)) - Number(Boolean(right.resolution))) ?? []
  const renderDecision = () => decision && (
    <DecisionForm key={`${decision.action}-${decision.findingIndex ?? ''}`} decision={decision}
      finding={selectedFinding} reusableValue={reusableValue}
      busy={busy} failure={failure} onSave={(note, choice) => { void save(note, choice) }} onCancel={() => select(undefined)} />
  )

  if (focusSummary && (workspace.documents.class10 === 'matched' || workspace.initialClass10Findings?.length)) {
    const currentComparisons = openFindings.filter(isClass10Comparison)
    const comparisons = new Map((workspace.initialClass10Findings ?? []).map(finding => [finding.field, finding]))
    for (const finding of currentComparisons) {
      if (!comparisons.has(finding.field)) comparisons.set(finding.field, finding)
    }
    const otherFindings = openFindings.filter(finding => !isClass10Comparison(finding))
    const canApprove = reviewer && status === 'Under review' && current && evidenceReady && !summary.unresolved && !workspace.studentReviewPending
    return (
      <section className="panel review-panel focused-review" aria-labelledby="review-summary">
        <div className="review-heading">
          <h2 id="review-summary" tabIndex={-1} ref={summaryHeading}>Review flagged details</h2>
          <StatusBadge value={status} announce />
        </div>
        {workspace.studentReviewPending && <Alert tone="warning">Review the student’s submitted correction before approving.</Alert>}
        {report?.stale && <Alert tone="warning">The record changed. Recheck the values before deciding.</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        {failure && !decision && <Alert>{failure}</Alert>}
        {comparisons.size > 0 ? (
          <DataTable titleId="review-summary" regionLabel="Flagged field comparison" className="review-comparison">
            <thead><tr><th scope="col">Field</th><th scope="col">Grade 10 reference record</th>
              <th scope="col">Grade 12 submitted record</th><th scope="col">Review</th></tr></thead>
            <tbody>{[...comparisons].map(([field, original]) => {
              const finding = currentComparisons.find(comparison => comparison.field === field)
              const final = workspace.approval?.fields.find(item => item.field === field)
              return <tr key={field}>
                <th scope="row">{fieldLabels[field]}<small>{original.reason}</small></th>
                <td>{comparisonValue(original, 'Class 10 record')}</td>
                <td>{comparisonValue(original, 'Registration form')}</td>
                <td>
                  {final?.value && <strong>Approved: {final.value}{final.calendar && ` · ${calendarLabels[final.calendar]}`}</strong>}
                  {!final && finding?.resolution?.decision?.value && <strong>Selected: {finding.resolution.decision.value}</strong>}
                  {!finding && !final && <strong>Matches after correction</strong>}
                  {finding && canDecide && <Button disabled={locked} aria-haspopup="dialog"
                    onClick={() => select({ action: 'resolve', findingIndex: finding.index })}>
                    {finding.resolution ? 'Change decision' : finding.status === 'Insufficient information' ? 'Review missing value' : 'Choose correct value'}
                  </Button>}
                </td>
              </tr>
            })}</tbody>
          </DataTable>
        ) : <p className="muted">{report ? 'No differences were flagged between the Grade 10 and Grade 12 records.' : 'The comparison will appear after verification.'}</p>}
        {otherFindings.length > 0 && <details className="review-extra-findings" open={otherFindings.some(finding => !finding.resolution)}>
          <summary>Other evidence to review ({otherFindings.length})</summary>
          <ul>{otherFindings.map(finding => <VerificationFinding key={finding.index} finding={finding} registrationId={registrationId}>
            {finding.resolution && <SavedResolution resolution={finding.resolution} />}
            {canDecide && <Button disabled={locked} onClick={() => select({ action: 'resolve', findingIndex: finding.index })}>Review finding</Button>}
          </VerificationFinding>)}</ul>
        </details>}
        <div className="review-actions focused-review-actions">
          {studentResponseHref && <ButtonLink href={studentResponseHref} variant={workspace.studentReviewPending ? 'primary' : 'secondary'}>
            {workspace.studentReviewPending ? 'Review student correction' : 'Student response'}
          </ButtonLink>}
          {canRun && (report?.stale || !report) && <Button disabled={!evidenceReady || locked} busy={running} onClick={() => void runVerification()}>Recheck values</Button>}
          {officer && (status === 'Draft' || status === 'Documents uploaded' || status === 'Corrections required') && (
            <Button disabled={locked || !hasEvidence(workspace.documents)} onClick={() => select({ action: 'submit' })}>Submit for verification</Button>
          )}
          {reviewer && status === 'Under review' && <Button variant="primary" disabled={!canApprove || locked} aria-haspopup="dialog"
            onClick={() => select({ action: 'approve' })}>Approve registration</Button>}
        </div>
        {renderDecision()}
      </section>
    )
  }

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
          <div><dt>Comparisons checked</dt><dd>{report ? summary.checked : 'Awaiting verification'}</dd></div>
          <div><dt>Requiring resolution</dt><dd>{report ? summary.unresolved : 'Awaiting verification'}</dd></div>
          <div><dt>Resolved by reviewers</dt><dd>{report ? summary.resolved : 'Awaiting verification'}</dd></div>
          <div><dt>Insufficient information</dt><dd>{report ? summary.insufficient : 'Awaiting verification'}</dd></div>
        </dl>
        <ExtractionProgress documents={workspace.documents} registrationId={registrationId} />
        <p className="muted">
          {status === 'Draft' && (workspace.documents.class10 === 'matched' ? 'Submit to compare the Grade 12 registration with its Class 10 record.' : 'Upload supporting documents to begin.')}
          {status === 'Documents uploaded' && 'Submit the registration for verification.'}
          {status === 'Verification pending' && 'Pramaan compares the available evidence once it’s ready.'}
          {status === 'Corrections required' && 'Update the documents or extracted fields, then resubmit for verification.'}
          {status === 'Under review' && (summary.unresolved > 0
            ? 'Resolve discrepancies and acknowledge evidence gaps before approving.' : 'Record your approval decision when the review is complete.')}
          {approved && (workspace.approval?.automatic ? 'Pramaan approved this registration because all checked Class 10 fields matched.'
            : 'An authorized reviewer approved this registration.')}
        </p>
        {workspace.studentReviewPending && <Alert tone="warning">Review the student correction or receive a new response before approving.</Alert>}
        {report?.stale && <Alert tone="warning">Evidence changed. Run verification again before approving or resolving findings.</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        {failure && !decision && <Alert>{failure}</Alert>}
        <div className="review-actions">
          <Button variant="quiet" disabled={locked} onClick={() => { setFailure(''); void refresh() }}>Refresh review</Button>
          {reviewer && <Button disabled={locked} aria-haspopup="dialog" onClick={() => select({ action: 'note' })}>Add review note</Button>}
          {canRun && <Button variant={status === 'Verification pending' ? 'primary' : 'secondary'} disabled={busy || !evidenceReady} busy={running} onClick={() => void runVerification()}>
            {running ? 'Comparing…' : 'Run verification'}
          </Button>}
          {officer && (status === 'Documents uploaded' || status === 'Corrections required' || (status === 'Draft' && workspace.documents.class10 === 'matched')) && (
            <Button variant="primary" aria-haspopup="dialog" disabled={locked || !hasEvidence(workspace.documents)}
              onClick={() => select({ action: 'submit' })}>
              {status === 'Corrections required' ? 'Resubmit for verification' : 'Submit for verification'}
            </Button>
          )}
          {canRun && <Button aria-haspopup="dialog" disabled={locked}
            onClick={() => select({ action: 'request-corrections' })}>Request corrections</Button>}
          {reviewer && status === 'Under review' && (
            <Button variant="primary" aria-haspopup="dialog" disabled={locked || !current || !evidenceReady || summary.unresolved > 0 || workspace.studentReviewPending}
              onClick={() => select({ action: 'approve' })}>Approve registration</Button>
          )}
        </div>
      </section>

      {workspace.approval && (
        <section className="panel review-panel" aria-labelledby="approved-values">
          <h2 id="approved-values">Approved values</h2>
          <dl className="review-summary-values">
            {workspace.approval.fields.map(({ field, value, calendar, source, engine, confidence }) => (
              <div key={field}><dt>{fieldLabels[field]}</dt><dd>{value}
                {calendar && <small> · {calendarLabels[calendar]}</small>}
                {source && <small> / {source}</small>}
                {engine && <small> / {extractionLabel({ source: engine, confidence })}</small>}</dd></div>
            ))}
          </dl>
        </section>
      )}

      <RegistrationDocuments registrationId={registrationId} readOnly={approved || !officer} onDocumentsChanged={() => void refresh()} />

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
                      {value.value}{value.calendar && <small> / {calendarLabels[value.calendar]}</small>}
                      {extractionLabel(value) && <small> / {extractionLabel(value)}</small>}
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
            {!openFindings.length && <p className="muted verification-empty">No discrepancies or evidence gaps were flagged.</p>}
            <ul>
              {openFindings.map((finding) => (
                <VerificationFinding key={finding.index} finding={finding} registrationId={registrationId}>
                  {finding.resolution && <SavedResolution resolution={finding.resolution} />}
                  {canDecide && (
                    <Button className="review-resolve" disabled={locked} aria-haspopup="dialog"
                      onClick={() => select({ action: 'resolve', findingIndex: finding.index })}>
                      {finding.resolution?.decision ? 'Revise decision' : finding.status === 'Insufficient information'
                        ? 'Acknowledge gap' : 'Resolve discrepancy'}
                    </Button>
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
        {workspace.verificationHistory.length > 0 && (
          <>
            <Field htmlFor="saved-verification" label="Saved verification reports">
              <select id="saved-verification" value={historyVersion ?? ''} onChange={(event) => setHistoryVersion(event.target.value || undefined)}>
                <option value="">Choose a saved report</option>
                {workspace.verificationHistory.map(({ version, checkedAt }, index) => (
                  <option key={version} value={version}>
                    {dateTime.format(new Date(checkedAt))} · Run {workspace.verificationHistory.length - index}
                  </option>
                ))}
              </select>
            </Field>
            {historyVersion && <HistoricalReport key={historyVersion} registrationId={registrationId} version={historyVersion} />}
          </>
        )}
      </section>
      {renderDecision()}
    </>
  )
}
