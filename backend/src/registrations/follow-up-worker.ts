import type { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import type { ReviewService } from '../review/service.js'
import { verifyEvidence } from '../verification/compare.js'
import type { VerificationRepository } from '../verification/repository.js'
import type { SqliteRegistrationRepository } from './sqlite-repository.js'
import { smsProvider } from './student-review.js'
import { studentLinkLifetime, studentSmsMessage } from './student-message.js'

export function followUpWorker(database: DatabaseSync, records: SqliteRegistrationRepository,
  verification: VerificationRepository, review: ReviewService, sendSms?: ReturnType<typeof smsProvider>, origin?: string) {
  const next = database.prepare(`SELECT j.registration_id AS id, j.queued_at AS queuedAt
    FROM verification_jobs j JOIN registration_workflow w ON w.registration_id = j.registration_id
    WHERE w.status IN ('Verification pending', 'Under review')
      AND NOT EXISTS (SELECT 1 FROM registration_documents d LEFT JOIN document_extractions e ON e.document_id = d.id
        WHERE d.registration_id = j.registration_id AND d.category_id <> 'student-photograph' AND COALESCE(e.status, '') <> 'Completed')
    ORDER BY j.queued_at`)
  const claim = database.prepare(`UPDATE student_reminders SET status = 'Dispatching', claimed_at = ?
    WHERE invitation_id = (
      SELECT reminder.invitation_id FROM student_reminders reminder
      JOIN student_invitations i ON i.sequence = reminder.invitation_id
      WHERE reminder.status = 'Scheduled' AND reminder.due_at <= ?
        AND i.expires_at > ? AND i.revoked_at IS NULL AND i.submitted_at IS NULL
      ORDER BY reminder.due_at, reminder.invitation_id LIMIT 1)
    RETURNING invitation_id AS id`)
  const invitation = database.prepare(`SELECT registration_id AS registrationId, delivery_status AS delivery, token_hash AS dispatchKey,
    submitted_at AS submittedAt, revoked_at AS revokedAt, expires_at AS expiresAt FROM student_invitations WHERE sequence = ?`)
  const finishReminder = database.prepare("UPDATE student_reminders SET status = ? WHERE invitation_id = ? AND status = 'Dispatching'")
  const claimInitial = database.prepare(`DELETE FROM initial_student_sms WHERE registration_id = (
    SELECT registration_id FROM initial_student_sms ORDER BY queued_at, registration_id LIMIT 1)
    RETURNING registration_id AS registrationId, created_by AS createdBy`)
  const hasInvitation = database.prepare('SELECT 1 FROM student_invitations WHERE registration_id = ? LIMIT 1')
  const issue = database.prepare(`INSERT INTO student_invitations(token_hash, registration_id, created_by, created_at, expires_at, delivery_status)
    VALUES (?, ?, ?, ?, ?, 'Sending')`)
  const auditInvitation = database.prepare(`INSERT INTO registration_audit(registration_id, kind, actor, user_id)
    VALUES (?, 'student_invited', 'Pramaan', ?)`)
  const finishInitial = database.prepare("UPDATE student_invitations SET delivery_status = ? WHERE sequence = ? AND delivery_status = 'Sending'")

  function runComparison() {
    for (const job of next.all() as { id: string; queuedAt: number }[]) {
      const record = records.findRecord(job.id)
      if (!record) continue
      const snapshot = verification.snapshot(record)
      if (!snapshot.documents.total && snapshot.documents.class10 !== 'matched') continue
      review.saveVerification(record, snapshot.fingerprint, {
        checkedAt: new Date().toISOString(), ai: 'Unavailable', documents: snapshot.documents,
        findings: verifyEvidence(snapshot).map(({ aiEligible: _eligible, ...finding }) => finding),
      }, true)
      database.prepare('DELETE FROM verification_jobs WHERE registration_id = ? AND queued_at = ?').run(job.id, job.queuedAt)
      return
    }
  }

  async function runReminder(now: number) {
    database.prepare(`UPDATE student_reminders SET status = 'Expired' WHERE status = 'Scheduled'
      AND EXISTS (SELECT 1 FROM student_invitations i WHERE i.sequence = invitation_id AND i.expires_at <= ?)`).run(now)
    // A previous process may have sent the message before it could record the result.
    database.prepare("UPDATE student_reminders SET status = 'Needs staff follow-up' WHERE status = 'Dispatching' AND claimed_at < ?")
      .run(now - 60_000)
    const job = claim.get(now, now, now)
    if (typeof job?.id !== 'number') return
    const row = invitation.get(job.id)
    if (!row || row.submittedAt || row.revokedAt || Number(row.expiresAt) <= now) {
      finishReminder.run('Cancelled', job.id)
      return
    }
    if (row.delivery === 'Local outbox') {
      finishReminder.run('Ready in local outbox', job.id)
      return
    }
    const phone = records.findRecord(String(row.registrationId))?.phone
    const sent = row.delivery === 'Accepted by SMS provider' && phone && sendSms
      && await sendSms(phone, 'Reminder from Pramaan: please review your registration using the link your school sent earlier.',
        'pramaan-reminder-' + row.dispatchKey).catch(() => false)
    finishReminder.run(sent ? 'Accepted by SMS provider' : 'Needs staff follow-up', job.id)
  }

  function prepareInitialSms(now: number) {
    database.exec('BEGIN IMMEDIATE')
    try {
      const job = claimInitial.get() as { registrationId: string; createdBy: string } | undefined
      const record = job && records.findRecord(job.registrationId)
      let pending: { id: number | bigint; phone: string; token: string; hash: string } | undefined
      if (job && record?.phone && record.status !== 'Approved' && !hasInvitation.get(record.id)) {
        const saved = verification.load(record.id)
        const current = verification.snapshot(record)
        if (saved?.fingerprint === current.fingerprint && saved.report.findings.some(finding => finding.status !== 'Match')) {
          const token = randomBytes(32).toString('base64url')
          const hash = createHash('sha256').update(token).digest('hex')
          const id = issue.run(hash, record.id, job.createdBy, now, now + studentLinkLifetime).lastInsertRowid
          auditInvitation.run(record.id, job.createdBy)
          pending = { id, phone: record.phone, token, hash }
        }
      }
      database.exec('COMMIT')
      return pending
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  async function runInitialSms(now: number) {
    database.prepare(`UPDATE student_invitations SET delivery_status = 'SMS dispatch failed or unconfirmed'
      WHERE delivery_status = 'Sending' AND created_at < ?`).run(now - 60_000)
    if (!sendSms || !origin) return
    const pending = prepareInitialSms(now)
    if (!pending) return
    const link = new URL('/#student/' + pending.token, origin).href
    const sent = await sendSms(pending.phone, studentSmsMessage(link), 'pramaan-invitation-' + pending.hash).catch(() => false)
    finishInitial.run(sent ? 'Accepted by SMS provider' : 'SMS dispatch failed or unconfirmed', pending.id)
  }

  return {
    async runOnce(now = Date.now()) {
      runComparison()
      await runInitialSms(now)
      await runReminder(now)
    },
  }
}

export function startFollowUpWorker(worker: ReturnType<typeof followUpWorker>) {
  let running: Promise<void> | undefined
  function tick() {
    if (running) return
    running = worker.runOnce().catch(() => console.error('Could not process follow-up jobs.'))
      .finally(() => { running = undefined })
  }
  const timer = setInterval(tick, 2000)
  tick()
  return async () => {
    clearInterval(timer)
    await running
  }
}
