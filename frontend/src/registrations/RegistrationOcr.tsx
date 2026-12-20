import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button, ButtonLink } from '../components/Button'
import { Field } from '../components/Field'
import { Alert, LoadingState, LoadError, StatusBadge } from '../components/Feedback'
import { api } from '../lib/api'
import { extractionLabel } from './verificationLabels'
import { documentError } from './documentUploads'
import './ocr.css'

const fields = [
  { name: 'studentName', label: 'Student name' },
  { name: 'dateOfBirth', label: 'Date of birth' },
  { name: 'guardianNames', label: 'Parent or guardian names' },
  { name: 'schoolName', label: 'School name' },
  { name: 'referenceNumber', label: 'Document reference number' },
  { name: 'studentNameNepali', label: 'Student name in Nepali' },
  { name: 'symbolNumber', label: 'SEE symbol number' },
  { name: 'registrationNumber', label: 'Registration number' },
] as const

type Field = (typeof fields)[number]['name']
type Calendar = 'BS' | 'AD' | 'Unknown'
type ReviewFields = Record<Field, string> & { dateCalendar: Calendar }
type Candidate = { value: string; page: number; calendar?: Calendar; source?: string; confidence?: number; quote?: string }
type Review = { revision: number; fields: ReviewFields; reviewedAt: string }

type ImageCandidate = { field: Field; value: string; quote: string; region: 'top' | 'middle' | 'bottom' }

function ImageTrial({ path }: { path: string }) {
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [candidates, setCandidates] = useState<ImageCandidate[]>()

  async function readImage() {
    setBusy(true)
    setError('')
    setCandidates(undefined)
    try {
      const result = await api.post<{ candidates: ImageCandidate[] }>(path + '/vision', { synthetic: true },
        { signal: AbortSignal.timeout(22000) })
      setCandidates(result.candidates)
    } catch (failure) {
      setError(documentError(failure, 'Image reading is unavailable. Continue with the original document and local OCR.'))
    } finally {
      setBusy(false)
    }
  }

  return <section aria-labelledby="vision-trial">
    <h3 id="vision-trial">Synthetic image trial</h3>
    <p>The configured provider receives this image. Compare every candidate with the original before recording a correction.</p>
    <label><input type="checkbox" checked={confirmed} disabled={busy}
      onChange={event => setConfirmed(event.target.checked)} /> This image contains fictional information only</label>
    <div className="registration-actions"><Button busy={busy} disabled={!confirmed} onClick={() => void readImage()}>Read image with AI</Button></div>
    {error && <Alert>{error}</Alert>}
    {candidates && (candidates.length ? <dl className="ocr-fields">{candidates.map((candidate, index) => <div key={index}>
      <dt>{fields.find(({ name }) => name === candidate.field)?.label}</dt>
      <dd>{candidate.value}<small>Page 1 ? {candidate.region} ? Provider quote: {candidate.quote}</small></dd>
    </div>)}</dl> : <p>The provider returned no readable fields.</p>)}
  </section>
}

interface Extraction {
  originalName: string
  mediaType: string
  status: 'Pending' | 'Processing' | 'Completed' | 'Failed'
  originalText: string | null
  pages: { page: number; source: string; confidence: number | null; mixed?: boolean }[]
  candidates: Partial<Record<Field, Candidate[]>>
  error: string | null
  reviewEnabled: boolean
  visionAvailable?: boolean
  vision?: { state: string; note: string } | null
  readOnly: boolean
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
        <ButtonLink href={url} target="_blank" rel="noopener noreferrer" aria-label="Open original document in a new tab">Open original</ButtonLink>
      </div>
      <div className="ocr-preview-frame">
        {preview === 'error' ? <Alert>Could not display this preview. Use Open original to view the file in a new tab.</Alert>
          : !pdf ? <img src={url} alt={name} onError={() => setPreview('error')} />
            : preview ? <iframe title={`PDF preview of ${name}`} src={preview.url} />
              : <LoadingState>Loading document preview…</LoadingState>}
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
            {candidates[name]?.length ? candidates[name].map((candidate, index) => (
              <span className="ocr-candidate" key={index}>
                {candidate.value}
                <small>{['Page ' + candidate.page, extractionLabel(candidate),
                  candidate.calendar && calendarNames[candidate.calendar], candidate.quote && 'Quoted by vision: ' + candidate.quote]
                  .filter(Boolean).join(' / ')}</small>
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
  const firstField = useRef<HTMLInputElement>(null)
  useEffect(() => { firstField.current?.focus() }, [])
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
    const values = Object.fromEntries(fields.map(({ name }) => [name, String(data.get(name) ?? '')]))
    setProblem('')
    setSaving(true)
    try {
      const review = await api.put<Review>(`${path}/review`, {
        baseRevision: result.review?.revision ?? 0,
        fields: { ...values, dateCalendar: data.get('dateCalendar') },
      })
      onSaved(review)
    } catch (error) {
      setProblem(documentError(error, 'Could not save corrections. Try again.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="ocr-correction-form" aria-label="Correct extracted fields" onSubmit={submit}>
      {problem && <Alert>{problem}</Alert>}
      <fieldset disabled={saving} className="ocr-edit-fields">
        {fields.map(({ name, label }) => (
          <div key={name} className="registration-field ocr-edit-field">
            <Field htmlFor={`ocr-${name}`} label={label}>
              {name === 'guardianNames'
                ? <textarea name={name} id={`ocr-${name}`} rows={2} maxLength={500} defaultValue={initialValue(name)} />
                : <input name={name} id={`ocr-${name}`} ref={name === 'studentName' ? firstField : undefined}
                    maxLength={500} defaultValue={initialValue(name)} />}
            </Field>
            {name === 'dateOfBirth' && (
              <Field htmlFor="ocr-calendar" label="Date calendar" hint="Select the calendar shown on the document.">
                <select id="ocr-calendar" name="dateCalendar" defaultValue={dateCalendar} aria-describedby="ocr-calendar-hint">
                  {Object.entries(calendarNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
            )}
          </div>
        ))}
        <div className="ocr-actions">
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" type="submit" busy={saving}>
            {saving ? 'Saving…' : 'Save corrections'}
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

export default function RegistrationOcr({ registrationId, documentId }: { registrationId: string; documentId: string }) {
  const documentPath = `/registrations/${encodeURIComponent(registrationId)}/documents/${encodeURIComponent(documentId)}`
  const ocrPath = `${documentPath}/ocr`
  const heading = useRef<HTMLHeadingElement>(null)
  const correctFields = useRef<HTMLButtonElement>(null)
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

  function closeCorrection() {
    setEditing(false)
    requestAnimationFrame(() => correctFields.current?.focus())
  }

  return (
    <>
      <nav className="record-breadcrumb" aria-label="Breadcrumb">
        <a href={`#registrations/${registrationId}`}>Student record</a><span aria-hidden="true">/</span>
        <span aria-current="page">Document extraction</span>
      </nav>
      <div className="page-heading registration-page-heading">
        <div>
          <h1 tabIndex={-1} ref={heading}>Document extraction</h1>
          {result && <p className="ocr-filename">{result.originalName}</p>}
        </div>
      </div>
      {loadError && <LoadError message={loadError} onRetry={() => {
            setLoadError('')
            setRequestCount((current) => current + 1)
          }} />}
      {!result && !loadError && <LoadingState>Loading extraction results…</LoadingState>}
      {result && (
        <div className="ocr-layout">
          <DocumentPreview url={`/api${documentPath}/preview`} mediaType={result.mediaType} name={result.originalName} />
          <section className="panel ocr-result" aria-labelledby="ocr-result-title">
            <div className="ocr-panel-heading">
              <h2 id="ocr-result-title">Extracted fields</h2>
              <StatusBadge value={result.status} announce />
            </div>
            {result.status === 'Pending' && <p className="muted">This document is queued for extraction.</p>}
            {result.status === 'Processing' && <LoadingState>Reading document text…</LoadingState>}
            {result.status === 'Failed' && (
              <div className="ocr-load-error">
                <Alert>{actionError || result.error || 'Could not read this file. Check the original, then retry extraction.'}</Alert>
                {!result.readOnly && <Button onClick={() => void retry()} busy={retrying}>Retry extraction</Button>}
              </div>
            )}
            {result.vision && result.vision.state !== 'Unavailable' && <p className="muted">{result.vision.note}</p>}
            {result.visionAvailable && result.reviewEnabled && <ImageTrial path={ocrPath} />}
            {result.status === 'Completed' && (
              <>
                <p className="muted">Compare these values with the document before saving corrections.</p>
                <CandidateFields candidates={result.candidates} />
                <details className="ocr-original">
                  <summary>Original extracted text</summary>
                  <ul className="ocr-page-sources" aria-label="Extraction by page">
                    {result.pages.map(({ page, source, confidence, mixed }) => (
                      <li key={page}>
                        Page {page} · {mixed ? 'Embedded PDF text and OCR' : source}{confidence === null ? ' · No confidence score' : ` · ${Math.round(confidence)}% page OCR confidence`}
                      </li>
                    ))}
                  </ul>
                  {result.originalText?.trim() ? <pre>{result.originalText}</pre> : <p className="muted">No readable text was extracted.</p>}
                </details>
                <div className="ocr-review">
                  <div className="ocr-panel-heading">
                    <h3>Reviewer corrections</h3>
                    {result.reviewEnabled && !editing && (
                      <Button ref={correctFields} onClick={() => { setSaved(false); setEditing(true) }}>
                        Correct fields
                      </Button>
                    )}
                  </div>
                  {saved && <Alert tone="success">Corrections saved.</Alert>}
                  {!result.reviewEnabled && <p className="muted">
                    {result.readOnly ? 'Extracted fields are read-only after approval.' : 'Reviewers can record corrections.'}
                  </p>}
                  {editing ? (
                    <CorrectionForm result={result} path={ocrPath} onCancel={closeCorrection} onSaved={(review) => {
                      setResult({ ...result, review })
                      closeCorrection()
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
