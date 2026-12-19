import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import Excel from 'exceljs'
import { Router } from 'express'
import multer from 'multer'
import { InvalidWorkbook, readWorkbook } from './workbooks.js'
import { fields, validateRegistration } from './router.js'
import { SqliteRegistrationRepository, studentKey } from './sqlite-repository.js'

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

export function importRouter(database: DatabaseSync) {
  const router = Router()
  const repository = new SqliteRegistrationRepository(database)
  const provenance = database.prepare(`INSERT INTO registration_imports
    (registration_id, batch_id, sheet, row_number, original_json, student_key, imported_by) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  router.get('/template', async (_request, response) => {
    const book = new Excel.Workbook()
    const sheet = book.addWorksheet('Grade 11', { views: [{ state: 'frozen', ySplit: 1 }] })
    sheet.columns = columns.map(key => ({ header: fields[key].label, width: 26, style: { numFmt: '@' } }))
    sheet.getRow(1).font = { bold: true }
    response.attachment('Pramaan-Grade-11.xlsx').send(Buffer.from(await book.xlsx.writeBuffer()))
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
      database.exec('BEGIN IMMEDIATE')
      try {
        for (const { row, input, original } of rows) {
          const id = randomUUID()
          repository.insert({ ...input, id, status: 'Draft' })
          provenance.run(id, batchId, sheet.name, row, JSON.stringify(original), studentKey(input), request.authUser!.id)
        }
        database.exec('COMMIT')
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
      response.status(201).json({ batchId, count: rows.length })
    } catch (error) {
      if (!(error instanceof InvalidWorkbook)) throw error
      response.status(400).json({ error: error.message })
    }
  })
  return router
}
