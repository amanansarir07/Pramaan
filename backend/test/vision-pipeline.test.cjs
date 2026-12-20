const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { DatabaseSync } = require('node:sqlite')
const { setTimeout: pause } = require('node:timers/promises')
const { test } = require('node:test')
const { createApp } = require('../dist/app.js')
const { migrateDatabase } = require('../dist/database/migrations.js')
const { loadDocumentCategories } = require('../dist/documents/categories.js')
const { SqliteDocumentRepository } = require('../dist/documents/repository.js')
const { OcrRepository } = require('../dist/ocr/repository.js')
const { startOcrService } = require('../dist/ocr/service.js')
const { extractVision } = require('../dist/ocr/vision-pipeline.js')
const { SqliteRegistrationRepository } = require('../dist/registrations/sqlite-repository.js')
const { ReviewService } = require('../dist/review/service.js')
const { VerificationRepository } = require('../dist/verification/repository.js')
const { documentsFor, registrationFor, visionFixture } = require('../../scripts/demo-fixtures.cjs')
const { createDemoAccounts, apiClient, signIn, uploadForm, waitForExtraction } = require('../../scripts/demo-workflow.cjs')

const fixture = { code: 'VISION', studentFullName: 'Synthetic Vision Student' }
const candidate = (field, value, confidence = 0.96, calendar = null) =>
  ({ field, value, confidence, calendar, quote: field + ': ' + value, page: 1 })
const observed = [
  candidate('studentName', fixture.studentFullName),
  candidate('studentNameNepali', 'मीरा नमुना'),
  candidate('dateOfBirth', '2010-04-14', 0.96, 'AD'),
  candidate('dateOfBirth', '2067-01-01', 0.96, 'BS'),
  candidate('symbolNumber', '00125-A'),
  candidate('schoolName', 'Synthetic Example Academy'),
  candidate('registrationNumber', 'REG-001'),
]
const keys = ['PRAMAAN_VISION_PIPELINE', 'VERIFICATION_AI_URL', 'VISION_AI_MODEL', 'VERIFICATION_AI_API_KEY', 'VISION_DOCUMENT_CATEGORIES']

test('automatic vision pipeline preserves evidence and human approval across provider outcomes', { timeout: 120000 }, async (t) => {
  let mode = 'success'
  let attempts = 0
  let lastRequest
  const provider = createServer(async (request, response) => {
    let bytes = ''
    for await (const chunk of request) bytes += chunk
    lastRequest = JSON.parse(bytes)
    attempts++
    if (mode === 'error') {
      response.writeHead(503, { 'Retry-After': '0' }).end()
      return
    }
    const candidates = mode === 'concerns' ? [
      candidate('studentName', fixture.studentFullName, 0.54),
      candidate('dateOfBirth', '2010-04-15', 0.91, 'AD'),
    ] : observed
    const content = mode === 'malformed' ? '{"candidates":[' : JSON.stringify({ candidates })
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message: { content } }] }))
  }).listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const prior = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  Object.assign(process.env, {
    PRAMAAN_VISION_PIPELINE: '1', VERIFICATION_AI_URL: 'http://127.0.0.1:' + provider.address().port,
    VISION_AI_MODEL: 'synthetic-mock', VERIFICATION_AI_API_KEY: 'local-fixture-key',
    VISION_DOCUMENT_CATEGORIES: 'previous-academic-record',
  })

  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  migrateDatabase(db)
  const passwords = await createDemoAccounts(db)
  const ocr = new OcrRepository(db)
  const verification = new VerificationRepository(db)
  const app = createApp(new SqliteRegistrationRepository(db), new SqliteDocumentRepository(db),
    loadDocumentCategories(''), ocr, db, { secret: randomBytes(32).toString('hex'), secure: false, combinedStaff: true },
    verification, new ReviewService(db, verification))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const stop = startOcrService(ocr)
  t.after(async () => {
    await stop()
    await Promise.all([server, provider].map(server => new Promise(resolve => server.close(resolve))))
    for (const key of keys) {
      if (prior[key] === undefined) delete process.env[key]
      else process.env[key] = prior[key]
    }
    db.close()
  })
  const admin = apiClient('http://127.0.0.1:' + server.address().port)
  await signIn(admin, 'admin', passwords.admin)
  const record = await admin('/registrations', { method: 'POST', status: 201, data: {
    ...registrationFor(fixture), symbolNumber: '00125-A', dateOfBirth: '2010-04-14', dateCalendar: 'AD',
  } })
  const path = '/registrations/' + record.id
  const inbox = '/registrations/document-inbox'
  const documents = documentsFor(fixture)

  await t.test('rendered PDF vision fields persist, match by symbol and are reused at assignment', async () => {
    const queued = await admin(inbox, { method: 'POST', status: 201, form: uploadForm(documents[0]) })
    const deadline = Date.now() + 30000
    for (;;) {
      const doc = (await admin(inbox)).documents.find(item => item.id === queued.id)
      assert.ok(doc.status !== 'Failed' && Date.now() < deadline, doc.error || 'Inbox extraction timed out.')
      if (doc.status === 'Completed') break
      await pause(200)
    }
    const matches = await admin(inbox + '/' + queued.id + '/matches')
    assert.equal(matches.recommendation, record.id)
    assert.ok(matches.options[0].reasons.includes('SEE symbol number matches'))
    assert.equal(matches.vision.state, 'Completed')
    const image = lastRequest.messages[1].content.find(part => part.type === 'image_url')
    assert.match(image.image_url.url, /^data:image\/jpeg;base64,/)
    const before = attempts
    await admin(inbox + '/' + queued.id + '/assign', { method: 'POST', status: 204, data: { registrationId: record.id } })
    const assigned = await admin(path + '/documents/' + queued.id + '/ocr')
    assert.equal(assigned.vision.state, 'Completed')
    assert.deepEqual(assigned.candidates.dateOfBirth.filter(x => x.source === 'Vision').map(x => x.calendar), ['AD', 'BS'])
    assert.equal(assigned.candidates.symbolNumber[0].confidence, 0.96)
    assert.ok(assigned.candidates.studentName.some(value => value.source === 'Embedded PDF text'))
    assert.equal(attempts, before)
    const png = await extractVision({ content: visionFixture(), mediaType: 'image/png', categoryId: 'previous-academic-record' })
    assert.equal(png.status.state, 'Completed')
    assert.equal(png.candidates.studentNameNepali[0].source, 'Vision')
    assert.match(lastRequest.messages[1].content[1].image_url.url, /^data:image\/png;base64,/)
  })

  await t.test('low confidence and disagreement require decisions and never edit the record', async () => {
    mode = 'concerns'
    const doc = await admin(path + '/documents', { method: 'POST', status: 201, form: uploadForm(documents[1]) })
    await waitForExtraction(admin, path + '/documents/' + doc.id, doc.originalName)
    const action = path + '/review/actions'
    await admin(action, { method: 'POST', data: { action: 'submit', note: '' } })
    await admin(path + '/verification', { method: 'POST' })
    const { report } = await admin(path + '/review')
    const confidence = report.findings.find(finding => finding.reason.includes('below 75%'))
    const disagreement = report.findings.find(finding => finding.reason.includes('local extraction disagree'))
    assert.equal(confidence.field, 'studentName')
    assert.equal(disagreement.field, 'dateOfBirth')
    assert.equal(confidence.mandatory, true)
    assert.equal(disagreement.mandatory, true)
    assert.equal(confidence.sources[0].values.find(value => value.source === 'Vision').confidence, 0.54)
    const approval = { action: 'approve', reportVersion: report.version, note: '' }
    await admin(action, { method: 'POST', status: 409, data: approval })
    const accepted = new Set()
    for (const finding of report.findings.filter(item => item.mandatory)) {
      let choice
      if (finding.status === 'Insufficient information') choice = { kind: 'acknowledge' }
      else if (accepted.has(finding.field)) choice = { kind: 'reuse' }
      else if (['studentName', 'dateOfBirth', 'symbolNumber'].includes(finding.field)) choice = { kind: 'keep' }
      else choice = { kind: 'evidence', sourceIndex: 0, valueIndex: 0 }
      await admin(action, { method: 'POST', data: {
        action: 'resolve', reportVersion: report.version, findingIndex: finding.index, choice, note: 'Reviewed synthetic evidence.',
      } })
      if (choice.kind !== 'acknowledge') accepted.add(finding.field)
    }
    const workspace = await admin(action, { method: 'POST', data: approval })
    assert.equal(workspace.status, 'Approved')
    const number = workspace.approval.fields.find(field => field.field === 'registrationNumber')
    assert.equal(number.value, 'REG-001')
    assert.equal(number.engine, 'Vision')
    assert.equal(number.confidence, 0.96)
    assert.equal((await admin(path)).dateOfBirth, '2010-04-14')
  })

  await t.test('malformed JSON retries only once and returns fallback', async () => {
    mode = 'malformed'
    const before = attempts
    const result = await extractVision({ content: visionFixture(), mediaType: 'image/png', categoryId: 'previous-academic-record' })
    assert.equal(result.status.state, 'Fallback')
    assert.deepEqual(result.candidates, {})
    assert.equal(attempts - before, 2)
  })

  await t.test('a provider error retries once and the worker persists usable local evidence', async () => {
    mode = 'error'
    const before = attempts
    const other = await admin('/registrations', { method: 'POST', status: 201, data: registrationFor({ code: 'VISION-FALLBACK' }) })
    const otherPath = '/registrations/' + other.id
    const uploaded = await admin(otherPath + '/documents', { method: 'POST', status: 201, form: uploadForm(documents[0]) })
    const evidence = await waitForExtraction(admin, otherPath + '/documents/' + uploaded.id, uploaded.originalName)
    assert.equal(evidence.vision.state, 'Fallback')
    assert.equal(evidence.candidates.studentName[0].source, 'Embedded PDF text')
    assert.equal(evidence.candidates.studentName.some(value => value.source === 'Vision'), false)
    assert.equal(attempts - before, 2)
  })
})
