import { useApiQuery } from '../lib/useApiQuery'
import { Button, ButtonLink } from '../components/Button'
import DataTable from '../components/DataTable'
import { EmptyState, LoadError, LoadingState, StatusBadge } from '../components/Feedback'
import { type Registration } from './registrations'
import { class10Labels, registrationParams, registrationsHref, type RegistrationFilters } from './workspaceRoutes'

type RegistrationRow = Registration & { createdAt: string; class10?: keyof typeof class10Labels; studentFollowUp?: string }

interface RegistrationPage {
  items: RegistrationRow[]
  total: number
  page: number
  pages: number
  pageSize: number
  class10Counts?: Partial<Record<keyof typeof class10Labels, number>>
  approvedExportAvailable?: boolean
}

const addedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const numbers = new Intl.NumberFormat()
const emptyQueue = {
  matched: 'No Class 10 matches', flagged: 'No students flagged', waiting: 'No student replies pending',
  responses: 'No corrections to review', resolved: 'No resolved flags',
}

function detailHref(id: string, filters: RegistrationFilters, section?: 'review' | 'student') {
  const from = registrationParams(filters)
  const base = `#registrations/${encodeURIComponent(id)}`
  const params = new URLSearchParams()
  if (from) params.set('from', from)
  if (section) params.set('section', section)
  return params.size ? `${base}?${params}` : base
}

export default function RegistrationResults({ filters, checkDrafts, checking }: {
  filters: RegistrationFilters
  checkDrafts?: () => void
  checking: boolean
}) {
  const { query, reload } = useApiQuery<RegistrationPage>(`/registrations/workspace?${registrationParams(filters)}`)

  if (query.status === 'loading') return <LoadingState>Loading registrations…</LoadingState>
  if (query.status === 'error') return <LoadError message="Could not load registrations." onRetry={reload} />
  const { items, total, page, pages, pageSize, class10Counts } = query.data
  if (filters.class10 && !class10Counts) return <EmptyState title="Class 10 verification is unavailable in this run" />
  const filtered = Boolean(filters.q || filters.status)
  return (
    <>
      {class10Counts && <nav className="class10-filters" aria-label="Class 10 verification results">
        <a aria-current={!filters.class10 ? 'page' : undefined} href={registrationsHref({ ...filters, class10: undefined, page: 1 })}>All registrations</a>
        {Object.entries(class10Labels).map(([value, label]) => {
          const class10 = value as keyof typeof class10Labels
          const count = class10Counts[class10]
          if (count === undefined) return null
          return <a key={value} aria-current={class10 === filters.class10 ? 'page' : undefined}
            href={registrationsHref({ ...filters, class10, page: 1 })}>{label} <span>{count}</span></a>
        })}
        {checkDrafts && <Button variant="quiet" busy={checking} onClick={checkDrafts}>Check imported records</Button>}
      </nav>}
      {!items.length ? <EmptyState title={filters.class10 ? emptyQueue[filters.class10] : filters.status === 'Approved' && !filters.q
        ? 'No approved registrations yet' : filtered ? 'No matching registrations' : 'No registrations yet'}
        description={filtered ? 'Try a different search or clear the filters.' : undefined} /> : <>
      <div className="workspace-result-meta">
        <p role="status">Showing {numbers.format((page - 1) * pageSize + 1)}–{numbers.format((page - 1) * pageSize + items.length)} of {numbers.format(total)} registrations</p>
        <div className="registration-actions">
          {filters.status === 'Approved' && query.data.approvedExportAvailable && <ButtonLink
            href="/api/registrations/submissions/export-approved">Download all approved Excel</ButtonLink>}
          <Button variant="quiet" onClick={reload}>Refresh list</Button>
        </div>
      </div>
      <DataTable className="workspace-result-table" titleId="registration-list-title" regionLabel="Registration results">
          <thead>
            <tr>
              <th scope="col">Student / School</th>
              <th scope="col" className="workspace-wide-column">Class / Grade</th>
              <th scope="col" className="workspace-wide-column">Academic year</th>
              <th scope="col">Status</th>
              {class10Counts && <th scope="col">Verification result</th>}
              <th scope="col" className="workspace-wide-column">Added</th>
            </tr>
          </thead>
          <tbody>
            {items.map((registration) => (
              <tr key={registration.id}>
                <th scope="row">
                  <a href={detailHref(registration.id, { ...filters, page }, registration.class10 === 'flagged' || registration.class10 === 'responses'
                    ? 'review' : undefined)}>{registration.studentFullName}</a>
                  <span className="registration-school">{registration.schoolName}{registration.studentId && ' / ' + registration.studentId}</span>
                  <span className="workspace-mobile-data">
                    Grade {registration.grade} · {registration.academicYear}
                    <br />Added <time dateTime={registration.createdAt}>{addedDate.format(new Date(registration.createdAt))}</time>
                  </span>
                </th>
                <td className="workspace-wide-column">{registration.grade}</td>
                <td className="workspace-wide-column">{registration.academicYear}</td>
                <td><StatusBadge value={registration.status} /></td>
                {class10Counts && <td>{registration.class10 ? <>
                  <strong>{registration.studentFollowUp || class10Labels[registration.class10]}</strong>
                  {registration.class10 === 'flagged' && <div className="class10-row-actions">
                    <a href={detailHref(registration.id, { ...filters, page }, 'student')}>Student link</a>
                    <a href={detailHref(registration.id, { ...filters, page }, 'review')}>Review flag</a>
                  </div>}
                  {registration.class10 === 'responses' && <a className="registration-school" href={detailHref(registration.id, { ...filters, page }, 'review')}>Review correction</a>}
                </> : <span className="muted">Awaiting evidence</span>}</td>}
                <td className="workspace-wide-column"><time dateTime={registration.createdAt}>{addedDate.format(new Date(registration.createdAt))}</time></td>
              </tr>
            ))}
          </tbody>
      </DataTable>
      {pages > 1 && (
        <nav className="workspace-pagination" aria-label="Registration pages">
          {page > 1
            ? <ButtonLink href={registrationsHref({ ...filters, page: page - 1 })} rel="prev">Previous</ButtonLink>
            : <Button disabled>Previous</Button>}
          <span>Page {numbers.format(page)} of {numbers.format(pages)}</span>
          {page < pages
            ? <ButtonLink href={registrationsHref({ ...filters, page: page + 1 })} rel="next">Next</ButtonLink>
            : <Button disabled>Next</Button>}
        </nav>
      )}
      </>}
    </>
  )
}
