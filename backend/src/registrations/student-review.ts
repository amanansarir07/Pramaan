import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Router, type RequestHandler } from 'express'
import { hasRole, permit } from '../auth/access.js'
import { validateDocument } from '../documents/router.js'
import multer from 'multer'
import { ReviewConflict } from '../review/service.js'
import type { Registration, RegistrationRepository } from './repository.js'
import { SqliteRegistrationRepository } from './sqlite-repository.js'
import type { VerificationRepository } from '../verification/repository.js'
import { verifyEvidence } from '../verification/compare.js'
import { fields, validateRegistration } from './router.js'
import { studentLinkLifetime as lifetime, studentSmsMessage, studentSmsPrompt } from './student-message.js'

const editable = ['studentFullName', 'nepaliName', 'dateOfBirth', 'dateCalendar', 'guardianNames', 'symbolNumber', 'schoolName', 'previousSchool', 'grade', 'academicYear'] as const
const class10Fields = { studentName: 'studentFullName', studentNameNepali: 'nepaliName', dateOfBirth: 'dateOfBirth',
  guardianNames: 'guardianNames', symbolNumber: 'symbolNumber' } as const
const upload = multer({ defParamCharset: 'utf8', limits: { files: 1, fileSize: 5 * 1024 * 1024, fields: 1, fieldSize: 8192, parts: 3 } }).single('file')
const digest = (token: string) => createHash('sha256').update(token).digest('hex')

function studentFields(record: Registration) {
  return Object.fromEntries(([...editable, 'studentId'] as const).map(key => [key, record[key] ?? '']))
}

export function smsProvider(origin?: string, env = process.env, send = fetch) {
  const url = env.STUDENT_SMS_WEBHOOK_URL
  const key = env.STUDENT_SMS_WEBHOOK_KEY
  if (!url || !key || !origin) return undefined
  try {
    const endpoint = new URL(url)
    const publicOrigin = new URL(origin)
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || publicOrigin.protocol !== 'https:') return undefined
    const allowedDestination = env.STUDENT_SMS_ALLOWED_DESTINATION?.replace(/[ ()-]/g, '')
    return async (phone: string, message: string, dispatchId: string) => {
      if (allowedDestination && phone.replace(/[ ()-]/g, '') !== allowedDestination) return false
      const result = await send(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': dispatchId },
        body: JSON.stringify({ to: phone, message }),
      })
      await result.body?.cancel()
      return result.ok
    }
  } catch {
    return undefined
  }
}

export function studentReviewRouters(database: DatabaseSync, repository: RegistrationRepository, verification: VerificationRepository, origin?: string) {
  const records = new SqliteRegistrationRepository(database)
  const staff = Router()
  const student = Router()
  const sendSms = smsProvider(origin)
  const find = database.prepare('SELECT * FROM student_invitations WHERE token_hash = ?')
  const revoke = database.prepare(`UPDATE student_invitations SET revoked_at = ?, revocation_reason = ?
    WHERE registration_id = ? AND revoked_at IS NULL AND submitted_at IS NULL AND expires_at > ?`)
  const addAudit = database.prepare(`INSERT INTO registration_audit(registration_id, kind, actor, user_id)
    VALUES (?, ?, audit_user_name(), audit_user_id())`)
  const list = database.prepare(`SELECT i.sequence AS id, created_at AS createdAt, expires_at AS expiresAt,
      revoked_at AS revokedAt, revocation_reason AS reason, delivery_status AS delivery, submitted_at AS submittedAt, response_json AS response,
      f.id AS fileId, f.name AS fileName, i.decision_json AS decision, reminder.status AS reminder
    FROM student_invitations i LEFT JOIN student_response_files f ON f.invitation_id = i.sequence
    LEFT JOIN student_reminders reminder ON reminder.invitation_id = i.sequence
    WHERE i.registration_id = ? ORDER BY i.sequence DESC LIMIT 30`)
  const rate = database.prepare(`INSERT INTO login_limits(bucket, attempts, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET attempts = CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END,
    expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END RETURNING attempts`)
  const purge = database.prepare('DELETE FROM login_limits WHERE expires_at <= ?')
  let nextCleanup = 0
  let uploads = 0

  function flaggedFields(record: Registration) {
    const snapshot = verification.snapshot(record)
    if (snapshot.documents.class10 !== 'matched') return []
    return verifyEvidence({ ...snapshot, documents: { total: 0 } }).flatMap(finding => {
      const field = class10Fields[finding.field as keyof typeof class10Fields]
      return field && finding.status !== 'Match' ? [field] : []
    })
  }

  staff.get('/:id/student-review', async (request, response) => {
    const record = await repository.findById(request.params.id)
    if (!record) {
      response.status(404).json({ error: 'Registration not found.' })
      return
    }
    response.json({ smsAvailable: !!sendSms, canDecide: hasRole(request.authUser, 'Reviewer') && record.status !== 'Approved',
      evidenceVersion: verification.snapshot(record).fingerprint,
      importOriginal: hasRole(request.authUser, 'Reviewer')
        ? JSON.parse(String(database.prepare('SELECT original_json FROM registration_imports WHERE registration_id = ?').get(record.id)?.original_json ?? 'null')) : null,
      invitations: list.all(request.params.id).map(row => ({
      ...row, decision: row.decision ? JSON.parse(String(row.decision)) : null, expired: Number(row.expiresAt) <= Date.now(), response: row.response ? JSON.parse(String(row.response)) : null,
    })) })
  })

  staff.post('/:id/student-review', permit('Registration Officer'), async (request, response) => {
    const record = await repository.findById(request.params.id)
    if (!record || record.status === 'Approved') throw new ReviewConflict('Select an active registration.')
    const sms = request.body?.delivery === 'sms'
    if (sms && (!sendSms || !record.phone)) throw new ReviewConflict('SMS requires an enabled provider and a contact number.')
    const now = Date.now()
    const token = randomBytes(32).toString('base64url')
    database.exec('BEGIN IMMEDIATE')
    let id: number | bigint
    try {
      revoke.run(now, 'Replaced by a new invitation', record.id, now)
      id = database.prepare(`INSERT INTO student_invitations(token_hash, registration_id, created_by, created_at, expires_at, delivery_status)
        VALUES (?, ?, ?, ?, ?, ?)`).run(digest(token), record.id, request.authUser!.id, now, now + lifetime,
        sms ? 'Sending' : 'Local outbox').lastInsertRowid
      addAudit.run(record.id, 'student_invited')
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    let delivery = 'Local outbox'
    if (sms && sendSms && record.phone) {
      const link = new URL('/#student/' + token, origin).href
      const sent = await sendSms(record.phone, studentSmsMessage(link),
        'pramaan-invitation-' + digest(token)).catch(() => false)
      delivery = sent ? 'Accepted by SMS provider' : 'SMS dispatch failed or unconfirmed'
      database.prepare('UPDATE student_invitations SET delivery_status = ? WHERE sequence = ?').run(delivery, id)
    }
    response.status(201).json({ token, expiresAt: now + lifetime, delivery, message: studentSmsPrompt })
  })

  staff.post('/:id/student-review/:invitationId/decision', permit('Reviewer'), (request, response) => {
    const { id, invitationId } = request.params
    if (!/^\d+$/.test(invitationId)) throw new ReviewConflict('Select a student response.')
    const { evidenceVersion, choices, note } = request.body ?? {}
    if (typeof note !== 'string' || !note.trim() || note.length > 1500 ||
      !choices || typeof choices !== 'object' || Array.isArray(choices)) {
      response.status(400).json({ error: 'Select a decision for each change and enter a review note.' })
      return
    }
    database.exec('BEGIN IMMEDIATE')
    try {
      const record = records.findRecord(id)
      if (!record || record.status === 'Approved') throw new ReviewConflict('This registration is unavailable for correction review.')
      if (verification.snapshot(record).fingerprint !== evidenceVersion) {
        throw new ReviewConflict('The registration, proposal or evidence changed. Refresh before deciding.')
      }
      const row = database.prepare(`SELECT response_json AS json, decision_json AS decision FROM student_invitations
        WHERE sequence = ? AND registration_id = ? AND response_json ->> 'mode' = 'correct'`).get(invitationId, id)
      if (!row || row.decision) throw new ReviewConflict('This proposal has already been reviewed or is unavailable.')
      const { changes, original } = JSON.parse(String(row.json)) as { changes: Record<string, string>; original: Record<string, string> }
      const before = studentFields(record)
      const accepted: Record<string, string> = {}
      const decisions: Record<string, string> = {}
      for (const [field, value] of Object.entries(changes)) {
        const decision = choices[field]
        if (!['accept', 'reject', 'return'].includes(decision)) throw new ReviewConflict('Select a decision for every proposed field.')
        decisions[field] = decision
        if (decision !== 'accept') continue
        if (before[field] !== original[field] && before[field] !== value) {
          throw new ReviewConflict('A proposed field already changed. Reject it or return it for a new response.')
        }
        accepted[field] = value
      }
      const { input, fieldErrors } = validateRegistration({ ...record, ...accepted })
      if (Object.keys(fieldErrors).length) throw new ReviewConflict(Object.values(fieldErrors).join(' '))
      const returned = Object.values(decisions).includes('return')
      if (Object.keys(accepted).length) {
        if (!records.updateFields(id, input, true)) throw new ReviewConflict('The registration could not be updated.')
      }
      database.prepare('UPDATE student_invitations SET decision_json = ? WHERE sequence = ?')
        .run(JSON.stringify({ decisions, before, accepted, note: note.trim(), returned, actor: request.authUser!.displayName,
          userId: request.authUser!.id, decidedAt: new Date().toISOString() }), invitationId)
      addAudit.run(id, returned ? 'student_correction_returned' : 'student_correction_reviewed')
      database.exec('COMMIT')
    } catch (failure) {
      database.exec('ROLLBACK')
      throw failure
    }
    response.status(204).end()
  })

  staff.delete('/:id/student-review', permit('Registration Officer'), (request, response) => {
    const now = Date.now()
    if (revoke.run(now, 'Revoked by staff', request.params.id, now).changes) {
      addAudit.run(request.params.id, 'student_invitation_revoked')
    }
    response.status(204).end()
  })

  staff.get('/:id/student-review/files/:file', (request, response) => {
    const row = database.prepare(`SELECT f.media_type, f.content FROM student_response_files f
      JOIN student_invitations i ON i.sequence = f.invitation_id WHERE i.registration_id = ? AND f.id = ?`)
      .get(request.params.id, request.params.file)
    if (!row) {
      response.status(404).json({ error: 'Attachment not found.' })
      return
    }
    const extension = row.media_type === 'application/pdf' ? 'pdf' : row.media_type === 'image/png' ? 'png' : 'jpg'
    response.set({
      'Content-Type': String(row.media_type),
      'Content-Disposition': 'attachment; filename="student-evidence.' + extension + '"',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
    }).end(row.content as Uint8Array)
  })

  student.use((request, response, next) => {
    const now = Date.now()
    if (now >= nextCleanup) {
      purge.run(now)
      nextCleanup = now + 60_000
    }
    if (Number(rate.get('student-review:' + request.ip, now + 60_000, now, now)?.attempts) > 45) {
      response.set('Retry-After', '60').status(429).json({ error: 'Wait a minute and try again.' })
      return
    }
    if (request.get('Sec-Fetch-Site') === 'cross-site' || (origin && request.get('Origin') && request.get('Origin') !== origin)) {
      response.status(403).json({ error: 'Open the invitation using the Pramaan link.' })
      return
    }
    next()
  })

  const authorize: RequestHandler = (request, response, next) => {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.get('Authorization') ?? '')?.[1]
    const row = token && find.get(digest(token))
    if (!row) {
      response.status(404).json({ error: 'This invitation is unavailable. Ask your school for a new link.' })
      return
    }
    if (row.submitted_at) {
      response.status(409).json({ error: 'A response has already been received for this invitation.' })
      return
    }
    if (row.revoked_at || Number(row.expires_at) <= Date.now()) {
      response.status(410).json({ error: 'This invitation has expired or changed. Ask your school for a new link.' })
      return
    }
    response.locals.invitation = row
    next()
  }

  student.get('/', authorize, async (_request, response) => {
    const id = String(response.locals.invitation.registration_id)
    const record = await repository.findById(id)
    if (!record || record.status === 'Approved') throw new ReviewConflict('This invitation is no longer accepting responses.')
    const documents = database.prepare('SELECT DISTINCT category_label AS label FROM registration_documents WHERE registration_id = ? ORDER BY label').all(id)
    const previous = database.prepare(`SELECT decision_json AS decision FROM student_invitations
      WHERE registration_id = ? AND sequence < ? AND submitted_at IS NOT NULL ORDER BY sequence DESC LIMIT 1`)
      .get(id, response.locals.invitation.sequence)
    const decision = previous?.decision ? JSON.parse(String(previous.decision)) : null
    const followUp = decision?.returned ? { note: decision.note,
      fields: Object.entries(decision.decisions).filter(([, value]) => value === 'return').map(([key]) => key) } : null
    response.json({ values: studentFields(record), documents, followUp, flaggedFields: flaggedFields(record), expiresAt: response.locals.invitation.expires_at })
  })

  student.post('/', authorize, (request, response, next) => {
    if (!request.is('multipart/form-data')) {
      next()
      return
    }
    if (uploads >= 4) {
      response.status(503).json({ error: 'Uploads are busy. Try again in a moment.' })
      return
    }
    uploads++
    response.once('close', () => { uploads-- })
    upload(request, response, error => {
      if (error) response.status(400).json({ error: 'Attach one PDF or image up to 5 MB.' })
      else next()
    })
  }, async (request, response) => {
    let data = request.body
    if (request.is('multipart/form-data')) {
      try { data = JSON.parse(request.body?.response) } catch { data = null }
    }
    const row = response.locals.invitation
    const record = await repository.findById(String(row.registration_id))
    if (!record || record.status === 'Approved') throw new ReviewConflict('This invitation is no longer accepting responses.')
    const original = studentFields(record)
    const proposed: Record<string, string> = {}
    const note = typeof data?.note === 'string' ? data.note.trim() : ''
    const mode = data?.mode
    if (mode !== 'confirm' && mode !== 'correct') {
      response.status(400).json({ error: 'Choose confirmation or correction.' })
      return
    }
    const attachment = request.file && validateDocument(request.file)
    if (attachment?.error !== undefined) {
      response.status(attachment.status).json({ error: attachment.error })
      return
    }
    if (mode === 'confirm' && attachment) {
      response.status(400).json({ error: 'Attach evidence only when requesting a correction.' })
      return
    }
    if (mode === 'correct') {
      if (flaggedFields(record).length && !attachment) {
        response.status(400).json({ error: 'Attach a supporting document so your school can verify the correction.' })
        return
      }
      for (const key of editable) {
        if (!Object.hasOwn(data.changes ?? {}, key)) continue
        const value: unknown = data.changes[key]
        if (typeof value !== 'string' || value.length > fields[key].max) {
          response.status(400).json({ error: 'Check the value for ' + fields[key].label + '.' })
          return
        }
        if (value.trim() !== original[key]) proposed[key] = value.trim()
      }
      const { fieldErrors } = validateRegistration({ ...record, ...proposed })
      if (Object.keys(fieldErrors).length || !Object.keys(proposed).length || !note || note.length > 1500) {
        response.status(400).json({ error: Object.values(fieldErrors)[0] ?? 'Change at least one field and add an explanation up to 1,500 characters.' })
        return
      }
    }
    const receipt = randomUUID()
    const now = Date.now()
    database.exec('BEGIN IMMEDIATE')
    try {
      const saved = database.prepare(`UPDATE student_invitations SET submitted_at = ?, response_json = ?
        WHERE sequence = ? AND submitted_at IS NULL AND revoked_at IS NULL AND expires_at > ?`).run(now,
        JSON.stringify({ receipt, mode, original, changes: proposed, note: mode === 'correct' ? note : '' }), row.sequence, now)
      if (!saved.changes) throw new ReviewConflict('This link has changed or already received a response.')
      if (attachment) database.prepare('INSERT INTO student_response_files VALUES (?, ?, ?, ?, ?)')
        .run(randomUUID(), row.sequence, attachment.originalName, attachment.type.mime, attachment.file.buffer)
      addAudit.run(record.id, mode === 'confirm' ? 'student_confirmed' : 'student_correction_requested')
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    response.status(201).json({ receipt })
  })
  return { staff, student, smsAvailable: !!sendSms }
}
