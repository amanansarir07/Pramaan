import { Router } from 'express'
import { hasRole } from '../auth/access.js'
import type { DatabaseSync } from 'node:sqlite'

const tasks = `
  WITH latest AS (
    SELECT registration_id, MAX(sequence) AS id FROM student_invitations GROUP BY registration_id
  ), outreach AS (
    SELECT i.*, reminder.status AS reminder FROM latest JOIN student_invitations i ON i.sequence = latest.id
    LEFT JOIN student_reminders reminder ON reminder.invitation_id = i.sequence
    WHERE i.submitted_at IS NULL AND i.revoked_at IS NULL
  ), tasks(id, task) AS (
    SELECT registration_id, 'waiting' FROM outreach WHERE expires_at > ?
    UNION ALL SELECT registration_id, 'overdue' FROM outreach WHERE expires_at <= ?
    UNION ALL SELECT registration_id, 'delivery' FROM outreach
      WHERE delivery_status = 'SMS dispatch failed or unconfirmed' OR reminder = 'Needs staff follow-up'
        OR (delivery_status = 'Sending' AND created_at < ?) OR reminder = 'Ready in local outbox'
    UNION SELECT i.registration_id, 'proposal' FROM student_invitations i JOIN registration_workflow w ON w.registration_id = i.registration_id
      WHERE w.status <> 'Approved' AND i.response_json ->> 'mode' = 'correct' AND i.decision_json IS NULL
    UNION SELECT i.registration_id, 'returned' FROM student_invitations i JOIN registration_workflow w ON w.registration_id = i.registration_id
      WHERE w.status <> 'Approved' AND i.decision_json ->> 'returned' = 1 AND NOT EXISTS (
        SELECT 1 FROM student_invitations later WHERE later.registration_id = i.registration_id AND later.sequence > i.sequence
          AND (later.submitted_at IS NOT NULL OR (later.revoked_at IS NULL AND later.expires_at > ?)))
    UNION ALL SELECT w.registration_id, 'ready' FROM registration_workflow w JOIN registration_approvals a
      ON a.registration_id = w.registration_id WHERE w.status = 'Approved'
    UNION ALL SELECT w.registration_id, 'missingSnapshot' FROM registration_workflow w
      WHERE w.status = 'Approved' AND NOT EXISTS (SELECT 1 FROM registration_approvals a WHERE a.registration_id = w.registration_id)
  )`
const filters = new Set(['waiting', 'overdue', 'delivery', 'proposal', 'returned', 'ready', 'missingSnapshot'])

export function followUpRouter(database: DatabaseSync) {
  const router = Router()
  const count = database.prepare(tasks + ' SELECT task, COUNT(DISTINCT id) AS count FROM tasks GROUP BY task')
  const list = database.prepare(tasks + ` SELECT DISTINCT tasks.id, r.student_full_name AS studentFullName, r.school_name AS schoolName,
    w.status, tasks.task FROM tasks JOIN registrations r ON r.id = tasks.id JOIN registration_workflow w ON w.registration_id = tasks.id
    WHERE tasks.task = ? ORDER BY r.sequence DESC LIMIT 21 OFFSET ?`)
  const inbox = database.prepare('SELECT COUNT(*) AS count FROM document_inbox')
  router.get('/follow-up', (request, response) => {
    const { task, page = '1' } = request.query
    if ((task !== undefined && (typeof task !== 'string' || !filters.has(task))) ||
      typeof page !== 'string' || !/^[1-9]\d{0,5}$/.test(page)) {
      response.status(400).json({ error: 'Check the task filter or page number.' })
      return
    }
    const now = Date.now()
    const args = [now, now, now - 60_000, now] as const
    const items = typeof task === 'string' ? list.all(...args, task, (Number(page) - 1) * 20) : []
    response.json({
      counts: Object.fromEntries(count.all(...args).map(row => [row.task, row.count])),
      unassigned: hasRole(request.authUser, 'Registration Officer') ? Number(inbox.get()?.count ?? 0) : null,
      items: items.slice(0, 20), next: items.length > 20,
    })
  })
  return router
}
