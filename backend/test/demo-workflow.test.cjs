const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { DatabaseSync } = require('node:sqlite')
const { test } = require('node:test')
const { createApp } = require('../dist/app.js')
const { migrateDatabase } = require('../dist/database/migrations.js')
const { loadDocumentCategories } = require('../dist/documents/categories.js')
const { SqliteDocumentRepository } = require('../dist/documents/repository.js')
const { followUpWorker } = require('../dist/registrations/follow-up-worker.js')
const { OcrRepository } = require('../dist/ocr/repository.js')
const { startOcrService } = require('../dist/ocr/service.js')
const { SqliteRegistrationRepository } = require('../dist/registrations/sqlite-repository.js')
const { ReviewService } = require('../dist/review/service.js')
const { VerificationRepository } = require('../dist/verification/repository.js')
const { scenarios, documentsFor, registrationFor, scannedPdf } = require('../../scripts/demo-fixtures.cjs')
const { createDemoAccounts, apiClient, signIn, prepareCase, approveResolvedCase, uploadForm, waitForExtraction } = require('../../scripts/demo-workflow.cjs')

test('Catalyst scenarios run via authenticated HTTP and the real extraction worker', { timeout: 150_000 }, async (t) => {
  const database = new DatabaseSync(':memory:')
  database.exec('PRAGMA foreign_keys = ON')
  migrateDatabase(database)
  const passwords = await createDemoAccounts(database)
  const ocr = new OcrRepository(database)
  const verification = new VerificationRepository(database)
  const records = new SqliteRegistrationRepository(database)
  const review = new ReviewService(database, verification)
  const app = createApp(records, new SqliteDocumentRepository(database),
    loadDocumentCategories(''), ocr, database,
    { secret: randomBytes(32).toString('hex'), secure: false, origin: 'http://localhost:5173', trustLoopbackProxy: false },
    verification, review)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const stopOcr = startOcrService(ocr)
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await stopOcr()
    database.close()
  })

  const base = `http://127.0.0.1:${server.address().port}`
  const anonymous = apiClient(base, 'http://localhost:5173')
  const officer = apiClient(base, 'http://localhost:5173')
  const reviewer = apiClient(base, 'http://localhost:5173')
  const staff = await signIn(reviewer, 'reviewer', passwords['reviewer'])
  await signIn(officer, 'officer', passwords['officer'])
  await t.test('Excel imports preserve identity, reject invalid batches and compare dates with two documents', async () => {
    const Excel = require('exceljs')
    const root = '/registrations/imports'
    await anonymous(root + '/template', { status: 401 })
    await reviewer(root + '/template', { status: 403 })
    await reviewer(root + '/save', { method: 'POST', status: 403 })
    const book = new Excel.Workbook()
    await book.xlsx.load(await (await officer(root + '/template')).arrayBuffer())
    assert.equal(book.worksheets[0].name, 'Grade 12')
    const sheet = book.addWorksheet('Cohort')
    sheet.addRow(['Synthetic test only'])
    const mapping = { studentId: 1, schoolName: 2, grade: 3, academicYear: 4, studentFullName: 5, dateOfBirth: 6, dateCalendar: 7 }
    sheet.addRow(Object.keys(mapping))
    const student = registrationFor(scenarios[0])
    const row = ['001', student.schoolName, 12, 2026, student.studentFullName, '2010-04-15', 'AD']
    sheet.addRow(row)
    sheet.addRow([...row])
    async function send(action, status = 200) {
      const form = new FormData()
      form.set('file', new Blob([await book.xlsx.writeBuffer()]), 'synthetic.xlsx')
      form.set('sheet', sheet.name)
      form.set('header', '2')
      form.set('mapping', JSON.stringify(mapping))
      return officer(root + '/' + action, { method: 'POST', form, status })
    }
    assert.deepEqual((await send('inspect')).headers, Object.keys(mapping))
    assert.match((await send('save')).rows[1].errors.join(), /Duplicate/)
    sheet.getCell('A4').value = '002'
    sheet.getCell('F4').value = '2010-02-29'
    assert.match((await send('save')).rows[1].errors.join(), /invalid/)
    sheet.getCell('F4').value = { formula: '1+1', result: 2 }
    assert.match((await send('preview')).rows[1].errors.join(), /plain text/)
    sheet.getCell('F4').value = '2010-04-14'
    assert.equal((await send('preview')).rows[0].input.studentId, '001')
    assert.equal((await officer('/registrations')).length, 0)
    const batch = await send('save', 201)
    assert.equal(batch.count, 2)
    sheet.getCell('A3').value = '002'
    sheet.getCell('A4').value = '001'
    assert.ok((await send('save')).rows.every(item => item.errors.length))
    const records = await officer('/registrations')
    assert.equal(records.length, 2)
    const imported = records.find(record => record.studentId === '001')
    assert.deepEqual(imported.importSource, { sheet: 'Cohort', row: 3, batchId: batch.batchId })
    const path = '/registrations/' + imported.id
    await officer(path, { method: 'PUT', data: { ...imported, studentId: '003' }, status: 409 })
    for (const doc of documentsFor(scenarios[0])) {
      const file = await officer(path + '/documents', { method: 'POST', form: uploadForm(doc), status: 201 })
      await waitForExtraction(reviewer, path + '/documents/' + file.id, doc.name)
    }
    await officer(path + '/review/actions', { method: 'POST', data: { action: 'submit', note: '' } })
    const result = await reviewer(path + '/verification', { method: 'POST' })
    const dates = result.report.findings.filter(item => item.field === 'dateOfBirth')
    assert.equal(dates.filter(item => item.status === 'Match').length, 1)
    const discrepancies = dates.filter(item => item.status === 'Mismatch')
    assert.equal(discrepancies.length, 2)
    for (const item of discrepancies) {
      assert.match(item.sources[0].name, /Cohort, row 3/)
      assert.equal(item.sources[0].values[0].calendar, 'AD')
      assert.equal(item.sources[0].values[0].value, '2010-04-15')
    }
  })
  await t.test('document inbox recommends corroborated IDs and waits for officer confirmation', async () => {
    const root = '/registrations/document-inbox'
    await anonymous(root, { status: 401 })
    await reviewer(root, { status: 403 })
    const input = registrationFor({ code: 'QUEUE' })
    const first = await officer('/registrations', { method: 'POST', status: 201, data: { ...input, studentId: '000491' } })
    const second = await officer('/registrations', { method: 'POST', status: 201, data: { ...input, studentId: '000492' } })
    const [identified, ambiguous] = [
      documentsFor({ code: 'MATCH', studentFullName: input.studentFullName, studentId: '000491' })[0],
      documentsFor({ code: 'AMBIGUOUS', studentFullName: input.studentFullName })[0],
    ]
    async function upload(doc) {
      const file = await officer(root, { method: 'POST', status: 201, form: uploadForm(doc) })
      const deadline = Date.now() + 30000
      while (Date.now() < deadline) {
        const row = (await officer(root)).documents.find(row => row.id === file.id)
        if (row.status === 'Failed') assert.fail(row.error)
        if (row.status === 'Completed') return root + '/' + file.id
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      assert.fail('Queue extraction did not complete.')
    }
    const identifiedPath = await upload(identified)
    await officer(root, { method: 'POST', status: 409, form: uploadForm(identified) })
    await reviewer(identifiedPath + '/preview', { status: 403 })
    const preview = await officer(identifiedPath + '/preview')
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), identified.content)
    assert.equal((await officer(identifiedPath + '/matches')).recommendation, first.id)

    const ambiguousPath = await upload(ambiguous)
    const matches = await officer(ambiguousPath + '/matches')
    assert.equal(matches.recommendation, null)
    assert.deepEqual(new Set(matches.options.map(option => option.id)), new Set([first.id, second.id]))
    assert.equal((await officer('/registrations/' + first.id + '/documents')).documents.length, 0)
    await reviewer(identifiedPath + '/assign', { method: 'POST', status: 403, data: { registrationId: first.id } })
    await officer(identifiedPath + '/assign', { method: 'POST', status: 204, data: { registrationId: first.id } })
    await officer(identifiedPath + '/assign', { method: 'POST', status: 409, data: { registrationId: second.id } })
    const assigned = (await officer('/registrations/' + first.id + '/documents')).documents[0]
    const extraction = await reviewer('/registrations/' + first.id + '/documents/' + assigned.id + '/ocr')
    assert.equal(extraction.status, 'Completed')
    assert.match(extraction.originalText, /Student ID: 000491/)
    const workspace = await reviewer('/registrations/' + first.id + '/review')
    assert.equal(workspace.status, 'Documents uploaded')
    assert.ok(workspace.history.some(event => event.kind === 'document_assigned' && event.userId))
    assert.deepEqual((await officer(root)).documents.map(row => row.id), [ambiguousPath.split('/').pop()])
    await officer(ambiguousPath, { method: 'DELETE', status: 204 })
  })
  const approvedDocument = []
  for (const scenario of scenarios) {
    await t.test(`${scenario.code}. ${scenario.title}`, async () => {
      const prepared = await prepareCase(officer, reviewer, scenario)
      if (scenario.code === 'D') {
        assert.ok(prepared.workspace.summary.insufficient > 0)
        assert.equal(prepared.workspace.summary.unresolved, prepared.workspace.summary.insufficient)
        await reviewer(prepared.actionPath, { method: 'POST', status: 409, data: {
          action: 'approve', note: '', reportVersion: prepared.workspace.report.version,
        } })
        return
      }
      if (scenario.code !== 'E') return
      const { path, actionPath, uploaded, workspace } = prepared
      const [document] = uploaded
      const file = `${path}/documents/${document.id}`
      const approve = { action: 'approve', note: '', reportVersion: workspace.report.version }
      await officer(actionPath, { method: 'POST', status: 403, data: approve })
      await reviewer(actionPath, { method: 'POST', status: 403, csrfEnabled: false, data: approve })
      await reviewer(actionPath, { method: 'POST', status: 409, data: approve })
      await anonymous(`${file}/preview`, { status: 401 })
      const preview = await reviewer(`${file}/preview`)
      assert.deepEqual(Buffer.from(await preview.arrayBuffer()), documentsFor(scenario)[0].content)
      const approved = await approveResolvedCase(reviewer, prepared)
      assert.equal(approved.approval.fields.find(({ field }) => field === 'schoolName').value, 'Synthetic Example Academy')
      assert.ok(approved.history.some((event) => event.kind === 'finding_resolved' && event.userId === staff.id))
      assert.ok(approved.history.some((event) => event.toStatus === 'Approved' && event.userId === staff.id))
      await officer(file, { method: 'DELETE', status: 409 })
      await officer(`${path}/documents`, { method: 'POST', form: uploadForm(documentsFor(scenario)[0]), status: 409 })
      await reviewer(`${path}/verification`, { method: 'POST', status: 409 })
      assert.equal((await reviewer(`${file}/ocr`)).readOnly, true)
      approvedDocument.push(file)
    })
  }
  await t.test('image-only PDF uses the OCR fallback and extracts the labeled student name', async () => {
    const record = await officer('/registrations', { method: 'POST', status: 201, data: registrationFor({ code: 'SCAN' }) })
    const path = `/registrations/${record.id}/documents`
    const document = scannedPdf()
    const file = await officer(path, { method: 'POST', status: 201, form: uploadForm(document) })
    const result = await waitForExtraction(reviewer, `${path}/${file.id}`, document.name)
    assert.equal(result.pages[0].source, 'OCR')
    assert.equal(result.candidates.studentName?.[0]?.value, 'Synthetic Mira Sample')
  })
  assert.equal((await officer('/registrations/dashboard')).counts.approved, 1)
  await t.test('student links scope records, expire, and store a single response with evidence', async () => {
    const first = await officer('/registrations', { method: 'POST', status: 201, data: registrationFor({ code: 'STUDENT-A' }) })
    const baseData = { ...registrationFor({ code: 'STUDENT-B' }), dateOfBirth: '2010-04-14', dateCalendar: 'AD' }
    const second = await officer('/registrations', { method: 'POST', status: 201, data: baseData })
    const firstPath = '/registrations/' + first.id + '/student-review'
    const secondPath = '/registrations/' + second.id + '/student-review'
    const issue = path => officer(path, { method: 'POST', status: 201, data: { delivery: 'local' } })
    const student = (token, options = {}, query = '') => fetch(base + '/api/student-review' + query, {
      ...options, headers: { ...options.headers, Authorization: 'Bearer ' + token },
    })
    const send = (token, data) => student(token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    })
    await reviewer(firstPath, { method: 'POST', status: 403, data: {} })
    const { token: firstToken } = await issue(firstPath)
    const expired = await issue(secondPath)
    database.prepare('UPDATE student_invitations SET expires_at = 0 WHERE registration_id = ?').run(second.id)
    assert.equal((await send(expired.token, { mode: 'confirm' })).status, 410)
    const replaced = await issue(secondPath)
    const stale = await issue(secondPath)
    assert.equal((await student(replaced.token)).status, 410)
    await officer('/registrations/' + second.id, { method: 'PUT', data: { ...baseData, grade: '12 Science' } })
    assert.equal((await student(stale.token)).status, 410)
    const { token: secondToken } = await issue(secondPath)
    const view = await (await student(firstToken, {}, '?registrationId=' + second.id)).json()
    assert.equal(view.values.studentFullName, first.studentFullName)
    assert.equal(view.values.phone, undefined)
    assert.equal((await student(firstToken)).status, 200)
    const replies = await Promise.all([send(firstToken, { mode: 'confirm' }), send(firstToken, { mode: 'confirm' })])
    assert.deepEqual(replies.map(reply => reply.status).sort(), [201, 409])
    const [pdf] = documentsFor(scenarios[0])
    const form = new FormData()
    form.set('response', JSON.stringify({ mode: 'correct', note: 'Synthetic correction',
      changes: { dateOfBirth: '2010-04-15', dateCalendar: 'AD' } }))
    form.set('file', new Blob([pdf.content], { type: pdf.type }), pdf.name)
    const submitted = await student(secondToken, { method: 'POST', body: form })
    assert.equal(submitted.status, 201)
    const { receipt } = await submitted.json()
    const { invitations } = await reviewer(secondPath)
    const reply = invitations[0]
    assert.equal(reply.response.receipt, receipt)
    assert.equal(reply.response.original.dateOfBirth, '2010-04-14')
    assert.equal(reply.response.changes.dateOfBirth, '2010-04-15')
    const file = '/files/' + reply.fileId
    await reviewer(firstPath + file, { status: 404 })
    await anonymous(secondPath + file, { status: 401 })
    const downloaded = await reviewer(secondPath + file)
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), pdf.content)
    assert.equal((await officer('/registrations/' + second.id)).dateOfBirth, '2010-04-14')
    const revoked = await issue(secondPath)
    await officer(secondPath, { method: 'DELETE', status: 204 })
    assert.equal((await student(revoked.token)).status, 410)
    assert.equal((await student(secondToken)).status, 409)
    assert.equal((await reviewer('/registrations/follow-up?task=proposal')).items[0].id, second.id)
    const path = '/registrations/' + second.id
    const evidence = await officer(path + '/documents', { method: 'POST', status: 201, form: uploadForm(pdf) })
    await waitForExtraction(reviewer, path + '/documents/' + evidence.id, pdf.name)
    await officer(path + '/review/actions', { method: 'POST', data: { action: 'submit', note: '' } })
    const worker = followUpWorker(database, records, verification, review)
    for (let i = 0; i < 15 && !verification.load(second.id); i++) await worker.runOnce()
    const workspace = await reviewer(path + '/review')
    assert.ok(workspace.report.findings.some(finding => finding.sources.some(source => source.origin === 'Student proposal')))
    await reviewer(path + '/review/actions', { method: 'POST', status: 409, data: {
      action: 'approve', note: '', reportVersion: workspace.report.version,
    } })
    const decisionPath = secondPath + '/' + reply.id + '/decision'
    const decision = { choices: { dateOfBirth: 'accept' }, note: 'Compared synthetic supporting evidence.' }
    await officer(decisionPath, { method: 'POST', status: 403, data: decision })
    const oldVersion = 'outdated'
    await reviewer(decisionPath, { method: 'POST', status: 409, data: { ...decision, evidenceVersion: oldVersion } })
    const fresh = await reviewer(secondPath)
    await reviewer(decisionPath, { method: 'POST', status: 204, data: { ...decision, evidenceVersion: fresh.evidenceVersion } })
    assert.equal((await reviewer(path)).dateOfBirth, '2010-04-15')
    const decided = (await reviewer(secondPath)).invitations.find(item => item.id === reply.id)
    assert.equal(decided.decision.decisions.dateOfBirth, 'accept')
    assert.equal((await reviewer(path + '/review')).report.stale, true)
    for (let i = 0; i < 15 && verification.load(second.id).version === workspace.report.version; i++) await worker.runOnce()
    const verified = await reviewer(path + '/review')
    assert.equal(verified.report.stale, false)
    assert.notEqual(verified.report.version, workspace.report.version)
    assert.equal((await reviewer('/registrations/follow-up?task=proposal')).items.length, 0)
  })
  await t.test('durable reminders dispatch once and stop after a student reply', async () => {
    const record = await officer('/registrations', { method: 'POST', status: 201,
      data: { ...registrationFor({ code: 'REMINDER' }), phone: '+15550101999' } })
    const path = '/registrations/' + record.id + '/student-review'
    const invite = await officer(path, { method: 'POST', status: 201, data: { delivery: 'local' } })
    const now = Date.now()
    database.prepare("UPDATE student_invitations SET delivery_status = 'Accepted by SMS provider' WHERE registration_id = ?").run(record.id)
    database.prepare('UPDATE student_reminders SET due_at = ? WHERE invitation_id IN (SELECT sequence FROM student_invitations WHERE registration_id = ?)').run(now, record.id)
    const delivery = []
    const send = async (...values) => { delivery.push(values); return true }
    await followUpWorker(database, records, verification, review, send).runOnce(now)
    await followUpWorker(database, records, verification, review, send).runOnce(now)
    assert.equal(delivery.length, 1)
    assert.match(delivery[0][1], /link your school sent earlier/)
    assert.equal((await reviewer(path)).invitations[0].reminder, 'Accepted by SMS provider')
    const newer = await officer(path, { method: 'POST', status: 201, data: { delivery: 'local' } })
    const posted = await fetch(base + '/api/student-review', { method: 'POST',
      headers: { Authorization: 'Bearer ' + newer.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'confirm' }),
    })
    assert.equal(posted.status, 201)
    assert.equal((await officer(path)).invitations[0].reminder, 'Cancelled')
    await followUpWorker(database, records, verification, review, send).runOnce(newer.expiresAt - 1000)
    assert.equal(delivery.length, 1)
    assert.ok(invite.token)
  })
  await t.test('final reconciliation flags the original date cell and omitted students', async () => {
    const Excel = require('exceljs')
    const root = '/registrations/submissions'
    const template = await officer('/registrations/imports/template')
    const original = new Excel.Workbook()
    await original.xlsx.load(await template.arrayBuffer())
    const sheet = original.worksheets[0]
    const fixtures = [
      { code: 'FINAL-A', studentFullName: 'Synthetic Final A', studentId: '00041', date: '2010-04-15' },
      { code: 'FINAL-B', studentFullName: 'Synthetic Final B', studentId: '00042', date: '2010-04-14' },
    ]
    for (const fixture of fixtures) {
      sheet.addRow([fixture.studentId, fixture.studentFullName, 'Synthetic Final Academy', '12', '2026', '', '', '', fixture.date, 'AD'])
    }
    const input = new FormData()
    input.set('file', new Blob([await original.xlsx.writeBuffer()]), 'original-cohort.xlsx')
    input.set('mapping', JSON.stringify({ studentId: 1, studentFullName: 2, schoolName: 3, grade: 4,
      academicYear: 5, dateOfBirth: 9, dateCalendar: 10 }))
    const batch = await officer('/registrations/imports/save', { method: 'POST', status: 201, form: input })
    const query = '?cohort=batch-' + batch.batchId
    const initial = await officer(root + '/status' + query)
    assert.equal(initial.state, 'Unchecked')
    assert.equal(initial.blockers.filter(issue => issue.code === 'unapproved').length, 2)
    await anonymous(root + '/status' + query, { status: 401 })
    await officer(root + '/export' + query, { status: 409 })
    for (const fixture of fixtures) {
      const student = (await officer('/registrations')).find(row => row.studentId === fixture.studentId)
      const path = '/registrations/' + student.id
      const docs = documentsFor({ ...fixture, changes: { dateOfBirth: '2067-01-01 (B.S.)' } })
      for (const doc of docs) {
        const file = await officer(path + '/documents', { method: 'POST', status: 201, form: uploadForm(doc) })
        await waitForExtraction(reviewer, path + '/documents/' + file.id, doc.name)
      }
      const review = path + '/review/actions'
      await officer(review, { method: 'POST', data: { action: 'submit', note: '' } })
      await reviewer(path + '/verification', { method: 'POST' })
      const { report } = await reviewer(path + '/review')
      for (const finding of report.findings.filter(item => item.mandatory)) {
        const choice = finding.status === 'Insufficient information' ? { kind: 'acknowledge' } :
          finding.field === 'dateOfBirth' ? { kind: 'evidence', sourceIndex: finding.sources.findIndex(source => source.documentId), valueIndex: 0 } :
            { kind: 'keep' }
        // Both birth-date findings must reuse the same accepted value and calendar.
        if (finding.field === 'dateOfBirth' && report.findings.some(item => item.mandatory &&
          item.field === 'dateOfBirth' && item.status !== 'Insufficient information' && item.index < finding.index)) choice.kind = 'reuse'
        await reviewer(review, { method: 'POST', data: { action: 'resolve', reportVersion: report.version,
          findingIndex: finding.index, choice, note: 'Synthetic submission verification evidence reviewed.' } })
      }
      await reviewer(review, { method: 'POST', data: { action: 'approve', reportVersion: report.version, note: '' } })
    }
    async function check(workbook, name) {
      const form = new FormData()
      form.set('file', new Blob([await workbook.xlsx.writeBuffer()]), name)
      return officer(root + '/check' + query, { method: 'POST', form, status: 201 })
    }
    // Older approval snapshots could omit the calendar on an unchanged form value.
    const legacy = (await officer('/registrations')).find(row => row.studentId === '00042')
    const saved = JSON.parse(database.prepare('SELECT snapshot_json AS snapshot FROM registration_approvals WHERE registration_id = ?').get(legacy.id).snapshot)
    delete saved.fields.find(field => field.field === 'dateOfBirth').calendar
    database.prepare('UPDATE registration_approvals SET snapshot_json = ? WHERE registration_id = ?').run(JSON.stringify(saved), legacy.id)
    const old = await check(original, 'original-cohort.xlsx')
    assert.equal(old.passed, false)
    assert.ok(old.issues.some(issue => issue.code === 'reverted-value' && issue.cell === 'I2' &&
      issue.expected === '2010-04-14 AD' && issue.supplied === '2010-04-15 AD'))
    const file = await officer(root + '/export' + query)
    const final = new Excel.Workbook()
    await final.xlsx.load(await file.arrayBuffer())
    const exported = final.worksheets[0]
    assert.equal(exported.getCell('A2').value, '00041')
    assert.equal(exported.getCell('I2').value, '2010-04-14')
    assert.equal(exported.getCell('J2').value, 'AD')
    const secondRow = exported.getRow(3).values.slice(1)
    exported.getRow(3).values = exported.getRow(2).values
    exported.getRow(2).values = secondRow
    const passed = await check(final, 'corrected.xlsx')
    assert.equal(passed.passed, true)
    assert.equal((await officer(root + '/status' + query)).state, 'Ready')
    assert.notEqual(old.fileHash, passed.fileHash)
    await anonymous(root + '/reports/' + passed.id, { status: 401 })
    assert.equal((await reviewer(root + '/reports/' + passed.id)).fileHash, passed.fileHash)
    exported.getCell('J2').value = ''
    const ambiguous = await check(final, 'missing-calendar.xlsx')
    assert.ok(ambiguous.issues.some(issue => issue.code === 'ambiguous-date' && issue.cell === 'J2'))
    exported.getCell('J2').value = 'AD'
    exported.getCell('D2').value = { formula: '5+7', result: 12 }
    assert.ok((await check(final, 'formula.xlsx')).issues.some(issue => issue.code === 'unsupported-cell' && issue.cell === 'D2'))
    exported.getCell('D2').value = '12'
    exported.addRow(exported.getRow(2).values.slice(1))
    exported.addRow(['99999', 'Synthetic Extra', 'Synthetic Final Academy', '12', '2026'])
    const extra = await check(final, 'duplicate-and-extra.xlsx')
    assert.ok(extra.issues.some(issue => issue.code === 'duplicate-row' && issue.cell === 'A4'))
    assert.ok(extra.issues.some(issue => issue.code === 'extra-row' && issue.cell === 'A5'))
    assert.equal(exported.getCell('A2').value, '00042')
    for (const row of [3, 4, 5]) exported.getRow(row).values = []
    const missing = await check(final, 'missing-student.xlsx')
    assert.ok(missing.issues.some(issue => issue.code === 'missing-row' && issue.studentId === '00041'))
    assert.equal((await officer(root + '/status' + query)).state, 'Issues found')
  })
  await reviewer('/auth/logout', { method: 'POST', status: 204 })
  await reviewer(`${approvedDocument[0]}/preview`, { status: 401 })
})
