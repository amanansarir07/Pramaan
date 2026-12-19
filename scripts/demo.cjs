const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { constants } = require('node:fs')
const { access, lstat, mkdir, readFile, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { createRequire } = require('node:module')
const { setTimeout: pause } = require('node:timers/promises')
const { backend, scenarios, documentsFor } = require('./demo-fixtures.cjs')
const { createDemoAccounts, apiClient, signIn, prepareCase, approveResolvedCase } = require('./demo-workflow.cjs')

const root = resolve(__dirname, '..')
const storage = join(root, '.demo')
const frontend = createRequire(join(root, 'frontend', 'package.json'))
const [command, run] = process.argv.slice(2)
const active = new Set()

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
  const syntheticAiTrial = command === 'start' && process.env.PRAMAAN_DEMO_SYNTHETIC_AI === '1'
  const verificationAi = syntheticAiTrial
    ? { VERIFICATION_AI_URL: process.env.VERIFICATION_AI_URL ?? '', VERIFICATION_AI_MODEL: process.env.VERIFICATION_AI_MODEL ?? '',
      VERIFICATION_AI_API_KEY: process.env.VERIFICATION_AI_API_KEY ?? '' }
    : { VERIFICATION_AI_URL: '', VERIFICATION_AI_MODEL: '', VERIFICATION_AI_API_KEY: '' }
  if (syntheticAiTrial && !Object.values(verificationAi).every(value => value.trim())) {
    throw new Error('A synthetic advisory trial requires the provider URL, model and key.')
  }
  const origin = `http://127.0.0.1:${config.webPort}`
  return {
    origin, api: `http://127.0.0.1:${config.apiPort}`,
    env: {
      ...process.env, NODE_ENV: 'development', PORT: String(config.apiPort), APP_ORIGIN: origin,
      DATABASE_PATH: join(directory, 'synthetic.sqlite'), SESSION_SECRET: config.sessionSecret,
      SESSION_COOKIE_SECURE: 'false', SESSION_TRUST_LOOPBACK_PROXY: 'false',
      STUDENT_SMS_WEBHOOK_URL: '', STUDENT_SMS_WEBHOOK_KEY: '',
      DOCUMENT_CATEGORIES: '', ...verificationAi,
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
  const { DatabaseSync } = require('node:sqlite')
  const { migrateDatabase } = backend('./dist/database/migrations.js')
  const database = new DatabaseSync(env.DATABASE_PATH)
  try {
    database.exec('PRAGMA foreign_keys = ON')
    migrateDatabase(database)
    config.passwords = await createDemoAccounts(database)
  } finally {
    database.close()
  }
  await writeFile(join(directory, 'accounts.json'), JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  await mkdir(join(directory, 'documents'))
  const server = launch(join(root, 'backend', 'dist', 'server.js'), [], directory, env)
  await started(server, 'The demo backend', /Pramaan backend listening on port /)
  const officer = apiClient(api, origin)
  const reviewer = apiClient(api, origin)
  await signIn(officer, 'demo-officer', config.passwords['demo-officer'])
  await signIn(reviewer, 'demo-reviewer', config.passwords['demo-reviewer'])
  const summary = {}
  for (const scenario of scenarios) {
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

async function start(directory) {
  let config
  try {
    await requireDirectory(storage)
    await requireDirectory(directory)
    await access(join(directory, 'scenarios.json'), constants.R_OK)
    const database = await lstat(join(directory, 'synthetic.sqlite'))
    if (!database.isFile() || database.isSymbolicLink()) throw new Error('The synthetic SQLite database is missing.')
    config = JSON.parse(await readFile(join(directory, 'accounts.json'), 'utf8'))
  } catch {
    throw new Error('This run is missing or incomplete. Initialize a new demo run.')
  }
  const { env, api, origin } = settings(directory, config)
  const server = launch(join(root, 'backend', 'dist', 'server.js'), [], directory, env)
  await started(server, 'The demo backend', /Pramaan backend listening on port /)
  const vite = join(resolve(frontend.resolve('vite/package.json'), '..'), 'bin', 'vite.js')
  const web = launch(vite, ['preview', '--host', '127.0.0.1', '--port', String(config.webPort), '--strictPort'],
    join(root, 'frontend'), { ...env, PRAMAAN_API_ORIGIN: api })
  await started(web, 'The demo frontend', /Local:/)
  const status = await apiClient(origin)('/health')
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
  if (!['init', 'start'].includes(command) || !run || !/^[a-z0-9][a-z0-9-]{0,39}$/u.test(run)) {
    throw new Error('Usage: npm run demo -- <init|start> <run-name> (lowercase letters, digits, and hyphens).')
  }
  try {
    await access(join(root, 'backend', 'dist', 'server.js'))
    if (command === 'start') await access(join(root, 'frontend', 'dist', 'index.html'))
  } catch {
    throw new Error('Build Pramaan with npm run build before initializing or starting a demo.')
  }
  const directory = join(storage, run)
  if (command === 'init') await initialize(directory)
  else await start(directory)
}

main().catch((error) => {
  if (!stopping) {
    console.error(error.message)
    process.exitCode = 1
  }
}).finally(stopAll)
