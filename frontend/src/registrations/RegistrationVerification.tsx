import { useEffect, useRef, useState, type ReactNode } from 'react'
import { canWorkAs, useAuth } from '../auth/session'
import { Button } from '../components/Button'
import { Alert, EmptyState, LoadError, LoadingState, StatusBadge } from '../components/Feedback'
import { api } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'
import { documentError } from './documentUploads'
import type { RegistrationStatus } from './registrations'
import { calendarLabels, extractionLabel, fieldLabels } from './verificationLabels'
import { evidenceReady, useExtractionProgress, verificationSubmitted, type EvidenceProgress } from './verificationReadiness'
import './verification.css'

const statuses = ['Match', 'Possible mismatch', 'Mismatch', 'Insufficient information'] as const
type Status = (typeof statuses)[number]

const aiObservations = {
  possible_variant: 'The spellings may be variants of the same name.',
  possibly_distinct: 'The spellings may refer to different names.',
  unclear: 'The provider could not make a useful distinction.',
}

export interface Source {
  name: string
  documentId?: string
  origin: string
  values: { value: string; calendar?: keyof typeof calendarLabels; page?: number; pageConfidence: number | null; source?: string; confidence?: number; quote?: string }[]
}

export interface Finding {
  field: keyof typeof fieldLabels
  status: Status
  reason: string
  action: string
  sources: Source[]
  ai?: keyof typeof aiObservations
}

interface VerificationState {
  status: RegistrationStatus
  aiAvailable: boolean
  stale: boolean
  documents: EvidenceProgress
  report: { findings: Finding[]; checkedAt: string; ai: 'Unavailable' | 'Not needed' | 'Completed' | 'Partial' | 'Failed' } | null
}

function showAiStatus(state: VerificationState) {
  if (!state.aiAvailable) return 'AI-assisted comparison is unavailable.'
  switch (state.report?.ai) {
    case 'Completed': return 'AI provided advisory observations for eligible name comparisons.'
    case 'Partial': return 'AI observations are available for some eligible comparisons.'
    case 'Failed': return 'The AI provider returned no usable observations. Deterministic findings are available.'
    case 'Not needed': return 'No comparisons required an AI observation in this run.'
    default: return 'AI assistance is available for ambiguous name comparisons.'
  }
}

function SourceEvidence({ source, registrationId }: { source: Source; registrationId: string }) {
  return (
    <li className="verification-source">
      {source.documentId ? (
        <a href={`#registrations/${registrationId}/documents/${source.documentId}/ocr`}>{source.name}</a>
      ) : <strong>{source.name}</strong>}
      <span className="verification-origin">{source.origin}</span>
      {source.values.length ? (
        <ul>
          {source.values.map((value, index) => (
            <li key={index} className="verification-value">
              <span>{value.value}</span>
              <small>
                {[
                  value.calendar && calendarLabels[value.calendar],
                  value.page !== undefined && 'Page ' + value.page,
                  extractionLabel(value),
                  value.quote && 'Quoted by vision: ' + value.quote,
                ].filter(Boolean).join(' / ')}
              </small>
            </li>
          ))}
        </ul>
      ) : <p className="muted">No value available</p>}
    </li>
  )
}

export function VerificationFinding({ finding, registrationId, children }: {
  finding: Finding
  registrationId: string
  children?: ReactNode
}) {
  return (
    <li className="verification-finding" data-finding-status={finding.status}>
      <div className="verification-item-heading">
        <h3>{fieldLabels[finding.field]}</h3>
        <StatusBadge value={finding.status} />
      </div>
      <p>{finding.reason}</p>
      {finding.sources.length > 0 && (
        <ul className="verification-evidence" aria-label="Source values">
          {finding.sources.map((source) => (
            <SourceEvidence key={source.documentId ?? source.origin} source={source} registrationId={registrationId} />
          ))}
        </ul>
      )}
      {finding.status !== 'Match' && <p className="verification-action"><strong>Review action</strong> {finding.action}</p>}
      {finding.ai && <p className="verification-advisory"><strong>AI observation</strong> {aiObservations[finding.ai]}</p>}
      {children}
    </li>
  )
}

const publishedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function ExtractionProgress({ documents, registrationId }: { documents: EvidenceProgress; registrationId: string }) {
  return (
    <>
      {documents.class10 && <p role="status">{documents.class10 === 'matched'
        ? 'Class 10 record matched by school and Student ID.'
        : 'No Class 10 record found for this school and Student ID.'}</p>}
      {(documents.total > 0 || documents.class10 !== 'matched') && <p role="status">
        {documents.completed} of {documents.total} supporting documents have completed extraction.
      </p>}
      {(documents.failed ?? []).map(({ documentId, name }) => (
        <p key={documentId}>Extraction failed for{' '}
          <a className="documents-action" href={`#registrations/${registrationId}/documents/${documentId}/ocr`}>{name}</a>.
          {' '}Open the document to retry extraction.
        </p>
      ))}
    </>
  )
}

export default function RegistrationVerification({ registrationId }: { registrationId: string }) {
  const { user } = useAuth()
  const path = `/registrations/${encodeURIComponent(registrationId)}/verification`
  const heading = useRef<HTMLHeadingElement>(null)
  const { query, reload } = useApiQuery<VerificationState>(path)
  const [latest, setLatest] = useState<VerificationState>()
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState('')
  const [filter, setFilter] = useState('Needs attention')
  const state = latest ?? (query.status === 'ready' ? query.data : undefined)
  const submitted = Boolean(state && verificationSubmitted(state.status))
  const ready = Boolean(state && evidenceReady(state.documents))
  useExtractionProgress(path, submitted && !ready && !running, setLatest)

  useEffect(() => { heading.current?.focus() }, [])

  async function run() {
    if (running) return
    setRunning(true)
    setFailure('')
    try {
      const response = await api.post<VerificationState>(path, {}, { signal: AbortSignal.timeout(15_000) })
      setLatest(response)
    } catch (error) {
      setFailure(documentError(error, 'Verification could not finish. Try again.'))
    } finally {
      setRunning(false)
    }
  }

  const report = state?.report
  const shown = report?.findings.filter((finding) => filter === 'All findings' || finding.status === filter
    || (filter === 'Needs attention' && finding.status !== 'Match')) ?? []
  const count = (status: Status) => report?.findings.filter((finding) => finding.status === status).length ?? 0

  return (
    <>
      <a className="registration-back-link" href={`#registrations/${registrationId}`}>Back to registration</a>
      <div className="page-heading registration-page-heading">
        <div>
          <h1 ref={heading} tabIndex={-1}>Cross-document verification</h1>
          <p>Compare fields across sources. A match shows agreement between records.</p>
        </div>
        {submitted && canWorkAs(user, 'Reviewer') && (
          <Button variant="primary" onClick={() => void run()} disabled={!ready} busy={running}>
            {running ? 'Comparing…' : 'Run verification'}
          </Button>
        )}
      </div>
      {query.status === 'loading' && !state && <LoadingState>Loading verification…</LoadingState>}
      {query.status === 'error' && !state && (
        <LoadError message={documentError(query.error, 'Could not load verification.')} onRetry={reload} />
      )}
      {state && (
        <>
          <div className="verification-meta">
            <ExtractionProgress documents={state.documents} registrationId={registrationId} />
            <p>{showAiStatus(state)}</p>
          </div>
          {state.stale && <Alert tone="warning">Document information changed. Run verification again to update these findings.</Alert>}
          {failure && <Alert>{failure}</Alert>}
          <section className="panel verification-panel" aria-labelledby="verification-findings">
            <div className="verification-panel-heading">
              <div>
                <h2 id="verification-findings">Verification findings</h2>
                {report && <p className="muted" role="status">
                  {count('Mismatch')} mismatches · {count('Possible mismatch')} possible mismatches · {count('Insufficient information')} evidence gaps · {publishedDate.format(new Date(report.checkedAt))}
                </p>}
              </div>
              {report && (
                <div className="verification-filter">
                  <label htmlFor="verification-filter">Show</label>
                  <select id="verification-filter" value={filter} onChange={(event) => setFilter(event.target.value)}>
                    <option>Needs attention</option>
                    <option>All findings</option>
                    {statuses.map((status) => (
                      <option key={status} value={status}>{status}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            {!report ? <EmptyState title="No verification findings yet"
              description={!submitted ? 'Submit the registration to start verification.' : ready
                ? 'Run verification to compare the available evidence.' : 'Verification opens when extraction finishes.'} />
              : shown.length ? (
                <ul>{shown.map((finding, index) => <VerificationFinding key={index} finding={finding} registrationId={registrationId} />)}</ul>
              ) : <EmptyState title={filter === 'Needs attention' ? 'No discrepancies or evidence gaps found' : 'No findings match this filter'}
                action={filter !== 'All findings' && <Button onClick={() => setFilter('All findings')}>Show all findings</Button>} />}
          </section>
        </>
      )}
    </>
  )
}
