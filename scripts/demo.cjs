const { spawn } = require('node:child_process')
const { createHash, randomBytes } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { once } = require('node:events')
const { constants } = require('node:fs')
const { access, lstat, mkdir, readFile, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { createRequire } = require('node:module')
const { setTimeout: pause } = require('node:timers/promises')
const { runGrade12Rehearsal } = require('./grade12-rehearsal.cjs')
const { class10Records } = require('./class10-fixtures.cjs')
const { backend, scenarios, documentsFor } = require('./demo-fixtures.cjs')
const { createDemoAccounts, apiClient, signIn, prepareCase, approveResolvedCase } = require('./demo-workflow.cjs')

const root = resolve(__dirname, '..')
const storage = join(root, '.demo')
const frontend = createRequire(join(root, 'frontend', 'package.json'))
const [command, run] = process.argv.slice(2)
const active = new Set()
const localAdminPassword = 'password'

function launch(entry, args, cwd, env) {
  const processHandle = spawn(process.execPath, [entry, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  active.add(processHandle)
  processHandle.on('close', () => active.delete(processHandle))
  processHandle.stdout.pipe(process.stdout, { end: false })
  processHandle.stderr.pipe(process.stderr, { end: false })
  return processHandle
}

function started(child, label, ready) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`${label} did not start. Check the port and run configuration.`)), 15_000)
    const failed = () => finish(new Error(`${label} could not start. Check the messages above.`))
    const output = (chunk) => {
      if (ready.test(chunk.toString())) finish()
    }
    function finish(error) {
      clearTimeout(timer)
      child.stdout.off('data', output)
      child.off('close', failed)
      child.off('error', failed)
      if (error) reject(error)
      else resolve()
    }
    child.on('close', failed)
    child.on('error', failed)
    child.stdout.on('data', output)
  })
}

async function stopAll() {
  await Promise.all([...active].map(async (child) => {
    const closed = once(child, 'close').catch(() => {})
    child.kill()
    await Promise.race([closed, pause(5000, undefined, { ref: false })])
  }))
}

function port(value, fallback) {
  const parsed = Number(value ?? fallback)
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
    throw new Error('Demo ports must be integers from 1024 to 65535.')
  }
  return parsed
}

async function requireDirectory(path) {
  const entry = await lstat(path)
  if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error('Use a real directory inside .demo for the local run.')
}

function settings(directory, config) {
  const automaticVision = command === 'start' && process.env.PRAMAAN_VISION_PIPELINE === '1'
  const visionTrial = command === 'start' && (process.env.PRAMAAN_SYNTHETIC_VISION === '1' || automaticVision)
  const syntheticAiTrial = command === 'start' && (process.env.PRAMAAN_DEMO_SYNTHETIC_AI === '1' || visionTrial)
  const verificationAi = syntheticAiTrial
    ? { VERIFICATION_AI_URL: process.env.VERIFICATION_AI_URL ?? '', VERIFICATION_AI_MODEL: process.env.VERIFICATION_AI_MODEL ?? '',
      VERIFICATION_AI_API_KEY: process.env.VERIFICATION_AI_API_KEY ?? '' }
    : { VERIFICATION_AI_URL: '', VERIFICATION_AI_MODEL: '', VERIFICATION_AI_API_KEY: '' }
  if (syntheticAiTrial && (!verificationAi.VERIFICATION_AI_URL.trim() || !verificationAi.VERIFICATION_AI_API_KEY.trim()
    || (process.env.PRAMAAN_DEMO_SYNTHETIC_AI === '1' && !verificationAi.VERIFICATION_AI_MODEL.trim())
    || (visionTrial && !process.env.VISION_AI_MODEL?.trim()))) {
    throw new Error('A synthetic advisory trial requires the provider URL, model and key.')
  }
  const webOrigin = `http://127.0.0.1:${config.webPort}`
  const publicOrigin = process.env.PRAMAAN_DEMO_PUBLIC_ORIGIN?.trim()
  const destination = process.env.PRAMAAN_DEMO_SMS_DESTINATION?.trim()
  const smsTrial = command === 'start' && process.env.PRAMAAN_DEMO_SYNTHETIC_SMS === '1'
  if (smsTrial && (!publicOrigin || !/^\+\d{8,15}$/.test(destination ?? '') ||
    !process.env.STUDENT_SMS_WEBHOOK_URL || !process.env.STUDENT_SMS_WEBHOOK_KEY)) {
    throw new Error('A synthetic SMS trial needs an HTTPS demo origin, one sandbox phone in international format and gateway credentials.')
  }
  const external = smsTrial ? URL.parse(publicOrigin) : null
  if (smsTrial && (!external || external.protocol !== 'https:' || external.origin !== publicOrigin)) {
    throw new Error('Use an HTTPS origin without a path for PRAMAAN_DEMO_PUBLIC_ORIGIN.')
  }
  const origin = external?.origin ?? webOrigin
  return {
    origin, webOrigin, api: `http://127.0.0.1:${config.apiPort}`,
    env: {
      ...process.env, NODE_ENV: 'development', PORT: String(config.apiPort), APP_ORIGIN: origin,
      DATABASE_PATH: join(directory, 'synthetic.sqlite'), SESSION_SECRET: config.sessionSecret,
      SESSION_COOKIE_SECURE: external ? 'true' : 'false',
      PRAMAAN_LOCAL_ADMIN_WORKFLOW: external ? '0' : '1',
      PRAMAAN_DEMO_RESET: external ? '0' : '1',
      STUDENT_SMS_WEBHOOK_URL: smsTrial ? process.env.STUDENT_SMS_WEBHOOK_URL : '',
      STUDENT_SMS_WEBHOOK_KEY: smsTrial ? process.env.STUDENT_SMS_WEBHOOK_KEY : '',
      STUDENT_SMS_ALLOWED_DESTINATION: smsTrial ? destination : '',
      __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: external?.hostname ?? '',
      SESSION_TRUST_LOOPBACK_PROXY: external ? 'true' : 'false',
      DOCUMENT_CATEGORIES: '', ...verificationAi,
      PRAMAAN_SYNTHETIC_VISION: command === 'start' && process.env.PRAMAAN_SYNTHETIC_VISION === '1' ? '1' : '0',
      PRAMAAN_VISION_PIPELINE: automaticVision ? '1' : '0',
      VISION_AI_MODEL: process.env.VISION_AI_MODEL ?? '',
    },
  }
}

async function initialize(directory) {
  const config = {
    apiPort: port(process.env.PRAMAAN_DEMO_API_PORT, 4100),
    webPort: port(process.env.PRAMAAN_DEMO_WEB_PORT, 5180),
    sessionSecret: randomBytes(32).toString('base64url'),
  }
  if (config.apiPort === config.webPort) throw new Error('Use different ports for the demo API and browser.')
  await mkdir(storage, { recursive: true, mode: 0o700 })
  await requireDirectory(storage)
  try {
    await mkdir(directory, { mode: 0o700 })
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('This demo run already exists. Start it as-is or choose a new run name.')
    throw error
  }
  const { env, api, origin } = settings(directory, config)
  const { migrateDatabase } = backend('./dist/database/migrations.js')
  const database = new DatabaseSync(env.DATABASE_PATH)
  try {
    database.exec('PRAGMA foreign_keys = ON')
    migrateDatabase(database)
    config.passwords = await createDemoAccounts(database, { adminPassword: localAdminPassword })
    if (command === 'init-class10') {
      const { Class10Repository } = backend('./dist/registrations/class10-repository.js')
      const repository = new Class10Repository(database)
      database.exec('BEGIN IMMEDIATE')
      for (const record of class10Records) repository.insertIfMissing(record)
      database.exec('COMMIT')
    }
  } finally {
    database.close()
  }
  await writeFile(join(directory, 'accounts.json'), JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  await mkdir(join(directory, 'documents'))
  if (command === 'init-class10') {
    await writeFile(join(directory, 'scenarios.json'), JSON.stringify({ class10Records: class10Records.length }, null, 2) + '\n', { flag: 'wx' })
    console.log(`Seeded ${class10Records.length} Class 10 records. Start with npm run demo -- start ${run}, then import the Grade 12 workbook.`)
    console.log(`Read local credentials from .demo/${run}/accounts.json. Do not share this file.`)
    return
  }
  const server = launch(join(root, 'backend', 'dist', 'server.js'), [], directory, env)
  await started(server, 'The demo backend', /Pramaan backend listening on port /)
  const officer = apiClient(api, origin)
  const reviewer = apiClient(api, origin)
  const summary = {}
  if (command === 'rehearse') {
    const admin = apiClient(api, origin)
    const user = await signIn(admin, 'admin', config.passwords.admin)
    if (!user.combinedStaff) throw new Error('The local administrator workflow is unavailable.')
    await admin('/users')
    await admin('/registrations/dashboard')
    summary.rehearsal = await runGrade12Rehearsal({ officer: admin, reviewer: admin, api, origin, directory })
    console.log('Grade 12 rehearsal complete using admin. Original failed at I2, corrected workbook passed, and reminder cancelled.')
  } else {
    await signIn(officer, 'officer', config.passwords.officer)
    await signIn(reviewer, 'reviewer', config.passwords.reviewer)
  }
  for (const scenario of command === 'rehearse' ? [] : scenarios) {
    const documents = documentsFor(scenario)
    for (const { name, content } of documents) {
      await writeFile(join(directory, 'documents', name), content, { flag: 'wx' })
    }
    const prepared = await prepareCase(officer, reviewer, scenario, documents)
    const workspace = scenario.code === 'E' ? await approveResolvedCase(reviewer, prepared) : prepared.workspace
    summary[scenario.code] = {
      title: scenario.title, status: workspace.status, registration: registrationLink(origin, prepared.record.id),
      findings: workspace.summary,
    }
    console.log(`Scenario ${scenario.code}: ${scenario.title} - ${workspace.status}`)
  }
  await writeFile(join(directory, 'scenarios.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' })
  console.log(`Demo ready. Use npm run demo -- start ${run} to open it.`)
  console.log(`Read local credentials from .demo/${run}/accounts.json. Do not share this file.`)
}

function registrationLink(origin, id) {
  return `${origin}/#registrations/${encodeURIComponent(id)}?section=review`
}

async function loadRun(directory) {
  try {
    await requireDirectory(storage)
    await requireDirectory(directory)
    await access(join(directory, 'scenarios.json'), constants.R_OK)
    const database = await lstat(join(directory, 'synthetic.sqlite'))
    if (!database.isFile() || database.isSymbolicLink()) throw new Error('The synthetic SQLite database is missing.')
    const accounts = await lstat(join(directory, 'accounts.json'))
    if (!accounts.isFile() || accounts.isSymbolicLink()) throw new Error('The local credentials file is missing.')
    return JSON.parse(await readFile(join(directory, 'accounts.json'), 'utf8'))
  } catch {
    throw new Error('This run is missing or incomplete. Initialize a new demo run.')
  }
}

async function refreshClass10(directory) {
  await loadRun(directory)
  const { class10Key } = backend('./dist/registrations/class10-repository.js')
  const database = new DatabaseSync(join(directory, 'synthetic.sqlite'))
  try {
    database.exec('PRAGMA busy_timeout = 3000')
    const upsert = database.prepare(`INSERT INTO class10_records(school_key, student_key, source, academic_year, fields_json)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(school_key, student_key) DO UPDATE SET
      source = excluded.source, academic_year = excluded.academic_year, fields_json = excluded.fields_json`)
    database.exec('BEGIN IMMEDIATE')
    for (const record of class10Records) {
      upsert.run(class10Key(record.schoolScope), class10Key(record.studentId), record.source, record.academicYear, JSON.stringify(record.fields))
    }
    database.exec('COMMIT')
  } finally {
    database.close()
  }
  console.log(`Refreshed ${class10Records.length} fictional Grade 10 records for ${run}.`)
}

async function checkAdminPassword(directory, config, local) {
  const { AuthRepository } = backend('./dist/auth/repository.js')
  const { registerAuditIdentity } = backend('./dist/auth/identity.js')
  const { hashPassword, verifyPassword } = backend('./dist/auth/passwords.js')
  const database = new DatabaseSync(join(directory, 'synthetic.sqlite'), { readOnly: !local })
  try {
    registerAuditIdentity(database)
    if (local) database.exec('PRAGMA busy_timeout = 3000')
    const users = new AuthRepository(database)
    const admin = users.byUsername('admin')
    if (!admin || admin.active !== 1 || admin.role !== 'Administrator') throw new Error('This demo has no enabled admin account.')
    const hasLocalPassword = await verifyPassword(localAdminPassword, admin.passwordHash)
    if (!local) {
      if (hasLocalPassword) throw new Error('Set a strong admin password in User Management before starting a public SMS trial.')
      return
    }
    if (!hasLocalPassword) {
      const updated = users.update(admin.id, admin.displayName, admin.role, true, await hashPassword(localAdminPassword))
      if (!updated) throw new Error('Could not update the local demo admin password.')
    }
    if (command === 'reset-admin') {
      const clear = database.prepare('DELETE FROM login_limits WHERE bucket = ?')
      for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
        clear.run(createHash('sha256').update(`account:${address}:admin`).digest('hex'))
      }
    }
    if (config.passwords.admin !== localAdminPassword) {
      config.passwords.admin = localAdminPassword
      await writeFile(join(directory, 'accounts.json'), JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
    }
  } finally {
    database.close()
  }
}

async function start(directory) {
  const config = await loadRun(directory)
  const { env, api, origin, webOrigin } = settings(directory, config)
  await checkAdminPassword(directory, config, origin === webOrigin)
  const server = launch(join(root, 'backend', 'dist', 'server.js'), [], directory, env)
  await started(server, 'The demo backend', /Pramaan backend listening on port /)
  const vite = join(resolve(frontend.resolve('vite/package.json'), '..'), 'bin', 'vite.js')
  const web = launch(vite, ['preview', '--host', '127.0.0.1', '--port', String(config.webPort), '--strictPort', '--bypass-lock'],
    join(root, 'frontend'), { ...env, PRAMAAN_API_ORIGIN: api })
  await started(web, 'The demo frontend', /Local:/)
  const status = await apiClient(webOrigin, origin)('/health')
  if (status.status !== 'ok') throw new Error('The demo frontend could not reach the backend.')
  if (process.env.PRAMAAN_DEMO_SYNTHETIC_AI === '1') console.log('Synthetic AI trial enabled. Use fictional records only.')
  console.log(`Pramaan demo: ${origin}/ (Ctrl+C stops both services)`)
  console.log(`Local credentials and scenario links are in .demo/${run}/.`)
  const [code] = await Promise.race([once(server, 'close'), once(web, 'close')])
  if (code !== 0 && !stopping) throw new Error('A demo service stopped unexpectedly.')
}

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopping = true
    void stopAll()
  })
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('The demo launcher is for local development only.')
  if (!['init', 'init-class10', 'refresh-class10', 'rehearse', 'start', 'reset-admin'].includes(command) || !run || !/^[a-z0-9][a-z0-9-]{0,39}$/u.test(run)) {
    throw new Error('Usage: npm run demo -- <init|init-class10|refresh-class10|rehearse|start|reset-admin> <run-name> (lowercase letters, digits, and hyphens).')
  }
  try {
    await access(join(root, 'backend', 'dist', 'server.js'))
    if (command === 'start') await access(join(root, 'frontend', 'dist', 'index.html'))
  } catch {
    throw new Error('Build Pramaan with npm run build before initializing or starting a demo.')
  }
  const directory = join(storage, run)
  if (command === 'reset-admin') {
    if (process.env.PRAMAAN_DEMO_SYNTHETIC_SMS === '1' || process.env.PRAMAAN_DEMO_PUBLIC_ORIGIN) {
      throw new Error('Reset the demo password only while using the local demo.')
    }
    await checkAdminPassword(directory, await loadRun(directory), true)
    console.log(`Local admin sign-in is ready for ${run}.`)
  } else if (command === 'refresh-class10') await refreshClass10(directory)
  else if (command === 'start') await start(directory)
  else await initialize(directory)
}

main().catch((error) => {
  if (!stopping) {
    console.error(error.message)
    process.exitCode = 1
  }
}).finally(stopAll)
