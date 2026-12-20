const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { setTimeout: pause } = require('node:timers/promises')
const { backend, registrationFor, documentsFor } = require('./demo-fixtures.cjs')

const accounts = [
  ['admin', 'Administrator'],
  ['officer', 'Registration Officer'],
  ['reviewer', 'Reviewer'],
]

async function createDemoAccounts(database, { adminPassword } = {}) {
  const { AuthRepository } = backend('./dist/auth/repository.js')
  const { hashPassword } = backend('./dist/auth/passwords.js')
  const users = new AuthRepository(database)
  const passwords = {}
  for (const [username, role] of accounts) {
    const password = username === 'admin' && adminPassword ? adminPassword : randomBytes(18).toString('base64url')
    const user = users.create({ username, role, displayName: role }, await hashPassword(password))
    assert.ok(user, `Could not create ${username} in the isolated demo database.`)
    passwords[username] = password
  }
  return passwords
}

function apiClient(base, origin = base) {
  let cookie
  let csrf
  return async function request(path, { method = 'GET', data, form, status = 200, csrfEnabled = true, requestOrigin = origin } = {}) {
    const headers = new Headers({ Origin: requestOrigin })
    if (cookie) headers.set('Cookie', cookie)
    if (csrfEnabled && csrf) headers.set('X-CSRF-Token', csrf)
    if (data !== undefined) headers.set('Content-Type', 'application/json')
    const response = await fetch(`${base}/api${path}`, {
      method, headers, body: form ?? (data === undefined ? undefined : JSON.stringify(data)),
      signal: AbortSignal.timeout(15_000),
    })
    assert.equal(response.status, status, `${method} ${path} returned ${response.status}, expected ${status}.`)
    const assigned = response.headers.get('set-cookie')
    if (assigned) cookie = assigned.split(';', 1)[0]
    if (response.status === 204) return
    if (!response.headers.get('content-type')?.includes('application/json')) return response
    const values = await response.json()
    if (values.csrfToken) csrf = values.csrfToken
    return values
  }
}

async function signIn(request, username, password) {
  await request('/auth/session')
  const session = await request('/auth/login', { method: 'POST', data: { username, password } })
  assert.equal(session.user.username, username)
  return session.user
}

function uploadForm(document) {
  const form = new FormData()
  form.set('categoryId', 'previous-academic-record')
  form.set('file', new Blob([document.content], { type: document.type }), document.name)
  return form
}

async function waitForExtraction(request, path, fileName) {
  const deadline = Date.now() + 130_000
  do {
    const extraction = await request(`${path}/ocr`)
    if (extraction.status === 'Completed') return extraction
    if (extraction.status === 'Failed') throw new Error(`Extraction failed for ${fileName}: ${extraction.error}`)
    await pause(400)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for extraction of ${fileName}.`)
}

async function prepareCase(officer, reviewer, scenario, documents = documentsFor(scenario)) {
  const record = await officer('/registrations', { method: 'POST', status: 201, data: registrationFor(scenario) })
  assert.equal(record.status, 'Draft')
  const path = `/registrations/${record.id}`
  const actionPath = `${path}/review/actions`
  const uploaded = []
  for (const document of documents) {
    uploaded.push(await officer(`${path}/documents`, { method: 'POST', status: 201, form: uploadForm(document) }))
  }
  assert.equal((await officer(path)).status, 'Documents uploaded')
  assert.equal((await officer(actionPath, { method: 'POST', data: { action: 'submit', note: '' } })).status, 'Verification pending')

  for (const [index, file] of uploaded.entries()) {
    const result = await waitForExtraction(reviewer, `${path}/documents/${file.id}`, file.originalName)
    const scanned = documents[index].type === 'image/png'
    assert.equal(result.pages[0].source, scanned ? 'OCR' : 'Embedded PDF text')
    assert.ok(result.originalText.trim(), `No extracted text for ${file.originalName}.`)
    if (scanned) {
      assert.deepEqual(result.candidates, {})
    } else {
      assert.equal(result.pages[0].confidence, null)
      assert.match(result.originalText, /SYNTHETIC DEMO/u)
    }
  }

  const verified = await reviewer(`${path}/verification`, { method: 'POST' })
  assert.equal(verified.status, 'Under review')
  assert.equal(verified.report.ai, 'Unavailable')
  const [field, status] = scenario.expected
  assert.ok(verified.report.findings.some((finding) => finding.field === field && finding.status === status),
    `Expected ${field}: ${status} in scenario ${scenario.code}.`)
  if (scenario.code === 'A') {
    assert.equal(verified.report.findings.length, 9)
    assert.ok(verified.report.findings.every((finding) => finding.status === 'Match'))
  }
  return { record, path, actionPath, uploaded, workspace: await reviewer(`${path}/review`) }
}

async function approveResolvedCase(reviewer, prepared) {
  const { actionPath, workspace } = prepared
  const reportVersion = workspace.report.version
  for (const finding of workspace.report.findings.filter(({ mandatory }) => mandatory)) {
    if (finding.resolution) continue
    await reviewer(actionPath, {
      method: 'POST', data: {
        action: 'resolve', reportVersion, findingIndex: finding.index,
        choice: { kind: finding.status === 'Insufficient information' ? 'acknowledge' : 'keep' },
        note: 'Synthetic exercise: compared both copies and recorded the school discrepancy.',
      },
    })
  }
  const approved = await reviewer(actionPath, {
    method: 'POST', data: { action: 'approve', reportVersion, note: 'Approved for the synthetic demonstration.' },
  })
  assert.equal(approved.status, 'Approved')
  assert.equal(approved.summary.unresolved, 0)
  assert.ok(approved.summary.resolved > 0)
  return approved
}

module.exports = { createDemoAccounts, apiClient, signIn, uploadForm, waitForExtraction, prepareCase, approveResolvedCase }
