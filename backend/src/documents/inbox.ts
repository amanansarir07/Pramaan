import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Router, type RequestHandler } from 'express'
import type { Candidates } from '../ocr/candidates.js'
import type { Registration } from '../registrations/repository.js'
import { approvedMessage, ReviewConflict } from '../review/service.js'
import { evidenceConcerns } from '../verification/evidence-quality.js'
import type { FieldName } from '../ocr/candidates.js'
import { comparableDate, latinDigits } from '../verification/dates.js'
import type { DocumentCategory } from './categories.js'
import { parseUpload, validateDocument } from './router.js'

function normalized(value: string) {
  return latinDigits(value).normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
}

function identifiers(text: string, label: RegExp) {
  return [...new Set(text.split(/\r?\n/u).flatMap(line => {
    const value = label.exec(line)?.[1]
    return value ? [normalized(value)] : []
  }))]
}

const studentIdLabel = /^\s*(?:student\s*(?:id|number)|विद्यार्थी परिचयपत्र नं\.?)\s*[:：]\s*([\p{L}\p{N}/_-]{1,64})\s*$/iu
const symbolLabel = /^\s*(?:SEE\s+)?(?:symbol (?:number|no\.?)|सिम्बोल नम्बर)\s*[:：]\s*([\p{L}\p{N}/_-]{1,64})\s*$/iu

function suggest(records: Registration[], candidates: Candidates, originalText: string) {
  const studentIds = identifiers(originalText, studentIdLabel)
  const symbols = [...new Set([...identifiers(originalText, symbolLabel), ...(candidates.symbolNumber ?? []).map(({ value }) => normalized(value))])]
  const allNames = [...(candidates.studentName ?? []), ...(candidates.studentNameNepali ?? [])]
  const names = [...new Set(allNames.map(({ value }) => normalized(value)))]
  const evidence = Object.entries(candidates).flatMap(([field, values]) =>
    (values ?? []).filter(value => value.source === 'Vision' || field === 'symbolNumber')
      .map(value => ({ ...value, field })))
  const extractionConcerns = (Object.entries(candidates) as [FieldName, Candidates[FieldName]][])
    .flatMap(([field, values]) => evidenceConcerns(field, (values ?? []).map(value => ({ ...value, pageConfidence: null })))
      .map(reason => ({ field, reason })))
  const dates = [...new Set((candidates.dateOfBirth ?? []).flatMap(candidate => {
    const date = comparableDate({ ...candidate, pageConfidence: null })
    return 'iso' in date ? [date.iso] : []
  }))]
  const options = records.flatMap(record => {
    const identifiers = [
      { label: 'Student ID', values: studentIds, value: record.studentId },
      { label: 'SEE symbol number', values: symbols, value: record.symbolNumber },
    ]
    const matches = identifiers.filter(({ value, values }) => value && values.includes(normalized(value)))
    const nameMatches = names.some(name => [record.studentFullName, record.nepaliName].some(value =>
      value && name === normalized(value)))
    if (!matches.length && !nameMatches) return []
    const conflicts = identifiers.filter(({ value, values }) => value && values.length && !values.includes(normalized(value)))
      .map(({ label }) => label + ' differs')
    if (names.length && !nameMatches) conflicts.push('Student name differs')
    let dateMatches = false
    if (dates.length && record.dateOfBirth && (record.dateCalendar === 'AD' || record.dateCalendar === 'BS')) {
      const date = comparableDate({ value: record.dateOfBirth, calendar: record.dateCalendar, pageConfidence: null })
      if ('iso' in date) {
        dateMatches = dates.includes(date.iso)
        if (!dateMatches) conflicts.push('Birth date differs')
      }
    }
    const reasons = matches.map(({ label }) => label + ' matches')
    if (nameMatches) reasons.push('Student name matches')
    if (dateMatches) reasons.push('Birth date matches')
    return [{ id: record.id, studentFullName: record.studentFullName, schoolName: record.schoolName,
      studentId: record.studentId, academicYear: record.academicYear, reasons, conflicts,
      strong: matches.length > 0 && (matches.length > 1 || nameMatches || dateMatches) && !conflicts.length }]
  })
  const hasSymbolMatch = (option: (typeof options)[number]) => option.reasons.includes('SEE symbol number matches')
  options.sort((a, b) => Number(hasSymbolMatch(b)) - Number(hasSymbolMatch(a)) ||
    Number(b.strong) - Number(a.strong) || b.reasons.length - a.reasons.length)
  const stableMatches = options.filter(option => option.reasons.some(reason =>
    reason === 'Student ID matches' || reason === 'SEE symbol number matches'))
  const symbolMatches = stableMatches.filter(hasSymbolMatch)
  const preferred = symbolMatches.length ? symbolMatches : stableMatches
  const ambiguousNames = [true, false].some(nepali => names.filter(name => /\p{Script=Devanagari}/u.test(name) === nepali).length > 1)
  const recommended = preferred.length === 1 && preferred[0].strong && !extractionConcerns.length &&
    studentIds.length <= 1 && symbols.length <= 1 && dates.length <= 1 && !ambiguousNames
  return {
    studentIds, symbols, names: allNames, dates: candidates.dateOfBirth ?? [], evidence, extractionConcerns,
    options: options.slice(0, 10), count: options.length,
    recommendation: recommended ? preferred[0].id : null,
  }
}

export function documentInboxRouter(database: DatabaseSync, categories: readonly DocumentCategory[]) {
  const router = Router()
  const queue = database.prepare("SELECT id, original_name AS originalName, category_label AS categoryLabel, status, error FROM document_inbox ORDER BY uploaded_at DESC, id")
  const get = database.prepare('SELECT * FROM document_inbox WHERE id = ?')
  const candidates = database.prepare('SELECT r.id, student_full_name AS studentFullName, school_name AS schoolName, academic_year AS academicYear, profile FROM registrations r JOIN registration_workflow w ON w.registration_id = r.id WHERE w.status <> \'Approved\'')
  let uploading = 0
  const receive: RequestHandler = (request, response, next) => {
    if (uploading >= 4) {
      response.status(503).json({ error: 'Uploads are busy. Try again in a moment.' })
      return
    }
    uploading++
    response.once('close', () => { uploading-- })
    parseUpload(request, response, error => {
      if (error) response.status(400).json({ error: 'Send one PDF or image up to 10 MB per upload.' })
      else next()
    })
  }

  router.get('/', (_request, response) => {
    response.json({ categories, documents: queue.all() })
  })

  router.post('/', receive, (request, response) => {
    const category = categories.find(({ id }) => id === request.body?.categoryId)
    if (!category) {
      response.status(400).json({ error: 'Choose a document category.' })
      return
    }
    const upload = validateDocument(request.file)
    if (upload.error !== undefined) {
      response.status(upload.status).json({ error: upload.error })
      return
    }
    const { file, originalName, type } = upload
    if (database.prepare('SELECT 1 FROM document_inbox WHERE content = ? LIMIT 1').get(file.buffer)) {
      throw new ReviewConflict('This file is already in the document queue.')
    }
    const id = randomUUID()
    database.prepare('INSERT INTO document_inbox(id, category_id, category_label, original_name, stored_name, media_type, content, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, category.id, category.label, originalName, id + '.' + type.ext, type.mime, file.buffer,
        request.authUser!.id, new Date().toISOString())
    response.status(201).json({ id })
  })

  router.get('/:id/matches', (request, response) => {
    const row = database.prepare('SELECT status, candidates_json, original_text, vision_json FROM document_inbox WHERE id = ?').get(request.params.id)
    if (!row) {
      response.status(404).json({ error: 'Queued document no longer exists.' })
      return
    }
    const records = row.status === 'Completed' ? candidates.all().map(({ profile, ...record }) =>
      ({ ...record, ...JSON.parse(String(profile)) }) as Registration) : []
    response.json({
      ...suggest(records, JSON.parse(String(row.candidates_json ?? '{}')), String(row.original_text ?? '')),
      vision: row.vision_json ? JSON.parse(String(row.vision_json)) : null,
    })
  })

  router.get('/:id/preview', (request, response) => {
    const row = get.get(request.params.id)
    if (!row) {
      response.status(404).json({ error: 'Queued document no longer exists.' })
      return
    }
    response.set({
      'Content-Type': String(row.media_type),
      'Content-Disposition': 'inline; filename="' + row.stored_name + '"',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
    }).end(row.content as Uint8Array)
  })

  router.post('/:id/retry', (request, response) => {
    const result = database.prepare("UPDATE document_inbox SET status = 'Pending', error = NULL WHERE id = ? AND status = 'Failed'").run(request.params.id)
    if (!result.changes) throw new ReviewConflict('Only a failed extraction can be retried.')
    response.status(204).end()
  })

  router.delete('/:id', (request, response) => {
    database.prepare('DELETE FROM document_inbox WHERE id = ?').run(request.params.id)
    response.status(204).end()
  })

  router.post('/:id/assign', (request, response) => {
    const { registrationId } = request.body ?? {}
    if (typeof registrationId !== 'string' || registrationId.length > 64) {
      response.status(400).json({ error: 'Select a registration.' })
      return
    }
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = get.get(request.params.id)
      const registration = database.prepare('SELECT status FROM registration_workflow WHERE registration_id = ?').get(registrationId)
      if (!row || !registration) throw new ReviewConflict('The queued document or registration is no longer available.')
      if (registration.status === 'Approved') throw new ReviewConflict(approvedMessage)
      if (row.status === 'Pending' || row.status === 'Processing') throw new ReviewConflict('Wait for extraction to finish.')
      if (database.prepare('SELECT 1 FROM registration_documents WHERE registration_id = ? AND content = ?')
        .get(registrationId, row.content)) throw new ReviewConflict('This registration already has this file.')
      database.prepare('INSERT INTO registration_documents(id, registration_id, category_id, category_label, original_name, stored_name, media_type, size_bytes, uploaded_at, content) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(row.id, registrationId, row.category_id, row.category_label, row.original_name, row.stored_name,
          row.media_type, (row.content as Uint8Array).byteLength, row.uploaded_at, row.content)
      // The normal insertion trigger creates the extraction row. Preserve the completed or failed attempt.
      database.prepare('UPDATE document_extractions SET status = ?, error = ?, original_text = ?, pages_json = ?, candidates_json = ?, vision_json = ? WHERE document_id = ?')
        .run(row.status, row.error, row.original_text, row.pages_json, row.candidates_json, row.vision_json, row.id)
      database.prepare("INSERT INTO registration_audit(registration_id, kind, note, actor, user_id) VALUES (?, 'document_assigned', ?, ?, ?)")
        .run(registrationId, row.original_name, request.authUser!.displayName, request.authUser!.id)
      database.prepare('DELETE FROM document_inbox WHERE id = ?').run(row.id)
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    response.status(204).end()
  })

  return router
}
