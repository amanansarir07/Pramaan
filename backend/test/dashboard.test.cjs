const assert = require('node:assert/strict')
const { test } = require('node:test')
const { DatabaseSync } = require('node:sqlite')
const { migrateDatabase } = require('../dist/database/migrations.js')
const { RegistrationWorkspaceRepository } = require('../dist/registrations/workspace-repository.js')

function useDatabase(t) {
  const database = new DatabaseSync(':memory:')
  database.exec('PRAGMA foreign_keys = ON')
  t.after(() => database.close())
  migrateDatabase(database)
  const create = database.prepare(`
    INSERT INTO registrations(id, student_full_name, school_name, grade, academic_year, status, created_at, updated_at)
    VALUES (?, ?, ?, '7', '2026', 'Draft', ?, ?)
  `)
  const upload = database.prepare(`
    INSERT INTO registration_documents(id, registration_id, category_id, category_label, original_name, stored_name,
      media_type, size_bytes, uploaded_at, content)
    VALUES (?, ?, 'other', 'Other', 'synthetic.pdf', ?, 'application/pdf', 1, ?, X'00')
  `)
  const stage = database.prepare('UPDATE registration_workflow SET status = ? WHERE registration_id = ?')
  const date = '2026-01-01T10:00:00.000Z'
  function add(id, path = [], extraction = 'Pending', name = 'Synthetic ' + id, school = 'Example School') {
    create.run(id, name, school, date, date)
    if (!path.length) return
    upload.run(id + '-doc', id, id + '.pdf', date)
    database.prepare('UPDATE document_extractions SET status = ? WHERE document_id = ?').run(extraction, id + '-doc')
    for (const status of path) stage.run(status, id)
  }
  return { database, add, workspace: new RegistrationWorkspaceRepository(database) }
}

test('dashboard totals and activity are read from SQLite, with a different queue for each staff role', (t) => {
  const { workspace, add } = useDatabase(t)
  assert.equal(workspace.dashboard('Reviewer').counts.total, 0)
  assert.deepEqual(workspace.dashboard('Reviewer').activity, [])
  add('draft')
  add('submit', ['Documents uploaded'])
  add('blocked', ['Verification pending'], 'Failed')
  add('verify', ['Verification pending'], 'Completed')
  add('review', ['Verification pending', 'Under review'], 'Completed')
  add('corrections', ['Verification pending', 'Corrections required'], 'Completed')
  add('approved', ['Verification pending', 'Under review', 'Approved'], 'Completed')
  const officer = workspace.dashboard('Registration Officer')
  const reviewer = workspace.dashboard('Reviewer')
  assert.deepEqual({ ...officer.counts }, { total: 7, awaitingVerification: 2, correctionsRequired: 1, awaitingReview: 1, approved: 1 })
  assert.deepEqual(reviewer.counts, officer.counts)
  assert.deepEqual(officer.attention.map(({ task }) => task), ['corrections', 'extraction', 'submit'])
  assert.deepEqual(reviewer.attention.map(({ task }) => task), ['review', 'extraction', 'verification'])
  assert.equal(reviewer.attention[1].failedDocumentId, 'blocked-doc')
  assert.equal(officer.activity[0].registrationId, 'approved')
  assert.equal(officer.activity[0].toStatus, 'Approved')
  assert.equal(officer.activity.length, 8)
})

test('registration search, status, order and pagination compose without dropping records', (t) => {
  const { workspace, add } = useDatabase(t)
  for (let i = 1; i <= 12; i++) add(`case-${i}`, [], 'Pending', `Synthetic ${String(i).padStart(2, '0')}`)
  add('CASE-DRAFT', [], 'Pending', 'Émile Sample', 'North  Academy')
  add('approved', ['Verification pending', 'Under review', 'Approved'], 'Completed')
  const list = (options) => workspace.list({ q: '', sort: 'newest', page: 1, ...options })
  assert.equal(list({ status: 'Draft' }).total, 13)
  assert.equal(list({ status: 'Approved' }).total, 1)
  assert.equal(list({ sort: 'oldest' }).items[0].id, 'case-1')
  assert.equal(list({ sort: 'school', page: 2 }).items.at(-1).schoolName, 'North  Academy')
  assert.equal(list({ status: 'Draft', q: 'synthetic', sort: 'student' }).items[0].studentFullName, 'Synthetic 01')
  const second = list({ status: 'Draft', q: 'synthetic', sort: 'student', page: 2 })
  assert.deepEqual(second.items.map(({ id }) => id), ['case-11', 'case-12'])
  assert.equal(second.pages, 2)
  assert.equal(list({ page: 9999 }).page, 2)
  assert.equal(list({ q: 'émile' }).items[0].id, 'CASE-DRAFT')
  assert.equal(list({ q: 'north academy' }).total, 1)
  assert.equal(list({ q: 'CASE-DRAFT' }).total, 1)
  assert.equal(list({ q: '%' }).total, 0)
})
