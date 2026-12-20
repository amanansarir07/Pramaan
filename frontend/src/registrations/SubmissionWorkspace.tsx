import { useState, type FormEvent } from 'react'
import { Button, ButtonLink } from '../components/Button'
import { Alert, EmptyState, LoadError, LoadingState } from '../components/Feedback'
import { api, requestMessage } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'

const path = '/registrations/submissions'
type Issue = { code: string; detail: string; action: string; cell?: string; studentId?: string; supplied?: string; expected?: string }
type Report = {
  id: string; checkedAt: string; worksheet?: string; fileName: string; fileHash: string; approvedVersion: string;
  passed: boolean; suppliedRows: number; matchedRows: number; expectedRows: number; issues: Issue[]
}
type Status = { state: string; total: number; approved: number; blockers: Issue[]; report: Report | null }
type Cohort = { id: string; label: string; total: number }

export default function SubmissionWorkspace({ search = '' }: { search?: string }) {
  const [selected, choose] = useState(() => new URLSearchParams(search).get('cohort') ?? '')
  const { query, reload } = useApiQuery<Cohort[]>(path + '/cohorts')
  return <>
    <div className="page-heading">
      <h1>Final submission check</h1>
      <a href="#registrations">Back to student registrations</a>
    </div>
    <section className="panel inbox-panel" aria-labelledby="submission-cohort">
      <h2 id="submission-cohort">Choose a cohort</h2>
      {query.status === 'loading' && <LoadingState>Loading cohorts...</LoadingState>}
      {query.status === 'error' && <LoadError message="Could not load cohorts." onRetry={reload} />}
      {query.status === 'ready' && (query.data.length ? <div className="import-workspace">
        <label>Registration cohort
          <select value={selected} onChange={event => choose(event.target.value)}>
            <option value="">Choose a cohort</option>
            {query.data.map(cohort => <option key={cohort.id} value={cohort.id} disabled={cohort.total > 500}>
              {cohort.label} ({cohort.total})
            </option>)}
          </select>
        </label>
        <p>Choose an import batch or a group of manual registrations from the same school and academic year.</p>
      </div> : <EmptyState title="No cohorts available" description="Import a workbook or create a registration to begin." />)}
    </section>
    {selected && <SubmissionCheck key={selected} cohort={selected} />}
  </>
}

function SubmissionCheck({ cohort }: { cohort: string }) {
  const parameter = '?cohort=' + encodeURIComponent(cohort)
  const { query, reload } = useApiQuery<Status>(path + '/status' + parameter)
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const status = query.status === 'ready' ? query.data : undefined
  const report = status?.report

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || busy) return
    setBusy(true)
    setError('')
    const form = event.currentTarget
    const data = new FormData()
    data.set('file', file)
    try {
      await api.upload<Report>(path + '/check' + parameter, data)
      form.reset()
      setFile(undefined)
      reload()
    } catch (failure) {
      setError(requestMessage(failure, 'Could not check the workbook. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <section className="panel inbox-panel" aria-labelledby="submission-workbook">
      <h2 id="submission-workbook">Check the final workbook</h2>
      {query.status === 'loading' && <LoadingState>Loading submission status...</LoadingState>}
      {query.status === 'error' && <LoadError message="Could not load submission status." onRetry={reload} />}
      {status && <>
        <p role="status"><strong>{file ? 'Selected file needs a check' : status.state}</strong> · {status.approved} of {status.total} registrations have saved approvals.</p>
        {status.state === 'Ready' && !file && <p>The ready status applies to the file identified in the latest report. Check the file again if you edit it.</p>}
        <div className="registration-actions">
          {status.approved > 0 && <ButtonLink href={'/api' + path + '/export' + parameter}>Download approved workbook</ButtonLink>}
          <Button disabled={busy} onClick={reload}>Refresh status</Button>
        </div>
        {!!status.blockers.length && <details className="submission-blockers">
          <summary>Cohort issues ({status.blockers.length})</summary>
          <IssueList issues={status.blockers} />
        </details>}
      </>}
      <form className="import-workspace" onSubmit={verify}>
        <label>Workbook that will be submitted (.xlsx, up to 2 MB)
          <input type="file" accept=".xlsx" disabled={busy} onChange={event => { setFile(event.target.files?.[0]); setError('') }} required />
        </label>
        <p>Use the export headers on one sheet. Keep IDs and dates as text, and put AD or BS in the calendar column.</p>
        <div><Button variant="primary" type="submit" busy={busy} disabled={!file}>Check workbook</Button></div>
      </form>
      {error && <Alert>{error}</Alert>}
    </section>
    {report && <section className="panel inbox-panel" aria-labelledby="submission-report">
      <h2 id="submission-report">Latest check report</h2>
      <p><strong>{report.passed ? 'Passed' : 'Issues found'}</strong> · {report.fileName} · {new Date(report.checkedAt).toLocaleString()}</p>
      <p>{report.matchedRows} of {report.expectedRows} expected registrations matched by ID. {report.suppliedRows} rows provided.</p>
      <details className="submission-blockers"><summary>File and approval identifiers</summary>
        <p>Worksheet · {report.worksheet || 'Unavailable'}</p>
        <p>File SHA-256 · <code>{report.fileHash}</code></p>
        <p>Approval baseline · <code>{report.approvedVersion}</code></p>
      </details>
      <ButtonLink href={'/api' + path + '/reports/' + report.id}>Download check report (JSON)</ButtonLink>
      {!!report.issues.length && <>
        <h3>Issues to resolve ({report.issues.length})</h3>
        <IssueList issues={report.issues} />
      </>}
    </section>}
  </>
}

function IssueList({ issues }: { issues: Issue[] }) {
  const [shown, setShown] = useState(30)
  return <>
    <ul className="inbox-list">
      {issues.slice(0, shown).map((issue, index) => <li key={index}><div>
        <strong>{issue.cell && issue.cell + ' · '}{issue.detail}</strong>
        {issue.studentId && <p>Student ID · {issue.studentId}</p>}
        {issue.expected !== undefined && <p>Expected · {issue.expected || 'Blank'}</p>}
        {issue.supplied !== undefined && <p>Supplied · {issue.supplied || 'Blank'}</p>}
        <p>{issue.action}</p>
      </div></li>)}
    </ul>
    {issues.length > shown && <Button onClick={() => setShown(value => value + 30)}>Show more issues</Button>}
  </>
}
