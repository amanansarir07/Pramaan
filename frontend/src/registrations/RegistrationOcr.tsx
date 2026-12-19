import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from '../lib/api'
import { documentError } from './documentUploads'
import './ocr.css'

const fields = [
  { name: 'studentName', label: 'Student name' },
  { name: 'dateOfBirth', label: 'Date of birth' },
  { name: 'guardianNames', label: 'Parent or guardian names' },
  { name: 'schoolName', label: 'School name' },
  { name: 'referenceNumber', label: 'Document reference number' },
] as const

type Field = (typeof fields)[number]['name']
type Calendar = 'BS' | 'AD' | 'Unknown'
type ReviewFields = Record<Field, string> & { dateCalendar: Calendar }
type Candidate = { value: string; page: number; calendar?: Calendar }
type Review = { revision: number; fields: ReviewFields; reviewedAt: string }

interface Extraction {
  originalName: string
  mediaType: string
  status: 'Pending' | 'Processing' | 'Completed' | 'Failed'
  originalText: string | null
  pages: { page: number; source: string; confidence: number | null }[]
  candidates: Partial<Record<Field, Candidate[]>>
  error: string | null
  reviewEnabled: boolean
  review: Review | null
}

const calendarNames = { BS: 'Bikram Sambat (B.S.)', AD: 'Gregorian (A.D.)', Unknown: 'Calendar unknown' }

function DocumentPreview({ url, mediaType, name }: { url: string; mediaType: string; name: string }) {
  const pdf = mediaType === 'application/pdf'
  const [preview, setPreview] = useState<{ url: string } | 'error'>()

  useEffect(() => {
    if (!pdf) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    void fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) })
      .then((response) => {
        if (!response.ok || response.headers.get('content-type') !== 'application/pdf') throw new Error()
        return response.blob()
      })
      .then((blob) => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setPreview({ url: objectUrl })
      })
      .catch(() => { if (!controller.signal.aborted) setPreview('error') })

    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [pdf, url])

  return (
    <section className="panel ocr-preview" aria-labelledby="ocr-preview-title">
      <div className="ocr-panel-heading">
        <h2 id="ocr-preview-title">Document preview</h2>
        <a className="registration-back-link" href={url} target="_blank" rel="noopener noreferrer">Open original</a>
      </div>
      <div className="ocr-preview-frame">
        {preview === 'error' ? <p role="alert">Could not load the preview. Try opening the original.</p>
          : !pdf ? <img src={url} alt={name} onError={() => setPreview('error')} />
            : preview ? <iframe title={`PDF preview of ${name}`} src={preview.url} />
              : <p role="status">Loading preview…</p>}
      </div>
    </section>
  )
}

function CandidateFields({ candidates }: { candidates: Extraction['candidates'] }) {
  return (
    <dl className="ocr-fields">
      {fields.map(({ name, label }) => (
        <div key={name}>
          <dt>{label}</dt>
          <dd>
            {candidates[name]?.length ? candidates[name].map((candidate) => (
              <span className="ocr-candidate" key={`${candidate.value}-${candidate.calendar ?? ''}`}>
                {candidate.value}
                <small>Page {candidate.page}{candidate.calendar ? ` · ${calendarNames[candidate.calendar]}` : ''}</small>
              </span>
            )) : <span className="muted">No candidate found</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function CorrectionForm({
  result, path, onSaved, onCancel,
}: {
  result: Extraction
  path: string
  onSaved: (review: Review) => void
  onCancel: () => void
}) {
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')
  const dateCandidate = result.candidates.dateOfBirth
  const dateCalendar = result.review?.fields.dateCalendar
    ?? (dateCandidate?.length === 1 ? dateCandidate[0].calendar : undefined) ?? 'Unknown'

  function initialValue(name: Field) {
    if (result.review) return result.review.fields[name]
    const candidates = result.candidates[name] ?? []
    if (name === 'guardianNames') {
      const names = candidates.map(({ value }) => value).join('\n')
      return names.length <= 500 ? names : ''
    }
    return candidates.length === 1 ? candidates[0].value : ''
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const key = String(data.get('reviewerKey') ?? '').trim()
    const values = Object.fromEntries(fields.map(({ name }) => [name, String(data.get(name) ?? '')]))
    setProblem('')
    setSaving(true)
    try {
      const review = await api.put<Review>(`${path}/review`, {
        baseRevision: result.review?.revision ?? 0,
        fields: { ...values, dateCalendar: data.get('dateCalendar') },
      }, { Authorization: `Bearer ${key}` })
      onSaved(review)
    } catch (error) {
      setProblem(documentError(error, 'Could not save corrections. Try again.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="ocr-correction-form" aria-label="Correct extracted fields" onSubmit={submit}>
      {problem && <p className="documents-error" role="alert">{problem}</p>}
      <fieldset disabled={saving} className="ocr-edit-fields">
        {fields.map(({ name, label }) => (
          <div key={name} className="registration-field ocr-edit-field">
            <label htmlFor={`ocr-${name}`}>{label}</label>
            {name === 'guardianNames'
              ? <textarea name={name} id={`ocr-${name}`} rows={2} maxLength={500} defaultValue={initialValue(name)} />
              : <input name={name} id={`ocr-${name}`} maxLength={500} defaultValue={initialValue(name)} />}
            {name === 'dateOfBirth' && (
              <>
                <label htmlFor="ocr-calendar">Date calendar</label>
                <select id="ocr-calendar" name="dateCalendar" defaultValue={dateCalendar}>
                  {Object.entries(calendarNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </>
            )}
          </div>
        ))}
        <div className="registration-field ocr-edit-field">
          <label htmlFor="ocr-reviewer-key">Reviewer access key</label>
          <input id="ocr-reviewer-key" name="reviewerKey" type="password" autoComplete="off" required />
        </div>
        <div className="ocr-actions">
          <button className="refresh-button registration-button" type="button" onClick={onCancel}>Cancel</button>
          <button className="registration-button registration-primary" type="submit">
            {saving ? 'Saving…' : 'Save corrections'}
          </button>
        </div>
      </fieldset>
    </form>
  )
}

export default function RegistrationOcr({ registrationId, documentId }: { registrationId: string; documentId: string }) {
  const documentPath = `/registrations/${encodeURIComponent(registrationId)}/documents/${encodeURIComponent(documentId)}`
  const ocrPath = `${documentPath}/ocr`
  const heading = useRef<HTMLHeadingElement>(null)
  const [result, setResult] = useState<Extraction>()
  const [requestCount, setRequestCount] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [retrying, setRetrying] = useState(false)
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => { heading.current?.focus() }, [])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function check() {
      try {
        const next = await api.get<Extraction>(ocrPath)
        if (!active) return
        setLoadError('')
        setResult(next)
        if (next.status === 'Pending' || next.status === 'Processing') timer = setTimeout(() => void check(), 1200)
      } catch (error) {
        if (active) setLoadError(documentError(error, 'Could not load the extraction.'))
      }
    }
    void check()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [ocrPath, requestCount])

  async function retry() {
    setRetrying(true)
    setActionError('')
    try {
      await api.post(`${ocrPath}/retry`, {})
      setRequestCount((current) => current + 1)
    } catch (error) {
      setActionError(documentError(error, 'Could not retry extraction.'))
    } finally {
      setRetrying(false)
    }
  }

  return (
    <>
      <a className="registration-back-link" href={`#registrations/${registrationId}`}>Back to registration</a>
      <div className="page-heading registration-page-heading">
        <div>
          <h1 tabIndex={-1} ref={heading}>Review extracted text</h1>
          {result && <p className="ocr-filename">{result.originalName}</p>}
        </div>
      </div>
      {loadError && (
        <div className="panel ocr-load-error">
          <p role="alert">{loadError}</p>
          <button className="refresh-button registration-button" onClick={() => {
            setLoadError('')
            setRequestCount((current) => current + 1)
          }}>Reload extraction</button>
        </div>
      )}
      {!result && !loadError && <p role="status" className="muted">Loading extraction…</p>}
      {result && (
        <div className="ocr-layout">
          <DocumentPreview url={`/api${documentPath}/preview`} mediaType={result.mediaType} name={result.originalName} />
          <section className="panel ocr-result" aria-labelledby="ocr-result-title">
            <div className="ocr-panel-heading">
              <h2 id="ocr-result-title">Text extraction</h2>
              <span className="registration-status" data-status={result.status} role="status">{result.status}</span>
            </div>
            {result.status === 'Pending' && <p className="muted">This document is queued for extraction.</p>}
            {result.status === 'Processing' && <p className="muted">Reading the document with local OCR.</p>}
            {result.status === 'Failed' && (
              <div className="ocr-load-error">
                <p className="documents-error" role="alert">{actionError || result.error || 'Extraction failed.'}</p>
                <button className="refresh-button registration-button" disabled={retrying} onClick={() => void retry()}>Retry extraction</button>
              </div>
            )}
            {result.status === 'Completed' && (
              <>
                <p className="muted">Compare candidates with the source document before recording corrections.</p>
                <h3>Extracted candidates</h3>
                <CandidateFields candidates={result.candidates} />
                <details className="ocr-original">
                  <summary>Original extracted text</summary>
                  <ul className="ocr-page-sources" aria-label="Extraction by page">
                    {result.pages.map(({ page, source, confidence }) => (
                      <li key={page}>
                        Page {page} · {source}{confidence === null ? ' · No confidence score' : ` · ${Math.round(confidence)}% OCR confidence`}
                      </li>
                    ))}
                  </ul>
                  {result.originalText?.trim() ? <pre>{result.originalText}</pre> : <p className="muted">No readable text was extracted.</p>}
                </details>
                <div className="ocr-review">
                  <div className="ocr-panel-heading">
                    <h3>Reviewer corrections</h3>
                    {result.reviewEnabled && !editing && (
                      <button className="refresh-button registration-button" onClick={() => { setSaved(false); setEditing(true) }}>
                        Correct fields
                      </button>
                    )}
                  </div>
                  {saved && <p className="registration-success" role="status">Corrections saved.</p>}
                  {!result.reviewEnabled && <p className="muted">Reviewer access is not configured.</p>}
                  {editing ? (
                    <CorrectionForm result={result} path={ocrPath} onCancel={() => setEditing(false)} onSaved={(review) => {
                      setResult({ ...result, review })
                      setEditing(false)
                      setSaved(true)
                    }} />
                  ) : result.review ? (
                    <dl className="ocr-fields">
                      {fields.map(({ name, label }) => (
                        <div key={name}>
                          <dt>{label}</dt>
                          <dd>
                            {result.review?.fields[name] || 'Not recorded'}
                            {name === 'dateOfBirth' && result.review?.fields[name] && (
                              <small>{calendarNames[result.review.fields.dateCalendar]}</small>
                            )}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : result.reviewEnabled ? <p className="muted">No corrections have been saved.</p> : null}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </>
  )
}
