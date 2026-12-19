import { useApiQuery } from '../lib/useApiQuery'
import { Button, ButtonLink } from '../components/Button'
import DataTable from '../components/DataTable'
import { EmptyState, LoadError, LoadingState, StatusBadge } from '../components/Feedback'
import { type Registration } from './registrations'
import { registrationParams, registrationsHref, type RegistrationFilters } from './workspaceRoutes'

type RegistrationRow = Registration & { createdAt: string }

interface RegistrationPage {
  items: RegistrationRow[]
  total: number
  page: number
  pages: number
  pageSize: number
}

const addedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const numbers = new Intl.NumberFormat()

function detailHref(id: string, filters: RegistrationFilters) {
  const from = registrationParams(filters)
  const base = `#registrations/${encodeURIComponent(id)}`
  return from ? `${base}?${new URLSearchParams({ from })}` : base
}

export default function RegistrationResults({ filters }: { filters: RegistrationFilters }) {
  const { query, reload } = useApiQuery<RegistrationPage>(`/registrations/workspace?${registrationParams(filters)}`)

  if (query.status === 'loading') return <LoadingState>Loading registrations…</LoadingState>
  if (query.status === 'error') return <LoadError message="Could not load registrations." onRetry={reload} />
  const { items, total, page, pages, pageSize } = query.data
  const filtered = Boolean(filters.q || filters.status)
  if (!items.length) {
    return (
      <EmptyState title={filtered ? 'No matching registrations' : 'No registrations yet'}
        description={filtered ? 'Try a different search or clear the filters.' : 'Drafts appear here after a registration officer creates them.'}
        action={filtered && <ButtonLink href={registrationsHref()}>Clear filters</ButtonLink>} />
    )
  }

  return (
    <>
      <div className="workspace-result-meta">
        <p role="status">Showing {numbers.format((page - 1) * pageSize + 1)}–{numbers.format((page - 1) * pageSize + items.length)} of {numbers.format(total)} registrations</p>
        <Button variant="quiet" onClick={reload}>Refresh list</Button>
      </div>
      <DataTable className="workspace-result-table" titleId="registration-list-title" regionLabel="Registration results">
          <thead>
            <tr>
              <th scope="col">Student / School</th>
              <th scope="col" className="workspace-wide-column">Class / Grade</th>
              <th scope="col" className="workspace-wide-column">Academic year</th>
              <th scope="col">Status</th>
              <th scope="col" className="workspace-wide-column">Added</th>
            </tr>
          </thead>
          <tbody>
            {items.map((registration) => (
              <tr key={registration.id}>
                <th scope="row">
                  <a href={detailHref(registration.id, { ...filters, page })}>{registration.studentFullName}</a>
                  <span className="registration-school">{registration.schoolName}{registration.studentId && ' / ' + registration.studentId}</span>
                  <span className="workspace-mobile-data">
                    Grade {registration.grade} · {registration.academicYear}
                    <br />Added <time dateTime={registration.createdAt}>{addedDate.format(new Date(registration.createdAt))}</time>
                  </span>
                </th>
                <td className="workspace-wide-column">{registration.grade}</td>
                <td className="workspace-wide-column">{registration.academicYear}</td>
                <td><StatusBadge value={registration.status} /></td>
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
    </>
  )
}
