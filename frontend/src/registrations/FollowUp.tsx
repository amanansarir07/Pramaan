import { EmptyState, LoadError, LoadingState } from '../components/Feedback'
import { useApiQuery } from '../lib/useApiQuery'

const filters = [
  ['proposal', 'Student corrections to review', 'Reviewer'],
  ['returned', 'Requests to return to students', 'Registration Officer'],
  ['waiting', 'Awaiting student response', 'Student'],
  ['overdue', 'Expired without a response', 'Registration Officer'],
  ['delivery', 'Reminders and delivery issues', 'Registration Officer'],
  ['ready', 'Approved with saved values', 'Registration Officer'],
  ['missingSnapshot', 'Approvals missing a saved snapshot', 'Reviewer'],
] as const
type Data = {
  counts: Record<string, number>
  unassigned: number | null
  items: { id: string; studentFullName: string; schoolName: string; status: string }[]
  next: boolean
}

export default function FollowUp({ search = '', dashboard = false }: { search?: string; dashboard?: boolean }) {
  const params = new URLSearchParams(search)
  const selected = filters.find(([key]) => key === params.get('task'))
  const page = Number(params.get('page')) || 1
  const path = '/registrations/follow-up' + (selected ? '?task=' + selected[0] + '&page=' + page : '')
  const { query, reload } = useApiQuery<Data>(path)
  const data = query.status === 'ready' ? query.data : null
  const visible = dashboard && data ? filters.filter(([key]) => key !== 'ready' && (data.counts[key] ?? 0) > 0) : filters
  const showUnassigned = data?.unassigned != null && (!dashboard || data.unassigned > 0)
  const href = (key: string, target = 1) => '#follow-up?task=' + key + '&page=' + target

  return <section className={dashboard ? 'panel follow-up-panel' : 'panel inbox-panel follow-up-panel'} aria-labelledby="follow-up-title">
    {dashboard ? <div className="dashboard-panel-heading">
      <h2 id="follow-up-title">Student follow-up</h2>
      <a href="#follow-up" className="dashboard-link">View all</a>
    </div> : <h1 id="follow-up-title">Student follow-up</h1>}
    {!dashboard && <p><a href="#submission">Open final submission check</a></p>}
    {query.status === 'loading' && <LoadingState>Loading follow-up tasks...</LoadingState>}
    {query.status === 'error' && <LoadError message="Could not load follow-up tasks." onRetry={reload} />}
    {query.status === 'ready' && <>
      {dashboard && visible.length === 0 && !showUnassigned
        ? <EmptyState title="No pending follow-up" />
        : <ul className="follow-up-list">
        {visible.map(([key, label, owner]) => <li key={key}>
          <a href={href(key)} aria-current={selected?.[0] === key ? 'page' : undefined}>
            <span><strong>{label}</strong><small>{owner}</small></span>
            <span className="follow-up-count">{query.data.counts[key] ?? 0}</span>
          </a>
        </li>)}
        {showUnassigned && <li>
          <a href="#document-inbox"><span><strong>Documents awaiting assignment</strong><small>Registration Officer</small></span>
            <span className="follow-up-count">{query.data.unassigned}</span></a>
        </li>}
      </ul>}
      {selected && <>
        <h2>{selected[1]}</h2>
        {!query.data.items.length ? <EmptyState title="No registrations in this list" /> : <ul className="inbox-list">
          {query.data.items.map(item => <li key={item.id}>
            <div><a href={'#registrations/' + item.id + '?section=student'}>{item.studentFullName}</a><p>{item.schoolName}</p></div>
            <span>{item.status}</span>
          </li>)}
        </ul>}
        <div className="registration-actions">
          {page > 1 && <a href={href(selected[0], page - 1)}>Previous page</a>}
          {query.data.next && <a href={href(selected[0], page + 1)}>Next page</a>}
        </div>
      </>}
    </>}
  </section>
}
