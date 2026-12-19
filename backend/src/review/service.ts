import type { DatabaseSync } from 'node:sqlite'
import type { UserIdentity } from '../auth/identity.js'
import type { Registration, RegistrationStatus } from '../registrations/repository.js'
import type { VerificationRepository } from '../verification/repository.js'
import type { Finding, VerificationReport } from '../verification/types.js'

export const approvedMessage = 'Approved registrations are read-only.'

export class ReviewConflict extends Error {}

export interface ReviewCommand {
  action: 'submit' | 'request-corrections' | 'approve' | 'note' | 'resolve'
  note: string
  reportVersion?: string
  findingIndex?: number
}

interface Resolution {
  index: number
  actor: string
  note: string
  resolvedAt: string
}

const mandatory = ({ status }: Finding) => status === 'Mismatch' || status === 'Possible mismatch'
const fieldLabels: Record<Finding['field'], string> = {
  studentName: 'Student full name',
  dateOfBirth: 'Date of birth',
  guardianNames: 'Parent or guardian names',
  schoolName: 'School name',
  referenceNumber: 'Document reference number',
}

export class ReviewService {
  private readonly readStatus
  private readonly changeStatus
  private readonly readCorrection
  private readonly requireCorrections
  private readonly readAudit
  private readonly addAudit
  private readonly readResolutions
  private readonly addResolution

  constructor(private readonly database: DatabaseSync, private readonly verification: VerificationRepository) {
    this.readStatus = database.prepare('SELECT status FROM registration_workflow WHERE registration_id = ?')
    this.changeStatus = database.prepare('UPDATE registration_workflow SET status = ?, actor = ?, note = ? WHERE registration_id = ?')
    this.readCorrection = database.prepare('SELECT correction_version AS version FROM registration_workflow WHERE registration_id = ?')
    this.requireCorrections = database.prepare(`
      UPDATE registration_workflow SET status = 'Corrections required', actor = ?, note = ?, correction_version = ?
      WHERE registration_id = ?
    `)
    this.readAudit = database.prepare(`
      SELECT id, kind, actor, user_id AS userId, note, from_status AS fromStatus, to_status AS toStatus, occurred_at AS occurredAt
      FROM registration_audit WHERE registration_id = ? ORDER BY id DESC
    `)
    this.addAudit = database.prepare(`
      INSERT INTO registration_audit(registration_id, kind, actor, note, user_id)
      VALUES (?, ?, COALESCE(?, audit_user_name()), ?, audit_user_id())
    `)
    this.readResolutions = database.prepare(`
      SELECT finding_index AS "index", actor, note, resolved_at AS resolvedAt
      FROM registration_resolutions WHERE registration_id = ? AND report_version = ? AND user_id IS NOT NULL
    `)
    this.addResolution = database.prepare(`
      INSERT INTO registration_resolutions(registration_id, report_version, finding_index, actor, note, resolved_at, user_id)
      VALUES (?, ?, ?, ?, ?, ?, audit_user_id())
      ON CONFLICT DO UPDATE SET actor = excluded.actor, note = excluded.note,
        resolved_at = excluded.resolved_at, user_id = excluded.user_id
      WHERE registration_resolutions.user_id IS NULL AND excluded.user_id IS NOT NULL
    `)
  }

  status(id: string) {
    return this.readStatus.get(id)?.status as RegistrationStatus | undefined
  }

  assertMutable(id: string) {
    if (this.status(id) === 'Approved') throw new ReviewConflict(approvedMessage)
  }

  private write<T>(operation: () => T) {
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      this.database.exec('COMMIT')
      return result
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  private resolutions(registrationId: string, version: string) {
    const rows = this.readResolutions.all(registrationId, version) as unknown as Resolution[]
    return new Map(rows.map((row) => [row.index, row]))
  }

  workspace(registration: Registration) {
    const id = registration.id
    const snapshot = this.verification.snapshot(registration)
    const saved = this.verification.load(id)
    const stale = Boolean(saved && saved.fingerprint !== snapshot.fingerprint)
    const decisions = saved ? this.resolutions(id, saved.fingerprint) : new Map<number, Resolution>()
    const findings = saved?.report.findings.map((finding, index) => ({
      ...finding, index, mandatory: mandatory(finding), resolution: decisions.get(index) ?? null,
    })) ?? []
    const extracted = snapshot.input.studentName.flatMap((source) => {
      if (!source.documentId) return []
      const { name, documentId, origin } = source
      return [{
        name, documentId, origin,
        fields: Object.entries(snapshot.input).map(([field, sources]) => ({
          field, values: sources.find((entry) => entry.documentId === documentId)?.values ?? [],
        })),
      }]
    })
    return {
      status: this.status(id),
      documents: snapshot.documents,
      extracted,
      report: saved ? { version: saved.fingerprint, stale, checkedAt: saved.report.checkedAt, ai: saved.report.ai, findings } : null,
      summary: {
        checked: findings.filter((finding) => finding.status !== 'Insufficient information').length,
        resolved: findings.filter((finding) => finding.resolution).length,
        unresolved: findings.filter((finding) => finding.mandatory && !finding.resolution).length,
        insufficient: findings.filter((finding) => finding.status === 'Insufficient information').length,
      },
      history: this.readAudit.all(id),
    }
  }

  saveVerification(registration: Registration, version: string, report: VerificationReport) {
    this.write(() => {
      const id = registration.id
      this.assertMutable(id)
      const snapshot = this.verification.snapshot(registration)
      if (snapshot.fingerprint !== version) {
        throw new ReviewConflict('Document information changed during verification. Run it again.')
      }
      this.verification.save(id, version, report)
      this.addAudit.run(id, 'verification_run', null, null)
      if (this.status(id) === 'Verification pending'
        && snapshot.documents.total > 0 && snapshot.documents.total === snapshot.documents.completed) {
        this.changeStatus.run('Under review', null, null, id)
      }
    })
  }

  act(registration: Registration, command: ReviewCommand, user: UserIdentity) {
    this.write(() => {
      const id = registration.id
      const { action, note } = command
      const reviewer = user.displayName
      if (action === 'note') {
        this.addAudit.run(id, 'review_note', reviewer, note)
        return
      }

      this.assertMutable(id)
      const status = this.status(id)
      const snapshot = this.verification.snapshot(registration)
      if (action === 'submit') {
        if (status !== 'Documents uploaded' && status !== 'Corrections required') {
          throw new ReviewConflict('Only registrations with uploaded documents or requested corrections can be submitted.')
        }
        if (!snapshot.documents.total) throw new ReviewConflict('Upload a supporting document before submitting.')
        if (status === 'Corrections required' && this.readCorrection.get(id)?.version === snapshot.fingerprint) {
          throw new ReviewConflict('Update the supporting documents or extracted fields before resubmitting.')
        }
        this.changeStatus.run('Verification pending', reviewer, note || null, id)
        return
      }
      if (action === 'request-corrections') {
        if (status !== 'Under review' && status !== 'Verification pending') {
          throw new ReviewConflict('Corrections can be requested while verification is pending or under review.')
        }
        this.requireCorrections.run(reviewer, note, snapshot.fingerprint, id)
        return
      }
      if (status !== 'Under review') throw new ReviewConflict('The registration must be under review for this decision.')
      const saved = this.verification.load(id)
      if (!saved || saved.fingerprint !== snapshot.fingerprint || saved.fingerprint !== command.reportVersion) {
        throw new ReviewConflict('Run verification on the current documents before making this decision.')
      }
      if (!snapshot.documents.total || snapshot.documents.total !== snapshot.documents.completed) {
        throw new ReviewConflict('Complete text extraction for all supporting documents first.')
      }
      if (action === 'resolve') {
        const index = command.findingIndex ?? -1
        const finding = saved.report.findings[index]
        if (!finding || !mandatory(finding)) throw new ReviewConflict('Select a discrepancy that requires resolution.')
        const inserted = this.addResolution.run(id, saved.fingerprint, index, reviewer, note, new Date().toISOString())
        if (Number(inserted.changes) !== 1) throw new ReviewConflict('This discrepancy has already been resolved.')
        this.addAudit.run(id, 'finding_resolved', reviewer, `${fieldLabels[finding.field]} · ${note}`)
        return
      }
      const decisions = this.resolutions(id, saved.fingerprint)
      if (saved.report.findings.some((finding, index) => mandatory(finding) && !decisions.has(index))) {
        throw new ReviewConflict('Resolve all mandatory discrepancies before approving.')
      }
      this.changeStatus.run('Approved', reviewer, note || null, id)
    })
    return this.workspace(registration)
  }
}
