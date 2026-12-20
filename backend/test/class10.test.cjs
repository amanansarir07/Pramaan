const assert = require('node:assert/strict')
const { once } = require('node:events')
const { randomBytes } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { test } = require('node:test')
const { class10Records } = require('../../scripts/class10-fixtures.cjs')
const { buildGrade12Workbook } = require('../../scripts/grade12-workbook.cjs')
const { apiClient, createDemoAccounts, signIn, uploadForm } = require('../../scripts/demo-workflow.cjs')
const { documentsFor, scenarios, pdf } = require('../../scripts/demo-fixtures.cjs')
const { createApp } = require('../dist/app.js')
const { migrateDatabase } = require('../dist/database/migrations.js')
const { loadDocumentCategories } = require('../dist/documents/categories.js')
const { SqliteDocumentRepository } = require('../dist/documents/repository.js')
const { OcrRepository } = require('../dist/ocr/repository.js')
const { Class10Repository } = require('../dist/registrations/class10-repository.js')
const { followUpWorker } = require('../dist/registrations/follow-up-worker.js')
const { SqliteRegistrationRepository } = require('../dist/registrations/sqlite-repository.js')
const { readWorkbook } = require('../dist/registrations/workbooks.js')
const { ReviewService } = require('../dist/review/service.js')
const { VerificationRepository } = require('../dist/verification/repository.js')

test('Class 10 baseline compares the 20 Grade 12 rows before human approval', async (t) => {
  const origin = 'https://pramaan.example.test'
  const providerKeys = { STUDENT_SMS_WEBHOOK_URL: 'https://gateway.example.test/sms', STUDENT_SMS_WEBHOOK_KEY: 'fixture-key' }
  for (const [key, value] of Object.entries(providerKeys)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  const database = new DatabaseSync(':memory:')
  database.exec('PRAGMA foreign_keys=ON')
  migrateDatabase(database)
  const historical = new Class10Repository(database)
  for (const record of class10Records) assert.equal(historical.insertIfMissing(record), true)
  assert.equal(historical.insertIfMissing(class10Records[0]), false)
  assert.equal(historical.find('Another school', '012001'), undefined)
  const passwords = await createDemoAccounts(database)
  const registrations = new SqliteRegistrationRepository(database)
  const verification = new VerificationRepository(database)
  const review = new ReviewService(database, verification)
  const app = createApp(registrations, new SqliteDocumentRepository(database), loadDocumentCategories(''),
    new OcrRepository(database), database, { secret: randomBytes(32).toString('hex'), secure: false, combinedStaff: true, origin }, verification, review, undefined, true)
  const server = app.listen(0, '127.0.0.1')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    database.close()
  })
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const api = apiClient(base, origin)
  await signIn(api, 'admin', passwords.admin)

  const columns = ['studentId', 'studentFullName', 'schoolName', 'grade', 'academicYear', 'symbolNumber',
    'nepaliName', 'previousSchool', 'dateOfBirth', 'dateCalendar', 'guardianNames']
  const bytes = process.env.PRAMAAN_TEST_CLASS10_WORKBOOK
    ? require('node:fs').readFileSync(process.env.PRAMAAN_TEST_CLASS10_WORKBOOK) : await buildGrade12Workbook()
  const workbook = (content = bytes) => {
    const form = new FormData()
    form.set('file', new Blob([content]), 'Grade-12.xlsx')
    return form
  }
  const form = workbook()
  form.set('mapping', JSON.stringify(Object.fromEntries(columns.map((key, index) => [key, index + 1]))))
  const batch = await api('/registrations/imports/save', { method: 'POST', status: 201, form })
  assert.equal(batch.count, 20)
  assert.deepEqual(batch.class10, { matched: 16, flagged: 4, unavailable: 0 })
  assert.equal((await api('/registrations/workspace?class10=flagged')).total, 4)
  assert.equal((await api('/registrations/workspace?class10=matched')).total, 16)
  const download = async () => readWorkbook(Buffer.from(await (await api('/registrations/submissions/export-approved')).arrayBuffer()))
  assert.equal((await download()).worksheets[0].rowCount - 1, 16)
  assert.deepEqual(await api('/registrations/imports/class10-check', { method: 'POST' }), { matched: 0, flagged: 0, unavailable: 0 })
  const expected = { '012001': 'dateOfBirth', '012006': 'studentName', '012012': 'studentName', '012018': 'guardianNames' }
  const worker = followUpWorker(database, registrations, verification, review)
  for (const registration of await api('/registrations')) {
    const path = `/registrations/${registration.id}/review`
    let result = await api(path)
    assert.equal(result.documents.class10, 'matched')
    assert.equal(result.documents.total, 0)
    const findings = result.report.findings.filter(finding => finding.mandatory)
    assert.deepEqual(findings.map(finding => finding.field), expected[registration.studentId] ? [expected[registration.studentId]] : [])
    if (!findings.length) {
      assert.equal(registration.status, 'Approved')
      assert.equal(result.approval.automatic, true)
      assert.ok(result.history.some(entry => entry.toStatus === 'Approved' && entry.actor === 'Pramaan'))
      continue
    }
    assert.equal(registration.status, 'Under review')
    if (registration.studentId === '012001') {
      const reference = class10Records[0].fields
      const staff = `/registrations/${registration.id}/student-review`
      const invite = await api(staff, { method: 'POST', status: 201, data: { delivery: 'local' } })
      assert.equal(invite.delivery, 'Local outbox')
      assert.match(invite.message, /details in your Grade 12 registration need review/)
      assert.equal((await api('/registrations/workspace?class10=waiting')).total, 1)
      const headers = { Authorization: `Bearer ${invite.token}` }
      const student = await fetch(base + '/api/student-review', { headers })
      assert.deepEqual((await student.json()).flaggedFields, ['dateOfBirth'])
      const correction = { mode: 'correct', changes: { dateOfBirth: reference.dateOfBirth }, note: 'See the attached Grade 10 record.' }
      const proof = pdf(['FICTIONAL RECORD', `Student name: ${reference.studentName}`, `Date of birth: ${reference.dateOfBirth} (AD)`])
      const form = new FormData()
      form.set('response', JSON.stringify(correction))
      assert.equal((await fetch(base + '/api/student-review', { method: 'POST', headers, body: form })).status, 400)
      form.set('file', new Blob([proof], { type: 'application/pdf' }), '012001-class10-record.pdf')
      assert.equal((await fetch(base + '/api/student-review', { method: 'POST', headers, body: form })).status, 201)
      assert.equal((await api('/registrations/workspace?class10=responses')).total, 1)
      assert.equal((await api('/registrations/workspace?class10=flagged')).items.some(row => row.id === registration.id), true)
      assert.equal((await registrations.findById(registration.id)).dateOfBirth, '2009-01-21')
      const response = await api(staff)
      const submitted = response.invitations[0]
      assert.ok(submitted.fileId)
      await api(`${staff}/${submitted.id}/decision`, { method: 'POST', status: 204,
        data: { evidenceVersion: response.evidenceVersion, choices: { dateOfBirth: 'accept' }, note: 'Confirmed the provided proof.' } })
      await worker.runOnce()
      result = await api(path)
      assert.equal(result.summary.unresolved, 0)
      assert.deepEqual(result.initialClass10Findings[0].sources.map(source => source.values[0].value), ['2009-01-21', '2009-01-12'])
      assert.equal((await api('/registrations/workspace?class10=responses')).total, 0)
      assert.equal((await api('/registrations/workspace?class10=flagged')).items.some(row => row.id === registration.id), true)
    }
    const approve = { action: 'approve', reportVersion: result.report.version, note: '' }
    for (const finding of result.report.findings.filter(item => item.mandatory)) {
      assert.equal(finding.sources[1].origin, 'Class 10 record')
      await api(path + '/actions', { method: 'POST', status: 409, data: approve })
      await api(path + '/actions', { method: 'POST', data: { action: 'resolve', reportVersion: result.report.version,
        findingIndex: finding.index, note: 'Confirmed the prior record.', choice: { kind: 'evidence', sourceIndex: 1, valueIndex: 0 } } })
    }
    const approved = await api(path + '/actions', { method: 'POST', data: approve })
    assert.equal(approved.status, 'Approved')
  }
  const cohort = `?cohort=batch-${batch.batchId}`
  const submission = await api(`/registrations/submissions/check${cohort}`,
    { method: 'POST', status: 201, form: workbook() })
  assert.deepEqual(submission.issues.map(issue => issue.cell).sort(), ['B13', 'B7', 'I2', 'K19'])
  const exported = await api(`/registrations/submissions/export${cohort}`)
  const rechecked = await api(`/registrations/submissions/check${cohort}`,
    { method: 'POST', status: 201, form: workbook(await exported.arrayBuffer()) })
  assert.equal(rechecked.passed, true)
  assert.equal(rechecked.matchedRows, 20)
  assert.equal(historical.find('Seti Valley Academy', '012001').fields.dateOfBirth, '2009-01-12')
  assert.equal((await api('/registrations')).find(record => record.studentId === '012001').dateOfBirth, '2009-01-12')
  assert.equal((await api('/registrations/workspace?class10=resolved')).total, 4)
  const approvedSheet = (await download()).worksheets[0]
  assert.equal(approvedSheet.rowCount - 1, 20)
  assert.equal(approvedSheet.getCell('I2').value, '2009-01-12')
  const unmatched = await api('/registrations', { method: 'POST', status: 201,
    data: { studentId: '012001', studentFullName: 'Synthetic Other Sample', schoolName: 'Another school', grade: '12', academicYear: '2026' } })
  const unmatchedPath = `/registrations/${unmatched.id}/review`
  assert.equal((await api(unmatchedPath)).documents.class10, 'unmatched')
  await api(unmatchedPath + '/actions', { method: 'POST', status: 409, data: { action: 'submit', note: '' } })
  const proof = documentsFor(scenarios[0])[0]
  await api(`/registrations/${unmatched.id}/documents`, { method: 'POST', status: 201, form: uploadForm(proof) })
  await api('/registrations/document-inbox', { method: 'POST', status: 201, form: uploadForm(proof) })

  const officer = apiClient(base, origin)
  await signIn(officer, 'officer', passwords.officer)
  await officer('/demo-reset', { method: 'POST', status: 403, data: { confirm: true } })
  await api('/demo-reset', { method: 'POST', status: 403, csrfEnabled: false, data: { confirm: true } })
  await api('/demo-reset', { method: 'POST', status: 400, data: {} })
  assert.deepEqual(await api('/demo-reset', { method: 'POST', data: { confirm: true } }), { removed: 21 })
  assert.equal((await api('/registrations')).length, 0)
  assert.equal(database.prepare('SELECT count(*) AS count FROM student_response_files').get().count, 0)
  assert.equal(database.prepare('SELECT count(*) AS count FROM registration_documents').get().count, 0)
  assert.equal(database.prepare('SELECT count(*) AS count FROM document_inbox').get().count, 0)
  assert.equal(database.prepare('SELECT count(*) AS count FROM submission_checks').get().count, 0)
  assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), [])
  assert.equal(database.prepare('SELECT count(*) AS count FROM class10_records').get().count, 20)
  const withPhone = await readWorkbook(bytes)
  withPhone.worksheets[0].getCell('L1').value = 'Contact phone'
  withPhone.worksheets[0].getCell('L2').value = '+12025550100'
  const again = workbook(await withPhone.xlsx.writeBuffer())
  again.set('mapping', JSON.stringify(Object.fromEntries([...columns, 'phone'].map((key, index) => [key, index + 1]))))
  const reimported = await api('/registrations/imports/save', { method: 'POST', status: 201, form: again })
  assert.deepEqual(reimported.class10, { matched: 16, flagged: 4, unavailable: 0 })
  assert.equal((await api('/registrations/workspace?class10=flagged')).items.find(row => row.studentId === '012001').studentFollowUp, 'Queued for SMS')
  const messages = []
  const delivery = followUpWorker(database, registrations, verification, review, async (phone, message) => {
    messages.push({ phone, message })
    return true
  }, origin)
  await delivery.runOnce()
  await delivery.runOnce()
  assert.equal(messages.length, 1)
  assert.equal(messages[0].phone, '+12025550100')
  assert.match(messages[0].message, /submit your response within 48 hours/)
  const token = messages[0].message.match(/#student\/([A-Za-z0-9_-]{43})$/)[1]
  const studentView = await fetch(base + '/api/student-review', { headers: { Authorization: `Bearer ${token}` } })
  assert.deepEqual((await studentView.json()).flaggedFields, ['dateOfBirth'])
  assert.equal((await api('/registrations/workspace?class10=waiting')).total, 1)
})
