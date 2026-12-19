const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { test } = require('node:test')
const { createCanvas } = require('@napi-rs/canvas')
const { extractCandidates, fieldNames } = require('../dist/ocr/candidates.js')
const { extractDocument } = require('../dist/ocr/extract.js')
const { createVerificationAi, addAdvisoryFindings } = require('../dist/verification/ai.js')
const { verify } = require('../dist/verification/compare.js')
const { scannedPdf, tablePdf } = require('../../scripts/demo-fixtures.cjs')

const labels = [
  ['studentName', 'विद्यार्थीको नाम', 'मीरा थापा'],
  ['dateOfBirth', 'जन्म मिति (B.S.)', '२०६७-०१-०१'],
  ['schoolName', 'विद्यालयको नाम', 'उदाहरण विद्यालय'],
]

function nepaliScan() {
  const canvas = createCanvas(1550, 540)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#172c41'
  ctx.font = '50px Arial'
  ctx.fillText('SYNTHETIC DEMO', 60, 80)
  ctx.font = '54px "Nirmala UI", Mangal, "Noto Sans Devanagari", sans-serif'
  labels.forEach(([, label, value], index) => ctx.fillText(label + ': ' + value, 60, 196 + index * 120))
  return canvas.toBuffer('image/png')
}

test('labeled Nepali text and wrapped English labels retain candidates and leave unknown fields blank', () => {
  const text = labels.map(([, label, value]) => label + ': ' + value).join('\n') +
    '\nGuardian name:\nSynthetic Guardian\nDocument reference number:\n'
  const result = extractCandidates([{ page: 1, source: 'Embedded PDF text', text }])
  for (const [field, , value] of labels) assert.equal(result[field][0].value, value)
  assert.equal(result.dateOfBirth[0].calendar, 'BS')
  assert.equal(result.guardianNames[0].value, 'Synthetic Guardian')
  assert.equal(result.referenceNumber, undefined)
})

test('synthetic extraction benchmark reports observed field outcomes by layout', { timeout: 120_000 }, async (t) => {
  const fixtures = [
    { name: 'PDF table', content: tablePdf(), type: 'application/pdf',
      expected: { studentName: 'Synthetic Table Student', schoolName: 'Synthetic Table Academy' }, assertCore: true },
    { name: 'mixed PDF', content: scannedPdf({ mixed: true }).content, type: 'application/pdf',
      expected: { studentName: 'Synthetic Mira Sample', schoolName: 'Synthetic Example Academy', referenceNumber: 'MIXED-001' }, assertCore: true },
    { name: 'slightly skewed English scan', content: scannedPdf({ skew: 0.035 }).content, type: 'application/pdf',
      expected: { studentName: 'Synthetic Mira Sample', schoolName: 'Synthetic Example Academy' } },
    { name: 'Nepali Devanagari scan', content: nepaliScan(), type: 'image/png',
      expected: Object.fromEntries(labels.map(([field, , value]) => [field, value])) },
  ]
  for (const fixture of fixtures) {
    const pages = await extractDocument(Uint8Array.from(fixture.content), fixture.type)
    const candidates = extractCandidates(pages)
    const counts = { exact: 0, missing: 0, incorrectOrUncertain: 0, unexpected: 0 }
    for (const field of fieldNames) {
      const values = candidates[field] ?? []
      const expected = fixture.expected[field]
      if (!expected) {
        if (values.length) counts.unexpected++
      } else if (!values.length) counts.missing++
      else if (values.length === 1 && values[0].value === expected) counts.exact++
      else counts.incorrectOrUncertain++
    }
    t.diagnostic(fixture.name + ' ' + JSON.stringify(counts))
    if (fixture.assertCore) {
      assert.equal(counts.exact, Object.keys(fixture.expected).length, JSON.stringify(candidates))
      assert.equal(counts.unexpected, 0)
    }
    if (fixture.name === 'mixed PDF') {
      assert.equal(candidates.studentName[0].source, 'OCR')
      assert.equal(candidates.referenceNumber[0].source, 'Embedded PDF text')
      assert.ok(pages[0].embeddedText.includes('MIXED-001'))
    }
  }
})

test('configured local provider retries transient failures and reduces invalid replies to unavailable advice', async (t) => {
  let calls = 0
  let reply = 'ok'
  let payload
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    payload = JSON.parse(raw)
    calls++
    if (calls === 1) {
      response.writeHead(503, { 'Retry-After': '0' }).end()
      return
    }
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message: { content: reply === 'ok'
      ? JSON.stringify({ observation: 'possible_variant' }) : JSON.stringify({ status: 'Match' }) } }] }))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const provider = createVerificationAi({
    VERIFICATION_AI_URL: 'http://127.0.0.1:' + server.address().port,
    VERIFICATION_AI_MODEL: 'synthetic-local-test', VERIFICATION_AI_API_KEY: 'synthetic-test-credential',
  })
  const field = 'studentName'
  const findings = verify({ studentName: ['Synthetic Mira Sample', 'Synthetic Myra Sample'].map(value =>
    ({ name: 'source', origin: 'Extracted document', values: [{ value, pageConfidence: null }] })),
  dateOfBirth: [], guardianNames: [], schoolName: [], referenceNumber: [] })
  const name = findings.find(finding => finding.field === field)
  assert.equal(await addAdvisoryFindings(findings, provider), 'Completed')
  assert.equal(calls, 2)
  assert.equal(name.status, 'Possible mismatch')
  assert.equal(name.ai, 'possible_variant')
  assert.equal(payload.messages[0].role, 'system')
  assert.deepEqual(JSON.parse(payload.messages[1].content), { field, values: ['Synthetic Mira Sample', 'Synthetic Myra Sample'] })
  reply = 'invalid'
  const fresh = findings.map(finding => ({ ...finding, ai: undefined }))
  assert.equal(await addAdvisoryFindings(fresh, provider), 'Failed')
  assert.equal(fresh.find(finding => finding.field === field).ai, undefined)
})
