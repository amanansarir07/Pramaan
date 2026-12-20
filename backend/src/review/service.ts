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
  choice?: ReviewChoice
}

export type ReviewChoice = { kind: 'keep' | 'acknowledge' | 'reuse' }
  | { kind: 'evidence'; sourceIndex: number; valueIndex: number }

interface FieldDecision {
  kind: ReviewChoice['kind']
  field: Finding['field']
  value?: string
  calendar?: 'BS' | 'AD' | 'Unknown'
  source?: string
  engine?: import('../ocr/candidates.js').Candidate['source']
  confidence?: number
}

interface Resolution {
  index: number
  actor: string
  note: string
  resolvedAt: string
  decisionJson: string | null
}

const mandatory = ({ status }: Finding) => status !== 'Match'
type EvidenceProgress = { total: number; completed: number; class10?: 'matched' | 'unmatched' }
const evidenceReady = (documents: EvidenceProgress) => documents.total === documents.completed
  && (documents.total > 0 || documents.class10 === 'matched')
const fieldLabels: Record<Finding['field'], string> = {
  studentName: 'Student full name',
  dateOfBirth: 'Date of birth',
  guardianNames: 'Parent or guardian names',
  schoolName: 'School name',
  referenceNumber: 'Document reference number',
  studentNameNepali: 'Student name in Nepali',
  symbolNumber: 'SEE symbol number',
  registrationNumber: 'Registration number',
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
  private readonly readApproval
  private readonly addApproval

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
      SELECT finding_index AS "index", actor, note, resolved_at AS resolvedAt, decision_json AS decisionJson
      FROM registration_resolutions WHERE registration_id = ? AND report_version = ? AND user_id IS NOT NULL
    `)
    this.addResolution = database.prepare(`
      INSERT INTO registration_resolutions(registration_id, report_version, finding_index, actor, note, resolved_at, user_id, decision_json)
      VALUES (?, ?, ?, ?, ?, ?, audit_user_id(), ?)
      ON CONFLICT DO UPDATE SET actor = excluded.actor, note = excluded.note,
        resolved_at = excluded.resolved_at, user_id = excluded.user_id, decision_json = excluded.decision_json
    `)
    this.readApproval = database.prepare('SELECT snapshot_json AS json FROM registration_approvals WHERE registration_id = ?')
    this.addApproval = database.prepare('INSERT INTO registration_approvals VALUES (?, ?, ?)')
  }

  status(id: string) {
    return this.readStatus.get(id)?.status as RegistrationStatus | undefined
  }

  assertMutable(id: string) {
    if (this.status(id) === 'Approved') throw new ReviewConflict(approvedMessage)
  }

  assertReadyToVerify(id: string, documents: EvidenceProgress) {
    this.assertMutable(id)
    const status = this.status(id)
    if (status !== 'Verification pending' && status !== 'Under review') {
      throw new ReviewConflict('Submit the registration before running verification.')
    }
    if (!evidenceReady(documents)) {
      throw new ReviewConflict('Complete text extraction for all supporting documents first.')
    }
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
    return new Map(rows.map(({ decisionJson, ...row }) => [row.index, {
      ...row, decision: decisionJson ? JSON.parse(decisionJson) as FieldDecision : null,
    }]))
  }

  historicalReport(registrationId: string, version: string) {
    const report = this.verification.historicalReport(registrationId, version)
    if (!report) return
    const decisions = this.resolutions(registrationId, version)
    return {
      ...report,
      findings: report.findings.map((finding, index) => ({ ...finding, index, resolution: decisions.get(index) ?? null })),
    }
  }

  private studentReviewPending(id: string) {
    return Boolean(this.database.prepare(`
        SELECT 1 FROM student_invitations i WHERE registration_id = ? AND response_json ->> 'mode' = 'correct'
          AND (decision_json IS NULL OR (decision_json ->> 'returned' = 1 AND NOT EXISTS (
            SELECT 1 FROM student_invitations next WHERE next.registration_id = i.registration_id
              AND next.sequence > i.sequence AND next.submitted_at IS NOT NULL)))
      `).get(id))
  }

  workspace(registration: Registration) {
    const id = registration.id
    const snapshot = this.verification.snapshot(registration)
    const saved = this.verification.load(id)
    const stale = Boolean(saved && saved.fingerprint !== snapshot.fingerprint)
    const decisions = saved ? this.resolutions(id, saved.version) : undefined
    const findings = saved?.report.findings.map((finding, index) => ({
      ...finding, index, mandatory: mandatory(finding), resolution: decisions?.get(index) ?? null,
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
    const approval = this.readApproval.get(id) as { json: string } | undefined
    return {
      status: this.status(id),
      studentReviewPending: this.studentReviewPending(id),
      documents: snapshot.documents,
      initialClass10Findings: snapshot.documents.class10 === 'matched' ? this.verification.initialClass10Findings(id) : undefined,
      extracted,
      report: saved ? { version: saved.version, stale, checkedAt: saved.report.checkedAt, ai: saved.report.ai, findings } : null,
      summary: {
        checked: findings.filter((finding) => finding.status !== 'Insufficient information').length,
        resolved: findings.filter((finding) => finding.resolution).length,
        unresolved: findings.filter((finding) => finding.mandatory && !finding.resolution?.decision).length,
        insufficient: findings.filter((finding) => finding.status === 'Insufficient information').length,
      },
      history: this.readAudit.all(id),
      verificationHistory: this.verification.history(id),
      approval: approval ? JSON.parse(approval.json) as {
        registration: Registration; fields: FieldDecision[]; automatic?: true
      } : null,
    }
  }

  saveVerification(registration: Registration, version: string, report: VerificationReport, automatic = false) {
    this.write(() => {
      const id = registration.id
      const snapshot = this.verification.snapshot(registration)
      this.assertReadyToVerify(id, snapshot.documents)
      if (snapshot.fingerprint !== version) {
        throw new ReviewConflict('Document information changed during verification. Run it again.')
      }
      if (automatic && this.verification.load(id)?.fingerprint === version) return
      this.verification.save(id, version, report)
      this.addAudit.run(id, 'verification_run', null, null)
      if (this.status(id) === 'Verification pending') {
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
        if (status !== 'Documents uploaded' && status !== 'Corrections required'
          && !(status === 'Draft' && snapshot.documents.class10 === 'matched')) {
          throw new ReviewConflict('Only registrations with uploaded documents, a matched Class 10 record, or requested corrections can be submitted.')
        }
        if (!snapshot.documents.total && snapshot.documents.class10 !== 'matched') {
          throw new ReviewConflict('Upload a supporting document or link a Class 10 record before submitting.')
        }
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
      if (action === 'approve' && this.studentReviewPending(id)) throw new ReviewConflict('Resolve the student correction or receive a new response before approval.')
      const saved = this.verification.load(id)
      if (!saved || saved.fingerprint !== snapshot.fingerprint || saved.version !== command.reportVersion) {
        throw new ReviewConflict('Run verification on the current documents before making this decision.')
      }
      if (!evidenceReady(snapshot.documents)) {
        throw new ReviewConflict('Complete text extraction for all supporting documents first.')
      }
      const decisions = this.resolutions(id, saved.version)
      if (action === 'resolve') {
        const index = command.findingIndex ?? -1
        const finding = saved.report.findings[index]
        if (!finding || !mandatory(finding) || !command.choice) throw new ReviewConflict('Select a finding and a decision.')
        const { choice } = command
        let decision: FieldDecision = { kind: choice.kind, field: finding.field }
        if (finding.status === 'Insufficient information') {
          if (choice.kind !== 'acknowledge') throw new ReviewConflict('Acknowledge the missing evidence and explain why review can proceed.')
        } else if (choice.kind === 'reuse') {
          const existing = [...decisions].find(([otherIndex, { decision }]) =>
            otherIndex !== index && decision?.field === finding.field && decision.value !== undefined)?.[1].decision
          if (!existing) throw new ReviewConflict('Choose a value for this field before reusing it.')
          decision = existing
        } else {
          const source = choice.kind === 'keep'
            ? snapshot.input[finding.field]?.find(({ origin }) => origin === 'Registration form')
            : choice.kind === 'evidence' ? finding.sources[choice.sourceIndex] : undefined
          const value = source?.values[choice.kind === 'evidence' ? choice.valueIndex : 0]
          if (!source || !value) throw new ReviewConflict('Choose a value from the evidence or keep the current registration value.')
          decision.value = value.value
          decision.calendar = value.calendar
          decision.source = source.name
          decision.engine = value.source
          decision.confidence = value.confidence
          for (const [otherIndex, other] of decisions) {
            const recorded = other.decision
            if (otherIndex !== index && recorded?.field === decision.field && recorded.value !== undefined
              && (recorded.value !== decision.value || recorded.calendar !== decision.calendar)) {
              throw new ReviewConflict('Use the same accepted value for all findings on this field.')
            }
          }
        }
        this.addResolution.run(id, saved.version, index, reviewer, note, new Date().toISOString(), JSON.stringify(decision))
        this.addAudit.run(id, 'finding_resolved', reviewer,
          `${fieldLabels[finding.field]} · ${decision.value ?? 'Missing evidence acknowledged'} · ${note}`)
        return
      }
      if (saved.report.findings.some((finding, index) => mandatory(finding) && !decisions.get(index)?.decision)) {
        throw new ReviewConflict('Resolve all discrepancies and acknowledge missing evidence before approving.')
      }
      const fields = new Map<Finding['field'], FieldDecision>()
      for (const [field, sources] of Object.entries(snapshot.input) as [Finding['field'], typeof snapshot.input.studentName][]) {
        const source = sources.find(({ origin }) => origin === 'Registration form')
        if (source?.values[0]) fields.set(field, { field, kind: 'keep', value: source.values[0].value, calendar: source.values[0].calendar, source: source.name })
      }
      for (const { decision } of decisions.values()) {
        if (decision?.value !== undefined) fields.set(decision.field, decision)
      }
      this.changeStatus.run('Approved', reviewer, note || null, id)
      this.addApproval.run(id, saved.version, JSON.stringify({
        registration: { ...registration, status: 'Approved' }, fields: [...fields.values()],
      }))
    })
    return this.workspace(registration)
  }
}
