const assert = require('node:assert/strict')
const { writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const { backend, documentsFor, registrationFor, visionFixture } = require('./demo-fixtures.cjs')
const { uploadForm } = require('./demo-workflow.cjs')

async function runGrade12Rehearsal({ officer, reviewer, api, origin, directory }) {
  const scenario = { code: 'REHEARSAL', studentId: '00017', studentFullName: 'Synthetic Anika Sample',
    changes: { dateOfBirth: '2067-01-01 (B.S.)' } }
  const record = registrationFor(scenario)
  const Excel = backend('exceljs')
  const workbook = new Excel.Workbook()
  const template = await officer('/registrations/imports/template')
  await workbook.xlsx.load(await template.arrayBuffer())
  const worksheet = workbook.worksheets[0]
  worksheet.getCell('L1').value = null
  worksheet.addRow([scenario.studentId, record.studentFullName, record.schoolName, record.grade,
    record.academicYear, '', '', '', '2010-04-15', 'AD'])
  const original = Buffer.from(await workbook.xlsx.writeBuffer())
  function upload(bytes, filename) {
    const form = new FormData()
    form.set('file', new Blob([bytes]), filename)
    return form
  }
  const form = upload(original, '01-original-grade-12.xlsx')
  form.set('mapping', JSON.stringify({
    studentId: 1, studentFullName: 2, schoolName: 3, grade: 4, academicYear: 5, dateOfBirth: 9, dateCalendar: 10,
  }))
  const batch = await officer('/registrations/imports/save', { method: 'POST', status: 201, form })
  const [student] = await officer('/registrations')
  const path = '/registrations/' + student.id
  const inbox = '/registrations/document-inbox'
  const documents = documentsFor(scenario)
  for (const document of documents) {
    const created = await officer(inbox, { method: 'POST', status: 201, form: uploadForm(document) })
    const deadline = Date.now() + 120000
    while (true) {
      const queued = (await officer(inbox)).documents.find(row => row.id === created.id)
      if (queued?.status === 'Completed') break
      assert.ok(queued && queued.status !== 'Failed' && Date.now() < deadline, 'Synthetic evidence extraction did not complete.')
      await pause(400)
    }
    const matches = await officer(inbox + '/' + created.id + '/matches')
    const candidate = matches.options.find(option => option.id === student.id)
    assert.ok(candidate?.reasons.includes('Student ID matches'), 'The queue did not find the synthetic student ID.')
    assert.ok(candidate.conflicts.includes('Birth date differs'), 'The queue did not surface the deliberate date conflict.')
    assert.equal(matches.recommendation, null, 'Conflicting candidates require staff confirmation.')
    await officer(inbox + '/' + created.id + '/assign', { method: 'POST', status: 204, data: { registrationId: student.id } })
    await writeFile(join(directory, 'documents', document.name), document.content, { flag: 'wx' })
  }
  const studentReview = path + '/student-review'
  const invite = await officer(studentReview, { method: 'POST', status: 201, data: { delivery: 'local' } })
  const headers = { Authorization: 'Bearer ' + invite.token, Origin: origin, 'Content-Type': 'application/json' }
  const view = await fetch(api + '/api/student-review', { headers, signal: AbortSignal.timeout(10000) })
  assert.equal(view.status, 200)
  assert.equal((await view.json()).values.dateOfBirth, '2010-04-15')
  const reply = await fetch(api + '/api/student-review', {
    method: 'POST', headers, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ mode: 'correct', changes: { dateOfBirth: '2010-04-14' }, note: 'Synthetic correction from both supporting documents.' }),
  })
  assert.equal(reply.status, 201)
  const { receipt } = await reply.json()
  const review = await reviewer(studentReview)
  const [correction] = review.invitations
  assert.equal(correction.reminder, 'Cancelled')
  assert.equal(correction.response.receipt, receipt)
  await reviewer(studentReview + '/' + correction.id + '/decision', {
    method: 'POST', status: 204, data: { evidenceVersion: review.evidenceVersion,
      choices: { dateOfBirth: 'accept' }, note: 'Compared the synthetic evidence and accepted the corrected date.' },
  })
  const actions = path + '/review/actions'
  await officer(actions, { method: 'POST', data: { action: 'submit', note: '' } })
  await reviewer(path + '/verification', { method: 'POST' })
  const verified = await reviewer(path + '/review')
  assert.equal(verified.summary.unresolved, 0)
  await reviewer(actions, { method: 'POST', data: {
    action: 'approve', reportVersion: verified.report.version, note: 'Approved for the synthetic Grade 12 rehearsal.',
  } })
  const submission = '/registrations/submissions'
  const cohort = '?cohort=batch-' + batch.batchId
  const check = (bytes, filename) => officer(submission + '/check' + cohort, {
    method: 'POST', status: 201, form: upload(bytes, filename),
  })
  const failed = await check(original, '01-original-grade-12.xlsx')
  assert.equal(failed.passed, false)
  assert.ok(failed.issues.some(issue => issue.cell === 'I2' && issue.code === 'reverted-value'))
  const exported = await officer(submission + '/export' + cohort)
  const corrected = Buffer.from(await exported.arrayBuffer())
  const passed = await check(corrected, '02-approved-grade-12.xlsx')
  assert.equal(passed.passed, true)
  for (const [name, bytes] of [
    ['01-original-grade-12.xlsx', original], ['02-approved-grade-12.xlsx', corrected],
    ['01-original-report.json', JSON.stringify(failed, null, 2)], ['02-approved-report.json', JSON.stringify(passed, null, 2)],
  ]) await writeFile(join(directory, name), bytes, { flag: 'wx' })
  await writeFile(join(directory, 'documents', 'synthetic-vision-layout.png'), visionFixture(), { flag: 'wx' })
  return {
    title: 'Grade 12 birth-date correction',
    registration: origin + '/#registrations/' + student.id,
    submission: origin + '/#submission?cohort=batch-' + batch.batchId,
    status: 'Approved',
    checks: { original: failed.id, corrected: passed.id, discrepancyCell: 'I2', reminder: correction.reminder },
  }
}

module.exports = { runGrade12Rehearsal }
