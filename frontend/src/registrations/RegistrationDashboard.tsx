import { ArrowClockwiseIcon } from '@phosphor-icons/react'
import { useEffect, useRef } from 'react'
import { Button } from '../components/Button'
import { EmptyState, LoadError, LoadingState } from '../components/Feedback'
import { useApiQuery } from '../lib/useApiQuery'
import type { RegistrationStatus } from './registrations'
import { registrationsHref } from './workspaceRoutes'
import FollowUp from './FollowUp'
import './dashboard.css'

const metrics = [
  { key: 'total', label: 'Total registrations', status: undefined },
  { key: 'awaitingVerification', label: 'Awaiting verification', status: 'Verification pending' },
  { key: 'correctionsRequired', label: 'Corrections required', status: 'Corrections required' },
  { key: 'awaitingReview', label: 'Awaiting review', status: 'Under review' },
  { key: 'approved', label: 'Approved', status: 'Approved' },
] as const satisfies readonly { key: string; label: string; status?: RegistrationStatus }[]

const tasks = {
  corrections: 'Address corrections',
  review: 'Review findings',
  extraction: 'Inspect failed extraction',
  submit: 'Submit for verification',
  verification: 'Open verification',
}

const activityLabels: Record<string, string> = {
  registration_created: 'Registration created',
  registration_updated: 'Student information updated',
  document_uploaded: 'Document uploaded',
  document_assigned: 'Document assigned from queue',
  student_invited: 'Student invitation issued',
  student_invitation_revoked: 'Student invitation revoked',
  student_confirmed: 'Student confirmed registration',
  student_correction_requested: 'Student requested corrections',
  student_correction_reviewed: 'Student correction reviewed',
  student_correction_returned: 'Student correction returned',
  document_deleted: 'Document removed',
  extraction_completed: 'Extraction completed',
  extraction_failed: 'Extraction failed',
  extraction_retried: 'Extraction queued again',
  extraction_corrected: 'Extracted fields corrected',
  verification_run: 'Verification findings saved',
  finding_resolved: 'Discrepancy resolved',
  review_note: 'Review note added',
}

interface AttentionItem {
  id: string
  studentFullName: string
  schoolName: string
  status: RegistrationStatus
  stageSince: string
  failedDocumentId: string | null
  task: keyof typeof tasks
}

interface ActivityItem {
  id: number
  registrationId: string
  studentFullName: string
  kind: string
  toStatus: RegistrationStatus | null
  occurredAt: string
}

interface DashboardData {
  counts: Record<(typeof metrics)[number]['key'], number>
  attention: AttentionItem[]
  activity: ActivityItem[]
}

const numbers = new Intl.NumberFormat()
const activityTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const stageDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function taskHref(item: AttentionItem) {
  const base = `#registrations/${encodeURIComponent(item.id)}`
  if (item.task === 'extraction' && item.failedDocumentId) {
    return `${base}/documents/${encodeURIComponent(item.failedDocumentId)}/ocr`
  }
  return `${base}?section=review`
}

export default function RegistrationDashboard() {
  const { query, reload } = useApiQuery<DashboardData>('/registrations/dashboard')
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => { heading.current?.focus() }, [])

  return (
    <>
      <div className="page-heading dashboard-heading">
        <h1 ref={heading} tabIndex={-1}>Registration dashboard</h1>
        <Button onClick={reload} busy={query.status === 'loading'}>
          <ArrowClockwiseIcon size={16} aria-hidden="true" /> Refresh dashboard
        </Button>
      </div>

      {query.status === 'loading' && <div className="panel"><LoadingState>Loading registration dashboard…</LoadingState></div>}
      {query.status === 'error' && (
        <><FollowUp dashboard />
        <div className="panel"><LoadError message="Could not load the registration dashboard." onRetry={reload} /></div></>
      )}

      {query.status === 'ready' && (
        <>
          <nav className="dashboard-metrics" aria-label="Registration totals">
            {metrics.map(({ key, label, status }) => (
              <a key={key} href={registrationsHref({ status })} data-empty={query.data.counts[key] === 0}>
                <span className="dashboard-metric-label">{label}</span>
                <strong>{numbers.format(query.data.counts[key])}</strong>
              </a>
            ))}
          </nav>
          <div className="dashboard-columns">
            <section className="panel dashboard-panel" aria-labelledby="attention-heading">
              <div className="dashboard-panel-heading">
                <h2 id="attention-heading">Needs attention</h2>
                <a className="dashboard-link" href="#registrations">View registrations</a>
              </div>
              {query.data.attention.length === 0 ? (
                <EmptyState title="No open tasks" />
              ) : (
                <ul className="dashboard-attention">
                  {query.data.attention.map((item) => (
                    <li key={item.id}>
                      <div className="dashboard-record">
                        <a className="dashboard-student" href={`#registrations/${encodeURIComponent(item.id)}`}>{item.studentFullName}</a>
                        <span>{item.schoolName}</span>
                        <span>
                          {item.status} · Since <time dateTime={item.stageSince}>{stageDate.format(new Date(item.stageSince))}</time>
                        </span>
                      </div>
                      <a className="dashboard-task" href={taskHref(item)} aria-label={`${tasks[item.task]} for ${item.studentFullName}`}>
                        {tasks[item.task]}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <FollowUp dashboard />
            <section className="panel dashboard-panel dashboard-activity-panel" aria-labelledby="activity-heading">
              <div className="dashboard-panel-heading"><h2 id="activity-heading">Recent activity</h2></div>
              {query.data.activity.length === 0 ? (
                <EmptyState title="No registration activity yet" />
              ) : (
                <ul className="dashboard-activity">
                  {query.data.activity.map((item) => (
                    <li key={item.id}>
                      <strong>{item.kind === 'status_changed' && item.toStatus ? item.toStatus : activityLabels[item.kind] ?? 'Registration activity'}</strong>
                      <a className="dashboard-link" href={`#registrations/${encodeURIComponent(item.registrationId)}`}>{item.studentFullName}</a>
                      <time dateTime={item.occurredAt}>{activityTime.format(new Date(item.occurredAt))}</time>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </>
  )
}
