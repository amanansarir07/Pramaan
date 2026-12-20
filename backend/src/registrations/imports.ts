import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import Excel from 'exceljs'
import { Router } from 'express'
import multer from 'multer'
import { InvalidWorkbook, readWorkbook } from './workbooks.js'
import { fields, validateRegistration } from './router.js'
import { SqliteRegistrationRepository, studentKey } from './sqlite-repository.js'
import { VerificationRepository } from '../verification/repository.js'
import { verifyEvidence } from '../verification/compare.js'

const keys = Object.keys(fields) as (keyof typeof fields)[]
const required = ['studentId', 'studentFullName', 'schoolName', 'grade', 'academicYear']
const columns = [...required, ...keys.filter(key => !required.includes(key))] as typeof keys
const upload = multer({ limits: { files: 1, fileSize: 2_097_152, fields: 4, fieldSize: 4096 } }).single('file')
function parseMapping(raw: string, width: number) {
  let mapping
  try { mapping = JSON.parse(raw) } catch { throw new InvalidWorkbook('Check the column mapping.') }
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new InvalidWorkbook('Map the columns first.')
  const used = new Set<number>()
  for (const key of keys) {
    const index = mapping[key]
    if (!index && !required.includes(key)) continue
    if (!Number.isInteger(index) || index < 1 || index > width || used.has(index)) {
      throw new InvalidWorkbook('Choose a separate column for ' + fields[key].label + '.')
    }
    used.add(index)
  }
  return mapping as Partial<Record<keyof typeof fields, number>>
}

function readRows(sheet: Excel.Worksheet, header: number, mapping: ReturnType<typeof parseMapping>, repository: SqliteRegistrationRepository) {
  const seen = new Map<string, number>()
  const rows = []
  for (let row = header + 1; row <= sheet.rowCount; row++) {
    const original: Record<string, string> = {}
    const errors: string[] = []
    const line = sheet.getRow(row)
    if (!line.hasValues) continue
    for (const key of keys) {
      const index = mapping[key]
      if (!index) continue
      const value = line.getCell(index).value
      if (value == null || value === '') continue
      if (typeof value === 'string' || (typeof value === 'number' && ['grade', 'academicYear'].includes(key))) {
        original[key] = String(value)
      } else errors.push(fields[key].label + ' must be plain text. Paste values into text-formatted cells.')
    }
    const { input, fieldErrors } = validateRegistration(original)
    errors.push(...Object.values(fieldErrors))
    const key = studentKey(input)
    if (!key) errors.push('Student ID is required.')
    else {
      if (seen.has(key)) errors.push('Duplicate of row ' + seen.get(key) + '.')
      else seen.set(key, row)
      if (repository.hasStudent(key)) errors.push('Student already registered at this school for this academic year.')
    }
    rows.push({ row, input, original, errors })
  }
  if (!rows.length) throw new InvalidWorkbook('No students found below this header.')
  return rows
}

export function importRouter(database: DatabaseSync, smsAvailable = false) {
  const router = Router()
  const repository = new SqliteRegistrationRepository(database)
  const verification = new VerificationRepository(database)
  const transition = database.prepare('UPDATE registration_workflow SET status = ?, actor = audit_user_name(), note = NULL WHERE registration_id = ?')
  const clearJob = database.prepare('DELETE FROM verification_jobs WHERE registration_id = ?')
  const audit = database.prepare(`INSERT INTO registration_audit(registration_id, kind, actor, user_id)
    VALUES (?, 'verification_run', audit_user_name(), audit_user_id())`)
  const autoApprove = database.prepare(`UPDATE registration_workflow SET status = 'Approved', actor = 'Pramaan',
    note = 'All Class 10 fields match.' WHERE registration_id = ?`)
  const saveApproval = database.prepare('INSERT INTO registration_approvals VALUES (?, ?, ?)')
  const queueSms = database.prepare(`INSERT INTO initial_student_sms(registration_id, created_by, queued_at)
    VALUES (?, audit_user_id(), ?) ON CONFLICT(registration_id) DO NOTHING`)
  const provenance = database.prepare(`INSERT INTO registration_imports
    (registration_id, batch_id, sheet, row_number, original_json, student_key, imported_by) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  function checkClass10(id: string) {
    const record = repository.findRecord(id)
    if (!record) return 'unavailable'
    const snapshot = verification.snapshot(record)
    if (snapshot.documents.class10 !== 'matched' || snapshot.documents.total) return 'unavailable'
    const findings = verifyEvidence(snapshot)
    const allMatch = findings.length > 0 && findings.every(finding => finding.status === 'Match')
    let version: string
    if (record.status === 'Draft') {
      transition.run('Verification pending', id)
      version = verification.save(id, snapshot.fingerprint, { checkedAt: new Date().toISOString(), ai: 'Not needed', documents: snapshot.documents, findings })
      audit.run(id)
      transition.run('Under review', id)
      clearJob.run(id)
    } else {
      const previous = verification.load(id)
      if (!allMatch || !previous || previous.fingerprint !== snapshot.fingerprint) return 'unavailable'
      version = previous.version
    }
    if (!allMatch) {
      if (smsAvailable && record.phone) queueSms.run(id, Date.now())
      return 'flagged'
    }
    const approvedFields = findings.map(({ field, sources }) => ({
      field, kind: 'keep', value: sources[0].values[0].value, calendar: sources[0].values[0].calendar, source: sources[0].name,
    }))
    autoApprove.run(id)
    saveApproval.run(id, version, JSON.stringify({ registration: { ...record, status: 'Approved' }, fields: approvedFields, automatic: true }))
    return 'matched'
  }
  router.post('/class10-check', (_request, response) => {
    const counts = { matched: 0, flagged: 0, unavailable: 0 }
    database.exec('BEGIN IMMEDIATE')
    try {
      const drafts = database.prepare(`SELECT w.registration_id AS id FROM registration_workflow w
        JOIN registration_imports i ON i.registration_id = w.registration_id
        LEFT JOIN registration_verifications v ON v.registration_id = w.registration_id
        WHERE w.status = 'Draft' OR (w.status = 'Under review' AND v.report_json ->> '$.documents.class10' = 'matched'
          AND NOT EXISTS (SELECT 1 FROM json_each(v.report_json, '$.findings') f WHERE f.value ->> 'status' <> 'Match')
          AND NOT EXISTS (SELECT 1 FROM student_invitations s WHERE s.registration_id = w.registration_id))`).all()
      for (const row of drafts) counts[checkClass10(String(row.id))]++
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    response.json(counts)
  })
  router.get('/template', async (_request, response) => {
    const book = new Excel.Workbook()
    const sheet = book.addWorksheet('Grade 12', { views: [{ state: 'frozen', ySplit: 1 }] })
    sheet.columns = columns.map(key => ({ header: fields[key].label, width: 26, style: { numFmt: '@' } }))
    sheet.getRow(1).font = { bold: true }
    response.attachment('Pramaan-Grade-12.xlsx').send(Buffer.from(await book.xlsx.writeBuffer()))
  })
  router.post('/:action', (request, response, next) => {
    upload(request, response, error => {
      if (error) response.status(400).json({ error: 'Choose one .xlsx workbook up to 2 MB.' })
      else next()
    })
  }, async (request, response) => {
    try {
      const action = request.params.action
      if (!['inspect', 'preview', 'save'].includes(action) || !request.file || !/\.xlsx$/i.test(request.file.originalname)) {
        throw new InvalidWorkbook('Choose an Excel .xlsx workbook.')
      }
      const book = await readWorkbook(request.file.buffer)
      const sheets = book.worksheets.map(sheet => sheet.name)
      const header = Number(request.body.header ?? 1)
      const sheet = book.worksheets.find(s => s.name === (request.body.sheet ?? sheets[0]))
      if (!sheet || !Number.isInteger(header) || header < 1 || header > 20 || sheet.columnCount > 64 ||
          sheet.rowCount > header + 500 || !sheet.getRow(header).hasValues) {
        const warning = 'Choose a populated header in rows 1-20, with at most 64 columns and 500 student rows.'
        if (action !== 'inspect') throw new InvalidWorkbook(warning)
        response.json({ sheets, headers: [], warning })
        return
      }
      const headers = Array.from({ length: sheet.columnCount }, (_, i) => sheet.getRow(header).getCell(i + 1).text.trim().slice(0, 100))
      if (action === 'inspect') {
        response.json({ sheets, headers })
        return
      }
      const mapping = parseMapping(request.body.mapping, headers.length)
      const rows = readRows(sheet, header, mapping, repository)
      if (action === 'preview' || rows.some(row => row.errors.length)) {
        response.json({ rows: rows.map(({ row, input, errors }) => ({ row, input, errors })) })
        return
      }
      const batchId = randomUUID()
      const class10 = { matched: 0, flagged: 0, unavailable: 0 }
      database.exec('BEGIN IMMEDIATE')
      try {
        for (const { row, input, original } of rows) {
          const id = randomUUID()
          repository.insert({ ...input, id, status: 'Draft' })
          provenance.run(id, batchId, sheet.name, row, JSON.stringify(original), studentKey(input), request.authUser!.id)
          class10[checkClass10(id)]++
        }
        database.exec('COMMIT')
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
      response.status(201).json({ batchId, count: rows.length, class10 })
    } catch (error) {
      if (!(error instanceof InvalidWorkbook)) throw error
      response.status(400).json({ error: error.message })
    }
  })
  return router
}
