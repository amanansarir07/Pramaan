import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import Excel from 'exceljs'
import { Router, type RequestHandler } from 'express'
import multer from 'multer'
import { comparableDate } from '../verification/dates.js'
import { ReviewConflict } from '../review/service.js'
import type { Registration } from './repository.js'
import { fields } from './router.js'
import { studentKey } from './sqlite-repository.js'
import { InvalidWorkbook, readWorkbook } from './workbooks.js'

const columns = ['studentId', 'studentFullName', 'schoolName', 'grade', 'academicYear', 'symbolNumber',
  'nepaliName', 'previousSchool', 'dateOfBirth', 'dateCalendar', 'guardianNames'] as const
type Field = (typeof columns)[number]
type Values = Record<Field, string>
type Issue = { code: string; detail: string; action: string; cell?: string; studentId?: string; expected?: string; supplied?: string }
type Approval = { registration: Registration; fields: { field: string; kind?: string; value?: string; calendar?: string }[] }
type CohortRow = {
  id: string; schoolName: string; academicYear: string; studentId: string; status: string
  batchId: string | null; version: string | null; snapshot: string | null; original: string | null
}
type Expected = { id: string; status: string; originalKey: string | null; key: string | null; values: Values; source: Record<string, string> | null; version: string | null }

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const headerName = (value: string) => value.normalize('NFKC').trim().toLowerCase()
const approvalFields = { studentName: 'studentFullName', schoolName: 'schoolName', dateOfBirth: 'dateOfBirth', guardianNames: 'guardianNames',
  studentNameNepali: 'nepaliName', symbolNumber: 'symbolNumber' } as const
const upload = multer({ defParamCharset: 'utf8', limits: { files: 1, fileSize: 2_097_152, fields: 0 } }).single('file')

function cohortKey(row: CohortRow) {
  return row.batchId ? 'batch-' + row.batchId : 'manual-' + sha256(JSON.stringify([row.schoolName, row.academicYear]))
}

function expected(row: CohortRow): Expected {
  const saved = row.snapshot ? JSON.parse(row.snapshot) as Approval : null
  const values = Object.fromEntries(columns.map(key => [key, saved?.registration[key] ?? ''])) as Values
  for (const decision of saved?.fields ?? []) {
    const key = approvalFields[decision.field as keyof typeof approvalFields]
    if (!key || decision.value === undefined) continue
    values[key] = decision.value
    if (key === 'dateOfBirth') {
      const savedCalendar = decision.kind === 'keep' && decision.value === saved?.registration.dateOfBirth
        ? saved.registration.dateCalendar : undefined
      values.dateCalendar = decision.calendar ?? savedCalendar ?? ''
    }
  }
  // OCR and review decisions sometimes carry a written calendar marker. Keep the approved date
  // spelling and digits, putting its calendar in the separate column if the date can be resolved.
  if (values.dateOfBirth) {
    const date = resolveDate(values)
    const pieces = /[0-9०-९]{4}[-/.][0-9०-९]{1,2}[-/.][0-9०-९]{1,2}/u.exec(values.dateOfBirth)
    if (date && pieces) {
      values.dateOfBirth = pieces[0]
      values.dateCalendar = date.calendar
    }
  }
  const originalKey = studentKey({ schoolName: row.schoolName, academicYear: row.academicYear, studentId: row.studentId, studentFullName: '', grade: '' })
  return {
    id: row.id, status: row.status, originalKey, key: saved ? studentKey(values) : originalKey,
    values, source: row.original ? JSON.parse(row.original) : null, version: row.version,
  }
}

function resolveDate(values: Pick<Values, 'dateOfBirth' | 'dateCalendar'>, infer = true) {
  const { dateOfBirth: value, dateCalendar } = values
  if (!value) return undefined
  const calendars: ('AD' | 'BS')[] = dateCalendar === 'AD' || dateCalendar === 'BS' ? [dateCalendar]
    : infer && (!dateCalendar || dateCalendar === 'Unknown') ? ['AD', 'BS'] : []
  if (calendars.length === 2 && 'reason' in comparableDate({ value, pageConfidence: null })) return undefined
  for (const calendar of calendars) {
    const result = comparableDate({ value, calendar, pageConfidence: null })
    if ('iso' in result) return { ...result, calendar }
  }
}

function prerequisites(rows: Expected[]) {
  const issues: Issue[] = []
  const keys = new Set<string>()
  for (const row of rows) {
    const studentId = row.values.studentId || row.id
    if (row.status !== 'Approved') issues.push({ code: 'unapproved', studentId, detail: 'A registration in this cohort is still ' + row.status + '.', action: 'Finish its review and approve it.' })
    else if (!row.version) issues.push({ code: 'missing-approval', studentId, detail: 'This approval has no saved snapshot.', action: 'Ask the reviewer to inspect the legacy approval.' })
    else if (!row.key) issues.push({ code: 'missing-identity', studentId, detail: 'The approved registration has no student ID.', action: 'Ask staff to resolve the approved record identity.' })
    if (row.version && (row.values.dateOfBirth || row.values.dateCalendar) && !resolveDate(row.values)) {
      issues.push({ code: 'ambiguous-approved-date', studentId, detail: 'The saved birth date cannot be resolved with its calendar.', action: 'Ask the reviewer to verify the approved birth date.' })
    }
    if (row.key && keys.has(row.key)) issues.push({ code: 'duplicate-approval', studentId, detail: 'Two records share a scoped student ID.', action: 'Resolve the duplicate with staff before submission.' })
    if (row.key) keys.add(row.key)
  }
  return issues
}

function reconcile(book: Excel.Workbook, baseline: Expected[], issues: Issue[]) {
  const sheet = book.worksheets[0]
  if (book.worksheets.length !== 1 || sheet.columnCount > 32 || sheet.rowCount > 501) {
    issues.push({ code: 'workbook-layout', detail: 'Use one sheet with a header and up to 500 rows.', action: 'Start with the exported workbook.' })
    return { suppliedRows: 0, matchedRows: 0 }
  }
  const headers = new Map<Field, number>()
  sheet.getRow(1).eachCell((cell, index) => {
    const field = typeof cell.value === 'string' ? columns.find(key => headerName(fields[key].label) === headerName(String(cell.value))) : undefined
    if (!field || headers.has(field)) {
      issues.push({ code: 'unexpected-header', cell: cell.address, supplied: cell.text.slice(0, 160),
        detail: 'This column is unexpected or repeated.', action: 'Use the headers from the approved export.' })
    } else headers.set(field, index)
  })
  for (const field of columns) if (!headers.has(field)) issues.push({
    code: 'missing-header', expected: fields[field].label, detail: 'A submission column is missing.', action: 'Use the headers from the approved export.',
  })
  const identity = ['studentId', 'schoolName', 'academicYear'] as const
  if (identity.some(field => !headers.has(field))) return { suppliedRows: 0, matchedRows: 0 }
  const byKey = new Map<string, Expected[]>()
  for (const item of baseline) {
    for (const key of [item.originalKey, item.key].filter((value, index, pair): value is string => !!value && pair.indexOf(value) === index)) {
      const options = byKey.get(key) ?? []
      options.push(item)
      byKey.set(key, options)
    }
  }
  const seen = new Set<string>()
  let suppliedRows = 0
  let matchedRows = 0
  for (let index = 2; index <= sheet.rowCount; index++) {
    const row = sheet.getRow(index)
    if (!row.hasValues) continue
    suppliedRows++
    row.eachCell((entry, index) => {
      if (sheet.getRow(1).getCell(index).value == null) issues.push({
        code: 'unlabeled-cell', cell: entry.address, detail: 'This value is in an unlabeled column.',
        action: 'Remove the extra value or use the approved export headers.',
      })
    })
    const current = Object.fromEntries(columns.map(field => [field, ''])) as Values
    const invalid = new Set<Field>()
    for (const [field, col] of headers) {
      const cell = row.getCell(col)
      const value = cell.value
      if (value == null) continue
      if ((typeof value === 'string' && value.length <= 500) ||
        (typeof value === 'number' && (field === 'grade' || field === 'academicYear'))) {
        current[field] = String(value)
      } else {
        invalid.add(field)
        issues.push({ code: 'unsupported-cell', cell: cell.address, detail: fields[field].label + ' must be a plain value.',
          action: 'Use text for IDs and dates. Replace formulas, Excel dates and links with their text values.' })
      }
    }
    const cell = (field: Field) => headers.has(field) ? row.getCell(headers.get(field)!).address : undefined
    const key = identity.some(field => !current[field].trim() || invalid.has(field)) ? null : studentKey(current)
    const options = key ? byKey.get(key) ?? [] : []
    const studentId = current.studentId
    if (options.length !== 1) {
      issues.push({ code: !key ? 'missing-identity' : options.length ? 'ambiguous-student' : 'extra-row', studentId, cell: cell('studentId'),
        detail: !key ? 'Student ID, school and academic year are required.' : options.length ? 'This ID identifies multiple registrations in the cohort.' : 'This row does not identify a student in the selected cohort.',
        action: 'Use the correct cohort and check the ID, school and academic year.' })
      continue
    }
    const [target] = options
    if (seen.has(target.id)) {
      issues.push({ code: 'duplicate-row', studentId, cell: cell('studentId'), detail: 'This student appears more than once.',
        action: 'Keep one row with the approved values.' })
      continue
    }
    seen.add(target.id)
    matchedRows++
    if (!target.version || target.status !== 'Approved') {
      issues.push({ code: 'unapproved-row', studentId, cell: cell('studentId'), detail: 'This row has no usable approval.',
        action: 'Complete staff review and download a new export.' })
      continue
    }
    const suppliedDate = resolveDate(current, false)
    const approvedDate = resolveDate(target.values)
    const compareDate = headers.has('dateOfBirth') && headers.has('dateCalendar') && !invalid.has('dateOfBirth') && !invalid.has('dateCalendar')
    if (compareDate && (current.dateOfBirth || current.dateCalendar) && !suppliedDate) {
      issues.push({ code: 'ambiguous-date', studentId, cell: cell(current.dateOfBirth && !current.dateCalendar ? 'dateCalendar' : 'dateOfBirth'),
        expected: [target.values.dateOfBirth, target.values.dateCalendar].filter(Boolean).join(' '),
        supplied: [current.dateOfBirth, current.dateCalendar].filter(Boolean).join(' '),
        detail: 'The birth date or calendar could not be interpreted reliably.', action: 'Copy the approved date and its explicit AD or BS calendar.' })
    }
    for (const field of headers.keys()) {
      if (invalid.has(field) || field === 'dateCalendar') continue
      let supplied = current[field]
      let approved = target.values[field]
      if (field === 'dateOfBirth') {
        if (!compareDate || (!suppliedDate && (current.dateOfBirth || current.dateCalendar))) continue
        if (suppliedDate && approvedDate && suppliedDate.iso === approvedDate.iso) continue
        supplied = [current.dateOfBirth, current.dateCalendar].filter(Boolean).join(' ')
        approved = [target.values.dateOfBirth, target.values.dateCalendar].filter(Boolean).join(' ')
      }
      if (supplied === approved) continue
      const reverted = target.source?.[field] === current[field]
      issues.push({ code: reverted ? 'reverted-value' : 'changed-value', studentId, cell: cell(field), expected: approved, supplied,
        detail: fields[field].label + (reverted ? ' reverted to its original spreadsheet value.' : ' differs from the saved approval.'),
        action: 'Copy the approved value and check the final workbook again.' })
    }
  }
  for (const target of baseline) if (target.version && !seen.has(target.id)) issues.push({
    code: 'missing-row', studentId: target.values.studentId || target.id,
    detail: 'An approved student is missing from the file.', action: 'Restore the row from the approved export.',
  })
  return { suppliedRows, matchedRows }
}

export function submissionRouter(database: DatabaseSync) {
  const router = Router()
  const select = database.prepare(`SELECT r.id, r.school_name AS schoolName, r.academic_year AS academicYear,
    COALESCE(r.profile ->> 'studentId', '') AS studentId, w.status, i.batch_id AS batchId,
    a.report_version AS version, a.snapshot_json AS snapshot, i.original_json AS original
    FROM registrations r JOIN registration_workflow w ON w.registration_id = r.id
    LEFT JOIN registration_approvals a ON a.registration_id = r.id LEFT JOIN registration_imports i ON i.registration_id = r.id
    ORDER BY r.sequence`)
  const latest = database.prepare('SELECT id, baseline_version AS version, passed, report_json AS report FROM submission_checks WHERE cohort = ? ORDER BY sequence DESC LIMIT 1')
  const save = database.prepare('INSERT INTO submission_checks(id, cohort, baseline_version, file_hash, checked_by, checked_at, passed, report_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  let active = 0

  function cohort(scope: unknown) {
    if (typeof scope !== 'string' || scope.length > 80) throw new ReviewConflict('Choose a cohort.')
    const rows = (select.all() as unknown as CohortRow[]).filter(row => cohortKey(row) === scope)
    if (!rows.length || rows.length > 500) throw new ReviewConflict('Select a cohort with 1 to 500 registrations.')
    const items = rows.map(expected)
    return { id: scope, items, approvedVersion: sha256(JSON.stringify(items)), label: cohortLabel(rows[0]) }
  }

  function cohortLabel(row: CohortRow) {
    return row.batchId ? 'Import ' + row.batchId.slice(0, 8) + ' · ' + row.schoolName + ' · ' + row.academicYear
      : row.schoolName + ' · ' + row.academicYear + ' · Manual registrations'
  }

  const receive: RequestHandler = (request, response, next) => {
    if (active >= 4) {
      response.status(503).json({ error: 'Workbook checks are busy. Try again in a moment.' })
      return
    }
    active++
    response.once('close', () => { active-- })
    upload(request, response, error => {
      if (error) response.status(400).json({ error: 'Choose one .xlsx workbook up to 2 MB.' })
      else next()
    })
  }

  router.get('/cohorts', (_request, response) => {
    const groups = new Map<string, { id: string; label: string; total: number }>()
    for (const row of select.all() as unknown as CohortRow[]) {
      const id = cohortKey(row)
      const group = groups.get(id) ?? { id, label: cohortLabel(row), total: 0 }
      group.total++
      groups.set(id, group)
    }
    response.json([...groups.values()].reverse())
  })

  router.get('/status', (request, response) => {
    const scope = cohort(request.query.cohort)
    const previous = latest.get(scope.id)
    const state = !previous ? 'Unchecked' : previous.version !== scope.approvedVersion ? 'Recheck required'
      : previous.passed ? 'Ready' : 'Issues found'
    response.json({ state, total: scope.items.length, approved: scope.items.filter(item => item.status === 'Approved' && item.version).length,
      blockers: prerequisites(scope.items), report: previous ? JSON.parse(String(previous.report)) : null })
  })

  async function approvedWorkbook(items: Expected[]) {
    const book = new Excel.Workbook()
    const sheet = book.addWorksheet('Submission', { views: [{ state: 'frozen', ySplit: 1 }] })
    sheet.columns = columns.map(key => ({ header: fields[key].label, width: 24, style: { numFmt: '@' } }))
    sheet.getRow(1).font = { bold: true }
    for (const item of items) sheet.addRow(columns.map(key => item.values[key]))
    return Buffer.from(await book.xlsx.writeBuffer())
  }

  router.get('/export-approved', async (_request, response) => {
    const items = (select.all() as unknown as CohortRow[])
      .filter(row => row.status === 'Approved' && row.version && row.snapshot).map(expected)
    response.attachment('Pramaan-approved-registrations.xlsx').send(await approvedWorkbook(items))
  })

  router.get('/export', async (request, response) => {
    const scope = cohort(request.query.cohort)
    const items = scope.items.filter(item => item.status === 'Approved' && item.version)
    if (!items.length) throw new ReviewConflict('There are no saved approvals to export in this cohort.')
    response.attachment('Pramaan-approved-submission.xlsx').send(await approvedWorkbook(items))
  })

  router.post('/check', receive, async (request, response) => {
    if (!request.file || !/\.xlsx$/i.test(request.file.originalname)) {
      response.status(400).json({ error: 'Choose one Excel .xlsx workbook.' })
      return
    }
    const { file } = request
    const scope = cohort(request.query.cohort)
    const issues = prerequisites(scope.items)
    let counts = { suppliedRows: 0, matchedRows: 0 }
    let worksheet: string | undefined
    try {
      const book = await readWorkbook(file.buffer)
      worksheet = book.worksheets[0].name
      counts = reconcile(book, scope.items, issues)
    } catch (failure) {
      if (!(failure instanceof InvalidWorkbook)) throw failure
      issues.push({ code: 'invalid-workbook', detail: failure.message, action: 'Export the cohort and copy your values into the template.' })
    }
    if (cohort(scope.id).approvedVersion !== scope.approvedVersion) throw new ReviewConflict('The cohort changed during the check. Upload the workbook again.')
    const id = randomUUID()
    const checkedAt = new Date().toISOString()
    const report = { id, checkedAt, cohort: scope.id, cohortLabel: scope.label, approvedVersion: scope.approvedVersion,
      worksheet, fileName: file.originalname.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 220),
      fileHash: sha256(file.buffer), sizeBytes: file.size, passed: !issues.length, ...counts, expectedRows: scope.items.length,
      approvedVersions: scope.items.filter(item => item.version).map(item => ({ id: item.id, version: item.version })), issues }
    save.run(id, scope.id, scope.approvedVersion, report.fileHash, request.authUser!.id, checkedAt, Number(report.passed), JSON.stringify(report))
    response.status(201).json(report)
  })

  router.get('/reports/:id', (request, response) => {
    const report = database.prepare('SELECT report_json AS report FROM submission_checks WHERE id = ?').get(request.params.id)
    if (!report) {
      response.status(404).json({ error: 'Submission report not found.' })
      return
    }
    response.attachment('Pramaan-submission-check.json').type('application/json').send(report.report)
  })
  return router
}
