import { useState } from 'react'
import Dialog from '../components/Dialog'
import { Button } from '../components/Button'
import { Alert } from '../components/Feedback'
import { api, requestMessage } from '../lib/api'
import { registrationFields, requiredField, type RegistrationInput } from './registrations'

type Row = { row: number; input: RegistrationInput; errors: string[] }
type Inspection = { sheets: string[]; headers: string[]; warning?: string }
type Mapping = Record<string, number>
export type Class10Counts = { matched: number; flagged: number; unavailable: number }

export default function ImportStudents({ close, saved }: { close: () => void; saved: (result: { count: number; class10?: Class10Counts }) => void }) {
  const [file, setFile] = useState<File>()
  const [sheet, setSheet] = useState('')
  const [header, setHeader] = useState(1)
  const [info, setInfo] = useState<Inspection>()
  const [mapping, setMapping] = useState<Mapping>({})
  const [rows, setRows] = useState<Row[]>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const invalid = rows?.filter(row => row.errors.length).length ?? 0

  async function processFile(action: 'inspect' | 'preview' | 'save', workbook = file, tab = sheet, line = header) {
    if (!workbook || busy) return
    setBusy(true)
    setMessage('')
    setRows(undefined)
    if (action === 'inspect') setInfo(undefined)
    const body = new FormData()
    body.set('file', workbook)
    if (tab) body.set('sheet', tab)
    body.set('header', String(line))
    body.set('mapping', JSON.stringify(mapping))
    const path = '/registrations/imports/' + action
    try {
      if (action === 'inspect') {
        const result = await api.upload<Inspection>(path, body)
        setInfo(result)
        setSheet(tab || result.sheets[0])
        setMessage(result.warning ?? '')
        setMapping(Object.fromEntries(registrationFields.map(({ name, label }) =>
          [name, result.headers.findIndex(text => text.toLowerCase() === label.toLowerCase()) + 1])))
      } else {
        const result = await api.upload<{ rows: Row[] } | { count: number; class10?: Class10Counts }>(path, body)
        if ('count' in result) saved(result)
        else setRows(result.rows)
      }
    } catch (error) {
      setMessage(requestMessage(error, 'Could not confirm the import. Check the registration list before retrying.'))
    } finally {
      setBusy(false)
    }
  }

  return <Dialog title="Import student registrations" busy={busy} onDismiss={close}
    description="Use up to 500 students per sheet. Each school, academic year and student ID must be unique. Existing records stay unchanged.">
    <div className="import-workspace">
      <a href="/api/registrations/imports/template" download>Download Grade 12 Excel template</a>
      <p>Format IDs, phone numbers and dates as text. Use YYYY-MM-DD with AD or BS in the calendar column.</p>
      <fieldset disabled={busy}>
        <label>Excel workbook (.xlsx, up to 2 MB)
          <input type="file" accept=".xlsx" onChange={event => {
            const next = event.target.files?.[0]
            setFile(next)
            setHeader(1)
            setInfo(undefined)
            setRows(undefined)
            setMessage('')
            if (next) void processFile('inspect', next, '', 1)
          }} />
        </label>
        {info && <div className="registration-fields">
          <label>Worksheet<select value={sheet} onChange={e => void processFile('inspect', file, e.target.value)}>
            {info.sheets.map(name => <option key={name}>{name}</option>)}
          </select></label>
          <label>Header row<select value={header} onChange={e => {
            setHeader(Number(e.target.value))
            void processFile('inspect', file, sheet, Number(e.target.value))
          }}>
            {Array.from({ length: 20 }, (_, i) => <option key={i}>{i + 1}</option>)}
          </select></label>
        </div>}
        {!!info?.headers.length && !rows && <>
          <h3>Map columns</h3>
          <p>Required fields are marked *. Unmapped columns are skipped.</p>
          <div className="registration-fields">
            {registrationFields.map(({ name, label }) => <label key={name}>{label}{(requiredField(name) || name === 'studentId') && ' *'}
              <select value={mapping[name]} onChange={e => setMapping({ ...mapping, [name]: Number(e.target.value) })}>
                <option value={0}>Unmapped</option>
                {info.headers.map((title, i) => <option key={i} value={i + 1}>{i + 1}. {title || 'Untitled'}</option>)}
              </select>
            </label>)}
          </div>
        </>}
      </fieldset>
      {busy && <p role="status">Processing workbook…</p>}
      {message && <Alert>{message}</Alert>}
      {rows && <>
        <p role="status">{rows.length} rows checked. {invalid ? invalid + ' need attention. Correct the workbook and select it again.' : 'All rows ready to save as drafts.'}</p>
        <ol className="import-preview" aria-label="Student preview" tabIndex={0}>
          {rows.map(({ row, input, errors }) => <li key={row}>
            <strong>Row {row} · {input.studentFullName || 'Missing name'} · {input.studentId || 'Missing ID'}</strong>
            {errors.map((error, i) => <p key={i}>Error — {error}</p>)}
            <details><summary>Mapped values</summary>
              {registrationFields.map(({ name, label }) => input[name] && <p key={name}>{label} · {input[name]}</p>)}
            </details>
          </li>)}
        </ol>
      </>}
      <div className="ui-dialog-actions">
        <Button disabled={busy} onClick={close}>Cancel</Button>
        {rows && <Button onClick={() => setRows(undefined)}>Edit mapping</Button>}
        {!!info?.headers.length && <Button variant="primary" disabled={busy || invalid > 0}
          onClick={() => void processFile(rows ? 'save' : 'preview')}>
          {rows ? 'Import and verify' : 'Preview rows'}
        </Button>}
      </div>
    </div>
  </Dialog>
}
