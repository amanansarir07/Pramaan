const assert = require('node:assert/strict')
const { once } = require('node:events')
const { randomBytes } = require('node:crypto')
const { test } = require('node:test')
const { DatabaseSync } = require('node:sqlite')
const { createApp } = require('../dist/app.js')
const { AuthRepository } = require('../dist/auth/repository.js')
const { hashPassword } = require('../dist/auth/passwords.js')
const { migrateDatabase } = require('../dist/database/migrations.js')
const { loadDocumentCategories } = require('../dist/documents/categories.js')
const { SqliteDocumentRepository } = require('../dist/documents/repository.js')
const { OcrRepository } = require('../dist/ocr/repository.js')
const { SqliteRegistrationRepository } = require('../dist/registrations/sqlite-repository.js')
const { ReviewService } = require('../dist/review/service.js')
const { VerificationRepository } = require('../dist/verification/repository.js')

test('authenticated role, session, document and audit boundaries', async (t) => {
  const database = new DatabaseSync(':memory:')
  database.exec('PRAGMA foreign_keys = ON')
  migrateDatabase(database)
  const users = new AuthRepository(database)
  const accounts = {}
  for (const [username, role] of [['demo-admin', 'Administrator'], ['demo-officer', 'Registration Officer'], ['demo-reviewer', 'Reviewer']]) {
    const password = randomBytes(16).toString('hex')
    const hash = await hashPassword(password)
    assert.ok(hash.startsWith('scrypt-131072-8-1$') && !hash.includes(password))
    accounts[username] = { password, user: users.create({ username, displayName: username, role }, hash) }
  }

  const verification = new VerificationRepository(database)
  const application = createApp(new SqliteRegistrationRepository(database), new SqliteDocumentRepository(database),
    loadDocumentCategories(), new OcrRepository(database), database,
    { secret: randomBytes(32).toString('hex'), secure: false, origin: 'http://localhost:5173', trustLoopbackProxy: false },
    verification, new ReviewService(database, verification))
  const server = application.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    database.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api'
  async function request(path, { session, method = 'GET', data, form, csrf = true, headers = {} } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...headers,
        ...(session?.cookie ? { Cookie: session.cookie } : {}),
        ...(csrf && session?.token ? { 'X-CSRF-Token': session.token } : {}),
        ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: form ?? (data === undefined ? undefined : JSON.stringify(data)),
    })
    return response
  }
  async function anonymous() {
    const response = await request('/auth/session')
    const cookie = response.headers.get('set-cookie')
    assert.ok(cookie?.includes('HttpOnly') && cookie.includes('SameSite=Strict'))
    const body = await response.json()
    assert.equal(body.user, null)
    return { cookie: cookie.split(';')[0], token: body.csrfToken }
  }
  async function login(username) {
    const session = await anonymous()
    const response = await request('/auth/login', {
      method: 'POST', session, data: { username, password: accounts[username].password },
    })
    assert.equal(response.status, 200)
    const cookie = response.headers.get('set-cookie').split(';')[0]
    const data = await response.json()
    assert.ok(cookie !== session.cookie && data.csrfToken !== session.token)
    assert.equal(data.user.username, username)
    return { cookie, token: data.csrfToken, user: data.user }
  }

  for (const path of ['/registrations', '/registrations/dashboard', '/registrations/workspace', '/registrations/guessed-id/documents', '/registrations/guessed-id/documents/guessed-id/preview',
    '/registrations/guessed-id/documents/guessed-id/ocr', '/registrations/guessed-id/verification', '/users']) {
    assert.equal((await request(path)).status, 401, path)
  }
  const preLogin = await anonymous()
  assert.equal((await request('/auth/login', { method: 'POST', session: preLogin, csrf: false, data: {} })).status, 403)
  assert.equal((await request('/auth/login', { method: 'POST', session: preLogin, data: { username: 'wrong-test' },
    headers: { Origin: 'https://different.example' } })).status, 403)

  const admin = await login('demo-admin')
  const officer = await login('demo-officer')
  const reviewer = await login('demo-reviewer')
  assert.equal((await request('/registrations', { session: admin })).status, 403)
  assert.equal((await request('/registrations/dashboard', { session: admin })).status, 403)
  assert.equal((await request('/registrations/workspace', { session: admin })).status, 403)
  assert.equal((await request('/registrations/workspace?sort=invalid', { session: officer })).status, 400)
  assert.equal((await request('/registrations/workspace?page=0', { session: officer })).status, 400)
  assert.equal((await request('/users', { session: reviewer })).status, 403)
  const list = await (await request('/users', { session: admin })).json()
  assert.equal(list.length, 3)
  assert.ok(list.every((user) => !('passwordHash' in user) && !('version' in user)))
  assert.equal((await request('/users/' + admin.user.id, { session: admin, method: 'PUT',
    data: { displayName: 'Admin', role: 'Reviewer', active: true } })).status, 409)

  const info = { studentFullName: 'Synthetic Auth Student', schoolName: 'Synthetic School', grade: '7', academicYear: '2026' }
  assert.equal((await request('/registrations', { session: reviewer, method: 'POST', data: info })).status, 403)
  assert.equal((await request('/registrations', { session: officer, method: 'POST', csrf: false, data: info })).status, 403)
  const created = await request('/registrations', { session: officer, method: 'POST', data: info })
  assert.equal(created.status, 201)
  const record = await created.json()
  const path = '/registrations/' + record.id
  assert.equal((await request(path, { session: reviewer, method: 'PUT', data: info })).status, 403)
  assert.equal((await request(path, { session: officer, method: 'PUT', data: { ...info, grade: '8' } })).status, 200)
  assert.equal((await request(path + '/verification', { session: officer, method: 'POST' })).status, 403)
  assert.equal((await request(path + '/review/actions', { session: officer, method: 'POST',
    data: { action: 'request-corrections', note: 'Synthetic note' } })).status, 403)

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=', 'base64')
  function upload() {
    const form = new FormData()
    form.append('categoryId', 'other')
    form.append('file', new Blob([png], { type: 'image/png' }), 'synthetic-auth.png')
    return form
  }
  assert.equal((await request(path + '/documents', { session: reviewer, method: 'POST', form: upload() })).status, 403)
  const uploaded = await request(path + '/documents', { session: officer, method: 'POST', form: upload() })
  assert.equal(uploaded.status, 201)
  const document = await uploaded.json()
  const file = path + '/documents/' + document.id
  assert.equal((await request(file + '/preview')).status, 401)
  assert.equal((await request(file + '/preview', { session: admin })).status, 403)
  const preview = await request(file + '/preview', { session: reviewer })
  assert.equal(preview.status, 200)
  assert.equal(preview.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), png)
  assert.equal((await request(file + '/ocr', { session: reviewer })).status, 200)
  assert.equal((await request(file + '/ocr/review', { session: officer, method: 'PUT', data: {} })).status, 403)
  assert.equal((await request(file, { session: reviewer, method: 'DELETE' })).status, 403)
  assert.equal((await request(path + '/review/actions', { method: 'POST', session: reviewer,
    data: { action: 'note', reviewer: 'Spoofed name', note: 'Synthetic reviewer note.' } })).status, 200)
  const audit = (await (await request(path + '/review', { session: reviewer })).json()).history
  assert.ok(audit.some((event) => event.kind === 'review_note' && event.userId === reviewer.user.id && event.actor === 'demo-reviewer'))
  assert.ok(audit.some((event) => event.kind === 'document_uploaded' && event.userId === officer.user.id))
  assert.ok(audit.some((event) => event.kind === 'registration_updated' && event.userId === officer.user.id))

  assert.equal((await request('/auth/logout', { session: reviewer, method: 'POST', csrf: false })).status, 403)
  assert.equal((await request('/auth/logout', { session: reviewer, method: 'POST' })).status, 204)
  assert.equal((await request(file + '/preview', { session: reviewer })).status, 401)
  database.prepare("UPDATE auth_sessions SET expires_at = 0 WHERE json_extract(data, '$.userId') = ?").run(officer.user.id)
  assert.equal((await request(path, { session: officer })).status, 401)

  const nextOfficer = await login('demo-officer')
  const newPassword = randomBytes(16).toString('hex')
  assert.equal((await request('/users/' + officer.user.id, { session: admin, method: 'PUT',
    data: { displayName: 'Demo Officer', role: 'Registration Officer', active: false, password: newPassword } })).status, 204)
  assert.equal((await request(path, { session: nextOfficer })).status, 401)
  const locked = await anonymous()
  for (let index = 0; index < 9; index++) {
    const response = await request('/auth/login', {
      session: locked, method: 'POST', data: { username: 'synthetic-rate-test', password: 'synthetic-incorrect-value' },
    })
    assert.equal(response.status, index === 8 ? 429 : 401)
  }
})
