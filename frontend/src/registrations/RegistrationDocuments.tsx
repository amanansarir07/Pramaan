import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react'
import { api } from '../lib/api'
import { useApiQuery } from '../lib/useApiQuery'
import { documentError, uploadDocument, type DocumentCollection, type RegistrationDocument } from './documentUploads'
import './documents.css'

interface QueuedFile {
  id: number
  file: File
  error?: string
}

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${Number((bytes / (1024 * 1024)).toFixed(1))} MB`
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export default function RegistrationDocuments({ registrationId }: { registrationId: string }) {
  const path = `/registrations/${encodeURIComponent(registrationId)}/documents`
  const { query, reload } = useApiQuery<DocumentCollection>(path)
  const heading = useRef<HTMLHeadingElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const category = useRef<HTMLSelectElement>(null)
  const nextFileId = useRef(0)
  const upload = useRef<AbortController | null>(null)
  const [categoryId, setCategoryId] = useState('')
  const [queue, setQueue] = useState<QueuedFile[]>([])
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState<{ id: number; percent: number }>()
  const [deletingId, setDeletingId] = useState<string>()
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const locked = Boolean(progress || deletingId)

  useEffect(() => () => upload.current?.abort(), [])

  function addFiles(files: FileList | File[]) {
    if (locked || query.status !== 'ready') return
    const accepted: QueuedFile[] = []
    const errors: string[] = []
    for (const file of Array.from(files)) {
      if (!/\.(pdf|jpe?g|png)$/i.test(file.name)) {
        errors.push(`${file.name}: choose PDF, JPG, JPEG, or PNG.`)
      } else if (file.size === 0 || file.size > query.data.maxBytes) {
        errors.push(`${file.name}: choose a non-empty file up to ${fileSize(query.data.maxBytes)}.`)
      } else {
        accepted.push({ file, id: nextFileId.current++ })
      }
    }
    setQueue((current) => [...current, ...accepted])
    setNotice('')
    setProblem(errors.join(' '))
  }

  function dropFiles(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    addFiles(event.dataTransfer.files)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (upload.current || deletingId || !queue.length) return
    if (!categoryId) {
      setProblem('Choose a document category before uploading.')
      category.current?.focus()
      return
    }

    const controller = new AbortController()
    upload.current = controller
    setProblem('')
    setNotice('')
    let saved = 0
    let failed = 0
    for (const item of queue) {
      if (controller.signal.aborted) return
      setProgress({ id: item.id, percent: 0 })
      try {
        await uploadDocument(path, item.file, categoryId, controller.signal, (percent) => {
          setProgress({ id: item.id, percent })
        })
        saved += 1
        setQueue((current) => current.filter(({ id }) => id !== item.id))
      } catch (error) {
        if (controller.signal.aborted) return
        const message = documentError(error, 'Could not confirm this upload. Check the document list before retrying.')
        failed += 1
        setQueue((current) => current.map((entry) => entry.id === item.id ? { ...entry, error: message } : entry))
      }
    }

    upload.current = null
    setProgress(undefined)
    if (saved) setNotice(`${saved} ${saved === 1 ? 'document uploaded' : 'documents uploaded'}.`)
    if (failed) setProblem('Review the file errors before retrying.')
    reload()
  }

  async function deleteDocument(document: RegistrationDocument) {
    if (locked || !window.confirm(`Delete "${document.originalName}" from this registration?`)) return
    setDeletingId(document.id)
    setNotice('')
    setProblem('')
    try {
      await api.remove(`${path}/${encodeURIComponent(document.id)}`)
      setNotice(`Deleted ${document.originalName}.`)
      heading.current?.focus()
      reload()
    } catch (error) {
      setProblem(documentError(error, 'Could not delete the document. Try again.'))
    } finally {
      setDeletingId(undefined)
    }
  }

  return (
    <section className="panel documents-panel" aria-labelledby="supporting-documents">
      <div className="documents-heading">
        <h2 id="supporting-documents" tabIndex={-1} ref={heading}>Supporting documents</h2>
        <p className="muted">Document categories are provisional for the Catalyst MVP.</p>
      </div>

      {notice && <p className="registration-success" role="status">{notice}</p>}
      {problem && <p className="documents-error" role="alert">{problem}</p>}
      {query.status === 'loading' && <p className="muted" role="status">Loading documents…</p>}
      {query.status === 'error' && (
        <div className="documents-load-error">
          <p role="alert">Could not load the documents for this registration.</p>
          <button className="refresh-button registration-button" onClick={reload}>Try again</button>
        </div>
      )}
      {query.status === 'ready' && (
        <>
          <form className="documents-form" onSubmit={submit} aria-label="Upload supporting documents">
            <div className="registration-field documents-category">
              <label htmlFor="document-category">Document category</label>
              <select
                id="document-category"
                value={categoryId}
                onChange={(event) => setCategoryId(event.target.value)}
                ref={category}
                disabled={locked}
                aria-required="true"
              >
                <option value="">Select a category</option>
                {query.data.categories.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </div>

            <div
              className="documents-dropzone"
              data-dragging={dragging}
              onDragOver={(event) => {
                event.preventDefault()
                if (!locked && event.dataTransfer.types.includes('Files')) setDragging(true)
              }}
              onDragLeave={(event) => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                  setDragging(false)
                }
              }}
              onDrop={dropFiles}
            >
              <div>
                <p>Drag files here</p>
                <p id="document-formats" className="documents-secondary">
                  PDF, JPG, JPEG, or PNG · Up to {fileSize(query.data.maxBytes)} per file
                </p>
              </div>
              <input
                ref={picker}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                multiple
                hidden
                disabled={locked}
                onChange={(event) => {
                  if (event.currentTarget.files) addFiles(event.currentTarget.files)
                  event.currentTarget.value = ''
                }}
              />
              <button
                className="refresh-button registration-button"
                type="button"
                aria-describedby="document-formats"
                disabled={locked}
                onClick={() => picker.current?.click()}
              >
                Choose files
              </button>
            </div>

            {queue.length > 0 && (
              <ul className="documents-queue" aria-label="Selected files">
                {queue.map(({ id, file, error }) => (
                  <li key={id}>
                    <div className="documents-file-text">
                      <span className="documents-file-name">{file.name}</span>
                      <span className="documents-secondary">{fileSize(file.size)}</span>
                      {progress?.id === id && (
                        <div className="documents-progress">
                          <progress aria-label={`Uploading ${file.name}`} value={progress.percent} max={100} />
                          <span>{progress.percent === 100 ? 'Saving…' : `${progress.percent}%`}</span>
                        </div>
                      )}
                      {error && progress?.id !== id && <span className="documents-file-error">{error}</span>}
                    </div>
                    <button
                      className="documents-action"
                      type="button"
                      aria-label={`Remove ${file.name} from the upload queue`}
                      disabled={locked}
                      onClick={() => setQueue((current) => current.filter((item) => item.id !== id))}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="documents-upload-actions">
              <button className="registration-button registration-primary" type="submit" disabled={locked || !queue.length}>
                {progress ? 'Uploading…' : queue.length ? `Upload ${queue.length} ${queue.length === 1 ? 'file' : 'files'}` : 'Upload files'}
              </button>
            </div>
          </form>

          <div className="documents-library">
            <h3>Uploaded documents</h3>
            {query.data.documents.length === 0 ? (
              <p className="muted">No documents uploaded yet.</p>
            ) : (
              <ul aria-label="Uploaded documents">
                {query.data.documents.map((document) => (
                  <li className="documents-record" key={document.id}>
                    <div className="documents-file-text">
                      <span className="documents-file-name">{document.originalName}</span>
                      <span className="documents-secondary">
                        {document.categoryLabel} · {fileSize(document.sizeBytes)} · {dateFormat.format(new Date(document.uploadedAt))}
                      </span>
                    </div>
                    <div className="documents-record-actions">
                      <a
                        className="documents-action"
                        href={`#registrations/${registrationId}/documents/${document.id}/ocr`}
                        aria-label={`Review extracted text for ${document.originalName}`}
                      >Review text</a>
                      <a
                        className="documents-action"
                        href={`/api${path}/${encodeURIComponent(document.id)}/preview`}
                        aria-label={`Preview ${document.originalName} (opens in a new tab)`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >Preview</a>
                      <button
                        className="documents-action documents-delete"
                        type="button"
                        aria-label={`Delete ${document.originalName}`}
                        onClick={() => void deleteDocument(document)}
                        disabled={locked}
                      >{deletingId === document.id ? 'Deleting…' : 'Delete'}</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  )
}
