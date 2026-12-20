import { useEffect, useState, type FormEvent } from 'react'
import { Button, ButtonLink } from '../components/Button'
import Dialog from '../components/Dialog'
import { Alert } from '../components/Feedback'
import { api, requestMessage } from '../lib/api'
import { extractionLabel, fieldLabels } from './verificationLabels'
import { uploadDocument } from './documentUploads'

const inbox = '/registrations/document-inbox'
type Queued = { id: string; originalName: string; categoryLabel: string; status: string; error?: string }
type Queue = { documents: Queued[]; categories: { id: string; label: string }[] }
type RecordOption = { id: string; studentFullName: string; schoolName: string; academicYear: string; studentId?: string }
type Matches = {
  options: (RecordOption & { reasons: string[]; conflicts: string[] })[]
  studentIds: string[]
  symbols: string[]
  names: { value: string; page: number }[]
  dates: { value: string; calendar?: string; page: number }[]
  count: number
  recommendation: string | null
  vision?: { state: string; note: string } | null
  evidence: { field: keyof typeof fieldLabels; value: string; page: number; source?: string; confidence?: number }[]
  extractionConcerns: { field: keyof typeof fieldLabels; reason: string }[]
}

export default function DocumentInbox() {
  const [queue, setQueue] = useState<Queue>()
  const [message, setMessage] = useState('')
  const [progress, setProgress] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [category, setCategory] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [success, setSuccess] = useState<RecordOption>()
  const [refresh, setRefresh] = useState(0)
  const selected = queue?.documents.find(row => row.id === selectedId)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const result = await api.get<Queue>(inbox)
        if (active) setQueue(result)
      } catch (error) {
        if (active) setMessage(requestMessage(error, 'Could not refresh the document queue.'))
      } finally {
        if (active) timer = setTimeout(poll, 2500)
      }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [refresh])

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!files.length || progress) return
    const form = event.currentTarget
    const failed: string[] = []
    const retry: File[] = []
    setMessage('')
    setSuccess(undefined)
    setProgress('Starting upload…')
    for (const [index, file] of files.entries()) {
      const label = 'File ' + (index + 1) + ' of ' + files.length
      setProgress(label)
      try {
        await uploadDocument(inbox, file, category, AbortSignal.timeout(120000),
          percent => setProgress(label + ' · ' + percent + '%'))
      } catch (error) {
        failed.push(file.name + ' · ' + requestMessage(error, 'Upload failed.'))
        retry.push(file)
      }
    }
    form.reset()
    setFiles(retry)
    setProgress('')
    setMessage(failed.join('\n'))
    setRefresh(value => value + 1)
  }

  return <>
    <div className="page-heading">
      <h1>Document queue</h1>
      <a href="#registrations">Back to student registrations</a>
    </div>
    <section className="panel inbox-panel" aria-labelledby="queue-upload">
      <h2 id="queue-upload">Upload supporting documents</h2>
      <p>Choose files in the same category. Text extraction starts after upload.</p>
      <form className="import-workspace" onSubmit={upload}>
        <label>Document category
          <select value={category} onChange={event => setCategory(event.target.value)} required disabled={!!progress}>
            <option value="">Choose a category</option>
            {queue?.categories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label>Files (PDF, JPG or PNG, up to 10 MB each)
          <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png" disabled={!!progress}
            onChange={event => setFiles(Array.from(event.target.files ?? []))} />
        </label>
        <div><Button variant="primary" type="submit" busy={!!progress} disabled={!category || !files.length}>
          Upload {files.length || ''} {files.length === 1 ? 'file' : 'files'}
        </Button></div>
        {progress && <p role="status">{progress}</p>}
      </form>
      {message && <div className="inbox-feedback"><Alert>{message}</Alert></div>}
      {success && <Alert tone="success">Document assigned to {success.studentFullName}.{' '}
        <a href={'#registrations/' + success.id}>Open registration</a>
      </Alert>}
    </section>
    <section className="panel inbox-panel" aria-labelledby="queue-unassigned">
      <h2 id="queue-unassigned">Unassigned documents</h2>
      {!queue ? <p role="status">Loading queue…</p> : !queue.documents.length ? <p>No documents waiting for assignment.</p> :
        <ul className="inbox-list">
          {queue.documents.map(row => <li key={row.id}>
            <div><strong>{row.originalName}</strong>
              <p>{row.categoryLabel} · {row.status === 'Completed' ? 'Ready to review' : row.status}</p>
              {row.error && <small>{row.error}</small>}
            </div>
            <Button aria-haspopup="dialog" onClick={() => setSelectedId(row.id)}>Review file</Button>
          </li>)}
        </ul>}
    </section>
    {selected && <ReviewDocument key={selected.id} item={selected} close={() => setSelectedId('')}
      updated={record => {
        setSelectedId('')
        setSuccess(record)
        setRefresh(value => value + 1)
      }} />}
  </>
}

function ReviewDocument({ item, close, updated }: {
  item: Queued; close: () => void; updated: (record?: RecordOption) => void
}) {
  const [matches, setMatches] = useState<Matches>()
  const [record, setRecord] = useState<RecordOption>()
  const [results, setResults] = useState<RecordOption[]>()
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)
  const path = inbox + '/' + item.id
  const ready = ['Completed', 'Failed'].includes(item.status)

  useEffect(() => {
    if (item.status !== 'Completed') return
    let active = true
    api.get<Matches>(path + '/matches').then(data => {
      if (active) setMatches(data)
    }).catch(failure => {
      if (active) setError(requestMessage(failure, 'Could not load match suggestions.'))
    })
    return () => { active = false }
  }, [item.status, path])

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const page = await api.get<{ items: (RecordOption & { status: string })[] }>(
        '/registrations/workspace?q=' + encodeURIComponent(query.trim()))
      setResults(page.items.filter(option => option.status !== 'Approved'))
    } catch (failure) {
      setError(requestMessage(failure, 'Search failed. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function change(action: 'assign' | 'remove' | 'retry') {
    setBusy(true)
    setError('')
    try {
      if (action === 'remove') await api.remove(path)
      else await api.post(path + '/' + action, action === 'assign' ? { registrationId: record?.id } : {})
      updated(action === 'assign' ? record : undefined)
    } catch (failure) {
      setError(requestMessage(failure, 'Could not confirm the change. Refresh the queue before retrying.'))
    } finally {
      setBusy(false)
    }
  }

  function option(value: RecordOption) {
    return <label>
      <input type="radio" name="target" checked={record?.id === value.id}
        disabled={busy} onChange={() => setRecord(value)} />
      {value.studentFullName} · {value.schoolName} · {value.academicYear}
      {value.studentId && ' · ID ' + value.studentId}
    </label>
  }

  return <Dialog title={item.originalName} onDismiss={close} busy={busy} description={item.categoryLabel}>
    <div className="inbox-review">
      <ButtonLink href={'/api' + path + '/preview'} target="_blank" rel="noopener noreferrer">Open original file</ButtonLink>
      {error && <Alert>{error}</Alert>}
      {!ready && <p role="status">Extraction status · {item.status}</p>}
      {item.status === 'Failed' && <Alert>{item.error || 'Extraction failed.'}{' '}
        <Button onClick={() => void change('retry')} disabled={busy}>Retry extraction</Button>
      </Alert>}
      {item.status === 'Completed' && !matches && !error && <p role="status">Finding possible registrations…</p>}
      {matches && <>
        <h3>Extracted evidence</h3>
        <dl className="record-data">
          <dt>Student ID</dt><dd>{matches.studentIds.join(', ') || 'Unavailable'}</dd>
          <dt>SEE symbol number</dt><dd>{matches.symbols.join(', ') || 'Unavailable'}</dd>
          <dt>Student name</dt><dd>{matches.names.map(value => value.value + ' (p. ' + value.page + ')').join(', ') || 'Unavailable'}</dd>
          <dt>Birth date</dt><dd>{matches.dates.map(value => [value.value, value.calendar].filter(Boolean).join(' ')).join(', ') || 'Unavailable'}</dd>
        </dl>
        {matches.vision && matches.vision.state !== 'Unavailable' && <p>{matches.vision.note}</p>}
        {!!matches.evidence.length && <ul className="inbox-list">
          {matches.evidence.map((value, index) => <li key={index}>
            <div><strong>{fieldLabels[value.field]} / {value.value}</strong>
              <p>Page {value.page} / {extractionLabel(value)}</p></div>
          </li>)}
        </ul>}
        {matches.extractionConcerns.map(({ field, reason }, index) =>
          <Alert key={index} tone="warning">{fieldLabels[field]} / {reason}</Alert>)}
        <h3>Match suggestions</h3>
        <p>{matches.recommendation ? 'Check the recommended registration against the original file.' :
          matches.count ? 'No single match has enough evidence. Compare the original file before assigning.' :
            'No candidates found. Search for the registration after reviewing the original file.'}</p>
        {matches.count > matches.options.length && <p>Showing {matches.options.length} of {matches.count} candidates.</p>}
        {!results && <ul className="inbox-list">
          {matches.options.map(value => <li key={value.id}>
            <div>{option(value)}
              <p>{value.id === matches.recommendation && 'Recommended · '}{value.reasons.join(' · ')}</p>
              {!!value.conflicts.length && <p><strong>Conflict</strong> · {value.conflicts.join(' · ')}</p>}
            </div>
          </li>)}
        </ul>}
      </>}
      {ready && <form onSubmit={search}>
        <label htmlFor="queue-search">Find a registration by student ID, name or school</label>
        <div className="registration-actions">
          <input id="queue-search" value={query} onChange={event => setQuery(event.target.value)} maxLength={160} required />
          <Button type="submit" disabled={busy}>Search</Button>
        </div>
      </form>}
      {results && <div>
        <p>{results.length ? 'Search results' : 'No eligible registrations in these results. Try a more specific search.'}</p>
        {results.map(value => <div key={value.id}>{option(value)}</div>)}
        <Button onClick={() => setResults(undefined)}>Clear search results</Button>
      </div>}
      {record && <p><strong>Selected registration</strong> · {record.studentFullName} · {record.schoolName} · {record.studentId || record.academicYear}</p>}
      {removing && <Alert>Remove this file from the queue? You can upload it again later.</Alert>}
      <div className="ui-dialog-actions">
        <Button disabled={busy} onClick={close}>Close</Button>
        <Button variant="danger" disabled={busy} onClick={() => removing ? void change('remove') : setRemoving(true)}>
          {removing ? 'Confirm removal' : 'Remove file'}
        </Button>
        <Button variant="primary" disabled={busy || !record || !ready || removing} onClick={() => void change('assign')}>Confirm assignment</Button>
      </div>
    </div>
  </Dialog>
}
