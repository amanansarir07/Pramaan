const assert = require('node:assert/strict')
const { test } = require('node:test')
const { DatabaseSync } = require('node:sqlite')
const { auditIdentity } = require('../dist/auth/identity.js')
const { AuthRepository } = require('../dist/auth/repository.js')
const { migrateDatabase } = require('../dist/database/migrations.js')
const { SqliteDocumentRepository } = require('../dist/documents/repository.js')
const { OcrRepository } = require('../dist/ocr/repository.js')
const { SqliteRegistrationRepository } = require('../dist/registrations/sqlite-repository.js')
const { ReviewService } = require('../dist/review/service.js')
const { verify } = require('../dist/verification/compare.js')
const { VerificationRepository } = require('../dist/verification/repository.js')

async function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  migrateDatabase(db)
  const registrations = new SqliteRegistrationRepository(db)
  const documents = new SqliteDocumentRepository(db)
  const ocr = new OcrRepository(db)
  const verification = new VerificationRepository(db)
  const review = new ReviewService(db, verification)
  const users = new AuthRepository(db)
  const reviewer = users.create({
    username: 'synthetic-reviewer', displayName: 'Synthetic reviewer', role: 'Reviewer',
  }, 'unused-in-review-service-tests')
  const officer = users.create({
    username: 'synthetic-officer', displayName: 'Synthetic officer', role: 'Registration Officer',
  }, 'unused-in-review-service-tests')
  const registration = {
    id: 'synthetic-registration', status: 'Draft', studentFullName: 'Mira Sample',
    schoolName: 'Example School', grade: '7', academicYear: '2026',
  }
  await registrations.create(registration)
  const documentId = 'synthetic-document'
  function upload(id = documentId) {
    const content = Buffer.from('Synthetic repository test content')
    documents.create(registration.id, {
      id, categoryId: 'other', categoryLabel: 'Other', originalName: id + '.pdf',
      mediaType: 'application/pdf', sizeBytes: content.length, uploadedAt: new Date().toISOString(),
    }, id + '.pdf', content)
  }
  function extract(schoolName = 'Different Academy') {
    const job = ocr.claim()
    assert.ok(job)
    ocr.complete(job.documentId, job.attemptId, [
      { page: 1, source: 'Embedded PDF text', confidence: null, text: schoolName },
    ], { schoolName: [{ value: schoolName, page: 1 }] })
  }
  function run() {
    const snapshot = verification.snapshot(registration)
    review.saveVerification(registration, snapshot.fingerprint, {
      documents: snapshot.documents, checkedAt: new Date().toISOString(),
      findings: verify(snapshot.input), ai: 'Unavailable',
    })
    return review.workspace(registration)
  }
  function act(action, extra = {}) {
    const user = action === 'submit' ? officer : reviewer
    return auditIdentity.run(user, () => review.act(registration, { action, note: 'Synthetic review note', ...extra }, user))
  }
  return { db, review, registration, registrations, documents, ocr, documentId, upload, extract, run, act }
}

test('approval requires a current report and human resolutions, and then locks the evidence', async (t) => {
  const f = await fixture()
  t.after(() => f.db.close())
  assert.throws(() => f.act('submit'), /uploaded documents/)
  f.upload()
  assert.equal((await f.registrations.findById(f.registration.id)).status, 'Documents uploaded')
  assert.equal(f.act('submit').status, 'Verification pending')
  assert.equal(f.run().status, 'Verification pending')
  f.extract()
  const initial = f.run()
  assert.equal(initial.status, 'Under review')
  assert.equal(initial.summary.unresolved, 1)
  assert.throws(() => f.act('approve', { reportVersion: initial.report.version }), /mandatory discrepancies/)
  const finding = initial.report.findings.find(({ mandatory }) => mandatory)
  assert.equal(f.act('resolve', { reportVersion: initial.report.version, findingIndex: finding.index }).summary.resolved, 1)
  assert.equal(f.act('approve', { reportVersion: initial.report.version }).status, 'Approved')
  assert.throws(() => f.documents.delete(f.registration.id, f.documentId), /read-only/)
  assert.throws(() => f.upload('synthetic-second-document'), /read-only/)
  assert.throws(() => f.run(), /read-only/)
  assert.ok(f.act('note').history.some(({ kind, actor }) => kind === 'review_note' && actor === 'Synthetic reviewer'))
})

test('correction requests require updated evidence, and older resolutions cannot approve a changed report', async (t) => {
  const f = await fixture()
  t.after(() => f.db.close())
  f.upload()
  f.act('submit')
  f.extract()
  const initial = f.run()
  const finding = initial.report.findings.find(({ mandatory }) => mandatory)
  f.act('resolve', { reportVersion: initial.report.version, findingIndex: finding.index })
  assert.equal(f.act('request-corrections').status, 'Corrections required')
  assert.throws(() => f.act('submit'), /Update the supporting documents/)

  f.ocr.review(f.registration.id, f.documentId, 0, {
    studentName: '', schoolName: 'Example Academy', dateOfBirth: '', dateCalendar: 'Unknown', guardianNames: '', referenceNumber: '',
  })
  assert.equal(f.review.workspace(f.registration).report.stale, true)
  assert.equal(f.act('submit').status, 'Verification pending')
  const updated = f.run()
  assert.equal(updated.status, 'Under review')
  assert.equal(updated.summary.resolved, 0)
  assert.throws(() => f.act('approve', { reportVersion: initial.report.version }), /current documents/)
})
