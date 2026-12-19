import type { DatabaseSync } from 'node:sqlite'
import type { ReviewService } from '../review/service.js'
import { verify } from '../verification/compare.js'
import type { VerificationRepository } from '../verification/repository.js'
import type { SqliteRegistrationRepository } from './sqlite-repository.js'
import { smsProvider } from './student-review.js'

export function followUpWorker(database: DatabaseSync, records: SqliteRegistrationRepository,
  verification: VerificationRepository, review: ReviewService, sendSms?: ReturnType<typeof smsProvider>) {
  const next = database.prepare(`SELECT j.registration_id AS id, j.queued_at AS queuedAt
    FROM verification_jobs j JOIN registration_workflow w ON w.registration_id = j.registration_id
    WHERE w.status IN ('Verification pending', 'Under review')
      AND EXISTS (SELECT 1 FROM registration_documents d WHERE d.registration_id = j.registration_id AND d.category_id <> 'student-photograph')
      AND NOT EXISTS (SELECT 1 FROM registration_documents d LEFT JOIN document_extractions e ON e.document_id = d.id
        WHERE d.registration_id = j.registration_id AND d.category_id <> 'student-photograph' AND COALESCE(e.status, '') <> 'Completed')
    ORDER BY j.queued_at LIMIT 1`)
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

  function runComparison() {
    const job = next.get() as { id: string; queuedAt: number } | undefined
    const record = job && records.findRecord(job.id)
    if (!job || !record) return
    const snapshot = verification.snapshot(record)
    review.saveVerification(record, snapshot.fingerprint, {
      checkedAt: new Date().toISOString(), ai: 'Unavailable', documents: snapshot.documents,
      findings: verify(snapshot.input).map(({ aiEligible: _eligible, ...finding }) => finding),
    }, true)
    database.prepare('DELETE FROM verification_jobs WHERE registration_id = ? AND queued_at = ?').run(job.id, job.queuedAt)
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

  return {
    async runOnce(now = Date.now()) {
      runComparison()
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
